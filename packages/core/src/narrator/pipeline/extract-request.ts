import { projectState } from "../../game";
import {
  type ExtractShape,
  ExtractWireDocSchema,
  extractWireContract,
  readExtractShape,
} from "../block";
import { DEFAULT_WINDOW, requestInputTokens } from "../budget";
import { NarratorStageError } from "../checkpoint";
import { responseJsonSchema } from "../doc";
import { buildExtractPrompt, EXTRACT_FORMAT, EXTRACT_TEMPERATURE } from "../prompts";
import { missingEntityContext } from "../prompts/auxiliary-context";
import type { extractSpeech } from "../speech";
import type { ExtractStageContext } from "./extract-context";
import { addUsage, NarratorBlockedError, NarratorIncompleteReplyError, noteOnce } from "./types";

export function lookupMissingContext(ctx: ExtractStageContext, shape: ExtractShape) {
  const unresolved = shape.narrativeChanges.unresolved;
  if (unresolved.some((row) => row.kind === "hard_conflict")) return undefined;
  const query = unresolved
    .filter((row) => row.kind === "missing_context")
    .map((row) => [row.target?.id, row.reason, ...(row.evidence ?? [])].join(" "))
    .join("\n");
  if (!query) return undefined;
  const data = ctx.deps.data ?? {};
  return missingEntityContext(ctx.world, projectState(ctx.world, ctx.records, data), data, query);
}

export type ExtractRetryContext =
  | { readonly kind: "lookup"; readonly context: string; readonly shape: ExtractShape }
  | { readonly kind: "heal"; readonly failure: string; readonly shape: ExtractShape };

export type ExtractRequestOptions = {
  readonly purpose?: "aux" | "narrator";
};

export async function requestExtractShape(
  ctx: ExtractStageContext,
  speech: ReturnType<typeof extractSpeech>,
  retry?: ExtractRetryContext,
  options?: ExtractRequestOptions,
): Promise<ExtractShape> {
  const { deps, world, records, plan, extras, preparedData, narrative, b } = ctx;
  const purpose = options?.purpose ?? "aux";
  const isFallback = purpose === "narrator";
  const previous = deps.checkpoint?.narrated?.extractProgress;
  deps.onStage?.({
    stage: "extract",
    label: isFallback ? "主模型兜底同步" : retry?.kind === "heal" ? "校正状态冲突" : "同步状态",
    detail: isFallback
      ? retry?.kind === "heal"
        ? "辅助模型校正受阻，已切换主模型重新校正本轮变化"
        : "辅助模型同步受阻，已切换主模型兜底同步"
      : retry?.kind === "lookup"
        ? "从本轮原始存档补查对象身份"
        : retry?.kind === "heal"
          ? "按结算诊断自动修正本轮变化"
          : "按定稿正文记录本轮实际变化",
  });
  const window = isFallback
    ? (deps.contextWindow ?? DEFAULT_WINDOW)
    : (deps.auxContextWindow ?? deps.contextWindow ?? DEFAULT_WINDOW);
  const output =
    (isFallback ? undefined : deps.auxMaxOutputTokens) ??
    Math.max(1, Math.min(16384, Math.floor(window / 4)));
  const responseFormat = responseJsonSchema("extract", extractWireContract.schema, {
    descriptions: true,
    sparseSchema: ExtractWireDocSchema,
  });
  const build = (compactCatalogs: boolean) => {
    const prompt = buildExtractPrompt(
      world,
      records,
      plan,
      {
        ...extras,
        compactCatalogs,
        decided: preparedData.decided,
        recalled: [...preparedData.recalled, ...preparedData.expanded],
      },
      narrative,
      { newNpcLikely: !!preparedData.newNpcLikely, speech, ledger: ctx.ledger },
    );
    const messages = [...prompt.messages];
    if (retry?.kind === "lookup") {
      const unresolvedMissing = retry.shape.narrativeChanges.unresolved.filter(
        (row) => row.kind === "missing_context",
      );
      messages.push({
        role: "user",
        content: `【同一基线补充的对象资料】${retry.context}\n请仅针对以下待确认项补充对应域的增量变化（如 people/items/world/society/facts 等，已确认的其他变化无需重复输出）；仍无法区分的项保留在 unresolved。\n待确认项：${JSON.stringify(unresolvedMissing)}`,
      });
    } else if (retry?.kind === "heal") {
      messages.push({
        role: "user",
        content: `【本次同步诊断】${retry.failure}\n请以同一份正文和结算前快照按分桶格式重新给出修正后的完整变化，保留其他已确认事项。若原文确有不可调和矛盾，将其放入 unresolved(hard_conflict)。\n原变化如下：\n${JSON.stringify(retry.shape)}`,
      });
    } else if (previous?.settlementFailure) {
      messages.push({
        role: "user",
        content: `【上次同步诊断】${previous.settlementFailure}\n以同一份正文和基线按分桶格式校正原变化，保留其他事项。若原文确有矛盾，继续标明冲突。\n${JSON.stringify(previous.shape)}`,
      });
    }
    return {
      purpose,
      temperature: EXTRACT_TEMPERATURE,
      reasoningEffort: "minimal" as const,
      maxOutputTokens: output,
      responseFormat,
      messages,
      ...(deps.saveId
        ? {
            cacheKey: isFallback
              ? `cp:${deps.saveId}:extract:narrator-fallback`
              : `cp:${deps.saveId}:extract:bucketed`,
          }
        : {}),
    };
  };
  let request = build(false);
  if (requestInputTokens(request) > window - output) {
    request = build(true);
    noteOnce(b.notes, "辅助窗口紧张，已切换为精简目录模式");
  }
  const tokens = requestInputTokens(request);
  if (tokens > window - output)
    throw new NarratorStageError(
      "extract",
      `已保留正文。同步需要 ${tokens} 输入和 ${output} 输出，超过辅助窗口 ${window}，请调整窗口或输出上限后重试。`,
      true,
      "narrated",
    );
  b.groundExtractRepair(request.messages[1]?.content ?? narrative);
  try {
    const reply = await b.call(request);
    if ("blocked" in reply)
      throw new NarratorBlockedError(`状态同步被拦截，已保留正文。${reply.blocked}`);
    b.auxUsage = addUsage(b.auxUsage, reply.usage);
    if (!reply.text.trim())
      throw new NarratorStageError(
        "extract",
        "辅助模型返回空回复，已保留正文，状态待同步。",
        true,
        "narrated",
      );
    const result = await b.readExtract(
      reply.text,
      {
        schema: extractWireContract.schema,
        doc: EXTRACT_FORMAT,
        decode: readExtractShape,
      },
      purpose,
    );
    if (!result)
      throw new NarratorStageError(
        "extract",
        `已保留正文，状态待同步。${b.dropped.at(-1)?.reason ?? "变化集格式有误"}`,
        true,
        "narrated",
      );
    return result;
  } catch (error) {
    b.checkAborted();
    if (error instanceof NarratorIncompleteReplyError)
      throw new NarratorStageError(
        "extract",
        `已保留正文，状态同步中断。${error.message}`,
        true,
        "narrated",
      );
    throw error;
  }
}
