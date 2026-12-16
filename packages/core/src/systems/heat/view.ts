import { stateOf } from "../../domains";
import type { ViewContext } from "../../kernel/system";
import { deathKnown, NpcStateSchema } from "../npc";
import { formatGameTime } from "../world";
import { openWarrants, pursuitLevelOf, shownStars } from "./apply";
import {
  EVENT_LABELS,
  HEAT_DECAY_MINUTES,
  HeatStateSchema,
  PURSUIT_LABELS,
  WARRANT_SEVERITY_LABELS,
} from "./schema";

/** 警方街头布控与在逃通缉案底（对外去星级化；stars 仅保留供内部兼容读数） */
export function heatView({ world }: ViewContext) {
  const heat =
    stateOf(world, "heat") === undefined ? null : HeatStateSchema.parse(stateOf(world, "heat"));
  const npcs = NpcStateSchema.parse(stateOf(world, "npc"));
  const stars = shownStars(heat?.stars ?? 0);
  const pursuit = heat ? pursuitLevelOf(heat) : ("none" as const);
  const enforcement =
    pursuit === "maxtac"
      ? ("maxtac" as const)
      : pursuit === "netwatch"
        ? ("netwatch" as const)
        : pursuit !== "none"
          ? ("ncpd" as const)
          : null;
  const warrants = (heat ? openWarrants(heat) : []).map((w) => ({
    id: w.id,
    district: w.district,
    severity: w.severity,
    severityLabel: WARRANT_SEVERITY_LABELS[w.severity],
    reason: w.reason,
    identified: w.identified,
    fine: w.fine,
    since: formatGameTime(w.at),
  }));
  return {
    stars,
    half: (heat?.stars ?? 0) % 1 !== 0,
    pursuit,
    pursuitLabel: PURSUIT_LABELS[pursuit],
    enforcement,
    lastSeen: heat?.lastSeenAt == null ? null : formatGameTime(heat.lastSeenAt),
    /** 未销除的在逃通缉档案 */
    warrants,
    identifiedWarrants: warrants.filter((w) => w.identified).length,
    /** 没了结的悬赏：不随时间消失 */
    bounties: (heat?.bounties ?? [])
      .filter((b) => b.resolvedAt === null)
      .map((b) => {
        const hunterCard = b.hunter === null ? undefined : npcs.npcs[b.hunter];
        const visibleHunter =
          b.hunter !== null && hunterCard !== undefined && deathKnown(hunterCard) ? null : b.hunter;
        return {
          id: b.id,
          reward: b.reward,
          reasons: b.reasons,
          hunter: visibleHunter,
          hunterName:
            visibleHunter === null ? null : (npcs.npcs[visibleHunter]?.name ?? visibleHunter),
          since: formatGameTime(b.at),
        };
      }),
    decayIn:
      heat && heat.stars > 0 && heat.decayedAt !== null
        ? Math.max(0, heat.decayedAt + HEAT_DECAY_MINUTES - world.time)
        : null,
    recent: (heat?.recent ?? [])
      .slice(-3)
      .reverse()
      .map((e) => ({
        at: formatGameTime(e.at),
        label: EVENT_LABELS[e.kind],
        delta: e.delta,
        reason: e.reason,
      })),
  };
}
