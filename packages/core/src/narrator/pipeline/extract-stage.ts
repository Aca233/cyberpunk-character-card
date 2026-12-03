import { type ExtractedCheckpointData, NarratorStageError } from "../checkpoint";
import type { ExtractStageContext } from "./extract-context";
import { reconcileExtractCommands } from "./extract-reconcile";
import { requestExtractShape } from "./extract-request";
import { settleExtractedEvents } from "./extract-settlement";
import { validateExtractedShape } from "./extract-validation";
import { applySaleReconfirmation } from "./sale-reconfirmation-events";

export type { ExtractStageContext } from "./extract-context";

/** ④ 语义事实 → 实体校验 → 指令协调 → 原子结算；每层保留可验证边界。 */
export async function runExtractAndSettleStage(
  ctx: ExtractStageContext,
): Promise<ExtractedCheckpointData> {
  let progress = ctx.deps.checkpoint?.narrated?.extractProgress;
  const shape = await requestExtractShape({
    ...ctx,
    onExtractProgress: async (latest) => {
      progress = latest;
      await ctx.onExtractProgress?.(latest);
    },
  });
  const noteCount = ctx.b.notes.length;
  const droppedCount = ctx.b.dropped.length;
  try {
    const validated = await validateExtractedShape(ctx, applySaleReconfirmation(ctx, shape));
    const reconciled = reconcileExtractCommands(ctx, validated);
    return settleExtractedEvents(ctx, validated, reconciled);
  } catch (error) {
    if (error instanceof NarratorStageError && progress) {
      // 失败尝试的诊断留在生成日志中，不混进下一次重抽后的有效账目。
      ctx.b.notes.splice(noteCount);
      ctx.b.dropped.splice(droppedCount);
      await ctx.onExtractProgress?.({
        ...progress,
        settlementFailure: error.message,
        usage: ctx.b.auxUsage,
        repairs: ctx.b.repairs,
        repairUsage: ctx.b.repairUsage,
      });
    }
    throw error;
  }
}
