import { districtLawFor, normalizeDistrictId } from "../../district-laws";
import { stateOf } from "../../domains";
import type { PlayerView } from "../../game";
import type { LlmMessage } from "../../kernel/ports";
import type { RuleModule, SectionStage } from "../../kernel/system";
import { effectiveTurns, type LogRecord } from "../../kernel/turnlog";
import type { WorldState } from "../../kernel/world";
import { evaluatePhysicsBoundaries, type NarrativeIntensity } from "../../physics";
import type { TurnInput } from "../../schemas/turn";
import { CombatStateSchema, mentionsCombat } from "../../systems/combat";
import {
  CyberwareStateSchema,
  cyberwareCatalog,
  cyberwareLoadProfile,
} from "../../systems/cyberware";
import { EconomyStateSchema } from "../../systems/economy/schema";
import { consequenceSection } from "../../systems/fallout";
import {
  attemptsHacking,
  deckOf,
  effectiveHeatAt,
  hasTargetFoothold,
  mentionsHacking,
  npcDeckOf,
  quickhackCatalog,
  STARTER_DECK_PROGRAMS,
  thermalLevelOf,
} from "../../systems/hacking";
import { HackingStateSchema } from "../../systems/hacking/schema";
import { HealthStateSchema } from "../../systems/health";
import {
  itemCatalog,
  summarizeAbility,
  weaponDisplayNames,
  withWorldObjects,
} from "../../systems/inventory";
import {
  carriedWeaponIds,
  effectiveConcealment,
  effectiveWeaponNoise,
  InventoryStateSchema,
  type ItemDef,
  loadoutSummary,
  MOD_SLOT_LABELS,
  ModSlotSchema,
  type WeaponType,
  weaponGrantsSmartLink,
} from "../../systems/inventory/schema";
import { jobTemplateSection } from "../../systems/jobs";
import { MemoryStateSchema, memoryRecords, recapSection } from "../../systems/memory";
import { NpcStateSchema, onStage } from "../../systems/npc";
import { registry } from "../../systems/registry";
import { SafehouseStateSchema } from "../../systems/safehouse/schema";
import { currentTension } from "../../systems/tension";
import { locationCatalog, WorldClockStateSchema, withSavedPlaces } from "../../systems/world";
import { pendingUiActions } from "../../ui-actions";
import { canonSection } from "../canon";
import { twistSection } from "../examples";
import { merchantContext } from "../merchant-context";
import { sceneMemorySection } from "../scene-memory";
import type { Memory } from "../stages";

/**
 * 各步共用的材料：当前状态、人物、委托、近期后果、到期事件、物理与安防约束、物品与地点表、玩家输入的写法。
 * 这些填进 L2 任务模板的槽位；模板和各层的拼法在 layers.ts
 */

/** 原文最多带这么多轮；实际带几轮由上下文预算定（至少 3 轮），没记预算的旧记录按这个数重建 */
export const HISTORY_TURNS = 12;

/** 开场只看是否已有有效回合，不能因未定稿原文被排除而重置已推进的故事。 */
export function activeOpening(
  records: readonly LogRecord[],
  opening: string | undefined,
): string | undefined {
  return effectiveTurns(records).some((turn) => turn.draft !== true) ? undefined : opening;
}

/** 【前情】：已经收场、原文不在最近 hot 轮里的场景摘要；没有时为 undefined。maxTokens 是预算给的额度 */
export function recapFor(
  world: WorldState,
  records: readonly LogRecord[],
  hot: number,
  maxTokens?: number,
): string | undefined {
  const turns = effectiveTurns(memoryRecords(world, records));
  const shown = new Set(
    (hot > 0 ? turns.slice(-hot) : [])
      .map((t) => t.scene)
      .filter((s): s is number => s !== undefined),
  );
  const text = recapSection(
    MemoryStateSchema.parse(stateOf(world, "memory") ?? {}),
    shown,
    maxTokens,
  );
  return text === undefined ? undefined : `【前情】\n${text}`;
}

/** 常驻核心负责说明的指令；其余指令由各系统的规则模块说明 */
export { CORE_COMMANDS } from "../core-commands";

/**
 * 所有非 OOC 回合固定或准常驻激活的规则模块 id（判断 / 正文 / 抽取共用）：
 * 归入 system 静态前缀层以便跨回合稳定命中 KV 缓存，仅低频动态场景模块留在 user 消息。
 */
export const ALWAYS_ON_MODULE_IDS: ReadonlySet<string> = new Set([
  "economy",
  "places",
  "npcs",
  "factions",
  "reputation",
  "habits",
  "jobs",
  "cyberware",
  "events",
  "phone",
  "notes",
  "chronicle",
  "arcs",
  "safehouse",
  "cyberpsychosis",
  "merchant",
]);

/** 写正文阶段常驻系统层的模块：剥离 cyberpsychosis，仅在高压义体负荷/已有症状/正文提及症状时随 stageModules 按需进入，避免日常戏份被神经症状规则干扰。 */
export const NARRATE_ALWAYS_ON_MODULE_IDS: ReadonlySet<string> = new Set(
  [...ALWAYS_ON_MODULE_IDS].filter((id) => id !== "cyberpsychosis"),
);

/** 剥离存档运行期扩展对象，还原纯静态内容包数据（供 system 层静态目录表稳定命中缓存）。 */
export function staticBaseData(
  data: Readonly<Record<string, unknown>> | undefined,
): Readonly<Record<string, unknown>> | undefined {
  if (data && "baseData" in data && data.baseData && typeof data.baseData === "object") {
    return data.baseData as Readonly<Record<string, unknown>>;
  }
  return data;
}

export type NarratorPlan = { readonly kind: "action"; readonly input: TurnInput };

/** 旧存档的输入方式 */
const MODE_LABELS: Readonly<Record<NonNullable<TurnInput["mode"]>, string>> = {
  do: "做",
  say: "说",
  think: "想",
  ooc: "出戏",
};

export { catalogSection } from "../../systems/inventory";

/** 提示词里随存档而定、但不在世界状态里的东西 */
export interface PromptExtras {
  /** 静态数据表；带物品表时写进系统提示词 */
  readonly data?: Readonly<Record<string, unknown>> | undefined;
  /** 这个存档的开场设定；故事还没开始时放进最后一条消息 */
  readonly opening?: string | undefined;
  /** 写正文之前代码已经定下的事：场外提问、物理定性裁决、出行耗时 */
  readonly decided?: readonly string[] | undefined;
  /** ① 判断调出的旧记忆；写正文时单独放一栏 */
  readonly recalled?: readonly Memory[] | undefined;
  /** 设定库查到的原作资料，已经拼成单独的引用块；只给写正文那一步 */
  readonly lore?: string | undefined;
  /** 玩家导入的酒馆世界书：蓝灯常驻归入静态 system 缓存层，绿灯关键词动态命中放进 user 槽位 */
  readonly worldbookStaticBefore?: string | undefined;
  readonly worldbookStaticAfter?: string | undefined;
  readonly worldbookDynamic?: string | undefined;
  /** 写正文带几轮原文（上下文预算定的）；没给按 HISTORY_TURNS */
  readonly history?: number | undefined;
  /** 【前情】的 token 额度；没给不截 */
  readonly recapTokens?: number | undefined;
  /** 开场的游戏时间；按它算原剧时间线走到第几天，没给就不带 */
  readonly startTime?: number | undefined;
  /** 本轮是否启用写作预设；启用时不叠加默认表达、示例、节律与修辞提醒。 */
  readonly hasPreset?: boolean | undefined;
  /** 未启用预设时的柔性场景烈度 */
  readonly intensity?: NarrativeIntensity | undefined;
  /** 可选的新人物装备参考；超出输入预算时先撤下，不挤占记忆与历史。 */
  readonly includeNpcEquipment?: boolean | undefined;
  /** 可选的抽取期长能力展开块；窗口紧张时可撤下，本轮相关实体索引仍保留。 */
  readonly includeCatalogDetails?: boolean | undefined;
}

const EMPTY_SUMMARY_DATA: Readonly<Record<string, unknown>> = Object.freeze({});
const stateSummaryCache = new WeakMap<
  WorldState,
  WeakMap<readonly LogRecord[], WeakMap<object, string>>
>();

export function stateSummary(
  world: WorldState,
  records: readonly LogRecord[],
  data: Readonly<Record<string, unknown>> = EMPTY_SUMMARY_DATA,
): string {
  const hit = stateSummaryCache.get(world)?.get(records)?.get(data);
  if (hit !== undefined) return hit;
  // 各系统交自己的几行，按 order 穿插排好；这里只负责投影和拼接
  const views = registry.project({ world, records, data });
  const rendered = registry.status({ views }).join("\n");
  let byRecords = stateSummaryCache.get(world);
  if (!byRecords) {
    byRecords = new WeakMap();
    stateSummaryCache.set(world, byRecords);
  }
  let byData = byRecords.get(records);
  if (!byData) {
    byData = new WeakMap();
    byRecords.set(records, byData);
  }
  byData.set(data, rendered);
  return rendered;
}

export function formatInput(input: TurnInput): string {
  const boost = input.sandevistan ? "【开斯安威斯坦】" : "";
  const reply = input.replyTo !== undefined ? `【回复消息 #${input.replyTo}】` : "";
  return input.mode
    ? `【${MODE_LABELS[input.mode]}】${boost}${reply}${input.text}`
    : `【玩家】${boost}${reply}${input.text}`;
}

export interface NarratorPrompt {
  readonly messages: readonly LlmMessage[];
  /** 本轮带上的规则模块 id，记进回合日志，上下文查看器用 */
  readonly modules: readonly string[];
  /** 规则层的字数：守则、阶段说明、输出约定和规则模块，不含物品表这类数据表 */
  readonly rules: number;
  /** 写正文那一步各部分粗估多少 token（上下文预算用）；别的步骤没有 */
  readonly parts?: Readonly<Record<string, number>> | undefined;
}

/** 判断只看最近几轮的原文 */
export const JUDGE_TURNS = 4;

/** 委托类型模板（1.2K）：仅在输入/正文出现派单或委托语境时动态挂载给抽取，避免常态占满系统缓存。 */
export function jobTemplatesForExtract(
  data: Readonly<Record<string, unknown>> | undefined,
  text: string,
): string | undefined {
  if (!data) return undefined;
  if (!/委托|派单|接单|单子|活儿|中间人|雇主|赏金|酬劳|尾款|定金|任务/.test(text)) {
    return undefined;
  }
  return jobTemplateSection(data);
}

/** 写正文只带剧情素材，不带 id 查阅表 */
export function narrateTablesOf(_view: PlayerView, extras: PromptExtras): string[] {
  if (!extras.data) return [];
  return [twistSection(extras.data), consequenceSection(extras.data)].filter(
    (s): s is string => s !== undefined,
  );
}

const DIRECT_LINK = /(?:个人连接线|直插|数据线|插孔)/;
const AIR_GAP_HINT =
  /(?:气隙|离线隔离|物理断网|端口离线|物理离线|无线屏蔽|电磁屏蔽|air[- ]?gapped)/i;
const UNCHROMED_HINT = /(?:纯肉体|没装义体|无义体|纯机械(?:锁|盒|门|终端))/;
const MECHANICAL_WEAPON_HINT =
  /(?:纯机械(?:枪|手枪|土枪|左轮|步枪|霰弹枪|武器)|老式(?:机械)?(?:土枪|左轮|霰弹枪)|无智能芯片|机械土枪|冷兵器)/;
const WEAPON_GLITCH_HINT = /(?:武器故障|卡壳|卡死.{0,4}枪|黑.{0,6}(?:枪|武器))/;
const HARDENED_ICE_HINT =
  /(?:公司数据堡垒|军用黑冰|硬化黑冰|自卫黑冰|个人黑冰|高阶黑冰|自我\s*ICE|网络黑客|网监|军用防火墙|公司特工)/i;
const HARDENED_FACTIONS: Readonly<Record<string, string>> = {
  "voodoo-boys": "巫毒帮",
  "tyger-claws": "虎爪帮",
  maelstrom: "漩涡帮",
  arasaka: "荒坂",
  militech: "军用科技",
  "kang-tao": "康陶",
  barghest: "幽冥犬",
  maxtac: "暴恐机动队",
  netwatch: "网络监察",
};
const HARDENED_FACTION_MENTION: readonly (readonly [RegExp, string])[] = [
  [/巫毒帮/, "巫毒帮"],
  [/虎爪帮|云顶/, "虎爪帮"],
  [/漩涡帮|食品厂|死神舞厅/, "漩涡帮"],
  [/荒坂/, "荒坂"],
  [/军用科技/, "军用科技"],
  [/康陶/, "康陶"],
  [/幽冥犬/, "幽冥犬"],
  [/暴恐机动队/, "暴恐机动队"],
  [/网络监察|网监/, "网络监察"],
];
const SUBNET_MENTION = /([\u4e00-\u9fa5A-Za-z0-9·-]{2,14}(?:内网|子网))/;
const SUBNET_GATE = /(?:隔离|封闭|必须先渗入|局域网|本地子网)/;
const HIGH_END_VENUE =
  /(?:进门|大门|过安检|走进|进入|混进).*?(?:大厦|塔|会所|俱乐部|vip|顶层|余烬|绀碧|酒店)/i;

const MOD_SLOTS = ModSlotSchema.options;

const WEAPON_TYPE_TACTICS: Readonly<Record<WeaponType, string>> = {
  power: "威能（跳弹打击；常规轻口径正面难穿重型战术甲，须瞄准弱点、侧翼绕射或近距压制）",
  tech: "技术（电磁蓄力可穿透轻薄掩体与中轻护甲；不支持常规机械消音）",
  smart: "智能（联锁就绪时微陀螺弹头可绕半身掩体追踪；强电磁干扰与实心厚墙会阻断弹道）",
};

function buildWeaponAdvisories(
  inv: ReturnType<typeof InventoryStateSchema.parse>,
  items: ReadonlyMap<string, ItemDef>,
  installed: readonly { readonly id: string }[],
  brokenChrome: readonly string[],
  chromeCatalog: ReadonlyMap<string, { readonly smartLink?: boolean | undefined }>,
): string[] {
  const weaponIds = carriedWeaponIds(inv, items);
  if (weaponIds.length === 0) return [];

  const displayNames = weaponDisplayNames(weaponIds, inv.objects, items);
  const brokenSet = new Set(brokenChrome);
  const isSmartLink = (id: string) => chromeCatalog.get(id)?.smartLink === true;
  const hasHandSmartLink = installed.some((c) => isSmartLink(c.id) && !brokenSet.has(c.id));
  const brokenHandSmartLink =
    !hasHandSmartLink && installed.some((c) => isSmartLink(c.id) && brokenSet.has(c.id));

  const silencedGuns: string[] = [];
  const loudGuns: string[] = [];
  const meleeWeapons: string[] = [];
  const smartMissing: string[] = [];
  const smartReady: string[] = [];
  const typeNotes = new Set<string>();
  const modNotes: string[] = [];

  for (const id of weaponIds) {
    const obj = inv.objects[id];
    const def = items.get(id) ?? obj?.definition;
    if (def?.kind !== "weapon" || def.category === undefined) continue;
    const ws = obj?.weaponState;
    const name = displayNames.get(id) ?? def.name;
    const isMelee = def.category === "blade" || def.category === "blunt";
    const noise = effectiveWeaponNoise(def, ws, items);

    if (isMelee) {
      meleeWeapons.push(name);
      typeNotes.add("近战（贴身破防与无声压制受距离与身法约束）");
    } else {
      if (noise === "silent") silencedGuns.push(name);
      else loudGuns.push(name);
      if (def.weaponType) typeNotes.add(WEAPON_TYPE_TACTICS[def.weaponType]);
    }

    if (def.weaponType === "smart") {
      if (hasHandSmartLink || weaponGrantsSmartLink(def, ws, items)) {
        smartReady.push(name);
      } else {
        smartMissing.push(name);
      }
    }

    if (ws) {
      for (const slot of MOD_SLOTS) {
        const modId = ws.mods[slot];
        if (!modId) continue;
        const modDef = items.get(modId);
        const summary = summarizeAbility(modDef?.ability, 44);
        modNotes.push(
          `${name} [${MOD_SLOT_LABELS[slot]}] ${modDef?.name ?? modId}${summary ? `：${summary}` : ""}`,
        );
      }
    }
  }

  const advisories: string[] = [
    "以下武器参考分别归属于所列实物，只有实际取用时才生效；随身携带不代表当前持用、已经开火或多件能力同时生效。",
  ];
  if (silencedGuns.length > 0 && loudGuns.length > 0) {
    advisories.push(
      `随身武器声学：使用已消音枪械（${silencedGuns.join("、")}）射击时压低枪口爆鸣，远距不易触发枪声警报（近距机械声、倒地动静、视线与监控仍可暴露）；使用未消音枪械（${loudGuns.join("、")}）开火才会传出明显枪声惊动附近守卫与目击者`,
    );
  } else if (silencedGuns.length > 0) {
    advisories.push(
      `随身武器声学：枪械（${silencedGuns.join("、")}）已消音，使用它们开火时压低枪口爆鸣，近距动静、倒地、视线与监控仍受现场约束；仅携带不产生枪声`,
    );
  } else if (loudGuns.length > 0) {
    advisories.push(
      `随身武器声学：枪械（${loudGuns.join("、")}）均未消音，使用它们开火会传出清晰枪声，可能惊动附近守卫与目击者；仅携带不产生枪声`,
    );
  } else if (meleeWeapons.length > 0) {
    advisories.push(
      `随身武器声学：近战武器（${meleeWeapons.join("、")}）自身没有枪口爆鸣，实际搏斗仍受距离、视线、动静与监控约束`,
    );
  }

  if (smartMissing.length > 0) {
    advisories.push(
      `智能武器联锁缺失（${smartMissing.join("、")}）：${brokenHandSmartLink ? "手部智能连接义体已损坏停机" : "未植入有效手部智能连接义体"}且武器未装自主智能校准模组，微陀螺弹头无法激活电子自导，只能作普通低精度直瞄使用（不硬性阻断开火）`,
    );
  }
  if (smartReady.length > 0) {
    advisories.push(
      `智能武器联锁就绪（${smartReady.join("、")}）：${hasHandSmartLink ? "手部智能连接" : "武器内置/外置智能校准模组"}已建立自导数据链，可锁定目标发射微陀螺追踪弹头`,
    );
  }
  if (typeNotes.size > 0) {
    advisories.push(`武器体系参考：${[...typeNotes].join("；")}`);
  }
  if (modNotes.length > 0) {
    advisories.push(`已装改装能力（只对所列那把武器生效）：${modNotes.join("；")}`);
  }
  return advisories;
}

/** 判断玩家在没有完好网络接入仓时是否主动尝试发起黑客破解/入侵，返回代码级硬阻断理由 */
export function hardHackBlockReason(
  world: WorldState,
  data: Readonly<Record<string, unknown>> | undefined,
  text: string,
): string | undefined {
  if (!attemptsHacking(text)) return undefined;
  const safeData = data ?? {};
  const cyber = CyberwareStateSchema.safeParse(stateOf(world, "cyberware") ?? {});
  const health = HealthStateSchema.safeParse(stateOf(world, "health") ?? {});
  const hacking = HackingStateSchema.safeParse(stateOf(world, "hacking") ?? {});
  const installed = cyber.success ? cyber.data.installed : [];
  const brokenChrome = health.success ? health.data.brokenChrome : [];
  const deckInfo = deckOf(installed, safeData, brokenChrome);
  const hasCyberdeck = deckInfo
    ? deckInfo.deck !== null
    : hacking.success && hacking.data.deck !== null && !brokenChrome.includes(hacking.data.deck);
  if (hasCyberdeck) return undefined;
  const result = evaluatePhysicsBoundaries({
    currentEddies: 0,
    hackCheck: { vector: "wireless", hasCyberdeck: false },
  });
  return result.blocked ? result.directives[0] : undefined;
}

/** 计算当前局面客观触发的物理与安防约束（余额、高安区明火武器/高档场所门禁、无接入仓与物理网络拓扑） */
export function physicsSection(
  world: WorldState,
  data: Readonly<Record<string, unknown>> | undefined,
  inputText: string,
): string | undefined {
  const safeData = data ?? {};
  const economy = EconomyStateSchema.parse(stateOf(world, "economy") ?? {});
  const clock = WorldClockStateSchema.parse(stateOf(world, "world") ?? {});
  const mergedData = withSavedPlaces(safeData, world);
  const place = clock.location ? locationCatalog(mergedData).get(clock.location) : undefined;
  const districtId = place ? normalizeDistrictId(place.district) : undefined;
  const districtLaw = place ? districtLawFor(safeData, place.district) : undefined;

  const inv = InventoryStateSchema.safeParse(stateOf(world, "inventory"));
  const items = safeData.items
    ? itemCatalog(withWorldObjects(safeData, inv.success ? inv.data.objects : {}))
    : new Map<string, ItemDef>();
  const cyber = CyberwareStateSchema.safeParse(stateOf(world, "cyberware") ?? {});
  const health = HealthStateSchema.safeParse(stateOf(world, "health") ?? {});
  const installed = cyber.success ? cyber.data.installed : [];
  const brokenChrome = health.success ? health.data.brokenChrome : [];
  const chromeCatalog = cyberwareCatalog(safeData);
  const loadout = inv.success
    ? loadoutSummary(inv.data, items, { installed, brokenChrome, catalog: chromeCatalog })
    : undefined;
  const weaponAdvisories = inv.success
    ? buildWeaponAdvisories(inv.data, items, installed, brokenChrome, chromeCatalog)
    : [];
  if (loadout && loadout.carryLevel !== "light") {
    weaponAdvisories.push(
      loadout.carryLevel === "overloaded"
        ? "携带负担：严重超载。携带物明显占据空间、妨碍重心和快速取用；攀爬、钻缝、闪避与追逐须结合实际携带方式和现场条件判断，不能只凭此档位自动受伤、失败或丢弃物品。"
        : "携带负担：有负担。携带物增加相关机动和取用动作的负担，按实际场景判断便利性与耗时；普通交谈、休息与平静生活不额外受罚。",
    );
  }

  const hacking = HackingStateSchema.safeParse(stateOf(world, "hacking") ?? {});
  const safehouse = SafehouseStateSchema.safeParse(stateOf(world, "safehouse") ?? {});
  const inSafehouse =
    clock.location !== null &&
    safehouse.success &&
    safehouse.data.homes.some((h) => h.location === clock.location && !h.locked);
  if (districtLaw?.forbidsOpenLongArms && !inSafehouse && inv.success) {
    const hasCoatCover = Object.values(inv.data.clothing).some(
      (cid) => cid !== undefined && items.get(cid)?.concealsCoatWeapon === true,
    );
    const exposedNames: string[] = [];
    for (const [id, count] of Object.entries(inv.data.backpack)) {
      if (count <= 0) continue;
      const obj = inv.data.objects[id];
      const def = obj?.definition ?? items.get(id);
      if (def?.kind !== "weapon") continue;
      const conc = effectiveConcealment(def, obj?.weaponState, items);
      if (conc === "open" || conc === "heavy" || (conc === "coat" && !hasCoatCover)) {
        exposedNames.push(def.name);
      }
    }
    if (exposedNames.length > 0) {
      weaponAdvisories.push(
        `【高安保区显眼持械告警】本区（${districtLaw.name}）严禁明带长枪/显眼武器上街，当前随身携带无法遮掩的武器：${exposedNames.join("、")}。未经特殊通行豁免或提前存入后备箱/住处，直接靠近安检门、公司大厅或警卫线将被拦停盘查、拒绝入内甚至触发警戒。`,
      );
    }
  }

  const deckInfo = deckOf(installed, safeData, brokenChrome);
  const hasCyberdeck = deckInfo
    ? deckInfo.deck !== null
    : hacking.success && hacking.data.deck !== null && !brokenChrome.includes(hacking.data.deck);

  const wantHack =
    (hasCyberdeck ? mentionsHacking(inputText) : attemptsHacking(inputText)) ||
    (hacking.success && hacking.data.dive !== null);
  let hackCheck: Parameters<typeof evaluatePhysicsBoundaries>[0]["hackCheck"];
  if (wantHack && hacking.success) {
    const breachedHere = hacking.data.breachedNetworks
      .filter((b) => b.location === clock.location || b.location === null)
      .map((b) => b.name);
    const tension = currentTension(world);
    const activeEnemyChrome = tension.scannedEnemyChrome.filter(
      (c) => !tension.disabledEnemyChrome.includes(c),
    );
    const activeSceneText =
      MemoryStateSchema.safeParse(stateOf(world, "memory") ?? {}).data?.active?.text ?? "";
    const sceneContext = [
      place?.note ?? "",
      activeSceneText,
      ...tension.exposedWeakpoints,
      ...activeEnemyChrome,
    ]
      .filter(Boolean)
      .join("\n");

    const npcs = NpcStateSchema.safeParse(stateOf(world, "npc") ?? {});
    const stage = { location: clock.location, sceneStartedAt: clock.sceneStartedAt };
    const onStageNpcs = npcs.success
      ? Object.values(npcs.data.npcs).filter((n) => onStage(n, stage))
      : [];
    const targetedNpcs = onStageNpcs.filter(
      (n) =>
        inputText.includes(n.name) ||
        (n.alias !== undefined && n.alias !== "" && inputText.includes(n.alias)) ||
        inputText.includes(n.id),
    );
    const targetUnchromed =
      targetedNpcs.length > 0 &&
      targetedNpcs.every((n) => n.body !== undefined && n.body.cyberware.length === 0);
    const topologyFacts = sceneContext
      .split(/[。！？\n]/)
      .filter(
        (line) =>
          AIR_GAP_HINT.test(line) ||
          SUBNET_GATE.test(line) ||
          SUBNET_MENTION.test(line) ||
          UNCHROMED_HINT.test(line) ||
          MECHANICAL_WEAPON_HINT.test(line),
      );
    if (topologyFacts.length > 0)
      weaponAdvisories.push(
        `已保存的拓扑/接口线索（仅约束原句所指对象，不能扩展到同场其他目标；疑问、猜测和否定仍保持原意）：${topologyFacts.map((line) => `「${line}」`).join("；")}。先确认本轮目标与接入路径；已确认气隙仅阻断其无线接入，不证明没有可用物理端口。`,
      );
    if (breachedHere.length > 0)
      weaponAdvisories.push(
        `当前地点已取得的子网接入：${breachedHere.join("、")}；只沿用这些实际网络的既有权限，不因此认定任意目标都属于该子网或可达。`,
      );
    weaponAdvisories.push(
      DIRECT_LINK.test(inputText)
        ? "玩家提及个人连接线/物理直插，这是拟议的接入方式；须先确认实际可达端口并完成接线，不能把玩家计划当成已经物理接通或绕过全部黑冰。"
        : "本轮目标的无线接口、所属子网与可达路径须按已保存目标事实或现场实际核对；资料未明确时保持未知，不预先判定已接通或必定失败。",
    );
    if (WEAPON_GLITCH_HINT.test(inputText))
      weaponAdvisories.push(
        "武器故障类破解先核对目标武器实际是否具备电子火控接口；没有证据时不能把普通武器自行认定为纯机械或已联网。",
      );

    const targetSelfIce = targetedNpcs.some((n) =>
      (n.body?.cyberware ?? []).some((id) => chromeCatalog.get(id)?.defenses?.includes("ice")),
    );
    const targetSurgeShielded = targetedNpcs.some((n) =>
      (n.body?.cyberware ?? []).some((id) => chromeCatalog.get(id)?.defenses?.includes("surge")),
    );
    const targetThermalShielded = targetedNpcs.some((n) =>
      (n.body?.cyberware ?? []).some((id) => chromeCatalog.get(id)?.defenses?.includes("thermal")),
    );
    const targetHighTierChrome = targetedNpcs.some((n) =>
      (n.body?.cyberware ?? []).some((id) => {
        const def = chromeCatalog.get(id);
        return (
          def !== undefined &&
          (def.rarity === "epic" || def.rarity === "legendary") &&
          (def.slot === "os" ||
            def.slot === "integumentary" ||
            def.slot === "skeleton" ||
            def.slot === "arms" ||
            def.slot === "nervous")
        );
      }),
    );
    const enemyNetrunnerPresent = onStageNpcs.some((n) => {
      if (!n.body || n.following) return false;
      const info = npcDeckOf(n.body.cyberware, safeData);
      return info.deck !== null;
    });
    const hardenedFaction =
      targetedNpcs.map((n) => HARDENED_FACTIONS[n.faction]).find(Boolean) ??
      onStageNpcs
        .filter((n) => !n.following)
        .map((n) => HARDENED_FACTIONS[n.faction])
        .find(Boolean) ??
      HARDENED_FACTION_MENTION.find(([re]) => re.test(sceneContext))?.[1];
    const npcHasHardenedChrome = targetedNpcs.some((n) => {
      if (!n.body) return false;
      const info = npcDeckOf(n.body.cyberware, safeData);
      return info.deck !== null || info.selfIce;
    });
    const hardenedIce =
      npcHasHardenedChrome ||
      targetSelfIce ||
      enemyNetrunnerPresent ||
      HARDENED_ICE_HINT.test(sceneContext);
    const playerDeckDef = deckInfo?.deck ? chromeCatalog.get(deckInfo.deck) : undefined;
    const playerDeckTier: "basic" | "pro" | "elite" | undefined = playerDeckDef
      ? playerDeckDef.rarity === "legendary"
        ? "elite"
        : playerDeckDef.rarity === "rare" || playerDeckDef.rarity === "epic"
          ? "pro"
          : "basic"
      : undefined;

    // 核对玩家是否点名施放某个目录程序，且槽位未装或终极程序缺破冰立足点
    const qCatalog = quickhackCatalog(safeData);
    const loadedPrograms =
      hacking.data.programs.length === 0 && hacking.data.ownedPrograms.length === 0
        ? STARTER_DECK_PROGRAMS.filter((id) => qCatalog.size === 0 || qCatalog.has(id)).slice(
            0,
            deckInfo?.slots ?? 4,
          )
        : hacking.data.programs;
    let missingProgramName: string | undefined;
    if (hasCyberdeck && attemptsHacking(inputText)) {
      const mentionedProgram = [...qCatalog.values()].find(
        (q) => inputText.includes(q.name) || inputText.toLowerCase().includes(q.id),
      );
      if (mentionedProgram) {
        if (!loadedPrograms.includes(mentionedProgram.id)) {
          missingProgramName = mentionedProgram.name;
        } else if (mentionedProgram.requiresFoothold) {
          const anyFoothold =
            targetedNpcs.length > 0
              ? targetedNpcs.some((n) =>
                  hasTargetFoothold(hacking.data, n.name, n.id, clock.location ?? null),
                )
              : hacking.data.breachedTargets.some(
                  (b) => b.location === null || b.location === (clock.location ?? null),
                ) ||
                hacking.data.activeEffects.some(
                  (e) =>
                    (e.location === null || e.location === (clock.location ?? null)) &&
                    e.category !== "ultimate",
                );
          if (!anyFoothold) {
            weaponAdvisories.push(
              `「${mentionedProgram.name}」上传前需要目标的实际破冰立足点；当前状态未确认这一目标已有立足点。本轮若玩家明确要求先破冰再上传，按实际先后与目标防线裁决；这项前置不等于整轮必定失败，也不代表已经破冰成功。`,
            );
          }
        }
      }
    }

    const thermalLevel = thermalLevelOf(
      effectiveHeatAt(hacking.data.thermal, world.time, {
        hasRecovery: deckInfo?.traits.includes("recovery") ?? false,
        inDiveChair: hacking.data.dive !== null,
      }),
    );

    const defenses = [
      targetSelfIce ? "目标自我 ICE" : undefined,
      targetSurgeShielded ? "目标抗电涌屏蔽" : undefined,
      targetThermalShielded ? "目标散热/防火屏蔽" : undefined,
      targetHighTierChrome ? "目标高阶战斗义体" : undefined,
      enemyNetrunnerPresent ? "现场存在网络黑客" : undefined,
      hardenedIce ? "已知防线存在硬化黑冰" : undefined,
      hardenedFaction ? `所属势力 ${hardenedFaction}` : undefined,
    ].filter(Boolean);
    if (defenses.length > 0)
      weaponAdvisories.push(
        `已知网络防线：${defenses.join("、")}；接通路径后仍须实际处理相应防线与反制，物理直插不自动消除它们。`,
      );
    if (hasCyberdeck)
      weaponAdvisories.push(
        `接入仓现状：${playerDeckTier ?? "未分档"}；当前热负荷 ${thermalLevel}。连续上传与强行超载按实际程序负荷结算，不因有仓而保证上传成功。`,
      );
    // 展示层只对可直接核对的硬件事实给硬阻断；路径、接线与同轮破冰由语义预检及实际事件核对。
    if (!hasCyberdeck || targetUnchromed || missingProgramName)
      hackCheck = {
        vector: "wireless",
        hasCyberdeck,
        ...(targetUnchromed ? { targetUnchromed: true } : {}),
        ...(missingProgramName ? { missingProgramName } : {}),
      };
  }

  const result = evaluatePhysicsBoundaries({
    currentEddies: economy.eddies,
    ...(districtId && loadout
      ? {
          securityCheck: {
            districtId,
            weaponConcealment: loadout.concealment,
            ...(districtLaw ? { districtLaw } : {}),
            ...(inSafehouse ? { inSafehouse: true } : {}),
            ...(HIGH_END_VENUE.test(inputText) &&
            /高端|高档|毫米波|武器安检/.test(place?.note ?? "")
              ? { enteringHighEndVenue: true }
              : {}),
          },
        }
      : {}),
    ...(hackCheck ? { hackCheck } : {}),
    ...(weaponAdvisories.length > 0 ? { weaponAdvisories } : {}),
  });

  if (result.directives.length === 0) return undefined;
  return result.directives.map((d) => `- ${d}`).join("\n");
}

/** 上一轮之后玩家通过界面直接完成的世界内操作（如商店买卖、义体安装、穿脱装备等），供判断/正文/抽取共用 */
export function uiActionsSection(
  records: readonly LogRecord[],
  stage: SectionStage,
): string | undefined {
  const actions = pendingUiActions(records);
  if (actions.length === 0) return undefined;
  const lines = actions.map((a) => `- ${a.summary}`).join("\n");
  if (stage === "extract") {
    return `【上一轮之后已在界面完成并结算的操作（严禁重复记账）】\n以下操作在玩家发本轮消息前已经通过界面直接扣款、交付或改好状态并写入【当前状态】，本轮正文只是把它们自然写进故事里。绝不要为以下事项再发 trade、item、money、cyberware、gunsmith、jobAccept、vehicle、safehouse、heal、suppressant 等重复指令（但若因刚叠装高压义体等在正文实际引发了新的神经排异症状，humanity affect 仍需照实记账）：\n${lines}`;
  }
  if (stage === "judge") {
    return `【上一轮之后玩家刚刚在界面完成的操作（已实际生效）】\n以下事在玩家输入本轮行动之前已经完成并结算，相关物品、义体、资金与状态都已更新到【当前状态】；不要把这些已完成的操作再次当成本轮新的购买意图（buy）：\n${lines}`;
  }
  return `【上一轮之后玩家刚刚在界面完成的操作（必须写进本轮正文）】\n在发本轮行动前，玩家刚在界面上完成了以下操作（钱、货、装备、义体与状态已由代码实际结算完毕）。请在写本轮正文时把这些刚发生的举动顺理成章、具体自然地写进开头或行文里（例如刚在柜台买下某物收进包里、刚装好义体、刚换上衣服等，不要跳过去不提，也不要用“界面/系统”等出戏词；如果刚叠装了高负荷义体且【当前状态】已进入高压重改或极限超载，同时如实写出刚下手术台时的神经排异与负荷反应）：\n${lines}`;
}

/** 按阶段拼局面：状态、阶段可见的情境节、商品报价、场景记忆、物理约束、原剧时间线与开场 */
export function situation(
  world: WorldState,
  records: readonly LogRecord[],
  view: PlayerView,
  plan: NarratorPlan,
  extras: PromptExtras,
  stage: SectionStage = "narrate",
  npcMentionText?: string,
): string[] {
  const input = plan.kind === "action" ? { text: plan.input.text } : { text: "" };
  const parts = [
    `【当前状态】\n${stateSummary(world, records, extras.data)}`,
    ...registry.sections({ world, data: extras.data, input, stage, npcMentionText }),
  ];
  const uiActions = plan.input.mode === "ooc" ? undefined : uiActionsSection(records, stage);
  if (uiActions) parts.push(uiActions);
  const sceneMemory = sceneMemorySection(world, input.text);
  const market = merchantContext(view, input.text);
  if (market) parts.push(market);
  if (sceneMemory) parts.push(sceneMemory);
  // 物理与安防约束给判断和正文落地；抽取以【本轮已定的事】与定稿正文为准，不重复带长段武器战术建议
  if (stage !== "extract") {
    const physics = physicsSection(world, extras.data, input.text);
    if (physics) parts.push(`【物理与安防现状】\n${physics}`);
  }
  // 2077 世界时间线是背景创作参考，只在写正文阶段按城区与输入相关性提供；判断步专注物理/社会裁决，抽取步只认定稿正文
  if (stage === "narrate") {
    const clock = WorldClockStateSchema.parse(stateOf(world, "world"));
    const hereDistrict = clock.location
      ? locationCatalog(withSavedPlaces(extras.data ?? {}, world)).get(clock.location)?.district
      : undefined;
    const canon = canonSection(
      extras.data,
      extras.startTime,
      world.time,
      [hereDistrict, input.text].filter(Boolean).join(" "),
    );
    if (canon) parts.push(`【2077 世界时间线】\n${canon}`);
  }
  if (stage !== "extract" && extras.opening && view.totalTurns === 0)
    parts.push(`【开场】\n${extras.opening}`);
  return parts;
}

/** 开了斯安威斯坦时的说明；没开或开不了时为 undefined */
export function boostNote(
  view: PlayerView,
  plan: NarratorPlan,
  stage: "judge" | "narrate",
): string | undefined {
  if (plan.input.sandevistan !== true || !view.sandevistan) return undefined;
  const { name } = view.sandevistan;
  const load = cyberwareLoadProfile(
    view.cyberware
      .filter((c) => !c.broken)
      .map((c) => ({
        id: c.id,
        name: c.name,
        slot: c.slot,
        category: c.category,
        humanityCost: c.humanityCost,
        iconic: c.iconic,
        armor: c.armor,
        accelerator: c.accelerator,
        ...(c.armSide ? { armSide: c.armSide } : {}),
        ...(c.defaultArmSide ? { defaultArmSide: c.defaultArmSide } : {}),
        ...(c.capacityBonus !== undefined ? { capacityBonus: c.capacityBonus } : {}),
        ...(c.safeLineBonus !== undefined ? { safeLineBonus: c.safeLineBonus } : {}),
        ...(c.chassisProfile ? { chassisProfile: c.chassisProfile } : {}),
        ...(c.deckProfile ? { deckProfile: c.deckProfile } : {}),
        ...(c.deckTraits ? { deckTraits: c.deckTraits } : {}),
        ...(c.exclusiveGroup ? { exclusiveGroup: c.exclusiveGroup } : {}),
      })),
  );
  const loadWarn =
    load.tier === "extreme"
      ? `当前全身神经承载已处于「极限红线」（${load.activeLoadScore}/${load.hardCap}）${view.humanity.suppressed ? "，虽有压制剂暂时兜底但脊柱与中枢仍在硬抗高压" : "且未在压制剂药效内"}，强开加速极易直接触发鼻血、耳鸣色散、脊柱过热剧痛或赛博精神病前兆。`
      : load.overloaded || load.tier === "heavy" || load.dualCore
        ? `当前神经承载处于「${load.label}」（${load.activeLoadScore}/${load.hardCap}）${load.dualCore ? "（双中枢并行）" : ""}，连续开启或同步并发其他高压硬件易起神经排异与感官失真。`
        : "";
  return `【斯安威斯坦时刻】\n玩家要求开启${name}。根据实际距离、身体动作、设备状态和对手反应判断能完成什么，不设固定动作格；快速破解的上传、装填和物体运动各有实际耗时。${loadWarn}${stage === "narrate" ? "写出加速感知和动作的可见结果；高压/极限负荷下出现的过热、鼻血、感官色散或神经症状如实写出并由后续记账，不按固定次数抽象扣点。" : "在 ruling 中说明具体可行条件、阻碍以及高负荷反噬，不替玩家追加动作。"}`;
}

const NARRATIVE_VEHICLE =
  /开车|骑车|取车|叫车|呼叫.*车|把车|停在|车门|方向盘|副驾|后备箱|驶向|驶出|开回|开去|摩托|座驾/;
const NARRATIVE_NEURAL_SYMPTOM =
  /过载|耳鸣|幻听|幻觉|失控|排异|解离|神经|崩溃|鼻血|色散|重影|抽搐|震颤|灼痛|脊柱发烫|记忆空白|赛博精神病/;
const NARRATIVE_SHARD =
  /芯片|资料|档案|卷轴|协议|破译|解密|加密|读写器|查毒|信用芯片|黑冰|病毒|插槽|颈后|日记|录音|邮件/;

/** 计算玩家当前完好义体的纯事实神经负荷（供各阶段规则模块联动使用） */
function playerChromeLoad(world: WorldState, data: Readonly<Record<string, unknown>> | undefined) {
  const cyber = CyberwareStateSchema.safeParse(stateOf(world, "cyberware") ?? {});
  if (!cyber.success || cyber.data.installed.length === 0) return null;
  const health = HealthStateSchema.safeParse(stateOf(world, "health") ?? {});
  const broken = new Set(health.success ? health.data.brokenChrome : []);
  const catalog = cyberwareCatalog(data ?? {});
  const probes = cyber.data.installed
    .filter((c) => !broken.has(c.id))
    .flatMap((c) => {
      const def = catalog.get(c.id);
      if (!def) return [];
      return [
        {
          id: def.id,
          name: def.name,
          slot: def.slot,
          humanityCost: def.humanityCost,
          iconic: def.iconic,
          armor: def.armor,
          accelerator: def.accelerator,
          ...(c.armSide ? { armSide: c.armSide } : {}),
          ...(def.defaultArmSide ? { defaultArmSide: def.defaultArmSide } : {}),
          ...(def.capacityBonus !== undefined ? { capacityBonus: def.capacityBonus } : {}),
          ...(def.safeLineBonus !== undefined ? { safeLineBonus: def.safeLineBonus } : {}),
          ...(def.chassisProfile ? { chassisProfile: def.chassisProfile } : {}),
          ...(def.category ? { category: def.category } : {}),
          ...(def.deckProfile ? { deckProfile: def.deckProfile } : {}),
          ...(def.deckTraits ? { deckTraits: def.deckTraits } : {}),
          ...(def.exclusiveGroup ? { exclusiveGroup: def.exclusiveGroup } : {}),
        },
      ];
    });
  return cyberwareLoadProfile(probes);
}

/** 判断/写正文/抽取三步共用的模块激活：在单切片规则之外，补齐跨系统联动（正文开战、义体高负荷与神经症状、黑客攻防、载具移动）。 */
export function stageModules(
  world: WorldState,
  input: TurnInput,
  extras: PromptExtras,
  narrative?: string,
): readonly RuleModule[] {
  const base = registry.activeRules(world, input);
  if (input.mode === "ooc") return base;
  const extraIds = new Set<string>();
  if (
    !base.some((m) => m.id === "combat") &&
    narrative !== undefined &&
    mentionsCombat(narrative)
  ) {
    extraIds.add("combat");
  }
  if (!base.some((m) => m.id === "hacking")) {
    const hasCounterHack =
      extras.decided?.some((line) => line.startsWith("【敌方黑客反制】")) ?? false;
    const narrativeHack = narrative !== undefined && mentionsHacking(narrative);
    if (hasCounterHack || narrativeHack) extraIds.add("hacking");
  }
  if (!base.some((m) => m.id === "travel")) {
    const travelSlice = stateOf(world, "travel") as
      | { vehicles?: readonly { abandoned?: boolean }[] }
      | undefined;
    const hasActiveVehicle = (travelSlice?.vehicles ?? []).some((v) => !v.abandoned);
    if (narrative !== undefined && (NARRATIVE_VEHICLE.test(narrative) || hasActiveVehicle)) {
      extraIds.add("travel");
    }
  }
  if (!base.some((m) => m.id === "shards")) {
    const inv = InventoryStateSchema.safeParse(stateOf(world, "inventory") ?? {});
    const catalog = extras.data?.items ? itemCatalog(extras.data) : undefined;
    const carriesChip =
      inv.success &&
      Object.keys(inv.data.backpack).some((id) => {
        const obj = inv.data.objects[id];
        if (obj && obj.holder !== "player") return false;
        const def = obj?.definition ?? catalog?.get(id);
        return Boolean(def?.chipContentId) || id === "chip-reader-writer" || id === "blank-shard";
      });
    if (carriesChip || (narrative !== undefined && NARRATIVE_SHARD.test(narrative))) {
      extraIds.add("shards");
    }
  }
  if (!base.some((m) => m.id === "cyberpsychosis")) {
    const load = playerChromeLoad(world, extras.data);
    const highLoad =
      load !== null &&
      (load.tier === "heavy" || load.tier === "extreme" || load.dualCore || load.fullBorg);
    const cyber = CyberwareStateSchema.safeParse(stateOf(world, "cyberware") ?? {});
    const recentBoost =
      input.sandevistan === true ||
      (cyber.success && cyber.data.boost !== null && world.time - cyber.data.boost.lastAt <= 60);
    const health = HealthStateSchema.safeParse(stateOf(world, "health") ?? {});
    const severeInjury =
      health.success &&
      (health.data.condition !== "up" ||
        health.data.injuries.some((inj) => inj.tier === "heavy" || inj.tier === "lethal") ||
        health.data.lostLimbs.length > 0);
    const combat = CombatStateSchema.safeParse(stateOf(world, "combat") ?? {});
    const inCombat = combat.success && combat.data.active !== null;
    const narrativeSymptom = narrative !== undefined && NARRATIVE_NEURAL_SYMPTOM.test(narrative);
    if (
      highLoad ||
      narrativeSymptom ||
      (recentBoost && (inCombat || severeInjury)) ||
      (load !== null && load.tier === "standard" && severeInjury && inCombat)
    ) {
      extraIds.add("cyberpsychosis");
    }
  }
  if (extraIds.size === 0) return base;
  return registry.rules.filter((m) => extraIds.has(m.id) || base.includes(m));
}
