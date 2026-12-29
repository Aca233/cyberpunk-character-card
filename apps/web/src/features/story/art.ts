import {
  buildVCharacterCard,
  cyberware as CONTENT_CYBERWARE,
  items as CONTENT_ITEMS,
  sampleCharacters,
} from "@cp/content";
import { type cyberwareRules, ITEM_ART, type inventoryRules, type PlayerView } from "@cp/core";
import { type AssetId, assetUrlIfExists } from "../../assets";
import {
  deleteCustomImageDataUrl,
  type GearArtId,
  setCustomImageDataUrl,
} from "../../assets/customArt";
import { ASSET_IDS } from "../../assets/ids.gen";
import { npcPortraitIdOf } from "../../assets/npcPortraits";
import { type PortraitStyle, portraitStylePref } from "../settings/prefs";

/**
 * 物品和人物的原作图（第八节第 1 条：优先用原作素材）：
 * 武器优先使用对应型号及不朽涂装，物品使用 item_icons，义体使用 cw_*。
 * 人物头像不走这里：原作 avatars 图集是方形图形纹章，比例对不上 3:4 头像格，改用独立发布的写实立绘（见 portraitOf）。
 * 缺少专图的物品使用同类示意图，并在映射旁注明；未收录的人物与义体由调用处处理。
 */

/** 义体元素变体色标（热能 / 电磁 / 化学），用于在复用原作手臂图标时一眼区分属性版本 */
export type ItemElement = "thermal" | "electrical" | "chemical";

export const ITEM_ELEMENT_META: Readonly<
  Record<ItemElement, { readonly badge: string; readonly label: string }>
> = {
  thermal: { badge: "热", label: "热能" },
  electrical: { badge: "电", label: "电磁" },
  chemical: { badge: "毒", label: "化学" },
};

export function itemElementOf(item: string | null | undefined): ItemElement | undefined {
  if (!item) return undefined;
  const base = baseWeaponIdOf(item);
  if (base.startsWith("thermal-")) return "thermal";
  if (base.startsWith("electric-")) return "electrical";
  if (base.startsWith("toxic-")) return "chemical";
  return undefined;
}

const SHOP_POI_ICONS: Readonly<Record<string, AssetId>> = {
  gun: "map.poi.gun",
  melee: "map.poi.melee",
  clothes: "map.poi.clothes",
  meds: "map.poi.meds",
  food: "map.poi.food",
  bar: "map.poi.bar",
  junk: "map.poi.junk",
  ripperdoc: "map.poi.ripperdoc",
  netrunner: "map.poi.netrunner",
};

/** 商店 / 诊所类型 → 原作地图 POI 图标，未知类型回落到通用商贩 */
export function shopPoiIconOf(kind: string | null | undefined): AssetId {
  return (kind ? SHOP_POI_ICONS[kind] : undefined) ?? "interaction.vendor";
}

function generatedPortraitOf(key: string): AssetId | undefined {
  const id: AssetId = `portrait.generated.${key}`;
  return assetUrlIfExists(id) ? id : undefined;
}

/** 在动画版（*-anime）与写实版之间按偏好选图，缺其中一版时自动回落另一版 */
export function resolvePortraitVariant(
  key: string,
  style: PortraitStyle = portraitStylePref(),
): AssetId | undefined {
  const baseKey = key.endsWith("-anime") ? key.slice(0, -"-anime".length) : key;
  const animeKey = `${baseKey}-anime`;
  if (style === "anime") {
    return generatedPortraitOf(animeKey) ?? generatedPortraitOf(baseKey);
  }
  return generatedPortraitOf(baseKey) ?? generatedPortraitOf(animeKey);
}

/**
 * 人物 → 肖像（默认优先动画版，可在设置或 NPC 名册切换写实版）。
 *
 * 只认独立发布的 portrait.generated.*（864×1152，3:4）；原作 avatars 图集是 450×450 的方形图形纹章，
 * 自带装饰边框、比例也对不上 3:4 头像格，一律不再当头像用（用户 2026-12-04 定的：头像都用写实立绘）。
 * 优先读取人物卡保存的 portraitId；没有时使用原设专属立绘，最后由调用方显示首字占位。
 * 玩家单独生成的肖像由 Portrait 优先显示。
 */
export function portraitOf(
  npc: string | null | undefined,
  context?: {
    readonly name?: string | undefined;
    readonly pronoun?: string | undefined;
    readonly portraitId?: string | null | undefined;
  },
): AssetId | undefined {
  if (!npc) return undefined;
  const portraitId = context?.portraitId ?? npcPortraitIdOf(npc);
  if (portraitId) {
    const portrait = resolvePortraitVariant(portraitId);
    if (portrait) return portrait;
  }
  const moduleName =
    npc === "board-custom-lo-garage-1"
      ? "老韩"
      : npc === "board-custom-lo-debt-1"
        ? "铁钳"
        : undefined;
  // 改过名的模块 NPC 不继承原设立绘
  if (moduleName && context?.name && context.name !== moduleName) return undefined;
  const key =
    npc === "v" && (context?.pronoun === "他" || context?.name === "文森特") ? "v-male" : npc;
  return resolvePortraitVariant(key);
}

const ORIGINAL_CHARACTER_PORTRAIT_KEYS = [
  "sample-lo",
  "sample-qingyi",
  "sample-linling",
  "sample-alexei",
  "sample-carmen",
  "sample-mingyuan",
] as const;

const DEFAULT_CHARACTER_PORTRAITS = [
  ...(["female", "male"] as const).flatMap((gender) =>
    (["street-kid", "nomad", "corpo"] as const).map((origin) => ({
      key: gender === "male" ? "v-male" : "v",
      card: buildVCharacterCard(gender, origin),
    })),
  ),
  ...sampleCharacters.slice(1).flatMap((card, index) => {
    const key = ORIGINAL_CHARACTER_PORTRAIT_KEYS[index];
    return key ? [{ key, card }] : [];
  }),
];

/** 默认角色须保持原设姓名、外貌与代词；同名改造角色不会继承原设肖像。 */
export function characterPortraitOf(character: {
  readonly name: string | null;
  readonly look?: string | undefined;
  readonly pronoun?: string | undefined;
  readonly visual?: {
    readonly look?: string | undefined;
    readonly pronoun?: string | undefined;
  } | null;
}): AssetId | undefined {
  const look = character.look ?? character.visual?.look;
  const pronoun = character.pronoun ?? character.visual?.pronoun;
  const match = DEFAULT_CHARACTER_PORTRAITS.find(
    ({ card }) =>
      card.name === character.name &&
      card.look === look &&
      (pronoun === undefined || card.pronoun === pronoun),
  );
  return match ? generatedPortraitOf(match.key) : undefined;
}

/** 从物化实例 ID（wpn:<baseId>:<seq> 或 chip:<baseId>:<seq>）提取基础模板 ID */
export function baseWeaponIdOf(id: string): string {
  const match = /^(?:wpn|chip):([^:]+):\d+$/.exec(id);
  return match?.[1] ?? id;
}

const VALID_ASSET_ID_SET: ReadonlySet<string> = new Set(ASSET_IDS);

function asValidAssetId(id: string | null | undefined): AssetId | undefined {
  if (!id) return undefined;
  return VALID_ASSET_ID_SET.has(id) ? (id as AssetId) : undefined;
}

interface CustomGearArtRecord {
  readonly baseId?: string | undefined;
  readonly imageKey?: string | undefined;
  readonly art?: AssetId | undefined;
  readonly customImage?: string | undefined;
  readonly fallback?: AssetId | undefined;
}

const customGearArt = new Map<string, CustomGearArtRecord>();
const viewGearArt = new Map<string, CustomGearArtRecord>();
let hasActiveGearView = false;

/** 武器类别 → 同类默认官方图标（自建武器未选图时自动兜底） */
const DEFAULT_WEAPON_ART: Readonly<Record<string, AssetId>> = {
  pistol: "weaponArt.unity",
  revolver: "weaponArt.overture",
  smg: "weaponArt.shigure",
  assaultRifle: "weaponArt.copperhead",
  shotgun: "weaponArt.carnage",
  precisionRifle: "weaponArt.achilles",
  sniperRifle: "weaponArt.nekomata",
  lmg: "weaponArt.defender",
  blade: "weaponArt.katana",
  blunt: "weaponArt.baseballBat",
};

/** 服装部位 → 同类默认官方图标 */
const DEFAULT_CLOTHING_ART: Readonly<Record<string, AssetId>> = {
  head: "itemArt.tacticalHelmet",
  face: "itemArt.mirrorShades",
  outer: "itemArt.streetJacket",
  inner: "itemArt.streetTee",
  legs: "itemArt.cargoPants",
  feet: "itemArt.combatBoots",
};

/** 改装槽位 → 同类默认官方图标 */
const DEFAULT_MOD_ART: Readonly<Record<string, AssetId>> = {
  muzzle: "itemArt.strixSilencer",
  scope: "itemArt.kanetsuguScope",
  plugin: "itemArt.modBigMag",
};

/** 义体分类 / 槽位 → 同类默认官方图标 */
const DEFAULT_CYBERWARE_ART: Readonly<Record<string, AssetId>> = {
  chassis: "cyberArt.metalSkin",
  cyberdeck: "cyberArt.militechParaline",
  spineDrive: "cyberArt.dynalarSandevistan",
  optics: "cyberArt.kiroshiMk1",
  arms: "cyberArt.mantisBlades",
  legDrive: "cyberArt.reinforcedTendons",
  skinArmor: "cyberArt.subdermalArmor",
  neural: "cyberArt.bioconductor",
  sensory: "cyberArt.atomicSensors",
  torso: "cyberArt.biomonitor",
  extremities: "cyberArt.smartLink",
  lifestyle: "cyberArt.tygerTattoo",
  os: "cyberArt.militechParaline",
  eyes: "cyberArt.kiroshiMk1",
  legs: "cyberArt.reinforcedTendons",
  integumentary: "cyberArt.subdermalArmor",
  frontalCortex: "cyberArt.bioconductor",
  nervous: "cyberArt.kerenzikov",
  circulatory: "cyberArt.biomonitor",
  skeleton: "cyberArt.titaniumBones",
  hands: "cyberArt.smartLink",
};

interface ItemArtInfo {
  readonly name?: string | null | undefined;
  readonly kind?: string | null | undefined;
  readonly category?: string | null | undefined;
  readonly clothingSlot?: string | null | undefined;
  readonly modSlot?: string | null | undefined;
  readonly suppressant?: boolean | undefined;
  readonly chipContentId?: string | null | undefined;
  readonly chipStorage?: boolean | undefined;
  readonly chipDevice?: string | null | undefined;
  readonly braindanceDevice?: inventoryRules.ItemDef["braindanceDevice"] | null | undefined;
}

const NAMED_MISC_ART: readonly (readonly [RegExp, AssetId])[] = [
  [/屏蔽袋|法拉第|faraday/i, "itemArt.faradayPouch"],
  [/背包|旅行袋|行李袋|装备袋|duffel|backpack/i, "itemArt.heavyDuffelPack"],
  [/芯片|晶片|数据片|超梦(?:卷|原片|载体)|shard|data.?chip/i, "itemArt.shard"],
  [/门禁卡|钥匙卡|通行卡|keycard/i, "itemArt.clonedKeycard"],
  [/警徽|警员证|ncpd.*badge/i, "itemArt.ncpdBadge"],
  [/工牌|证件|通行证|badge|credential/i, "itemArt.corpoBadge"],
  [/手机|通讯器|电话|phone|communicator/i, "itemArt.holoPhone"],
  [/急救包|医疗包|医药箱|med.?kit|first.?aid/i, "itemArt.medKit"],
  [/开锁器|撬锁|开锁工具|lockpick/i, "itemArt.lockpickSet"],
  [/工具箱|工具包|维修工具|tool.?kit/i, "itemArt.toolKit"],
  [/信号干扰|干扰器|jammer/i, "itemArt.signalJammer"],
  [/信标|定位器|追踪器|beacon|tracker/i, "itemArt.relayBeacon"],
  [/望远镜|单筒镜|monocular|binocular/i, "itemArt.thermalMonocular"],
  [/项链|金链|necklace|gold.?chain/i, "itemArt.goldChain"],
];

const NAMED_CONSUMABLE_ART: readonly (readonly [RegExp, AssetId])[] = [
  [/香烟|卷烟|雪茄|cigarette|cigar/i, "itemArt.synthCigs"],
  [/咖啡|coffee/i, "itemArt.coffee"],
  [/酒|啤酒|whisk|vodka|liquor|beer/i, "itemArt.realLiquor"],
  [/可乐|汽水|饮料|苏打|nicola|cola|soda|drink/i, "itemArt.nicola"],
  [
    /热狗|汉堡|三明治|口粮|食物|食品|零食|hot.?dog|burger|sandwich|ration|food/i,
    "itemArt.hawtdawg",
  ],
];

export function fallbackItemArtFor(info: ItemArtInfo): AssetId {
  // 只从物件本身的名称与结构能力挑示意图，避免描述中提到其他物件造成串图。
  const name = info.name?.trim() ?? "";
  const named = (CONTENT_ITEMS as readonly inventoryRules.ItemDef[]).find(
    (item) => item.kind === info.kind && item.name === name,
  );
  if (named && ITEM_ART[named.id]) return ITEM_ART[named.id] as AssetId;
  if (info.kind === "weapon") {
    if (info.category === "blade" && /匕首|短刀|飞刀|小刀|knife|dagger/i.test(name)) {
      return "weaponArt.knife";
    }
    if (info.category === "blunt" && /锤|hammer/i.test(name)) return "weaponArt.sledgehammer";
    if (info.category === "blunt" && /警棍|短棍|baton/i.test(name)) return "weaponArt.baton";
    return (info.category ? DEFAULT_WEAPON_ART[info.category] : undefined) ?? "weaponArt.unity";
  }
  if (info.kind === "clothing") {
    return (
      (info.clothingSlot ? DEFAULT_CLOTHING_ART[info.clothingSlot] : undefined) ??
      "itemArt.streetJacket"
    );
  }
  if (info.kind === "healing") {
    return info.suppressant ? "itemArt.psychoSuppressant" : "itemArt.maxdoc";
  }
  if (info.kind === "grenade") {
    if (/烟雾|smoke/i.test(name)) return "itemArt.smokeGrenade";
    if (/电磁|emp/i.test(name)) return "itemArt.emp";
    if (/燃烧|incendiary/i.test(name)) return "itemArt.incendiary";
    if (/闪光|震撼|flash/i.test(name)) return "itemArt.flashbang";
    if (/侦察|recon/i.test(name)) return "itemArt.recon";
    return "itemArt.frag";
  }
  if (info.kind === "mod") {
    return (info.modSlot ? DEFAULT_MOD_ART[info.modSlot] : undefined) ?? "itemArt.modBigMag";
  }
  if (info.kind === "misc") {
    if (info.braindanceDevice || info.chipDevice) return "notify.inventory";
    if (info.chipContentId || info.chipStorage) return "itemArt.shard";
  }
  const namedArt = (info.kind === "consumable" ? NAMED_CONSUMABLE_ART : NAMED_MISC_ART).find(
    ([pattern]) => pattern.test(name),
  );
  return namedArt?.[1] ?? "notify.inventory";
}

export function fallbackCyberwareArtFor(info: {
  readonly category?: string | null | undefined;
  readonly slot?: string | null | undefined;
}): AssetId {
  return (
    (info.category ? DEFAULT_CYBERWARE_ART[info.category] : undefined) ??
    (info.slot ? DEFAULT_CYBERWARE_ART[info.slot] : undefined) ??
    "cyberArt.biomonitor"
  );
}

/** 登记单个自建武器/物品的图标信息（支持官方图、本地上传图与同类自动兜底） */
export function registerCustomItemArt(
  item: ItemArtInfo & {
    readonly id: string;
    readonly art?: string | null | undefined;
    readonly customImage?: string | null | undefined;
  },
): void {
  const validArt = asValidAssetId(item.art);
  const customImage =
    typeof item.customImage === "string" && item.customImage.startsWith("data:image/")
      ? item.customImage
      : undefined;
  if (customImage) setCustomImageDataUrl(item.id, customImage);
  else deleteCustomImageDataUrl(item.id);
  const fallback =
    ITEM_ART[item.id] === undefined &&
    (item.kind || item.category || item.clothingSlot || item.modSlot)
      ? fallbackItemArtFor(item)
      : undefined;
  if (validArt || customImage || fallback) {
    customGearArt.set(item.id, { art: validArt, customImage, fallback });
  } else {
    customGearArt.delete(item.id);
  }
}

/** 登记单个自建义体的图标信息（支持官方图、本地上传图与同类自动兜底） */
export function registerCustomCyberwareArt(cw: {
  readonly id: string;
  readonly category?: string | null | undefined;
  readonly slot?: string | null | undefined;
  readonly art?: string | null | undefined;
  readonly customImage?: string | null | undefined;
}): void {
  const validArt = asValidAssetId(cw.art);
  const customImage =
    typeof cw.customImage === "string" && cw.customImage.startsWith("data:image/")
      ? cw.customImage
      : undefined;
  if (customImage) setCustomImageDataUrl(cw.id, customImage);
  else deleteCustomImageDataUrl(cw.id);
  const fallback =
    ITEM_ART[cw.id] === undefined && (cw.category || cw.slot)
      ? fallbackCyberwareArtFor(cw)
      : undefined;
  if (validArt || customImage || fallback) {
    customGearArt.set(cw.id, { art: validArt, customImage, fallback });
  } else {
    customGearArt.delete(cw.id);
  }
}

/** 从局内 PlayerView 同步所有自建装备与义体的自定义图标，保证读档/跨设备打开即刻显示 */
export function syncCustomGearArtFromView(view: PlayerView | null | undefined): void {
  for (const id of viewGearArt.keys()) deleteCustomImageDataUrl(`view:${id}`);
  viewGearArt.clear();
  hasActiveGearView = Boolean(view);
  if (!view) return;
  const syncItem = (
    item: ItemArtInfo & {
      readonly id: string;
      readonly baseId?: string | null | undefined;
      readonly art?: string | null | undefined;
      readonly customImage?: string | null | undefined;
    },
  ) => {
    const baseId = item.baseId || baseWeaponIdOf(item.id);
    const customImage =
      typeof item.customImage === "string" && item.customImage.startsWith("data:image/")
        ? item.customImage
        : undefined;
    viewGearArt.set(item.id, {
      baseId,
      art: asValidAssetId(item.art),
      customImage,
      imageKey: `view:${item.id}`,
      fallback: ITEM_ART[item.id] || ITEM_ART[baseId] ? undefined : fallbackItemArtFor(item),
    });
  };
  for (const shop of view.shops) {
    for (const item of [...shop.shelf, ...shop.sell]) syncItem(item);
  }
  for (const group of view.safehouse.storage) {
    for (const item of group.items) syncItem(item);
  }
  for (const npc of view.npcs) {
    for (const item of npc.body?.gear ?? []) syncItem(item);
    for (const cw of npc.body?.scan?.chrome ?? []) {
      const customImage =
        typeof cw.customImage === "string" && cw.customImage.startsWith("data:image/")
          ? cw.customImage
          : undefined;
      viewGearArt.set(cw.id, {
        art: asValidAssetId(cw.art),
        customImage,
        imageKey: `view:${cw.id}`,
        fallback: ITEM_ART[cw.id] ? undefined : fallbackCyberwareArtFor({ slot: cw.slotId }),
      });
    }
  }
  for (const foe of view.combat.active?.foes ?? []) {
    for (const item of foe.carry) syncItem(item);
  }
  for (const drop of view.combat.loot) {
    for (const item of drop.items) syncItem(item);
  }
  for (const [id, detail] of Object.entries(view.inventory.details)) {
    syncItem({
      ...detail,
      id,
      name: view.names.items[id] ?? view.names.items[detail.baseId || id],
    });
  }
  for (const cw of view.cyberware) {
    viewGearArt.set(cw.id, {
      art: asValidAssetId(cw.art),
      customImage: cw.customImage ?? undefined,
      imageKey: `view:${cw.id}`,
      fallback: ITEM_ART[cw.id] ? undefined : fallbackCyberwareArtFor(cw),
    });
  }
}

export interface OfficialArtOption {
  readonly artId: AssetId;
  readonly label: string;
  readonly group: "weapon" | "item" | "cyberware";
  readonly subGroup: string;
}

let cachedOfficialArtOptions: readonly OfficialArtOption[] | undefined;

/** 构建去重后的官方 2077 装备与义体图标目录，供自建表单可视化挑选 */
export function officialGearArtOptions(): readonly OfficialArtOption[] {
  if (cachedOfficialArtOptions) return cachedOfficialArtOptions;
  const seen = new Set<AssetId>();
  const out: OfficialArtOption[] = [];

  for (const item of CONTENT_ITEMS as readonly inventoryRules.ItemDef[]) {
    const artId = ITEM_ART[item.id];
    if (!artId || seen.has(artId)) continue;
    seen.add(artId);
    const group: "weapon" | "item" = item.kind === "weapon" ? "weapon" : "item";
    const subGroup =
      item.kind === "weapon"
        ? (item.category ?? "pistol")
        : item.kind === "clothing"
          ? `clothing:${item.clothingSlot ?? "outer"}`
          : item.kind === "mod"
            ? `mod:${item.modSlot ?? "plugin"}`
            : item.kind;
    out.push({ artId, label: item.name, group, subGroup });
  }

  for (const cw of CONTENT_CYBERWARE as readonly cyberwareRules.CyberwareDef[]) {
    const artId = ITEM_ART[cw.id];
    if (!artId || seen.has(artId)) continue;
    seen.add(artId);
    out.push({
      artId,
      label: cw.name,
      group: "cyberware",
      subGroup: cw.category ?? cw.slot,
    });
  }

  cachedOfficialArtOptions = out;
  return out;
}

export function itemArtOf(
  item: string | null | undefined,
  baseId?: string | null | undefined,
): GearArtId | undefined {
  if (!item) return undefined;
  const records = hasActiveGearView ? viewGearArt : customGearArt;
  const base = baseId || records.get(item)?.baseId || baseWeaponIdOf(item);
  const custom = records.get(item) ?? records.get(base);
  if (custom?.customImage) {
    const key = custom.imageKey ?? (records.has(item) ? item : base);
    return setCustomImageDataUrl(key, custom.customImage);
  }
  if (custom?.art) return custom.art;
  const exact = ITEM_ART[item] ?? ITEM_ART[base];
  if (exact) return exact;
  if (
    item.startsWith("chip:") ||
    item.startsWith("shard-") ||
    item.startsWith("carrier-") ||
    base.startsWith("shard-")
  ) {
    return "itemArt.shard";
  }
  return custom?.fallback;
}

/** 当前图是否只是同类示意图，供检视卡避免把兜底图当作物件实图。 */
export function itemArtIsFallback(item: string | null | undefined): boolean {
  if (!item) return false;
  const records = hasActiveGearView ? viewGearArt : customGearArt;
  const base = records.get(item)?.baseId || baseWeaponIdOf(item);
  const custom = records.get(item) ?? records.get(base);
  if (custom?.customImage || custom?.art || ITEM_ART[item] || ITEM_ART[base]) return false;
  return itemArtOf(item) !== undefined;
}

/** 武器 ID 与副标题 → 右下角 HUD 用的高对比 2077 单色武器轮廓剪影 */
export function weaponHudIconOf(id: string, subLabel?: string): AssetId {
  const low = baseWeaponIdOf(id).toLowerCase();
  if (
    low.includes("knife") ||
    low.includes("cleaver") ||
    low === "blue-fang" ||
    low === "fang" ||
    low === "headhunter" ||
    low === "stinger"
  ) {
    return "weapon.knife";
  }
  if (subLabel?.includes("刀剑")) {
    if (
      low.includes("katana") ||
      low === "wakizashi" ||
      low === "errata" ||
      low === "jinchu-maru" ||
      low === "byakko" ||
      low === "satori" ||
      low === "scalpel"
    ) {
      return "weapon.katana";
    }
    return "weapon.longBlade";
  }
  if (subLabel?.includes("钝器")) {
    return low.includes("hammer") || low.includes("sasquatch") ? "weapon.hammer" : "weapon.club";
  }
  if (subLabel?.includes("左轮手枪")) {
    return subLabel.includes("技术") ? "weapon.revolverTech" : "weapon.revolverPower";
  }
  if (subLabel?.includes("手枪")) {
    return "weapon.pistolPower";
  }
  if (subLabel?.includes("冲锋枪")) {
    return subLabel.includes("智能") ? "weapon.smgSmart" : "weapon.smgPower";
  }
  if (subLabel?.includes("精准步枪") || subLabel?.includes("突击步枪")) {
    return subLabel.includes("技术") ? "weapon.riflePrecisionTech" : "weapon.riflePrecision";
  }
  if (subLabel?.includes("狙击步枪")) {
    return subLabel.includes("智能") ? "weapon.sniperSmart" : "weapon.sniper";
  }
  if (subLabel?.includes("霰弹枪")) {
    if (subLabel.includes("智能")) return "weapon.shotgunSmart";
    if (subLabel.includes("技术")) return "weapon.shotgunDoubleTech";
    return "weapon.shotgunPower";
  }
  if (subLabel?.includes("轻机枪")) {
    return "weapon.lightMachine";
  }
  return "weapon.pistol";
}

export interface BackdropQuery {
  readonly location: string | null | undefined;
  readonly locationName?: string | null | undefined;
  readonly district?: string | null | undefined;
  readonly period?: "dawn" | "day" | "dusk" | "night" | undefined;
}

const LOCATION_BACKDROPS: Readonly<Record<string, AssetId>> = {
  "lizzies-bar": "backdrop.lizziesBar",
  afterlife: "backdrop.afterlife",
  "megabuilding-h10": "backdrop.megabuildingH10",
  "tom-diner": "backdrop.littleChina",
  japantown: "backdrop.japantown",
  "coyote-cojo": "backdrop.coyoteCojo",
  "megabuilding-h4": "backdrop.arroyo",
  arroyo: "backdrop.arroyo",
  "corpo-plaza": "backdrop.corpoPlaza",
  "grand-imperial-mall": "backdrop.grandImperialMall",
  dogtown: "backdrop.dogtown",
  "regina-office": "backdrop.kabuki",
  "wakako-pachinko": "backdrop.wakakoPachinko",
  "kerry-estate": "backdrop.kerryEstate",
  badlands: "backdrop.badlands",
};

const KEYWORD_BACKDROPS: readonly (readonly [readonly string[], AssetId])[] = [
  [["丽姿", "lizzie"], "backdrop.lizziesBar"],
  [["来生", "afterlife"], "backdrop.afterlife"],
  [["h10", "超级摩天楼", "megabuilding"], "backdrop.megabuildingH10"],
  [["野狼", "coyote"], "backdrop.coyoteCojo"],
  [["和歌子", "柏青哥", "wakako", "pachinko"], "backdrop.wakakoPachinko"],
  [["克里", "别墅", "kerry"], "backdrop.kerryEstate"],
  [["荒坂塔", "arasaka tower", "arasaka_tower"], "backdrop.arasakaTower"],
  [["绀碧", "konpeki"], "backdrop.konpekiPlaza"],
  [["全食品", "all foods", "all_foods"], "backdrop.allFoods"],
  [["大帝国", "grand imperial"], "backdrop.grandImperialMall"],
  [["太平洲教堂", "巫毒", "chapel", "voodoo"], "backdrop.pacificaChapel"],
  [["达科塔", "dakota"], "backdrop.dakotaWorkshop"],
  [["船长", "capitan"], "backdrop.elCapitan"],
  [["神父", "padre"], "backdrop.padresDen"],
  [["扭扭街", "jig-jig", "jigjig", "jig_jig"], "backdrop.jigJigStreet"],
  [["油田", "oil field", "oil_field"], "backdrop.oilFields"],
  [["流浪者营地", "营地", "nomad camp", "nomads_camp"], "backdrop.nomadCamp"],
  [["日本街", "japantown", "japan_town"], "backdrop.japantown"],
  [["宪章山", "charter hill", "charter_hill"], "backdrop.charterHill"],
  [["北橡", "north oak", "north_oak"], "backdrop.northOak"],
  [["公司广场", "corpo plaza", "corpo_plaza"], "backdrop.corpoPlaza"],
  [["市中心", "downtown"], "backdrop.downtown"],
  [["谷地", "glen"], "backdrop.glen"],
  [["美泉", "wellspring"], "backdrop.wellsprings"],
  [["丽景", "vista del rey", "vista_del_rey"], "backdrop.vistaDelRey"],
  [["河谷", "阿罗约", "arroyo"], "backdrop.arroyo"],
  [["科罗纳多", "rancho coronado", "rancho_coronado"], "backdrop.ranchoCoronado"],
  [["海景", "coastview"], "backdrop.coastview"],
  [["西风庄园", "west wind", "west_wind"], "backdrop.westWind"],
  [["地铁", "ncart", "metro"], "backdrop.ncart"],
];

const DISTRICT_BACKDROPS: Readonly<Record<string, AssetId>> = {
  狗镇: "backdrop.dogtown",
  dogtown: "backdrop.dogtown",
  沃森: "backdrop.watson",
  watson: "backdrop.watson",
  威斯特布鲁克: "backdrop.westbrook",
  威斯布鲁克: "backdrop.westbrook",
  westbrook: "backdrop.westbrook",
  海伍德: "backdrop.heywood",
  heywood: "backdrop.heywood",
  市政中心: "backdrop.cityCenter",
  市中心: "backdrop.cityCenter",
  city_center: "backdrop.cityCenter",
  太平洲: "backdrop.pacifica",
  pacifica: "backdrop.pacifica",
  圣多明戈: "backdrop.santoDomingo",
  santo_domingo: "backdrop.santoDomingo",
  恶土: "backdrop.badlands",
  badlands: "backdrop.badlands",
};

/** 当前地点与时段 → 正文背景图；按固定地点 → 街区/地标关键词 → 城区 → 夜之城全景逐级匹配 */
export function backdropOf({ location, locationName, district, period }: BackdropQuery): AssetId {
  const isDay = period === "day" || period === "dawn";
  if (location === "kabuki-market") {
    return isDay ? "backdrop.watKabDay" : "backdrop.watKabNight";
  }
  if (location === "vik-clinic") {
    return isDay ? "backdrop.watLchDay" : "backdrop.watLchNight";
  }
  if (location) {
    const hit = LOCATION_BACKDROPS[location];
    if (hit) return hit;
  }

  const probe = `${location ?? ""} ${locationName ?? ""}`.toLowerCase();
  if (probe.trim()) {
    if (probe.includes("歌舞伎") || probe.includes("kabuki")) {
      return isDay ? "backdrop.watKabDay" : "backdrop.watKabNight";
    }
    if (
      probe.includes("小唐人街") ||
      probe.includes("little china") ||
      probe.includes("little_china")
    ) {
      return isDay ? "backdrop.watLchDay" : "backdrop.watLchNight";
    }
    if (probe.includes("北区") || probe.includes("northside")) {
      return isDay ? "backdrop.watNidDay" : "backdrop.watNidNight";
    }
    if (probe.includes("荒坂海滨") || probe.includes("waterfront")) {
      return isDay ? "backdrop.watAwfDay" : "backdrop.watAwfNight";
    }
    for (const [words, id] of KEYWORD_BACKDROPS) {
      if (words.some((w) => probe.includes(w))) return id;
    }
  }

  if (district) {
    const trimmed = district.trim();
    const byKey = DISTRICT_BACKDROPS[trimmed.toLowerCase()] ?? DISTRICT_BACKDROPS[trimmed];
    if (byKey) return byKey;
  }

  for (const [key, id] of Object.entries(DISTRICT_BACKDROPS)) {
    if (probe.includes(key)) return id;
  }

  return "menu.nightCity";
}
