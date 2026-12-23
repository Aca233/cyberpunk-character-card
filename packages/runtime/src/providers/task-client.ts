import type { AbortSignalLike, LlmClient, LlmEvent, LlmRequest } from "@cp/core";
import type { Profile } from "../config";
import { AbortedError, UpstreamError } from "./http";
import { streamWithWatchdog } from "./stream-watchdog";
import { TextExecution, type TextTask } from "./task-plan";
import type { TaskJournal } from "./task-stats";

/** 一层看门狗、一份请求快照；不注入正文预设，不吞截断稿，不重放。 */
export class TaskClient implements LlmClient {
  constructor(
    private readonly client: LlmClient,
    private readonly profile: Profile,
    private readonly actor: LlmRequest["purpose"],
    private readonly journal: TaskJournal,
    private readonly task?: TextTask,
  ) {}

  stream(request: LlmRequest, signal?: AbortSignalLike): AsyncIterable<LlmEvent> {
    return this.execute(structuredClone(request), signal);
  }

  private async *execute(request: LlmRequest, signal?: AbortSignalLike): AsyncGenerator<LlmEvent> {
    const run = new TextExecution(this.profile, this.actor, request, this.journal, this.task);
    const maxOutputTokens = run.current.plan.outputCap;
    try {
      if (signal?.aborted) throw new AbortedError();
      if (!maxOutputTokens || !Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1)
        throw new UpstreamError("任务输出上限无效，未发送");
      const outgoing = { ...request, maxOutputTokens };
      for await (const event of streamWithWatchdog(this.client, outgoing, signal, undefined, run)) {
        const attempt = run.current;
        if (event.type === "text" && event.text.trim())
          attempt.firstTextMs ??= Date.now() - attempt.startedAt;
        if (event.type === "blocked") attempt.finish("blocked");
        if (event.type === "done") {
          const finish = event.finishReason.toLowerCase();
          attempt.finish(
            finish === "stop" || finish === "end_turn"
              ? "complete"
              : finish === "length" || finish === "max_tokens"
                ? "truncated"
                : "incomplete",
            event.termination,
          );
          // 兼容事件要求输入输出成对出现，缺项留给明细，不把缺失当成零。
          if (event.usage && !attempt.hasUsagePair()) {
            const { usage: _usage, ...rest } = event;
            yield rest;
            continue;
          }
        }
        yield event;
      }
      run.current.finish("incomplete");
    } catch (error) {
      run.fail(error);
      throw error;
    } finally {
      run.current.finish("cancelled");
    }
  }
}
