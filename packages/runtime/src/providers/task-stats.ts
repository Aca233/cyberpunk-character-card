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

/** 同一份已校验的累计读数用于任务明细、模型事件和断点；无效字段不覆盖先前的有效值。 */
export class ReportedUsage {
  private input: number | undefined;
  private output: number | undefined;
  private thoughts: number | undefined;
  private reasoning: number | undefined;
  private cached: number | undefined;
  private write: number | undefined;
  private invalid = false;

  constructor(private readonly provider: Profile["type"] | null) {}

  private count(value: unknown): number | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return value;
    this.invalid = true;
    return undefined;
  }

  read(payload: unknown): void {
    const root = record(payload);
    const u = record(root?.usageMetadata ?? root?.usage ?? record(root?.message)?.usage);
    if (!u) return;
    this.input = this.count(u.prompt_tokens ?? u.promptTokenCount ?? u.input_tokens) ?? this.input;
    this.output =
      this.count(u.completion_tokens ?? u.candidatesTokenCount ?? u.output_tokens) ?? this.output;
    this.thoughts = this.count(u.thoughtsTokenCount) ?? this.thoughts;
    // OpenAI 的 reasoning_tokens 已包含在 completion_tokens 中，仅作诊断。
    this.reasoning =
      this.count(record(u.completion_tokens_details)?.reasoning_tokens) ?? this.reasoning;
    this.cached =
      this.count(
        record(u.prompt_tokens_details)?.cached_tokens ??
          u.prompt_cache_hit_tokens ??
          u.cachedContentTokenCount ??
          u.cache_read_input_tokens,
      ) ?? this.cached;
    this.write = this.count(u.cache_creation_input_tokens) ?? this.write;
  }

  get thinkingTokens() {
    return this.thoughts ?? this.reasoning;
  }

  snapshot(): Partial<LlmUsage> {
    // Anthropic 的输入不含命中与写入；Gemini 的候选计数不含思考。
    const extra = this.provider === "anthropic" ? (this.cached ?? 0) + (this.write ?? 0) : 0;
    const input = this.input === undefined ? undefined : this.count(this.input + extra);
    const output =
      this.output === undefined ? undefined : this.count(this.output + (this.thoughts ?? 0));
    return Object.freeze({
      ...(input === undefined ? {} : { inputTokens: input }),
      ...(output === undefined ? {} : { outputTokens: output }),
      ...(this.cached === undefined ? {} : { cachedInputTokens: this.cached }),
      ...(this.write === undefined ? {} : { cacheWriteTokens: this.write }),
    });
  }

  /** 兼容事件要求输入输出成对出现，缺项留给明细，不把缺失当成零。 */
  eventFields(): { usage?: LlmUsage; usageWarning?: string } {
    const { inputTokens, outputTokens, ...extra } = this.snapshot();
    return {
      ...(inputTokens !== undefined && outputTokens !== undefined
        ? { usage: { inputTokens, outputTokens, ...extra } }
        : {}),
      ...(this.invalid
        ? { usageWarning: "上游返回了无效的 token 用量字段；已忽略异常读数，统计可能不完整。" }
        : {}),
    };
  }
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
  readonly tokens: ReportedUsage;

  constructor(
    readonly plan: TaskPlan,
    readonly journal: TaskJournal,
    public estimate: number | null,
    readonly index = 1,
    readonly mode = plan.wireMode,
  ) {
    this.tokens = new ReportedUsage(plan.capability.provider);
  }

  bind(signal: AbortSignal): void {
    attempts.set(signal, this);
  }

  /** SSE 分片是累计读数，按字段更新，不能逐片相加。 */
  readUsage(payload: unknown): void {
    this.tokens.read(payload);
  }

  finish(outcome: TaskAttempt["outcome"], termination?: TaskAttempt["termination"]): void {
    if (this.closed) return;
    this.closed = true;
    const usage = this.tokens.snapshot();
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
