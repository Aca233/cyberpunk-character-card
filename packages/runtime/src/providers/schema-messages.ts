import type { LlmMessage, LlmRequest } from "@cp/core";

/** 无可用原生 schema 时只替换内置格式段，保持预设、深度、图片与 assistant 预填原位。 */
export function messagesForSchema(
  request: LlmRequest,
  nativeSchema: boolean,
): readonly LlmMessage[] {
  if (nativeSchema) return request.messages;
  return request.messages.map((message) =>
    message.schemaFallbackContent === undefined
      ? message
      : { ...message, content: message.schemaFallbackContent },
  );
}
