import type { LlmEvent } from "../kernel/ports";

/** 只有提供方明确报告自然结束，回复才能进入状态结算。 */
export function completeFinish(reason: string): boolean {
  const normalized = reason.trim().toLowerCase();
  return normalized === "stop" || normalized === "end_turn";
}

/** 是否因达到最大输出上限（max_tokens / length）而被截断。 */
export function isLengthFinish(reason: string): boolean {
  const normalized = reason.trim().toLowerCase();
  return normalized === "length" || normalized === "max_tokens";
}

/** 传输结束不等于生成完成；诊断保留上游报告与本地缺失判断的区别。 */
export function incompleteFinishDetail(
  reason: string,
  details?: Pick<Extract<LlmEvent, { type: "done" }>, "termination" | "upstreamFinishReason">,
): string {
  if (details?.upstreamFinishReason !== undefined)
    return `上游报告结束原因：${details.upstreamFinishReason}`;
  if (details?.termination === "sentinel")
    return "仅收到流结束标记，缺少上游结束原因，无法确认回复是否完整";
  if (details?.termination === "eof")
    return "连接已结束，缺少上游结束原因，可能是断流或结束信息缺失";
  return `结束原因：${reason || "未提供"}`;
}
