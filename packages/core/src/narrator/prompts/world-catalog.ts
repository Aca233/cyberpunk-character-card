import { stateOf } from "../../domains";
import type { WorldState } from "../../kernel/world";
import { NPC_PORTRAIT_POOL } from "../../shared/npc-portraits";
import { cyberwareCatalog, ripperdocList, SLOT_LABELS } from "../../systems/cyberware";
import type { CyberwareSlot } from "../../systems/cyberware/schema";
import type { Rarity } from "../../systems/economy";
import { factionCatalog } from "../../systems/factions/apply";
import { quickhackCatalog } from "../../systems/hacking";
import {
  CLOTHING_SLOT_LABELS,
  type ClothingSlot,
  InventoryStateSchema,
  type ItemDef,
  itemCatalog,
  shopList,
  WEAPON_CATEGORY_LABELS,
  type WeaponCategory,
} from "../../systems/inventory";
import { NpcCardSchema, NpcStateSchema, onStage } from "../../systems/npc";
import { localFaces } from "../../systems/npc/prompt";
import { vehicleCatalog } from "../../systems/travel/vehicles";
import {
  districtResolver,
  locationCatalog,
  locationForTravel,
  WorldClockStateSchema,
  withSavedPlaces,
} from "../../systems/world";

type RawData = Readonly<Record<string, unknown>>;

const RARITY_SHORT: Readonly<Record<Rarity, string>> = {
  common: "",
  uncommon: "罕",
  rare: "稀",
  epic: "史",
  legendary: "传",
};

const RARITY_RANK: Readonly<Record<Rarity, number>> = {
  common: 0,
  uncommon: 1,
  rare: 2,
  epic: 3,
  legendary: 4,
};

const WEAPON_GROUP_ORDER: readonly WeaponCategory[] = [
  "pistol",
  "revolver",
  "smg",
  "assaultRifle",
  "shotgun",
  "precisionRifle",
  "sniperRifle",
  "lmg",
  "blade",
  "blunt",
];

const CLOTHING_GROUP_ORDER: readonly ClothingSlot[] = [
  "outer",
  "inner",
  "legs",
  "feet",
  "head",
  "face",
];

const CHROME_SLOT_ORDER: readonly CyberwareSlot[] = [
  "eyes",
  "os",
  "frontalCortex",
  "nervous",
  "circulatory",
  "integumentary",
  "skeleton",
  "hands",
  "arms",
  "legs",
];

function shortRarityTag(rarity: Rarity | undefined): string {
  const short = rarity ? RARITY_SHORT[rarity] : "";
  return short ? `(${short})` : "";
}

function shortRoleLabel(role: string): string {
  const first = role.split(/[，。；、]/u)[0]?.trim() ?? role.trim();
  return [...first].length > 14 ? `${[...first].slice(0, 14).join("")}` : first;
}

function itemGroupName(item: ItemDef): string {
  if (item.kind === "weapon") {
    return item.category ? `武器-${WEAPON_CATEGORY_LABELS[item.category]}` : "武器";
  }
  if (item.kind === "clothing") {
    return item.clothingSlot ? `服装-${CLOTHING_SLOT_LABELS[item.clothingSlot]}` : "服装";
  }
  if (item.kind === "mod") return "枪械配件";
  if (item.kind === "healing" || item.kind === "grenade") return "药剂与手雷";
  if (item.kind === "consumable") return "消耗品";
  return "设备与杂物";
}

function itemGroupOrder(item: ItemDef): number {
  if (item.kind === "weapon") {
    const idx = item.category ? WEAPON_GROUP_ORDER.indexOf(item.category) : -1;
    return idx >= 0 ? idx : 19;
  }
  if (item.kind === "clothing") {
    const idx = item.clothingSlot ? CLOTHING_GROUP_ORDER.indexOf(item.clothingSlot) : -1;
    return 20 + (idx >= 0 ? idx : 9);
  }
  if (item.kind === "healing" || item.kind === "grenade") return 30;
  if (item.kind === "consumable") return 31;
  if (item.kind === "misc") return 32;
  if (item.kind === "mod") return 33;
  return 40;
}

function parseBraindances(
  data: RawData,
): readonly { readonly id: string; readonly title: string }[] {
  if (!Array.isArray(data.braindances)) return [];
  const out: { id: string; title: string }[] = [];
  for (const row of data.braindances) {
    if (
      row &&
      typeof row === "object" &&
      typeof (row as { id?: unknown }).id === "string" &&
      typeof (row as { title?: unknown }).title === "string"
    ) {
      out.push({ id: (row as { id: string }).id, title: (row as { title: string }).title });
    }
  }
  return out;
}

interface BuiltinNpcRow {
  readonly id: string;
  readonly name: string;
  readonly alias?: string | undefined;
  readonly role: string;
  readonly home?: string | undefined;
  readonly everyday?: boolean | undefined;
}

function parseBuiltinNpcs(data: RawData): readonly BuiltinNpcRow[] {
  const rows: BuiltinNpcRow[] = [];
  const seen = new Set<string>();
  const pushCards = (raw: unknown, everyday: boolean) => {
    const parsed = NpcCardSchema.array().safeParse(raw);
    if (!parsed.success) return;
    for (const card of parsed.data) {
      if (seen.has(card.id)) continue;
      seen.add(card.id);
      rows.push({
        id: card.id,
        name: card.name,
        ...(card.alias ? { alias: card.alias } : {}),
        role: card.role,
        ...(card.home ? { home: card.home } : {}),
        ...(everyday ? { everyday: true } : {}),
      });
    }
  };
  pushCards(data.npcs, false);
  pushCards(data.everydayPeople, true);
  return rows;
}

const extractStaticCatalogCache = new WeakMap<object, string>();
const narrateStaticGuideCache = new WeakMap<object, string>();

/** 全量精简肖像索引（供新建/补全 NPC 时全量挑选，避免 2-gram 截断漏掉合适面孔）。 */
export const FULL_COMPACT_PORTRAIT_CATALOG = [
  "【NPC 可用肖像目录】（新建成年真人从下表选最贴合相貌的 portraitId；非真人或明确未成年填 null；已有肖像保持原值）",
  ...NPC_PORTRAIT_POOL.map(({ id, pronoun, age, look }) => {
    const brief = look
      .replace(/^\d+岁的成年[男女]性，/, "")
      .split("，")
      .slice(0, 2)
      .join("，")
      .slice(0, 18);
    return `${id}:${pronoun}${age}岁·${brief}`;
  }),
].join("\n");

/**
 * 抽取阶段静态世界底座：放进 system 前缀层，同存档跨回合 100% 恒定并稳定命中 KV 缓存。
 * 覆盖游戏内全部量产物品/义体/固定地点/诊所/势力/车型/快破/超梦/内置人物（含当前存档生效的工坊条目）。
 */
export function extractStaticWorldCatalog(data: RawData | undefined): string | undefined {
  if (!data) return undefined;
  const cached = extractStaticCatalogCache.get(data);
  if (cached !== undefined) return cached;

  const sections: string[] = [];

  // 1. 全量非不朽物品目录（按品类与档次分组；不朽仅限剧情点名由本轮候选表提供）
  const items = data.items !== undefined ? [...itemCatalog(data).values()] : [];
  const itemGroups = new Map<string, { order: number; entries: string[] }>();
  for (const item of items) {
    if (item.iconic || item.chipContentId || item.id.startsWith("wpn:")) continue;
    const group = itemGroupName(item);
    const bucket = itemGroups.get(group) ?? { order: itemGroupOrder(item), entries: [] };
    bucket.entries.push(`${item.id}=${item.name}${shortRarityTag(item.rarity)}`);
    itemGroups.set(group, bucket);
  }
  if (itemGroups.size > 0) {
    const lines = [...itemGroups.entries()]
      .sort((a, b) => a[1].order - b[1].order)
      .map(([group, { entries }]) => `${group}：${entries.join(";")}`);
    sections.push(["【物品目录（优先填 id；未标档位为普通）】", ...lines].join("\n"));
  }

  // 2. 全量非不朽义体目录（按部位分组，标明档次与关键战术标记）
  const chrome = data.cyberware !== undefined ? [...cyberwareCatalog(data).values()] : [];
  const chromeGroups = new Map<CyberwareSlot, string[]>();
  for (const part of chrome) {
    if (part.iconic) continue;
    const list = chromeGroups.get(part.slot) ?? [];
    const tags: string[] = [];
    if (RARITY_SHORT[part.rarity]) tags.push(RARITY_SHORT[part.rarity]);
    if (part.deckTraits !== undefined) tags.push("仓");
    if (part.defenses?.includes("ice")) tags.push("ICE");
    if (part.accelerator) tags.push("加速");
    const suffix = tags.length > 0 ? `(${tags.join("/")})` : "";
    list.push(`${part.id}=${part.name}${suffix}`);
    chromeGroups.set(part.slot, list);
  }
  if (chromeGroups.size > 0) {
    const lines = CHROME_SLOT_ORDER.flatMap((slot) => {
      const entries = chromeGroups.get(slot);
      return entries?.length ? [`${SLOT_LABELS[slot]}：${entries.join(";")}`] : [];
    });
    sections.push(
      ["【义体目录（优先填 id；仓=接入仓，ICE=自我黑冰，加速=神经加速）】", ...lines].join("\n"),
    );
  }

  // 3. 固定地点、义体诊所、势力、车型、快破程序与超梦
  const metaLines: string[] = [];
  const places = [...locationCatalog(data).values()];
  if (places.length > 0) {
    metaLines.push(`固定地点：${places.map((p) => `${p.id}=${p.name}(${p.district})`).join(";")}`);
  }
  const clinics = ripperdocList(data);
  if (clinics.length > 0) {
    metaLines.push(`义体诊所：${clinics.map((c) => `${c.id}=${c.name}@${c.location}`).join(";")}`);
  }
  const factions = [...factionCatalog(data).values()];
  if (factions.length > 0) {
    metaLines.push(`势力(无势力填none)：${factions.map((f) => `${f.id}=${f.name}`).join(";")}`);
  }
  const vehicles = [...vehicleCatalog(data).values()];
  if (vehicles.length > 0) {
    metaLines.push(`车型：${vehicles.map((v) => `${v.id}=${v.name}`).join(";")}`);
  }
  const hacks = [...quickhackCatalog(data).values()];
  if (hacks.length > 0) {
    metaLines.push(`快速破解：${hacks.map((h) => `${h.id}=${h.name}`).join(";")}`);
  }
  const bds = parseBraindances(data);
  if (bds.length > 0) {
    metaLines.push(`超梦：${bds.map((b) => `${b.id}=${b.title}`).join(";")}`);
  }
  if (metaLines.length > 0) {
    sections.push(`【夜之城基础目录】\n${metaLines.join("\n")}`);
  }

  // 4. 内置人物名录（极简 id=名·外号，仅查重与对应 id，不代表在场或玩家已知）
  const builtinNpcs = parseBuiltinNpcs(data);
  if (builtinNpcs.length > 0) {
    const entries = builtinNpcs.map((n) => {
      const displayName = n.alias ? `${n.name}·${n.alias}` : n.name;
      return `${n.id}=${displayName}${n.everyday ? "(街坊)" : ""}`;
    });
    sections.push(
      `【内置人物名录（仅防重查 id，不代表在场/已知；命中街坊填 existingCard）】\n${entries.join(";")}`,
    );
  }

  const rendered = sections.join("\n\n");
  extractStaticCatalogCache.set(data, rendered);
  return rendered;
}

/**
 * 抽取阶段动态城区索引（放在 user 侧，不破坏 system 静态缓存）：
 * 提供当前所在城区的内置商店/服务点 ID，并在新建/定型 NPC 时附带近期型号重复提醒。
 */
export function extractDistrictResourcesSection(
  world: WorldState,
  data: RawData | undefined,
  includeNpcRepeatHint: boolean,
): string | undefined {
  if (!data) return undefined;
  const clock = WorldClockStateSchema.parse(stateOf(world, "world"));
  const merged = withSavedPlaces(data, world);
  const districtOf = districtResolver(merged);
  const currentDistrict =
    clock.location !== null
      ? (districtOf?.(clock.location) ?? locationForTravel(merged, clock.location)?.district)
      : undefined;

  const lines: string[] = [];
  if (currentDistrict) {
    const shops = shopList(data)
      .filter((shop) => locationForTravel(merged, shop.location)?.district === currentDistrict)
      .slice(0, 28);
    if (shops.length > 0) {
      lines.push(
        `当前城区（${currentDistrict}）商店与场所：${shops
          .map((s) => `${s.id}=${s.name}@${s.location}`)
          .join(";")}`,
      );
    }
    const rawServicePoints = Array.isArray(data.servicePoints)
      ? (data.servicePoints as readonly {
          readonly id?: unknown;
          readonly name?: unknown;
        }[])
      : [];
    const shopLocs = new Set(shops.map((s) => s.location));
    const districtPois: { readonly id: string; readonly name: string }[] = [];
    for (const p of rawServicePoints) {
      if (districtPois.length >= 20) break;
      if (typeof p.id !== "string" || typeof p.name !== "string" || p.name.trim() === "") continue;
      const poiId = p.id.startsWith("poi:") ? p.id : `poi:${p.id}`;
      if (shopLocs.has(poiId)) continue;
      const resolved = locationForTravel(merged, poiId);
      if (resolved?.district === currentDistrict) {
        districtPois.push({ id: poiId, name: p.name.trim() });
      }
    }
    if (districtPois.length > 0) {
      lines.push(`当前城区其余内置地点：${districtPois.map((p) => `${p.id}=${p.name}`).join(";")}`);
    }
  }

  if (includeNpcRepeatHint) {
    const npcs = Object.values(NpcStateSchema.parse(stateOf(world, "npc") ?? {}).npcs);
    const customMet = npcs
      .filter((npc) => npc.met && !npc.canon)
      .sort((a, b) => (b.lastSeenAt ?? -1) - (a.lastSeenAt ?? -1))
      .slice(0, 16);
    if (customMet.length >= 2) {
      const objects = InventoryStateSchema.parse(stateOf(world, "inventory") ?? {}).objects;
      const items = data.items !== undefined ? itemCatalog(data) : new Map<string, ItemDef>();
      const chrome = cyberwareCatalog(data);
      const gearCounts = new Map<string, number>();
      const chromeCounts = new Map<string, number>();
      for (const npc of customMet) {
        const models = (npc.body?.gear ?? []).map((id) => objects[id]?.weaponState?.baseId ?? id);
        for (const id of new Set(models)) gearCounts.set(id, (gearCounts.get(id) ?? 0) + 1);
        for (const id of new Set(npc.body?.cyberware ?? [])) {
          chromeCounts.set(id, (chromeCounts.get(id) ?? 0) + 1);
        }
      }
      const topRepeats = (counts: Map<string, number>, nameOf: (id: string) => string) =>
        [...counts.entries()]
          .filter(([, n]) => n >= 2)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 4)
          .map(([id, n]) => `${nameOf(id)}(${n}人)`);
      const repeats = [
        ...topRepeats(gearCounts, (id) => items.get(id)?.name ?? id),
        ...topRepeats(chromeCounts, (id) => chrome.get(id)?.name ?? id),
      ];
      if (repeats.length > 0) {
        lines.push(
          `近期自创人物重复较多型号：${repeats.join("、")}（同档次同用途时优先从全量目录错开其他型号）。`,
        );
      }
    }
  }

  if (lines.length === 0) return undefined;
  return `【当前城区与配装防重参考】\n${lines.join("\n")}`;
}

/**
 * 正文阶段静态世界风向标（放入正文 system 前缀层，跨回合 100% 命中 KV 缓存）：
 * 让正文作者天然熟悉游戏已有地标、势力、车型、常见武器/服装/随身物/义体与全城知名人物，
 * 从源头避免凭空编造泛指道具、重复店名或无名人物。
 */
export function narrateStaticWorldGuide(data: RawData | undefined): string | undefined {
  if (!data) return undefined;
  const cached = narrateStaticGuideCache.get(data);
  if (cached !== undefined) return cached;

  const lines: string[] = [
    "【夜之城既有世界资源参考（优先复用游戏已有内容）】",
    "写到地点、店铺、帮派、人物、车辆、武器、衣着、随身物和常见义体时，优先使用夜之城已有的真实名称与品牌型号；常规装备的旧化、划痕或缠胶带等外观细节可自然描写，不必为此硬造新名词。只有剧情明确需要特制改装件、独有物件或全新小场所时才自由创作。",
  ];

  // 1. 固定地标（按城区）
  const places = [...locationCatalog(data).values()];
  if (places.length > 0) {
    const byDistrict = new Map<string, string[]>();
    for (const p of places) {
      const arr = byDistrict.get(p.district) ?? [];
      arr.push(p.name);
      byDistrict.set(p.district, arr);
    }
    lines.push(
      `固定地标：${[...byDistrict.entries()]
        .map(([d, names]) => `${d}（${names.join("、")}）`)
        .join("；")}`,
    );
  }

  // 2. 势力
  const factions = [...factionCatalog(data).values()];
  if (factions.length > 0) {
    lines.push(`主要势力：${factions.map((f) => f.name).join("、")}`);
  }

  // 3. 常见武器、衣着、随身物、义体代表（动态从目录抽样常见低中档型号，自动兼容工坊）
  const items = data.items !== undefined ? [...itemCatalog(data).values()] : [];
  const pickNames = (predicate: (i: ItemDef) => boolean, max: number) =>
    items
      .filter((i) => !i.iconic && !i.chipContentId && !i.id.startsWith("wpn:") && predicate(i))
      .sort((a, b) => RARITY_RANK[a.rarity ?? "common"] - RARITY_RANK[b.rarity ?? "common"])
      .slice(0, max)
      .map((i) => i.name);

  const weapons = [
    ...pickNames(
      (i) => i.kind === "weapon" && (i.category === "pistol" || i.category === "revolver"),
      6,
    ),
    ...pickNames(
      (i) =>
        i.kind === "weapon" &&
        (i.category === "smg" || i.category === "assaultRifle" || i.category === "shotgun"),
      6,
    ),
    ...pickNames(
      (i) => i.kind === "weapon" && (i.category === "blade" || i.category === "blunt"),
      5,
    ),
  ];
  if (weapons.length > 0) lines.push(`常见武器代表：${weapons.join("、")}（及其他原作量产型号）`);

  const clothes = [
    ...pickNames((i) => i.kind === "clothing" && i.clothingSlot === "outer", 8),
    ...pickNames(
      (i) =>
        i.kind === "clothing" &&
        (i.clothingSlot === "inner" || i.clothingSlot === "head" || i.clothingSlot === "face"),
      6,
    ),
  ];
  if (clothes.length > 0) lines.push(`常见衣着代表：${clothes.join("、")}`);

  const daily = [
    ...pickNames((i) => i.kind === "healing" || i.kind === "grenade", 5),
    ...pickNames((i) => i.kind === "misc", 7),
  ];
  if (daily.length > 0) lines.push(`常见药剂与随身物：${daily.join("、")}`);

  const chrome = data.cyberware !== undefined ? [...cyberwareCatalog(data).values()] : [];
  if (chrome.length > 0) {
    const chromePicks: string[] = [];
    for (const slot of CHROME_SLOT_ORDER) {
      const slotItems = chrome
        .filter((c) => !c.iconic && c.slot === slot)
        .sort((a, b) => RARITY_RANK[a.rarity] - RARITY_RANK[b.rarity])
        .slice(0, slot === "os" || slot === "eyes" ? 3 : 2);
      for (const c of slotItems) chromePicks.push(c.name);
    }
    if (chromePicks.length > 0) {
      lines.push(`常见植入义体代表：${chromePicks.join("、")}`);
    }
  }

  // 4. 常见载具与超梦
  const vehicles = [...vehicleCatalog(data).values()];
  if (vehicles.length > 0) {
    lines.push(`常见车型：${vehicles.map((v) => v.name).join("、")}`);
  }
  const bds = parseBraindances(data);
  if (bds.length > 0) {
    lines.push(`常见超梦卷轴：${bds.map((b) => `《${b.title}》`).join("、")}`);
  }

  // 5. 全城关键人物速览（中间人、义体医生、帮派头目，不含秘密）
  const builtinNpcs = parseBuiltinNpcs(data);
  if (builtinNpcs.length > 0) {
    const locMap = locationCatalog(data);
    const keyNpcs = builtinNpcs.filter(
      (n) =>
        /中间人|义体医生|领袖|老大|头目|掌权|老板|店主|酒保|警探/.test(n.role) ||
        n.everyday === true,
    );
    const grouped = new Map<string, string[]>();
    for (const n of keyNpcs.slice(0, 36)) {
      const dist = (n.home ? locMap.get(n.home)?.district : undefined) ?? "流动";
      const arr = grouped.get(dist) ?? [];
      arr.push(`${n.name}（${shortRoleLabel(n.role)}）`);
      grouped.set(dist, arr);
    }
    if (grouped.size > 0) {
      lines.push(
        `夜之城知名常驻人物（需要对应行当时优先选用，不重造同类角色）：${[...grouped.entries()]
          .map(([d, list]) => `${d}：${list.join("、")}`)
          .join("；")}`,
      );
    }
  }

  const rendered = lines.join("\n");
  narrateStaticGuideCache.set(data, rendered);
  return rendered;
}

/**
 * 正文阶段「当前城区真实人店名录」（放在 user 侧，只随切换城区变动）：
 * 补足【人物】只列少量老面孔和【地点】只列 1500 米雷达的盲区，让正文在本城区随时复用游戏内真实商店、诊所与人物。
 */
export function narrateDistrictDirectorySection(
  world: WorldState,
  data: RawData | undefined,
): string | undefined {
  if (!data) return undefined;
  const clock = WorldClockStateSchema.parse(stateOf(world, "world"));
  if (clock.location === null) return undefined;
  const merged = withSavedPlaces(data, world);
  const districtOf = districtResolver(merged);
  const currentDistrict =
    districtOf?.(clock.location) ?? locationForTravel(merged, clock.location)?.district;
  if (!currentDistrict) return undefined;

  const lines: string[] = [];

  // 1. 当前城区其余内置人物（排除已在场和已在“这一带的老面孔”中列出的）
  const npcState = NpcStateSchema.parse(stateOf(world, "npc"));
  const stage = {
    location: clock.location,
    sceneStartedAt: clock.sceneStartedAt,
    districtOf,
  };
  const alreadyListed = new Set([
    ...Object.values(npcState.npcs)
      .filter((n) => onStage(n, stage))
      .map((n) => n.id),
    ...localFaces(npcState, stage).map((n) => n.id),
  ]);
  const moreLocals = Object.values(npcState.npcs)
    .filter((n) => n.alive && !alreadyListed.has(n.id))
    .filter((n) => {
      const places = [n.location ?? n.home, ...(n.hangouts ?? [])];
      return places.some((where) => where != null && districtOf?.(where) === currentDistrict);
    })
    .slice(0, 14);
  if (moreLocals.length > 0) {
    lines.push(
      `本区其余内置人物（需要本地角色时优先让他们出场）：${moreLocals
        .map((n) => `${n.name}（${shortRoleLabel(n.role)}）`)
        .join("、")}`,
    );
  }

  // 2. 当前城区的真实义体诊所与商店
  const districtClinics = ripperdocList(data).filter(
    (doc) => locationForTravel(merged, doc.location)?.district === currentDistrict,
  );
  if (districtClinics.length > 0) {
    lines.push(`本区义体诊所：${districtClinics.map((c) => c.name).join("、")}`);
  }
  const districtShops = shopList(data)
    .filter((shop) => locationForTravel(merged, shop.location)?.district === currentDistrict)
    .slice(0, 18);
  if (districtShops.length > 0) {
    lines.push(
      `本区商店与消费场所（找店优先去这些，不编造重复店）：${districtShops
        .map((s) =>
          s.keeper && !/店员|商贩|摊主|酒保/.test(s.keeper) ? `${s.name}（${s.keeper}）` : s.name,
        )
        .join("、")}`,
    );
  }

  if (lines.length === 0) return undefined;
  return `【当前城区（${currentDistrict}）既有资源】\n${lines.join("\n")}`;
}
