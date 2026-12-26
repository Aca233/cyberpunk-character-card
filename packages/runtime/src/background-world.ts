import {
  chronicleRules,
  type DeferredWorldTasks,
  DeferredWorldTasksSchema,
  GenerationStepSchema,
  type LogRecord,
  stateOf,
  storyTimeline,
  type TurnRecord,
  type WorldState,
} from "@cp/core";
import { z } from "zod";

/** 收尾是正式世界中的只读边界，不能仅凭日志最后一行或页面状态判断。 */
export function storyEnded(world: WorldState): boolean {
  return chronicleRules.ChronicleStateSchema.parse(stateOf(world, "chronicle")).ended !== null;
}

export const WORLD_FOLLOWUP_TASK = "world-followup";

export const WORLD_TRACKS = ["macro", "social", "summary"] as const;
export type WorldTrack = (typeof WORLD_TRACKS)[number];
export const WORLD_LABELS = { macro: "宏观", social: "社交", summary: "摘要" } as const;

/** 无 track 的整组快照覆盖该来源的全部轨；单轨结果只能更新自己的状态。 */
export const WorldFollowupResultSchema = z.strictObject({
  track: z.enum(WORLD_TRACKS).optional(),
  attemptSeq: z.number().int().nonnegative().optional(),
  fromSeq: z.number().int().nonnegative().optional(),
  throughSeq: z.number().int().nonnegative().optional(),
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
  readonly track: WorldTrack;
  readonly tasks: DeferredWorldTasks;
  readonly status: "pending" | "running" | "error" | "blocked";
  readonly errors: readonly string[];
  readonly resultSeq?: number;
  readonly fromSeq?: number;
  readonly throughSeq?: number;
}

/** 唯一队列来源是有效日志；取消、刷新或作废后台结果后均从这里重建。 */
export function pendingWorldFollowups(records: readonly LogRecord[]): PendingWorldFollowup[] {
  const { voided, reality } = storyTimeline(records);
  const jobs = new Map<number, Map<WorldTrack, PendingWorldFollowup>>();
  for (const record of records) {
    if (record.kind === "turn" && record.background && reality.has(record.seq)) {
      const lanes = new Map<WorldTrack, PendingWorldFollowup>();
      for (const track of WORLD_TRACKS) {
        if (!record.background[track]) continue;
        const tasks = {
          macro: false,
          social: false,
          summary: false,
          offscreenEvery: record.background.offscreenEvery,
          [track]: true,
        };
        lanes.set(track, { source: record, track, tasks, status: "pending", errors: [] });
      }
      if (lanes.size) jobs.set(record.seq, lanes);
      continue;
    }
    if (record.kind !== "background" || record.task !== WORLD_FOLLOWUP_TASK) continue;
    const parsed = WorldFollowupResultSchema.safeParse(record.payload);
    const invalid = () => new Error(`后台任务记录 ${record.seq} 已损坏，未自动重试或更改存档`);
    if (!parsed.success || record.sourceSeq === undefined) throw invalid();
    const { track, status, remaining, errors, attemptSeq, fromSeq, throughSeq } = parsed.data;
    if (
      (throughSeq !== undefined && (throughSeq >= record.seq || throughSeq < record.sourceSeq)) ||
      (fromSeq !== undefined && (throughSeq === undefined || fromSeq > throughSeq))
    )
      throw invalid();
    // 热读取也会解析已作废行。它们不参与队列，但不能绕过持久化数据的结构校验。
    if (voided.has(record.seq)) continue;
    const lanes = jobs.get(record.sourceSeq);
    if (!lanes || hasWorldTasks(remaining) !== (status !== "complete")) throw invalid();
    for (const lane of WORLD_TRACKS) {
      const current = lanes.get(lane);
      if (remaining[lane] && (!current || (track && track !== lane))) throw invalid();
      if (track && track !== lane) continue;
      if (!current) {
        if (track) throw invalid();
        continue;
      }
      if (
        attemptSeq !== undefined &&
        (status === "running"
          ? attemptSeq !== record.seq
          : current.status !== "running" ||
            current.resultSeq !== attemptSeq ||
            current.fromSeq !== fromSeq ||
            current.throughSeq !== throughSeq)
      )
        throw invalid();
      if (!remaining[lane]) lanes.delete(lane);
      else if (status !== "complete")
        lanes.set(lane, {
          ...current,
          status,
          errors,
          resultSeq: record.seq,
          ...(fromSeq === undefined ? {} : { fromSeq }),
          ...(throughSeq === undefined ? {} : { throughSeq }),
        });
    }
  }
  return [...jobs.values()].flatMap((lanes) => [...lanes.values()]);
}

/** 只有自己的历史游标会带回旧材料。任一暂停项锁住同轨的后续来源，不阻塞兄弟轨。 */
export function nextWorldFollowup(pending: readonly PendingWorldFollowup[], track?: WorldTrack) {
  const held = new Set(pending.filter((job) => job.status !== "pending").map((job) => job.track));
  return pending.find((job) => (!track || job.track === track) && !held.has(job.track));
}

export interface WorldTrackStatus {
  readonly status: "pending" | "running" | "error" | "blocked" | "idle";
  readonly pending: number;
  readonly error?: string;
}

export interface BackgroundWorldStatus extends WorldTrackStatus {
  readonly tracks: Readonly<Record<WorldTrack, WorldTrackStatus>>;
}

export function backgroundWorldStatus(
  pending: readonly PendingWorldFollowup[],
  running: (job: PendingWorldFollowup) => boolean,
  errorFor: (track: WorldTrack) => string | undefined,
): BackgroundWorldStatus {
  const describe = (track: WorldTrack): WorldTrackStatus => {
    const jobs = pending.filter((job) => job.track === track);
    const count = jobs.length;
    const error = errorFor(track);
    if (error) return { status: "error", pending: count, error };
    const failed = jobs.find(
      (job) =>
        job.status === "blocked" ||
        job.status === "error" ||
        (job.status === "running" && !running(job)),
    );
    if (failed)
      return {
        status: failed.status === "blocked" ? "blocked" : "error",
        pending: count,
        error:
          failed.errors.join("；") ||
          (failed.status === "running"
            ? "上次后台更新已中断，正文和待办已保存，请手动重试"
            : "后台世界更新未完成，原有正文和账目已保存"),
      };
    return { status: !count ? "idle" : jobs.some(running) ? "running" : "pending", pending: count };
  };
  const tracks = {
    macro: describe("macro"),
    social: describe("social"),
    summary: describe("summary"),
  };
  const failed = WORLD_TRACKS.filter((track) => tracks[track].error);
  const status = failed.some((track) => tracks[track].status === "blocked")
    ? "blocked"
    : failed.length
      ? "error"
      : !pending.length
        ? "idle"
        : pending.some(running)
          ? "running"
          : "pending";
  return {
    status,
    pending: pending.length,
    tracks,
    ...(failed.length
      ? {
          error: failed.map((track) => `${WORLD_LABELS[track]}：${tracks[track].error}`).join("；"),
        }
      : {}),
  };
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
