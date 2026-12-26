import {
  type BackgroundRecord,
  type Clock,
  characterRules,
  cityRules,
  DOMAIN_IDS,
  effectiveTurns,
  type LogRecord,
  LogRecordSchema,
  logVersion,
  memoryRules,
  NarratorAbortedError,
  NarratorBlockedError,
  type Rng,
  runDeferredWorldTasks,
  type SaveMeta,
  serializeRecord,
  stateOf,
  storyTimeline,
  type TurnCheckpoint,
  type WorldState,
} from "@cp/core";
import {
  type BackgroundWorldStatus,
  backgroundWorldStatus,
  hasWorldTasks,
  nextWorldFollowup,
  type PendingWorldFollowup,
  pendingWorldFollowups,
  storyEnded,
  WORLD_FOLLOWUP_TASK,
  WORLD_LABELS,
  WORLD_TRACKS,
  type WorldFollowupResult,
  type WorldTrack,
} from "./background-world";
import type { BackgroundWorldEvents } from "./background-world-events";
import type { ConfigService } from "./config";
import { GenerationTrace } from "./generation";
import type { KeyedMutex } from "./mutex";
import type { SaveStorage } from "./ports";
import { CheckpointConflictError, SaveOwnershipError } from "./ports";
import { AbortedError } from "./providers/http";
import { frozenTextClient, type LlmRouter, resolveAuxiliary } from "./providers/index";
import type { TurnHub } from "./turns";

export interface BackgroundWorldLoaded {
  readonly meta: SaveMeta;
  readonly records: readonly LogRecord[];
  readonly world: WorldState;
}

export interface BackgroundWorldWorkerDeps {
  readonly saves: SaveStorage;
  readonly config: Pick<ConfigService, "redactor" | "secrets">;
  readonly llm: LlmRouter;
  readonly hub: Pick<TurnHub, "running">;
  readonly locks: KeyedMutex;
  readonly clock: Clock;
  readonly rng: Rng;
  readonly log: (message: string) => void;
  readonly backgroundEvents?: BackgroundWorldEvents | undefined;
  /** All persistence adapters run under the same save lock as foreground commits. */
  readonly load: (id: string) => Promise<BackgroundWorldLoaded>;
  readonly worldAt: (
    id: string,
    meta: SaveMeta,
    records: readonly LogRecord[],
  ) => Promise<WorldState>;
  readonly checkpointState: (id: string) => Promise<{
    readonly checkpoint?: TurnCheckpoint | undefined;
    readonly checkpointError?: string | undefined;
  }>;
  readonly dataFor: (meta: SaveMeta) => Readonly<Record<string, unknown>>;
  readonly maybeSnapshot: (id: string, version: number) => Promise<void>;
}

export interface BackgroundWorldReply {
  readonly status: 200 | 409;
  readonly body: Record<string, unknown>;
}

// 场外会投影完整状态；摘要只读场景、人物及记忆。时间、根替换或未知路径总是冲突。
function conflicts(track: WorldTrack, patches: BackgroundRecord["patches"]): boolean {
  const reads: readonly string[] =
    track === "summary" ? ["character", "world", "memory", "society", "body"] : DOMAIN_IDS;
  return patches.some(
    ({ path }) =>
      path[0] !== "slices" ||
      typeof path[1] !== "string" ||
      !DOMAIN_IDS.some((domain) => domain === path[1]) ||
      reads.includes(path[1]),
  );
}

interface Lane {
  controller?: AbortController;
  attempt?: number;
  canceled?: number;
  terminal?: boolean;
  error?: string;
  pauses?: number;
  restart?: boolean;
}

/** 同档仅持久化串行；网络、失败锁存、取消与恢复均以轨为单位。 */
export class BackgroundWorldWorker {
  private readonly lanes = new Map<string, Lane>();

  constructor(private readonly deps: BackgroundWorldWorkerDeps) {}

  private lane(id: string, track: WorldTrack): Lane {
    const key = `${track}:${id}`;
    let lane = this.lanes.get(key);
    if (!lane) {
      lane = {};
      this.lanes.set(key, lane);
    }
    return lane;
  }

  isRunning(id: string, track?: WorldTrack): boolean {
    return WORLD_TRACKS.some(
      (t) => (!track || track === t) && !!this.lanes.get(`${t}:${id}`)?.controller,
    );
  }

  private active(id: string, job: PendingWorldFollowup): boolean {
    const lane = this.lane(id, job.track);
    return (
      job.status === "running" &&
      job.resultSeq !== undefined &&
      (lane.attempt === job.resultSeq || lane.canceled === job.resultSeq)
    );
  }

  status(id: string, records: readonly LogRecord[], world: WorldState): BackgroundWorldStatus {
    if (storyEnded(world))
      return backgroundWorldStatus(
        [],
        () => false,
        () => undefined,
      );
    const pending = pendingWorldFollowups(records);
    for (const track of WORLD_TRACKS) {
      if (this.lane(id, track).canceled !== undefined || nextWorldFollowup(pending, track))
        this.schedule(id, track);
    }
    return backgroundWorldStatus(
      pending,
      (job) => this.active(id, job),
      (track) => this.lane(id, track).error,
    );
  }

  forget(id: string): void {
    this.cancel(id);
    for (const track of WORLD_TRACKS) this.lanes.delete(`${track}:${id}`);
    this.changed(id);
  }

  private changed(id: string): void {
    this.deps.backgroundEvents?.publish(id);
  }

  cancel(id: string, track?: WorldTrack): void {
    for (const t of track ? [track] : WORLD_TRACKS) {
      const lane = this.lane(id, t);
      if (!lane.controller) continue;
      // 已经收到拒答/空答时即使抢在落盘前取消，也只能留下中断记录，绝不自动重发。
      if (lane.attempt !== undefined && !lane.terminal) lane.canceled = lane.attempt;
      lane.controller.abort();
    }
  }

  /** 由前台在 action 成功追加后、释放存档锁前调用；失败/重复操作不取消任何轨。 */
  invalidateAction(id: string, patches: BackgroundRecord["patches"]): void {
    for (const track of WORLD_TRACKS) if (conflicts(track, patches)) this.cancel(id, track);
  }

  async withPaused<T>(id: string, work: () => Promise<T>, track?: WorldTrack): Promise<T> {
    const lanes = (track ? [track] : WORLD_TRACKS).map((t) => this.lane(id, t));
    for (const lane of lanes) lane.pauses = (lane.pauses ?? 0) + 1;
    this.cancel(id, track);
    try {
      return await work();
    } finally {
      for (const lane of lanes) lane.pauses = (lane.pauses ?? 1) - 1;
      this.schedule(id, track);
    }
  }

  private transition(
    job: PendingWorldFollowup,
    seq: number,
    status: "running" | "pending" | "complete",
    note: string,
    range?: { fromSeq: number; throughSeq: number },
  ): BackgroundRecord {
    return {
      kind: "background",
      seq,
      at: this.deps.clock.now().toISOString(),
      sourceSeq: job.source.seq,
      sceneId: String(job.source.scene ?? 0),
      task: WORLD_FOLLOWUP_TASK,
      payload: {
        track: job.track,
        status,
        remaining: status === "complete" ? { ...job.tasks, [job.track]: false } : job.tasks,
        ...range,
        ...(status === "running" ? { attemptSeq: seq } : {}),
        errors: [],
        notes: [note],
        generationSteps: [],
      } satisfies WorldFollowupResult,
      patches: [],
    };
  }

  /** 只重置所选失败轨。旧入口一次只恢复一轨，不能顺带放行另一路被拦的材料。 */
  retry(id: string, track?: WorldTrack): Promise<BackgroundWorldReply> {
    return this.deps.locks.run(id, async () => {
      if (this.deps.hub.running(id)) {
        return { status: 409, body: { error: "本轮仍在生成，请结束后再恢复后台更新" } };
      }
      const { records, world } = await this.deps.load(id);
      if (storyEnded(world))
        return { status: 409, body: { error: "这个角色的故事已经结束，不能恢复后台更新" } };
      const { checkpoint, checkpointError } = await this.deps.checkpointState(id);
      if (checkpointError || checkpoint) {
        return {
          status: 409,
          body: { error: checkpointError ?? "请先继续或放弃未完成回合，再恢复后台更新" },
        };
      }
      const pending = pendingWorldFollowups(records);
      const failed = pending.filter((job) => job.status !== "pending" && !this.active(id, job));
      const selected =
        track ??
        WORLD_TRACKS.find((t) => this.lane(id, t).error) ??
        failed.find((job) => job.status !== "blocked")?.track ??
        failed[0]?.track;
      const version = logVersion(records);
      if (!selected) return { status: 200, body: { pending: pending.length, version } };
      const lane = this.lane(id, selected);
      const lines = failed
        .filter((job) => job.track === selected)
        .map((job, index) =>
          serializeRecord(
            this.transition(
              job,
              version + index,
              "pending",
              `玩家主动恢复${WORLD_LABELS[selected]}更新`,
            ),
          ),
        );
      if (!lines.length && !lane.error)
        return { status: 200, body: { track: selected, pending: pending.length, version } };
      if (lines.length > 0) await this.deps.saves.appendManyAt(id, version, lines);
      delete lane.error;
      if (lane.controller) lane.restart = true;
      else this.schedule(id, selected);
      this.changed(id);
      return {
        status: 200,
        body: { track: selected, pending: pending.length, version: version + lines.length },
      };
    });
  }

  schedule(id: string, track?: WorldTrack): void {
    for (const t of track ? [track] : WORLD_TRACKS) this.start(id, t);
  }

  private start(id: string, track: WorldTrack): void {
    const lane = this.lane(id, track);
    if (lane.controller) {
      if (lane.controller.signal.aborted) lane.restart = true;
      return;
    }
    if (lane.error || lane.pauses || this.deps.hub.running(id)) return;
    const controller = new AbortController();
    lane.controller = controller;
    void this.run(id, track, lane, controller.signal)
      .catch(async (error) => {
        if (controller.signal.aborted) return;
        let message: string;
        try {
          const redact = await this.deps.config.redactor();
          message = redact(error instanceof Error ? error.message : String(error));
        } catch {
          message = "配置或存储已不可用";
        }
        if (controller.signal.aborted || lane.controller !== controller) return;
        lane.error = `后台更新结果尚未可靠保存：${message}；正文和待办仍保留，请勿刷新，可手动重试`;
        this.deps.log(`存档 ${id} 后台${WORLD_LABELS[track]}更新失败：${message}`);
        this.changed(id);
      })
      .finally(() => {
        if (this.lanes.get(`${track}:${id}`) !== lane) return;
        const attempted = lane.attempt !== undefined;
        delete lane.controller;
        delete lane.attempt;
        delete lane.terminal;
        if (lane.restart) {
          delete lane.restart;
          this.start(id, track);
        }
        if (attempted) this.changed(id);
      });
  }

  private async run(id: string, track: WorldTrack, lane: Lane, signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      const job = await this.deps.locks.run(id, async () => {
        if (signal.aborted || this.deps.hub.running(id) || lane.pauses) return;
        let loaded = await this.deps.load(id);
        if (storyEnded(loaded.world)) return;
        // 闪回期间冻结现实世界；原始待办留在日志，回到现在后再恢复。
        if (characterRules.CharacterStateSchema.parse(stateOf(loaded.world, "character")).flashback)
          return;
        const { checkpoint, checkpointError } = await this.deps.checkpointState(id);
        if (checkpointError || checkpoint || signal.aborted || lane.pauses) return;
        let pending = pendingWorldFollowups(loaded.records);
        if (lane.canceled !== undefined) {
          const interrupted = pending.find(
            (item) =>
              item.track === track && item.status === "running" && item.resultSeq === lane.canceled,
          );
          if (interrupted) {
            const resumed = this.transition(
              interrupted,
              loaded.records.length,
              "pending",
              "新操作已取消该轨旧请求，按最新状态重算",
            );
            await this.deps.saves.appendAt(id, resumed.seq, serializeRecord(resumed));
            loaded = { ...loaded, records: [...loaded.records, resumed] };
            pending = pendingWorldFollowups(loaded.records);
            this.changed(id);
          }
          delete lane.canceled;
        }
        const next = nextWorldFollowup(pending, track);
        if (!next) return;
        const turns = effectiveTurns(loaded.records);
        const last = turns.at(-1);
        // 未定稿仍可按账目改写；不要让补丁插在原回合和替换回合之间。
        if (last?.draft || last?.unsettled !== undefined) return;
        const { reality } = storyTimeline(loaded.records);
        const readable = memoryRules.memoryRecords(loaded.world, loaded.records);
        const validSource = readable.some((row) => row.seq === next.source.seq);
        const latest =
          track === "summary"
            ? next.source
            : readable.findLast((row) => row.kind === "turn" && reality.has(row.seq));
        const cursor =
          track === "summary"
            ? undefined
            : cityRules.CityStateSchema.parse(stateOf(loaded.world, "city"))[track];
        const covered = cursor && latest && cursor.processedThrough >= latest.seq;
        if (!validSource || latest?.kind !== "turn" || covered) {
          const done = this.transition(
            next,
            loaded.records.length,
            "complete",
            covered ? "此轨游标已覆盖该来源，不重复请求" : "原文已纠正，未发起后台请求",
          );
          await this.deps.saves.appendAt(id, done.seq, serializeRecord(done));
          this.changed(id);
          return { skip: true } as const;
        }
        const fromSeq = cursor
          ? cursor.processedThrough + 1
          : (readable.find((row) => row.kind === "turn" && row.scene === next.source.scene)?.seq ??
            next.source.seq);
        const range = { fromSeq, throughSeq: latest.seq };
        // 同轮独立工作不互相取消；后来登记的任务不得从较早游标重新捎带被拦原文和指令。
        const withheld = pending
          .filter(
            (item) =>
              (item.status === "blocked" ||
                (item.status === "running" && !this.active(id, item))) &&
              (item.throughSeq ?? item.source.seq) < next.source.seq,
          )
          .map((item) => ({
            fromSeq: item.fromSeq ?? 0,
            throughSeq: item.throughSeq ?? item.source.seq,
          }));
        const beforeSource = await this.deps.worldAt(
          id,
          loaded.meta,
          loaded.records.slice(0, next.source.seq),
        );
        const beforeLatest =
          latest.seq === next.source.seq
            ? beforeSource
            : await this.deps.worldAt(id, loaded.meta, loaded.records.slice(0, latest.seq));
        if (signal.aborted || this.deps.hub.running(id) || lane.pauses) return;
        const attempt = this.transition(
          next,
          logVersion(loaded.records),
          "running",
          "该轨请求已登记；刷新或意外中断后须手动重试",
          range,
        );
        lane.attempt = attempt.seq;
        lane.terminal = false;
        await this.deps.saves.appendAt(id, attempt.seq, serializeRecord(attempt));
        this.changed(id);
        return {
          ...loaded,
          range,
          withheld,
          next,
          latest,
          beforeSource,
          beforeLatest,
          version: attempt.seq + 1,
        };
      });
      if (!job || signal.aborted) return;
      if ("skip" in job) continue;
      const runtime = { data: this.deps.dataFor(job.meta) };
      const redact = await this.deps.config.redactor();
      const trace = new GenerationTrace(await this.deps.config.secrets(), () => undefined);
      let payload: WorldFollowupResult;
      let patches: BackgroundRecord["patches"] = [];
      let rebase: Awaited<ReturnType<typeof runDeferredWorldTasks>>["rebase"] | undefined;
      try {
        const aux = await resolveAuxiliary(this.deps.llm);
        if (!aux.ok) throw new Error(aux.error);
        const { profile } = aux;
        const result = await runDeferredWorldTasks(
          {
            llm: frozenTextClient(undefined, aux),
            rng: this.deps.rng,
            data: runtime.data,
            startTime: job.meta.startTime,
            saveId: id,
            signal,
            auxContextWindow: profile.contextWindow,
            auxMaxOutputTokens: profile.maxOutputTokens,
            onGenerationStep: (step) => {
              if (step.status === "blocked" || step.status === "error") lane.terminal = true;
              trace.snapshot({ ...step, model: profile.model });
            },
            onGenerationDelta: (delta) => trace.delta(delta),
          },
          {
            source: job.next.source,
            beforeSource: job.beforeSource,
            world: job.world,
            records: job.records,
            withheld: job.withheld,
            tasks: job.next.tasks,
            latest: job.latest,
            beforeLatest: job.beforeLatest,
          },
        );
        rebase = result.rebase;
        patches = [...result.offscreenPatches, ...result.memoryPatches];
        payload = {
          status:
            result.errors.length > 0
              ? result.blocked
                ? "blocked"
                : "error"
              : hasWorldTasks(result.remaining)
                ? "pending"
                : "complete",
          remaining: result.remaining,
          errors: result.errors.map(redact),
          notes: result.considered.map(redact),
          generationSteps: trace.values(),
          ...(result.offscreenTrace ? { offscreen: result.offscreenTrace } : {}),
          ...(result.summaryTrace ? { summary: result.summaryTrace } : {}),
          ...(result.usage ? { usage: result.usage } : {}),
        };
      } catch (error) {
        if (
          signal.aborted ||
          error instanceof NarratorAbortedError ||
          error instanceof AbortedError
        )
          return;
        trace.finish(
          error instanceof NarratorBlockedError ? "blocked" : "error",
          error instanceof Error ? error.message : String(error),
        );
        payload = {
          status: error instanceof NarratorBlockedError ? "blocked" : "error",
          remaining: job.next.tasks,
          errors: [redact(error instanceof Error ? error.message : String(error))],
          notes: ["后台工作未完成，已提交正文和账目不受影响"],
          generationSteps: trace.values(),
        };
      }
      lane.terminal = payload.status === "error" || payload.status === "blocked";
      if (lane.terminal && lane.canceled === job.version - 1) delete lane.canceled;
      if (signal.aborted) return;
      const committed = await this.deps.locks.run(id, async () => {
        if (signal.aborted || this.deps.hub.running(id) || lane.pauses) return false;
        const { records, world } = await this.deps.load(id);
        if (storyEnded(world)) return false;
        const version = logVersion(records);
        const active = pendingWorldFollowups(records).find(
          (item) => item.track === track && item.source.seq === job.next.source.seq,
        );
        // 另一标签已完成、重试或接手同一待办时，旧 attempt 不能覆盖它的状态。
        if (
          active?.status !== "running" ||
          active.resultSeq !== job.version - 1 ||
          active.source.requestId !== job.next.source.requestId ||
          active.source.text !== job.next.source.text ||
          active.fromSeq !== job.range.fromSeq ||
          active.throughSeq !== job.range.throughSeq
        )
          return false;
        const { checkpoint, checkpointError } = await this.deps.checkpointState(id);
        if (checkpointError || checkpoint) return false;
        if (signal.aborted || this.deps.hub.running(id) || lane.pauses) return false;
        // 后台同批次可以在当前世界重算已校验指令；绝不重放旧数组下标或覆盖兄弟游标。
        const tail = records.slice(job.version);
        const written = new Set(patches.map((patch) => patch.path[1]));
        const changed = tail.some(
          (row) =>
            row.kind === "background" &&
            row.patches.some(({ path }) => path[0] !== "slices" || written.has(path[1])),
        );
        const foreground = tail.some((row) =>
          row.kind === "action"
            ? conflicts(track, row.patches)
            : row.kind !== "background" || row.task !== WORLD_FOLLOWUP_TASK,
        );
        const merged = foreground ? undefined : changed && rebase ? rebase(world) : patches;
        const savedPayload: WorldFollowupResult = {
          ...payload,
          track,
          attemptSeq: job.version - 1,
          ...job.range,
          ...(merged === undefined
            ? {
                status: lane.terminal ? payload.status : "pending",
                remaining: job.next.tasks,
                notes: [...payload.notes, "该轨基线冲突，未写入旧补丁；保留待办与失败状态"],
              }
            : {}),
        };
        const record: BackgroundRecord = {
          kind: "background",
          seq: version,
          at: this.deps.clock.now().toISOString(),
          sourceSeq: job.next.source.seq,
          sceneId: String(job.next.source.scene ?? 0),
          task: WORLD_FOLLOWUP_TASK,
          payload: savedPayload,
          patches: merged ? [...merged] : [],
        };
        const line = serializeRecord(record);
        try {
          await this.deps.saves.appendAt(id, version, line);
        } catch (error) {
          if (error instanceof SaveOwnershipError || error instanceof CheckpointConflictError)
            throw error;
          // 只重试保存已收到的结果；先核对首写是否成功，绝不再次请求模型。
          const stored = await this.deps.saves.loadLog(id);
          if (stored.records.length !== version) {
            const existing = stored.records[version];
            // Schema parsing can reorder fields; compare both canonical records.
            if (
              !existing ||
              serializeRecord(existing) !== serializeRecord(LogRecordSchema.parse(record))
            )
              throw error;
          } else {
            await this.deps.saves.appendAt(id, version, line);
          }
        }
        await this.deps.maybeSnapshot(id, version + 1);
        this.changed(id);
        return true;
      });
      // 失败仅锁住本轨；同轨下一批须等游标推进或玩家手动恢复。
      if (!committed || payload.status === "error" || payload.status === "blocked") return;
    }
  }
}
