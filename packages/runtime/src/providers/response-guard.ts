/** 同时检查原生终态和网关外壳。不能让数字 HTTP code 或另一层普通错误盖住安全状态。 */
const BLOCK_REASONS = new Set([
  "SAFETY",
  "RECITATION",
  "BLOCKLIST",
  "PROHIBITED_CONTENT",
  "SPII",
  "IMAGE_SAFETY",
  "IMAGE_PROHIBITED_CONTENT",
  "JAILBREAK",
  "REFUSAL",
  "CONTENT_FILTER",
  "CONTENT_POLICY_VIOLATION",
  "SENSITIVE_WORDS_DETECTED",
]);

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function blockedCode(value: unknown): boolean {
  return typeof value === "string" && BLOCK_REASONS.has(value.trim().toUpperCase());
}

/** 仅检查协议字段，不扫描模型正文、提示词、用户引用或缓存里的 systemInstruction。 */
export function isBlockedResponse(value: unknown, depth = 0): boolean {
  const envelope = record(value);
  if (!envelope || depth > 5) return false;
  const { blockReason, refusal, safetyRatings } = envelope;
  if (
    (typeof blockReason === "string" &&
      blockReason.trim() &&
      blockReason !== "BLOCK_REASON_UNSPECIFIED") ||
    (typeof refusal === "string" && refusal.trim()) ||
    refusal === true ||
    (Array.isArray(safetyRatings) &&
      safetyRatings.some((rating) => record(rating)?.blocked === true)) ||
    [
      envelope.code,
      envelope.status,
      envelope.type,
      envelope.finishReason,
      envelope.finish_reason,
      envelope.stop_reason,
      envelope.error,
    ].some(blockedCode)
  )
    return true;
  for (const key of ["error", "promptFeedback", "delta", "message", "content_block"]) {
    if (isBlockedResponse(envelope[key], depth + 1)) return true;
  }
  for (const key of ["candidates", "choices", "details"]) {
    const rows = envelope[key];
    if (Array.isArray(rows) && rows.some((row) => isBlockedResponse(row, depth + 1))) return true;
  }
  return false;
}

const GENERATION_FIELDS = new Set([
  "choices",
  "candidates",
  "usage",
  "usageMetadata",
  "promptFeedback",
  "output",
  "content",
  "delta",
  "finish_reason",
  "finishReason",
  "stop_reason",
  "refusal",
  "thinking",
  "reasoning_content",
]);

/** 中转可在 details 中嵌入原生响应。只检查字段名，不匹配报错文字；无法判明时不重发。 */
function mayHaveGenerated(value: unknown, depth = 0): boolean {
  if (!value || typeof value !== "object") return false;
  if (depth > 12) return true;
  if (Array.isArray(value)) return value.some((row) => mayHaveGenerated(row, depth + 1));
  return Object.entries(value).some(
    ([key, child]) => GENERATION_FIELDS.has(key) || mayHaveGenerated(child, depth + 1),
  );
}

/** 只有明确的参数/资源错误才有资格参与一次协议协商；生成空包、已用量、混合返回也算执行过。 */
export function preGenerationError(value: unknown): boolean {
  const root = record(value);
  if (!root) return false;
  const error = record(root.error);
  return (
    !mayHaveGenerated(root) &&
    [root.message, root.error, error?.message, root.detail, root.msg].some(
      (msg) => typeof msg === "string" && msg.trim() !== "",
    )
  );
}
