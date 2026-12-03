import { stateOf } from "../../domains";
import type { WorldReadModel } from "../../kernel/query";
import { evidenceMatches } from "../../shared/evidence";
import type { Service } from "../economy/schema";
import {
  type AgreedQuote,
  CommerceStateSchema,
  canonicalQuoteTerms,
  type QuoteTermsInput,
  quoteTermsConflict,
  quoteTermsIssue,
} from "./schema";

export {
  canonicalQuoteTerms,
  type QuoteTermsInput,
  quoteTermsConflict,
  quoteTermsIssue,
} from "./schema";

/** 协议/登记错误留在生成流程处理，不能成为故事里的拒售或付款故障。 */
export interface QuoteFailure {
  readonly ok: false;
  readonly reason: string;
  readonly invalid?: true | undefined;
  readonly recoverable?: true | undefined;
}

export function invalidQuote(reason: string): QuoteFailure {
  return { ok: false, reason, invalid: true };
}

export function recoverableQuote(reason: string): QuoteFailure {
  return { ok: false, reason, invalid: true, recoverable: true };
}

export type QuoteWorld = WorldReadModel;
export interface QuoteSelector extends QuoteTermsInput {
  readonly offer?: string | undefined;
}

export interface NarratedPurchase {
  readonly seller: string;
  readonly kind: AgreedQuote["kind"];
  readonly action: string;
  readonly target: string;
  readonly service?: Service | undefined;
  readonly price: number;
  readonly replace?: string | undefined;
  readonly tradeIn?: boolean | undefined;
  readonly cash?: number | undefined;
  readonly credit?: number | undefined;
  readonly creditAllowed?: boolean | undefined;
  readonly part?: string | undefined;
  readonly disposition?: "keep" | "sell" | "scrap" | undefined;
  readonly startsAt?: number | undefined;
  readonly armSide?: "left" | "right" | "both" | undefined;
  readonly endsAt?: number | undefined;
  readonly provider?: string | undefined;
  readonly stockRevision?: number | undefined;
  readonly serviceOrder?: string | undefined;
  readonly debtDue?: number | null | undefined;
  readonly weapon?: string | undefined;
  readonly mod?: string | undefined;
  readonly source?: "shelf" | "backpack" | undefined;
  readonly slot?: string | undefined;
  readonly conversion?: "smart-link" | "precision-lock" | undefined;
  readonly lock?: boolean | undefined;
}

/** 正文开始前已给出的交易不能在抽取时换对象或改价；未形成报价时只能继续商谈。 */
export function checkNarratedPurchase(
  facts: Readonly<Record<string, unknown>>,
  actual: NarratedPurchase,
): string | undefined {
  if (typeof facts.tradeQuoteError === "string") return facts.tradeQuoteError;
  const expected = facts.tradeQuote as NarratedPurchase | undefined;
  if (!expected)
    return typeof facts.tradeNarrative === "string"
      ? "本轮未确认成交意图，只能询价或商谈，不能扣款、借款或交付"
      : undefined;
  if (
    expected.seller !== actual.seller ||
    expected.kind !== actual.kind ||
    expected.action !== actual.action ||
    expected.target !== actual.target ||
    canonicalQuoteTerms(expected).service !== canonicalQuoteTerms(actual).service ||
    expected.price !== actual.price ||
    expected.replace !== actual.replace ||
    (expected.tradeIn ?? false) !== (actual.tradeIn ?? false) ||
    expected.cash !== actual.cash ||
    expected.credit !== actual.credit ||
    (expected.creditAllowed ?? false) !== (actual.creditAllowed ?? false) ||
    expected.part !== actual.part ||
    (expected.disposition ?? (expected.tradeIn ? "sell" : undefined)) !==
      (actual.disposition ?? (actual.tradeIn ? "sell" : undefined)) ||
    expected.startsAt !== actual.startsAt ||
    expected.armSide !== actual.armSide ||
    expected.endsAt !== actual.endsAt ||
    expected.provider !== actual.provider ||
    expected.stockRevision !== actual.stockRevision ||
    expected.serviceOrder !== actual.serviceOrder ||
    expected.debtDue !== actual.debtDue ||
    expected.weapon !== actual.weapon ||
    expected.mod !== actual.mod ||
    expected.source !== actual.source ||
    expected.slot !== actual.slot ||
    expected.conversion !== actual.conversion ||
    (expected.lock ?? false) !== (actual.lock ?? false)
  )
    return "成交对象、金额或旧件条件与正文前确认的报价不同，需要重新确认";
  return undefined;
}

export function sameQuoteTerms(a: QuoteSelector, b: QuoteSelector): boolean {
  a = canonicalQuoteTerms(a);
  b = canonicalQuoteTerms(b);
  return (
    a.seller === b.seller &&
    a.kind === b.kind &&
    a.action === b.action &&
    a.target === b.target &&
    a.service === b.service &&
    a.replace === b.replace &&
    (a.tradeIn ?? false) === (b.tradeIn ?? false) &&
    a.part === b.part &&
    (a.disposition ?? (a.tradeIn ? "sell" : undefined)) ===
      (b.disposition ?? (b.tradeIn ? "sell" : undefined)) &&
    a.weapon === b.weapon &&
    a.source === b.source &&
    a.slot === b.slot &&
    a.lock === b.lock &&
    a.conversion === b.conversion
  );
}

export function agreedQuote(
  world: QuoteWorld,
  selector: QuoteSelector,
): { readonly ok: true; readonly quote: AgreedQuote | null } | QuoteFailure {
  const quotes = CommerceStateSchema.parse(stateOf(world, "commerce") ?? {}).quotes;
  if (selector.offer !== undefined) {
    const quote = quotes[selector.offer];
    if (!quote) return invalidQuote("报价不存在或交易对象、物件、旧件条件不一致");
    if (quote.status === "used") return invalidQuote("报价已经结算，不能再次引用同一报价成交");
    if (quote.status !== "offered" || (quote.expiresAt !== null && quote.expiresAt <= world.time))
      return { ok: false, reason: "报价已使用、撤回或到期，需要重新确认条件" };
    if (quoteTermsConflict(quote, selector))
      return invalidQuote("报价不存在或交易对象、物件、旧件条件不一致");
    const issue = quoteTermsIssue(quote);
    if (issue) return recoverableQuote(`原报价 ${quote.id} 缺少可执行条件：${issue}`);
    if (!sameQuoteTerms(quote, selector))
      return invalidQuote("报价不存在或交易对象、物件、旧件条件不一致");
    return { ok: true, quote };
  }
  const matching = Object.values(quotes).filter(
    (q) => quoteTermsIssue(q) === undefined && sameQuoteTerms(q, selector),
  );
  // 并列报价的附带条件保存在原文中，不能按登记时间或相同金额代替玩家选择。
  const available = matching.filter(
    (q) => q.status === "offered" && (q.expiresAt === null || q.expiresAt > world.time),
  );
  if (available.length > 1)
    return invalidQuote(
      `同一交易存在多个有效报价（${available.map((q) => `${q.id}：${q.price} 欧元`).join("、")}），须按玩家选定的完整条件明确引用对应 offer，不能按报价顺序或金额自动选择`,
    );
  // 旧的已消费报价不阻止下一次按货架买；唯一有效报价可直接沿用。
  const quote = available[0] ?? null;
  if (quote) return { ok: true, quote };
  const incomplete = Object.values(quotes).find(
    (quote) =>
      quote.status === "offered" &&
      (quote.expiresAt === null || quote.expiresAt > world.time) &&
      quote.seller === selector.seller &&
      quote.kind === selector.kind &&
      quote.action === selector.action &&
      quote.target === selector.target &&
      !quoteTermsConflict(quote, selector) &&
      quoteTermsIssue(quote) !== undefined,
  );
  if (incomplete)
    return recoverableQuote(
      `原报价 ${incomplete.id} 缺少可执行条件：${quoteTermsIssue(incomplete)}`,
    );
  return { ok: true, quote };
}

export function registeredParty(world: QuoteWorld, id: string) {
  return CommerceStateSchema.parse(stateOf(world, "commerce") ?? {}).parties[id];
}

export { normalizeEvidenceText } from "../../shared/evidence";

export function tradeEvidence(facts: Readonly<Record<string, unknown>>, quote: string): boolean {
  const source = facts.tradeNarrative;
  if (typeof source !== "string") return false;
  return evidenceMatches(source, quote);
}

/** 只能核对引文包含所报金额；是否为对方认可的最终对价仍须由抽取按语义判断。 */
export function priceMentioned(evidence: string, price: number): boolean {
  const text = evidence.normalize("NFKC").replace(/[,，](?=\d{3}(?:\D|$))/g, "");
  if (price === 0 && /免费|白送|不收钱|分文不取/.test(text)) return true;
  for (const match of text.matchAll(/\d+(?:\.\d+)?\s*[千万]?/g)) {
    const raw = match[0].trim();
    const factor = raw.endsWith("万") ? 10000 : raw.endsWith("千") ? 1000 : 1;
    if (Number(raw.replace(/[千万]/g, "")) * factor === price) return true;
  }
  const digits: Record<string, number> = {
    零: 0,
    〇: 0,
    一: 1,
    二: 2,
    两: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
  };
  const units: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
  for (const match of text.matchAll(/[零〇一二两三四五六七八九十百千万]+/g)) {
    const raw = match[0];
    if (!/[十百千万]/.test(raw)) {
      if (Number([...raw].map((c) => digits[c]).join("")) === price) return true;
      continue;
    }
    let total = 0;
    let section = 0;
    let digit = 0;
    let lastUnit = 1;
    let explicitZero = false;
    for (const c of raw) {
      if (c === "万") {
        total += (section + digit) * 10000;
        section = 0;
        digit = 0;
        lastUnit = 10000;
        explicitZero = false;
      } else if (units[c]) {
        section += (digit || 1) * units[c];
        digit = 0;
        lastUnit = units[c];
        explicitZero = false;
      } else {
        digit = digits[c] ?? 0;
        if (digit === 0) explicitZero = true;
      }
    }
    // 常见口语省略末位单位：“一千二”=1200，“一万二”=12000；写零则保持个位。
    if (lastUnit >= 100 && !explicitZero) digit *= lastUnit / 10;
    if (total + section + digit === price) return true;
  }
  return false;
}
