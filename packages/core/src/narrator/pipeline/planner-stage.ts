import { stateOf } from "../../domains";
import { projectNarrativeState } from "../../game";
import type { LlmRequest, LlmUsage } from "../../kernel/ports";
import { formatGameTime, WorldClockStateSchema } from "../../systems/world";
import { parseModelJson } from "../block";
import { DEFAULT_WINDOW, requestInputTokens } from "../budget";
import { responseJsonSchema } from "../doc";
import {
  type AuxiliaryEntityCandidate,
  auxiliaryEntityCandidates,
} from "../prompts/auxiliary-context";
import { activeOpening, formatInput, stateSummary } from "../prompts/context";
import { npcEquipmentReference } from "../prompts/npc-equipment";
import { buildPlannerPrompt } from "../prompts/planner";
import { type PlannerResult, PlannerResultSchema } from "../stages";
import type { TurnBuilder } from "./builder";
import { hasUndecidedOnStage } from "./prepare-equipment";
import type { PreparedMemorySearch } from "./prepare-memory";
import type { PrepareStageContext } from "./prepare-types";
import { NarratorBlockedError, NarratorIncompleteReplyError } from "./types";

const PLANNER_OUTPUT_TOKENS = 4_096;

function failPlannerOutput(
  b: TurnBuilder,
  stepId: string,
  usage: LlmUsage | undefined,
  reason: string,
): never {
  const message = `世界规划输出无效：${reason}`;
  b.finishStep(stepId, "error", { error: message, usage });
  throw new NarratorIncompleteReplyError(message);
}

function plannerReferenceError(
  result: PlannerResult,
  candidates: readonly Pick<AuxiliaryEntityCandidate, "kind" | "id">[],
  playerInput: string,
): string | undefined {
  const validIds = new Set(candidates.map((candidate) => `${candidate.kind}:${candidate.id}`));
  const validEvidence = (evidence: string, path: string) =>
    playerInput.includes(evidence) ? undefined : `${path} 的 evidence 不属于玩家原始输入`;

  for (const [index, row] of result.entityReferences.entries()) {
    const path = `entityReferences[${index}]`;
    const evidenceError = validEvidence(row.evidence, path);
    if (evidenceError) return evidenceError;
    if (!row.evidence.includes(row.mention)) return `${path} 的 mention 与 evidence 不符`;
    if (row.resolution === "candidate") {
      if (row.candidateIds.length !== 1)
        return `${path} 标为 candidate 时必须且只能提供一个候选 ID`;
      if (row.unresolvedReason !== null) return `${path} 已匹配时 unresolvedReason 须为 null`;
      const id = row.candidateIds[0];
      if (!id || !validIds.has(`${row.kind}:${id}`))
        return `${path} 引用了候选池中不存在或类别不符的 ID`;
    } else {
      if (row.candidateIds.length !== 0) return `${path} 标为 unresolved 时不得附候选 ID`;
      if (!row.unresolvedReason?.trim()) return `${path} 标为 unresolved 时须说明原因`;
    }
  }

  for (const [index, row] of result.possibleNewPeople.entries()) {
    const path = `possibleNewPeople[${index}]`;
    const evidenceError = validEvidence(row.evidence, path);
    if (evidenceError) return evidenceError;
    if (!row.evidence.includes(row.mention)) return `${path} 的 mention 与 evidence 不符`;
  }
  for (const [index, row] of result.memoryQueries.entries()) {
    const evidenceError = validEvidence(row.evidence, `memoryQueries[${index}]`);
    if (evidenceError) return evidenceError;
  }
  for (const [index, row] of result.sceneNeeds.entries()) {
    const evidenceError = validEvidence(row.evidence, `sceneNeeds[${index}]`);
    if (evidenceError) return evidenceError;
  }
  return undefined;
}

/** 每个自由回合只规划一次。省略句要结合上一轮提议，但不能用旧台词替代本轮请求。 */
export async function runPlannerStage(ctx: PrepareStageContext, search: PreparedMemorySearch) {
  const { deps, world, records, plan, b, inFlashback } = ctx;
  const { context } = search;
  const data = deps.data ?? {};
  const input = plan.input.text;
  const view = projectNarrativeState(world, context.promptRecords, data, 3);
  const clock = WorldClockStateSchema.parse(stateOf(world, "world"));
  const recent = view.turns
    .slice(-3)
    .map((t) => `${formatInput(t.input).slice(-240)}\n${t.text.slice(-920)}`);
  const pool = auxiliaryEntityCandidates(
    world,
    view,
    data,
    [input, ...recent.slice(-1)].join("\n"),
    new Set(context.referenced),
  );
  const makeRequest = (compact: boolean) => {
    const candidates = pool
      .slice(0, compact ? 10 : 30)
      .map(({ kind, id, name, aliases, facts }) => ({
        kind,
        id,
        name,
        aliases: aliases.slice(0, compact ? 0 : 4),
        facts: facts.slice(0, 5).map((f) => f.slice(0, 100)),
      }));
    const scene = [
      inFlashback
        ? `【闪回，冻结现实】${JSON.stringify(context.flashback)}`
        : `【当前场景】${formatGameTime(world.time)}，地点 ${clock.location ?? "未确定"}`,
      activeOpening(records, deps.opening)?.slice(0, 600),
      !compact &&
        stateSummary(world, context.promptRecords, data, plan.input.replyTo).slice(0, 1200),
      context.scene?.text.slice(-600),
      context.reply && `正在回复：${JSON.stringify(context.reply).slice(0, 400)}`,
      ...context.actions.slice(-5).map((a) => `已结算：${a.summary.slice(0, 180)}`),
      plan.input.travel && `已选路线：${JSON.stringify(plan.input.travel)}`,
      plan.input.sandevistan && "玩家请求启动当前主动主驱",
      "【近期对话节选】",
      ...recent.slice(compact ? -1 : -3),
    ]
      .filter(Boolean)
      .join("\n");
    const memoryIndex = search
      .candidatesFor(search.hot, search.recapTokens)
      .ranked.slice(0, compact ? 6 : 20)
      .map(({ entry }) => [entry.title, ...entry.keywords].join("；").slice(0, 68));
    const plannerOutputCap = Math.min(
      PLANNER_OUTPUT_TOKENS,
      deps.auxMaxOutputTokens ?? PLANNER_OUTPUT_TOKENS,
    );
    const request: LlmRequest = {
      purpose: "aux",
      temperature: 0,
      reasoningEffort: "minimal",
      maxOutputTokens: plannerOutputCap,
      responseFormat: responseJsonSchema("planner", PlannerResultSchema),
      messages: buildPlannerPrompt({
        playerInput: input,
        scene,
        knownCandidates: candidates,
        memoryIndex,
      }),
      ...(deps.saveId ? { cacheKey: `cp:${deps.saveId}:planner` } : {}),
    };
    return { request, candidates };
  };
  const full = makeRequest(false);
  const window = deps.auxContextWindow ?? deps.contextWindow ?? DEFAULT_WINDOW;
  const { request, candidates } =
    requestInputTokens(full.request) +
      Math.min(PLANNER_OUTPUT_TOKENS, deps.auxMaxOutputTokens ?? Infinity) >
    window
      ? makeRequest(true)
      : full;
  deps.onStage?.({ stage: "prepare", label: "世界规划", detail: "结合前情核对人物、装备与旧记忆" });
  const reply = await b.call(request);
  if ("blocked" in reply) {
    throw new NarratorBlockedError(`世界规划被上游拦截：${reply.blocked}`);
  }

  const parsedJson = parseModelJson(reply.text);
  if (!parsedJson.ok) failPlannerOutput(b, reply.generationStepId, reply.usage, parsedJson.error);
  const parsed = PlannerResultSchema.safeParse(parsedJson.value);
  if (!parsed.success) {
    const reason = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "根对象"}：${issue.message}`)
      .join("；");
    failPlannerOutput(b, reply.generationStepId, reply.usage, reason);
  }

  const referenceError = plannerReferenceError(parsed.data, candidates, plan.input.text);
  if (referenceError) failPlannerOutput(b, reply.generationStepId, reply.usage, referenceError);

  // 不直接转发模型输出。检索词只驱动本地查询；两个下游只共享查回的稳定引用。
  const result = parsed.data;
  const selected = new Set(
    result.entityReferences.flatMap((row) => row.candidateIds.map((id) => `${row.kind}:${id}`)),
  );
  const queries = result.sceneNeeds.filter((row) => row.kind !== "memory").map((row) => row.query);
  const lookup = [input, ...queries, ...result.possibleNewPeople.map((row) => row.mention)].join(
    "\n",
  );
  const matches = auxiliaryEntityCandidates(world, view, data, lookup);
  // 「看看还有哪些」可能没有型号词。仅按所请求的类别补少量现场记录，不能拿全城目录当货架。
  const categories = new Set(result.sceneNeeds.map(({ kind }) => kind));
  const related = (kind: AuxiliaryEntityCandidate["kind"]) =>
    matches.filter((row) => row.kind === kind && row.priority > 1).slice(0, 4);
  const references = new Map(
    [
      ...pool.filter((row) => selected.has(`${row.kind}:${row.id}`)),
      ...matches.filter((row) => row.priority <= 1),
      ...(categories.has("inventory") ? related("item") : []),
      ...(categories.has("cyberware") ? related("cyberware") : []),
      ...(categories.has("people") ? related("npc") : []),
      ...(categories.has("place") ? related("place") : []),
    ].map((row) => [`${row.kind}:${row.id}`, row]),
  );
  const names = [...references.values()].slice(0, 16).map(({ kind, id, name, facts }) => {
    const detail = facts
      .slice(0, 4)
      .map((f) => f.slice(0, 100))
      .join("；");
    return `${kind} ${id}=${name}${detail ? `（${detail}）` : ""}`;
  });
  const newNpcLikely =
    !inFlashback &&
    (result.possibleNewPeople.length > 0 ||
      result.sceneNeeds.some((row) => row.kind === "people") ||
      hasUndecidedOnStage(world));
  const hints = [
    ...names,
    newNpcLikely ? npcEquipmentReference(world, data, true, lookup) : undefined,
  ].filter(Boolean);
  return {
    usage: reply.usage,
    plannerContext: hints.join("\n") || undefined,
    newNpcLikely,
    memoryQueries: [
      ...result.memoryQueries,
      ...result.sceneNeeds.filter((row) => row.kind === "memory"),
    ].map((row) => row.query),
  };
}
