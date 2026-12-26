import { z } from "zod";
import type { LlmEvent, LlmRequest, LlmUsage } from "../../kernel/ports";
import type { GenerationStep, GenerationStepDelta } from "../../schemas/generation";
import type { TurnStage } from "../../schemas/turn";
import {
  type ExtractPatch,
  ExtractPatchSchema,
  type ExtractShape,
  parseModelJson,
  preservesCashEntries,
  type ShapeResult,
} from "../block";
import {
  assertRequestBudget,
  DEFAULT_WINDOW,
  NarratorContextError,
  requestInputTokens,
} from "../budget";
import { NarratorStageError } from "../checkpoint";
import { completeFinish, incompleteFinishDetail, isLengthFinish } from "../completion";
import { responseJsonSchema, schemaDoc } from "../doc";
import { preservesRepairContainerValue } from "../repair-preservation";
import { hasModelBody, modelJsonBody } from "../thought";
import { REPAIR_OUTPUT_TOKENS, RepairBudget, type RepairStage } from "../validation";
import { preservesExtractSyntax } from "./extract-correction";
import {
  addUsage,
  type Dropped,
  NarratorAbortedError,
  NarratorBlockedError,
  type NarratorDeps,
  NarratorEmptyReplyError,
  NarratorIncompleteReplyError,
  noteOnce,
  type Reply,
  ZERO_USAGE,
} from "./types";

const REPAIR_SYSTEM =
  "你负责修复 JSON 格式。只输出修好的 JSON，不要解释，不要代码块。不改原意，不补充原文没有的内容。";

const REPAIR_ENVELOPE = z.strictObject({ value: z.unknown() });

type JsonPathPart = string | number;
interface RepairPath {
  readonly path: JsonPathPart[];
  readonly removable: boolean;
}

function isFactEvidencePath(path: readonly JsonPathPart[]): boolean {
  const legacy =
    path.length === 5 &&
    path[0] === "narrativeChanges" &&
    path[1] === "facts" &&
    typeof path[2] === "number" &&
    path[3] === "value" &&
    path[4] === "evidence";
  const bucketed =
    path.length === 5 &&
    path[0] === "facts" &&
    (path[1] === "creates" || path[1] === "updates" || path[1] === "resolves") &&
    typeof path[2] === "number" &&
    path[3] === "value" &&
    path[4] === "evidence";
  return legacy || bucketed;
}

/** 允许把 facts[].value.evidence 的字符串/单元素数组写法无损修正为 { source, quote }，禁止改写引文内容。 */
function preservesFactEvidencePatch(before: unknown, after: unknown): boolean {
  const rawQuote =
    typeof before === "string"
      ? before
      : Array.isArray(before) && before.length === 1 && typeof before[0] === "string"
        ? before[0]
        : undefined;
  if (rawQuote === undefined || typeof after !== "object" || after === null || Array.isArray(after))
    return false;
  const record = after as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== 2 || !Object.hasOwn(record, "source") || !Object.hasOwn(record, "quote"))
    return false;
  if (record.source !== "narrative" && record.source !== "input") return false;
  if (typeof record.quote !== "string") return false;
  const original = rawQuote.trim();
  const next = record.quote.trim();
  if (!next) return false;
  return next === original || (original.length > 240 && original.includes(next));
}

function preservesExtractPatchValue(
  before: unknown,
  after: unknown,
  path: readonly JsonPathPart[],
): boolean {
  if (before !== null && before !== undefined && after === null) return false;
  if (typeof before === "number" || typeof before === "boolean") return before === after;
  if (typeof after === "number") return false;
  if (isFactEvidencePath(path) && preservesFactEvidencePatch(before, after)) return true;
  if (
    (before !== null && typeof before === "object") ||
    (after !== null && typeof after === "object")
  )
    return preservesRepairContainerValue(before, after);
  return true;
}

function atJsonPath(root: unknown, path: readonly JsonPathPart[]): unknown {
  let current = root;
  for (const part of path) {
    if (
      part === "__proto__" ||
      part === "constructor" ||
      part === "prototype" ||
      typeof current !== "object" ||
      current === null
    )
      return undefined;
    if (Array.isArray(current)) {
      if (typeof part !== "number" || !Number.isInteger(part) || part < 0 || part >= current.length)
        return undefined;
      current = current[part];
    } else {
      if (typeof part !== "string" || !Object.hasOwn(current, part)) return undefined;
      current = (current as Record<string, unknown>)[part];
    }
  }
  return current;
}

function issuePaths(issues: readonly z.ZodIssue[], root: unknown): RepairPath[] | undefined {
  const paths: RepairPath[] = [];
  const seen = new Set<string>();
  const push = (path: JsonPathPart[], removable: boolean) => {
    const key = JSON.stringify(path);
    if (seen.has(key)) return;
    seen.add(key);
    paths.push({ path, removable });
  };
  for (const issue of issues) {
    // 确认不了的数值必须留待重新同步；模型也不能用数字字符串绕过对原始数值的核对。
    if (
      (issue.code === "invalid_type" &&
        (issue.expected === "number" || issue.expected === "int")) ||
      ("origin" in issue && issue.origin === "number")
    )
      return undefined;
    if (issue.code === "unrecognized_keys") {
      const parentPath = issue.path.filter(
        (part): part is JsonPathPart => typeof part === "string" || typeof part === "number",
      );
      if (parentPath.length !== issue.path.length) return undefined;
      for (const key of issue.keys) {
        if (typeof key !== "string") return undefined;
        const fullPath = [...parentPath, key];
        // 非空未知字段不能靠删除过关；前置拒绝，避免空耗一次必败的修复调用。
        if (!emptyUnknownField(atJsonPath(root, fullPath))) return undefined;
        push(fullPath, true);
      }
    } else if (issue.path.length > 0) {
      const path = issue.path.filter(
        (part): part is JsonPathPart => typeof part === "string" || typeof part === "number",
      );
      if (path.length !== issue.path.length) return undefined;
      push(path, false);
    } else {
      return undefined;
    }
  }
  return paths.length > 0 ? paths : undefined;
}

function samePath(a: readonly JsonPathPart[], b: readonly JsonPathPart[]): boolean {
  return a.length === b.length && a.every((part, index) => part === b[index]);
}

function cloneJson(value: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(value)) as unknown;
  } catch {
    return undefined;
  }
}

function emptyUnknownField(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    (typeof value === "string" && value.trim() === "") ||
    (Array.isArray(value)
      ? value.length === 0
      : typeof value === "object" && Object.keys(value).length === 0)
  );
}

function applyExtractPatches(
  original: unknown,
  rawPatches: unknown,
  allowedPaths: readonly RepairPath[],
): unknown | undefined {
  const parsed = ExtractPatchSchema.safeParse(rawPatches);
  if (!parsed.success) return undefined;
  const patches = parsed.data as ExtractPatch;
  const seen = new Set<string>();
  const root = cloneJson(original);
  if (root === undefined || typeof root !== "object" || root === null || Array.isArray(root))
    return undefined;
  for (const patch of patches.patches) {
    const path = patch.path as JsonPathPart[];
    const allowed = allowedPaths.find((candidate) => samePath(path, candidate.path));
    if (!allowed) return undefined;
    if (allowed.removable !== (patch.remove === true)) return undefined;
    const key = JSON.stringify(path);
    if (
      seen.has(key) ||
      path.some((part) => part === "__proto__" || part === "constructor" || part === "prototype")
    )
      return undefined;
    seen.add(key);
    let parent: unknown = root;
    for (const part of path.slice(0, -1)) {
      if (typeof parent !== "object" || parent === null) return undefined;
      if (Array.isArray(parent)) {
        if (
          typeof part !== "number" ||
          !Number.isInteger(part) ||
          part < 0 ||
          part >= parent.length
        )
          return undefined;
        parent = parent[part];
      } else {
        if (typeof part !== "string" || !Object.hasOwn(parent, part)) return undefined;
        parent = (parent as Record<string, unknown>)[part];
      }
    }
    const leaf = path[path.length - 1];
    if (typeof parent !== "object" || parent === null) return undefined;
    if (Array.isArray(parent)) {
      if (typeof leaf !== "number" || !Number.isInteger(leaf) || leaf < 0 || leaf >= parent.length)
        return undefined;
      if (patch.remove === true) {
        if (!emptyUnknownField(parent[leaf])) return undefined;
        parent.splice(leaf, 1);
      } else {
        if (!preservesExtractPatchValue(parent[leaf], patch.value, path)) return undefined;
        parent[leaf] = patch.value;
      }
    } else {
      if (typeof leaf !== "string") return undefined;
      if (patch.remove === true) {
        // 未知位置也可能装着真实交易；不能靠删除非空内容让账目假装通过。
        if (!emptyUnknownField((parent as Record<string, unknown>)[leaf])) return undefined;
        delete (parent as Record<string, unknown>)[leaf];
      } else {
        if (
          !preservesExtractPatchValue((parent as Record<string, unknown>)[leaf], patch.value, path)
        )
          return undefined;
        (parent as Record<string, unknown>)[leaf] = patch.value;
      }
    }
  }
  return root;
}

/** 请求本身不含连接凭据；图片只记录媒体类型和长度，避免把 base64 复制进每次断点。 */
export function generationInput(request: LlmRequest): string {
  return JSON.stringify(
    {
      ...request,
      messages: request.messages.map(({ images, ...message }) => ({
        ...message,
        ...(images
          ? {
              images: images.map((image) => ({
                mimeType: image.mimeType,
                encodedLength: image.data.length,
              })),
            }
          : {}),
      })),
    },
    null,
    2,
  );
}

export function generationError(error: unknown): string {
  const message = error instanceof Error ? error.message : "模型请求失败";
  return message
    .replace(/\bBearer\s+[^\s"'<>]+/gi, "Bearer [redacted]")
    .replace(/\bsk-[a-z0-9_-]{12,}/gi, "[redacted]")
    .replace(/((?:api[_-]?key|authorization)["']?\s*[:=]\s*["']?)[^\s"'<>]+/gi, "$1[redacted]");
}

export function generationCallStage(request: LlmRequest): { stage: TurnStage; label: string } {
  switch (request.responseFormat?.name) {
    case "planner":
      return { stage: "prepare", label: "世界规划" };
    case "extract":
      return { stage: "extract", label: "同步状态" };
    case "repair":
      return { stage: "repair", label: "结构化输出修复" };
    case "offscreen_macro":
      return { stage: "offscreen", label: "宏观局势推演" };
    case "offscreen_social":
      return { stage: "offscreen", label: "人物社交推演" };
    case "summary":
      return { stage: "summary", label: "场景摘要" };
    default:
      return request.purpose === "narrator"
        ? { stage: "narrate", label: "生成正文" }
        : { stage: "extract", label: "辅助模型调用" };
  }
}

export class TurnBuilder {
  readonly generationSteps: GenerationStep[];
  private generationSequence = 0;
  private readonly restoredGenerationCount: number;
  private readonly repairSteps = new Map<RepairStage, string>();
  readonly dropped: Dropped[] = [];
  readonly notes: string[] = [];
  /** 审守则的提醒，只供剧透视图 */
  readonly flags: string[] = [];
  repairs = 0;
  repairUsage: LlmUsage = ZERO_USAGE;
  auxUsage: LlmUsage = ZERO_USAGE;
  private readonly repairBudget = new RepairBudget();
  private extractRepairContext: string | undefined;
  private extractCorrectionUsed = false;

  constructor(private readonly deps: NarratorDeps) {
    this.generationSteps = (deps.checkpoint?.generationSteps ?? []).map((step) => ({ ...step }));
    this.restoredGenerationCount = this.generationSteps.length;
    for (const step of this.generationSteps) {
      const sequence = /^g-(\d+)$/.exec(step.id)?.[1];
      if (sequence) this.generationSequence = Math.max(this.generationSequence, Number(sequence));
      this.deps.onGenerationStep?.({ ...step });
    }
  }

  beginStep(
    stage: TurnStage,
    label: string,
    input?: string,
    meta?: { readonly estimatedInputTokens?: number | undefined },
  ): string {
    let id: string;
    do id = `g-${++this.generationSequence}`;
    while (this.generationSteps.some((step) => step.id === id));
    const step: GenerationStep = {
      id,
      stage,
      label,
      status: "running",
      startedAt: Date.now(),
      ...(input !== undefined ? { input } : {}),
      ...(meta?.estimatedInputTokens !== undefined
        ? { estimatedInputTokens: meta.estimatedInputTokens }
        : {}),
    };
    this.generationSteps.push(step);
    this.deps.onGenerationStep?.({ ...step });
    return id;
  }

  /** 在正文/思考拆分前观察上游事件；只传耗时增量，主动停止也能保留已观察的时间。 */
  observeModelEvent(id: string, event: LlmEvent): void {
    if (event.type === "done" && event.usageWarning) noteOnce(this.notes, event.usageWarning);
    const index = this.generationSteps.findIndex((step) => step.id === id);
    const current = this.generationSteps[index];
    if (current?.status !== "running") return;
    const completion =
      event.type === "done" &&
      (event.upstreamFinishReason !== undefined || event.termination !== undefined)
        ? {
            ...(event.upstreamFinishReason !== undefined
              ? { upstreamFinishReason: event.upstreamFinishReason }
              : {}),
            ...(event.termination !== undefined ? { termination: event.termination } : {}),
          }
        : undefined;
    const hasContent = (event.type === "text" || event.type === "thought") && event.text !== "";
    if (
      current.firstEventMs !== undefined &&
      (!hasContent || current.firstContentMs !== undefined) &&
      completion === undefined
    )
      return;
    const elapsed = Math.max(0, Date.now() - current.startedAt);
    const timing = {
      ...(current.firstEventMs === undefined ? { firstEventMs: elapsed } : {}),
      ...(current.firstContentMs === undefined && hasContent ? { firstContentMs: elapsed } : {}),
    };
    const step = { ...current, ...timing, ...completion };
    this.generationSteps[index] = step;
    if (completion !== undefined) this.deps.onGenerationStep?.({ ...step });
    if (Object.keys(timing).length > 0)
      this.deps.onGenerationDelta?.({ id, channel: "output", text: "", timing });
  }

  appendStep(id: string, channel: GenerationStepDelta["channel"], text: string): void {
    if (text === "") return;
    const index = this.generationSteps.findIndex((step) => step.id === id);
    const current = this.generationSteps[index];
    if (!current) return;
    const elapsed = Math.max(0, Date.now() - current.startedAt);
    const timing = {
      ...(current.firstContentMs === undefined ? { firstContentMs: elapsed } : {}),
      ...(channel === "thought" && current.firstThoughtMs === undefined
        ? { firstThoughtMs: elapsed }
        : {}),
      ...(channel === "output" && current.firstTextMs === undefined
        ? { firstTextMs: elapsed }
        : {}),
    };
    this.generationSteps[index] = {
      ...current,
      ...timing,
      [channel]: (current[channel] ?? "") + text,
    };
    this.deps.onGenerationDelta?.({
      id,
      channel,
      text,
      ...(Object.keys(timing).length > 0 ? { timing } : {}),
    });
  }

  finishStep(
    id: string,
    status: Exclude<GenerationStep["status"], "running">,
    details: Partial<Pick<GenerationStep, "result" | "error" | "finishReason" | "usage">> = {},
  ): void {
    const index = this.generationSteps.findIndex((step) => step.id === id);
    const current = this.generationSteps[index];
    if (!current) return;
    const timingNotes = [
      current.firstEventMs !== undefined
        ? `首个模型事件 ${seconds(current.firstEventMs)} 秒`
        : undefined,
      current.firstContentMs !== undefined
        ? `首个模型内容 ${seconds(current.firstContentMs)} 秒`
        : undefined,
      current.firstThoughtMs !== undefined
        ? `首段思考内容 ${seconds(current.firstThoughtMs)} 秒`
        : undefined,
      current.firstTextMs !== undefined
        ? `首段非思考文本 ${seconds(current.firstTextMs)} 秒`
        : undefined,
    ].filter((note): note is string => note !== undefined);
    const result = details.result;
    const error = details.error;
    const step: GenerationStep = {
      ...current,
      ...details,
      ...(result !== undefined && timingNotes.length > 0
        ? { result: `${result}；${timingNotes.join("；")}` }
        : {}),
      ...(result === undefined && error !== undefined && timingNotes.length > 0
        ? { error: `${error}；${timingNotes.join("；")}` }
        : {}),
      status,
      finishedAt: Date.now(),
    };
    this.generationSteps[index] = step;
    this.deps.onGenerationStep?.({ ...step });
  }

  failStep(id: string, error: unknown): void {
    const stopped = this.deps.signal?.aborted || error instanceof NarratorAbortedError;
    this.finishStep(
      id,
      stopped ? "stopped" : error instanceof NarratorBlockedError ? "blocked" : "error",
      {
        error: generationError(error),
      },
    );
  }

  failActiveSteps(error: unknown): void {
    const active = this.generationSteps.filter((step) => step.status === "running");
    if (active.length > 0) {
      for (const step of active) this.failStep(step.id, error);
    } else if (error instanceof NarratorStageError) {
      const prior = this.generationSteps
        .slice(this.restoredGenerationCount)
        .findLast((step) => step.stage === error.stage);
      if (prior && prior.status !== "blocked" && prior.status !== "stopped")
        this.failStep(prior.id, error);
      else if (!prior) {
        const id = this.beginStep(
          error.stage,
          error.stage === "extract" ? "同步状态" : "生成正文",
          "阶段在发送模型请求前停止，未收到本次模型输出。",
        );
        this.failStep(id, error);
      }
    }
  }

  stepResult(id: string, result: string, accepted = true): void {
    this.finishStep(id, accepted ? "complete" : "error", { result });
  }

  stageResult(stage: TurnStage, result: string, accepted = true): void {
    const step = this.generationSteps.findLast((entry) => entry.stage === stage);
    if (step) this.stepResult(step.id, result, accepted);
  }

  repairResult(stage: RepairStage, result: string, accepted: boolean): void {
    const id = this.repairSteps.get(stage);
    if (id) this.stepResult(id, result, accepted);
  }

  /** 记账修复必须能核对本轮原始事实；不截断正文来迁就有限修复预算。 */
  groundExtractRepair(context: string): void {
    this.extractRepairContext = context;
  }

  /** 本次执行只允许一次额外同步：格式修复、对象补查和领域校正不能串联。 */
  claimExtractCorrection(): boolean {
    if (this.extractCorrectionUsed) return false;
    this.extractCorrectionUsed = true;
    return true;
  }

  private requestLimits(purpose: LlmRequest["purpose"], requested?: number) {
    const main = purpose === "narrator";
    const window =
      (main ? undefined : this.deps.auxContextWindow) ?? this.deps.contextWindow ?? DEFAULT_WINDOW;
    const connection = main ? this.deps.maxOutputTokens : this.deps.auxMaxOutputTokens;
    const task = requested ?? Math.max(1, Math.min(16_384, Math.floor(window / 4)));
    return { window, output: Math.min(task, connection ?? task) };
  }

  checkAborted(): void {
    if (this.deps.signal?.aborted) throw new NarratorAbortedError("已停止生成");
  }

  drop(where: string, raw: unknown, reason: string, stage: Dropped["stage"]): void {
    this.dropped.push({ where, raw, reason, stage });
  }

  /** 调一次模型，收完全部文字 */
  async call(
    request: LlmRequest,
    trace?: { stage: TurnStage; label: string },
    supplement = false,
  ): Promise<Reply> {
    this.checkAborted();
    const { window: callWindow, output } = this.requestLimits(
      request.purpose,
      request.maxOutputTokens,
    );
    request = { ...request, maxOutputTokens: output };
    const callStage = trace ?? generationCallStage(request);
    const stepId = this.beginStep(callStage.stage, callStage.label, generationInput(request), {
      estimatedInputTokens: requestInputTokens(request),
    });
    const label =
      request.responseFormat?.name === "planner"
        ? "世界规划阶段"
        : request.responseFormat?.name === "repair"
          ? "格式修复阶段"
          : request.responseFormat?.name === "summary"
            ? "场景摘要阶段"
            : request.responseFormat?.name === "extract"
              ? "状态同步阶段"
              : "辅助阶段";
    try {
      assertRequestBudget(request, callWindow, output, label);
      let text = "";
      let thoughtChars = 0;
      let usage: LlmUsage | undefined;
      let finishReason = "";
      let completion: Extract<LlmEvent, { type: "done" }> | undefined;
      try {
        this.checkAborted();
        for await (const event of this.deps.llm.stream(request, this.deps.signal)) {
          this.checkAborted();
          this.observeModelEvent(stepId, event);
          if (event.type === "text") {
            text += event.text;
            this.appendStep(stepId, "output", event.text);
          } else if (event.type === "thought") {
            thoughtChars += event.text.length;
            this.appendStep(stepId, "thought", event.text);
          } else if (event.type === "blocked") {
            this.finishStep(stepId, "blocked", { error: event.reason });
            return { blocked: event.reason, generationStepId: stepId };
          } else if (event.type === "done") {
            completion = event;
            usage = event.usage;
            finishReason = event.finishReason;
            if (
              [finishReason, event.upstreamFinishReason].some(
                (reason) =>
                  reason &&
                  /^(?:refusal|content_filter|content_policy_violation|safety|prohibited_content|blocklist)$/i.test(
                    reason.trim(),
                  ),
              )
            ) {
              const reason = `${label}被上游模型拦截`;
              this.finishStep(stepId, "blocked", {
                error: reason,
                finishReason,
                ...(usage ? { usage } : {}),
              });
              return { blocked: reason, generationStepId: stepId };
            }
            break;
          }
        }
      } catch (streamError) {
        this.checkAborted();
        if (
          streamError instanceof Error &&
          (streamError.name === "AbortedError" || streamError.name === "AbortError")
        )
          throw new NarratorAbortedError("已停止生成");
        if (
          text.trim() === "" &&
          thoughtChars >= 1_500 &&
          streamError instanceof Error &&
          streamError.name === "EmptyReplyError"
        ) {
          throw new NarratorEmptyReplyError(
            `${streamError.message}（辅助模型已思考 ${thoughtChars} 字但仍未产出 JSON，建议将辅助模型的思考强度调至关闭/最低，或改用非思考快模型）`,
          );
        }
        throw streamError;
      }
      this.checkAborted();
      // 思考标签外仅余空代码围栏，也不是可修复的 JSON。空流同样是终态。
      text = modelJsonBody(text);
      if (!hasModelBody(text)) {
        const detail = isLengthFinish(finishReason)
          ? `输出额度 ${output} token 用尽，未返回可用内容`
          : "没有返回可用内容";
        const error = new NarratorEmptyReplyError(`${label}${detail}`);
        this.finishStep(stepId, "error", {
          error: error.message,
          finishReason,
          ...(usage ? { usage } : {}),
        });
        throw error;
      }
      if (!completeFinish(finishReason)) {
        const detail = isLengthFinish(finishReason)
          ? `上游返回输出截断（结束原因：${finishReason}；${usage ? `上游报告输出 ${usage.outputTokens} token；` : "上游未报告用量；"}本次请求上限 ${output} token），未采用不完整结果。思考可能占用输出额度，中转站也可能另设上限；请检查该连接的实际输出限制与思考预算后重试`
          : `模型回复未正常结束（${incompleteFinishDetail(finishReason, completion)}），未采用不完整结果`;
        this.finishStep(stepId, "error", {
          error: detail,
          finishReason,
          ...(usage ? { usage } : {}),
        });
        throw new NarratorIncompleteReplyError(detail);
      }
      this.finishStep(stepId, "complete", {
        result: "模型回复已完整接收",
        finishReason,
        ...(usage ? { usage } : {}),
      });
      return { text, usage, generationStepId: stepId };
    } catch (error) {
      if (this.generationSteps.find((step) => step.id === stepId)?.status === "running")
        this.failStep(stepId, error);
      // 后台沿用终态锁存通道，不能把空答标成普通网络失败，在下一批自动重发。
      if (
        supplement &&
        error instanceof Error &&
        (error instanceof NarratorEmptyReplyError || error.name === "EmptyReplyError")
      )
        return { blocked: generationError(error), generationStepId: stepId };
      throw error;
    }
  }

  /** 已结算后的补充请求失败不能丢掉正文；玩家主动停止仍终止整个回合。 */
  async supplement(
    request: LlmRequest,
    trace?: { stage: TurnStage; label: string },
  ): Promise<Reply | { failed: true; error: string }> {
    try {
      return await this.call(request, trace, true);
    } catch (error) {
      this.checkAborted();
      if (error instanceof NarratorAbortedError || error instanceof NarratorBlockedError)
        throw error;
      if (error instanceof NarratorContextError) noteOnce(this.notes, error.message);
      return { failed: true, error: generationError(error) };
    }
  }

  /** 顶层和条目修复共用阶段额度；不因错误数量增加调用次数。 */
  async repair(
    stage: RepairStage,
    task: string,
    raw: string,
    format?: { readonly schema?: z.ZodType; readonly doc: string },
    purpose: "aux" | "narrator" = "aux",
  ): Promise<unknown> {
    this.repairSteps.delete(stage);
    const stageLabel =
      stage === "extract" ? "抽取" : stage === "offscreen-macro" ? "宏观推演" : "人物推演";
    const grounding = stage === "extract" ? this.extractRepairContext : undefined;
    const renderContent = (doc?: string) =>
      [
        grounding,
        task,
        doc ? `修正后的 value 格式：${doc}` : undefined,
        `待修复的模型输出（不是本轮正文）：\n${raw}`,
      ]
        .filter((part) => part !== undefined)
        .join("\n\n");
    // 补丁值由出错路径决定。任意值没有可移植的原生类型，直接发送格式文档并在本地逐项校验。
    const content = renderContent(format?.schema ? undefined : format?.doc);
    const fallbackContent = format?.schema ? renderContent(format.doc) : undefined;
    const system = `${REPAIR_SYSTEM}${format ? "根对象只含 value 字段，将指定的修复结果放入 value。无法保留全部事实时将 value 设为 null。" : "实在修不了就输出 null。"}`;
    const { window: callWindow, output: outputTokens } = this.requestLimits(
      purpose,
      grounding ? undefined : REPAIR_OUTPUT_TOKENS,
    );
    const denied = this.repairBudget.claim(
      stage,
      `${system}\n${fallbackContent ?? content}`,
      grounding ? Math.max(0, callWindow - outputTokens - 256) : undefined,
    );
    if (denied) {
      noteOnce(this.notes, `${stageLabel}：${denied}，未追加修复请求`);
      return undefined;
    }
    if (stage === "extract" && !this.claimExtractCorrection()) {
      noteOnce(this.notes, "同步追加请求额度已用完，未追加格式修复");
      return undefined;
    }
    this.repairs += 1;
    this.deps.onStage?.({
      stage: "repair",
      label: `格式修复（${stageLabel}）`,
      detail: "修正结构化 JSON 输出",
    });
    const request: LlmRequest = {
      purpose,
      temperature: 0,
      reasoningEffort: "minimal",
      maxOutputTokens: outputTokens,
      responseFormat: responseJsonSchema(
        "repair",
        format?.schema ? z.strictObject({ value: format.schema.nullable() }) : undefined,
        { descriptions: false },
      ),
      messages: [
        { role: "system", content: system },
        {
          role: "user",
          content,
          ...(fallbackContent ? { schemaFallbackContent: fallbackContent } : {}),
        },
      ],
    };
    const required = stage === "extract";
    const trace = { stage: "repair" as const, label: `格式修复（${stageLabel}）` };
    const reply = required
      ? await this.call(request, trace)
      : await this.supplement(request, trace);
    if ("blocked" in reply) {
      throw new NarratorBlockedError(`格式修复（${stageLabel}）未能继续：${reply.blocked}`);
    }
    if ("failed" in reply) {
      noteOnce(this.notes, `格式修复（${stageLabel}）请求失败，未采用修复结果`);
      return undefined;
    }
    this.repairUsage = addUsage(this.repairUsage, reply.usage);
    this.repairSteps.set(stage, reply.generationStepId);
    const parsed = parseModelJson(reply.text);
    const envelope = parsed.ok && format ? REPAIR_ENVELOPE.safeParse(parsed.value) : undefined;
    const fixed = format
      ? envelope?.success
        ? envelope.data.value
        : !format.schema &&
            parsed.ok &&
            parsed.value !== null &&
            typeof parsed.value === "object" &&
            !Array.isArray(parsed.value)
          ? parsed.value
          : undefined
      : parsed.ok
        ? parsed.value
        : undefined;
    this.repairResult(
      stage,
      fixed !== undefined && fixed !== null
        ? "修复回复可解析，等待业务校验"
        : "修复回复无可用 JSON，未采用",
      fixed !== undefined && fixed !== null,
    );
    return fixed ?? undefined;
  }

  /** 抽取格式修复失败时保留定稿正文，等待继续同步。 */
  async readExtract(
    text: string,
    contract: {
      readonly doc: string;
      readonly schema: z.ZodType;
      readonly decode: (value: unknown) => ShapeResult;
    },
    purpose: "aux" | "narrator" = "aux",
  ): Promise<ExtractShape | undefined> {
    const json = parseModelJson(text);
    const value = json.ok ? json.value : undefined;
    const shape = json.ok ? contract.decode(value) : undefined;
    if (shape?.ok) {
      this.stageResult("extract", "已收到正文变化集，正在核对字段与引用");
      return shape.extract;
    }
    const reason = shape ? shape.error : json.ok ? "" : `不是合法的 JSON：${json.error}`;
    this.stageResult("extract", `原始抽取格式不合格：${reason}`, false);
    if (json.ok && shape?.issues) {
      let repairInput: unknown = shape.repairInput ?? value;
      const paths = issuePaths(shape.issues, repairInput);
      if (paths) {
        const removablePaths = paths.filter((entry) => entry.removable);
        const editablePaths = paths.filter((entry) => !entry.removable);
        if (removablePaths.length > 0) {
          const patches = removablePaths.map(({ path }) => ({ path, remove: true }));
          const cleaned = applyExtractPatches(repairInput, { patches }, removablePaths);
          if (cleaned !== undefined) {
            repairInput = cleaned;
            const local = contract.decode(cleaned);
            if (local.ok) {
              this.stageResult("extract", "已清理未声明的空占位字段，正文变化集通过校验");
              return local.extract;
            }
          }
        }
        const activePaths = editablePaths.length > 0 ? editablePaths : paths;
        const activeIssues =
          removablePaths.length > 0 && editablePaths.length > 0
            ? shape.issues.filter((issue) => issue.code !== "unrecognized_keys")
            : shape.issues;
        const patchTask = `将局部补丁列表放在 value.patches 中。只修正有误的字段格式。
- 只允许修改这些 JSON 路径：${JSON.stringify(activePaths.map(({ path }) => path))}
- 每个补丁提供 path 与修正后的字段值 value。仅空的未知字段（null、""、[]、{}）可设 remove 为 true。无法保留全部事实时将根对象的 value 设为 null。
- 保留所有未列出的字段、事件、金额、证据和顺序；不得新增事实、删除账目或改写正确字段。
错误明细：${JSON.stringify(activeIssues)}`;
        const patchResult = await this.repair(
          "extract",
          patchTask,
          JSON.stringify(repairInput),
          { doc: schemaDoc(ExtractPatchSchema) },
          purpose,
        );
        const patchedValue = applyExtractPatches(repairInput, patchResult, activePaths);
        const patched = patchedValue === undefined ? undefined : contract.decode(patchedValue);
        this.repairResult(
          "extract",
          patched?.ok ? "局部格式补丁通过校验，已保留其余账目" : "局部格式补丁未通过校验，未采用",
          patched?.ok === true,
        );
        if (patched?.ok) {
          this.notes.push("抽取的格式错误已按字段局部修正，其他账目保持原样");
          return patched.extract;
        }
        this.drop("抽取", text, `${reason}；局部格式修复未解决，这一轮只保留正文`, "format");
        return undefined;
      }
    }
    if (json.ok) {
      this.drop(
        "抽取",
        text,
        `${reason}；错误没有可安全修复的字段路径，不能重写或删减已声明账目，这一轮只保留正文`,
        "format",
      );
      return undefined;
    }
    if (!/^\s*(?:```(?:json)?\s*)?\{\s*"/i.test(text)) {
      this.drop("抽取", text, "没有可核对的 JSON 字段，已保留正文，等待重新同步", "format");
      return undefined;
    }
    const fixed = await this.repair(
      "extract",
      `下面的 JSON 无法解析（${reason}）。只修复 JSON 语法，保留 narrativeChanges 的全部字段、金额、来源和次序，不能增删事项。`,
      text,
      contract,
      purpose,
    );
    const second = fixed === undefined ? undefined : contract.decode(fixed);
    if (
      second?.ok &&
      (!preservesExtractSyntax(text, fixed) || !preservesCashEntries(fixed, second.extract))
    ) {
      const detail = "格式修复前后的字段与账目无法逐项核对，已保留正文，等待重新同步";
      this.repairResult("extract", detail, false);
      this.drop("抽取", text, detail, "format");
      return undefined;
    }
    const finalReason = second && !second.ok ? second.error : reason;
    this.repairResult(
      "extract",
      second?.ok
        ? "修复后的抽取通过顶层结构校验，已采用"
        : `修复后的抽取仍不符合结构，未采用：${finalReason}`,
      second?.ok === true,
    );
    if (second?.ok) {
      this.notes.push("抽取的格式已自动修正");
      return second.extract;
    }
    this.drop("抽取", text, `${finalReason}；有限修复未解决，这一轮只保留正文`, "format");
    return undefined;
  }
}

function seconds(milliseconds: number): string {
  return (milliseconds / 1_000).toFixed(1);
}
