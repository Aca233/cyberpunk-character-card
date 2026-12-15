import { projectState } from "../../game";
import { type ExtractShape, narrativeContract, readExtractShape } from "../block";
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

export async function requestExtractShape(
  ctx: ExtractStageContext,
  speech: ReturnType<typeof extractSpeech>,
  lookup?: { context: string; shape: ExtractShape },
): Promise<ExtractShape> {
  const { deps, world, records, plan, extras, preparedData, narrative, b } = ctx;
  const previous = deps.checkpoint?.narrated?.extractProgress;
  deps.onStage?.({
    stage: "extract",
    label: "同步状态",
    detail: lookup ? "从本轮原始存档补查对象身份" : "按定稿正文记录本轮实际变化",
  });
  const window = deps.auxContextWindow ?? deps.contextWindow ?? DEFAULT_WINDOW;
  const output = deps.auxMaxOutputTokens ?? Math.max(1, Math.min(16384, Math.floor(window / 4)));
  const responseFormat = responseJsonSchema("extract", narrativeContract.schema, {
    descriptions: false,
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
      { newNpcLikely: !!preparedData.newNpcLikely, speech },
    );
    const messages = [...prompt.messages];
    if (lookup)
      messages.push({
        role: "user",
        content: `【同一基线补充的对象资料】${lookup.context}\n结合原正文重新给出完整结果。只补齐缺失身份，其余事项照录，仍然无法区分就保留 missing_context。原变化如下。\n${JSON.stringify(lookup.shape)}`,
      });
    else if (previous?.settlementFailure)
      messages.push({
        role: "user",
        content: `【上次同步诊断】${previous.settlementFailure}\n以同一份正文和基线校正原变化，保留其他事项。若原文确有矛盾，继续标明冲突。\n${JSON.stringify(previous.shape)}`,
      });
    return {
      purpose: "aux" as const,
      temperature: EXTRACT_TEMPERATURE,
      reasoningEffort: "minimal" as const,
      maxOutputTokens: output,
      responseFormat,
      messages,
      ...(deps.saveId ? { cacheKey: `cp:${deps.saveId}:extract:fields` } : {}),
    };
  };
  let request = build(false);
  if (requestInputTokens(request) > window - output) {
    request = build(true);
    noteOnce(b.notes, "辅助窗口紧张，已精简配图候选");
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
    const result = await b.readExtract(reply.text, {
      schema: narrativeContract.schema,
      doc: EXTRACT_FORMAT,
      decode: readExtractShape,
    });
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
