/** 各家提供方共用的 HTTP 和 SSE 工具；报错文字给玩家看，统一用中文，调用方负责脱敏 */

import { relayFetch } from "./relay";
import { isBlockedResponse, preGenerationError } from "./response-guard";

import { executionFor } from "./task-plan";
import { type Attempt, attemptFor } from "./task-stats";

const responseAttempts = new WeakMap<Response, Attempt>();

export class UpstreamError extends Error {
  constructor(
    message: string,
    /** 上游的 HTTP 状态码；网络错误、超时没有状态码 */
    readonly status?: number,
    /** 可以稍后重试（限流、上游 5xx、网络中断） */
    readonly retryable = false,
  ) {
    super(message);
    this.name = "UpstreamError";
  }
}

export class AbortedError extends Error {
  constructor() {
    super("已停止生成");
    this.name = "AbortedError";
  }
}

/** 按状态码给出中文说明；detail 是上游返回的错误信息，调用方脱敏后再展示 */
export function statusError(provider: string, status: number, detail: string): UpstreamError {
  const tail = detail ? `：${detail.slice(0, 300)}` : "";
  if (status === 401 || status === 403)
    return new UpstreamError(`${provider} 拒绝了密钥，请检查设置中的 API 密钥${tail}`, status);
  if (status === 404)
    return new UpstreamError(
      `${provider} 找不到这个接口或模型，请检查 baseUrl 和 model${tail}`,
      status,
    );
  if (status === 429)
    return new UpstreamError(`${provider} 限流或额度用完，请稍后再试${tail}`, status, true);
  if (status >= 500)
    return new UpstreamError(`${provider} 服务暂时不可用（HTTP ${status}）${tail}`, status, true);
  return new UpstreamError(`${provider} 拒绝了请求（HTTP ${status}）${tail}`, status);
}

const NETWORK_RETRY_DELAYS_MS = [800, 1_800] as const;

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new AbortedError());
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AbortedError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function send(
  provider: string,
  url: string,
  init: RequestInit,
  signal?: AbortSignal,
): Promise<Response> {
  let lastError: unknown;
  const safeToRepeat = ["GET", "HEAD"].includes((init.method ?? "GET").toUpperCase());
  const retryDelays = safeToRepeat ? NETWORK_RETRY_DELAYS_MS : [];
  for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
    if (signal?.aborted) throw new AbortedError();
    try {
      return await relayFetch(url, {
        ...init,
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      if (signal?.aborted) throw new AbortedError();
      lastError = error;
      const delay = retryDelays[attempt];
      if (delay !== undefined) {
        await sleepWithAbort(delay, signal);
      }
    }
  }
  const reason =
    lastError instanceof Error
      ? lastError.cause instanceof Error
        ? lastError.cause.message
        : lastError.message
      : String(lastError);
  const uncertain = safeToRepeat ? "" : "；无法确认上游是否已接单，本次未自动重发";
  throw new UpstreamError(`连不上 ${provider}：${reason}${uncertain}`, undefined, true);
}

/** 发一次 POST；网络错误不能证明上游未执行，不自动重发。 */
export async function post(
  provider: string,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal?: AbortSignal,
): Promise<Response> {
  const serialized = JSON.stringify(body);
  if (signal?.aborted) throw new AbortedError();
  if (signal) executionFor(signal)?.prepare(body, signal);
  const res = await send(
    provider,
    url,
    {
      method: "POST",
      headers: { "content-type": "application/json", accept: "text/event-stream", ...headers },
      body: serialized,
    },
    signal,
  );
  const attempt = attemptFor(signal);
  if (attempt && !res.ok) responseAttempts.set(res, attempt);
  return res;
}

/** 发 GET 请求；网络失败和停止都转成上面两种错误 */
export async function get(
  provider: string,
  url: string,
  headers: Record<string, string>,
  signal?: AbortSignal,
): Promise<Response> {
  return send(
    provider,
    url,
    {
      method: "GET",
      headers: { accept: "application/json", ...headers },
    },
    signal,
  );
}

/** 仅用于 HTTP 错误说明，不能用于扫描模型正文。 */
function blockedErrorText(message: string): boolean {
  return /\b(?:refusal|content[ _-]filter(?:ed)?|content[ _-]policy[ _-]violation|safety|prohibited_content|sensitive_words_detected|blocked)\b|安全拦截|内容过滤|拒答/i.test(
    message,
  );
}

/** 读出错误响应里的说明文字，兼容 {error: {message, code}}、{error: "..."} 及顶层 {message|detail|msg} */
export async function errorDetail(
  res: Response,
): Promise<{ message: string; code?: string; status?: string; preGeneration?: boolean }> {
  const text = await res.text().catch(() => "");
  const trimmed = text.trim();
  if (!trimmed) return { message: "" };
  try {
    const json = JSON.parse(trimmed) as {
      error?: { message?: unknown; code?: unknown; status?: unknown } | string;
      message?: unknown;
      detail?: unknown;
      msg?: unknown;
      statusMessage?: unknown;
      code?: unknown;
      status?: unknown;
    };
    const attempt = responseAttempts.get(res);
    attempt?.readUsage(json);
    const nestedError = typeof json.error === "object" && json.error !== null ? json.error : null;
    const candidates = [
      typeof json.error === "string" ? json.error : undefined,
      nestedError?.message,
      json.message,
      json.detail,
      json.msg,
      json.statusMessage,
    ];
    let message = "";
    for (const candidate of candidates) {
      if (typeof candidate === "string" && candidate.trim() !== "") {
        message = candidate.trim();
        break;
      }
    }
    if (!message) {
      message = trimmed.slice(0, 300);
    }
    // 各适配器先判终态，再判请求格式；同时检查最外层和嵌套错误，保留安全状态的优先权。
    if (isBlockedResponse(json) || blockedErrorText(message))
      return { message, code: "content_filter" };
    const rawStatus = nestedError?.status ?? json.status;
    const status = typeof rawStatus === "string" && rawStatus.trim() ? rawStatus.trim() : undefined;
    const rawCode = nestedError?.code ?? json.code ?? rawStatus;
    const code =
      typeof rawCode === "string" && rawCode.trim() !== ""
        ? rawCode.trim()
        : typeof rawCode === "number"
          ? String(rawCode)
          : undefined;
    const preGeneration = preGenerationError(json);
    if (attempt) attempt.preGeneration = preGeneration;
    return {
      message,
      ...(code ? { code } : {}),
      ...(status ? { status } : {}),
      preGeneration,
    };
  } catch {
    const message = trimmed.slice(0, 300);
    return blockedErrorText(trimmed) ? { message, code: "content_filter" } : { message };
  }
}

export interface SseEvent {
  readonly event?: string;
  readonly id?: string;
  readonly data: string;
}

/** 按 SSE 规范逐条读出事件；停止时抛 AbortedError，连接中途断开抛可重试的 UpstreamError */
export async function* readSse(
  provider: string,
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<SseEvent> {
  if (signal?.aborted) {
    void body.cancel().catch(() => {});
    throw new AbortedError();
  }
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let skipLineFeed = false;
  let event: string | undefined;
  let id: string | undefined;
  let data: string[] = [];
  let rejectAbort: ((error: Error) => void) | undefined;
  const aborted = signal
    ? new Promise<never>((_resolve, reject) => {
        rejectAbort = reject;
      })
    : undefined;
  aborted?.catch(() => {});
  const onAbort = () => {
    void reader.cancel().catch(() => {});
    rejectAbort?.(new AbortedError());
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  const flush = (): SseEvent | undefined => {
    const out =
      data.length > 0
        ? { data: data.join("\n"), ...(event ? { event } : {}), ...(id ? { id } : {}) }
        : undefined;
    if (out && /"usage(?:Metadata)?"\s*:/.test(out.data)) {
      const attempt = attemptFor(signal);
      if (attempt) {
        try {
          attempt.readUsage(JSON.parse(out.data));
        } catch {
          /* 协议错误交给适配器处理 */
        }
      }
    }
    event = undefined;
    data = [];
    return out;
  };
  const consumeLine = (line: string): SseEvent | undefined => {
    if (line === "") return flush();
    if (!line.startsWith(":")) {
      const colon = line.indexOf(":");
      const field = colon < 0 ? line : line.slice(0, colon);
      const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
      if (field === "data") data.push(value);
      else if (field === "event") event = value;
      else if (field === "id") id = value;
    }
    return undefined;
  };
  function* consumeText(text: string): Generator<SseEvent> {
    // 单独 CR 也是完整行尾；先派发，再跳过可能在下一块抵达的 LF。
    if (skipLineFeed && text !== "") {
      skipLineFeed = false;
      if (text.startsWith("\n")) text = text.slice(1);
    }
    buffer += text;
    let newline = buffer.search(/\r|\n/);
    while (newline >= 0) {
      if (signal?.aborted) throw new AbortedError();
      const line = buffer.slice(0, newline);
      const carriageReturn = buffer[newline] === "\r";
      skipLineFeed = carriageReturn && newline === buffer.length - 1;
      const width = carriageReturn && buffer[newline + 1] === "\n" ? 2 : 1;
      buffer = buffer.slice(newline + width);
      const out = consumeLine(line);
      if (out) yield out;
      newline = buffer.search(/\r|\n/);
    }
  }
  try {
    while (true) {
      if (signal?.aborted) throw new AbortedError();
      let chunk: Awaited<ReturnType<typeof reader.read>>;
      try {
        chunk = aborted ? await Promise.race([reader.read(), aborted]) : await reader.read();
      } catch (error) {
        if (error instanceof AbortedError || signal?.aborted) throw new AbortedError();
        throw new UpstreamError(`${provider} 的连接中途断开`, undefined, true);
      }
      if (signal?.aborted) throw new AbortedError();
      if (chunk.done) break;
      // stream: true 让被切开的多字节汉字留到下一块再解码
      yield* consumeText(decoder.decode(chunk.value, { stream: true }));
    }
    if (signal?.aborted) throw new AbortedError();
    // 流结束时刷新解码器残留字节并处理无尾换行的末行
    yield* consumeText(decoder.decode());
    if (buffer !== "") {
      const out = consumeLine(buffer);
      if (out) yield out;
    }
    if (signal?.aborted) throw new AbortedError();
    const out = flush();
    if (out) yield out;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    void reader.cancel().catch(() => {});
  }
}

/** 把 core 的 AbortSignalLike 接到真正的 AbortSignal 上，供 fetch 使用 */
export function toAbortSignal(signal?: {
  readonly aborted: boolean;
  addEventListener(type: "abort", listener: () => void): void;
}): AbortSignal | undefined {
  if (!signal) return undefined;
  if (signal instanceof AbortSignal) return signal;
  const controller = new AbortController();
  if (signal.aborted) controller.abort();
  else signal.addEventListener("abort", () => controller.abort());
  return controller.signal;
}
