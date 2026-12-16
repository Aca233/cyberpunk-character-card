import { stateOf } from "../../domains";
import type { LlmMessage } from "../../kernel/ports";
import { effectiveTurns } from "../../kernel/turnlog";
import type { NarrativeIntensity } from "../../physics";
import { CharacterStateSchema } from "../../systems/character";
import { CombatStateSchema, mentionsCombat } from "../../systems/combat";
import { MemoryStateSchema, recapScenes } from "../../systems/memory";
import { NpcStateSchema, onStage } from "../../systems/npc";
import { currentTension } from "../../systems/tension";
import { locationCatalog, WorldClockStateSchema, withSavedPlaces } from "../../systems/world";
import {
  assertRequestBudget,
  BUDGET_LABELS,
  type BudgetTrace,
  contextBudget,
  MIN_HISTORY,
  NarratorContextError,
  narrationOutput,
  requestInputTokens,
  stepDownHistory,
} from "../budget";
import type { PreparedCheckpointData } from "../checkpoint";
import { lookupLore } from "../lore";
import { applyExpandedPreset, presetMessages } from "../preset";
import { buildNarratorPrompt } from "../prompts";
import { estimateTokens } from "../prompts/layers";
import { hotScenes } from "../retrieve";
import {
  applyWorldbookDepth,
  resolveWorldbooks,
  type WorldbookHit,
  worldbookDynamicSection,
} from "../worldbook";
import { hasUndecidedOnStage } from "./prepare-equipment";
import {
  expandPreparationMemories,
  type PreparedMemoryExpansion,
  type PreparedMemorySearch,
} from "./prepare-memory";
import type { PrepareStageContext } from "./prepare-types";
import type { NarratorDeps } from "./types";

/** 原样组合预设与世界书，再以可解释的裁剪顺序满足完整请求预算。 */
export function buildPreparedNarration(
  ctx: PrepareStageContext,
  facts: Pick<PreparedCheckpointData, "trip" | "decided" | "newNpcLikely">,
  search: PreparedMemorySearch,
  memories: PreparedMemoryExpansion,
) {
  const { deps, world, records, plan, extras, b, legacyOoc: ooc } = ctx;
  const { trip, decided, newNpcLikely } = facts;
  const { budget, historyStride, promptRecords } = search;
  let { hot, recapTokens } = search;
  const cuts = [...memories.cuts];
  let { recalled, expanded, retrieval, exact } = memories;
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
    user: deps.userName ?? CharacterStateSchema.parse(stateOf(world, "character")).name ?? "玩家",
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
          const clockNow = WorldClockStateSchema.parse(stateOf(world, "world"));
          const loc = clockNow.location
            ? locationCatalog(withSavedPlaces(deps.data ?? {}, world)).get(clockNow.location)
            : undefined;
          const sceneTerms: string[] = [];
          if (loc?.name) sceneTerms.push(loc.name);
          const stage = { location: clockNow.location, sceneStartedAt: clockNow.sceneStartedAt };
          for (const npc of Object.values(NpcStateSchema.parse(stateOf(world, "npc")).npcs)) {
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
  const outputFor = (input = 0) =>
    narrationOutput(budget, deps.maxOutputTokens, sampling.maxOutputTokens, input);
  let maxOutputTokens = outputFor();
  const inCombatNow = CombatStateSchema.parse(stateOf(world, "combat")).active !== null;
  const exposure = currentTension(world).exposure;
  const intensity: NarrativeIntensity =
    inCombatNow ||
    mentionsCombat(plan.input.text) ||
    exposure === "openConflict" ||
    exposure === "compromised"
      ? "climax"
      : trip !== undefined || exposure === "suspicious"
        ? "exploration"
        : "dialogue";
  let includeDistrictDirectory = extras.data !== undefined && plan.input.mode !== "ooc";
  let includeWorldGuide = extras.data !== undefined && plan.input.mode !== "ooc";
  const includeNpcEquipment =
    extras.data !== undefined &&
    plan.input.mode !== "ooc" &&
    (newNpcLikely || hasUndecidedOnStage(world, plan.input.text));

  const build = () =>
    buildNarratorPrompt(world, records, plan, {
      ...extras,
      context: search.context,
      includeNpcEquipment,
      includeWorldGuide,
      includeDistrictDirectory,
      hasPreset: preset !== undefined,
      historyPreset: preset,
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
  const messagesOf = (p: ReturnType<typeof build>, positions?: Map<WorldbookHit, LlmMessage>) => {
    const withWorldbook = resolvedWorldbook
      ? applyWorldbookDepth(p.messages, resolvedWorldbook.atDepth, positions)
      : p.messages;
    return expandedPreset ? applyExpandedPreset(withWorldbook, expandedPreset) : withWorldbook;
  };
  const totalOf = (p: ReturnType<typeof build>) =>
    requestInputTokens({ purpose: "narrator", messages: messagesOf(p) });
  const omitted = new Set<string>();
  const refreshCoverage = () => {
    const selected = expandPreparationMemories(ctx, search, hot, recapTokens, omitted);
    ({ recalled, expanded, retrieval, exact } = selected);
    for (const cut of selected.cuts) if (!cuts.includes(cut)) cuts.push(cut);
  };
  let prompt = build();
  let total = totalOf(prompt);
  while (total > limit) {
    const previousCuts = cuts.length;
    if (includeDistrictDirectory) {
      includeDistrictDirectory = false;
      if (prompt.parts?.equipment)
        cuts.push(`撤下当前城区人店名录（约 ${prompt.parts.equipment} token）`);
    } else if (includeWorldGuide) {
      includeWorldGuide = false;
      cuts.push("整份超出，撤下静态世界资源风向标");
    } else if (dynamicWorldbookEntries.length > 0) {
      const droppedWb = dynamicWorldbookEntries[0];
      dynamicWorldbookEntries = dynamicWorldbookEntries.slice(1);
      cuts.push(`整份超出，裁去低优先级世界书条目「${droppedWb?.entryName ?? "未命名"}」`);
    } else if (loreSection !== undefined) {
      loreSection = undefined;
      cuts.push("整份超出，不带设定资料");
    } else if (expanded.length) {
      const id = expanded.at(-1)?.id;
      if (id) omitted.add(id);
      cuts.push(`撤下补充记忆 ${id}`);
      expanded = expanded.slice(0, -1);
    } else if (recapTokens > 0 && (prompt.parts?.recap ?? 0) > 0) {
      recapTokens = recapTokens >= 400 ? Math.floor(recapTokens / 2) : 0;
      cuts.push(`整份超出，【前情】额度降到 ${recapTokens}`);
      refreshCoverage();
    } else if (hot > MIN_HISTORY) {
      hot = stepDownHistory(promptRecords, hot, historyStride);
      cuts.push(`整份超出，原文按缓存步长收紧（剩 ${hot} 轮）`);
      refreshCoverage();
    } else if (recalled.length && !exact.has(recalled.at(-1)?.id ?? "")) {
      cuts.push(`撤下低相关记忆 ${recalled.at(-1)?.id}`);
      recalled = recalled.slice(0, -1);
    } else if (maxOutputTokens > budget.parts.reply) {
      maxOutputTokens = outputFor(total);
      limit = budget.window - maxOutputTokens;
      cuts.push(`整份超出，回复预留降至 ${maxOutputTokens}`);
      continue;
    } else {
      throw new NarratorContextError(
        `正文输入约 ${total} token，超出预算 ${limit} 共 ${total - limit} token。规则 ${prompt.parts?.rules}、现场 ${prompt.parts?.hot}、原文 ${prompt.parts?.history}、预设 ${presetTokens}。请缩短预设、停用部分常驻世界书或提高上下文窗口后重试。`,
      );
    }
    prompt = build();
    const updated = totalOf(prompt);
    if (cuts.length > previousCuts)
      cuts[previousCuts] += `（完整输入 ${total} → ${updated} token）`;
    total = updated;
  }
  const used = prompt.parts ?? {};
  const positions = new Map<WorldbookHit, LlmMessage>();
  const narrateMessages = messagesOf(prompt, positions);
  const last = narrateMessages.length - 1;
  const sources: { id: string; message: number; reason: string }[] = [];
  for (const source of prompt.sceneSources ?? []) sources.push({ ...source, message: last });
  const context = search.context;
  for (const id of context.referenced)
    sources.push({
      id: `npc:${id}`,
      message: last,
      reason: context.mentioned.has(id) ? "本轮涉及人物" : "在场人物",
    });
  const recap = narrateMessages.findIndex((m) => m.contextSource === "builtin-recap");
  if (recap >= 0) {
    const state = MemoryStateSchema.parse(stateOf(world, "memory"));
    for (const item of recapScenes(
      state,
      hotScenes(promptRecords, hot),
      recapTokens,
      context.scene?.covered,
    )) {
      sources.push({ id: `scene:${item.scene}`, message: recap, reason: "前情已覆盖" });
    }
  }
  if (context.reply)
    sources.push({ id: `phone:${context.reply.id}`, message: last, reason: "玩家指定回复" });
  for (const action of context.actions)
    sources.push({ id: `action:${action.seq}`, message: last, reason: "已结算操作" });
  for (const id of context.scene?.covered ?? [])
    sources.push({ id, message: last, reason: "场景区已覆盖" });
  for (const entry of [...recalled, ...expanded]) {
    if (entry.id)
      sources.push({
        id: entry.id,
        message: last,
        reason: exact.has(entry.id) ? "精确引用" : "相关旧记忆",
      });
  }
  const turns = hot ? effectiveTurns(promptRecords).slice(-hot) : [];
  const history = prompt.messages.filter((m) => m.role === "assistant");
  for (const [i, turn] of turns.entries()) {
    const message = history[i];
    const index = message ? narrateMessages.indexOf(message) : -1;
    if (index >= 0) sources.push({ id: `turn:${turn.seq}`, message: index, reason: "近期原文" });
  }
  for (const hit of resolvedWorldbook?.hits ?? []) {
    if (!hit.constant && hit.position !== "at_depth" && !dynamicWorldbookEntries.includes(hit))
      continue;
    const target =
      hit.position === "at_depth"
        ? positions.get(hit)
        : hit.constant
          ? prompt.messages[0]
          : prompt.messages.at(-1);
    const message = target ? narrateMessages.indexOf(target) : -1;
    if (message >= 0)
      sources.push({
        id: `worldbook:${hit.bookId}:${hit.entryId}`,
        message,
        reason: hit.matchedKey ?? "常驻世界书",
      });
  }
  const worldbookTokens = (used.worldbook ?? 0) + atDepthTokens;
  const budgetTrace: BudgetTrace = {
    sources,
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
      ...(used.equipment
        ? [{ part: "equipment", label: "当前城区既有资源", tokens: used.equipment, limit: null }]
        : []),
      ...(worldbookTokens > 0
        ? [{ part: "worldbook", label: "酒馆世界书", tokens: worldbookTokens, limit: null }]
        : []),
      { part: "other", label: "输入和其余", tokens: used.other ?? 0, limit: null },
      { part: "reply", label: BUDGET_LABELS.reply, tokens: 0, limit: maxOutputTokens },
    ],
    total,
    limit,
    cuts,
  };
  const loreTrace =
    lore && loreSection === undefined && lore.section !== undefined
      ? { ...lore.trace, section: undefined, note: "整份超出上下文预算，没带" }
      : lore?.trace;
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

  return {
    recalled,
    retrieval: retrieval
      ? {
          ...retrieval,
          picked: retrieval.picked.filter((entry) => expanded.some((m) => m.id === entry.id)),
          triggers: [
            ...retrieval.triggers,
            `场景已覆盖 ${search.context.scene?.covered.size ?? 0} 条，额外采用 ${recalled.length + expanded.length} 条`,
          ],
        }
      : undefined,
    loreTrace,
    loreSection,
    budgetTrace,
    promptModules: prompt.modules,
    narrateMessages,
    maxOutputTokens,
    sampling,
    preset,
    expanded,
  };
}

/** 断点恢复正文前按当前连接窗口重算输出上限 */
export function refreshPreparedBudget(
  deps: NarratorDeps,
  preparedData: PreparedCheckpointData,
): PreparedCheckpointData {
  const budget = contextBudget(deps.contextWindow);
  const presetLimit = preparedData.narrationPreset?.maxOutputTokens;
  const request = { purpose: "narrator" as const, messages: preparedData.narrateMessages };
  const output = narrationOutput(
    budget,
    deps.maxOutputTokens,
    presetLimit,
    requestInputTokens(request),
  );
  assertRequestBudget(request, budget.window, output, "正文恢复阶段");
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
