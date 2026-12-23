import type { LlmRequest, LlmUsage } from "@cp/core";
import type { Profile } from "../config";
import type { TaskPlan } from "./task-plan";

export interface TaskAttempt {
  readonly plan: TaskPlan;
  readonly attempt: number;
  readonly wireMode: string;
  readonly sent: boolean;
  readonly httpStatus?: number;
  readonly estimatedInputTokens: number | null;
  /** 缺字段就是未知；不从适配器兼容层补出的 0 反推用量。 */
  readonly usage?: Partial<LlmUsage>;
  readonly startedAt: number;
  readonly firstTextMs: number | null;
  readonly endedAt: number;
  readonly outcome:
    | "complete"
    | "truncated"
    | "incomplete"
    | "blocked"
    | "empty"
    | "cancelled"
    | "timeout"
    | "failed"
    | "budget"
    | "negotiated"
    | "unavailable";
  readonly termination?: "provider" | "sentinel" | "eof";
}

export type AttemptSink = (row: TaskAttempt) => void;

/** 各路由独立、有界；多回合并发时用 freeze(sink) 的局部账，不按时间猜归属。 */
export class TaskJournal {
  readonly #rows: TaskAttempt[] = [];
  constructor(private readonly sink?: AttemptSink) {}
  snapshot(): readonly TaskAttempt[] {
    return this.#rows.slice();
  }
  readonly record = (row: TaskAttempt): void => {
    if (this.#rows.length >= 256) this.#rows.shift();
    this.#rows.push(row);
    try {
      this.sink?.(row);
    } catch {
      /* 观察者不能改变外发或终态 */
    }
  };
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

// 每次 watchdog / 图片队列都生成独立 signal；严禁按调用者传来的共享 signal 关联。
const attempts = new WeakMap<AbortSignal, Attempt>();
export function attemptFor(signal?: AbortSignal | null): Attempt | undefined {
  return signal ? attempts.get(signal) : undefined;
}

/** 生命周期内只持有白名单元数据，不保存请求、错误原文、响应、凭据或端点。 */
export class Attempt {
  readonly startedAt = Date.now();
  firstTextMs: number | null = null;
  sent = false;
  status: number | undefined;
  blocked = false;
  preGeneration = false;
  private closed = false;
  private input: number | undefined;
  private output: number | undefined;
  private thoughts: number | undefined;
  private cached: number | undefined;
  private write: number | undefined;

  constructor(
    readonly plan: TaskPlan,
    readonly journal: TaskJournal,
    public estimate: number | null,
    readonly index = 1,
    readonly mode = plan.wireMode,
  ) {}

  bind(signal: AbortSignal): void {
    attempts.set(signal, this);
  }

  /** SSE 分片是累计读数，按字段更新，不能逐片相加。 */
  readUsage(payload: unknown): void {
    const root = record(payload);
    const u = record(root?.usageMetadata ?? root?.usage ?? record(root?.message)?.usage);
    if (!u) return;
    this.input = count(u.prompt_tokens ?? u.promptTokenCount ?? u.input_tokens) ?? this.input;
    this.output =
      count(u.completion_tokens ?? u.candidatesTokenCount ?? u.output_tokens) ?? this.output;
    this.thoughts = count(u.thoughtsTokenCount) ?? this.thoughts;
    this.cached =
      count(
        record(u.prompt_tokens_details)?.cached_tokens ??
          u.prompt_cache_hit_tokens ??
          u.cachedContentTokenCount ??
          u.cache_read_input_tokens,
      ) ?? this.cached;
    this.write = count(u.cache_creation_input_tokens) ?? this.write;
  }

  hasUsagePair(): boolean {
    return this.input !== undefined && this.output !== undefined;
  }

  finish(outcome: TaskAttempt["outcome"], termination?: TaskAttempt["termination"]): void {
    if (this.closed) return;
    this.closed = true;
    const extra =
      this.plan.capability.provider === "anthropic" ? (this.cached ?? 0) + (this.write ?? 0) : 0;
    const usage = Object.freeze({
      ...(this.input === undefined ? {} : { inputTokens: this.input + extra }),
      ...(this.output === undefined ? {} : { outputTokens: this.output + (this.thoughts ?? 0) }),
      ...(this.cached === undefined ? {} : { cachedInputTokens: this.cached }),
      ...(this.write === undefined ? {} : { cacheWriteTokens: this.write }),
    });
    this.journal.record(
      Object.freeze({
        plan: this.plan,
        attempt: this.index,
        wireMode: this.mode,
        sent: this.sent,
        ...(this.status === undefined ? {} : { httpStatus: this.status }),
        estimatedInputTokens: this.estimate,
        ...(Object.keys(usage).length ? { usage } : {}),
        startedAt: this.startedAt,
        firstTextMs: this.firstTextMs,
        endedAt: Date.now(),
        outcome: this.blocked ? "blocked" : outcome,
        ...(termination ? { termination } : {}),
      }),
    );
  }

  fail(error: unknown, signal?: AbortSignal | null): void {
    const name = error instanceof Error ? error.name : "";
    this.finish(
      name === "TimeoutError" ||
        name === "LlmTimeoutError" ||
        signal?.reason?.name === "TimeoutError"
        ? "timeout"
        : signal?.aborted || name === "AbortedError" || name === "AbortError"
          ? "cancelled"
          : name === "EmptyReplyError"
            ? "empty"
            : name === "NarratorContextError"
              ? "budget"
              : name === "GeminiCacheBlockedError"
                ? "blocked"
                : "failed",
    );
  }

  child(
    task: "cache" | "auth" | "image-read",
    wireMode: string,
    estimate: number | null = null,
  ): Attempt {
    return new Attempt(
      Object.freeze({
        ...this.plan,
        task,
        wireMode,
        inputBudget: null,
        outputCap: null,
        allowedTransitions: Object.freeze([]),
        attemptLimit: 1,
      }),
      this.journal,
      estimate,
    );
  }
}

export function independentAttempt(
  profile: Profile,
  model: string,
  task: "embedding" | "rerank" | "image",
  wireMode: string,
  estimate: number,
  journal: TaskJournal,
  actor: LlmRequest["purpose"] | "embedding" | "reranker" | "image",
  outputCap: number | null = null,
): Attempt {
  return new Attempt(
    Object.freeze({
      task,
      actor,
      profileRef: profile.name,
      model,
      capability: Object.freeze({ provider: profile.type, contextWindow: profile.contextWindow }),
      wireMode,
      inputBudget: outputCap === null ? null : profile.contextWindow - outputCap,
      outputCap,
      allowedTransitions: Object.freeze([]),
      attemptLimit: 1,
    }),
    journal,
    estimate,
  );
}
