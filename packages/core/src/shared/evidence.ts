/**
 * 无损引文核验：剥离说话标记头部 `⟦说话人|渠道⟧`，统一标点、全半角、空白与大小写，不改写实词或数字。
 * 长引文可用省略号连接原文片段，但每段须足够明确且按原文顺序完整出现。
 */
export function normalizeEvidenceText(text: string): string {
  return text
    .replace(/⟦[^⟦⟧\n]*⟧/gu, "")
    .normalize("NFKC")
    .replace(/[\s\p{P}\p{S}]+/gu, "")
    .toLowerCase();
}

export function evidenceMatches(source: string, quote: string): boolean {
  const trimmed = quote.trim();
  if (trimmed === "") return false;

  const normalizedSource = normalizeEvidenceText(source);
  const normalizedQuote = normalizeEvidenceText(trimmed);
  if (normalizedSource.length === 0) return false;
  const minLen = Math.min(2, normalizedSource.length);
  if (normalizedQuote.length < minLen) return false;
  if (source.includes(trimmed) || normalizedSource.includes(normalizedQuote)) return true;

  if (/[…]|\.{3,}/.test(trimmed)) {
    const parts = trimmed
      .split(/…+|\.{3,}/)
      .map(normalizeEvidenceText)
      .filter((part) => part.length > 0);
    const totalLen = parts.reduce((sum, part) => sum + part.length, 0);
    if (parts.length >= 2 && parts.every((part) => part.length >= 2) && totalLen >= 6) {
      let cursor = 0;
      for (const part of parts) {
        const at = normalizedSource.indexOf(part, cursor);
        if (at < 0) return false;
        cursor = at + part.length;
      }
      return true;
    }
  }

  return false;
}
