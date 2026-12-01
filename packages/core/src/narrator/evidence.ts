/**
 * 无损引文核验工具：
 * 兼容中英文标点、全半角、引号/破折号/省略号写法及空白差异，不放松对真实正文内容的核验；
 * 同时兼容弱模型在长引文中间用省略号（…… / ...）连接前后两段原文的习惯（须按原文顺序完整出现）。
 */
export function normalizeEvidenceText(text: string): string {
  return text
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
  if (source.includes(trimmed)) return true;
  if (normalizedSource.includes(normalizedQuote)) {
    return true;
  }

  // 长引文中间带省略号时，分段按原文先后顺序校验（每段至少 4 字，防止短词误匹配）
  if (/[…]|\.{3,}/.test(trimmed)) {
    const parts = trimmed
      .split(/…+|\.{3,}/)
      .map(normalizeEvidenceText)
      .filter((part) => part.length > 0);
    if (parts.length >= 2 && parts.every((part) => part.length >= 4)) {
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
