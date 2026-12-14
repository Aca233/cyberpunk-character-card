import { stateOf } from "../domains";
import type { ApplyBatchResult, ApplyContext, Command } from "../kernel/system";
import type { WorldState } from "../kernel/world";
import { registry } from "../systems/registry";
import { autoMove, tripFact, tripWorldOf } from "../systems/travel";
import { locationForTravel, WorldClockStateSchema, withSavedPlaces } from "../systems/world";
import { type BuyProposal, BuyProposalSchema, type PurchaseQuote, purchaseQuote } from "./stages";

export interface CompletedPurchase {
  readonly proposal: BuyProposal;
  readonly quote: Extract<PurchaseQuote, { ok: true }>;
}

/** 按指令原有先后移动，不能把第二家店的出行挪到第一笔交易之前。 */
function applyMovement(world: WorldState, command: Command, ctx: ApplyContext): ApplyBatchResult {
  if (command.type !== "world" || command.location === undefined)
    return registry.applyCommands(world, [command], ctx);
  // 首访 poi:/ft: 或新建 {name, in, sub?} 地点都先在临时状态解析落点，统一走 autoMove 路程核算。
  const located = registry.applyCommands(world, [{ ...command, time: world.time }], ctx);
  if (!located.results[0]?.result.ok) return located;
  const beforePlaces = new Set(
    WorldClockStateSchema.parse(stateOf(world, "world")).places.map((p) => p.id),
  );
  const locatedClock = WorldClockStateSchema.parse(stateOf(located.world, "world"));
  const target = locatedClock.location;
  if (!target) return registry.applyCommands(world, [command], ctx);
  const newlySaved = locatedClock.places.find((p) => p.id === target && !beforePlaces.has(p.id));
  const data = withSavedPlaces(ctx.data ?? {}, located.world);
  const tripWorld = tripWorldOf(world);
  const move = autoMove(tripWorld, data, target);
  if (move.kind === "none") {
    const knownData = withSavedPlaces(ctx.data ?? {}, world);
    if (
      tripWorld.inCombat &&
      tripWorld.location !== null &&
      target !== tripWorld.location &&
      locationForTravel(knownData, tripWorld.location) !== undefined &&
      locationForTravel(knownData, target) !== undefined
    ) {
      return {
        world,
        patches: [],
        results: [{ command, result: { ok: false, reason: "战斗中走不开，不能先抵达异地成交" } }],
      };
    }
    return registry.applyCommands(world, [command], ctx);
  }
  const statedAt = typeof command.time === "number" ? command.time : world.time;
  if (move.kind === "near")
    return registry.applyCommands(
      world,
      [
        {
          ...command,
          time: Math.max(statedAt, world.time + move.minutes),
        },
      ],
      ctx,
    );
  const travel = registry.applyCommands(
    world,
    [
      {
        type: "travel",
        to: target,
        mode: move.trip.route.mode,
        ...(move.trip.route.vehicle ? { vehicle: move.trip.route.vehicle } : {}),
      },
    ],
    {
      ...ctx,
      data,
      facts: { ...ctx.facts, travel: tripFact(move.trip) },
    },
  );
  if (!travel.results[0]?.result.ok)
    return { ...travel, results: travel.results.map((r) => ({ ...r, command })) };
  // 把首次解析好的新地点/首访原作地点按原落点落盘，再同步正文描述的活动、相位与额外耗时（不重复解析 location，避免漂移到恶土/城区中心）
  const followups: Command[] = [
    ...(newlySaved ? [{ type: "world.savePlace" as const, place: newlySaved }] : []),
    {
      ...command,
      location: target,
      time: Math.max(statedAt, travel.world.time),
    },
  ];
  const arrival = registry.applyCommands(travel.world, followups, ctx);
  const failed = arrival.results.find((r) => !r.result.ok);
  if (failed) return { world, patches: [], results: arrival.results };
  return {
    world: arrival.world,
    patches: [...travel.patches, ...arrival.patches],
    results: [...travel.results, ...arrival.results],
  };
}

function commandProposal(command: Command): BuyProposal | undefined {
  if (
    command.type === "trauma" &&
    (command.action === "join" || command.action === "renew" || command.action === "upgrade")
  ) {
    const parsed = BuyProposalSchema.safeParse({ trauma: command.action, tier: command.tier });
    return parsed.success ? parsed.data : undefined;
  }
  const raw =
    command.type === "trade"
      ? { ...command, action: command.action === "service" ? undefined : command.action }
      : command.type === "cyberware"
        ? {
            ...command,
            action: undefined,
            operation: command.action,
            cyberware: command.id,
            with: command.doc,
          }
        : command.type === "cyberware.service" && command.action !== "interrupt"
          ? {
              ...(typeof command.request === "object" && command.request !== null
                ? command.request
                : {}),
              action: undefined,
              operation: (command.request as Record<string, unknown> | undefined)?.action,
              cyberware: (command.request as Record<string, unknown> | undefined)?.id,
              with: (command.request as Record<string, unknown> | undefined)?.doc,
              serviceOrder: command.id,
              serviceAction: command.action,
              scheduledAt: command.scheduledAt,
              startAt: command.startAt,
            }
          : command.type === "gunsmith"
            ? {
                ...command,
                action: undefined,
                gunsmith: command.action,
                with: command.shop,
              }
            : command.type === "vehicle" && (command.action === "buy" || command.action === "sell")
              ? {
                  item: command.action === "sell" ? command.vehicle : command.model,
                  action: command.action,
                }
              : undefined;
  if (!raw) return undefined;
  const parsed = BuyProposalSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

/** 交易自己交付钱货；同事件单列同物件或同金额的条目不能再执行一次。 */
function duplicateSettlement(
  command: Command,
  purchases: readonly CompletedPurchase[],
  commands: readonly Command[],
): boolean {
  const targets = new Set(
    purchases.flatMap(({ proposal }) => [
      ...(proposal.item
        ? [`${proposal.action === "sell" ? "lose" : "gain"}:${proposal.item}`]
        : []),
      ...(proposal.gunsmith === "install" && proposal.mod && proposal.source !== "backpack"
        ? [`gain:${proposal.mod}`]
        : []),
    ]),
  );
  for (const c of commands) {
    if (c.type === "trade" && typeof c.item === "string")
      targets.add(`${c.action === "sell" ? "lose" : "gain"}:${c.item}`);
    if (
      c.type === "gunsmith" &&
      c.action === "install" &&
      typeof c.mod === "string" &&
      c.source !== "backpack"
    )
      targets.add(`gain:${c.mod}`);
  }
  if (command.type === "item" && (command.action === "gain" || command.action === "lose"))
    return typeof command.id === "string" && targets.has(`${command.action}:${command.id}`);
  if (command.type !== "money" || typeof command.delta !== "number") return false;
  const deltas = purchases.flatMap(({ quote }) => {
    const settlement = quote.settlement;
    return [
      settlement && (settlement.action === "sell" || settlement.action === "remove")
        ? settlement.price
        : (quote.income ?? -quote.price),
    ];
  });
  return (
    deltas.includes(command.delta) ||
    (deltas.length > 1 && deltas.reduce((a, b) => a + b, 0) === command.delta)
  );
}

export interface MerchantBatchResult extends ApplyBatchResult {
  readonly purchases: readonly CompletedPurchase[];
  readonly failure?: string;
}

/** 按正文顺序核对实际成交。此前的到达、新报价和已交付资产只在对应事件成功后可用。 */
export function applyMerchantCommands(
  world: WorldState,
  commands: readonly Command[],
  ctx: ApplyContext,
): MerchantBatchResult {
  let current = world;
  const patches: ApplyBatchResult["patches"][number][] = [];
  const results: ApplyBatchResult["results"][number][] = [];
  const paired: CompletedPurchase[] = [];
  const rollback = (failedAt: number, reason: string): MerchantBatchResult => ({
    world,
    patches: [],
    purchases: [],
    failure: reason,
    results: commands.map((command, index) => ({
      command,
      result: {
        ok: false,
        reason:
          index === failedAt
            ? reason
            : index < failedAt
              ? `同一事件结算失败，已撤销本条：${reason}`
              : `同一事件前置步骤失败，本条未执行：${reason}`,
      },
    })),
  });
  for (const [commandIndex, command] of commands.entries()) {
    let executable = command;
    let facts = ctx.facts ?? {};
    const proposal = commandProposal(command);
    if (duplicateSettlement(command, paired, commands))
      return rollback(commandIndex, "交易已统一处理钱货，不能另列相同物件或金额重复结算");
    if (proposal) {
      const quote = purchaseQuote(current, ctx.data ?? {}, proposal, { narrated: true });
      if (!quote.ok) return rollback(commandIndex, quote.reason);
      if (
        (command.type === "cyberware" || command.type === "cyberware.service") &&
        command.startAt === undefined &&
        quote.settlement?.startsAt !== undefined
      )
        executable = { ...command, startAt: quote.settlement.startsAt };
      facts = { ...facts, tradeQuote: quote.settlement };
      paired.push({ proposal, quote });
    } else if (
      command.type === "trade" ||
      command.type === "gunsmith" ||
      command.type === "cyberware" ||
      (command.type === "cyberware.service" && command.action !== "interrupt") ||
      (command.type === "vehicle" && (command.action === "buy" || command.action === "sell")) ||
      (command.type === "trauma" && ["join", "upgrade", "renew"].includes(String(command.action)))
    ) {
      return rollback(commandIndex, "正文成交条款不完整，无法核对交付");
    }
    const applied = applyMovement(current, executable, { ...ctx, facts });
    const failure = applied.results.find(({ result }) => !result.ok)?.result;
    if (failure && !failure.ok) return rollback(commandIndex, failure.reason);
    current = applied.world;
    patches.push(...applied.patches);
    results.push(...applied.results);
  }
  // 显式重复扣款也可能写在成交之前；仅核对本事件真正配对的授权，不跨事件按金额猜因果。
  const duplicate = commands.findIndex((command) => duplicateSettlement(command, paired, commands));
  if (duplicate >= 0)
    return rollback(duplicate, "交易已统一处理钱货，不能另列相同物件或金额重复结算");
  return { world: current, patches, results, purchases: paired };
}
