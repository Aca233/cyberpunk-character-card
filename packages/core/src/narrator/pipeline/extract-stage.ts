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
import { extractSpeech } from "../speech";
import type { ExtractStageContext } from "./extract-context";
import { lookupMissingContext, requestExtractShape } from "./extract-request";
import { settleNarrative, withOnsiteMeetings } from "./extract-settlement";

export type { ExtractStageContext } from "./extract-context";

/** 补查只用于补足缺失项，整包替换前逐笔保留首次已确定的内容，包括同额的独立变化。 */
function preservesKnownChanges(original: ExtractShape, next: ExtractShape) {
  for (const key of ["updates", "creates", "removals", "facts"] as const) {
    const remaining = [...next.narrativeChanges[key]];
    for (const entry of original.narrativeChanges[key]) {
      const index = remaining.findIndex((candidate) => equalDomainValue(entry, candidate));
      if (index < 0) return false;
      remaining.splice(index, 1);
    }
  }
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
  let shape =
    saved?.shape ??
    reusable ??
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
  if (!saved && !reusable && !preparedData.ooc) await ctx.onExtractProgress?.(progress());
  if (!saved && !preparedData.ooc) {
    const context = lookupMissingContext(ctx, shape);
    if (context) {
      const expanded = await requestExtractShape(ctx, speech, { context, shape });
      const preserved = preservesKnownChanges(shape, expanded);
      if (preserved) shape = expanded;
      if (
        !preserved ||
        shape.narrativeChanges.unresolved.some((row) => row.kind === "missing_context")
      ) {
        const missing = preserved
          ? shape.narrativeChanges.unresolved.map((row) => row.reason).join("；")
          : "补查遗漏或更改了已经明确的变化";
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
  const noteCount = b.notes.length;
  try {
    // 已结算的断点直接重演保存的变化；新结算才按定稿补全，并随 shape 一起保存。
    const complete =
      saved || preparedData.ooc || ctx.inFlashback
        ? shape
        : withOnsiteMeetings(ctx, shape, npcs, speech.lines);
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
  } catch (error) {
    b.notes.splice(noteCount);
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
