import { stateOf } from "../../domains";
import { equalDomainValue } from "../../domains/values";
import type { NpcState } from "../../systems/npc/schema";
import { type ExtractShape, emptyExtract } from "../block";
import {
  type ExtractedCheckpointData,
  type ExtractProgressCheckpoint,
  NarratorStageError,
  turnInputKey,
  turnNarrativeFingerprint,
} from "../checkpoint";
import { SettlementGap, TransferProofGap } from "../narrative-coverage";
import { NarrativeChangeConflictError, WorldTimeConflict } from "../narrative-draft";
import { EquipmentReferenceConflict } from "../narrative-equipment";
import { extractSpeech } from "../speech";
import type { ExtractStageContext } from "./extract-context";
import {
  correctedExtract,
  correctionPath,
  manualEquipmentCorrection,
  mergeMissingContextResolution,
  reviewElapsedTime,
  reviewTransferProofs,
} from "./extract-correction";
import { checkCritical, criticalEvents } from "./extract-critical";
import {
  hasChanges,
  lookupMissingContext,
  requestExtractShape,
  requestItemFlows,
} from "./extract-request";
import {
  LedgerIssue,
  mergeReview,
  normalizeReviews,
  reviewPlan,
  verifyLedger,
} from "./extract-review";
import { settleNarrative, withOnsiteMeetings } from "./extract-settlement";

export type { ExtractStageContext } from "./extract-context";

export async function runExtractAndSettleStage(
  ctx: ExtractStageContext,
): Promise<ExtractedCheckpointData> {
  const { deps, b, preparedData, narrative } = ctx;
  const saved = deps.checkpoint?.extracted;
  const previous = deps.checkpoint?.narrated?.extractProgress;
  const narrativeFingerprint = turnNarrativeFingerprint(narrative);
  const baseVersion = deps.baseVersion ?? deps.checkpoint?.baseVersion ?? 0;
  const inputKey = turnInputKey(ctx.plan.input);
  if (
    (previous &&
      (previous.protocolVersion !== 3 ||
        previous.baseVersion !== baseVersion ||
        previous.inputKey !== inputKey ||
        previous.narrativeFingerprint !== narrativeFingerprint)) ||
    (saved && saved.narrativeFingerprint !== narrativeFingerprint)
  ) {
    throw new NarratorStageError(
      "extract",
      "保存的变化与当前正文或基线不一致，无法恢复。",
      false,
      deps.checkpoint?.stage,
    );
  }
  if (saved || previous) {
    b.auxUsage = saved?.auxUsage ?? previous?.usage ?? b.auxUsage;
    b.repairs = saved?.repairs ?? previous?.repairs ?? b.repairs;
    b.repairUsage = saved?.repairUsage ?? previous?.repairUsage ?? b.repairUsage;
  }
  const { npcs } = stateOf<NpcState>(ctx.world, "npc");
  const speech = extractSpeech(narrative, npcs);
  b.checkAborted();
  // 传输错误、拦截、空答、取消、截断和预算失败直接向上传播。retryable 仅供手动恢复。
  let shape =
    saved?.shape ??
    previous?.shape ??
    (preparedData.ooc ? emptyExtract() : await requestExtractShape(ctx, speech));
  if (!saved && !preparedData.ooc) shape = normalizeReviews(shape, ctx.ledger, b.notes);
  let criticalFailure = previous?.criticalFailure;
  const progress = (): ExtractProgressCheckpoint => ({
    protocolVersion: 3,
    ...(criticalFailure ? { criticalFailure } : {}),
    baseVersion,
    inputKey,
    narrativeFingerprint,
    shape,
    usage: b.auxUsage,
    repairs: b.repairs,
    repairUsage: b.repairUsage,
  });
  const stop = async (reason: string, trade = false, retryable = !saved): Promise<never> => {
    b.checkAborted();
    if (!saved) await ctx.onExtractProgress?.({ ...progress(), settlementFailure: reason });
    throw new NarratorStageError(
      "extract",
      trade ? `正文已保存，交易待同步。${reason}` : `已保留正文，状态同步失败。${reason}`,
      retryable,
      saved ? "extracted" : "narrated",
    );
  };
  if (!saved && !previous && !preparedData.ooc) await ctx.onExtractProgress?.(progress());
  if (!saved && !preparedData.ooc) {
    if (shape.itemFlows === undefined && hasChanges(shape)) {
      const itemFlows = b.claimExtractCorrection() && (await requestItemFlows(ctx, shape));
      if (!itemFlows) return stop("已保存候选账目，实物核对清单仍未确认。继续同步只补核清单。");
      shape = { ...shape, itemFlows };
      await ctx.onExtractProgress?.(progress());
    }
    const context = !previous?.settlementFailure && lookupMissingContext(ctx, shape);
    if (context && b.claimExtractCorrection()) {
      b.checkAborted();
      try {
        const delta = await requestExtractShape(ctx, speech, { kind: "lookup", context, shape });
        shape = mergeMissingContextResolution(shape, delta, context);
      } catch (error) {
        // 补查没有找到可入账对象时保留原待确认行，手动继续可以明确否认，不能反复同样补查。
        if (error instanceof NarratorStageError) {
          b.checkAborted();
          await ctx.onExtractProgress?.({ ...progress(), settlementFailure: error.message });
        }
        throw error;
      }
      await ctx.onExtractProgress?.(progress());
    }
  }
  b.checkAborted();
  const settleAttempt = (candidate: ExtractShape): ExtractedCheckpointData => {
    // 已结算的断点直接重演保存的变化；新结算才按定稿补全，并随 shape 一起保存。
    const complete =
      saved || preparedData.ooc || ctx.inFlashback
        ? candidate
        : withOnsiteMeetings(ctx, candidate, npcs, speech.lines);
    if (complete.revision) throw new Error("断点不能含有未处理的校正指令");
    const pending = complete.narrativeChanges.unresolved.find((r) => r.kind !== "unmodeled_detail");
    if (pending) throw new NarrativeChangeConflictError(`仍需确认：${pending.reason}`);
    if (!preparedData.ooc) verifyLedger(complete, ctx.ledger, speech.narrative);
    const result = settleNarrative(ctx, complete);
    if (
      saved &&
      (!equalDomainValue(result.settledWorld, saved.settledWorld) ||
        !equalDomainValue(result.settledPatches, saved.settledPatches) ||
        !equalDomainValue(result.accepted, saved.accepted))
    ) {
      throw new Error("断点的状态、补丁或记录与正文变化不符");
    }
    return result;
  };
  const noteCount = b.notes.length;
  let result: ExtractedCheckpointData;
  try {
    result = settleAttempt(shape);
    if (!saved && criticalFailure) {
      const risk = criticalEvents(ctx, shape).find((event) => event.key === criticalFailure);
      if (!risk) throw new Error("断点中的复核事件与原变化不符");
      const conflict = new NarrativeChangeConflictError(
        `${risk.subject}的${risk.outcome}未通过独立复核。如系误报只在 revision.replace 列该行，其他字段由本地保留；若是新建敌人则保留原建档、只纠正状态。若确实发生只更正凭据。`,
      );
      conflict.domains = [risk.domain];
      throw conflict;
    }
  } catch (error) {
    b.notes.splice(noteCount);
    b.checkAborted();
    const failure = error instanceof Error ? error.message : String(error);
    if (saved || preparedData.ooc || !(error instanceof NarrativeChangeConflictError))
      return stop(failure, false, false);
    const path = correctionPath(shape, failure);
    const timeConflict = error instanceof WorldTimeConflict;
    const ledgerIssue = error instanceof LedgerIssue;
    const proofGap = error instanceof TransferProofGap && !previous?.settlementFailure;
    if (!timeConflict && !ledgerIssue && !proofGap && !path && !previous?.settlementFailure)
      return stop(failure, error instanceof SettlementGap);
    let corrected: ExtractShape | undefined;
    if (error instanceof EquipmentReferenceConflict)
      corrected = await manualEquipmentCorrection(ctx, shape, error, speech.narrative);
    if (!corrected && b.claimExtractCorrection()) {
      if (timeConflict) {
        corrected = await reviewElapsedTime(ctx, shape);
        if (!corrected) return stop(`未能从定稿确认本轮用时。${failure}`);
      } else if (proofGap) {
        corrected = await reviewTransferProofs(ctx, shape, error);
        if (!corrected) return stop(`未确认两处旁白是同一笔交接。${failure}`, true);
      } else if (path && !previous?.settlementFailure) {
        const candidate = await requestExtractShape(ctx, speech, {
          kind: "heal",
          failure: `${failure}。仅可修正 narrativeChanges.${path.join(".")}，其他字段、顺序、证据均须保持不变。`,
          shape,
        });
        corrected = correctedExtract(shape, candidate, path);
      } else {
        const plan = reviewPlan(shape, error, criticalFailure);
        if (!plan.allowed.length && !plan.ledger && !plan.item)
          return stop(`无法安全定位需更改的账目，未发送重复请求。${failure}`, false, false);
        const candidate = await requestExtractShape(ctx, speech, plan.request);
        corrected = mergeReview(shape, candidate, plan, speech.narrative);
      }
    }
    if (!corrected && ledgerIssue) return stop(`${failure}。原账未动，继续同步只复核待确认项。`);
    if (!corrected && timeConflict)
      return stop(`${failure}。本次已用过一次校正，继续同步可单独核对用时。`);
    if (!corrected) return stop(`校正未解决指定事项或改动了其他事项，未采用。${failure}`);
    b.checkAborted();
    corrected = normalizeReviews(corrected, ctx.ledger, b.notes);
    b.notes.push(`已按定稿复核并校正：${failure}`);
    try {
      result = settleAttempt(corrected);
    } catch (retryError) {
      b.notes.splice(noteCount);
      const nextFailure = retryError instanceof Error ? retryError.message : String(retryError);
      // 只记住已通过定向权限检查、并已推进到下一项的校正；不提交部分世界。
      // 同域另一笔收支也必须能继续，不能只按域名判断进度。
      if (
        retryError instanceof NarrativeChangeConflictError &&
        (nextFailure !== failure ||
          (ledgerIssue &&
            retryError instanceof LedgerIssue &&
            retryError.problems.length < error.problems.length) ||
          (error.row && retryError.row && !equalDomainValue(error.row, retryError.row)) ||
          shape.narrativeChanges.unresolved.length >
            corrected.narrativeChanges.unresolved.length) &&
        (!(error instanceof SettlementGap && retryError instanceof SettlementGap) ||
          error.item.flow.id !== retryError.item.flow.id)
      ) {
        shape = corrected;
        criticalFailure = undefined;
      }
      return stop(nextFailure);
    }
    shape = corrected;
    criticalFailure = undefined;
    await ctx.onExtractProgress?.(progress());
  }
  if (!saved && !preparedData.ooc) {
    const risks = criticalEvents(ctx, result.shape);
    if (risks.length) {
      const issue = await checkCritical(ctx, risks);
      b.checkAborted();
      if (issue) {
        criticalFailure = issue.key;
        return stop(issue.issue);
      }
      return { ...result, auxUsage: b.auxUsage };
    }
  }
  return result;
}
