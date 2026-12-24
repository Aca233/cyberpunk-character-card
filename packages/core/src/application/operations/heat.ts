import { stateOf } from "../../domains";
import { defineOperationModule } from "../../kernel/system";

import { type CombatState, EVIDENCE_STARS } from "../../systems/combat";
import type { EconomyState } from "../../systems/economy";
import type { HackingState } from "../../systems/hacking";
import {
  applyBounty,
  applyEvent,
  applyHeat,
  applyRelief,
  clearMisdemeanorWarrants,
  noticeRise,
  recordWarrant,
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
  HeatStateSchema,
} from "../../systems/heat/schema";
import { heatStatus } from "../../systems/heat/status";
import { heatThreats } from "../../systems/heat/threats";
import { heatView } from "../../systems/heat/view";
import { itemCatalog, withWorldObjects } from "../../systems/inventory/apply";
import type { InventoryState } from "../../systems/inventory/schema";
import { deathKnown, type NpcState } from "../../systems/npc";
import { locationCatalog, type WorldClockState } from "../../systems/world";

function districtOf(
  location: string | null,
  data: Readonly<Record<string, unknown>>,
): string | null {
  if (location === null) return null;
  return locationCatalog(data).get(location)?.district ?? null;
}

function isFaceConcealed(
  inventory: InventoryState,
  data: Readonly<Record<string, unknown>>,
): boolean {
  const catalog = itemCatalog(withWorldObjects(data, inventory.objects));
  return Object.values(inventory.clothing).some((id) => {
    if (!id) return false;
    const def = inventory.objects[id]?.definition ?? catalog.get(id);
    return def?.stealthTags?.includes("face-conceal") === true;
  });
}

/** 警方布控与通缉案底：事件按对象、是否遮面、声学动静与城区推导，街头布控随隐匿撤警，重罪案底持久留存 */
export const heatOperations = defineOperationModule<
  HeatState,
  EventCommand | HeatCommand | BountyCommand,
  HeatRelief
>({
  id: "heat",
  queries: ["world", "economy", "combat", "npc", "factions", "inventory", "hacking"],
  commands: { event: EventCommandSchema, heat: HeatCommandSchema, bounty: BountyCommandSchema },
  internal: { "heat.relief": HeatReliefSchema },
  apply(draft, command, ctx) {
    const district = districtOf(ctx.read<WorldClockState>("world").location, ctx.data);
    const faceConcealed = isFaceConcealed(ctx.read<InventoryState>("inventory"), ctx.data);
    if (command.type === "heat")
      return applyHeat(draft, command, ctx.now, {
        district,
        data: ctx.data,
        eddies: ctx.read<EconomyState>("economy").eddies,
        faceConcealed,
        hasDeck: ctx.read<HackingState>("hacking").deck !== null,
      });
    if (command.type === "bounty")
      return applyBounty(draft, command, ctx.now, {
        npcs: ctx.read<NpcState>("npc").npcs,
        eddies: ctx.read<EconomyState>("economy").eddies,
      });
    if (command.type === "heat.relief") return applyRelief(draft, command);
    return applyEvent(draft, command, district, ctx.now, ctx.data, { faceConcealed });
  },
  on: {
    "world.arrived": (draft) => {
      draft.hideoutSince = null;
    },
    "trade.fine": (draft, ctx) => {
      clearMisdemeanorWarrants(draft, ctx.now, "缴纳罚金结案");
      applyRelief(draft, { type: "heat.relief", reason: "缴纳罚款" });
    },
    "npc.died": (draft, ctx) => {
      const npcs = ctx.read<NpcState>("npc").npcs;
      for (const b of draft.bounties ?? []) {
        if (b.resolvedAt === null && b.hunter !== null) {
          const card = npcs[b.hunter];
          // 仅在玩家已知晓该猎人身亡时自动清空；未知离屏死亡保留投影防剧透
          if (card && !card.alive && deathKnown(card)) {
            b.hunter = null;
          }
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
    // combat 先结算录像；只处理本次时间跨度内入库的证据，后续推进不重复加压
    const evidence = ctx
      .read<CombatState>("combat")
      .footage.filter(
        (f) =>
          f.fired === "evidence" &&
          f.firedAt !== null &&
          f.firedAt > span.from &&
          f.firedAt <= span.to,
      );
    const arrivals = new Map<number, (string | null)[]>();
    for (const f of evidence) {
      if (f.firedAt === null) continue;
      const districts = arrivals.get(f.firedAt) ?? [];
      districts.push(f.district);
      arrivals.set(f.firedAt, districts);
    }
    for (const [at, districts] of [...arrivals].sort(([a], [b]) => a - b)) {
      tickHeat(draft, { from, to: at }, null, hideout);
      from = at;
      const before = shownStars(draft.stars);
      draft.stars = Math.min(HEAT_MAX, draft.stars + districts.length * EVIDENCE_STARS);
      draft.lastSeenAt = at;
      draft.decayedAt = at;
      if (draft.hideoutSince !== null) draft.hideoutSince = at;
      noticeRise(draft, before, shownStars(draft.stars), at);
      // 录像归属拍摄现场，不是证据入库时玩家恰好所在的城区。
      for (const origin of new Set(districts)) {
        recordWarrant(draft, {
          at,
          district: origin,
          severity: "felony",
          reason: "现场监控录像移交 NCPD 证物库立案",
          identified: true,
          securityTier: 2,
        });
      }
    }
    tickHeat(draft, { from, to: span.to }, district, hideout);
  },
  rules: [eventRules, heatRules],
  sections: [
    {
      order: 171,
      title: "赏金猎人幕后现状",
      render: ({ world }) => {
        const heat = HeatStateSchema.parse(stateOf(world, "heat") ?? {});
        const npcs = (stateOf(world, "npc") as NpcState | undefined)?.npcs ?? {};
        const lines = (heat.bounties ?? []).flatMap((b) => {
          if (b.resolvedAt !== null || b.hunter === null) return [];
          const card = npcs[b.hunter];
          if (!card || card.alive || deathKnown(card)) return [];
          return [
            `- 悬赏 ${b.id} 的赏金猎人 ${card.name}（${b.hunter}）已在屏幕外身亡，玩家尚不知情；对方不再主动追杀，合适时可换新猎人或让玩家获知死讯`,
          ];
        });
        return lines.length > 0 ? lines.join("\n") : undefined;
      },
    },
  ],
  threats: heatThreats,
  events: heatEvents,
  view: { key: "heat", project: heatView },
  status: heatStatus,
});
