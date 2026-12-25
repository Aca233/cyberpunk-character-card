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
import { SettlementGap } from "../narrative-coverage";
import { TravelEvidenceConflictError } from "../narrative-dependencies";
import { NarrativeChangeConflictError } from "../narrative-draft";
import { EquipmentReferenceConflict } from "../narrative-equipment";
import { extractSpeech } from "../speech";
import type { ExtractStageContext } from "./extract-context";
import {
  correctedExtract,
  correctionPath,
  manualCorrectionRequest,
  manualEquipmentCorrection,
  manualTravelCorrection,
  mergeManualCorrection,
  mergeMissingContextResolution,
} from "./extract-correction";
import { lookupMissingContext, requestExtractShape } from "./extract-request";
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
  const progress = (): ExtractProgressCheckpoint => ({
    protocolVersion: 3,
    baseVersion,
    inputKey,
    narrativeFingerprint,
    shape,
    usage: b.auxUsage,
    repairs: b.repairs,
    repairUsage: b.repairUsage,
  });
  const stop = async (reason: string, trade = false): Promise<never> => {
    b.checkAborted();
    if (!saved) await ctx.onExtractProgress?.({ ...progress(), settlementFailure: reason });
    throw new NarratorStageError(
      "extract",
      trade ? `正文已保存，交易待同步。${reason}` : `已保留正文，状态同步失败。${reason}`,
      !saved,
      saved ? "extracted" : "narrated",
    );
  };
  if (!saved && !previous && !preparedData.ooc) await ctx.onExtractProgress?.(progress());
  if (!saved && !preparedData.ooc) {
    const context = lookupMissingContext(ctx, shape);
    if (context && b.claimExtractCorrection()) {
      b.checkAborted();
      const delta = await requestExtractShape(ctx, speech, { kind: "lookup", context, shape });
      shape = mergeMissingContextResolution(shape, delta, context);
      await ctx.onExtractProgress?.(progress());
    }
    const pending = shape.narrativeChanges.unresolved.filter(
      (row) => row.kind !== "unmodeled_detail",
    );
    if (pending.length) return stop(`仍需确认：${pending.map((row) => row.reason).join("；")}`);
  }
  b.checkAborted();
  const settleAttempt = (candidate: ExtractShape): ExtractedCheckpointData => {
    // 已结算的断点直接重演保存的变化；新结算才按定稿补全，并随 shape 一起保存。
    const complete =
      saved || preparedData.ooc || ctx.inFlashback
        ? candidate
        : withOnsiteMeetings(ctx, candidate, npcs, speech.lines);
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
  try {
    return settleAttempt(shape);
  } catch (error) {
    b.notes.splice(noteCount);
    b.checkAborted();
    const failure = error instanceof Error ? error.message : String(error);
    if (saved || preparedData.ooc || !(error instanceof NarrativeChangeConflictError))
      return stop(failure);
    // 装备冲突和遗漏补账只在手动继续时开放，授权来自本次重演，不解析断点中的错误文本。
    const gap = previous?.settlementFailure && error instanceof SettlementGap ? error : undefined;
    const domain = gap?.scope;
    if (error instanceof SettlementGap && !domain) return stop(failure, error.scope !== "body");
    let corrected: ExtractShape | undefined;
    if (error instanceof EquipmentReferenceConflict) {
      if (!previous?.settlementFailure) return stop(failure);
      corrected = await manualEquipmentCorrection(ctx, shape, error, speech.narrative);
      if (!corrected) return stop(failure);
    } else if (error instanceof TravelEvidenceConflictError) {
      if (!previous?.settlementFailure) return stop(failure);
      corrected = await manualTravelCorrection(ctx, shape, error, speech.narrative);
      if (!corrected) return stop(failure);
    } else {
      const path = correctionPath(shape, failure);
      if ((!path && !domain) || !b.claimExtractCorrection()) return stop(failure);
      const candidate = await requestExtractShape(
        ctx,
        speech,
        gap
          ? manualCorrectionRequest(shape, gap)
          : {
              kind: "heal",
              failure: `${failure}。仅可修正 narrativeChanges.${path?.join(".")}，其他字段、顺序、证据均须保持不变。`,
              shape,
            },
      );
      corrected = path
        ? correctedExtract(shape, candidate, path)
        : gap
          ? mergeManualCorrection(shape, candidate, gap, speech.narrative)
          : undefined;
      if (!corrected) return stop(`校正未解决指定事项或改动了其他事项，未采用。${failure}`);
    }
    b.checkAborted();
    b.notes.push(
      domain
        ? `手动继续，已按定稿复核账目：${failure}`
        : error instanceof TravelEvidenceConflictError
          ? `手动继续，已复核并修正地点变更：${failure}`
          : `已按诊断校正引用：${failure}`,
    );
    try {
      return settleAttempt(corrected);
    } catch (retryError) {
      b.notes.splice(noteCount);
      const nextFailure = retryError instanceof Error ? retryError.message : String(retryError);
      // 同轮有多处遗漏时，已通过前一项核销才能推进到下一域。仅保存候选进度，不提交世界。
      const nextDomain = retryError instanceof SettlementGap ? retryError.scope : undefined;
      const nextEquipment =
        retryError instanceof EquipmentReferenceConflict &&
        (!(error instanceof EquipmentReferenceConflict) ||
          error.kind !== retryError.kind ||
          error.ref !== retryError.ref);
      const resolvedTravel =
        error instanceof TravelEvidenceConflictError &&
        !(retryError instanceof TravelEvidenceConflictError);
      // 合并补账仍缺钱/货时不能冻结其中的错误候选，否则下次继续可能无法移除错货。
      const stillTrading = domain === "trade" && (nextDomain === "cash" || nextDomain === "items");
      const nextItem =
        gap?.item &&
        retryError instanceof SettlementGap &&
        retryError.item &&
        retryError.item.flow.id !== gap.item.flow.id;
      if (
        nextItem ||
        (nextDomain && nextDomain !== domain && !stillTrading) ||
        (!domain && (nextEquipment || (resolvedTravel && Boolean(nextDomain))))
      )
        shape = corrected;
      return stop(nextFailure);
    }
  }
}
