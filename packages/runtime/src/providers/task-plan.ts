import { estimateTokens, type LlmRequest, NarratorContextError } from "@cp/core";
import type { Profile } from "../config";
import { Attempt, type TaskJournal } from "./task-stats";

const textTasks = [
  "planner",
  "narrate",
  "extract",
  "repair",
  "offscreen_macro",
  "offscreen_social",
  "summary",
  "phoneChat",
  "authoringDraft",
  "equipmentDraft",
  "equipmentSetDraft",
  "workshop_pack",
  "module",
  "npc_card",
  "imagePrompt",
  "vision",
  "probe",
  "structured",
] as const;
export type TextTask = (typeof textTasks)[number];
export type TaskRequest = LlmRequest & { readonly task?: TextTask };
export type Transition = "schema-to-json" | "json-to-text" | "uncache";
export interface TaskPlan {
  readonly task: TextTask | "embedding" | "rerank" | "cache" | "auth" | "image" | "image-read";
  readonly actor: LlmRequest["purpose"] | "embedding" | "reranker" | "image";
  readonly profileRef: string;
  readonly model: string;
  readonly capability: {
    readonly provider: Profile["type"] | null;
    readonly contextWindow: number | null;
  };
  readonly wireMode: string;
  readonly inputBudget: number | null;
  readonly outputCap: number | null;
  readonly allowedTransitions: readonly Transition[];
  readonly attemptLimit: number;
}

/** 用调用契约而非连接角色判任务。绝不把任意 schema 名、缓存键或提示词抄入统计。 */
export function requestTask(request: LlmRequest & { readonly task?: string }): TextTask {
  const name = request.task ?? request.responseFormat?.name;
  if (name) return textTasks.find((t) => t === name) ?? "structured";
  if (request.messages.some((message) => message.images?.length)) return "vision";
  return request.responseFormat ? "imagePrompt" : "narrate";
}

interface WireBody {
  readonly max_tokens?: number;
  readonly model?: string;
  readonly messages?: readonly { content: unknown }[];
  readonly system?: unknown;
  readonly response_format?: { type: string; json_schema?: { schema: unknown } };
  readonly output_config?: { format?: { schema: unknown } };
  readonly cachedContent?: string;
  readonly contents?: readonly { parts: unknown }[];
  readonly systemInstruction?: { parts: unknown };
  readonly generationConfig?: {
    responseSchema?: unknown;
    responseJsonSchema?: unknown;
    responseMimeType?: string;
    maxOutputTokens?: number;
  };
}

/** 只估文本块；附件不能把 data URL 当成提示词，原生 schema 使用适配器真正选中的版本。 */
function tokens(value: unknown): number {
  if (typeof value === "string") return estimateTokens(value);
  if (!Array.isArray(value)) return 0;
  return value.reduce(
    (sum, block) => sum + (typeof block?.text === "string" ? estimateTokens(block.text) : 0),
    0,
  );
}

function inspect(body: WireBody) {
  const config = body.generationConfig;
  const schema =
    body.response_format?.json_schema?.schema ??
    body.output_config?.format?.schema ??
    config?.responseSchema ??
    config?.responseJsonSchema;
  const mode = schema
    ? "json_schema"
    : config?.responseMimeType || body.response_format?.type === "json_object"
      ? "json_object"
      : "text";
  const estimate =
    256 +
    tokens(body.system) +
    tokens(body.systemInstruction?.parts) +
    (body.messages?.reduce((sum, m) => sum + 8 + tokens(m.content), 0) ?? 0) +
    (body.contents?.reduce((sum, m) => sum + 8 + tokens(m.parts), 0) ?? 0) +
    (schema ? estimateTokens(JSON.stringify(schema)) : 0);
  return {
    mode,
    cached: !!body.cachedContent,
    estimate,
    cap: body.max_tokens ?? config?.maxOutputTokens,
  };
}

export function checkBudget(plan: TaskPlan, estimate: number): void {
  if (plan.inputBudget !== null && estimate > plan.inputBudget)
    throw new NarratorContextError(
      `${plan.task} 上下文不足：窗口 ${plan.capability.contextWindow} token，输入估算 ${estimate} token（含协议余量），输出预留 ${plan.outputCap} token。未发送本次请求、未裁剪必需事实。`,
    );
}

const executions = new WeakMap<AbortSignal, TextExecution>();
export function executionFor(signal?: AbortSignal): TextExecution | undefined {
  return signal ? executions.get(signal) : undefined;
}

/** 适配器决定实际协议；这里只收窄权限，不生成重试、也不在重试时重选连接。 */
export class TextExecution {
  current: Attempt;
  private readonly hasFallback: boolean;
  private cached = false;
  private previewEstimate = 0;
  private readonly fallbackEstimate: number;
  constructor(
    profile: Profile,
    actor: LlmRequest["purpose"],
    request: LlmRequest,
    journal: TaskJournal,
    task = requestTask(request),
  ) {
    const outputCap = Math.min(
      request.maxOutputTokens ??
        profile.maxOutputTokens ??
        Math.min(16384, Math.floor(profile.contextWindow / 4)),
      profile.maxOutputTokens ?? Infinity,
    );
    const plan = Object.freeze({
      task,
      actor,
      profileRef: profile.name,
      model: profile.model,
      capability: Object.freeze({ provider: profile.type, contextWindow: profile.contextWindow }),
      wireMode: "pending",
      inputBudget: profile.contextWindow - outputCap,
      outputCap,
      allowedTransitions: Object.freeze([]),
      attemptLimit: 1,
    });
    this.hasFallback = request.messages.some((m) => m.schemaFallbackContent?.trim());
    this.fallbackEstimate =
      256 +
      request.messages.reduce(
        (sum, m) => sum + 8 + estimateTokens(m.schemaFallbackContent ?? m.content),
        0,
      );
    this.current = new Attempt(plan, journal, null);
  }

  bind(signal: AbortSignal): void {
    executions.set(signal, this);
    this.current.bind(signal);
  }

  /** Gemini 在建缓存或鉴权前用含完整 system 的实际生成体做预算；命中缓存也占窗口。 */
  preview(body: unknown): void {
    this.previewEstimate = inspect(body as WireBody).estimate;
    this.current.estimate = this.previewEstimate;
    checkBudget(this.current.plan, this.previewEstimate);
  }

  prepare(body: unknown, signal: AbortSignal): void {
    const wire = body as WireBody;
    const { mode, cached, estimate, cap } = inspect(wire);
    const previous = this.current;
    let plan = previous.plan;
    const wireMode = cached ? `${mode}+cache` : mode;
    if (!previous.sent) {
      const moves: Transition[] = [];
      const provider = plan.capability.provider;
      if (cached) moves.push("uncache");
      if (mode === "json_schema" && this.hasFallback && provider !== "anthropic")
        moves.push("schema-to-json");
      if (mode === "json_object" && (provider === "openai" || provider === "ollama"))
        moves.push("json-to-text");
      plan = Object.freeze({
        ...plan,
        wireMode,
        allowedTransitions: Object.freeze(moves),
        attemptLimit: moves.length ? 2 : 1,
      });
    } else {
      const old = previous.mode.split("+")[0];
      const move =
        old === mode && this.cached && !cached
          ? "uncache"
          : old === "json_schema" && mode === "json_object"
            ? "schema-to-json"
            : old === "json_object" && mode === "text"
              ? "json-to-text"
              : undefined;
      // errorDetail 已确认是无生成内容的参数错误；具体错误白名单由各适配器先判断。
      if (
        !previous.preGeneration ||
        previous.blocked ||
        previous.firstTextMs !== null ||
        previous.index >= plan.attemptLimit ||
        !move ||
        !plan.allowedTransitions.includes(move)
      )
        throw new Error("未授权的模型协议切换，已停止发送");
      previous.finish("negotiated");
    }
    this.cached = cached;
    this.current = new Attempt(
      plan,
      previous.journal,
      cached ? this.previewEstimate : estimate,
      previous.sent ? previous.index + 1 : 1,
      wireMode,
    );
    this.current.bind(signal);
    if (cap !== plan.outputCap || (wire.model !== undefined && wire.model !== plan.model))
      throw new Error("出站模型或额度与冻结计划不符");
    checkBudget(plan, this.current.estimate ?? estimate);
  }

  fail(error: unknown): void {
    const prev = this.current;
    // 既有 checkTextFallback 可能在第二次 post 之前抛出；区分已发的协议拒绝与未发的预算失败。
    if (
      error instanceof NarratorContextError &&
      prev.sent &&
      prev.preGeneration &&
      prev.index < prev.plan.attemptLimit
    ) {
      prev.finish("negotiated");
      this.current = new Attempt(
        prev.plan,
        prev.journal,
        this.fallbackEstimate,
        prev.index + 1,
        "json_object",
      );
    }
    this.current.fail(error);
  }
}
