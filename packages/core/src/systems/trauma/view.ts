import { districtLawFor } from "../../district-laws";
import { stateOf } from "../../domains";
import type { ViewContext } from "../../kernel/system";
import type { CombatState } from "../combat/schema";
import type { EconomyState } from "../economy/schema";
import type { HealthState } from "../health/schema";
import type { HeatState } from "../heat/schema";
import { formatGameTime, locationCatalog, WorldClockStateSchema, withSavedPlaces } from "../world";
import {
  dispatchCheck,
  isActive,
  membershipBlock,
  quoteTraumaMembership,
  type TraumaPurchase,
} from "./apply";
import { TRAUMA_PERIOD, TRAUMA_PRICES, TRAUMA_TIER_LABELS, TraumaStateSchema } from "./schema";

/** 同一套内核报价与资格分别投影保障待命、实际救援和会员办理。 */
export function traumaView({ world, data }: ViewContext) {
  const clock = WorldClockStateSchema.parse(stateOf(world, "world"));
  const places = locationCatalog(withSavedPlaces(data, world));
  const now = world.time;
  const state = TraumaStateSchema.parse(stateOf(world, "trauma"));
  const active = isActive(state, now);
  const condition = stateOf<HealthState>(world, "health").condition;
  const inCombat = stateOf<CombatState>(world, "combat").active !== null;
  const eddies = stateOf<EconomyState>(world, "economy").eddies;
  const district = clock.location === null ? null : (places.get(clock.location)?.district ?? null);
  const law = districtLawFor(data, district);
  const input = {
    tier: state.tier,
    active,
    condition,
    inCombat,
    district,
    stars: stateOf<HeatState>(world, "heat").stars,
    traumaCoverage: law?.traumaCoverage,
  };
  const rescue = dispatchCheck(input);
  const coverage = dispatchCheck({ ...input, condition: condition === "up" ? "down" : condition });
  const blocked = membershipBlock(condition, inCombat);
  const offers = (["silver", "platinum"] as const).map((tier) => {
    const action: TraumaPurchase = !active
      ? "join"
      : state.tier === tier
        ? "renew"
        : state.tier === "silver"
          ? "upgrade"
          : "join";
    const quote = quoteTraumaMembership(state, action, tier, now);
    const price = quote.ok ? quote.price : TRAUMA_PRICES[tier];
    const reason = !quote.ok
      ? quote.reason
      : (blocked ?? (eddies < price ? `余额不足，需要 ${price} 欧元，身上只有 ${eddies}` : null));
    return {
      tier,
      tierLabel: TRAUMA_TIER_LABELS[tier],
      action,
      label: quote.ok ? quote.label : `开通${TRAUMA_TIER_LABELS[tier]} 30 天`,
      quoteValid: quote.ok,
      price,
      until: formatGameTime(quote.ok ? quote.paidUntil : now + TRAUMA_PERIOD),
      available: reason === null,
      reason,
    };
  });
  const cancelReason = !active ? "没有有效会籍" : blocked;
  return {
    tier: state.tier,
    tierLabel: TRAUMA_TIER_LABELS[state.tier],
    active,
    until: active && state.paidUntil !== null ? formatGameTime(state.paidUntil) : null,
    remainingMinutes: active && state.paidUntil !== null ? state.paidUntil - now : 0,
    lapsed:
      state.lapsedAt === null || now - state.lapsedAt > 7 * 1440
        ? null
        : formatGameTime(state.lapsedAt),
    rescues: state.rescues,
    balanceDue: state.balanceDue ?? 0,
    lastRescue:
      state.lastRescue === null
        ? null
        : {
            at: formatGameTime(state.lastRescue.at),
            location:
              state.lastRescue.location === null
                ? null
                : (places.get(state.lastRescue.location)?.name ?? state.lastRescue.location),
            tierLabel: TRAUMA_TIER_LABELS[state.lastRescue.tier],
          },
    prices: TRAUMA_PRICES,
    coverage,
    rescue,
    offers,
    canCancel: cancelReason === null,
    cancelReason,
  };
}
