import { z } from "zod";
import { stateOf } from "../../domains";
import type { ViewContext } from "../../kernel/system";
import { EconomyStateSchema, WEALTH_TIER_META, type WealthTier } from "./schema";

const HomesProbeSchema = z
  .object({
    homes: z
      .array(
        z.object({
          id: z.string(),
          tenure: z.string().optional(),
        }),
      )
      .default([]),
  })
  .catch({ homes: [] });

const VehiclesProbeSchema = z
  .object({
    vehicles: z
      .array(z.object({ model: z.string(), abandoned: z.boolean().optional() }))
      .default([]),
  })
  .catch({ vehicles: [] });

const TraumaProbeSchema = z
  .object({
    tier: z.enum(["none", "silver", "platinum"]).default("none"),
    paidUntil: z.number().nullable().default(null),
  })
  .catch({ tier: "none", paidUntil: null });

export interface WealthStandingView {
  readonly tier: WealthTier;
  readonly label: string;
  readonly summary: string;
  readonly assets: readonly string[];
}

function vehiclePriceMap(data: Readonly<Record<string, unknown>>): ReadonlyMap<string, number> {
  const map = new Map<string, number>();
  if (!Array.isArray(data.vehicles)) return map;
  for (const row of data.vehicles) {
    if (
      typeof row === "object" &&
      row !== null &&
      typeof (row as { id?: unknown }).id === "string" &&
      typeof (row as { price?: unknown }).price === "number"
    ) {
      map.set((row as { id: string }).id, (row as { price: number }).price);
    }
  }
  return map;
}

export function computeWealthStanding(
  world: ViewContext["world"],
  data: Readonly<Record<string, unknown>>,
): WealthStandingView {
  const eddies = EconomyStateSchema.parse(stateOf(world, "economy")).eddies;
  const homes = HomesProbeSchema.parse(stateOf(world, "safehouse") ?? {}).homes;
  const vehicles = VehiclesProbeSchema.parse(stateOf(world, "travel") ?? {}).vehicles.filter(
    (v) => !v.abandoned,
  );
  const trauma = TraumaProbeSchema.parse(stateOf(world, "trauma") ?? {});
  const traumaActive =
    trauma.tier !== "none" && (trauma.paidUntil === null || trauma.paidUntil > world.time);

  const carPrices = vehiclePriceMap(data);
  const topCarPrice = vehicles.reduce((max, v) => Math.max(max, carPrices.get(v.model) ?? 0), 0);
  const ownsCorpoApt = homes.some((h) => h.id === "apartment-corpo-plaza");
  const ownsUpscaleApt = homes.some(
    (h) => h.id === "apartment-glen" || h.id === "apartment-japantown",
  );
  const ownedHomeCount = homes.filter((h) => h.tenure !== "rented").length;

  const assets: string[] = [];
  if (ownsCorpoApt) assets.push("公司广场豪宅");
  else if (ownsUpscaleApt) assets.push("自有高档公寓");
  else if (ownedHomeCount > 0) assets.push("自有落脚点");
  if (topCarPrice >= 90_000) assets.push("顶级超跑");
  else if (topCarPrice >= 50_000) assets.push("高档座驾");
  else if (vehicles.length > 0) assets.push("自有载具");
  if (traumaActive && trauma.tier === "platinum") assets.push("创伤白金卡");
  else if (traumaActive && trauma.tier === "silver") assets.push("创伤银卡");

  let tier: WealthTier;
  if (eddies >= 100_000 || ownsCorpoApt || (eddies >= 60_000 && topCarPrice >= 90_000)) {
    tier = "mogul";
  } else if (
    eddies >= 35_000 ||
    ownsUpscaleApt ||
    topCarPrice >= 55_000 ||
    (traumaActive && trauma.tier === "platinum")
  ) {
    tier = "affluent";
  } else if (eddies >= 8_000 || topCarPrice >= 25_000 || ownedHomeCount >= 2) {
    tier = "comfortable";
  } else if (eddies >= 1_000 || vehicles.length > 0) {
    tier = "scraping";
  } else {
    tier = "broke";
  }

  return {
    tier,
    ...WEALTH_TIER_META[tier],
    assets,
  };
}

/** 玩家可见的欧元与夜之城身家阶层 */
export function moneyView({ world, data }: ViewContext) {
  const economy = EconomyStateSchema.parse(stateOf(world, "economy"));
  return {
    eddies: economy.eddies,
    wealth: computeWealthStanding(world, data),
  };
}
