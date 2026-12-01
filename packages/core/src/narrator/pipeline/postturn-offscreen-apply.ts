import type { ApplyContext } from "../../kernel/system";
import { nextRetrySeq } from "../offscreen";
import type { PostTurnContext } from "./postturn-context";
import type { PostTurnOffscreenPlan } from "./postturn-offscreen-plan";
import { settlePostTurnOffscreenTrack } from "./postturn-offscreen-track";
import type { PostTurnSupplements } from "./postturn-supplements";

/** 依次采纳两路结果；失败与积压只保留在各自的独立通道。 */
export async function settlePostTurnOffscreen(
  ctx: PostTurnContext,
  offscreen: PostTurnOffscreenPlan,
  replies: PostTurnSupplements,
  applyCtx: ApplyContext,
) {
  let currentWorld = offscreen.currentWorld;
  const offscreenPatches = [...offscreen.offscreenPatches];
  const considered = [...offscreen.considered];
  const errors = [...offscreen.errors];
  const remaining = { ...offscreen.remaining };
  let blocked = false;
  const traces: { readonly prompt: string; readonly reply: string }[] = [];
  const retrySeq = nextRetrySeq(offscreen.offscreenRecords);
  const tracks = [
    { track: "macro", batch: offscreen.macroBatch, reply: replies.macroReply },
    { track: "social", batch: offscreen.socialBatch, reply: replies.socialReply },
  ] as const;
  for (const { track, batch, reply } of tracks) {
    if (batch?.kind !== "ready" || reply === undefined) continue;
    const result = await settlePostTurnOffscreenTrack(
      ctx,
      offscreen,
      { track, batch, reply, world: currentWorld, previousErrors: errors, retrySeq },
      applyCtx,
    );
    currentWorld = result.world;
    offscreenPatches.push(...result.patches);
    considered.push(...result.considered);
    errors.push(...result.errors);
    remaining[track] ||= result.remaining;
    blocked ||= result.blocked;
    traces.push(result.trace);
  }
  const offscreenTrace =
    traces.length > 0
      ? {
          prompt: traces.map((trace) => trace.prompt).join("\n\n---\n\n"),
          reply: traces.map((trace) => trace.reply).join("\n\n---\n\n"),
        }
      : undefined;
  return { currentWorld, offscreenPatches, considered, errors, remaining, blocked, offscreenTrace };
}
