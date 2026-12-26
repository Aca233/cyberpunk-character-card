import type { AbortSignalLike, Embedder, EmbedOptions, EmbedTask } from "@cp/core";
import { estimateTokens } from "@cp/core";
import type { Profile, ProviderType } from "../config";
import { AbortedError, errorDetail, statusError, toAbortSignal, UpstreamError } from "./http";
import { relayFetch } from "./relay";
import { isBlockedResponse } from "./response-guard";
import { attemptFor, independentAttempt, TaskJournal } from "./task-stats";

/**
 * 多提供方向量嵌入客户端：
 * - OpenAI 兼容 / Ollama：POST {base}/embeddings（固定分批；400 不重发）
 * - Gemini 原生：POST {base}/models/{model}:batchEmbedContents（支持 RETRIEVAL_QUERY / RETRIEVAL_DOCUMENT）
 * 常规回合调用失败或超时时降级为空数组并回调警告，不阻断回合；
 * 连接测试（probeEmbedding）会直接抛出明确错误并返回向量维度。
 */

const DEFAULT_BASE: Readonly<Record<"openai" | "ollama" | "gemini", string>> = {
  openai: "https://api.openai.com/v1",
  ollama: "http://127.0.0.1:11434/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta",
};

/** 常规回合向量检索单批超时（超时即降级规则检索，避免卡死首字等待）；连接测试仍用较长超时 */
const EMBEDDING_TURN_TIMEOUT_MS = 6_000;
const EMBEDDING_PROBE_TIMEOUT_MS = 15_000;
/** 连续网络失败/超时后的短暂冷却期，避免不可用向量端点每轮白等超时 */
const EMBEDDING_COOLDOWN_MS = 60_000;
/** 默认每批 16 条：兼顾主流中转站与部分模型 16/20/25 条的单批上限，减少首轮 400 重拆 */
const EMBEDDING_BATCH_SIZE = 16;
/** 批次并发度：在确定单批大小后并行发送，冷启动提速 3 倍 */
const EMBEDDING_CONCURRENCY = 3;

const embedCooldownUntil = new Map<string, number>();

export type EmbeddingProviderType = "openai" | "ollama" | "gemini";

export function isEmbeddingProviderType(type: ProviderType): type is EmbeddingProviderType {
  return type === "openai" || type === "ollama" || type === "gemini";
}

export { embeddingModelFor } from "../config";

function normalizedBase(profile: Profile): string | null {
  if (!isEmbeddingProviderType(profile.type)) return null;
  return (profile.baseUrl ?? DEFAULT_BASE[profile.type]).replace(/\/+$/, "");
}

/** 向量缓存隔离键：切换提供方、接口地址或向量模型时自动失效旧维度缓存 */
export function embeddingModelKey(profile: Profile, model: string): string {
  const base = normalizedBase(profile) ?? "";
  const cleanModel = profile.type === "gemini" ? model.replace(/^models\//, "") : model;
  // 老缓存无法回查当时的响应索引，不复用可能已经配错文本的向量。
  return `v2|${profile.type}|${base}|${cleanModel}`;
}

export function embeddingsUrl(profile: Profile, model?: string): string | null {
  if (!isEmbeddingProviderType(profile.type)) return null;
  const base = normalizedBase(profile);
  if (!base) return null;
  if (profile.type === "gemini") {
    const cleanModel = (model ?? profile.embeddingModel ?? profile.model)
      .trim()
      .replace(/^models\//, "");
    if (!cleanModel || cleanModel === "." || cleanModel === ".." || /[/?#\s]/u.test(cleanModel)) {
      return null;
    }
    const parsed = new URL(base);
    if (
      !["http:", "https:"].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash
    ) {
      return null;
    }
    parsed.pathname = `${parsed.pathname.replace(/\/+$/, "")}/models/${encodeURIComponent(cleanModel)}:batchEmbedContents`;
    return parsed.toString();
  }
  return `${base}/embeddings`;
}

interface OpenAiEmbeddingResponse {
  readonly data?: readonly {
    readonly index?: number;
    readonly embedding?: readonly number[];
  }[];
}

interface GeminiBatchEmbedResponse {
  readonly embeddings?: readonly {
    readonly values?: readonly number[];
  }[];
}

function validatedVector(value: unknown): readonly number[] {
  if (!Array.isArray(value) || !value.length || !value.every(Number.isFinite)) {
    throw new UpstreamError("向量接口返回空向量或非有限数值");
  }
  return value;
}

function normalizeOptions(signalOrOptions?: AbortSignalLike | EmbedOptions): {
  readonly signal?: AbortSignalLike | undefined;
  readonly task?: EmbedTask | undefined;
} {
  if (!signalOrOptions) return {};
  if ("aborted" in signalOrOptions && "addEventListener" in signalOrOptions) {
    return { signal: signalOrOptions };
  }
  return signalOrOptions;
}

async function embedOpenAiBatch(
  url: string,
  model: string,
  apiKey: string | undefined,
  texts: readonly string[],
  signal: AbortSignal,
): Promise<readonly (readonly number[])[]> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json",
    ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
  };
  const res = await relayFetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify({ model, input: [...texts] }),
    signal,
  });
  if (!res.ok) {
    const error = await errorDetail(res);
    const attempt = attemptFor(signal);
    if (attempt) attempt.blocked = isBlockedResponse(error);
    const detail = error.message;
    throw statusError("向量接口", res.status, detail);
  }
  const json = (await res.json()) as OpenAiEmbeddingResponse;
  const attempt = attemptFor(signal);
  attempt?.readUsage(json);
  if (isBlockedResponse(json)) {
    if (attempt) attempt.blocked = true;
    throw new UpstreamError("向量请求被上游拦截");
  }
  if (!Array.isArray(json?.data) || json.data.length !== texts.length) {
    throw new UpstreamError("向量接口返回条目数与输入不匹配");
  }
  const out: (readonly number[])[] = new Array(texts.length);
  for (const row of json.data) {
    // 单条兼容省略索引；批量必须构成输入下标的完整排列，不能靠返回顺序猜测。
    const index = row?.index === undefined && texts.length === 1 ? 0 : row?.index;
    if (
      typeof index !== "number" ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= texts.length ||
      out[index]
    ) {
      throw new UpstreamError("向量接口返回的索引缺失、越界或重复");
    }
    out[index] = validatedVector(row?.embedding);
  }
  return out;
}

async function embedGeminiBatch(
  url: string,
  model: string,
  apiKey: string,
  texts: readonly string[],
  task: EmbedTask | undefined,
  signal: AbortSignal,
): Promise<readonly (readonly number[])[]> {
  const cleanModel = model.replace(/^models\//, "");
  const taskType =
    task === "query" ? "RETRIEVAL_QUERY" : task === "document" ? "RETRIEVAL_DOCUMENT" : undefined;
  const res = await relayFetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      requests: texts.map((text) => ({
        model: `models/${cleanModel}`,
        content: { parts: [{ text }] },
        ...(taskType ? { taskType } : {}),
      })),
    }),
    signal,
  });
  if (!res.ok) {
    const error = await errorDetail(res);
    const attempt = attemptFor(signal);
    if (attempt) attempt.blocked = isBlockedResponse(error);
    const detail = error.message;
    throw statusError("Gemini 向量接口", res.status, detail);
  }
  const json = (await res.json()) as GeminiBatchEmbedResponse;
  const attempt = attemptFor(signal);
  attempt?.readUsage(json);
  if (isBlockedResponse(json)) {
    if (attempt) attempt.blocked = true;
    throw new UpstreamError("向量请求被上游拦截");
  }
  if (!Array.isArray(json?.embeddings) || json.embeddings.length !== texts.length) {
    throw new UpstreamError("Gemini 向量接口返回条目数与输入不匹配");
  }
  return json.embeddings.map((row) => validatedVector(row?.values));
}

async function embedStrict(
  profile: Profile,
  apiKey: string | undefined,
  model: string,
  texts: readonly string[],
  options: {
    readonly signal?: AbortSignalLike | undefined;
    readonly task?: EmbedTask | undefined;
    readonly timeoutMs?: number | undefined;
    readonly journal: TaskJournal;
    readonly actor: "embedding" | "narrator" | "aux";
  },
): Promise<readonly (readonly number[])[]> {
  if (texts.length === 0) return [];
  if (!isEmbeddingProviderType(profile.type)) {
    throw new UpstreamError(`提供方 ${profile.type} 暂不支持向量嵌入`);
  }
  const url = embeddingsUrl(profile, model);
  if (!url) {
    throw new UpstreamError("向量接口地址或模型名称无效");
  }
  if ((profile.type === "openai" || profile.type === "gemini") && !apiKey) {
    throw new UpstreamError(`向量方案「${profile.name}」缺少 API 密钥`);
  }

  const callerSignal = toAbortSignal(options.signal);
  const timeoutMs = options.timeoutMs ?? EMBEDDING_TURN_TIMEOUT_MS;
  // 首批完成后才并行发送余批；同一次检索不能把不同维度的向量写入文档缓存。
  let dimensions: number | undefined;
  const runChunk = async (chunk: readonly string[]): Promise<readonly (readonly number[])[]> => {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = callerSignal ? AbortSignal.any([callerSignal, timeoutSignal]) : timeoutSignal;
    const attempt = independentAttempt(
      profile,
      model,
      "embedding",
      options.task ?? "embedding",
      chunk.reduce((sum, t) => sum + estimateTokens(t), 0),
      options.journal,
      options.actor,
    );
    attempt.bind(signal);
    try {
      if (signal.aborted) throw new AbortedError();
      const result =
        profile.type === "gemini"
          ? await embedGeminiBatch(url, model, apiKey as string, chunk, options.task, signal)
          : await embedOpenAiBatch(url, model, apiKey, chunk, signal);
      dimensions ??= result[0]?.length;
      if (result.some((vector) => vector.length !== dimensions)) {
        throw new UpstreamError("向量接口返回的向量维度不一致");
      }
      attempt.finish("complete");
      return result;
    } catch (error) {
      attempt.fail(error, signal);
      if (callerSignal?.aborted) throw new AbortedError();
      if (error instanceof UpstreamError) throw error;
      if (error instanceof Error && error.name === "TimeoutError") {
        throw new UpstreamError("向量嵌入请求超时");
      }
      throw new UpstreamError(error instanceof Error ? error.message : String(error));
    }
  };

  const batchSize = EMBEDDING_BATCH_SIZE;
  const firstVectors = await runChunk(texts.slice(0, batchSize));

  if (texts.length <= batchSize) return firstVectors;

  const restChunks: (readonly string[])[] = [];
  for (let start = batchSize; start < texts.length; start += batchSize) {
    restChunks.push(texts.slice(start, start + batchSize));
  }
  const restResults: (readonly (readonly number[])[])[] = new Array(restChunks.length);
  let cursor = 0;
  let failed = false;
  const workers = Array.from(
    { length: Math.min(EMBEDDING_CONCURRENCY, restChunks.length) },
    async () => {
      while (!failed && cursor < restChunks.length) {
        const idx = cursor;
        cursor += 1;
        const chunk = restChunks[idx];
        if (!chunk) break;
        try {
          restResults[idx] = await runChunk(chunk);
        } catch (error) {
          failed = true;
          throw error;
        }
      }
    },
  );
  await Promise.all(workers);

  const results: (readonly number[])[] = [...firstVectors];
  for (const batch of restResults) {
    if (batch) results.push(...batch);
  }
  return results;
}

/** 构造可供回合检索使用的容错向量客户端；单次请求失败或超时时快速降级规则检索并短暂冷却 */
export function createEmbedder(
  profile: Profile,
  apiKey: string | undefined,
  model: string,
  onWarn?: (message: string) => void,
  journal = new TaskJournal(),
  actor: "embedding" | "narrator" | "aux" = "embedding",
): Embedder | undefined {
  const cleanModel = model.trim();
  if (!cleanModel || !isEmbeddingProviderType(profile.type)) return undefined;
  if (!embeddingsUrl(profile, cleanModel)) return undefined;
  if ((profile.type === "openai" || profile.type === "gemini") && !apiKey) return undefined;
  const cooldownKey = embeddingModelKey(profile, cleanModel);

  return {
    async embed(
      texts: readonly string[],
      signalOrOptions?: AbortSignalLike | EmbedOptions,
    ): Promise<readonly (readonly number[])[]> {
      if (texts.length === 0) return [];
      const opts = normalizeOptions(signalOrOptions);
      const blockedUntil = embedCooldownUntil.get(cooldownKey);
      if (blockedUntil !== undefined && blockedUntil > Date.now()) {
        return [];
      }
      try {
        const res = await embedStrict(profile, apiKey, cleanModel, texts, {
          ...opts,
          journal,
          actor,
          timeoutMs: EMBEDDING_TURN_TIMEOUT_MS,
        });
        embedCooldownUntil.delete(cooldownKey);
        return res;
      } catch (error) {
        if (error instanceof AbortedError || opts.signal?.aborted) throw new AbortedError();
        embedCooldownUntil.set(cooldownKey, Date.now() + EMBEDDING_COOLDOWN_MS);
        onWarn?.(
          `向量检索不可用，本轮降级为规则检索（冷却 60s）：${error instanceof Error ? error.message : String(error)}`,
        );
        return [];
      }
    },
  };
}

/** 连接测试专用：直接发一条极短文本，返回向量维度或抛出明确错误 */
export async function probeEmbedding(
  profile: Profile,
  apiKey: string | undefined,
  model: string,
  signal?: AbortSignalLike,
  journal = new TaskJournal(),
): Promise<{ readonly dimensions: number; readonly model: string }> {
  const cleanModel = model.trim();
  embedCooldownUntil.delete(embeddingModelKey(profile, cleanModel));
  const vectors = await embedStrict(profile, apiKey, cleanModel, ["夜之城连接测试"], {
    signal,
    task: "query",
    journal,
    actor: "embedding",
    timeoutMs: EMBEDDING_PROBE_TIMEOUT_MS,
  });
  const first = vectors[0];
  if (!first || first.length === 0) {
    throw new UpstreamError("向量接口未返回有效维度");
  }
  return { dimensions: first.length, model: cleanModel };
}
