import { stateOf } from "../../domains";
import { effectiveTurns } from "../../kernel/turnlog";
import type { NarrativeIntensity } from "../../physics";
import { CharacterStateSchema } from "../../systems/character";
import { CombatStateSchema } from "../../systems/combat";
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
  replyTokenCap,
  requestInputTokens,
  stepDownHistory,
} from "../budget";
import type { PreparedCheckpointData } from "../checkpoint";
import { lookupLore } from "../lore";
import { applyExpandedPreset, presetMessages } from "../preset";
import { buildNarratorPrompt } from "../prompts";
import { estimateTokens } from "../prompts/layers";
import { applyWorldbookDepth, resolveWorldbooks, worldbookDynamicSection } from "../worldbook";
import type { PreparedActionValidation, PreparedTurnFacts } from "./prepare-actions";

import { hasUndecidedOnStage } from "./prepare-equipment";
import type { PreparedMemoryExpansion, PreparedMemorySearch } from "./prepare-memory";
import type { PrepareStageContext } from "./prepare-types";
import type { NarratorDeps } from "./types";

/** 原样组合预设与世界书，再以可解释的裁剪顺序满足完整请求预算。 */
export function buildPreparedNarration(
  ctx: PrepareStageContext,
  actions: PreparedActionValidation,
  facts: PreparedTurnFacts,
  search: PreparedMemorySearch,
  memories: PreparedMemoryExpansion,
  ooc: boolean,
) {
  const { deps, world, records, plan, extras, b } = ctx;
  const { live } = actions;
  const { rulingSpec, trip, decided, newNpcLikely } = facts;
  const { budget, historyStride, promptRecords } = search;
  let { hot, recapTokens } = search;
  const { recalled, cuts } = memories;
  let { expanded } = memories;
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
  const replyCap = replyTokenCap(budget);
  const requestedReply =
    deps.maxOutputTokens !== undefined && sampling.maxOutputTokens !== undefined
      ? Math.min(deps.maxOutputTokens, sampling.maxOutputTokens)
      : (deps.maxOutputTokens ?? sampling.maxOutputTokens ?? budget.parts.reply);
  let maxOutputTokens = Math.max(1, Math.floor(Math.min(requestedReply, replyCap)));
  const inCombatNow = CombatStateSchema.parse(stateOf(world, "combat")).active !== null;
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
    if (dynamicWorldbookEntries.length > 0) {
      const droppedWb = dynamicWorldbookEntries[0];
      dynamicWorldbookEntries = dynamicWorldbookEntries.slice(1);
      cuts.push(`整份超出，裁去低优先级世界书条目「${droppedWb?.entryName ?? "未命名"}」`);
    } else if (expanded.length > 0) {
      expanded = expanded.slice(0, -1);
      cuts.push("整份超出，扩展层少补一条");
    } else if (loreSection !== undefined) {
      loreSection = undefined;
      cuts.push("整份超出，不带设定资料");
    } else if (includeNpcEquipment) {
      includeNpcEquipment = false;
      cuts.push("整份仍超出，才撤下新人物装备选型参考；人物建卡原则保留");
    } else if (recapTokens > 0 && (prompt.parts?.recap ?? 0) > 0) {
      recapTokens = recapTokens >= 400 ? Math.floor(recapTokens / 2) : 0;
      cuts.push(`整份超出，【前情】额度降到 ${recapTokens}`);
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

  return {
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
