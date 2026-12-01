import type { Draft } from "immer";
import type { ApplyOutcome } from "../../kernel/system";
import { rulingFact } from "../../shared/physical";
import {
  type ChromeCareCommand,
  type ChromeCareDueCommand,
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

/** 单笔无委托/无交易的现金搜刮需要裁判背书的阈值与硬上限 */
export const LARGE_LOOT_RULING_THRESHOLD = 15_000;
export const UNBACKED_LOOT_MAX = 50_000;

/** 到手现金：已知金额原样入账，其余按掉落表；大额无主现金须经裁判背书；同一笔只结算一次。 */
export function applyLoot(
  draft: Draft<EconomyState>,
  command: LootCommand,
  facts: Readonly<Record<string, unknown>> = {},
): ApplyOutcome {
  if (command.event !== undefined && draft.settled.includes(command.event)) {
    return { ok: false, reason: `事件 ${command.event} 的战利品已经结算过` };
  }
  const amount = "tier" in command ? LOOT_EDDIES[command.tier][command.amount] : command.amount;
  if (amount > UNBACKED_LOOT_MAX) {
    return {
      ok: false,
      reason: `单笔无委托/无交易的现金搜刮不能超过 ${formatEddies(UNBACKED_LOOT_MAX)}，大额报酬须经由委托结单、交易或加密芯片提现入账`,
    };
  }
  if (amount > LARGE_LOOT_RULING_THRESHOLD) {
    const ruling = rulingFact(facts);
    if (ruling?.kind === "blocked") {
      return { ok: false, reason: ruling.reason ?? "本轮行动受阻，大额现金未到手" };
    }
    if (!ruling && typeof facts.tradeNarrative === "string") {
      return {
        ok: false,
        reason: `超过 ${formatEddies(LARGE_LOOT_RULING_THRESHOLD)} 的大额无主现金入账需本轮裁判（ruling）确认，或通过委托结单/交易/加密芯片正规结算`,
      };
    }
  }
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
  draft.chromeCareDueAt = command.paidUntil;
  return { ok: true, notes: ["已完成重度义体神经校准与排异维护，未来 14 天神经接口状态平稳"] };
}

/** 首次跨入重度义体/FBC 门槛时锁定首期校准截止时刻 */
export function applyChromeCareDue(
  draft: Draft<EconomyState>,
  command: ChromeCareDueCommand,
): ApplyOutcome {
  if (typeof draft.chromeCarePaidUntil === "number") return { ok: true };
  if (typeof draft.chromeCareDueAt === "number") return { ok: true };
  draft.chromeCareDueAt = command.dueAt;
  return { ok: true };
}
