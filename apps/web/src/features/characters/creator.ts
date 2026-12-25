import {
  type Board,
  type BoardModule,
  BoardModuleSchema,
  BoardSchema,
  boardIssues,
  type CharacterCard,
  CharacterCardSchema,
  CUSTOM_NPCS_MAX,
  customCyberwareDefs,
  cyberwareRules,
  inventoryRules,
  type Loadout,
  loadoutText,
  NPC_OVERRIDES_MAX,
  npcRules,
  PAST_MAX,
  ProseBlockSchema,
  pickLoadouts,
  pickStartLocation,
  resolveStartEddies,
  SKILL_MAX,
  type StartCyberware,
  StartCyberwareSchema,
  type WorkshopPack,
  WorkshopPackSchema,
} from "@cp/core";
import type { BoardData } from "../../api/client";
import { registerCustomCyberwareArt, registerCustomItemArt } from "../story/art";

/**
 * 2077 赛博档案工作台核心纯逻辑 + 创意工坊底座（Workshop-Ready Foundation）
 * 取消死板部位格数上限与抽象耐受分，仅按物理互斥组约束。
 */

/** 创建空白角色主板 */
export function emptyBoard(): Board {
  return BoardSchema.parse({});
}

/** 建档时 pickLoadouts 会给这张卡发哪几套行装（和服务端同一个函数、同一张表，建卡界面看到的就是开局拿到的） */
export function pickedLoadouts(card: CharacterCard, data?: Pick<BoardData, "loadouts">): Loadout[] {
  const table = data?.loadouts ?? [];
  if (table.length === 0) return [];
  const ids = pickLoadouts(loadoutText(card), table, "street-kid");
  return ids.flatMap((id) => table.find((l) => l.id === id) ?? []);
}

// ———— 出身分类、默认行装与自带免费义体计算 ————

export type OriginEcosystem = "corpo" | "street" | "net" | "badlands" | "custom";

export const ORIGIN_ECOSYSTEM_LABELS: Readonly<Record<OriginEcosystem, string>> = {
  corpo: "巨企与体制",
  street: "街头与暗巷",
  net: "佣兵与潜网",
  badlands: "恶土与荒原",
  custom: "自定义与模组",
};

export function originEcosystem(m: BoardModule): OriginEcosystem {
  if (m.custom) return "custom";
  if (m.tags.includes("恶土") || m.tags.includes("走私") || m.id === "nomad") return "badlands";
  if (m.tags.includes("潜网") || m.tags.includes("黑客") || m.tags.includes("佣兵")) return "net";
  if (
    m.tags.includes("巨企") ||
    m.tags.includes("公司") ||
    m.tags.includes("警察") ||
    m.id === "corpo"
  ) {
    return "corpo";
  }
  return "street";
}

export type PastTheme = "all" | "street" | "corpo" | "badlands" | "net" | "custom";

export const PAST_THEME_LABELS: Readonly<Record<PastTheme, string>> = {
  all: "全部履历",
  street: "街头风波",
  corpo: "巨企暗战",
  badlands: "荒原旧事",
  net: "潜网异闻",
  custom: "自定义与模组",
};

export function pastTheme(m: BoardModule): Exclude<PastTheme, "all"> {
  if (m.custom) return "custom";
  if (m.tags.includes("恶土") || m.tags.includes("走私")) return "badlands";
  if (m.tags.includes("潜网") || m.tags.includes("黑客")) return "net";
  if (m.tags.includes("巨企") || m.tags.includes("公司")) return "corpo";
  return "street";
}

export type TraitFilter = "all" | "innate" | "craft" | "past" | "custom";

export const TRAIT_FILTER_LABELS: Readonly<Record<TraitFilter, string>> = {
  all: "全部特质",
  innate: "性格禀赋",
  craft: "实战专长",
  past: "过往履历",
  custom: "自定义与模组",
};

export function traitCategory(m: BoardModule): Exclude<TraitFilter, "all"> {
  if (m.custom) return "custom";
  if (m.slot === "past") return "past";
  if (m.tags.includes("禀赋")) return "innate";
  return "craft";
}

export type SkillDomain = "all" | "innate" | "combat" | "tech" | "social" | "custom";

export const SKILL_DOMAIN_LABELS: Readonly<Record<SkillDomain, string>> = {
  all: "全部特质",
  innate: "性格禀赋",
  combat: "战斗技法",
  tech: "潜入与技术",
  social: "交涉与生存",
  custom: "自定义与模组",
};

/** 细分核心特质所在领域，便于角色创建时按流派快速挑选 */
export function skillDomain(m: BoardModule): Exclude<SkillDomain, "all"> {
  if (m.custom) return "custom";
  if (m.tags.includes("禀赋")) return "innate";
  if (
    m.tags.includes("战斗") ||
    m.tags.includes("枪") ||
    m.tags.includes("近战") ||
    m.tags.includes("格斗")
  ) {
    return "combat";
  }
  if (m.tags.includes("潜入") || m.tags.includes("技术") || m.tags.includes("黑客")) {
    return "tech";
  }
  return "social";
}

/** 随机补满：从特质库里（只抽禀赋和专长，不抽履历）随机补到 target 项 */
export function rollTraits(
  board: Board,
  modules: readonly BoardModule[],
  random: () => number,
  target = 3,
): Board {
  const taken = new Set([...board.pasts, ...board.skills].map((m) => m.id));
  const pool = modules.filter((m) => m.slot === "skill" && !m.custom && !taken.has(m.id));
  const skills = [...board.skills];
  while (skills.length < Math.min(target, SKILL_MAX) && pool.length > 0) {
    const [picked] = pool.splice(Math.floor(random() * pool.length), 1);
    if (picked) skills.push(picked);
  }
  return { ...board, skills };
}

/** 随机补满：从过往履历库里随机补到 target 项 */
export function rollPasts(
  board: Board,
  modules: readonly BoardModule[],
  random: () => number,
  target = 2,
): Board {
  const taken = new Set(board.pasts.map((m) => m.id));
  const pool = modules.filter((m) => m.slot === "past" && !m.custom && !taken.has(m.id));
  const pasts = [...board.pasts];
  while (pasts.length < Math.min(target, PAST_MAX) && pool.length > 0) {
    const [picked] = pool.splice(Math.floor(random() * pool.length), 1);
    if (picked) pasts.push(picked);
  }
  return { ...board, pasts };
}

/** 预览某一项出身自带的开局资金、默认出生点与标配清单（用于出身卡片直显） */
export function originPreview(
  origin: BoardModule,
  data?: Pick<BoardData, "loadouts" | "names">,
): {
  readonly eddies: number;
  readonly locationId: string;
  readonly extras: readonly string[];
} {
  const table = data?.loadouts ?? [];
  const sampleCard = {
    origin: origin.label,
    board: BoardSchema.parse({ origin }),
  } as unknown as CharacterCard;
  const picked = pickedLoadouts(sampleCard, { loadouts: table });
  const eddies = picked.reduce((sum, l) => sum + (l.eddies ?? 0), 0);
  const locationId = pickStartLocation(loadoutText(sampleCard), table, "megabuilding-h10");
  const extras: string[] = [];
  const primaryWeapon = picked.flatMap((l) => l.gear).find((g) => g.slot === 1);
  if (primaryWeapon) {
    const wName = data?.names?.[primaryWeapon.id];
    if (wName) extras.push(wName);
  }
  const hasDeck = picked.some((l) => (l.cyberware ?? []).includes("militech-paraline"));
  const hasVehicle = picked.some((l) => (l.vehicles ?? []).length > 0);
  if (hasDeck) extras.push("自带接入仓");
  if (hasVehicle) extras.push("自带载具");
  return { eddies, locationId, extras };
}

export interface DefaultLoadoutSummary {
  readonly baseEddies: number;
  readonly finalEddies: number;
  readonly gearNames: readonly string[];
  readonly freeVehicleIds: readonly string[];
  readonly freeVehicleNames: readonly string[];
  readonly labels: readonly string[];
}

/** 按出身与行装表返回该角色的自由沙盘默认出生点锚点 id */
export function defaultStartLocationFor(
  card: CharacterCard,
  data?: Pick<BoardData, "loadouts">,
  fallback = "megabuilding-h10",
): string {
  return pickStartLocation(loadoutText(card), data?.loadouts ?? [], fallback);
}

/** 切换出身时清理已被新出身免费附带的武器与载具，避免重复配置 */
export function pruneKitForOrigin(
  card: CharacterCard,
  nextBoard: Board,
  data?: Pick<BoardData, "loadouts">,
): Board {
  const picked = pickedLoadouts({ ...card, board: nextBoard }, data);
  if (picked.length === 0) return nextBoard;
  const freeGear = new Set(picked.flatMap((l) => l.gear.map((g) => g.id)));
  const freeVehicles = new Set(picked.flatMap((l) => l.vehicles ?? []));
  const nextWeapons = nextBoard.kit.weapons.filter((id) => !freeGear.has(id));
  const nextVehicle =
    nextBoard.kit.vehicle && freeVehicles.has(nextBoard.kit.vehicle) ? null : nextBoard.kit.vehicle;
  if (
    nextWeapons.length === nextBoard.kit.weapons.length &&
    nextVehicle === nextBoard.kit.vehicle
  ) {
    return nextBoard;
  }
  return {
    ...nextBoard,
    kit: { ...nextBoard.kit, weapons: nextWeapons, vehicle: nextVehicle },
  };
}

/** 展示出身自带的开局默认行装（和建档时实际发的同一份） */
export function originDefaultLoadout(
  card: CharacterCard,
  data?: Pick<BoardData, "loadouts" | "names" | "cyberware">,
): DefaultLoadoutSummary {
  const picked = pickedLoadouts(card, data);
  const name = (id: string) => data?.names?.[id] ?? id;
  const baseEddies = picked.reduce((sum, l) => sum + (l.eddies ?? 0), 0);
  const finalEddies = resolveStartEddies(baseEddies, card.board?.kit);
  const vehicles = [...new Set(picked.flatMap((l) => l.vehicles ?? []))];
  const seenGear = new Set<string>();
  const gearNames = picked.flatMap((l) =>
    l.gear.flatMap((g) => {
      if (seenGear.has(g.id)) return [];
      seenGear.add(g.id);
      return [name(g.id)];
    }),
  );
  return {
    baseEddies,
    finalEddies,
    gearNames,
    freeVehicleIds: vehicles,
    freeVehicleNames: vehicles.map(name),
    labels: picked.map((l) => l.label),
  };
}

export interface InherentCyberwareItem {
  readonly id: string;
  readonly name: string;
  readonly slot: string;
  readonly humanityCost: number;
  readonly source: string;
  /** 玩家在同一部位装满了自选义体：开局时自带件会被换下，不占人性 */
  readonly replaced: boolean;
}

/**
 * 出身与黑客履历自带的免费义体（来自开局行装表，如岐路司义眼 Mk.1、军用科技平行线接入仓）：
 * 自动显示在中央 CyberDoll 上，仅当与玩家自选义体发生物理互斥冲突时被顶替
 */
export function inherentCyberware(
  card: CharacterCard,
  data?: Pick<BoardData, "cyberware" | "loadouts" | "names">,
): InherentCyberwareItem[] {
  const board = card.board;
  if (!board?.origin) return [];
  const chosenIds = new Set(board.cyberware.map((c) => c.id));
  const defOf = (id: string) => data?.cyberware.find((c) => c.id === id);
  const chosenProbes: cyberwareRules.ExclusiveProbe[] = board.cyberware.flatMap((c) => {
    const def = defOf(c.id);
    const slot = (def?.slot ?? c.slot) as cyberwareRules.CyberwareSlot | undefined;
    if (!slot) return [];
    return [
      {
        id: c.id,
        name: c.name,
        slot,
        ...(def?.category || c.category ? { category: def?.category ?? c.category } : {}),
        ...(c.armSide ? { armSide: c.armSide } : {}),
        ...(def?.armor || c.armor ? { armor: true } : {}),
        ...(def?.accelerator || c.accelerator ? { accelerator: true } : {}),
        ...(def?.deckProfile || c.deckProfile
          ? { deckProfile: def?.deckProfile ?? c.deckProfile }
          : {}),
        ...(def?.deckTraits ? { deckTraits: def.deckTraits } : {}),
        ...(def?.exclusiveGroup || c.exclusiveGroup
          ? { exclusiveGroup: def?.exclusiveGroup ?? c.exclusiveGroup }
          : {}),
      },
    ];
  });
  const out: InherentCyberwareItem[] = [];
  for (const loadout of pickedLoadouts(card, data)) {
    for (const id of loadout.cyberware ?? []) {
      const def = defOf(id);
      if (!def || chosenIds.has(id) || out.some((o) => o.id === id)) continue;
      const probe: cyberwareRules.ExclusiveProbe = {
        id: def.id,
        name: def.name,
        slot: def.slot as cyberwareRules.CyberwareSlot,
        ...(def.category ? { category: def.category } : {}),
        ...(def.armor ? { armor: true } : {}),
        ...(def.accelerator ? { accelerator: true } : {}),
        ...(def.deckProfile ? { deckProfile: def.deckProfile } : {}),
        ...(def.deckTraits ? { deckTraits: def.deckTraits } : {}),
        ...(def.exclusiveGroup ? { exclusiveGroup: def.exclusiveGroup } : {}),
      };
      const replaced = !cyberwareRules.cyberwareConflicts(probe, chosenProbes).ok;
      out.push({
        id,
        name: data?.names?.[id] ?? def.name,
        slot: def.slot,
        humanityCost: def.humanityCost,
        source: `${loadout.label}标配`,
        replaced,
      });
    }
  }
  return out;
}

export interface BoardRigSummary {
  readonly rig: cyberwareRules.BodyRig;
  readonly telemetry: ReturnType<typeof cyberwareRules.rigTelemetrySummary>;
  readonly models: ReadonlyMap<string, cyberwareRules.ModelLookup>;
  readonly chassisLabel: string;
  readonly hasFbc: boolean;
  readonly onlineDraw: number;
  readonly maxPower: number;
  readonly offlineCount: number;
  readonly hazardCount: number;
  readonly criticalCount: number;
  readonly tone: "ok" | "warn" | "bad";
  readonly label: string;
  readonly summary: string;
}

/** 汇总角色当前已装配义体（含未被顶替的出身标配）的 BodyRig 挂点供电与物理隐患摘要 */
export function boardRigSummary(
  card: CharacterCard,
  data?: Pick<BoardData, "cyberware" | "loadouts" | "names">,
): BoardRigSummary {
  const board = card.board;
  const defOf = (id: string) => data?.cyberware.find((c) => c.id === id);
  const catalog = new Map<string, cyberwareRules.CyberwareDef>();
  const models = new Map<string, cyberwareRules.ModelLookup>();
  const installed: Array<{
    readonly id: string;
    readonly slot: cyberwareRules.CyberwareSlot;
    readonly armSide?: cyberwareRules.ArmSide | undefined;
    readonly nodeId?: string | undefined;
    readonly mountId?: string | undefined;
  }> = [];
  let fullBorgName: string | null = null;

  const register = (entry: {
    id: string;
    name: string;
    slot: cyberwareRules.CyberwareSlot;
    armSide?: cyberwareRules.ArmSide | undefined;
    nodeId?: string | undefined;
    mountId?: string | undefined;
    def?: BoardData["cyberware"][number] | undefined;
    raw?: {
      category?: cyberwareRules.CyberwareCategoryId | undefined;
      grade?: cyberwareRules.CyberwareGrade | undefined;
      archetypeId?: string | undefined;
      mountId?: string | undefined;
      allowedNodes?: readonly string[] | undefined;
      powerDraw?: 0 | 1 | 2 | 3 | undefined;
      volumeCost?: number | undefined;
      armor?: boolean | undefined;
      chassisProfile?: cyberwareRules.ChassisProfile | undefined;
      exclusiveGroup?: cyberwareRules.ExclusiveGroup | undefined;
      ability?: string | undefined;
    };
  }) => {
    const def = entry.def;
    const category = def?.category ?? entry.raw?.category;
    const exclusiveGroup = def?.exclusiveGroup ?? entry.raw?.exclusiveGroup;
    const probe: cyberwareRules.ExclusiveProbe = {
      id: entry.id,
      name: entry.name,
      slot: entry.slot,
      ...(category ? { category } : {}),
      ...(exclusiveGroup ? { exclusiveGroup } : {}),
      ...(entry.armSide ? { armSide: entry.armSide } : {}),
    };
    if (cyberwareRules.cyberwareExclusiveGroup(probe) === "fullBorg") {
      fullBorgName = entry.name;
    }
    const cwDef: cyberwareRules.CyberwareDef = {
      id: entry.id,
      name: entry.name,
      slot: entry.slot,
      rarity: "common",
      iconic: false,
      accelerator: Boolean(def?.accelerator),
      armor: Boolean(def?.armor ?? entry.raw?.armor),
      price: 0,
      ability: def?.ability ?? entry.raw?.ability ?? "",
      humanityCost: 0,
      ...(category ? { category } : {}),
      ...((def?.grade ?? entry.raw?.grade) ? { grade: def?.grade ?? entry.raw?.grade } : {}),
      ...((def?.archetypeId ?? entry.raw?.archetypeId)
        ? { archetypeId: def?.archetypeId ?? entry.raw?.archetypeId }
        : {}),
      ...((def?.mountId ?? entry.raw?.mountId)
        ? { mountId: def?.mountId ?? entry.raw?.mountId }
        : {}),
      ...((def?.allowedNodes ?? entry.raw?.allowedNodes)?.length
        ? { allowedNodes: [...(def?.allowedNodes ?? entry.raw?.allowedNodes ?? [])] }
        : {}),
      ...(def?.powerDraw !== undefined
        ? { powerDraw: def.powerDraw }
        : entry.raw?.powerDraw !== undefined
          ? { powerDraw: entry.raw.powerDraw }
          : {}),
      ...(def?.volumeCost !== undefined
        ? { volumeCost: def.volumeCost }
        : entry.raw?.volumeCost !== undefined
          ? { volumeCost: entry.raw.volumeCost }
          : {}),
      ...(exclusiveGroup ? { exclusiveGroup } : {}),
    };
    catalog.set(entry.id, cwDef);
    models.set(entry.id, {
      id: cwDef.id,
      name: cwDef.name,
      ability: cwDef.ability,
      grade: cyberwareRules.resolveCyberwareGrade(cwDef),
      archetypeId: cyberwareRules.resolveArchetypeId(cwDef),
      armor: cwDef.armor,
    });
    installed.push({
      id: entry.id,
      slot: entry.slot,
      ...(entry.armSide ? { armSide: entry.armSide } : {}),
      ...(entry.nodeId ? { nodeId: entry.nodeId } : {}),
      ...(entry.mountId ? { mountId: entry.mountId } : {}),
    });
  };

  for (const c of board?.cyberware ?? []) {
    const def = defOf(c.id);
    const slot = (def?.slot ?? c.slot) as cyberwareRules.CyberwareSlot | undefined;
    if (!slot) continue;
    register({
      id: c.id,
      name: c.name,
      slot,
      armSide: c.armSide,
      nodeId: c.nodeId,
      mountId: c.mountId,
      def,
      raw: c,
    });
  }
  for (const item of inherentCyberware(card, data)) {
    if (item.replaced) continue;
    const def = defOf(item.id);
    register({
      id: item.id,
      name: item.name,
      slot: item.slot as cyberwareRules.CyberwareSlot,
      def,
    });
  }

  const rig = cyberwareRules.buildRigFromInstalled(installed, catalog);
  const telemetry = cyberwareRules.rigTelemetrySummary(rig, models);
  const { onlineDraw, maxPower, offlineCount } = telemetry.power;
  const criticalCount = telemetry.hazards.filter((h) => h.severity === "critical").length;
  const hazardCount = telemetry.hazards.length;
  const hasFbc = rig.chassisType !== "human" || fullBorgName !== null;
  const chassisLabel = fullBorgName ?? cyberwareRules.CHASSIS_TYPE_LABELS[rig.chassisType];
  const tone: "ok" | "warn" | "bad" =
    criticalCount > 0 ? "bad" : hazardCount > 0 || offlineCount > 0 ? "warn" : "ok";
  const label =
    installed.length === 0
      ? "原生肉身"
      : criticalCount > 0
        ? `⚡${onlineDraw}/${maxPower} · ${criticalCount} 隐患`
        : offlineCount > 0
          ? `⚡${onlineDraw}/${maxPower} · ${offlineCount} 休眠`
          : `⚡${onlineDraw}/${maxPower} · 稳态`;
  const summary =
    installed.length === 0
      ? "纯原生肉身，未安装额外义体。"
      : criticalCount > 0
        ? `${telemetry.hazards.find((h) => h.severity === "critical")?.title ?? "存在结构承重隐患"}——实战重发力易伤接口，可在诊所补装锚点消除。`
        : offlineCount > 0
          ? `供电已满（${onlineDraw}/${maxPower}），${offlineCount} 件义体开局将待机休眠，可随时切换配电方案或加装储能电池。`
          : `供电充裕（${onlineDraw}/${maxPower}），各解剖挂点力学与供电运行平稳。`;

  return {
    rig,
    telemetry,
    models,
    chassisLabel,
    hasFbc,
    onlineDraw,
    maxPower,
    offlineCount,
    hazardCount,
    criticalCount,
    tone,
    label,
    summary,
  };
}

// ———— 创意工坊底座：本地自定义模块池 & 本地自创义体池 & 本地自创武器/物品池 & 目录合并管线 ————

const LOCAL_CUSTOM_MODULES_KEY = "cp.workshop.localModules";
export const LOCAL_MODULES_EVENT = "cp.workshop.localModules";
const LOCAL_CUSTOM_CYBERWARE_KEY = "cp.workshop.localCyberware";
export const LOCAL_CYBERWARE_EVENT = "cp.workshop.localCyberware";
const LOCAL_CUSTOM_ITEMS_KEY = "cp.workshop.localItems";
export const LOCAL_ITEMS_EVENT = "cp.workshop.localItems";

function emitLocalModulesEvent(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(LOCAL_MODULES_EVENT));
  }
}

function emitLocalCyberwareEvent(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(LOCAL_CYBERWARE_EVENT));
  }
}

function emitLocalItemsEvent(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(LOCAL_ITEMS_EVENT));
  }
}

export function loadLocalCustomItems(): inventoryRules.ItemDef[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(LOCAL_CUSTOM_ITEMS_KEY) ?? "[]");
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((item) => {
      const parsed = inventoryRules.ItemDefSchema.safeParse(item);
      if (!parsed.success) return [];
      registerCustomItemArt(parsed.data);
      return [parsed.data];
    });
  } catch {
    return [];
  }
}

export function saveLocalCustomItem(item: inventoryRules.ItemDef): inventoryRules.ItemDef[] {
  const existing = loadLocalCustomItems();
  const parsed = inventoryRules.ItemDefSchema.parse(item);
  registerCustomItemArt(parsed);
  const index = existing.findIndex((entry) => entry.id === parsed.id);
  const next =
    index >= 0
      ? existing.map((entry, i) => (i === index ? parsed : entry))
      : [parsed, ...existing].slice(0, 120);
  try {
    localStorage.setItem(LOCAL_CUSTOM_ITEMS_KEY, JSON.stringify(next));
    emitLocalItemsEvent();
  } catch {
    // 隐私模式或空间已满时忽略
  }
  return next;
}

/** 将整套服装作为一个本地库事务保存，避免成功半套、漏掉共享奖励定义。 */
export function saveLocalCustomItems(
  items: readonly inventoryRules.ItemDef[],
): inventoryRules.ItemDef[] {
  const parsed = items.map((item) => inventoryRules.ItemDefSchema.parse(item));
  const existing = loadLocalCustomItems();
  const replacedIds = new Set(parsed.map((item) => item.id));
  const next = [...parsed, ...existing.filter((item) => !replacedIds.has(item.id))].slice(0, 120);
  try {
    localStorage.setItem(LOCAL_CUSTOM_ITEMS_KEY, JSON.stringify(next));
  } catch (cause) {
    const message =
      cause instanceof Error && cause.name === "QuotaExceededError"
        ? "套装保存失败，浏览器本地存储空间不足，请释放空间后重试。"
        : "套装保存失败，请检查浏览器是否允许本站使用本地存储后重试。";
    throw new Error(message, { cause });
  }
  for (const item of parsed) registerCustomItemArt(item);
  emitLocalItemsEvent();
  return next;
}

export function removeLocalCustomItem(id: string): inventoryRules.ItemDef[] {
  const next = loadLocalCustomItems().filter((entry) => entry.id !== id);
  try {
    localStorage.setItem(LOCAL_CUSTOM_ITEMS_KEY, JSON.stringify(next));
    emitLocalItemsEvent();
  } catch {
    // ignore
  }
  return next;
}

export function loadLocalCustomCyberware(): StartCyberware[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(LOCAL_CUSTOM_CYBERWARE_KEY) ?? "[]");
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((item) => {
      const parsed = StartCyberwareSchema.safeParse(item);
      if (!parsed.success || !parsed.data.slot) return [];
      const resolved: StartCyberware = {
        ...parsed.data,
        custom: true,
        packId: parsed.data.packId ?? "local",
      };
      registerCustomCyberwareArt(resolved);
      return [resolved];
    });
  } catch {
    return [];
  }
}

export function saveLocalCustomCyberware(item: StartCyberware): StartCyberware[] {
  const existing = loadLocalCustomCyberware();
  const normalized: StartCyberware = {
    ...item,
    custom: true,
    packId: item.packId ?? "local",
  };
  registerCustomCyberwareArt(normalized);
  const index = existing.findIndex((c) => c.id === normalized.id);
  const next =
    index >= 0
      ? existing.map((c, i) => (i === index ? normalized : c))
      : [normalized, ...existing].slice(0, 100);
  try {
    localStorage.setItem(LOCAL_CUSTOM_CYBERWARE_KEY, JSON.stringify(next));
    emitLocalCyberwareEvent();
  } catch {
    // 隐私模式或空间已满时忽略
  }
  return next;
}

export function removeLocalCustomCyberware(id: string): StartCyberware[] {
  const next = loadLocalCustomCyberware().filter((c) => c.id !== id);
  try {
    localStorage.setItem(LOCAL_CUSTOM_CYBERWARE_KEY, JSON.stringify(next));
    emitLocalCyberwareEvent();
  } catch {
    // ignore
  }
  return next;
}

export function loadLocalCustomModules(): BoardModule[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(LOCAL_CUSTOM_MODULES_KEY) ?? "[]");
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((item) => {
      const parsed = BoardModuleSchema.safeParse(item);
      return parsed.success ? [{ ...parsed.data, custom: true }] : [];
    });
  } catch {
    return [];
  }
}

export function saveLocalCustomModule(module: BoardModule): BoardModule[] {
  const existing = loadLocalCustomModules();
  const normalized: BoardModule = {
    ...module,
    custom: true,
    packId: module.packId ?? "local",
  };
  const index = existing.findIndex((m) => m.id === normalized.id);
  const next =
    index >= 0
      ? existing.map((m, i) => (i === index ? normalized : m))
      : [normalized, ...existing].slice(0, 100);
  try {
    localStorage.setItem(LOCAL_CUSTOM_MODULES_KEY, JSON.stringify(next));
    emitLocalModulesEvent();
  } catch {
    // 隐私模式或空间已满时忽略
  }
  return next;
}

export function removeLocalCustomModule(id: string): BoardModule[] {
  const next = loadLocalCustomModules().filter((m) => m.id !== id);
  try {
    localStorage.setItem(LOCAL_CUSTOM_MODULES_KEY, JSON.stringify(next));
    emitLocalModulesEvent();
  } catch {
    // ignore
  }
  return next;
}

const LOCAL_CUSTOM_NPCS_KEY = "cp.workshop.localNpcs";
const LOCAL_NPC_OVERRIDES_KEY = "cp.workshop.localNpcOverrides";
const LOCAL_NPCS_EVENT = "cp:local-npcs-changed";

function emitLocalNpcsEvent(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(LOCAL_NPCS_EVENT));
  }
}

export function subscribeLocalCustomNpcs(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(LOCAL_NPCS_EVENT, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(LOCAL_NPCS_EVENT, listener);
    window.removeEventListener("storage", listener);
  };
}

const localNpcLibraryErrors = new Map<string, string>();

function readLocalNpcLibrary(key: string, label: string): npcRules.NpcCard[] {
  let raw: string | null;
  try {
    raw = localStorage.getItem(key);
  } catch (cause) {
    const error = new Error(`读取${label}失败，请检查浏览器是否允许本站使用本地存储。`, { cause });
    localNpcLibraryErrors.set(key, error.message);
    throw error;
  }
  if (raw === null || raw === "") {
    localNpcLibraryErrors.delete(key);
    return [];
  }

  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (cause) {
    const error = new Error(
      `${label}数据格式损坏，未加载任何人物；请先导出或修复原始数据后再保存。`,
      { cause },
    );
    localNpcLibraryErrors.set(key, error.message);
    throw error;
  }
  if (!Array.isArray(value)) {
    const error = new Error(`${label}数据不是人物卡列表，未覆盖原始数据。`);
    localNpcLibraryErrors.set(key, error.message);
    throw error;
  }
  const cards = value.map((entry, index) => {
    const parsed = npcRules.NpcCardSchema.safeParse(entry);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const error = new Error(
        `${label}第 ${index + 1} 张人物卡校验失败（${issue?.path.join(".") || "人物卡"}：${issue?.message ?? "格式错误"}），未覆盖原始数据。`,
      );
      localNpcLibraryErrors.set(key, error.message);
      throw error;
    }
    return parsed.data;
  });
  localNpcLibraryErrors.delete(key);
  return cards;
}

function loadLocalNpcLibrarySafely(key: string, label: string): npcRules.NpcCard[] {
  try {
    return readLocalNpcLibrary(key, label);
  } catch {
    return [];
  }
}

function writeLocalNpcLibrary(
  key: string,
  label: string,
  cards: readonly npcRules.NpcCard[],
): void {
  try {
    localStorage.setItem(key, JSON.stringify(cards));
  } catch (cause) {
    const quota = cause instanceof Error && cause.name === "QuotaExceededError";
    const error = new Error(
      quota
        ? `${label}保存失败：浏览器本地存储空间不足，原人物数据未更改。`
        : `${label}保存失败：浏览器未允许写入本地存储，原人物数据未更改。`,
      { cause },
    );
    localNpcLibraryErrors.set(key, error.message);
    throw error;
  }
  localNpcLibraryErrors.delete(key);
  emitLocalNpcsEvent();
}

export function getLocalNpcLibraryError(): string | null {
  const errors = [...localNpcLibraryErrors.values()];
  return errors.length > 0 ? errors.join(" ") : null;
}

export function loadLocalCustomNpcs(): npcRules.NpcCard[] {
  return loadLocalNpcLibrarySafely(LOCAL_CUSTOM_NPCS_KEY, "自建 NPC 人物库");
}

export function saveLocalCustomNpc(npc: npcRules.NpcCard): npcRules.NpcCard[] {
  const parsed = npcRules.NpcCardSchema.parse({ ...npc, canon: false });
  const existing = readLocalNpcLibrary(LOCAL_CUSTOM_NPCS_KEY, "自建 NPC 人物库").filter(
    (item) => item.id !== parsed.id,
  );
  const next = [parsed, ...existing].slice(0, CUSTOM_NPCS_MAX);
  writeLocalNpcLibrary(LOCAL_CUSTOM_NPCS_KEY, "自建 NPC 人物库", next);
  return next;
}

export function removeLocalCustomNpc(id: string): npcRules.NpcCard[] {
  const next = readLocalNpcLibrary(LOCAL_CUSTOM_NPCS_KEY, "自建 NPC 人物库").filter(
    (item) => item.id !== id,
  );
  writeLocalNpcLibrary(LOCAL_CUSTOM_NPCS_KEY, "自建 NPC 人物库", next);
  return next;
}

/** 本地持久化的原作/世界 NPC 改写档案（在角色档案库直接编辑原作 NPC 时保存，创建新存档或建档时自动生效） */
export function loadLocalNpcOverrides(): npcRules.NpcCard[] {
  return loadLocalNpcLibrarySafely(LOCAL_NPC_OVERRIDES_KEY, "原作人物覆写库");
}

export function saveLocalNpcOverride(npc: npcRules.NpcCard): npcRules.NpcCard[] {
  const parsed = npcRules.NpcCardSchema.parse(npc);
  const existing = readLocalNpcLibrary(LOCAL_NPC_OVERRIDES_KEY, "原作人物覆写库").filter(
    (item) => item.id !== parsed.id,
  );
  const next = [parsed, ...existing].slice(0, NPC_OVERRIDES_MAX);
  writeLocalNpcLibrary(LOCAL_NPC_OVERRIDES_KEY, "原作人物覆写库", next);
  return next;
}

export function removeLocalNpcOverride(id: string): npcRules.NpcCard[] {
  const next = readLocalNpcLibrary(LOCAL_NPC_OVERRIDES_KEY, "原作人物覆写库").filter(
    (item) => item.id !== id,
  );
  writeLocalNpcLibrary(LOCAL_NPC_OVERRIDES_KEY, "原作人物覆写库", next);
  return next;
}

/**
 * 把 NPC 卡身体引用到的本地自建武器/物品与义体定义嵌进卡面（body.itemDefs / body.cyberwareDefs）：
 * 人物卡只靠 id 引用装备，自建定义本来存在本地缓存里，开新档的服务端看不到；
 * 内嵌快照后改写过装备的原作/自建人物脱离本地缓存也能自包含进档、重放与分享。
 */
export function embedNpcBodyDefs(card: npcRules.NpcCard): npcRules.NpcCard {
  const body = card.body;
  if (!body) return card;
  const gear = new Set(body.gear);
  const chrome = new Set(body.cyberware);
  // 本地库里的现行定义优先于卡面上已有的快照（改过的定义跟最新版本走），卸掉的 id 顺手清掉
  const itemMap = new Map<string, inventoryRules.ItemDef>();
  for (const def of body.itemDefs ?? []) {
    if (gear.has(def.id)) itemMap.set(def.id, def);
  }
  for (const def of loadLocalCustomItems()) {
    if (gear.has(def.id)) itemMap.set(def.id, def);
  }
  const chromeMap = new Map<string, cyberwareRules.CyberwareDef>();
  for (const def of body.cyberwareDefs ?? []) {
    if (chrome.has(def.id)) chromeMap.set(def.id, def);
  }
  const chromeSnapshots = loadLocalCustomCyberware().filter((snap) => chrome.has(snap.id));
  for (const def of customCyberwareDefs(chromeSnapshots)) {
    chromeMap.set(def.id, def);
  }
  const itemDefs = [...itemMap.values()];
  const cyberwareDefs = [...chromeMap.values()];
  const sameDefs =
    JSON.stringify(body.itemDefs ?? null) ===
      JSON.stringify(itemDefs.length > 0 ? itemDefs : null) &&
    JSON.stringify(body.cyberwareDefs ?? null) ===
      JSON.stringify(cyberwareDefs.length > 0 ? cyberwareDefs : null);
  if (sameDefs) return card;
  return {
    ...card,
    body: {
      gear: body.gear,
      cyberware: body.cyberware,
      ...(body.symptoms ? { symptoms: body.symptoms } : {}),
      ...(itemDefs.length > 0 ? { itemDefs } : {}),
      ...(cyberwareDefs.length > 0 ? { cyberwareDefs } : {}),
    },
  };
}

/** 角色主板上挂着的覆写/自建人物卡统一补齐内嵌装备定义；没有需要改的卡时原样返回 */
export function embedBoardNpcDefs(board: Board): Board {
  const npcOverrides = (board.npcOverrides ?? []).map(embedNpcBodyDefs);
  const customNpcs = (board.customNpcs ?? []).map(embedNpcBodyDefs);
  const changed =
    npcOverrides.some((c, i) => c !== (board.npcOverrides ?? [])[i]) ||
    customNpcs.some((c, i) => c !== (board.customNpcs ?? [])[i]);
  return changed ? { ...board, npcOverrides, customNpcs } : board;
}

/**
 * 开新档前把本地人物库（自建人物 + 原作覆写）里引用到自建装备/义体的卡面补齐内嵌定义快照并写回；
 * 返回最新列表直接用于建卡请求，顺带自愈这次改动之前存的旧卡。
 */
export function backfillLocalNpcCards(): {
  readonly customNpcs: npcRules.NpcCard[];
  readonly npcOverrides: npcRules.NpcCard[];
} {
  const sync = (
    load: () => npcRules.NpcCard[],
    save: (card: npcRules.NpcCard) => void,
  ): npcRules.NpcCard[] => {
    const out = load().map((card) => {
      const embedded = embedNpcBodyDefs(card);
      if (embedded !== card) save(embedded);
      return embedded;
    });
    return out;
  };
  return {
    customNpcs: sync(
      () => readLocalNpcLibrary(LOCAL_CUSTOM_NPCS_KEY, "自建 NPC 人物库"),
      saveLocalCustomNpc,
    ),
    npcOverrides: sync(
      () => readLocalNpcLibrary(LOCAL_NPC_OVERRIDES_KEY, "原作人物覆写库"),
      saveLocalNpcOverride,
    ),
  };
}

/** 将官方目录与本地自定义池 / 创意工坊模组包按 id 去重合并 */
export function mergeCreatorCatalog(
  base: BoardData,
  extraModules: readonly BoardModule[],
  packs: readonly WorkshopPack[] = [],
  extraCyberware: readonly StartCyberware[] = [],
  extraItems: readonly inventoryRules.ItemDef[] = [],
): BoardData {
  const seen = new Set(base.modules.map((m) => m.id));
  const mergedModules: BoardModule[] = [...base.modules];
  const allExtra = [...extraModules, ...packs.flatMap((p) => p.modules)];
  for (const m of allExtra) {
    if (!seen.has(m.id)) {
      seen.add(m.id);
      mergedModules.push({ ...m, custom: true });
    }
  }
  const seenChrome = new Set(base.cyberware.map((c) => c.id));
  const mergedCyberware: BoardData["cyberware"][number][] = [...base.cyberware];
  const baseNpcChrome = base.npcCyberware ?? base.cyberware;
  const seenNpcChrome = new Set(baseNpcChrome.map((c) => c.id));
  const mergedNpcCyberware: BoardData["cyberware"][number][] = [...baseNpcChrome];
  for (const c of baseNpcChrome) {
    if (c.custom || c.art || c.customImage) registerCustomCyberwareArt(c);
  }
  for (const item of extraCyberware) {
    if (!item.slot) continue;
    const cat =
      item.category ??
      cyberwareRules.cyberwareCategoryOf({
        id: item.id,
        name: item.name,
        slot: item.slot,
        ...(item.armor ? { armor: true } : {}),
        ...(item.accelerator ? { accelerator: true } : {}),
        ...(item.deckProfile ? { deckProfile: item.deckProfile } : {}),
        ...(item.exclusiveGroup ? { exclusiveGroup: item.exclusiveGroup } : {}),
      });
    registerCustomCyberwareArt({
      id: item.id,
      category: cat,
      slot: item.slot,
      art: item.art,
      customImage: item.customImage,
    });
    const grade =
      item.grade ??
      cyberwareRules.resolveCyberwareGrade({
        rarity: item.rarity ?? "rare",
        iconic: false,
      });
    const offer: BoardData["cyberware"][number] = {
      id: item.id,
      name: item.name,
      slot: item.slot,
      slotLabel: cyberwareRules.SLOT_LABELS[item.slot],
      category: cat,
      categoryLabel: cyberwareRules.CYBERWARE_CATEGORY_LABELS[cat],
      rarity: item.rarity ?? "rare",
      grade,
      gradeLabel: cyberwareRules.CYBERWARE_GRADE_LABELS[grade],
      ...(item.archetypeId ? { archetypeId: item.archetypeId } : {}),
      ...(item.nodeId ? { nodeId: item.nodeId } : {}),
      ...(item.mountId ? { mountId: item.mountId } : {}),
      ...(item.allowedNodes?.length ? { allowedNodes: item.allowedNodes } : {}),
      ...(item.powerDraw !== undefined ? { powerDraw: item.powerDraw } : {}),
      ...(item.volumeCost !== undefined ? { volumeCost: item.volumeCost } : {}),
      ...(item.visibility ? { visibility: item.visibility } : {}),
      ...(item.activeDrive ? { activeDrive: item.activeDrive } : {}),
      humanityCost: cat === "lifestyle" ? 0 : item.humanityCost,
      ...(item.deckProfile ? { deckProfile: item.deckProfile } : {}),
      ...(item.armor ? { armor: true } : {}),
      ...(item.accelerator ? { accelerator: true } : {}),
      ...(item.exclusiveGroup ? { exclusiveGroup: item.exclusiveGroup } : {}),
      ...(item.defaultArmSide ? { defaultArmSide: item.defaultArmSide } : {}),
      ...(item.capacityBonus !== undefined ? { capacityBonus: item.capacityBonus } : {}),
      ...(item.safeLineBonus !== undefined ? { safeLineBonus: item.safeLineBonus } : {}),
      ...(item.chassisProfile ? { chassisProfile: item.chassisProfile } : {}),
      ...(item.smartLink ? { smartLink: true } : {}),
      ...(item.carryBonus !== undefined ? { carryBonus: item.carryBonus } : {}),
      ...(item.defenses ? { defenses: item.defenses } : {}),
      ...(item.art ? { art: item.art } : {}),
      ...(item.customImage ? { customImage: item.customImage } : {}),
      custom: true,
      packId: item.packId ?? "local",
      ...(item.worldSpawn !== undefined ? { worldSpawn: item.worldSpawn } : {}),
      ability: item.ability || item.summary || "自定义义体模块",
    };
    if (!seenChrome.has(item.id)) {
      seenChrome.add(item.id);
      mergedCyberware.unshift(offer);
    }
    if (!seenNpcChrome.has(item.id)) {
      seenNpcChrome.add(item.id);
      mergedNpcCyberware.unshift(offer);
    }
  }
  const mergedWeapons = [...(base.weapons ?? [])];
  const mergedItems = [...(base.items ?? [])];
  for (const w of mergedWeapons) {
    if (w.custom || w.art || w.customImage) {
      registerCustomItemArt({
        id: w.id,
        kind: "weapon",
        category: w.category,
        art: w.art,
        customImage: w.customImage,
      });
    }
  }
  for (const it of mergedItems) {
    if (it.custom || it.art || it.customImage) registerCustomItemArt(it);
  }
  const seenWeapons = new Set(mergedWeapons.map((w) => w.id));
  const seenItems = new Set(mergedItems.map((i) => i.id));
  const mergedNames: Record<string, string> = { ...(base.names ?? {}) };
  for (const def of extraItems) {
    registerCustomItemArt(def);
    mergedNames[def.id] = def.name;
    if (def.kind === "weapon") {
      if (seenWeapons.has(def.id)) continue;
      seenWeapons.add(def.id);
      mergedWeapons.unshift({
        id: def.id,
        name: def.name,
        ...(def.category ? { category: def.category } : {}),
        ...(def.weaponType ? { weaponType: def.weaponType } : {}),
        rarity: def.rarity ?? "rare",
        ...(def.iconic ? { iconic: true } : {}),
        ...(def.price !== undefined ? { price: def.price } : {}),
        ...(def.art ? { art: def.art } : {}),
        ...(def.customImage ? { customImage: def.customImage } : {}),
        ability: def.ability ?? "",
        custom: true,
        packId: "local",
      });
    } else {
      if (seenItems.has(def.id)) continue;
      seenItems.add(def.id);
      mergedItems.unshift({
        id: def.id,
        name: def.name,
        kind: def.kind,
        rarity: def.rarity ?? "common",
        ...(def.iconic ? { iconic: true } : {}),
        ...(def.price !== undefined ? { price: def.price } : {}),
        ...(def.charges !== undefined ? { charges: def.charges } : {}),
        ...(def.healPercent !== undefined ? { healPercent: def.healPercent } : {}),
        ...(def.suppressant ? { suppressant: true } : {}),
        ...(def.clothingSlot ? { clothingSlot: def.clothingSlot } : {}),
        ...(def.clothingStyle ? { clothingStyle: def.clothingStyle } : {}),
        ...(def.clothingSetBonus ? { clothingSetBonus: def.clothingSetBonus } : {}),
        ...(def.modSlot ? { modSlot: def.modSlot } : {}),
        ...(def.modFits ? { modFits: def.modFits } : {}),
        ...(def.art ? { art: def.art } : {}),
        ...(def.customImage ? { customImage: def.customImage } : {}),
        ability: def.ability ?? "",
        custom: true,
        packId: "local",
      });
    }
  }
  return {
    ...base,
    modules: mergedModules,
    cyberware: mergedCyberware,
    npcCyberware: mergedNpcCyberware,
    weapons: mergedWeapons,
    items: mergedItems,
    names: mergedNames,
  };
}

export function exportLocalWorkshopPack(
  title = "我的夜之城自定义扩展包",
  author = "本地玩家",
): WorkshopPack {
  const customChrome = loadLocalCustomCyberware().flatMap((c) =>
    c.slot && /^[a-z0-9-]+$/.test(c.id)
      ? [
          {
            id: c.id,
            name: c.name,
            slot: c.slot,
            rarity: c.rarity ?? ("rare" as const),
            price:
              c.rarity === "common"
                ? 4000
                : c.rarity === "uncommon"
                  ? 9000
                  : c.rarity === "epic"
                    ? 36000
                    : c.rarity === "legendary"
                      ? 72000
                      : 18000,
            humanityCost: c.category === "lifestyle" ? 0 : c.humanityCost,
            ability: c.ability || c.summary || "自定义义体模块",
            armor: Boolean(c.armor),
            accelerator: Boolean(c.accelerator),
            iconic: false,
            ...(c.deckProfile ? { deckProfile: c.deckProfile, deckTraits: [] } : {}),
            ...(c.exclusiveGroup ? { exclusiveGroup: c.exclusiveGroup } : {}),
            ...(c.category ? { category: c.category } : {}),
            ...(c.archetypeId ? { archetypeId: c.archetypeId } : {}),
            ...(c.mountId ? { mountId: c.mountId } : {}),
            ...(c.allowedNodes?.length ? { allowedNodes: c.allowedNodes } : {}),
            ...(c.grade ? { grade: c.grade } : {}),
            ...(c.powerDraw !== undefined ? { powerDraw: c.powerDraw } : {}),
            ...(c.volumeCost !== undefined ? { volumeCost: c.volumeCost } : {}),
            ...(c.visibility ? { visibility: c.visibility } : {}),
            ...(c.activeDrive ? { activeDrive: c.activeDrive } : {}),
            ...(c.defaultArmSide ? { defaultArmSide: c.defaultArmSide } : {}),
            ...(c.capacityBonus !== undefined ? { capacityBonus: c.capacityBonus } : {}),
            ...(c.safeLineBonus !== undefined ? { safeLineBonus: c.safeLineBonus } : {}),
            ...(c.chassisProfile ? { chassisProfile: c.chassisProfile } : {}),
            ...(c.smartLink ? { smartLink: true } : {}),
            ...(c.carryBonus !== undefined ? { carryBonus: c.carryBonus } : {}),
            ...(c.defenses ? { defenses: c.defenses } : {}),
            ...(c.art ? { art: c.art } : {}),
            ...(c.worldSpawn !== undefined ? { worldSpawn: c.worldSpawn } : {}),
          },
        ]
      : [],
  );
  const localNpcs = readLocalNpcLibrary(LOCAL_CUSTOM_NPCS_KEY, "自建 NPC 人物库").map(
    embedNpcBodyDefs,
  );
  return WorkshopPackSchema.parse({
    id: `wk-local-${Date.now().toString(36)}`,
    title,
    author,
    description:
      "包含自定义出身背景、角色特质、负面缺陷、自创义体、自创武器/物品与自建人物的创意工坊扩展包",
    modules: loadLocalCustomModules(),
    cyberware: customChrome,
    items: loadLocalCustomItems(),
    npcs: localNpcs,
    seedNpcs: localNpcs.map((n) => n.id),
  });
}

// ———— 本地草稿 ————

const DRAFT_KEY = "cp.creatorDraft";
export const CHARACTER_DRAFT_EVENT = "cp.creatorDraft";

function emitDraftEvent(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(CHARACTER_DRAFT_EVENT));
  }
}

export interface CreatorDraft {
  readonly card: CharacterCard;
  readonly startLocation: string;
  readonly savedAt: string;
  readonly characterId?: string | null;
  readonly original?: string;
  readonly sample?: boolean;
}

export function saveDraft(draft: Omit<CreatorDraft, "savedAt">): boolean {
  try {
    localStorage.setItem(
      DRAFT_KEY,
      JSON.stringify({ ...draft, savedAt: new Date().toISOString() }),
    );
    emitDraftEvent();
    return true;
  } catch {
    return false;
  }
}

export function clearDraft(): void {
  try {
    localStorage.removeItem(DRAFT_KEY);
    emitDraftEvent();
  } catch {
    // ignore
  }
}

export function loadDraft(blank: CharacterCard): CreatorDraft | null {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(DRAFT_KEY) ?? "null");
    if (typeof raw !== "object" || raw === null) return null;
    const d = raw as Record<string, unknown>;
    const card = d.card as Record<string, unknown> | undefined;
    if (typeof card !== "object" || card === null) return null;
    const board = BoardSchema.safeParse(card.board);
    if (!board.success) return null;
    const text = (key: keyof CharacterCard) =>
      typeof card[key] === "string" ? (card[key] as string) : (blank[key] as string);
    const locked = Array.isArray(card.locked)
      ? [
          ...new Set(
            card.locked.flatMap((b) => {
              const ok = ProseBlockSchema.safeParse(b);
              return ok.success ? [ok.data] : [];
            }),
          ),
        ]
      : [];
    const merged: CharacterCard = {
      ...blank,
      name: text("name"),
      alias: text("alias"),
      pronoun: text("pronoun"),
      origin: text("origin"),
      look: text("look"),
      past: text("past"),
      personality: text("personality"),
      voice: text("voice"),
      skills: text("skills"),
      ...(typeof card.portrait === "string" && card.portrait.trim() !== ""
        ? { portrait: card.portrait }
        : {}),
      locked,
      board: board.data,
    };
    return {
      card: merged,
      startLocation:
        typeof d.startLocation === "string" ? d.startLocation : (board.data.startLocation ?? ""),
      savedAt: typeof d.savedAt === "string" ? d.savedAt : "",
      characterId: typeof d.characterId === "string" ? d.characterId : null,
      original: typeof d.original === "string" ? d.original : "",
      sample: d.sample === true,
    };
  } catch {
    return null;
  }
}

// ———— 档案就绪检查与四步引导工作台状态 ————

export type CheckTarget = "identity" | "origin" | "build" | "cyber" | "people" | "kit" | "person";

export interface Check {
  readonly target: CheckTarget;
  readonly text: string;
}

export type CreatorCheck = Check;

function issueTarget(text: string): CheckTarget {
  if (text.includes("出身")) return "origin";
  if (text.includes("旧识")) return "people";
  if (text.includes("义体")) return "cyber";
  if (
    text.includes("行装") ||
    text.includes("武器") ||
    text.includes("物品") ||
    text.includes("载具") ||
    text.includes("落脚") ||
    text.includes("地点")
  ) {
    return "kit";
  }
  return "build";
}

const FIELD_TARGET: Partial<Record<keyof CharacterCard, CheckTarget>> = {
  origin: "origin",
  board: "build",
  name: "identity",
  alias: "identity",
  pronoun: "identity",
  look: "person",
  past: "person",
  personality: "person",
  voice: "person",
  skills: "person",
};

export function creatorChecks(card: CharacterCard): Check[] {
  const checks: Check[] = [];
  const covered = new Set<string>();
  if (card.name.trim() === "") {
    checks.push({ target: "identity", text: "尚未填写角色姓名" });
    covered.add("name");
  }
  if (card.pronoun.trim() === "") {
    checks.push({ target: "identity", text: "尚未设定人称代词" });
    covered.add("pronoun");
  }
  if (card.board) {
    const issues = boardIssues(card.board);
    for (const text of issues) checks.push({ target: issueTarget(text), text });
    if (issues.length > 0) covered.add("board");
    if (issues.some((text) => issueTarget(text) === "origin")) covered.add("origin");
  }
  const parsed = CharacterCardSchema.safeParse(card);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const key = issue.path[0];
      if (typeof key === "string" && covered.has(key)) continue;
      if (checks.some((c) => c.text === issue.message)) continue;
      const target =
        (typeof key === "string" ? FIELD_TARGET[key as keyof CharacterCard] : undefined) ??
        "person";
      checks.push({ target, text: issue.message });
    }
  }
  return checks;
}

export type CreatorStepId = "identity" | "traits" | "cyberware" | "connections";

export interface CreatorStepMeta {
  readonly id: CreatorStepId;
  readonly index: number;
  readonly code: string;
  readonly label: string;
  readonly title: string;
  readonly lead: string;
}

export const CREATOR_STEPS: readonly CreatorStepMeta[] = [
  {
    id: "identity",
    index: 1,
    code: "01",
    label: "身份与出身",
    title: "公民铭牌、2077 命牌与出身背景",
    lead: "确立夜之城档案称谓、挑选 2077 命牌气质，并决定出身背景与初始家底、自带义体及默认落脚点。",
  },
  {
    id: "traits",
    index: 2,
    code: "02",
    label: "履历与特质",
    title: "过往履历、核心特质与负面缺陷",
    lead: "分栏勾选过往履历、性格禀赋与实战专长，或挂载处境短板；三层互不冲突，自由组合。",
  },
  {
    id: "cyberware",
    index: 3,
    code: "03",
    label: "义体与行装",
    title: "义体挂点装配、供电规划与开局行装",
    lead: "在解剖挂点装配义体并规划供电与承重锚点，同时自由敲定启动资金、随身武器、随身物品与专属座驾。",
  },
  {
    id: "connections",
    index: 4,
    code: "04",
    label: "旧识与落脚点",
    title: "夜之城旧识网络与开局落脚点",
    lead: "建立与夜之城核心人物或自建旧识的交集，并在全城地图上选定开局切入点。",
  },
];

const TARGET_STEP_MAP: Readonly<Record<CheckTarget, CreatorStepId>> = {
  identity: "identity",
  origin: "identity",
  build: "traits",
  cyber: "cyberware",
  kit: "cyberware",
  people: "connections",
  person: "identity",
};

/** 将核验问题目标映射到四步引导工作台对应步骤 */
export function stepForCheckTarget(target: CheckTarget): CreatorStepId {
  return TARGET_STEP_MAP[target];
}

export interface StepProgressItem {
  readonly id: CreatorStepId;
  readonly ready: boolean;
  readonly filled: boolean;
  readonly badge: string;
  readonly issueCount: number;
}

export type StepProgressMap = Readonly<Record<CreatorStepId, StepProgressItem>>;

/** 计算四步引导工作台每一步的完成态、阻塞项与摘要计数 */
export function stepProgress(
  card: CharacterCard,
  data?: Pick<BoardData, "cyberware" | "loadouts" | "names">,
): StepProgressMap {
  const checks = creatorChecks(card);
  const issueCounts: Record<CreatorStepId, number> = {
    identity: 0,
    traits: 0,
    cyberware: 0,
    connections: 0,
  };
  for (const c of checks) {
    issueCounts[stepForCheckTarget(c.target)] += 1;
  }

  const board = card.board ?? emptyBoard();
  const identityReady = issueCounts.identity === 0;
  const traitsCount = board.pasts.length + board.skills.length + board.flaws.length;

  const inherentCount = inherentCyberware(card, data).filter((c) => !c.replaced).length;
  const chromeCount = board.cyberware.length + inherentCount;
  const rigInfo = boardRigSummary(card, data);
  const kitTouched =
    board.kit.cashTier !== "standard" ||
    board.kit.customEddies !== null ||
    board.kit.weapons.length > 0 ||
    (board.kit.items?.length ?? 0) > 0 ||
    board.kit.vehicle !== null;

  const peopleCount = board.acquaintances.length;
  const hasStartLoc = Boolean(board.startLocation);
  const connectionsFilled = peopleCount > 0 || hasStartLoc;

  return {
    identity: {
      id: "identity",
      ready: identityReady,
      filled: identityReady,
      badge: identityReady ? (board.origin?.label ?? "已填") : `待填 ${issueCounts.identity} 项`,
      issueCount: issueCounts.identity,
    },
    traits: {
      id: "traits",
      ready: issueCounts.traits === 0,
      filled: traitsCount > 0,
      badge: traitsCount > 0 ? `${traitsCount} 项` : "可选",
      issueCount: issueCounts.traits,
    },
    cyberware: {
      id: "cyberware",
      ready: issueCounts.cyberware === 0,
      filled: board.cyberware.length > 0 || kitTouched,
      badge: chromeCount > 0 ? `${rigInfo.label} · ${chromeCount}件` : "可选",
      issueCount: issueCounts.cyberware,
    },
    connections: {
      id: "connections",
      ready: issueCounts.connections === 0,
      filled: connectionsFilled,
      badge: connectionsFilled
        ? `${peopleCount} 位旧识${hasStartLoc ? " · 已定点" : ""}`
        : "默认起点",
      issueCount: issueCounts.connections,
    },
  };
}
