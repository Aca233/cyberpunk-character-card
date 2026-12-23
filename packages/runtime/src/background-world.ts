import {
  type DeferredWorldTasks,
  DeferredWorldTasksSchema,
  GenerationStepSchema,
  type LogRecord,
  type TurnRecord,
  voidedSeqs,
} from "@cp/core";
import { z } from "zod";

export const WORLD_FOLLOWUP_TASK = "world-followup";

/** 无世界补丁的 pending 记录只用于用户主动重试；结果和状态随日志一起导出。 */
export const WorldFollowupResultSchema = z.strictObject({
  status: z.enum(["pending", "running", "complete", "error", "blocked"]),
  remaining: DeferredWorldTasksSchema,
  errors: z.array(z.string()),
  notes: z.array(z.string()).default([]),
  generationSteps: z.array(GenerationStepSchema).default([]),
  offscreen: z.object({ prompt: z.string(), reply: z.string() }).optional(),
  summary: z.object({ prompt: z.string(), reply: z.string() }).optional(),
  usage: z
    .object({
      inputTokens: z.number().int().min(0),
      outputTokens: z.number().int().min(0),
      cachedInputTokens: z.number().int().min(0).optional(),
      cacheWriteTokens: z.number().int().min(0).optional(),
    })
    .optional(),
});
export type WorldFollowupResult = z.infer<typeof WorldFollowupResultSchema>;

export function hasWorldTasks(tasks: DeferredWorldTasks): boolean {
  return tasks.macro || tasks.social || tasks.summary;
}

export interface PendingWorldFollowup {
  readonly source: TurnRecord;
  readonly tasks: DeferredWorldTasks;
  readonly status: "pending" | "running" | "error" | "blocked";
  readonly errors: readonly string[];
  readonly resultSeq?: number;
}

/** 唯一队列来源是有效日志；取消、刷新或作废后台结果后均从这里重建。 */
export function pendingWorldFollowups(records: readonly LogRecord[]): PendingWorldFollowup[] {
  const voided = voidedSeqs(records);
  const results = new Map<number, { result: WorldFollowupResult; seq: number }>();
  for (const record of records) {
    if (
      record.kind !== "background" ||
      record.task !== WORLD_FOLLOWUP_TASK ||
      voided.has(record.seq)
    ) {
      continue;
    }
    const parsed = WorldFollowupResultSchema.safeParse(record.payload);
    if (!parsed.success || record.sourceSeq === undefined) {
      throw new Error(`后台任务记录 ${record.seq} 已损坏，未自动重试或更改存档`);
    }
    results.set(record.sourceSeq, { result: parsed.data, seq: record.seq });
  }
  const pending: PendingWorldFollowup[] = [];
  for (const source of records) {
    if (source.kind !== "turn" || !source.background || voided.has(source.seq)) continue;
    const saved = results.get(source.seq);
    const result = saved?.result;
    const tasks = result?.remaining ?? source.background;
    if (!hasWorldTasks(tasks)) continue;
    if (result?.status === "complete") {
      throw new Error(`后台任务记录 ${source.seq} 的完成状态与待办冲突，未自动更改存档`);
    }
    pending.push({
      source,
      tasks,
      status: result?.status ?? "pending",
      errors: result?.errors ?? [],
      ...(saved ? { resultSeq: saved.seq } : {}),
    });
  }
  return pending;
}

/** 各轨会回看未处理的历史；不能用新的 pending 把同轨已拒答或中断的材料再次发出。
 * 混合任务须整组保留，不能在写入其完成状态时丢掉被暂停的部分。 */
export function nextWorldFollowup(pending: readonly PendingWorldFollowup[]) {
  const held = { macro: false, social: false, summary: false };
  for (const item of pending) {
    if (item.status === "pending") continue;
    held.macro ||= item.tasks.macro;
    held.social ||= item.tasks.social;
    held.summary ||= item.tasks.summary;
  }
  return pending.find(
    ({ status, tasks }) =>
      status === "pending" &&
      !(held.macro && tasks.macro) &&
      !(held.social && tasks.social) &&
      !(held.summary && tasks.summary),
  );
}

export interface BackgroundWorldStatus {
  readonly status: "pending" | "running" | "error" | "blocked" | "idle";
  readonly pending: number;
  readonly error?: string;
}

export function backgroundWorldStatus(
  pending: readonly PendingWorldFollowup[],
  running: boolean,
): BackgroundWorldStatus {
  const count = pending.reduce(
    (sum, job) =>
      sum + Number(job.tasks.macro) + Number(job.tasks.social) + Number(job.tasks.summary),
    0,
  );
  const failed = pending.find(
    (job) =>
      job.status === "blocked" || job.status === "error" || (job.status === "running" && !running),
  );
  if (failed) {
    return {
      status: failed.status === "blocked" ? "blocked" : "error",
      pending: count,
      error:
        failed.errors.join("；") ||
        (failed.status === "running"
          ? "上次后台更新已中断，正文和待办已保存，请手动重试"
          : "后台世界更新未完成，原有正文和账目已保存"),
    };
  }
  return { status: count === 0 ? "idle" : running ? "running" : "pending", pending: count };
}

/** 页面只漏收了后台追加时允许基于最新状态提交；任何玩家操作/撤销仍要求刷新。 */
export function backgroundVersionCompatible(
  records: readonly LogRecord[],
  version: number,
): boolean {
  return (
    Number.isInteger(version) &&
    version >= 0 &&
    version <= records.length &&
    records
      .slice(version)
      .every(
        (record) =>
          record.kind === "background" &&
          record.task === WORLD_FOLLOWUP_TASK &&
          record.sourceSeq !== undefined,
      )
  );
}
