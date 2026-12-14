import type { ApplyBatchResult, ApplyContext, Command } from "../kernel/system";
import type { WorldState } from "../kernel/world";
import { classifyEventDependencies } from "./event-blocking";
import { applyMerchantCommands, type CompletedPurchase } from "./merchant-settlement";

export interface SettlementEvent {
  readonly id: string;
  readonly requires: readonly string[];
  readonly commands: readonly Command[];
  readonly invalid?: string;
}

export interface SettledEvent {
  readonly id: string;
  readonly status: "applied" | "failed" | "blocked";
  readonly reason?: string;
}

/** 因果事件依声明顺序执行一次；只有整个事件提交后才发布状态、说明和实际成交明细。 */
export function applyEventCommands(
  world: WorldState,
  events: readonly SettlementEvent[],
  ctx: ApplyContext,
): ApplyBatchResult & {
  readonly events: readonly SettledEvent[];
  readonly purchases: readonly CompletedPurchase[];
} {
  let current = world;
  const purchases: CompletedPurchase[] = [];
  const patches: ApplyBatchResult["patches"][number][] = [];
  const results: ApplyBatchResult["results"][number][] = [];
  const settled: SettledEvent[] = [];
  const prior = new Map<string, SettledEvent>();
  const counts = new Map<string, number>();
  for (const event of events) counts.set(event.id, (counts.get(event.id) ?? 0) + 1);
  for (const event of events) {
    let status: SettledEvent["status"] = "failed";
    let reason = event.invalid;
    if (!reason && (!event.id.trim() || event.id === "$action"))
      reason = "事件 id 为空或使用了保留标识";
    if (!reason && counts.get(event.id) !== 1) reason = "事件 id 重复，无法确认因果依赖";
    if (!reason) {
      const dependencyFailure = classifyEventDependencies(event.requires, prior);
      if (dependencyFailure) {
        status = dependencyFailure.status;
        reason = dependencyFailure.reason;
      }
    }
    if (reason !== undefined) {
      const rejected = reason;
      results.push(
        ...event.commands.map((command) => ({
          command,
          result: { ok: false as const, reason: rejected },
        })),
      );
    } else {
      const applied = applyMerchantCommands(current, event.commands, {
        ...ctx,
        facts: { ...ctx.facts, settlementEventId: event.id },
      });
      results.push(...applied.results);
      if (applied.failure !== undefined) reason = applied.failure;
      else {
        current = applied.world;
        patches.push(...applied.patches);
        purchases.push(...applied.purchases);
        status = "applied";
      }
    }
    const outcome: SettledEvent = {
      id: event.id,
      status,
      ...(reason !== undefined ? { reason } : {}),
    };
    settled.push(outcome);
    prior.set(event.id, outcome);
  }
  return { world: current, patches, results, purchases, events: settled };
}
