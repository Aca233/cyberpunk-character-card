import { responseJsonSchema } from "../doc";
import {
  MacroOffscreenDocSchema,
  OFFSCREEN_TEMPERATURE,
  SocialOffscreenDocSchema,
} from "../offscreen";
import { SUMMARY_TEMPERATURE, SummaryDocSchema } from "../summary";
import type { PostTurnContext } from "./postturn-context";
import type { PostTurnMemoryPlan } from "./postturn-memory";
import type { PostTurnOffscreenPlan } from "./postturn-offscreen-plan";

/** 保留三路网络请求的并行边界；这里只负责请求，不采纳事实。 */
export async function requestPostTurnSupplements(
  ctx: PostTurnContext,
  offscreen: PostTurnOffscreenPlan,
  memory: PostTurnMemoryPlan,
) {
  const { deps, b } = ctx;
  const { macroBatch, socialBatch } = offscreen;
  const { fallbackSummaryMessages } = memory;
  const macroReady = macroBatch?.kind === "ready";
  const socialReady = socialBatch?.kind === "ready";
  const summaryReady = fallbackSummaryMessages !== undefined;

  if (macroReady || socialReady || summaryReady) {
    if ((macroReady || socialReady) && summaryReady) {
      deps.onStage?.({
        stage: "offscreen",
        label: "⑥+⑦ 场外演化与场景摘要",
        detail: "并行推演世界局势并归档本场摘要",
      });
    } else if (macroReady || socialReady) {
      deps.onStage?.({
        stage: "offscreen",
        label: "⑥ 场外世界推演",
        detail:
          macroReady && socialReady
            ? "并行推演宏观局势与人物社交"
            : macroReady
              ? "推演城中局势、新闻与商家经营"
              : "推演人物近况、关系与私信",
      });
    } else {
      deps.onStage?.({
        stage: "summary",
        label: "⑦ 整理场景摘要",
        detail: "归档本场记忆与锚点",
      });
    }

    const [macroReply, socialReply, resolvedSummaryReply] = await Promise.all([
      macroBatch?.kind === "ready"
        ? b.supplement({
            purpose: "aux",
            temperature: OFFSCREEN_TEMPERATURE,
            reasoningEffort: "minimal",
            maxOutputTokens: macroBatch.maxOutputTokens,
            messages: macroBatch.messages,
            responseFormat: responseJsonSchema("offscreen_macro", MacroOffscreenDocSchema),
            ...(deps.saveId ? { cacheKey: `cp:${deps.saveId}:offscreen-macro` } : {}),
          })
        : Promise.resolve(undefined),
      socialBatch?.kind === "ready"
        ? b.supplement({
            purpose: "aux",
            temperature: OFFSCREEN_TEMPERATURE,
            reasoningEffort: "minimal",
            maxOutputTokens: socialBatch.maxOutputTokens,
            messages: socialBatch.messages,
            responseFormat: responseJsonSchema("offscreen_social", SocialOffscreenDocSchema),
            ...(deps.saveId ? { cacheKey: `cp:${deps.saveId}:offscreen-social` } : {}),
          })
        : Promise.resolve(undefined),
      fallbackSummaryMessages !== undefined
        ? b.supplement({
            purpose: "aux",
            temperature: SUMMARY_TEMPERATURE,
            reasoningEffort: "minimal",
            messages: fallbackSummaryMessages,
            responseFormat: responseJsonSchema("summary", SummaryDocSchema),
            ...(deps.saveId ? { cacheKey: `cp:${deps.saveId}:summary` } : {}),
          })
        : Promise.resolve(undefined),
    ]);
    return { macroReply, socialReply, summaryReply: resolvedSummaryReply };
  }
  return { macroReply: undefined, socialReply: undefined, summaryReply: undefined };
}

export type PostTurnSupplements = Awaited<ReturnType<typeof requestPostTurnSupplements>>;
