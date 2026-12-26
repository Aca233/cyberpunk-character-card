import type {
  AbortSignalLike,
  LlmClient,
  LlmEvent,
  LlmMessage,
  LlmRequest,
  LlmUsage,
} from "@cp/core";
import type { Profile } from "../config";
import { EmptyReplyError } from "./empty-reply";
import {
  AbortedError,
  errorDetail,
  post,
  readSse,
  statusError,
  toAbortSignal,
  UpstreamError,
} from "./http";
import { supportsOpenAiStrictSchema } from "./json-schema";
import { checkTextFallback, hasUsableText, outputLimit } from "./model-limits";
import { isBlockedResponse } from "./response-guard";
import { messagesForSchema } from "./schema-messages";
import { markLlmConnected } from "./stream-watchdog";

/** OpenAI 兼容接口（/chat/completions）：OpenAI 本身、New API 一类中转站、Ollama 都走这里 */

const DEFAULT_BASE: Record<"openai" | "ollama", string> = {
  openai: "https://api.openai.com/v1",
  ollama: "http://127.0.0.1:11434/v1",
};

/** 有的中转站在上游失败时仍回 200，把错误写成正文，例如 `[Upstream Error 500]: {...}` */
const UPSTREAM_ERROR_TEXT = /^\s*\[Upstream Error (\d{3})\]\s*:?\s*/i;
const UPSTREAM_ERROR_PREFIX = "[upstream error";

/** 不完整的错误前缀也先扣住；正常正文一旦排除该前缀就立即放出，避免短草稿在断流时丢失。 */
function possibleUpstreamErrorHead(text: string): boolean {
  const head = text.trimStart().toLowerCase();
  return UPSTREAM_ERROR_PREFIX.startsWith(head) || head.startsWith(UPSTREAM_ERROR_PREFIX);
}

interface ChatChunk {
  readonly choices?: readonly {
    readonly index?: number;
    readonly delta?: {
      readonly content?: string | null;
      readonly refusal?: string | null;
      readonly reasoning_content?: string | null;
      readonly reasoning?: string | null;
      readonly thinking?: string | null;
    };
    readonly finish_reason?: string | null;
  }[];
  readonly usage?: {
    readonly prompt_tokens?: number;
    readonly completion_tokens?: number;
    readonly completion_tokens_details?: { readonly reasoning_tokens?: number } | null;
    readonly prompt_tokens_details?: { readonly cached_tokens?: number } | null;
    readonly prompt_cache_hit_tokens?: number;
    readonly cache_read_input_tokens?: number;
    readonly cache_creation_input_tokens?: number;
  } | null;
  readonly error?: {
    readonly message?: unknown;
    readonly code?: string | number | null;
    readonly type?: string | number | null;
  };
}

function normalizeErrorField(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function hostOf(profile: Profile): string | undefined {
  if (!profile.baseUrl) return profile.type === "openai" ? "api.openai.com" : undefined;
  try {
    return new URL(profile.baseUrl).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

function isOfficialOpenAi(profile: Profile): boolean {
  return profile.type === "openai" && hostOf(profile) === "api.openai.com";
}

function isOpenRouter(profile: Profile): boolean {
  return profile.type === "openai" && hostOf(profile) === "openrouter.ai";
}

/**
 * 中转站常给上游型号加路由或自定义前缀（`google/`、`[满血]`、`gcli-`、`假流式-` 等）；
 * 取最后一段路径后，再从已知家族名在非字母数字边界处起截取，认不出时原样返回。
 */
const KNOWN_FAMILY_START = /(?:^|[^a-z0-9])((?:gemini-|gpt-5|o[134](?:[-.]|$)|deepseek-|dsv4).*)$/i;

function upstreamModelName(model: string): string {
  const last = model.split("/").at(-1) ?? model;
  return KNOWN_FAMILY_START.exec(last)?.[1] ?? last;
}

/** 兼容接口仅向已识别的思考模型发送强度，不猜未知型号的支持范围。 */
function modelReasoningEffort(profile: Profile, request: LlmRequest): string | undefined {
  if (profile.type !== "openai") return undefined;
  const raw = request.reasoningEffort ?? profile.thinkingLevel;
  const model = upstreamModelName(profile.model);
  const deepseekV4 =
    /^(?:deepseek-v4|dsv4)(?:\.\d+)?(?:-|$)/i.test(model) || /^deepseek-flash(?:-|$)/i.test(model);
  if (deepseekV4) {
    // V4 的 off/minimal 映射到 low，medium 映射到 high；正文未指定时仍遵循上游默认。
    if (raw === "off" || raw === "minimal") return "low";
    if (raw === "medium") return "high";
    return raw;
  }
  if (/^(?:models\/)?gemini-(?:3(?:\.\d+)?|4(?:\.\d+)?)(?:-|$)/i.test(model)) {
    if (raw === "off") return /flash/i.test(model) ? "minimal" : "low";
    if (raw === "minimal" && !/flash/i.test(model)) return "low";
    return raw;
  }
  if (/^(?:models\/)?gemini-2\.5(?:-|$)/i.test(model)) {
    const isFlash = /flash/i.test(model);
    if (profile.thinkingLevel === "off") return isFlash ? "none" : "low";
    if (profile.thinkingLevel === "minimal") return isFlash ? "minimal" : "low";
    if (profile.thinkingLevel === undefined && request.reasoningEffort === "minimal") {
      return isFlash ? "none" : undefined;
    }
    return profile.thinkingLevel;
  }
  if (/^gpt-5(?:[-.]|$)/i.test(model) && raw !== undefined) {
    return raw === "off" ? "minimal" : raw;
  }
  if (/^(?:o1|o3|o4)(?:[-.]|$)/i.test(model) && raw !== undefined) {
    return raw === "off" || raw === "minimal" ? "low" : raw;
  }
  return undefined;
}

/** 仅向官方 OpenAI 或用户显式开启 promptCacheMode:"on" 的非 Claude 端点附加 prompt_cache_key */
function supportsPromptCacheKey(profile: Profile): boolean {
  if (profile.type !== "openai" || profile.promptCacheMode === "off") return false;
  if (isOfficialOpenAi(profile)) return true;
  return profile.promptCacheMode === "on" && !/claude/i.test(profile.model);
}

/** OpenRouter 或用户显式开启的中转站 Claude 模型支持在 OpenAI 兼容消息块上透传 cache_control（不改消息顺序与预设深度） */
function relayClaudeCacheControl(
  profile: Profile,
): { readonly type: "ephemeral"; readonly ttl?: "1h" } | undefined {
  if (profile.type !== "openai" || profile.promptCacheMode === "off") return undefined;
  if (!/claude/i.test(profile.model)) return undefined;
  if (profile.promptCacheMode !== "on" && !isOpenRouter(profile)) return undefined;
  return profile.cacheTtl === "1h" ? { type: "ephemeral", ttl: "1h" } : { type: "ephemeral" };
}

const SEMI_STATIC_SYSTEM_PREFIX = /^(?:【前情】|【最近几轮)/;

export function chatCompletionsUrl(profile: Profile): string {
  const base = profile.baseUrl ?? DEFAULT_BASE[profile.type === "ollama" ? "ollama" : "openai"];
  return `${base.replace(/\/+$/, "")}/chat/completions`;
}

/** 把写成正文的上游错误转成报错；取出状态码和 message，原文只留开头一段 */
function textAsError(provider: string, text: string): UpstreamError {
  const match = UPSTREAM_ERROR_TEXT.exec(text);
  const status = Number(match?.[1] ?? 502);
  const rest = text.slice(match?.[0].length ?? 0).trim();
  let detail = rest.slice(0, 200);
  try {
    const json = JSON.parse(rest) as { message?: unknown };
    if (typeof json.message === "string" && json.message !== "") detail = json.message;
  } catch {
    // 不是 JSON 就用原文开头
  }
  return new UpstreamError(
    `${provider} 的上游服务出错（${status}）：${detail}。这是中转站那边的问题，可以稍后重试，或在中转站后台检查渠道`,
    status,
    status >= 500 || status === 429,
  );
}

/** 记住当前会话里明确不支持 json_schema 或 json_object 的端点+模型，避免后续请求反复先 400 再降级。 */
type OpenAiJsonMode = "json_schema" | "json_object" | "none";
const jsonModeFallback = new Map<string, OpenAiJsonMode>();

function jsonModeKey(profile: Profile): string {
  return `${chatCompletionsUrl(profile)}::${profile.model}`;
}

function isResponseFormatRejected(status: number, message: string): boolean {
  if (status !== 400 && status !== 422) return false;
  return /(?:response_format|json_schema|json_object|structured\s+output).{0,90}(?:unsupported|not supported|not (?:an? )?allowed|is not available)|(?:does not support|unsupported|unknown (?:parameter|field)|unrecognized (?:parameter|field)).{0,90}(?:response_format|json_schema|json_object|structured\s+output)/i.test(
    message,
  );
}

/** 清理 JSON Schema 中部分 OpenAI 兼容服务端不认的元字段（$schema 等），保留全部结构定义 */
function cleanOpenAiJsonSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const { $schema: _s, ...rest } = schema;
  return rest;
}

function buildOpenAiResponseFormat(
  request: LlmRequest,
  mode: OpenAiJsonMode,
  strictSchema: boolean,
): Record<string, unknown> | undefined {
  if (request.responseFormat?.type !== "json" || mode === "none") return undefined;
  if (
    mode === "json_schema" &&
    (request.responseFormat.schema || request.responseFormat.sparseSchema)
  ) {
    const selectedSchema = strictSchema
      ? request.responseFormat.schema
      : (request.responseFormat.sparseSchema ?? request.responseFormat.schema);
    if (!selectedSchema) return { type: "json_object" };
    return {
      type: "json_schema",
      json_schema: {
        name:
          (request.responseFormat.name ?? "output").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64) ||
          "output",
        // Only a closed, already-required wire contract is safe for native strict.
        // Relay/model compatibility and optional/null semantics must not be guessed.
        strict: strictSchema,
        schema: cleanOpenAiJsonSchema(selectedSchema),
      },
    };
  }
  return { type: "json_object" };
}

export function openAiClient(profile: Profile, apiKey: string | undefined): LlmClient {
  const provider = `方案「${profile.name}」`;
  return {
    async *stream(request: LlmRequest, signalLike?: AbortSignalLike): AsyncGenerator<LlmEvent> {
      const signal = toAbortSignal(signalLike);
      if (signal?.aborted) throw new AbortedError();
      const maxTokens = outputLimit(profile, request);
      const temperature = request.temperature ?? profile.temperature;
      const topP = request.topP ?? profile.topP;
      const reasoningEffort = modelReasoningEffort(profile, request);
      const relayCache = relayClaudeCacheControl(profile);
      // 严禁重排消息顺序或修改预设注入深度；只在原位为静态 system 末尾、半静态前情与历史末尾附带 cache_control。
      let lastStaticSystemIdx = -1;
      let recapSystemIdx = -1;
      let lastRecentSystemIdx = -1;
      if (relayCache) {
        let inSemi = false;
        for (let i = 0; i < request.messages.length; i += 1) {
          const msg = request.messages[i];
          if (msg?.role !== "system") break;
          if (msg.content.trim() === "") continue;
          if (!inSemi && !SEMI_STATIC_SYSTEM_PREFIX.test(msg.content)) {
            lastStaticSystemIdx = i;
          } else {
            inSemi = true;
            if (recapSystemIdx < 0 && msg.content.startsWith("【前情】")) recapSystemIdx = i;
            lastRecentSystemIdx = i;
          }
        }
      }
      const nonSystemCount = request.messages.filter((m) => m.role !== "system").length;
      const historyTailIdx = relayCache && nonSystemCount >= 3 ? request.messages.length - 2 : -1;
      const formatMessages = (messages: readonly LlmMessage[]) =>
        messages.map((m, idx) => {
          const markCache =
            relayCache !== undefined &&
            (idx === lastStaticSystemIdx ||
              idx === recapSystemIdx ||
              (historyTailIdx < 0 && idx === lastRecentSystemIdx) ||
              idx === historyTailIdx);
          if (m.role === "user" && m.images?.length) {
            return {
              role: m.role,
              content: [
                ...m.images.map((img) => ({
                  type: "image_url" as const,
                  image_url: { url: `data:${img.mimeType};base64,${img.data}` },
                })),
                {
                  type: "text" as const,
                  text: m.content,
                  ...(markCache ? { cache_control: relayCache } : {}),
                },
              ],
            };
          }
          if (markCache) {
            return {
              role: m.role,
              content: [{ type: "text" as const, text: m.content, cache_control: relayCache }],
            };
          }
          return { role: m.role, content: m.content };
        });
      const baseBody = {
        model: profile.model,
        stream: true,
        stream_options: { include_usage: true },
        ...(maxTokens !== undefined ? { max_tokens: maxTokens } : {}),
        ...(reasoningEffort !== undefined ? { reasoning_effort: reasoningEffort } : {}),
        ...(temperature !== undefined ? { temperature } : {}),
        ...(topP !== undefined ? { top_p: topP } : {}),
        ...(profile.frequencyPenalty !== undefined
          ? { frequency_penalty: profile.frequencyPenalty }
          : {}),
        ...(profile.presencePenalty !== undefined
          ? { presence_penalty: profile.presencePenalty }
          : {}),
        ...(profile.seed !== undefined ? { seed: profile.seed } : {}),
        ...(request.cacheKey && supportsPromptCacheKey(profile)
          ? { prompt_cache_key: request.cacheKey }
          : {}),
        ...(profile.promptCacheMode !== "off" &&
        isOfficialOpenAi(profile) &&
        profile.cacheTtl === "24h"
          ? { prompt_cache_retention: "24h" }
          : {}),
      };
      const headers: Record<string, string> = apiKey ? { authorization: `Bearer ${apiKey}` } : {};
      const url = chatCompletionsUrl(profile);
      const modeKey = jsonModeKey(profile);
      const wantsSchema =
        request.responseFormat?.type === "json" && request.responseFormat.schema !== undefined;
      const strictSchema =
        wantsSchema &&
        isOfficialOpenAi(profile) &&
        !profile.model.startsWith("ft:") &&
        supportsOpenAiStrictSchema(request.responseFormat?.schema ?? {});
      // A relay accepting json_schema does not establish that it enforces the contract.
      // When complete field instructions are available, send that single source of truth
      // with JSON mode instead of hiding it behind an unverified non-strict schema.
      const documentedJson =
        wantsSchema &&
        !strictSchema &&
        request.messages.some((message) => message.schemaFallbackContent !== undefined);
      let currentMode: OpenAiJsonMode =
        request.responseFormat?.type !== "json"
          ? "none"
          : (jsonModeFallback.get(modeKey) ??
            (wantsSchema && !documentedJson ? "json_schema" : "json_object"));
      if (currentMode === "json_schema" && (!wantsSchema || documentedJson))
        currentMode = "json_object";

      let res: Response;
      for (let attempt = 0; ; attempt++) {
        const responseFormat = buildOpenAiResponseFormat(request, currentMode, strictSchema);
        const body = {
          ...baseBody,
          messages: formatMessages(messagesForSchema(request, currentMode === "json_schema")),
          ...(responseFormat ? { response_format: responseFormat } : {}),
        };
        res = await post(provider, url, headers, body, signal);
        markLlmConnected(signal);
        if (res.ok) break;
        const detail = await errorDetail(res);
        if (signal?.aborted) throw new AbortedError();
        if (isBlockedResponse(detail)) {
          yield { type: "blocked", reason: "上游拦截了这段内容" };
          return;
        }
        // 只接受无内容、明确不支持格式参数的错误；一个请求至多协商一次。
        if (
          attempt === 0 &&
          detail.preGeneration &&
          currentMode !== "none" &&
          isResponseFormatRejected(res.status, detail.message) &&
          (currentMode !== "json_schema" || checkTextFallback(profile, request))
        ) {
          const nextMode: OpenAiJsonMode = currentMode === "json_schema" ? "json_object" : "none";
          jsonModeFallback.set(modeKey, nextMode);
          currentMode = nextMode;
          continue;
        }
        throw statusError(provider, res.status, detail.message);
      }
      if (!res.body) throw new UpstreamError(`${provider} 没有返回内容`, res.status);
      const contentType = res.headers.get("content-type")?.toLowerCase() ?? "";
      if (contentType && !contentType.includes("text/event-stream")) {
        if (contentType.includes("json")) {
          const payload: unknown = await res.json().catch(() => undefined);
          if (signal?.aborted) throw new AbortedError();
          if (isBlockedResponse(payload)) {
            yield { type: "blocked", reason: "上游拦截了这段内容" };
            return;
          }
        } else {
          await res.body.cancel().catch(() => {});
        }
        throw new UpstreamError(
          `${provider} 返回了非流式响应（Content-Type：${contentType.slice(0, 80)}），请检查 baseUrl、模型与中转站的流式接口支持`,
          res.status,
        );
      }

      let finishReason = "";
      let upstreamFinishReason: string | undefined;
      let sawSentinel = false;
      let usage: LlmUsage | undefined;
      let output = "";
      let hasThought = false;
      let thinkingTokens: number | undefined;
      // 只扣住仍可能是上游错误的前缀，正常短正文也及时交给上层保草稿。
      let head = "";
      let headState: "pending" | "story" | "error" = "pending";
      try {
        for await (const event of readSse(provider, res.body, signal)) {
          if (event.data === "[DONE]") {
            sawSentinel = true;
            break;
          }
          let chunk: ChatChunk;
          try {
            chunk = JSON.parse(event.data) as ChatChunk;
          } catch {
            throw new UpstreamError(`${provider} 返回了看不懂的数据`, undefined, true);
          }
          if (isBlockedResponse(chunk)) {
            yield { type: "blocked", reason: "上游拦截了这段内容" };
            return;
          }
          if (chunk.error) {
            const code =
              normalizeErrorField(chunk.error.code) || normalizeErrorField(chunk.error.type);
            const msg = normalizeErrorField(chunk.error.message);
            const numericCode =
              typeof chunk.error.code === "number" && Number.isInteger(chunk.error.code)
                ? chunk.error.code
                : /^\d{3}$/.test(code)
                  ? Number(code)
                  : undefined;
            if (numericCode !== undefined && numericCode >= 400 && numericCode <= 599) {
              throw statusError(provider, numericCode, msg);
            }
            throw new UpstreamError(
              `${provider} 生成到一半出错：${msg || code || "未知错误"}`,
              undefined,
              true,
            );
          }
          // 只请求一个候选。兼容单条省略 index 的中转；多条必须能明确定位唯一的 0。
          const choices = chunk.choices ?? [];
          if (
            choices.some((row) =>
              row.index === undefined
                ? choices.length > 1
                : !Number.isSafeInteger(row.index) || row.index < 0,
            ) ||
            choices.filter((row) => row.index === 0).length > 1
          ) {
            throw new UpstreamError(`${provider} 的回复候选编号不明确，未合并多条回复`);
          }
          const choice = choices.find((row) => (row.index ?? 0) === 0);
          if (choice) {
            if (choice.finish_reason) finishReason = choice.finish_reason;
            if (typeof choice.finish_reason === "string" && choice.finish_reason.trim() !== "") {
              upstreamFinishReason = choice.finish_reason;
            }
            const thought =
              choice.delta?.reasoning_content ?? choice.delta?.reasoning ?? choice.delta?.thinking;
            if (thought) {
              if (thought.trim() !== "") hasThought = true;
              yield { type: "thought", text: thought };
            }
            const text = choice.delta?.content;
            if (text) {
              output += text;
              if (headState === "story") {
                yield { type: "text", text };
              } else {
                head += text;
                if (headState === "pending") {
                  if (UPSTREAM_ERROR_TEXT.test(head)) headState = "error";
                  else if (!possibleUpstreamErrorHead(head)) {
                    headState = "story";
                    yield { type: "text", text: head };
                  }
                }
              }
            }
          }
          if (chunk.usage) {
            thinkingTokens =
              chunk.usage.completion_tokens_details?.reasoning_tokens ?? thinkingTokens;
            const cached =
              chunk.usage.prompt_tokens_details?.cached_tokens ??
              chunk.usage.prompt_cache_hit_tokens ??
              chunk.usage.cache_read_input_tokens ??
              usage?.cachedInputTokens;
            const write = chunk.usage.cache_creation_input_tokens ?? usage?.cacheWriteTokens;
            usage = {
              inputTokens: chunk.usage.prompt_tokens ?? usage?.inputTokens ?? 0,
              outputTokens: chunk.usage.completion_tokens ?? usage?.outputTokens ?? 0,
              ...(cached !== undefined ? { cachedInputTokens: cached } : {}),
              ...(write !== undefined ? { cacheWriteTokens: write } : {}),
            };
          }
        }
      } catch (error) {
        // 只补放已排除错误前缀的正文，随后保留原始异常；取消和疑似错误体都不放出。
        if (
          !signal?.aborted &&
          !(error instanceof AbortedError) &&
          headState === "pending" &&
          head.trim() !== "" &&
          !possibleUpstreamErrorHead(head)
        ) {
          yield { type: "text", text: head };
        }
        throw error;
      }
      if (headState !== "story" && UPSTREAM_ERROR_TEXT.test(head))
        throw textAsError(provider, head);
      if (headState === "pending" && head.trim() !== "" && possibleUpstreamErrorHead(head)) {
        throw new UpstreamError(
          `${provider} 返回了不完整的上游错误提示，未作为正文采用`,
          undefined,
          true,
        );
      }
      if (headState === "pending" && head !== "") yield { type: "text", text: head };
      if (signal?.aborted) throw new AbortedError();
      if (!hasUsableText(output)) {
        throw new EmptyReplyError(provider, {
          finishReason,
          maxOutputTokens: maxTokens,
          usage,
          hasThought: hasThought || !!output.trim(),
          thinkingTokens,
        });
      }
      // [DONE] / EOF 只表示传输结束，不能据此补成自然完成；已有正文交上层保草稿。
      yield {
        type: "done",
        finishReason: finishReason || "incomplete",
        ...(upstreamFinishReason !== undefined ? { upstreamFinishReason } : {}),
        termination:
          upstreamFinishReason !== undefined ? "provider" : sawSentinel ? "sentinel" : "eof",
        ...(usage ? { usage } : {}),
      };
    },
  };
}
