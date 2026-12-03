import { sameQuoteTerms } from "../../systems/commerce/quotes";
import { OfferCommandSchema } from "../../systems/commerce/schema";
import type { ExtractShape } from "../block";
import { NarratorStageError } from "../checkpoint";
import { readEventPlan } from "../event-plan";
import { buildIdLookup, normalizeChangeIds } from "../normalize-ids";
import type { ExtractStageContext } from "./extract-context";
import { reconfirmedSaleOffer } from "./sale-reconfirmation";

function fail(reason: string): never {
  throw new NarratorStageError(
    "extract",
    `④ 出售账目复核未完成：${reason}；未提交本轮账目，已保留判断与正文`,
    true,
    "narrated",
  );
}

/** 将已独立核对输入及收款证据的出售放回正常事件链；不提交预览状态或补差额。 */
export function applySaleReconfirmation(
  ctx: ExtractStageContext,
  shape: ExtractShape,
): ExtractShape {
  const recovery = ctx.preparedData.saleReconfirmation;
  if (!recovery) return shape;
  const plan = readEventPlan(shape.events);
  if (!plan.ok) return fail(plan.error);
  const lookup = buildIdLookup(ctx.world, ctx.deps.data ?? {}, plan.changes);
  const used = new Set(plan.events.map((event) => event.id));
  const uniqueId = (prefix: string): string => {
    let id = prefix;
    while (used.has(id)) id += "-next";
    used.add(id);
    return id;
  };
  const offerEventId = uniqueId("reconfirmed-sale-offers");
  const offers = recovery.sales.map(reconfirmedSaleOffer);
  const counts = recovery.sales.map(() => 0);
  const removed = new Map<string, readonly string[]>();
  const events = plan.events.flatMap((event) => {
    let changed = false;
    const changes = event.entries.flatMap((entry): unknown[] => {
      if (!entry.startsWith("changes[")) return [];
      const raw = plan.changes[Number(entry.slice(8, -1))];
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return [raw];
      const normalized = normalizeChangeIds(raw, lookup).value;
      if (typeof normalized !== "object" || normalized === null || Array.isArray(normalized))
        return [raw];
      const command = normalized as Record<string, unknown>;
      if (command.type === "commerce.offer") {
        const offer = offers.find((candidate) => candidate.id === command.id);
        if (!offer) return [raw];
        const parsed = OfferCommandSchema.safeParse(command);
        if (
          !parsed.success ||
          !sameQuoteTerms(parsed.data, offer) ||
          parsed.data.price !== offer.price ||
          parsed.data.evidence !== offer.evidence ||
          parsed.data.expiresAt !== undefined ||
          parsed.data.party !== undefined
        )
          return fail("抽取报价与已复核的正文成交条件不一致");
        return [];
      }
      const index = recovery.sales.findIndex(
        (sale) =>
          command.type === "trade" &&
          command.action === "sell" &&
          command.item === sale.item &&
          command.with === sale.with,
      );
      const sale = recovery.sales[index];
      if (!sale) return [raw];
      counts[index] = (counts[index] ?? 0) + 1;
      if (counts[index] > 1) return fail("同一笔已确认出售在抽取账目里出现多次");
      changed = true;
      return [{ ...command, offer: sale.offerId, reason: sale.reason }];
    });
    const messages = event.entries.flatMap((entry) =>
      entry.startsWith("messages[") ? [plan.messages[Number(entry.slice(9, -1))]] : [],
    );
    if (changes.length === 0 && messages.length === 0) {
      removed.set(event.id, event.requires);
      return [];
    }
    return [
      {
        id: event.id,
        requires: [...event.requires, ...(changed ? [offerEventId] : [])],
        changes,
        messages,
      },
    ];
  });
  // 合并重复报价时仍保留原报价事件的全部成功前提，不能绕开失败的行动或前序事实。
  const dependencies = (id: string): readonly string[] => {
    const prior = removed.get(id);
    return prior ? [...prior.flatMap(dependencies), offerEventId] : [id];
  };
  for (const event of events) event.requires = [...new Set(event.requires.flatMap(dependencies))];
  if (counts.some((count) => count === 0))
    return fail("抽取遗漏已确认出售，无法确认其因果依赖；请重试记账");
  return {
    ...shape,
    events: [{ id: offerEventId, requires: [], changes: offers }, ...events],
  };
}
