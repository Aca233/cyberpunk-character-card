import { evidenceMatches } from "../../shared/evidence";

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

export { normalizeEvidenceText } from "../../shared/evidence";

export function tradeEvidence(facts: Readonly<Record<string, unknown>>, quote: string): boolean {
  const source = facts.tradeNarrative;
  if (typeof source !== "string") return false;
  return evidenceMatches(source, quote);
}
