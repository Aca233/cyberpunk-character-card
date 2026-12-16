import { z } from "zod";
import { stateOf } from "../../domains";
import type { WorldReadModel } from "../../kernel/query";
import { locationCatalog } from "../world";

/**
 * 势力的入口经 phone → jobs → npc 又引回 inventory，这里不引用势力系统；
 * 和 shops.ts 读店主一样，只读算店价要用的几项：势力表的 id、名字、初始态度，和记下的态度、成员与火拼区
 */
const ATTITUDE_IDS = ["kos", "hostile", "neutral", "friendly", "family"] as const;
type AttitudeId = (typeof ATTITUDE_IDS)[number];
const FactionRowsSchema = z
  .array(
    z.object({
      id: z.string(),
      name: z.string(),
      initial: z.enum(ATTITUDE_IDS).default("neutral"),
    }),
  )
  .catch([]);
const StancesSchema = z
  .object({
    stances: z.record(z.string(), z.object({ attitude: z.enum(ATTITUDE_IDS) })).default({}),
    membership: z.object({ faction: z.string() }).nullable().default(null),
    contested: z.record(z.string(), z.object({ district: z.string() })).default({}),
  })
  .catch({ stances: {}, membership: null, contested: {} });

/**
 * 势力态度对店价的影响（用户 2026-10-31 选的「势力进机制」："态度影响店价"；本作改编，暂定，试玩时调）：
 * 乘在货架价上；null 是不卖给你
 */
export const ATTITUDE_PRICE: Readonly<Record<AttitudeId, number | null>> = {
  kos: null,
  hostile: 1.3,
  neutral: 1,
  friendly: 0.9,
  family: 0.8,
};

/** 正式成员在所属势力门店的内部价系数 */
export const MEMBER_PRICE_FACTOR = 0.75;

/** 城区处于地盘火拼争夺中时货路受阻的微涨系数 */
export const CONTESTED_PRICE_FACTOR = 1.15;

/** 这家店已知的经营者势力立场或争夺区波动。 */
export interface ShopMood {
  readonly faction: string;
  readonly name: string;
  /** 乘在货架价上的系数；null 是不卖 */
  readonly factor: number | null;
  /** 玩家是否是该势力的正式成员（享内部价） */
  readonly member?: boolean;
  /** 玩家是否靠遮面或势力伪装蒙混过关（避开敌对势力当场翻脸） */
  readonly disguised?: boolean;
  /** 所在城区是否处于火拼争夺中 */
  readonly contested?: boolean;
}

/** 只读人物卡上的所属势力，不引用 npc 的入口（npc 引用了 inventory） */
function keeperInfo(
  world: WorldReadModel,
  id: string | undefined,
): { readonly faction?: string; readonly met: boolean } {
  if (id === undefined) return { met: false };
  const npcs = (
    ("kind" in world ? world.inputs.npc : stateOf(world, "npc")) as
      | { npcs?: Record<string, { faction?: unknown; met?: unknown }> }
      | undefined
  )?.npcs;
  const card = npcs?.[id];
  const faction = card?.faction;
  return {
    ...(typeof faction === "string" && faction.length > 0 && faction !== "none" ? { faction } : {}),
    met: card?.met === true,
  };
}

/** 从玩家当前穿戴的衣物检查是否遮蔽面部及带有势力伪装（不引 ./apply 避免循环依赖） */
function playerDisguise(
  world: WorldReadModel,
  data: Readonly<Record<string, unknown>>,
): { readonly faceConcealed: boolean; readonly disguises: readonly string[] } {
  const inv = ("kind" in world ? world.inputs.inventory : stateOf(world, "inventory")) as
    | { readonly clothing?: Readonly<Record<string, string | null>> }
    | undefined;
  if (!inv?.clothing || !Array.isArray(data.items)) return { faceConcealed: false, disguises: [] };
  const wornIds = new Set(
    Object.values(inv.clothing).filter((id): id is string => typeof id === "string"),
  );
  if (wornIds.size === 0) return { faceConcealed: false, disguises: [] };
  let faceConcealed = false;
  const disguises: string[] = [];
  for (const raw of data.items) {
    if (typeof raw !== "object" || raw === null) continue;
    const item = raw as {
      readonly id?: unknown;
      readonly stealthTags?: unknown;
      readonly factionDisguise?: unknown;
    };
    if (typeof item.id !== "string" || !wornIds.has(item.id)) continue;
    if (Array.isArray(item.stealthTags) && item.stealthTags.includes("face-conceal")) {
      faceConcealed = true;
    }
    if (typeof item.factionDisguise === "string" && item.factionDisguise.length > 0) {
      disguises.push(item.factionDisguise);
    }
  }
  return { faceConcealed, disguises };
}

function matchesFactionDisguise(
  disguises: readonly string[],
  faction: { readonly id: string; readonly name: string },
): boolean {
  const fId = faction.id.toLowerCase();
  const fName = faction.name.trim();
  return disguises.some((raw) => {
    const d = raw.trim();
    if (!d) return false;
    return d.toLowerCase() === fId || fName.includes(d) || d.includes(fName);
  });
}

/**
 * 这家店/诊所受哪个势力的态度影响；中立、或者谁也不看的店是 undefined。
 * 优先认店主人物卡登记的所属势力，其次认门店/诊所显式声明的势力归属；不把城区地盘一刀切当作每家店的立场。
 */
export function shopMood(
  world: WorldReadModel,
  data: Readonly<Record<string, unknown>>,
  shop: {
    readonly location: string;
    readonly keeperNpc?: string | undefined;
    readonly faction?: string | undefined;
  },
): ShopMood | undefined {
  const state = StancesSchema.parse(stateOf(world, "factions") ?? {});
  const district = locationCatalog(data).get(shop.location)?.district;
  const contested = district !== undefined && state.contested[district] !== undefined;

  const rows = FactionRowsSchema.parse(data.factions);
  const keeper = keeperInfo(world, shop.keeperNpc);
  const ownId =
    rows.length > 0
      ? (keeper.faction ?? (shop.faction && shop.faction !== "none" ? shop.faction : undefined))
      : undefined;
  const def = ownId === undefined ? undefined : rows.find((f) => f.id === ownId);

  let base: ShopMood | undefined;
  if (def) {
    const attitude = state.stances[def.id]?.attitude ?? def.initial;
    const member =
      state.membership?.faction === def.id && attitude !== "kos" && attitude !== "hostile";
    if (member) {
      base = { faction: def.id, name: def.name, factor: MEMBER_PRICE_FACTOR, member: true };
    } else if (attitude === "kos" || attitude === "hostile") {
      const { faceConcealed, disguises } = playerDisguise(world, data);
      const wearsUniform = matchesFactionDisguise(disguises, def);
      // 蒙面+对应势力制服可混进敌对势力外围门店；未照面店主见不到脸或只见同派制服也不会当场按死敌驱逐
      const disguised =
        (faceConcealed && wearsUniform) ||
        (faceConcealed && !keeper.met && attitude === "kos") ||
        (wearsUniform && !keeper.met && attitude === "hostile");
      base = disguised
        ? { faction: def.id, name: def.name, factor: 1, disguised: true }
        : { faction: def.id, name: def.name, factor: ATTITUDE_PRICE[attitude] };
    } else if (attitude !== "neutral") {
      base = { faction: def.id, name: def.name, factor: ATTITUDE_PRICE[attitude] };
    }
  }

  if (!contested) return base;
  if (!base) {
    return {
      faction: "contested",
      name: `${district}地盘火拼`,
      factor: CONTESTED_PRICE_FACTOR,
      contested: true,
    };
  }
  if (base.factor === null) return base;
  return {
    ...base,
    factor: Number((base.factor * CONTESTED_PRICE_FACTOR).toFixed(2)),
    contested: true,
  };
}

/** 按势力态度折算一件货的价钱，舍到十位，最少 10 */
export function moodPrice(price: number, mood: ShopMood | undefined): number {
  if (mood?.factor == null) return price;
  return Math.max(10, Math.round((price * mood.factor) / 10) * 10);
}

/** 见面就打的势力的店不卖：给货架上的锁写原因 */
export function moodLock(mood: ShopMood | undefined): string | null {
  if (!mood || mood.factor !== null) return null;
  return `店主是${mood.name}的人，${mood.name}要你的命，拒绝交易`;
}
