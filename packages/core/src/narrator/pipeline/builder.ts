import { z } from "zod";
import type { LlmEvent, LlmRequest, LlmUsage } from "../../kernel/ports";
import type { GenerationStep, GenerationStepDelta } from "../../schemas/generation";
import type { TurnStage } from "../../schemas/turn";
import {
  type ExtractPatch,
  ExtractPatchSchema,
  type ExtractShape,
  issueText,
  parseModelJson,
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
import { JudgeDocSchema, type JudgeShape, readJudgeShape } from "../stages";
import {
  REPAIR_OUTPUT_TOKENS,
  RepairBudget,
  type RepairStage,
  type ValidationEntry,
  validateEntries,
} from "../validation";
import { planRootDomainRepair, preservesExtractPatchValue } from "./extract-repair";
import {
  addUsage,
  type Dropped,
  NarratorAbortedError,
  NarratorBlockedError,
  type NarratorDeps,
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

function issuePaths(issues: readonly z.ZodIssue[]): RepairPath[] | undefined {
  const paths: RepairPath[] = [];
  for (const issue of issues) {
    if (issue.code === "unrecognized_keys") {
      const parentPath = issue.path.filter(
        (part): part is JsonPathPart => typeof part === "string" || typeof part === "number",
      );
      for (const key of issue.keys) {
        if (typeof key === "string") paths.push({ path: [...parentPath, key], removable: true });
      }
    } else if (issue.path.length > 0) {
      const path = issue.path.filter(
        (part): part is JsonPathPart => typeof part === "string" || typeof part === "number",
      );
      if (path.length !== issue.path.length) return undefined;
      paths.push({ path, removable: false });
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
        if (!preservesExtractPatchValue(parent[leaf], patch.value)) return undefined;
        parent[leaf] = patch.value;
      }
    } else {
      if (typeof leaf !== "string") return undefined;
      if (patch.remove === true) {
        // 未知位置也可能装着真实交易；不能靠删除非空内容让账目假装通过。
        if (!emptyUnknownField((parent as Record<string, unknown>)[leaf])) return undefined;
        delete (parent as Record<string, unknown>)[leaf];
      } else {
        if (!preservesExtractPatchValue((parent as Record<string, unknown>)[leaf], patch.value))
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
    case "judge":
      return { stage: "judge", label: "① 意图判断与因果裁决" };
    case "extract":
      return { stage: "extract", label: "④ 状态抽取与记账" };
    case "repair":
      return { stage: "repair", label: "结构化输出修复" };
    case "offscreen_macro":
      return { stage: "offscreen", label: "⑥ 宏观局势推演" };
    case "offscreen_social":
      return { stage: "offscreen", label: "⑥ 人物社交推演" };
    case "summary":
      return { stage: "summary", label: "⑦ 场景摘要" };
    default:
      return request.purpose === "narrator"
        ? { stage: "narrate", label: "③ 正文生成" }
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
  /** ⑤ 审守则的提醒，只供剧透视图 */
  readonly flags: string[] = [];
  repairs = 0;
  repairUsage: LlmUsage = ZERO_USAGE;
  auxUsage: LlmUsage = ZERO_USAGE;
  private readonly repairBudget = new RepairBudget();
  private extractRepairContext: string | undefined;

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
          error.stage === "extract"
            ? "④ 状态抽取与记账"
            : error.stage === "judge"
              ? "① 意图判断与因果裁决"
              : "③ 正文生成",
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

  checkAborted(): void {
    if (this.deps.signal?.aborted) throw new NarratorAbortedError("已停止生成");
  }

  drop(where: string, raw: unknown, reason: string, stage: Dropped["stage"]): void {
    this.dropped.push({ where, raw, reason, stage });
  }

  /** 调一次模型，收完全部文字 */
  async call(request: LlmRequest, trace?: { stage: TurnStage; label: string }): Promise<Reply> {
    this.checkAborted();
    const auxWindow = this.deps.auxContextWindow ?? this.deps.contextWindow ?? DEFAULT_WINDOW;
    // 判断等辅助调用也可能把思考计入输出；未配置时与抽取共用窗口比例，避免固定 4K 提前截断。
    const output =
      request.maxOutputTokens ??
      this.deps.auxMaxOutputTokens ??
      Math.max(1, Math.min(16_384, Math.floor(auxWindow / 4)));
    request = { ...request, maxOutputTokens: output };
    const callStage = trace ?? generationCallStage(request);
    const stepId = this.beginStep(callStage.stage, callStage.label, generationInput(request), {
      estimatedInputTokens: requestInputTokens(request),
    });
    const label =
      request.responseFormat?.name === "judge"
        ? "① 判断阶段"
        : request.responseFormat?.name === "repair"
          ? "格式修复阶段"
          : request.responseFormat?.name === "summary"
            ? "场景摘要阶段"
            : "辅助阶段";
    try {
      assertRequestBudget(request, auxWindow, output, label);
      let text = "";
      let thoughtChars = 0;
      let usage: LlmUsage | undefined;
      let finishReason = "";
      let completion: Extract<LlmEvent, { type: "done" }> | undefined;
      try {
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
          }
        }
      } catch (streamError) {
        if (
          text.trim() === "" &&
          thoughtChars >= 1_500 &&
          streamError instanceof Error &&
          !(streamError instanceof NarratorAbortedError)
        ) {
          throw new Error(
            `${streamError.message}（辅助模型已思考 ${thoughtChars} 字但仍未产出 JSON，建议将辅助模型的思考强度调至关闭/最低，或改用非思考快模型）`,
          );
        }
        throw streamError;
      }
      this.checkAborted();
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
      throw error;
    }
  }

  /** 已结算后的补充请求失败不能丢掉正文；玩家主动停止仍终止整个回合。 */
  async supplement(
    request: LlmRequest,
    trace?: { stage: TurnStage; label: string },
  ): Promise<Reply | { failed: true; error: string }> {
    try {
      return await this.call(request, trace);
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
    format?: { readonly schema: z.ZodType; readonly doc: string },
  ): Promise<unknown> {
    this.repairSteps.delete(stage);
    const stageLabel =
      stage === "judge"
        ? "判断"
        : stage === "extract"
          ? "抽取"
          : stage === "extract-rules"
            ? "实体ID"
            : stage === "offscreen-macro"
              ? "宏观推演"
              : "人物推演";
    const grounding =
      stage === "extract" || stage === "extract-rules" ? this.extractRepairContext : undefined;
    const renderContent = (doc?: string) =>
      [
        grounding,
        task,
        doc ? `修正后的 value 格式：${doc}` : undefined,
        `待修复的模型输出（不是本轮正文）：\n${raw}`,
      ]
        .filter((part) => part !== undefined)
        .join("\n\n");
    const content = renderContent();
    const fallbackContent = format ? renderContent(format.doc) : undefined;
    const system = `${REPAIR_SYSTEM}${format ? "根对象只含 value 字段：value 放修正后的完整对象；无法保留真实账目时 value 写 null。" : "实在修不了就输出 null。"}`;
    const auxWindow = this.deps.auxContextWindow ?? this.deps.contextWindow ?? DEFAULT_WINDOW;
    const outputTokens = grounding
      ? (this.deps.auxMaxOutputTokens ?? Math.max(1, Math.min(16_384, Math.floor(auxWindow / 4))))
      : REPAIR_OUTPUT_TOKENS;
    const denied = this.repairBudget.claim(
      stage,
      `${system}\n${fallbackContent ?? content}`,
      grounding ? Math.max(0, auxWindow - outputTokens - 256) : undefined,
    );
    if (denied) {
      noteOnce(this.notes, `${stageLabel}：${denied}，未追加修复请求`);
      return undefined;
    }
    this.repairs += 1;
    this.deps.onStage?.({
      stage: "repair",
      label: stage === "extract-rules" ? "实体 ID 自动修正" : `格式修复（${stageLabel}）`,
      detail:
        stage === "extract-rules" ? "核对并修正引用错误的人物或目录 ID" : "修正结构化 JSON 输出",
    });
    const request: LlmRequest = {
      purpose: "aux",
      temperature: 0,
      reasoningEffort: "minimal",
      maxOutputTokens: outputTokens,
      responseFormat: responseJsonSchema(
        "repair",
        format ? z.strictObject({ value: format.schema.nullable() }) : undefined,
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
    const required = stage === "judge" || stage === "extract" || stage === "extract-rules";
    const trace = { stage: "repair" as const, label: `格式修复（${stageLabel}）` };
    const reply = required
      ? await this.call(request, trace)
      : await this.supplement(request, trace);
    if ("blocked" in reply) {
      if (required)
        throw new NarratorBlockedError(`格式修复（${stageLabel}）被上游模型拦截：${reply.blocked}`);
      noteOnce(this.notes, `格式修复（${stageLabel}）被上游模型拦截，未采用修复结果`);
      return undefined;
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

  /** 可选建议直接本地校验，不占用事实修复额度。 */
  validate<T>(where: string, raw: unknown, schema: z.ZodType<T>): T | undefined {
    const first = schema.safeParse(raw);
    if (first.success) return first.data;
    this.drop(where, raw, issueText(first.error), "format");
    return undefined;
  }

  async validateBatch(stage: RepairStage, entries: readonly ValidationEntry[]) {
    const result = await validateEntries(entries, (task, raw) => this.repair(stage, task, raw));
    if (result.repaired.length > 0 || result.failures.length > 0) {
      this.repairResult(
        stage,
        JSON.stringify({
          adopted: result.repaired,
          rejected: result.failures.map(({ entry, reason }) => ({ key: entry.key, reason })),
        }),
        result.repaired.length > 0,
      );
    }
    for (const key of result.repaired) this.notes.push(`${key} 的格式已批量修正`);
    for (const { entry, reason } of result.failures)
      this.drop(entry.key, entry.raw, `${reason}；有限批量修复未解决`, "format");
    return result.values;
  }

  /** ① 判断的顶层结构；有限修复仍失败时交给调用处停止本轮。 */
  async readJudge(text: string): Promise<JudgeShape> {
    const json = parseModelJson(text);
    const shape = json.ok ? readJudgeShape(json.value) : undefined;
    if (shape?.ok) {
      this.stageResult("judge", JSON.stringify(shape.judge, null, 2));
      return shape.judge;
    }
    const reason = shape ? shape.error : json.ok ? "" : `不是合法的 JSON：${json.error}`;
    this.stageResult("judge", `原始判断格式不合格：${reason}`, false);
    const fixed = await this.repair(
      "judge",
      `下面的判断解析不了（${reason}）。修成一个 JSON 对象，格式：${schemaDoc(JudgeDocSchema)}`,
      text,
    );
    const second = fixed === undefined ? undefined : readJudgeShape(fixed);
    this.repairResult(
      "judge",
      second?.ok ? "修复后的判断通过结构校验，已采用" : "修复后的判断仍不符合结构，未采用",
      second?.ok === true,
    );
    if (second?.ok) {
      this.notes.push("判断的格式已自动修正");
      return second.judge;
    }
    this.drop("判断", text, `${reason}；有限修复未解决，不能确认本轮行动条件`, "format");
    return {};
  }

  /** ④ 抽取的顶层结构；有限修复仍失败则不接收模型账目，正文标为未定稿。 */
  async readExtract(
    text: string,
    contract: {
      readonly doc: string;
      readonly schema: z.ZodType;
      readonly decode: (value: unknown) => ShapeResult;
      readonly normalize?: (value: unknown) => unknown;
      /** Only domains that may safely become independent tail facts. */
      readonly factDomains?: readonly string[];
    },
  ): Promise<ExtractShape> {
    const json = parseModelJson(text);
    const value = json.ok ? (contract.normalize?.(json.value) ?? json.value) : undefined;
    const shape = json.ok ? contract.decode(value) : undefined;
    if (shape?.ok) {
      this.stageResult("extract", "抽取顶层结构可解析，正在校验事件与指令");
      return shape.extract;
    }
    const reason = shape ? shape.error : json.ok ? "" : `不是合法的 JSON：${json.error}`;
    this.stageResult("extract", `原始抽取格式不合格：${reason}`, false);
    if (json.ok && shape?.issues) {
      const paths = issuePaths(shape.issues);
      if (paths) {
        const structural =
          contract.normalize && contract.factDomains
            ? planRootDomainRepair(value, paths, contract.factDomains, contract.normalize)
            : undefined;
        if (structural) {
          const fixed = await this.repair(
            "extract",
            `下面的抽取把领域容器 ${structural.domains.join("、")} 错放在根对象。按完整 schema 修复层级和列出的错误，不通过删除非空领域丢弃账目。
- 原有 facts 保持原索引、内容和依赖，只修改错误明细明确报错的字段；不得在其前面或中间插入事实。
- 每个错位领域对象原样搬入 facts 末尾新增的一项，领域操作放在领域容器内，evidence 与领域容器同级；只可补 schema 所需的空值，不改领域 payload。
- 新增项为独立事实：causedBy 写 []，dependsOnMainAction、afterPrevious、atomicWithPrevious 均为 false；evidence 逐字引用该内容对应的本轮正文原句。不得添加其他领域变化或消息。
- 其余元数据、选项、金额、证据及顺序保持不变；只修 sceneMemory 报错的枚举叶子，不把 notes 的合法 hook 改成记忆类型。无法完整保留时 value 写 null。
错误明细：${JSON.stringify(shape.issues)}`,
            JSON.stringify(value),
            contract,
          );
          const normalized = fixed === undefined ? undefined : contract.normalize?.(fixed);
          const preserved = normalized !== undefined && structural.accepts(normalized);
          const repaired = preserved ? contract.decode(normalized) : undefined;
          const finalReason =
            repaired && !repaired.ok
              ? repaired.error
              : "结构修复未完整保留原有事实、错位领域内容或未报错字段";
          this.repairResult(
            "extract",
            repaired?.ok
              ? "领域容器已按完整格式归位，原有账目与顺序保持不变"
              : `结构修复未采用：${finalReason}`,
            repaired?.ok === true,
          );
          if (repaired?.ok) {
            this.notes.push("抽取的错位领域已归入独立事实，原有账目和依赖保持原样");
            return repaired.extract;
          }
          this.drop("抽取", text, `${reason}；${finalReason}，这一轮只保留正文`, "format");
          return {};
        }
        const patchTask = `下面的抽取 JSON 只有指定字段格式不符合 schema。只输出局部补丁，不要重写完整对象：
- 只允许修改这些 JSON 路径：${JSON.stringify(paths.map(({ path }) => path))}
- 每个补丁写 {"path":[...],"value":...}；仅空的未知字段（null、[]、{}）可写 {"path":[...],"remove":true}；未知字段含非空内容时无法用删除修复，返回 null
- 保留所有未列出的字段、事件、金额、证据和顺序；不得新增事实、删除账目或改写正确字段。
错误明细：${JSON.stringify(shape.issues)}`;
        const patchResult = await this.repair("extract", patchTask, JSON.stringify(value), {
          schema: ExtractPatchSchema,
          doc: schemaDoc(ExtractPatchSchema),
        });
        const patchedValue = applyExtractPatches(value, patchResult, paths);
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
        return {};
      }
    }
    if (json.ok) {
      this.drop(
        "抽取",
        text,
        `${reason}；错误没有可安全修复的字段路径，不能重写或删减已声明账目，这一轮只保留正文`,
        "format",
      );
      return {};
    }
    const fixed = await this.repair(
      "extract",
      `下面的抽取结果解析不了（${reason}）。只按本轮 TurnDelta 格式修正事实，不改写为内核事件或指令，不删真实账目。每个 facts 项以领域名为容器，操作字段放进领域对象，evidence 与领域容器同级；纯环境描写且无领域变化的空项归入 sceneMemory，保留真实账目的证据、顺序与依赖。`,
      text,
      contract,
    );
    const second = fixed === undefined ? undefined : contract.decode(fixed);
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
    return {};
  }
}

function seconds(milliseconds: number): string {
  return (milliseconds / 1_000).toFixed(1);
}
