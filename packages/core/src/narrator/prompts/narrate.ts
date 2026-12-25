import { stateOf } from "../../domains";
import { projectNarrativeState } from "../../game";
import type { LlmMessage } from "../../kernel/ports";
import type { LogRecord } from "../../kernel/turnlog";
import type { WorldState } from "../../kernel/world";
import { resolveDynamicWordCountBudget } from "../../physics";
import { CARRY_AND_WEAPON_RULES } from "../../systems/inventory/prompt";
import { InventoryStateSchema } from "../../systems/inventory/schema";
import { NpcStateSchema } from "../../systems/npc/schema";
import { registry } from "../../systems/registry";
import { examplesSection } from "../examples";
import { narrativeNeedsNpcEquipment } from "../pipeline/prepare-equipment";
import { applyPresetRegex } from "../preset";
import { anchorIdOf } from "../scene-memory";
import { stripSpeechMarks } from "../speech";
import type { Memory } from "../stages";
import { turnContext } from "../turn-context";
import { equipmentMentionGuide } from "./catalogs";
import {
  activeOpening,
  boostNote,
  formatInput,
  HISTORY_TURNS,
  NARRATE_ALWAYS_ON_MODULE_IDS,
  type NarratorPlan,
  type NarratorPrompt,
  narrateTablesOf,
  type PromptExtras,
  plannerContextSection,
  recapFor,
  situation,
  stageModules,
  staticBaseData,
} from "./context";
import {
  BASE_CONSTRAINTS,
  DEFAULT_WORLD_STYLE,
  estimateTokens,
  modulesBlock,
  systemMessage,
  userMessage,
} from "./layers";
import { npcEquipmentReference } from "./npc-equipment";
import { narrateDistrictDirectorySection, narrateStaticWorldGuide } from "./world-catalog";

/**
 * 写正文：纯文本，边收边放。
 * - 当玩家启用酒馆预设时，文风、段落与篇幅完全服从预设；未启用时按场景烈度给出柔性节律引导。
 * - 系统层保持静态可缓存前缀，变动的节奏引导放在本轮用户输入尾端。
 */

/** L1：正文阶段的事实、权限与协议要求，和文风预设职责分开；只陈述一次核心边界，不叠加冲突禁令。 */
export const NARRATE_STAGE = `【这一步：写正文】
根据当前局面、人物各自的诉求与已知信息，直接在正文中决定行动成败、对方反应、代价与后果。意图和路线只说明玩家想做什么，写清尝试实际进行到哪一步。已在界面完成的操作自然承接；等待、睡眠、远行要体现时间经过。
交易时区分询价、还价、接受与实际交付。商品和普通服务的标价供商谈参考，既有承诺按原条件履行或明确重谈。成交时自然交代实收实付金额、钱货去向与尚欠的部分。玩家尚未接受的条件留给玩家决定。
玩家明确跳出角色询问设定、规则或现状时，以【场外回答】开头直接作答，停在当前时刻。角色在剧情内提问照常演出。`;

/** 未启用写作预设时才添加；不把本作默认文风叠到用户预设上。 */
export const DEFAULT_NARRATE_STYLE = `【默认正文表达】
- 按场面需要选择感官细节，简短交流可以只写台词和动作。
- 避免空泛套话、重复修辞和段末说教。【最近用过的写法】只作修辞参考；事实、玩家原话、人物惯用语与物件名称保持准确。`;

/**
 * L3：纯文本 + 说话标记。
 * 标记协议放这里而不是 L1：启用酒馆预设时 coreRules 会丢掉默认表达与示例，只有 L3 始终在场。
 */
export const NARRATE_OUTPUT = `【输出】
剧情回合先输出纯文本正文，不加标题（包括“### 正文”等 Markdown 标题）、JSON 和编号选项。

【说话标记】
凡是人物说出口的话，都用 ⟦说话人|渠道⟧ 开头、⟧ 结尾包起来；旁白、动作和心理活动不要包。
- 说话人：NPC 填人物 id（【人物】里名字后面的方括号内容），玩家填 player；广播、扩音器、路人这类没有人物卡的直接写称呼。
- 渠道必填：现场（当前当面说）、电话（全息电话里说）、消息（消息或信件里写）。转述、回忆和录像中的引语写在旁白里。
- 引号照常写在标记里面。标记是正文的一部分，不是标签，不要加空格、换行或解释。
例：维克多把片子推到灯下。⟦viktor|现场⟧“坐吧。神经那部分还能救。”⟧你把领口立起。⟦player|现场⟧“多少钱？”⟧

【隐藏事实交接（正文末尾）】
剧情正文写完后，另起一行用 <ledger> 与 </ledger> 包裹极简中文交接单，按事项分行，通常不超过 8 行；无变化可留空，不凑条数。只列本轮已实际发生的硬事实（仅供后台同步面板，玩家不可见；【场外回答】不写）：
- 只写已发生的变化：经过时间、抵达地点、现金增减或余额、当面出场/离场/生死/随行人物、物品/装备/义体/车辆/留置/住处变动、伤势/症状/休整用药/战斗/委托/消息/势力/通缉/警情/赛事/心事/宿敌/骇入潜网/芯片超梦/承诺；无变化项省略。
- 若本轮首次登场新人物、新特殊物品、新委托或新伤势，各用半行附注核心要素（新人物写身份/势力/醒目外貌穿着与关键装备义体；新物品写类别与用途；新委托写发包人/目标/报酬/地点；新伤势写受伤部位与轻重程度），方便后台完整建档。涉及物品或义体时沿用目录全名或已登记名称，写明归谁；不把同一件的简称、外观当成新品。
- 按事项分行区分实际交付和付款、现实结果和虚拟经历；同句有多笔钱也逐笔列明，标清交易对象与已结算的界面操作。用大白话直写结果，不写 JSON、不写英文代码或内部 ID，不复述修辞，也不写尚未发生的打算。`;

const narrateCore = new Map<boolean, string>();
let narrateStaticModulesText: string | undefined;

function staticNarrateModules(): string | undefined {
  if (narrateStaticModulesText === undefined) {
    const fixed = registry.rules.filter((m) => NARRATE_ALWAYS_ON_MODULE_IDS.has(m.id));
    narrateStaticModulesText = modulesBlock("narrate", fixed) ?? "";
  }
  return narrateStaticModulesText === "" ? undefined : narrateStaticModulesText;
}

/** 预设负责文笔；本作始终提供世界边界与输出协议，无预设时补默认表达和示例。 */
export function coreRules(hasPreset = false): string {
  const cached = narrateCore.get(hasPreset);
  if (cached !== undefined) return cached;
  const rules = [
    BASE_CONSTRAINTS,
    NARRATE_STAGE,
    CARRY_AND_WEAPON_RULES,
    ...(!hasPreset ? [DEFAULT_WORLD_STYLE, DEFAULT_NARRATE_STYLE, examplesSection()] : []),
    NARRATE_OUTPUT,
  ].join("\n\n");
  narrateCore.set(hasPreset, rules);
  return rules;
}

/** 列开头的轮数、找重复词的轮数、至少几轮里出现才算重复、最多列几个、开头截多长 */
const OPENING_TURNS = 4;
const REPEAT_TURNS = 6;
const REPEAT_MIN = 3;
const MAX_REPEATS = 6;
const OPENING_MAX = 14;
/** 重复词从三字往两边扩，最长这么多字 */
const PHRASE_MAX = 12;
/** 虚词和代词：三字组里有两个以上时不算写法 */
const COMMON = new Set([
  ..."的了是在你我他她它们这那一不有和就也都着把被给说到上下来去个么什没吗呢吧啊又还很",
]);
const HAN3 = /^[㐀-鿿]{3}$/;

function openingOf(text: string): string {
  const first = stripSpeechMarks(text).split(/[，。！？…：；、“”「」\n]/)[0] ?? "";
  return [...first].slice(0, OPENING_MAX).join("");
}

/** 重复修辞参考；稳定名称与当前讨论的术语豁免，不禁止故事所需的重复事实。 */
export function proseHabits(
  texts: readonly string[],
  stableTerms: readonly string[] = [],
): string | undefined {
  const openings = [
    ...new Set(
      texts
        .slice(-OPENING_TURNS)
        .map(openingOf)
        .filter((o) => o.length >= 4),
    ),
  ];
  // 说话标记是给界面看的协议，不参与修辞统计
  const recent = texts.slice(-REPEAT_TURNS).map(stripSpeechMarks);
  // 只保留实际出现在最近几轮正文里的稳定词，避免每个 3-gram 线性扫描全目录 600+ 名称
  const recentJoined = recent.join("\n");
  const activeStable = stableTerms.filter((t) => t.length >= 2 && recentJoined.includes(t));
  const blocked3 = new Set<string>();
  const shortStable: string[] = [];
  for (const term of activeStable) {
    const chars = [...term];
    if (chars.length === 2) {
      shortStable.push(term);
    } else {
      for (let i = 0; i + 3 <= chars.length; i += 1) {
        blocked3.add(chars.slice(i, i + 3).join(""));
      }
    }
  }
  const counts = new Map<string, number>();
  for (const text of recent) {
    const chars = [...text];
    const seen = new Set<string>();
    for (let i = 0; i + 3 <= chars.length; i += 1) {
      const gram = chars.slice(i, i + 3).join("");
      if (!HAN3.test(gram)) continue;
      if ([...gram].filter((c) => COMMON.has(c)).length >= 2) continue;
      if (blocked3.has(gram) || shortStable.some((s) => gram.includes(s))) continue;
      seen.add(gram);
    }
    for (const gram of seen) counts.set(gram, (counts.get(gram) ?? 0) + 1);
  }
  const ranked = [...counts]
    .filter(([, n]) => n >= REPEAT_MIN)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const spread = (p: string) => recent.filter((x) => x.includes(p)).length;
  const han = /[㐀-鿿]/;
  const grow = (start: string): string => {
    let phrase = start;
    while ([...phrase].length < PHRASE_MAX) {
      const next = new Set<string>();
      for (const x of recent) {
        const at = x.indexOf(phrase);
        if (at < 0) continue;
        const after = [...x.slice(at + phrase.length)][0];
        const before = [...x.slice(0, at)].reverse()[0];
        if (after && han.test(after)) next.add(phrase + after);
        if (before && han.test(before)) next.add(before + phrase);
      }
      const longer = [...next].find((p) => spread(p) >= REPEAT_MIN);
      if (!longer) break;
      phrase = longer;
    }
    return phrase;
  };
  const repeats: string[] = [];
  for (const [gram] of ranked) {
    if (repeats.length >= MAX_REPEATS) break;
    if (repeats.some((r) => r.includes(gram))) continue;
    const phrase = grow(gram);
    if (repeats.some((r) => r.includes(phrase) || phrase.includes(r))) continue;
    if (activeStable.some((term) => phrase.includes(term))) continue;
    repeats.push(phrase);
  }
  if (openings.length < 2 && repeats.length === 0) return undefined;
  const lines = ["【最近用过的写法】"];
  if (openings.length >= 2)
    lines.push(`最近几轮的开头：${openings.map((o) => `「${o}」`).join("")}`);
  if (repeats.length > 0) lines.push(`可能重复的修辞：${repeats.map((r) => `「${r}」`).join("")}`);
  lines.push(
    "只调整无意义的重复修辞；人名、地点、物件名称、必要事实、玩家原话和人物惯用语照常保留，不为换词改变指代。",
  );
  return lines.join("\n");
}

/** 检索召回的旧记忆，单独一栏 */
function recalledSection(recalled: readonly Memory[] | undefined): string | undefined {
  if (!recalled || recalled.length === 0) return undefined;
  return `【调出的旧记忆】\n${recalled.map((m) => `- ${m.title}\n  ${m.text}`).join("\n")}`;
}

/** 写正文：最近几轮原文作对话历史，最后一条消息按 L2 槽位放局面、本轮操作与条件和玩家输入 */
export function buildNarratorPrompt(
  world: WorldState,
  records: readonly LogRecord[],
  plan: NarratorPlan,
  extras: PromptExtras = {},
): NarratorPrompt {
  const opening = activeOpening(records, extras.opening);
  const context = extras.context ?? turnContext(world, records, plan.input);
  const view = projectNarrativeState(
    world,
    context.promptRecords,
    extras.data,
    Math.max(extras.history ?? HISTORY_TURNS, REPEAT_TURNS, OPENING_TURNS),
  );
  const modules = stageModules(world, plan.input, extras);
  // 系统层放跨回合不变的静态核心规则 + 常驻规则模块（非 OOC）；正文无需全城英文地点 ID 表，
  // 动态激活的场景模块放进本轮用户消息，最大化前缀缓存命中率并减少机制噪声对正文文风的干扰。
  const isOoc = plan.input.mode === "ooc";
  const staticModules = isOoc ? undefined : staticNarrateModules();
  const dynamicModules = isOoc
    ? modules
    : modules.filter((m) => !NARRATE_ALWAYS_ON_MODULE_IDS.has(m.id));
  const worldGuide =
    !isOoc && extras.includeWorldGuide !== false
      ? narrateStaticWorldGuide(staticBaseData(extras.data))
      : undefined;
  const staticRules = systemMessage("narrate", [
    coreRules(extras.hasPreset),
    ...(staticModules ? [staticModules] : []),
    ...(worldGuide ? [worldGuide] : []),
  ]);
  const activeModulesText = modulesBlock("narrate", dynamicModules);
  const baseSystem = staticRules;
  const system = isOoc
    ? baseSystem
    : [extras.worldbookStaticBefore, baseSystem, extras.worldbookStaticAfter]
        .filter((part): part is string => part !== undefined && part !== "")
        .join("\n\n");
  const dramaTables =
    !extras.hasPreset && plan.input.mode !== "ooc" && extras.intensity === "climax"
      ? narrateTablesOf(view, extras)
      : [];
  const hot = extras.history ?? HISTORY_TURNS;
  const recap = recapFor(
    world,
    context.promptRecords,
    hot,
    extras.recapTokens,
    context.scene?.covered,
  );
  // 【前情】仅在收场或滑窗跨场时变动，独立置为第二条 system 消息放在对话历史之前，
  // 使其随历史前缀一起命中各家 KV 缓存（不再埋在每轮变化的最后一条 user 消息中）。
  const messages: LlmMessage[] = [{ role: "system", content: system }];
  if (recap) messages.push({ role: "system", content: recap, contextSource: "builtin-recap" });
  let history = 0;
  for (const turn of hot > 0 ? view.turns.slice(-hot) : []) {
    const input = formatInput(turn.input);
    messages.push({ role: "user", content: input });
    const text = extras.historyPreset
      ? applyPresetRegex(turn.text, extras.historyPreset, "history").trim() || turn.text
      : turn.text;
    messages.push({ role: "assistant", content: text });
    history += estimateTokens(input) + estimateTokens(text);
  }
  const npcs = NpcStateSchema.parse(stateOf(world, "npc"));
  const inventory = InventoryStateSchema.parse(stateOf(world, "inventory"));
  const names = [
    view.character.name ?? "",
    ...Object.values(npcs.npcs).flatMap((n) => [n.name, n.alias ?? ""]),
    ...Object.values(inventory.objects).map((object) => object.definition.name),
    ...["items", "cyberware", "locations", "factions", "quickhacks"].flatMap((key) =>
      Array.isArray(extras.data?.[key])
        ? (extras.data[key] as unknown[]).flatMap((entry) =>
            typeof entry === "object" &&
            entry !== null &&
            "name" in entry &&
            typeof entry.name === "string"
              ? [entry.name]
              : [],
          )
        : [],
    ),
  ].filter((n) => n !== "");
  const sceneSources: { id: string; reason: string }[] = [];
  const scene = situation(
    world,
    records,
    view,
    plan,
    { ...extras, opening, context, onSource: (id, reason) => sceneSources.push({ id, reason }) },
    "narrate",
  );
  const planner = plannerContextSection(extras.plannerContext);
  if (planner) scene.push(planner);
  if (!planner && !isOoc && !context.flashback && extras.data?.items) {
    const text = plan.input.text;
    const mentions = equipmentMentionGuide(world, extras.data, text);
    if (mentions) scene.push(mentions);
    if (extras.newNpcLikely ?? narrativeNeedsNpcEquipment(world, false, text, extras.data)) {
      const gear = npcEquipmentReference(world, extras.data, false, text);
      if (gear) scene.push(gear);
    }
  }
  const recalled = extras.recalled?.filter((memory) => {
    const id = anchorIdOf(memory);
    return !context.scene?.covered.has(memory.id ?? `anchor:${id}`);
  });
  const recall = recalledSection(recalled);
  const pacingHint = extras.hasPreset
    ? ""
    : resolveDynamicWordCountBudget(extras.intensity ?? "dialogue").directive.replace(/^- /, "");
  // 当前城区既有店铺、诊所与其余内置人物名录（仅随切区变化，补足 1500 米雷达与老面孔盲区）
  const districtDirectory =
    !isOoc && extras.includeDistrictDirectory !== false
      ? narrateDistrictDirectorySection(world, extras.data)
      : undefined;
  const content = userMessage({
    modules: activeModulesText,
    scene: districtDirectory ? [...scene, districtDirectory] : scene,
    decided: extras.decided,
    recall,
    worldbook: isOoc ? undefined : extras.worldbookDynamic,
    habits: extras.hasPreset
      ? undefined
      : proseHabits(
          view.turns.map((t) => t.text),
          names,
        ),
    input: formatInput(plan.input),
    after: [...dramaTables, boostNote(view, plan)],
    reminder: pacingHint
      ? `（${pacingHint}只写正文，纯文本，说出口的话照【说话标记】包好。）`
      : "（只写正文，纯文本，说出口的话照【说话标记】包好。）",
  });
  messages.push({ role: "user", content });
  const tokens = (s: string | undefined) => (s === undefined ? 0 : estimateTokens(s));
  const moduleTokens = tokens(activeModulesText);
  const hotTokens = tokens(scene.join("\n\n")) + tokens((extras.decided ?? []).join("\n"));
  const wbStaticTokens = isOoc
    ? 0
    : tokens(extras.worldbookStaticBefore) + tokens(extras.worldbookStaticAfter);
  const wbDynamicTokens = isOoc ? 0 : tokens(extras.worldbookDynamic);
  const parts = {
    rules: tokens(baseSystem) + moduleTokens,
    history,
    recap: tokens(recap),
    hot: hotTokens,
    equipment: tokens(districtDirectory),
    expanded: tokens(recall),
    world: 0,
    worldbook: wbStaticTokens + wbDynamicTokens,
    other: Math.max(
      0,
      tokens(content) -
        moduleTokens -
        hotTokens -
        tokens(districtDirectory) -
        tokens(recall) -
        wbDynamicTokens,
    ),
  };
  return {
    sceneSources,
    messages,
    modules: modules.map((m) => m.id),
    rules: staticRules.length + (activeModulesText?.length ?? 0),
    parts,
  };
}
