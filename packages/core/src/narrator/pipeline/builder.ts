import type { z } from "zod";
import type { LlmRequest, LlmUsage } from "../../kernel/ports";
import type { GenerationStep, GenerationStepDelta } from "../../schemas/generation";
import type { TurnStage } from "../../schemas/turn";
import { type ExtractShape, issueText, parseModelJson, type ShapeResult } from "../block";
import { assertRequestBudget, DEFAULT_WINDOW, NarratorContextError } from "../budget";
import { NarratorStageError } from "../checkpoint";
import { completeFinish, isLengthFinish } from "../completion";
import { responseJsonSchema, schemaDoc } from "../doc";
import { JudgeDocSchema, type JudgeShape, readJudgeShape } from "../stages";
import {
  REPAIR_OUTPUT_TOKENS,
  RepairBudget,
  type RepairStage,
  type ValidationEntry,
  validateEntries,
} from "../validation";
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
  "你负责修复 JSON 格式。只输出修好的 JSON，不要解释，不要代码块。不改原意，不补充原文没有的内容；实在修不了就输出 null。";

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

  beginStep(stage: TurnStage, label: string, input?: string): string {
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
    };
    this.generationSteps.push(step);
    this.deps.onGenerationStep?.({ ...step });
    return id;
  }

  appendStep(id: string, channel: GenerationStepDelta["channel"], text: string): void {
    if (text === "") return;
    const index = this.generationSteps.findIndex((step) => step.id === id);
    const current = this.generationSteps[index];
    if (!current) return;
    this.generationSteps[index] = { ...current, [channel]: (current[channel] ?? "") + text };
    this.deps.onGenerationDelta?.({ id, channel, text });
  }

  finishStep(
    id: string,
    status: Exclude<GenerationStep["status"], "running">,
    details: Partial<Pick<GenerationStep, "result" | "error" | "finishReason">> = {},
  ): void {
    const index = this.generationSteps.findIndex((step) => step.id === id);
    const current = this.generationSteps[index];
    if (!current) return;
    const step: GenerationStep = {
      ...current,
      ...details,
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
    const output = request.maxOutputTokens ?? this.deps.auxMaxOutputTokens ?? 4_096;
    request = { ...request, maxOutputTokens: output };
    const callStage = trace ?? generationCallStage(request);
    const stepId = this.beginStep(callStage.stage, callStage.label, generationInput(request));
    const label =
      request.responseFormat?.name === "judge"
        ? "① 判断阶段"
        : request.responseFormat?.name === "repair"
          ? "格式修复阶段"
          : request.responseFormat?.name === "summary"
            ? "场景摘要阶段"
            : "辅助阶段";
    try {
      assertRequestBudget(
        request,
        this.deps.auxContextWindow ?? this.deps.contextWindow ?? DEFAULT_WINDOW,
        output,
        label,
      );
      let text = "";
      let usage: LlmUsage | undefined;
      let finishReason = "";
      for await (const event of this.deps.llm.stream(request, this.deps.signal)) {
        this.checkAborted();
        if (event.type === "text") {
          text += event.text;
          this.appendStep(stepId, "output", event.text);
        } else if (event.type === "thought") {
          this.appendStep(stepId, "thought", event.text);
        } else if (event.type === "blocked") {
          this.finishStep(stepId, "blocked", { error: event.reason });
          return { blocked: event.reason, generationStepId: stepId };
        } else if (event.type === "done") {
          usage = event.usage;
          finishReason = event.finishReason;
        }
      }
      this.checkAborted();
      if (!completeFinish(finishReason)) {
        const detail = isLengthFinish(finishReason)
          ? `输出达到上限（${usage ? `已用 ${usage.outputTokens} token，` : ""}请求上限 ${output} token，含模型思考），请提高辅助模型的最大输出后重试`
          : `模型回复未正常结束（结束原因：${finishReason || "未提供"}），未采用不完整结果`;
        this.finishStep(stepId, "error", { error: detail, finishReason });
        throw new NarratorIncompleteReplyError(detail);
      }
      this.finishStep(stepId, "complete", { result: "模型回复已完整接收", finishReason });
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
  ): Promise<Reply | { failed: true }> {
    try {
      return await this.call(request, trace);
    } catch (error) {
      this.checkAborted();
      if (error instanceof NarratorAbortedError || error instanceof NarratorBlockedError)
        throw error;
      if (error instanceof NarratorContextError) noteOnce(this.notes, error.message);
      return { failed: true };
    }
  }

  /** 顶层和条目修复共用阶段额度；不因错误数量增加调用次数。 */
  async repair(stage: RepairStage, task: string, raw: string): Promise<unknown> {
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
    const content = [grounding, task, `待修复的模型输出（不是本轮正文）：\n${raw}`]
      .filter((part) => part !== undefined)
      .join("\n\n");
    const auxWindow = this.deps.auxContextWindow ?? this.deps.contextWindow ?? DEFAULT_WINDOW;
    const outputTokens = grounding
      ? (this.deps.auxMaxOutputTokens ?? Math.max(1, Math.min(16_384, Math.floor(auxWindow / 4))))
      : REPAIR_OUTPUT_TOKENS;
    const denied = this.repairBudget.claim(
      stage,
      `${REPAIR_SYSTEM}\n${content}`,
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
      maxOutputTokens: outputTokens,
      responseFormat: responseJsonSchema("repair"),
      messages: [
        { role: "system", content: REPAIR_SYSTEM },
        { role: "user", content },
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
    this.repairResult(
      stage,
      parsed.ok && parsed.value !== null
        ? "修复回复可解析，等待业务校验"
        : "修复回复无可用 JSON，未采用",
      parsed.ok && parsed.value !== null,
    );
    return parsed.ok && parsed.value !== null ? parsed.value : undefined;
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
    contract: { readonly doc: string; readonly decode: (value: unknown) => ShapeResult },
  ): Promise<ExtractShape> {
    const json = parseModelJson(text);
    const shape = json.ok ? contract.decode(json.value) : undefined;
    if (shape?.ok) {
      this.stageResult("extract", "抽取顶层结构可解析，正在校验事件与指令");
      return shape.extract;
    }
    const reason = shape ? shape.error : json.ok ? "" : `不是合法的 JSON：${json.error}`;
    this.stageResult("extract", `原始抽取格式不合格：${reason}`, false);
    const fixed = await this.repair(
      "extract",
      `下面的抽取结果解析不了（${reason}）。只按本轮 TurnDelta 格式修正事实，不改写为内核事件或指令，不删事实：${contract.doc}`,
      text,
    );
    const second = fixed === undefined ? undefined : contract.decode(fixed);
    this.repairResult(
      "extract",
      second?.ok ? "修复后的抽取通过顶层结构校验，已采用" : "修复后的抽取仍不符合结构，未采用",
      second?.ok === true,
    );
    if (second?.ok) {
      this.notes.push("抽取的格式已自动修正");
      return second.extract;
    }
    this.drop("抽取", text, `${reason}；有限修复未解决，这一轮只保留正文`, "format");
    return {};
  }
}
