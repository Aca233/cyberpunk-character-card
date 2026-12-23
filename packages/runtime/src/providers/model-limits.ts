import { assertRequestBudget, type LlmRequest, modelJsonBody } from "@cp/core";
import type { Profile } from "../config";

/** 最终序列化边界再次取交集，保护不经过回合构造器的直连任务。 */
export function outputLimit(profile: Profile, request: LlmRequest): number | undefined {
  if (request.maxOutputTokens === undefined) return profile.maxOutputTokens;
  return Math.min(request.maxOutputTokens, profile.maxOutputTokens ?? request.maxOutputTokens);
}

/** 仅对确实携带了完整文字契约的请求协商关闭原生 schema，并按新消息重新预算。 */
export function checkTextFallback(profile: Profile, request: LlmRequest): boolean {
  if (!request.messages.some((message) => message.schemaFallbackContent?.trim())) return false;
  const { responseFormat: _format, ...plain } = request;
  const messages = request.messages.map((message) => ({
    ...message,
    content: message.schemaFallbackContent ?? message.content,
  }));
  assertRequestBudget(
    { ...plain, messages },
    profile.contextWindow,
    outputLimit(profile, request) ?? 0,
    "格式协议切换",
  );
  return true;
}

/** 上游也会把思考装进普通 text；拆分后仅剩空白或空代码围栏不能视作成功。 */
export function hasUsableText(text: string): boolean {
  const body = modelJsonBody(text);
  return body.length > 0 && !/^```(?:json)?\s*```$/i.test(body);
}
