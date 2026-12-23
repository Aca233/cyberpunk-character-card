import type { AbortSignalLike, LlmClient, LlmEvent, LlmRequest } from "@cp/core";
import type { EvalCase } from "./case";

/** 只用于叙事管线：以任务为准，结构化请求绝不因为走主连接就被当作正文。 */
export function requestTask(request: LlmRequest & { readonly task?: string }): string {
  return (
    request.task ??
    (request.responseFormat ? (request.responseFormat.name ?? "unknown") : "narrate")
  );
}

/**
 * 只测记账的用例：只替代正文，抽取、修复及其他任务照常走实际路由。
 * 这样测的是漏抽和误抽，不受正文写得怎样影响
 */
export function scriptedNarrator(c: EvalCase, router: LlmClient): LlmClient {
  const narrative = c.narrative;
  if (narrative === undefined) return router;
  return {
    async *stream(request: LlmRequest, signal?: AbortSignalLike): AsyncIterable<LlmEvent> {
      if (requestTask(request) !== "narrate") {
        yield* router.stream(request, signal);
        return;
      }
      yield { type: "text", text: narrative };
      yield { type: "done", finishReason: "stop" };
    },
  };
}
