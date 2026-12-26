import type { LlmRequest, LlmUsage } from "../../kernel/ports";
import { StateSplitter } from "../block";
import { assertRequestBudget, DEFAULT_WINDOW, requestInputTokens } from "../budget";
import type { NarratedCheckpointData, PreparedCheckpointData } from "../checkpoint";
import { completeFinish, incompleteFinishDetail, isLengthFinish } from "../completion";
import { applyPresetRegex, OOC_PREFIX, sanitizePresetNarrative } from "../preset";
import { ThoughtStreamSplitter } from "../thought";
import { generationError, generationInput, type TurnBuilder } from "./builder";
import {
  addUsage,
  NarratorAbortedError,
  type NarratorDeps,
  NarratorEmptyReplyError,
  ZERO_USAGE,
} from "./types";

export type NarrateStageResult =
  | { readonly kind: "narrated"; readonly data: NarratedCheckpointData }
  | { readonly kind: "blocked"; readonly reason: string }
  | {
      readonly kind: "draft";
      readonly text: string;
      readonly thought: string | undefined;
      readonly usage: LlmUsage | undefined;
      readonly reason: string;
    };

/** 写正文：流式生成、思考分离、酒馆预设正则清洗与完整性判定 */
export async function runNarrateStage(
  deps: NarratorDeps,
  preparedData: PreparedCheckpointData,
  b: TurnBuilder,
): Promise<NarrateStageResult> {
  const {
    narrateMessages,
    maxOutputTokens,
    sampling,
    presetName,
    narrationPreset: preset,
  } = preparedData;

  let usage: LlmUsage | undefined;
  const addNarrator = (u: LlmUsage | undefined) => {
    if (u) usage = addUsage(usage ?? ZERO_USAGE, u);
  };

  const splitter = new StateSplitter();
  const thoughtSplitter = new ThoughtStreamSplitter();
  let nativeThought = "";
  let narrativeIssue: string | undefined;
  let narrativeComplete = false;
  let narrativeError: unknown;
  let narrativeFinishReason = "";
  const narrativeRequest: LlmRequest = {
    purpose: "narrator",
    messages: narrateMessages,
    ...(sampling.temperature !== undefined ? { temperature: sampling.temperature } : {}),
    ...(sampling.topP !== undefined ? { topP: sampling.topP } : {}),
    ...(sampling.topK !== undefined ? { topK: sampling.topK } : {}),
    maxOutputTokens,
    ...(deps.saveId ? { cacheKey: `cp:${deps.saveId}:narrate` } : {}),
  };
  const narrativeStep = b.beginStep("narrate", "生成正文", generationInput(narrativeRequest), {
    estimatedInputTokens: requestInputTokens(narrativeRequest),
  });
  const emitBody = (chunk: string) => {
    if (chunk === "") return;
    b.appendStep(narrativeStep, "output", chunk);
    deps.onText?.(chunk);
  };
  const emitBodyChunk = (chunk: string) => {
    // 思考中可能讨论交接单/状态块的写法，协议拆分器只能看见思考之外的文本。
    const piece = thoughtSplitter.push(chunk);
    if (piece.thought !== "") {
      deps.onThought?.(piece.thought);
      b.appendStep(narrativeStep, "thought", piece.thought);
    }
    if (piece.text !== "") emitBody(splitter.push(piece.text));
  };
  b.checkAborted();
  deps.onStage?.({
    stage: "narrate",
    label: "生成正文",
    detail: presetName ? `流式生成（预设「${presetName}」）` : "流式生成剧情",
  });
  try {
    assertRequestBudget(
      narrativeRequest,
      deps.contextWindow ?? DEFAULT_WINDOW,
      maxOutputTokens,
      "正文阶段",
    );
    for await (const event of deps.llm.stream(narrativeRequest, deps.signal)) {
      b.checkAborted();
      b.observeModelEvent(narrativeStep, event);
      if (event.type === "thought") {
        if (event.text !== "") {
          nativeThought += event.text;
          b.appendStep(narrativeStep, "thought", event.text);
          deps.onThought?.(event.text);
        }
      } else if (event.type === "text") {
        emitBodyChunk(event.text);
      } else if (event.type === "blocked") {
        b.finishStep(narrativeStep, "blocked", { error: event.reason });
        return { kind: "blocked", reason: event.reason };
      } else if (event.type === "done") {
        narrativeFinishReason = event.finishReason;
        addNarrator(event.usage);
        narrativeComplete = completeFinish(event.finishReason);
        if (!narrativeComplete) {
          if (isLengthFinish(event.finishReason)) {
            const usedOut = event.usage?.outputTokens ?? usage?.outputTokens;
            const stat =
              usedOut !== undefined
                ? `${usedOut}/${maxOutputTokens} tokens`
                : `上限 ${maxOutputTokens} tokens`;
            narrativeIssue = `正文未完整生成（输出达到上限：${stat}，${event.finishReason}），已保存草稿；本轮未推进世界，请调大最大输出上限或重新生成。`;
          } else {
            narrativeIssue = `正文未完整生成（${incompleteFinishDetail(event.finishReason, event)}），已保存草稿；本轮未推进世界，请检查模型连接后重新生成。`;
          }
        }
      }
    }
  } catch (error) {
    b.failStep(narrativeStep, error);
    b.checkAborted();
    if (error instanceof NarratorAbortedError) throw error;
    narrativeError = error;
  }
  b.checkAborted();
  const thoughtSplit = thoughtSplitter.finish();
  if (thoughtSplit.restThought !== "") {
    deps.onThought?.(thoughtSplit.restThought);
    b.appendStep(narrativeStep, "thought", thoughtSplit.restThought);
  }
  if (thoughtSplit.restText !== "") emitBody(splitter.push(thoughtSplit.restText));
  const { rest, block, ledger, narrative: rawBody } = splitter.finish();
  emitBody(rest);
  const mergedThought = [nativeThought.trim(), thoughtSplit.thought]
    .filter((part) => part !== "")
    .join("\n\n");
  const thought = mergedThought !== "" ? mergedThought : undefined;
  const rawSanitized = sanitizePresetNarrative(rawBody);
  // 场外控制前缀由模型原始定稿决定，绝不交给用户预设正则增删。
  const rawIsOoc = rawSanitized.startsWith(OOC_PREFIX);
  let narrative: string;
  let wiped = false;
  let regexAltered = false;
  if (!rawSanitized) {
    narrative = "";
  } else if (rawIsOoc) {
    const innerRaw = rawSanitized.slice(OOC_PREFIX.length);
    const regexCleaned = preset ? applyPresetRegex(innerRaw, preset).trim() : innerRaw;
    wiped = preset !== null && regexCleaned === "" && innerRaw.trim() !== "";
    const cleanedInner = sanitizePresetNarrative(wiped ? innerRaw : regexCleaned);
    narrative = cleanedInner ? `${OOC_PREFIX}${cleanedInner}` : "";
    regexAltered = preset !== null && !wiped && cleanedInner !== innerRaw.trim();
  } else {
    const regexCleaned = preset ? applyPresetRegex(rawBody, preset).trim() : rawBody;
    wiped = preset !== null && regexCleaned === "" && rawBody.trim() !== "";
    let cleaned = sanitizePresetNarrative(wiped ? rawBody : regexCleaned);
    if (cleaned.startsWith(OOC_PREFIX)) {
      cleaned = sanitizePresetNarrative(cleaned.slice(OOC_PREFIX.length));
      if (cleaned === "") cleaned = rawSanitized;
      b.notes.push("预设正则尝试为普通剧情添加【场外回答】前缀，已拦截该控制前缀");
    }
    narrative = cleaned;
    regexAltered = preset !== null && !wiped && narrative !== rawSanitized;
  }
  if (preset && rawSanitized && !narrative) {
    wiped = true;
    narrative = rawSanitized;
  }
  if (wiped) b.notes.push("预设正则会把整段正文清空，这一轮没套正则，用的是原文");
  else if (regexAltered) b.notes.push("正文按预设正则清理过（思维链、标签等）");
  if (narrative === "") {
    if (narrativeError) throw narrativeError;
    const error = new NarratorEmptyReplyError("模型没有返回正文，可以重试");
    b.failStep(narrativeStep, error);
    throw error;
  }
  if (narrativeError) {
    narrativeComplete = false;
    const timedOut = narrativeError instanceof Error && narrativeError.name === "LlmTimeoutError";
    narrativeIssue = `正文生成${timedOut ? "超时" : "中断"}（${generationError(narrativeError)}），已保存收到的草稿；本轮未推进世界，请检查连接或输出配置后重新生成。`;
  }
  if (block !== null) b.notes.push("正文末尾带了指令块，已经去掉；状态按抽取结算");

  if (!narrativeComplete || narrativeIssue) {
    const reason = narrativeIssue ?? "正文没有正常结束，已保存草稿；本轮未推进世界，请重新生成。";
    b.finishStep(narrativeStep, "error", {
      error: reason,
      finishReason: narrativeFinishReason,
      ...(usage ? { usage } : {}),
    });
    b.drop("正文", null, reason, "format");
    return { kind: "draft", text: narrative, thought, usage, reason };
  }

  b.finishStep(narrativeStep, "complete", {
    result: "正文已定稿",
    finishReason: narrativeFinishReason,
    ...(usage ? { usage } : {}),
  });

  return {
    kind: "narrated",
    data: {
      narrative,
      ...(ledger !== null ? { ledger } : {}),
      ...(thought !== undefined ? { thought } : {}),
      usage,
      notes: [...b.notes],
      dropped: [...b.dropped],
    },
  };
}
