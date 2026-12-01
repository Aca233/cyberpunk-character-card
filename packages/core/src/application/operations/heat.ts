import { defineOperationModule } from "../../kernel/system";

import { type CombatState, EVIDENCE_STARS } from "../../systems/combat";
import type { EconomyState } from "../../systems/economy";
import {
  applyBounty,
  applyEvent,
  applyHeat,
  applyRelief,
  noticeRise,
  shownStars,
  tickHeat,
} from "../../systems/heat/apply";
import { heatEvents } from "../../systems/heat/events";
import { eventRules, heatRules } from "../../systems/heat/prompt";
import {
  type BountyCommand,
  BountyCommandSchema,
  type EventCommand,
  EventCommandSchema,
  HEAT_MAX,
  type HeatCommand,
  HeatCommandSchema,
  type HeatRelief,
  HeatReliefSchema,
  type HeatState,
} from "../../systems/heat/schema";
import { heatStatus } from "../../systems/heat/status";
import { heatThreats } from "../../systems/heat/threats";
import { heatView } from "../../systems/heat/view";
import type { NpcState } from "../../systems/npc";
import { locationCatalog, type WorldClockState } from "../../systems/world";

function districtOf(
  location: string | null,
  data: Readonly<Record<string, unknown>>,
): string | null {
  if (location === null) return null;
  return locationCatalog(data).get(location)?.district ?? null;
}

/** 警方热度：事件按目击和动静推导，随时间、换城区和贿赂下降；贿赂的钱交给欧元系统扣 */
export const heatOperations = defineOperationModule<
  HeatState,
  EventCommand | HeatCommand | BountyCommand,
  HeatRelief
>({
  id: "heat",
  queries: ["world", "economy", "combat", "npc", "factions"],
  commands: { event: EventCommandSchema, heat: HeatCommandSchema, bounty: BountyCommandSchema },
  internal: { "heat.relief": HeatReliefSchema },
  apply(draft, command, ctx) {
    const district = districtOf(ctx.read<WorldClockState>("world").location, ctx.data);
    if (command.type === "heat")
      return applyHeat(draft, command, ctx.now, {
        district,
        data: ctx.data,
        eddies: ctx.read<EconomyState>("economy").eddies,
      });
    if (command.type === "bounty")
      return applyBounty(draft, command, ctx.now, {
        npcs: ctx.read<NpcState>("npc").npcs,
        eddies: ctx.read<EconomyState>("economy").eddies,
      });
    if (command.type === "heat.relief") return applyRelief(draft, command);
    return applyEvent(draft, command, district, ctx.now, ctx.data);
  },
  on: {
    "world.arrived": (draft) => {
      draft.hideoutSince = null;
    },
    "trade.fine": (draft) => {
      applyRelief(draft, { type: "heat.relief", reason: "缴纳罚款" });
    },
    "npc.died": (draft, ctx) => {
      const npcs = ctx.read<NpcState>("npc").npcs;
      for (const b of draft.bounties ?? []) {
        if (b.resolvedAt === null && b.hunter !== null && npcs[b.hunter]?.alive === false) {
          b.hunter = null;
        }
      }
    },
  },
  tick(draft, span, ctx) {
    const district = districtOf(ctx.read<WorldClockState>("world").location, ctx.data);
    // 私聊等直接推钟入口可能没有此事实；缺省只延续已确认且尚未离开/暴露的躲藏。
    const hideout = typeof ctx.facts.hideout === "boolean" ? ctx.facts.hideout : undefined;
    // 证据按实际入库时间结算；躲藏也按相同的连续时间线推进。
    let from = span.from;
    // combat 先结算录像；只处理本次时间跨度内入库的证据，后续推进不重复涨星
    const evidence = ctx
      .read<CombatState>("combat")
      .footage.filter(
        (f) =>
          f.fired === "evidence" &&
          f.firedAt !== null &&
          f.firedAt > span.from &&
          f.firedAt <= span.to,
      );
    const arrivals = new Map<number, number>();
    for (const f of evidence) {
      if (f.firedAt === null) continue;
      arrivals.set(f.firedAt, (arrivals.get(f.firedAt) ?? 0) + 1);
    }
    for (const [at, count] of [...arrivals].sort(([a], [b]) => a - b)) {
      tickHeat(draft, { from, to: at }, null, hideout);
      from = at;
      const before = shownStars(draft.stars);
      draft.stars = Math.min(HEAT_MAX, draft.stars + count * EVIDENCE_STARS);
      draft.lastSeenAt = at;
      draft.decayedAt = at;
      if (draft.hideoutSince !== null) draft.hideoutSince = at;
      noticeRise(draft, before, shownStars(draft.stars), at);
    }
    tickHeat(draft, { from, to: span.to }, district, hideout);
  },
  rules: [eventRules, heatRules],
  threats: heatThreats,
  events: heatEvents,
  view: { key: "heat", project: heatView },
  status: heatStatus,
});
