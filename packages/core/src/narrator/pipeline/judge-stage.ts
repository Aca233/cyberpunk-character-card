import type { LlmRequest } from "../../kernel/ports";
import type { LogRecord } from "../../kernel/turnlog";
import type { WorldState } from "../../kernel/world";
import { parseModelJson } from "../block";
import { requestInputTokens } from "../budget";
import { NarratorStageError } from "../checkpoint";
import { responseJsonSchema } from "../doc";
import type { NarratorPlan, PromptExtras } from "../prompts/context";
import { buildFastJudgePrompt, buildJudgePrompt, JUDGE_TEMPERATURE } from "../prompts/judge";
import { FastJudgeDocSchema, JudgeDocSchema, type JudgeShape, type Memory } from "../stages";
import type { TurnBuilder } from "./builder";
import { canUseFastJudge } from "./router";
import { addUsage, type NarratorDeps, NarratorEmptyReplyError } from "./types";

interface FastJudgeRequestContext {
  readonly deps: Pick<NarratorDeps, "data" | "saveId" | "contextWindow" | "auxContextWindow">;
  readonly world: WorldState;
  readonly records: readonly LogRecord[];
  readonly plan: NarratorPlan;
  readonly extras: PromptExtras;
  readonly memories: readonly Memory[];
  readonly allowFast: boolean;
}

interface JudgeStageContext extends FastJudgeRequestContext {
  readonly deps: NarratorDeps;
  readonly b: TurnBuilder;
}

type JudgeStageResult =
  | { readonly kind: "judged"; readonly judge: JudgeShape }
  | { readonly kind: "blocked"; readonly reason: string };

const FAST_JUDGE_INPUT_TOKENS = 3_500;
const FAST_JUDGE_LARGE_WINDOW_TOKENS = 5_500;
// 为供应商的 JSON 提示与 schema 约束说明预留余量，不截断事实来满足快路径预算。
const FAST_JUDGE_ADAPTER_RESERVE = 128;

function fastJudgeLimit(deps: Pick<NarratorDeps, "contextWindow" | "auxContextWindow">): number {
  const win = deps.auxContextWindow ?? deps.contextWindow ?? 32_000;
  return win >= 128_000 ? FAST_JUDGE_LARGE_WINDOW_TOKENS : FAST_JUDGE_INPUT_TOKENS;
}

/** 风险初筛后核算实际完整请求；原生 schema 与完整文字兜底都须适合轻量判断。 */
export function buildFastJudgeRequest(ctx: FastJudgeRequestContext): LlmRequest | undefined {
  const { deps, world, records, plan, extras, memories } = ctx;
  if (!ctx.allowFast || !canUseFastJudge(world, plan.input, deps.data)) return undefined;
  const prompt = buildFastJudgePrompt(world, records, plan, extras, memories);
  const request: LlmRequest = {
    purpose: "aux",
    temperature: JUDGE_TEMPERATURE,
    // The system prompt already renders the semantic field descriptions.
    responseFormat: responseJsonSchema("judge", FastJudgeDocSchema, { descriptions: false }),
    messages: prompt.messages,
    ...(deps.saveId ? { cacheKey: `cp:${deps.saveId}:judge:fast` } : {}),
  };
  return requestInputTokens(request) + FAST_JUDGE_ADAPTER_RESERVE <= fastJudgeLimit(deps)
    ? request
    : undefined;
}

/** 轻量判断只做日常交流；发现裁决需求或不可靠结构时最多升级一次完整判断。 */
export async function runJudgeStage(ctx: JudgeStageContext): Promise<JudgeStageResult> {
  const { deps, world, records, plan, extras, memories, b } = ctx;
  const fastRequest = buildFastJudgeRequest(ctx);
  if (fastRequest) {
    deps.onStage?.({
      stage: "judge",
      label: "① 日常交流与记忆调度",
      detail: "核对意图、人物关系与连续性",
    });
    const reply = await b.call(fastRequest, { stage: "judge", label: "① 日常交流与记忆调度" });
    if ("blocked" in reply) return { kind: "blocked", reason: reply.blocked };
    b.auxUsage = addUsage(b.auxUsage, reply.usage);
    if (reply.text.trim() === "") {
      const message = "① 日常判断返回空回复，尚未推进剧情或修改状态";
      b.stepResult(reply.generationStepId, message, false);
      throw new NarratorEmptyReplyError(message);
    }
    const json = parseModelJson(reply.text);
    const parsed = json.ok ? FastJudgeDocSchema.safeParse(json.value) : undefined;
    // foes 有内容代表已发现对抗者，即便模型忘记开启 needsFullJudge 也不能跳过完整裁决。
    if (parsed?.success && !parsed.data.needsFullJudge && !parsed.data.foes?.trim()) {
      const { needsFullJudge: _, ...intent } = parsed.data;
      const judge: JudgeShape = {
        ...intent,
        ruling: null,
        counterHack: null,
        buy: null,
      };
      b.stepResult(reply.generationStepId, JSON.stringify(judge, null, 2));
      return { kind: "judged", judge };
    }
    b.stepResult(
      reply.generationStepId,
      parsed?.success
        ? "日常判断发现需要裁决的条件，升级为完整判断"
        : "日常判断未通过完整结构校验，升级为完整判断",
      parsed?.success === true,
    );
    b.notes.push("日常判断已升级为完整因果裁决");
  }

  deps.onStage?.({
    stage: "judge",
    label: "① 意图判断与因果裁决",
    detail: "调度记忆并核对物理与局势条件",
  });
  const prompt = buildJudgePrompt(world, records, plan, extras, memories);
  const reply = await b.call({
    purpose: "aux",
    temperature: JUDGE_TEMPERATURE,
    // Keep the native schema structural; field guidance already appears in schemaDoc.
    responseFormat: responseJsonSchema("judge", JudgeDocSchema, { descriptions: false }),
    messages: prompt.messages,
    ...(deps.saveId ? { cacheKey: `cp:${deps.saveId}:judge` } : {}),
  });
  if ("blocked" in reply) return { kind: "blocked", reason: reply.blocked };
  b.auxUsage = addUsage(b.auxUsage, reply.usage);
  if (reply.text.trim() === "") {
    const message = "① 判断返回空回复，尚未推进剧情或修改状态";
    b.stepResult(reply.generationStepId, message, false);
    throw new NarratorEmptyReplyError(message);
  }
  const judge = await b.readJudge(reply.text);
  if (b.dropped.some((d) => d.where === "判断"))
    throw new NarratorStageError(
      "judge",
      "① 判断输出格式错误：辅助模型的判断 JSON 不符合输出协议，有限格式修复未解决。尚未推进剧情或修改状态；请检查辅助模型的结构化输出支持与输出上限后手动重试。",
      true,
    );
  return { kind: "judged", judge };
}
