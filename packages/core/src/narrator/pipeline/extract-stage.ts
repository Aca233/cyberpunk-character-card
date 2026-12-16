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
import { NarrativeChangeConflictError } from "../narrative-draft";
import { extractSpeech } from "../speech";
import type { ExtractStageContext } from "./extract-context";
import {
  type ExtractRetryContext,
  lookupMissingContext,
  requestExtractShape,
} from "./extract-request";
import { settleNarrative, withOnsiteMeetings } from "./extract-settlement";
import { NarratorAbortedError, NarratorBlockedError } from "./types";

export type { ExtractStageContext } from "./extract-context";

/** 将补查返回的增量变更并入原已确认变化，完整保留所有已确定项并去重（兼容增量与整包返回）。 */
function mergeMissingContextResolution(original: ExtractShape, delta: ExtractShape): ExtractShape {
  const mergeUnique = <T>(base: readonly T[], extra: readonly T[]): T[] => {
    const out = [...base];
    for (const item of extra) {
      if (!out.some((existing) => equalDomainValue(existing, item))) out.push(item);
    }
    return out;
  };
  const baseNonMissing = original.narrativeChanges.unresolved.filter(
    (row) => row.kind !== "missing_context",
  );
  return {
    ...original,
    ...(original.choices ? {} : delta.choices ? { choices: delta.choices } : {}),
    ...(original.sceneMemory ? {} : delta.sceneMemory ? { sceneMemory: delta.sceneMemory } : {}),
    ...(original.summary ? {} : delta.summary ? { summary: delta.summary } : {}),
    ...(original.sceneEnd !== undefined
      ? {}
      : delta.sceneEnd !== undefined
        ? { sceneEnd: delta.sceneEnd }
        : {}),
    narrativeChanges: {
      updates: mergeUnique(original.narrativeChanges.updates, delta.narrativeChanges.updates),
      creates: mergeUnique(original.narrativeChanges.creates, delta.narrativeChanges.creates),
      removals: mergeUnique(original.narrativeChanges.removals, delta.narrativeChanges.removals),
      facts: mergeUnique(original.narrativeChanges.facts, delta.narrativeChanges.facts),
      unresolved: mergeUnique(baseNonMissing, delta.narrativeChanges.unresolved),
    },
  };
}

/** 判断同步阶段的异常是否允许由主模型兜底：安全拦截与玩家主动中止绝不重试。 */
function canFallbackToNarrator(error: unknown): boolean {
  if (error instanceof NarratorBlockedError || error instanceof NarratorAbortedError) return false;
  if (error instanceof NarratorStageError) return error.retryable;
  return true;
}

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
  const reusable = previous && !previous.settlementFailure ? previous.shape : undefined;
  const { npcs } = stateOf<NpcState>(ctx.world, "npc");
  const speech = extractSpeech(narrative, npcs);
  let usedNarratorFallback = false;
  const requestExtract = async (retry?: ExtractRetryContext): Promise<ExtractShape> => {
    try {
      return await requestExtractShape(ctx, speech, retry, {
        purpose: usedNarratorFallback ? "narrator" : "aux",
      });
    } catch (error) {
      b.checkAborted();
      if (usedNarratorFallback || !canFallbackToNarrator(error)) throw error;
      usedNarratorFallback = true;
      const reason = error instanceof Error ? error.message : String(error);
      b.notes.push(`辅助模型状态同步受阻（${reason.slice(0, 80)}），已自动切换主模型兜底同步`);
      return await requestExtractShape(ctx, speech, retry, { purpose: "narrator" });
    }
  };
  let shape =
    saved?.shape ?? reusable ?? (preparedData.ooc ? emptyExtract() : await requestExtract());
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
  if (!saved && !reusable && !preparedData.ooc) await ctx.onExtractProgress?.(progress());
  if (!saved && !preparedData.ooc) {
    const context = lookupMissingContext(ctx, shape);
    if (context) {
      const delta = await requestExtract({ kind: "lookup", context, shape });
      shape = mergeMissingContextResolution(shape, delta);
      if (shape.narrativeChanges.unresolved.some((row) => row.kind === "missing_context")) {
        const missing = shape.narrativeChanges.unresolved
          .filter((row) => row.kind === "missing_context")
          .map((row) => row.reason)
          .join("；");
        await ctx.onExtractProgress?.({ ...progress(), settlementFailure: missing });
        throw new NarratorStageError(
          "extract",
          `已保留正文，仍需确认对象。${missing}`,
          true,
          "narrated",
        );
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
    // 结算发生可诊断的领域冲突时，回合内自动受控自愈 1 次，减少玩家手动重试。
    if (
      !saved &&
      !preparedData.ooc &&
      error instanceof NarrativeChangeConflictError &&
      !shape.narrativeChanges.unresolved.some((row) => row.kind === "hard_conflict")
    ) {
      const failure = error.message;
      b.notes.push(`状态同步检测到冲突，已自动校正一次：${failure}`);
      try {
        shape = await requestExtract({ kind: "heal", failure, shape });
        await ctx.onExtractProgress?.(progress());
        b.checkAborted();
        const retryNoteCount = b.notes.length;
        try {
          return settleAttempt(shape);
        } catch (retryError) {
          b.notes.splice(retryNoteCount);
          const retryMessage =
            retryError instanceof Error ? retryError.message : String(retryError);
          // 若首次校正仍由辅助模型完成且发生领域冲突，再由主模型兜底重新同步 1 次。
          if (
            !usedNarratorFallback &&
            retryError instanceof NarrativeChangeConflictError &&
            !shape.narrativeChanges.unresolved.some((row) => row.kind === "hard_conflict")
          ) {
            usedNarratorFallback = true;
            b.notes.push(`辅助模型校正后仍有冲突，已切换主模型兜底同步：${retryMessage}`);
            shape = await requestExtractShape(
              ctx,
              speech,
              { kind: "heal", failure: retryMessage, shape },
              { purpose: "narrator" },
            );
            await ctx.onExtractProgress?.(progress());
            b.checkAborted();
            const fallbackNoteCount = b.notes.length;
            try {
              return settleAttempt(shape);
            } catch (fallbackError) {
              b.notes.splice(fallbackNoteCount);
              const fallbackMessage =
                fallbackError instanceof Error ? fallbackError.message : String(fallbackError);
              await ctx.onExtractProgress?.({ ...progress(), settlementFailure: fallbackMessage });
              throw new NarratorStageError(
                "extract",
                `已保留正文，状态同步失败。${fallbackMessage}`,
                true,
                "narrated",
              );
            }
          }
          await ctx.onExtractProgress?.({ ...progress(), settlementFailure: retryMessage });
          throw new NarratorStageError(
            "extract",
            `已保留正文，状态同步失败。${retryMessage}`,
            true,
            "narrated",
          );
        }
      } catch (healError) {
        if (
          healError instanceof NarratorStageError ||
          healError instanceof NarratorBlockedError ||
          healError instanceof NarratorAbortedError
        ) {
          throw healError;
        }
        b.checkAborted();
        const healMessage = healError instanceof Error ? healError.message : String(healError);
        await ctx.onExtractProgress?.({ ...progress(), settlementFailure: healMessage });
        throw new NarratorStageError(
          "extract",
          `已保留正文，状态同步失败。${healMessage}`,
          true,
          "narrated",
        );
      }
    }
    const message = error instanceof Error ? error.message : String(error);
    if (!saved) await ctx.onExtractProgress?.({ ...progress(), settlementFailure: message });
    throw new NarratorStageError(
      "extract",
      `已保留正文，状态同步失败。${message}`,
      !saved,
      saved ? "extracted" : "narrated",
    );
  }
}
