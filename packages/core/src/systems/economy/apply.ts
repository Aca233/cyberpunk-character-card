import type { Draft } from "immer";
import type { ApplyOutcome } from "../../kernel/system";
import {
  type ChromeCareCommand,
  type EconomyState,
  LOOT_EDDIES,
  type LootCommand,
  type MoneyCommand,
} from "./schema";

export function formatEddies(n: number): string {
  return `${n.toLocaleString("en-US")} 欧元`;
}

/** 结算一笔欧元：余额不能为负，同一事件只结算一次 */
export function applyMoney(draft: Draft<EconomyState>, command: MoneyCommand): ApplyOutcome {
  if (command.event !== undefined && draft.settled.includes(command.event)) {
    return { ok: false, reason: `事件 ${command.event} 的欧元已经结算过` };
  }
  if (draft.eddies + command.delta < 0) {
    return {
      ok: false,
      reason: `欧元不够：身上 ${formatEddies(draft.eddies)}，要付 ${formatEddies(-command.delta)}`,
    };
  }
  draft.eddies += command.delta;
  if (command.event !== undefined) draft.settled.push(command.event);
  const sign = command.delta > 0 ? "+" : "−";
  return {
    ok: true,
    notes: [`欧元 ${sign}${Math.abs(command.delta)}（${command.reason}），现有 ${draft.eddies}`],
  };
}

/** 到手现金：已知金额原样入账，其余按掉落表；同一笔只结算一次。 */
export function applyLoot(draft: Draft<EconomyState>, command: LootCommand): ApplyOutcome {
  if (command.event !== undefined && draft.settled.includes(command.event)) {
    return { ok: false, reason: `事件 ${command.event} 的战利品已经结算过` };
  }
  const amount = "tier" in command ? LOOT_EDDIES[command.tier][command.amount] : command.amount;
  return applyMoney(draft, {
    type: "money",
    delta: amount,
    reason: command.reason,
    event: command.event,
  });
}

/** 更新重度义体神经校准维护已缴清截止时刻 */
export function applyChromeCare(
  draft: Draft<EconomyState>,
  command: ChromeCareCommand,
): ApplyOutcome {
  draft.chromeCarePaidUntil = command.paidUntil;
  return { ok: true, notes: ["已完成重度义体神经校准与排异维护，未来 14 天神经接口状态平稳"] };
}
