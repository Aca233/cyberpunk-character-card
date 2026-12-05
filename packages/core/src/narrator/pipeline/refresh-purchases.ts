import { stateOf } from "../../domains";
import type { WorldState } from "../../kernel/world";
import { CharacterStateSchema } from "../../systems/character";
import type { PreparedCheckpointData } from "../checkpoint";
import { type PreparedPurchase, preparePurchases } from "../merchant-settlement";

interface RefreshedPurchase {
  readonly previous: PreparedPurchase;
  readonly current: PreparedPurchase & { readonly quote: { readonly ok: true } };
}

function refreshDecided(facts: readonly string[], purchases: readonly RefreshedPurchase[]) {
  const updated = [...facts];
  for (const { previous, current } of purchases) {
    if (previous.quote.ok) continue;
    const reason = previous.quote.reason;
    const index = updated.findIndex(
      (fact) =>
        fact.startsWith(`【本次交易尚不能成立】${reason}。`) ||
        (fact.startsWith("【本笔交易只补全原报价，暂不成交】") &&
          fact.includes(`原购买请求：${JSON.stringify(previous.proposal)}；`)),
    );
    const replacement = `【本次交易报价】${current.quote.detail}。已按原交易意图在同一回合起点重新核验；只在已保存正文已有真实交付时按正常事件结算，不修改交易对象、金额或次数。`;
    if (index < 0) updated.push(replacement);
    else updated[index] = replacement;
  }
  return updated;
}

/** Recheck frozen failures with their original proposals; successful quotes keep their binding. */
export function refreshFailedPurchases(
  world: WorldState,
  data: Readonly<Record<string, unknown>>,
  prepared: PreparedCheckpointData,
): PreparedCheckpointData | undefined {
  if (
    prepared.ooc ||
    prepared.rulingSpec?.kind === "blocked" ||
    prepared.trip ||
    prepared.saleReconfirmation ||
    prepared.purchases.some((purchase) => purchase.proposal.destination !== undefined) ||
    !prepared.purchases.some((purchase) => !purchase.quote.ok) ||
    CharacterStateSchema.parse(stateOf(world, "character")).flashback !== null
  )
    return undefined;
  const preview = preparePurchases(
    world,
    data,
    prepared.purchases.map((purchase) => purchase.proposal),
  );
  // A recovery must not introduce or enlarge the original large-spend confirmation.
  if (preview.spend || preview.purchases.length !== prepared.purchases.length) return undefined;
  const recovered: RefreshedPurchase[] = [];
  const purchases: PreparedPurchase[] = [];
  for (const [index, previous] of prepared.purchases.entries()) {
    const current = preview.purchases[index];
    if (!current) return undefined;
    if (previous.quote.ok) {
      // Repricing an earlier successful trade could change later funds or available stock.
      if (
        !current.quote.ok ||
        current.quote.price !== previous.quote.price ||
        current.quote.quoteKey !== previous.quote.quoteKey
      )
        return undefined;
      purchases.push(previous);
    } else if (current.quote.ok) {
      const refreshed = { ...previous, quote: current.quote };
      purchases.push(refreshed);
      recovered.push({ previous, current: refreshed });
    } else purchases.push(previous);
  }
  if (recovered.length === 0) return undefined;
  const note = `已按原交易意图重新核验 ${recovered.length} 笔旧失败预检；原成功报价及大额确认范围保留，钱货仍由正常事件结算`;
  return {
    ...prepared,
    purchases,
    decided: refreshDecided(prepared.decided, recovered),
    extractDecided: refreshDecided(prepared.extractDecided ?? prepared.decided, recovered),
    notes: prepared.notes.includes(note) ? prepared.notes : [...prepared.notes, note],
  };
}
