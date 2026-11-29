import type { AbortSignalLike, Embedder, Reranker } from "../../kernel/ports";
import type { LogRecord } from "../../kernel/turnlog";
import { effectiveTurns } from "../../kernel/turnlog";
import type { WorldState } from "../../kernel/world";
import type { NarrativeIntensity } from "../../physics";
import { CharacterStateSchema } from "../../systems/character";
import { CombatStateSchema } from "../../systems/combat";
import { sandevistanOf } from "../../systems/cyberware";
import { memoryRecords } from "../../systems/memory";
import { NPC_UNDECIDED_PREFIX, NpcStateSchema, onStage } from "../../systems/npc";
import { currentTension } from "../../systems/tension";
import { type PlannedTrip, tripText } from "../../systems/travel";
import { locationCatalog, WorldClockStateSchema, withSavedPlaces } from "../../systems/world";
import { pendingUiActions } from "../../ui-actions";
import {
  assertRequestBudget,
  BUDGET_LABELS,
  type BudgetTrace,
  contextBudget,
  fitMemories,
  historyMaxFor,
  historyStrideFor,
  historyTurns,
  MIN_HISTORY,
  memoryTokens,
  NarratorContextError,
  replyTokenCap,
  requestInputTokens,
  stepDownHistory,
} from "../budget";
import { NarratorStageError, type PreparedCheckpointData } from "../checkpoint";
import { lookupLore } from "../lore";
import { preparePurchases } from "../merchant-settlement";
import { applyExpandedPreset, presetMessages } from "../preset";
import {
  buildNarratorPrompt,
  HISTORY_TURNS,
  hardHackBlockReason,
  type NarratorPlan,
  type PromptExtras,
} from "../prompts";
import { estimateTokens } from "../prompts/layers";
import {
  cosineSimilarity,
  expandMemories,
  judgeCandidates,
  type MemoryEntry,
  memoryPool,
  scoreMemories,
} from "../retrieve";
import {
  accelerationRequested,
  type BigSpend,
  type CounterHackRuling,
  CounterHackRulingSchema,
  counterHackText,
  type JudgeRuling,
  JudgeRulingSchema,
  type JudgeShape,
  MAX_RECALL,
  type Memory,
  rulingText,
  type TransactionIntent,
  TransactionIntentSchema,
} from "../stages";
import type { ValidationEntry } from "../validation";
import { applyWorldbookDepth, resolveWorldbooks, worldbookDynamicSection } from "../worldbook";
import type { TurnBuilder } from "./builder";
import { runJudgeStage } from "./judge-stage";
import { preflightTravel } from "./preflight-stage";
import { NarratorAbortedError, type NarratorDeps } from "./types";

const FOES_CHARS = 160;
const RULING_CHARS = 200;
const RERANK_TOP_K = 20;

const NEW_NPC_ROLE_HINT =
  /陌生人|兜帽|摊主|店员|酒保|服务员|保安|守卫|门卫|混混|打手|掮客|线人|接头人|雇主|警员|巡警|黑客|义体医生|技师|司机|前台|接待/;

export function hasUndecidedOnStage(world: WorldState, mentionText?: string): boolean {
  const clock = WorldClockStateSchema.parse(world.slices.world);
  const stage = { location: clock.location, sceneStartedAt: clock.sceneStartedAt };
  const undecided = Object.values(NpcStateSchema.parse(world.slices.npc).npcs).filter(
    (npc) => npc.alive && onStage(npc, stage) && npc.role.startsWith(NPC_UNDECIDED_PREFIX),
  );
  if (undecided.length === 0) return false;
  if (mentionText === undefined) return true;
  const onStageAll = Object.values(NpcStateSchema.parse(world.slices.npc).npcs).filter(
    (npc) => npc.alive && onStage(npc, stage),
  );
  if (onStageAll.length === undecided.length) return true;
  return undecided.some(
    (npc) =>
      mentionText.includes(npc.name) ||
      (npc.alias !== undefined && npc.alias !== "" && mentionText.includes(npc.alias)),
  );
}

/** 抽取阶段是否需要附带新人物装备选型参考：判断预判新人物、存在未定型旧识，或正文疑似出现未登记角色 */
export function narrativeNeedsNpcEquipment(
  world: WorldState,
  newNpcLikely: boolean,
  narrative: string,
): boolean {
  if (newNpcLikely || hasUndecidedOnStage(world)) return true;
  if (NEW_NPC_ROLE_HINT.test(narrative)) return true;
  const clock = WorldClockStateSchema.parse(world.slices.world);
  const stage = { location: clock.location, sceneStartedAt: clock.sceneStartedAt };
  const anyoneOnStage = Object.values(NpcStateSchema.parse(world.slices.npc).npcs).some(
    (npc) => npc.alive && onStage(npc, stage),
  );
  return !anyoneOnStage && /[“「]/.test(narrative);
}

async function computeVectorScores(
  embedder: Embedder | undefined,
  pool: readonly MemoryEntry[],
  queryText: string,
  signal?: AbortSignalLike,
): Promise<ReadonlyMap<string, number> | undefined> {
  if (signal?.aborted) throw new NarratorAbortedError("已停止生成");
  if (!embedder || pool.length === 0 || queryText.trim() === "") return undefined;
  const docTexts = pool.map((e) => `${e.title}\n${e.text}`.slice(0, 600));
  let qVectors: readonly (readonly number[])[];
  let docVectors: readonly (readonly number[])[];
  try {
    [qVectors, docVectors] = await Promise.all([
      embedder.embed([queryText], { signal, task: "query" }),
      embedder.embed(docTexts, { signal, task: "document" }),
    ]);
  } catch {
    if (signal?.aborted) throw new NarratorAbortedError("已停止生成");
    return undefined;
  }
  const qVec = qVectors[0];
  if (!qVec || qVec.length === 0) return undefined;
  const map = new Map<string, number>();
  for (let i = 0; i < pool.length; i++) {
    const entry = pool[i];
    const dVec = docVectors[i];
    if (!entry || !dVec || dVec.length !== qVec.length) continue;
    const sim = cosineSimilarity(qVec, dVec);
    if (sim > 0) map.set(entry.id, sim);
  }
  return map.size > 0 ? map : undefined;
}

async function computeRerankScores(
  reranker: Reranker | undefined,
  candidates: readonly MemoryEntry[],
  queryText: string,
  signal?: AbortSignalLike,
): Promise<ReadonlyMap<string, number> | undefined> {
  if (signal?.aborted) throw new NarratorAbortedError("已停止生成");
  if (!reranker || candidates.length === 0 || queryText.trim() === "") return undefined;
  const docs = candidates.map((e) => `${e.title}\n${e.text}`.slice(0, 600));
  let ranked: readonly { readonly index: number; readonly score: number }[];
  try {
    ranked = await reranker.rerank(queryText, docs, { signal });
  } catch {
    if (signal?.aborted) throw new NarratorAbortedError("已停止生成");
    return undefined;
  }
  const map = new Map<string, number>();
  for (const row of ranked) {
    const entry = candidates[row.index];
    if (!entry || !Number.isFinite(row.score)) continue;
    const clamped = Math.max(0, Math.min(1, row.score));
    if (clamped > 0) map.set(entry.id, clamped);
  }
  return map.size > 0 ? map : undefined;
}

export type PrepareStageResult =
  | { readonly kind: "prepared"; readonly data: PreparedCheckpointData }
  | { readonly kind: "blocked"; readonly reason: string }
  | ({ readonly kind: "confirmSpend" } & BigSpend);

export interface PrepareStageContext {
  readonly deps: NarratorDeps;
  readonly world: WorldState;
  readonly records: readonly LogRecord[];
  readonly plan: NarratorPlan;
  readonly extras: PromptExtras;
  readonly inFlashback: boolean;
  readonly legacyOoc: boolean;
  readonly b: TurnBuilder;
}

const FLASHBACK_REASON = "闪回里不推进时间、不记账";
const OOC_REASON = "场外提问不改状态";

/** ① 判断 + ② 核验条件与拼装上下文（支持断点恢复时的预算重算） */
export async function runPrepareStage(ctx: PrepareStageContext): Promise<PrepareStageResult> {
  const { deps, world, records, plan, extras, inFlashback, legacyOoc, b } = ctx;

  let judge: JudgeShape = {};
  const budget = contextBudget(deps.contextWindow);
  const historyStride = historyStrideFor(budget.window);
  const historyMax = historyMaxFor(budget.window, HISTORY_TURNS);
  const promptRecords = memoryRecords(world, records);
  let hot = historyTurns(promptRecords, budget.parts.history, historyMax, historyStride);
  let recapTokens = budget.parts.recap;
  const pool =
    plan.kind === "action" && !legacyOoc ? memoryPool(world, records, hot, recapTokens) : [];
  const lately = effectiveTurns(promptRecords)
    .slice(-2)
    .map((t) => t.text)
    .join("\n");
  if (plan.kind === "action" && !legacyOoc && deps.embedder && pool.length > 0) {
    deps.onStage?.({
      stage: "prepare",
      label: "检索旧记忆（向量）",
      detail: `匹配 ${pool.length} 条记忆片段`,
    });
  }
  const vectorScores =
    plan.kind === "action" && !legacyOoc
      ? await computeVectorScores(deps.embedder, pool, plan.input.text, deps.signal)
      : undefined;
  const coarseForRerank =
    plan.kind === "action" && !legacyOoc && deps.reranker && pool.length > 0
      ? scoreMemories(pool, world, { input: plan.input.text, context: lately, vectorScores })
          .slice(0, RERANK_TOP_K)
          .map((s) => s.entry)
      : [];
  if (coarseForRerank.length > 0) {
    deps.onStage?.({
      stage: "prepare",
      label: "精排旧记忆（重排）",
      detail: `精排前 ${coarseForRerank.length} 条候选记忆`,
    });
  }
  const rerankScores =
    coarseForRerank.length > 0
      ? await computeRerankScores(deps.reranker, coarseForRerank, plan.input.text, deps.signal)
      : undefined;
  const memories: Memory[] =
    plan.kind === "action"
      ? judgeCandidates(pool, world, {
          input: plan.input.text,
          context: lately,
          vectorScores,
          rerankScores,
        })
      : [];

  if (plan.kind === "action" && !legacyOoc) {
    const result = await runJudgeStage({
      deps,
      world,
      records,
      plan,
      extras,
      memories,
      allowFast: !inFlashback,
      b,
    });
    if (result.kind === "blocked") return result;
    judge = result.judge;
  }

  const ooc = legacyOoc || (plan.kind === "action" && judge.ooc === true);
  const activeBoost = sandevistanOf(world, deps.data ?? {});
  const sandevistanBoosted =
    plan.kind === "action" &&
    !ooc &&
    !inFlashback &&
    activeBoost !== null &&
    (plan.input.sandevistan === true ||
      (judge.sandevistan === true && accelerationRequested(plan.input, activeBoost.name)));
  const live: NarratorPlan =
    sandevistanBoosted && plan.kind === "action" && plan.input.sandevistan !== true
      ? { ...plan, input: { ...plan.input, sandevistan: true } }
      : plan;
  const read =
    !ooc && typeof judge.read === "string" && judge.read.trim() !== ""
      ? judge.read.trim()
      : undefined;

  const judgeEntries: ValidationEntry[] = [];
  if (!ooc && !inFlashback) {
    if (judge.ruling !== undefined && judge.ruling !== null)
      judgeEntries.push({ key: "ruling", raw: judge.ruling, schema: JudgeRulingSchema });
    if (judge.counterHack !== undefined && judge.counterHack !== null)
      judgeEntries.push({
        key: "counterHack",
        raw: judge.counterHack,
        schema: CounterHackRulingSchema,
      });
    if (judge.buy !== undefined && judge.buy !== null)
      judgeEntries.push({ key: "buy", raw: judge.buy, schema: TransactionIntentSchema });
  }
  const judged = await b.validateBatch("judge", judgeEntries);
  const invalidJudgeFields = judgeEntries.filter((entry) => !judged.has(entry.key));
  if (invalidJudgeFields.length > 0)
    throw new NarratorStageError(
      "judge",
      `① 判断字段格式错误（${invalidJudgeFields.map((entry) => entry.key).join("、")}）：行动条件或交易信息经有限修复仍不符合协议，尚未推进剧情或修改状态。请检查辅助模型的结构化输出支持与输出上限后手动重试。`,
      true,
    );

  let rulingSpec: JudgeRuling | undefined;
  if (judge.ruling !== undefined && judge.ruling !== null) {
    if (ooc || inFlashback) {
      b.drop("ruling", judge.ruling, ooc ? OOC_REASON : FLASHBACK_REASON, "rules");
    } else {
      rulingSpec = judged.get("ruling") as JudgeRuling;
    }
  }
  if (plan.kind === "action" && !ooc && !inFlashback && rulingSpec?.kind !== "blocked") {
    const hackBlock = hardHackBlockReason(
      world,
      deps.data,
      [plan.input.text, read ?? ""].join("\n"),
    );
    if (hackBlock) {
      rulingSpec = { kind: "blocked", outcome: hackBlock, harm: "none", reason: hackBlock };
    }
  }
  let counterHackSpec: CounterHackRuling | undefined;
  if (judge.counterHack !== undefined && judge.counterHack !== null) {
    if (ooc || inFlashback) {
      b.drop("counterHack", judge.counterHack, ooc ? OOC_REASON : FLASHBACK_REASON, "rules");
    } else {
      counterHackSpec = judged.get("counterHack") as CounterHackRuling;
    }
  }

  const recalled: Memory[] = [];
  if (!ooc) {
    for (const [i, raw] of (judge.recall ?? []).entries()) {
      const where = `recall[${i}]`;
      const text = typeof raw === "string" ? raw.trim() : "";
      const hit =
        text !== ""
          ? memories.find((m) => m.title === text || text.startsWith(`${m.title}｜`))
          : undefined;
      if (!hit) b.drop(where, raw, "不在可调的旧记忆里", "rules");
      else if (recalled.length >= MAX_RECALL)
        b.drop(where, raw, `一轮最多调 ${MAX_RECALL} 条旧记忆`, "rules");
      else if (!recalled.includes(hit)) recalled.push(hit);
    }
  }
  const retrieval =
    plan.kind === "action" && !ooc
      ? expandMemories(
          pool,
          world,
          promptRecords,
          hot,
          {
            input: [plan.input.text, read ?? ""].join("\n"),
            context: lately,
            vectorScores,
            rerankScores,
          },
          recalled,
          deps.data ?? {},
        )
      : undefined;
  const cuts: string[] = [];
  const recalledTokens = recalled.reduce((n, m) => n + memoryTokens(m), 0);
  const fitted = fitMemories(
    (retrieval?.picked ?? []).map((m) => ({ title: m.title, text: m.text })),
    Math.max(0, budget.parts.expanded - recalledTokens),
  );
  let expanded: Memory[] = fitted.kept;
  if (fitted.dropped > 0) cuts.push(`扩展层超额，少补 ${fitted.dropped} 条`);

  // ② 核验条件与拼装上下文
  const decided: string[] = [];
  if (ooc) decided.push("场外提问：跳出角色，用一两句话直接回答，不推进剧情");
  if (
    plan.kind === "action" &&
    !ooc &&
    !inFlashback &&
    activeBoost === null &&
    accelerationRequested(plan.input)
  ) {
    decided.push(
      "【加速义体未启动】当前没有已安装且完好的加速义体，不能写成开启了斯安威斯坦或获得加速效果；其余行动仍按正常身体与装备条件判断。",
    );
  }
  if (!ooc && !inFlashback) {
    const uiActions = pendingUiActions(records);
    if (uiActions.length > 0) {
      decided.push(
        `【刚完成的界面操作（已结算，须自然写进本轮正文，严禁重复扣款/发货）】${uiActions.map((a) => a.summary).join("；")}`,
      );
    }
  }
  if (counterHackSpec) decided.push(counterHackText(counterHackSpec));

  let trip: PlannedTrip | undefined;
  let quoteWorld = world;
  let travelFailure: string | undefined;
  if (plan.kind === "action" && plan.input.travel !== undefined && !ooc && !inFlashback) {
    const planned = preflightTravel(world, deps.data ?? {}, plan.input.travel, {
      rng: deps.rng,
      factor: deps.encounters ?? 1,
    });
    if (planned.ok) {
      trip = planned.trip;
      quoteWorld = planned.world;
      decided.push(tripText(planned.trip));
    } else {
      travelFailure = planned.reason;
      b.notes.push(`出行没成：${planned.reason}`);
      decided.push(
        `【本次出行不能成立】${planned.reason}；尚未抵达，不能写成已到达或按抵达后的条件成交。`,
      );
      if (rulingSpec?.kind !== "blocked") {
        rulingSpec = {
          ...rulingSpec,
          kind: "blocked",
          outcome: [rulingSpec?.outcome, `本次出行不能成立：${planned.reason}`]
            .filter(Boolean)
            .join("；")
            .slice(0, RULING_CHARS),
          harm: rulingSpec?.harm ?? "none",
          reason: [rulingSpec?.reason, planned.reason]
            .filter(Boolean)
            .join("；")
            .slice(0, RULING_CHARS),
        };
      }
    }
  }
  if (rulingSpec) decided.push(rulingText(rulingSpec));
  const buy = judged.get("buy") as TransactionIntent | undefined;
  const prepareStep = b.beginStep(
    "prepare",
    "② 核验条件与拼装上下文",
    JSON.stringify({ input: plan.input, buy }),
  );
  deps.onStage?.({
    stage: "prepare",
    label: "② 核验条件与拼装上下文",
    detail: buy ? "核对交易报价与库存" : "裁剪记忆、规则与设定资料",
  });
  const prepared = preparePurchases(
    quoteWorld,
    deps.data ?? {},
    buy,
    travelFailure ? { blockedJourney: travelFailure } : {},
  );
  const confirmation = prepared.confirmation;
  if (
    confirmation &&
    ((deps.approvedSpend !== undefined && deps.approvedSpend !== confirmation.quoteKey) ||
      (prepared.spend &&
        !(plan.input.spendOk === true && deps.approvedSpend === confirmation.quoteKey)))
  ) {
    b.finishStep(prepareStep, "complete", {
      result: `等待确认花费：${confirmation.label}（${confirmation.price} 欧元）`,
    });
    return { kind: "confirmSpend", ...confirmation };
  }
  for (const { proposal, quote, journey } of prepared.purchases) {
    if (journey) decided.push(`【成交前出行】${journey}`);
    decided.push(
      quote.ok
        ? `【本次交易报价】${proposal.destination ? `以实际到达 ${proposal.destination} 为前提；` : ""}${quote.detail}。这一条只对应一件或一次服务；玩家本轮已明确付款或同意交付时当轮爽快收款推进，不得另改交易对象、价钱或旧件处理，也不要编造额外转账通道故障拖延成交。`
        : `【本次交易尚不能成立】${quote.reason}。直接说明这一真实障碍即可，不要编造互相矛盾的付款通道借口；未解决前不能先写成已付款、拿货或安装。`,
    );
  }
  const extractDecided = [...decided];
  const foes =
    !ooc && typeof judge.foes === "string" && judge.foes.trim() !== ""
      ? judge.foes.trim().slice(0, FOES_CHARS)
      : undefined;
  if (foes)
    decided.push(`对手这一轮的打算（对手不会只等着挨打；按局面写进对手的行动，可以改）：${foes}`);
  const npcPulse =
    !ooc && !inFlashback && typeof judge.npcPulse === "string" && judge.npcPulse.trim() !== ""
      ? judge.npcPulse.trim().slice(0, 220)
      : undefined;
  if (npcPulse) {
    decided.push(
      `【人物潜台词便笺（幕后导演参考：自然融入对方神态、停顿、话外音与反应中，切勿直接说破隐藏秘密）】${npcPulse}`,
    );
  }
  if (!ooc && !inFlashback) {
    const beat = judge.beat?.trim().slice(0, 180);
    if (beat) decided.push(`【本轮回应落点（保留玩家后续决定）】${beat}`);
    const voiceCues = (judge.voiceCues ?? [])
      .map((cue) => cue.trim().slice(0, 120))
      .filter(Boolean)
      .slice(0, 4);
    if (voiceCues.length > 0) decided.push(`【本轮人物辨识线索】${voiceCues.join("；")}`);
    const continuityPins = (judge.continuityPins ?? [])
      .map((pin) => pin.trim().slice(0, 160))
      .filter(Boolean)
      .slice(0, 3);
    if (continuityPins.length > 0)
      decided.push(`【本轮连续性核对（只核对已有事实）】${continuityPins.join("；")}`);
  }
  const newNpcLikely = !ooc && !inFlashback && judge.newNpcLikely === true;
  const ruling = rulingSpec
    ? `${rulingSpec.outcome}（${rulingSpec.reason}）`.slice(0, RULING_CHARS)
    : undefined;

  const lore = ooc
    ? undefined
    : lookupLore(
        deps.lore,
        world,
        promptRecords,
        plan.input.text,
        deps.data ?? {},
        budget.parts.world,
      );
  let loreSection = lore?.section;
  const preset = ooc ? undefined : deps.preset;
  const macroCtx = {
    user: deps.userName ?? CharacterStateSchema.parse(world.slices.character).name ?? "玩家",
    char: "叙事者",
    lastUserMessage: plan.input.text,
    roll: (sides: number) => deps.rng.roll(sides),
  };
  const expandedPreset = preset ? presetMessages(preset, macroCtx) : undefined;
  const presetTokens = expandedPreset
    ? applyExpandedPreset([], expandedPreset).reduce((n, m) => n + estimateTokens(m.content), 0)
    : 0;
  const resolvedWorldbook =
    !ooc && deps.worldbooks && deps.worldbooks.length > 0
      ? (() => {
          const clockNow = WorldClockStateSchema.parse(world.slices.world);
          const loc = clockNow.location
            ? locationCatalog(withSavedPlaces(deps.data ?? {}, world)).get(clockNow.location)
            : undefined;
          const sceneTerms: string[] = [];
          if (loc?.name) sceneTerms.push(loc.name);
          const stage = { location: clockNow.location, sceneStartedAt: clockNow.sceneStartedAt };
          for (const npc of Object.values(NpcStateSchema.parse(world.slices.npc).npcs)) {
            if (!npc.alive || !onStage(npc, stage)) continue;
            if (npc.name) sceneTerms.push(npc.name);
            if (npc.alias) sceneTerms.push(npc.alias);
          }
          const recentTurnTexts = effectiveTurns(promptRecords).map((t) => {
            const inputText =
              typeof (t.input as { text?: unknown } | undefined)?.text === "string"
                ? (t.input as { text: string }).text
                : "";
            return inputText ? `${inputText}\n${t.text}` : t.text;
          });
          return resolveWorldbooks(deps.worldbooks, {
            inputText: plan.input.text,
            recentTurnTexts,
            sceneTerms,
            macro: macroCtx,
          });
        })()
      : undefined;
  let dynamicWorldbookEntries = resolvedWorldbook ? [...resolvedWorldbook.dynamicEntries] : [];
  const atDepthTokens = resolvedWorldbook
    ? resolvedWorldbook.atDepth.reduce((n, e) => n + e.tokens, 0)
    : 0;
  const sampling = preset?.sampling ?? {};
  const replyCap = replyTokenCap(budget);
  const requestedReply =
    deps.maxOutputTokens !== undefined && sampling.maxOutputTokens !== undefined
      ? Math.min(deps.maxOutputTokens, sampling.maxOutputTokens)
      : (deps.maxOutputTokens ?? sampling.maxOutputTokens ?? budget.parts.reply);
  let maxOutputTokens = Math.max(1, Math.floor(Math.min(requestedReply, replyCap)));
  const inCombatNow = CombatStateSchema.parse(world.slices.combat).active !== null;
  const exposure = currentTension(world).exposure;
  const intensity: NarrativeIntensity =
    inCombatNow ||
    rulingSpec?.harm === "heavy" ||
    rulingSpec?.harm === "lethal" ||
    rulingSpec?.kind === "costly" ||
    exposure === "openConflict" ||
    exposure === "compromised"
      ? "climax"
      : trip !== undefined || rulingSpec !== undefined || exposure === "suspicious"
        ? "exploration"
        : "dialogue";
  let includeNpcEquipment =
    extras.data !== undefined &&
    live.input.mode !== "ooc" &&
    (newNpcLikely || hasUndecidedOnStage(world, live.input.text));

  const build = () =>
    buildNarratorPrompt(world, records, live, {
      ...extras,
      includeNpcEquipment,
      hasPreset: preset !== undefined,
      intensity,
      decided,
      recalled: [...recalled, ...expanded],
      lore: loreSection,
      worldbookStaticBefore: resolvedWorldbook?.constantBefore,
      worldbookStaticAfter: resolvedWorldbook?.constantAfter,
      worldbookDynamic: worldbookDynamicSection(dynamicWorldbookEntries),
      history: hot,
      recapTokens,
    });
  let limit = budget.window - maxOutputTokens;
  const messagesOf = (p: ReturnType<typeof build>) => {
    const withWorldbook = resolvedWorldbook
      ? applyWorldbookDepth(p.messages, resolvedWorldbook.atDepth)
      : p.messages;
    return expandedPreset ? applyExpandedPreset(withWorldbook, expandedPreset) : withWorldbook;
  };
  const totalOf = (p: ReturnType<typeof build>) =>
    requestInputTokens({ purpose: "narrator", messages: messagesOf(p) });
  let prompt = build();
  for (let total = totalOf(prompt); total > limit; total = totalOf(prompt)) {
    if (includeNpcEquipment) {
      includeNpcEquipment = false;
      cuts.push("整份超出，先撤下新人物装备选型参考，保留记忆与历史");
    } else if (dynamicWorldbookEntries.length > 0) {
      const droppedWb = dynamicWorldbookEntries[0];
      dynamicWorldbookEntries = dynamicWorldbookEntries.slice(1);
      cuts.push(`整份超出，裁去低优先级世界书条目「${droppedWb?.entryName ?? "未命名"}」`);
    } else if (expanded.length > 0) {
      expanded = expanded.slice(0, -1);
      cuts.push("整份超出，扩展层少补一条");
    } else if (recapTokens > 0 && (prompt.parts?.recap ?? 0) > 0) {
      recapTokens = recapTokens >= 400 ? Math.floor(recapTokens / 2) : 0;
      cuts.push(`整份超出，【前情】额度降到 ${recapTokens}`);
    } else if (loreSection !== undefined) {
      loreSection = undefined;
      cuts.push("整份超出，不带设定资料");
    } else if (hot > MIN_HISTORY) {
      hot = stepDownHistory(promptRecords, hot, historyStride);
      cuts.push(`整份超出，原文按缓存步长收紧（剩 ${hot} 轮）`);
    } else if (maxOutputTokens > budget.parts.reply) {
      maxOutputTokens = Math.max(budget.parts.reply, budget.window - total);
      limit = budget.window - maxOutputTokens;
      cuts.push(`整份超出，回复预留降至 ${maxOutputTokens}`);
      continue;
    } else {
      throw new NarratorContextError(
        `当前规则、人物状态、最低限度历史与写作预设/世界书合计约 ${total} token，超过本次输入预算 ${limit}。请缩短写作预设、停用部分常驻世界书条目或提高模型上下文窗口后重试；本轮尚未写入。`,
      );
    }
    prompt = build();
  }
  const used = prompt.parts ?? {};
  const worldbookTokens = (used.worldbook ?? 0) + atDepthTokens;
  const budgetTrace: BudgetTrace = {
    window: budget.window,
    history: hot,
    recapTokens,
    parts: [
      ...(["rules", "hot", "history", "recap", "expanded", "world"] as const).map((part) => ({
        part,
        label: BUDGET_LABELS[part],
        tokens: used[part] ?? 0,
        limit: part === "hot" ? budget.parts.hot + budget.parts.character : budget.parts[part],
      })),
      { part: "preset", label: "酒馆写作预设", tokens: presetTokens, limit: null },
      ...(worldbookTokens > 0
        ? [{ part: "worldbook", label: "酒馆世界书", tokens: worldbookTokens, limit: null }]
        : []),
      { part: "other", label: "输入和其余", tokens: used.other ?? 0, limit: null },
      { part: "reply", label: BUDGET_LABELS.reply, tokens: 0, limit: maxOutputTokens },
    ],
    total: totalOf(prompt),
    limit,
    cuts,
  };
  const loreTrace =
    lore && loreSection === undefined && lore.section !== undefined
      ? { ...lore.trace, section: undefined, note: "整份超出上下文预算，没带" }
      : lore?.trace;
  const narrateMessages = messagesOf(prompt);
  if (preset) b.notes.push(`写正文套用了酒馆预设「${preset.name}」`);
  if (resolvedWorldbook && resolvedWorldbook.hits.length > 0) {
    const constCount = resolvedWorldbook.hits.filter(
      (h) => h.constant && h.position !== "at_depth",
    ).length;
    const dynCount = dynamicWorldbookEntries.length;
    const depthCount = resolvedWorldbook.atDepth.length;
    const keptCount = constCount + dynCount + depthCount;
    if (keptCount > 0) {
      b.notes.push(
        `附加世界书命中 ${keptCount} 条（常驻 ${constCount} / 关键词 ${dynCount}${depthCount > 0 ? ` / 深度 ${depthCount}` : ""}）`,
      );
    }
  }

  const data: PreparedCheckpointData = {
    liveInput: live.input,
    ooc,
    read,
    rulingSpec,
    counterHackSpec,
    ruling,
    sandevistanBoosted,
    activeBoost: activeBoost ? { id: activeBoost.id, name: activeBoost.name } : undefined,
    recalled,
    expanded,
    retrieval,
    trip,
    purchases: prepared.purchases,
    confirmation,
    spend: prepared.spend,
    decided,
    extractDecided,
    newNpcLikely,
    loreTrace,
    loreSection,
    budgetTrace,
    promptModules: prompt.modules,
    narrateMessages,
    maxOutputTokens,
    sampling: {
      ...(sampling.temperature !== undefined ? { temperature: sampling.temperature } : {}),
      ...(sampling.topP !== undefined ? { topP: sampling.topP } : {}),
      ...(sampling.topK !== undefined ? { topK: sampling.topK } : {}),
    },
    presetName: preset?.name,
    narrationPreset: preset
      ? {
          regex: preset.regex.map((regex) => ({ ...regex })),
          ...(sampling.maxOutputTokens !== undefined
            ? { maxOutputTokens: sampling.maxOutputTokens }
            : {}),
        }
      : null,
    auxUsage: b.auxUsage,
    repairs: b.repairs,
    repairUsage: b.repairUsage,
    notes: [...b.notes],
    dropped: [...b.dropped],
    flags: [...b.flags],
  };
  b.finishStep(prepareStep, "complete", {
    result: JSON.stringify({ decided, modules: prompt.modules, budget: budgetTrace }, null, 2),
  });
  return { kind: "prepared", data };
}

/** 断点恢复正文前按当前连接窗口重算输出上限 */
export function refreshPreparedBudget(
  deps: NarratorDeps,
  preparedData: PreparedCheckpointData,
): PreparedCheckpointData {
  const budget = contextBudget(deps.contextWindow);
  const presetLimit = preparedData.narrationPreset?.maxOutputTokens;
  const requested =
    deps.maxOutputTokens !== undefined && presetLimit !== undefined
      ? Math.min(deps.maxOutputTokens, presetLimit)
      : (deps.maxOutputTokens ?? presetLimit ?? budget.parts.reply);
  const output = Math.max(1, Math.floor(Math.min(requested, replyTokenCap(budget))));
  const request = { purpose: "narrator" as const, messages: preparedData.narrateMessages };
  assertRequestBudget(request, budget.window, output, "③ 正文恢复阶段");
  return {
    ...preparedData,
    maxOutputTokens: output,
    budgetTrace: {
      ...preparedData.budgetTrace,
      window: budget.window,
      total: requestInputTokens(request),
      limit: budget.window - output,
      parts: preparedData.budgetTrace.parts.map((part) =>
        part.part === "reply" ? { ...part, limit: output } : part,
      ),
    },
  };
}
