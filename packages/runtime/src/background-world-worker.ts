import {
  type BackgroundRecord,
  type Clock,
  characterRules,
  effectiveTurns,
  type LogRecord,
  LogRecordSchema,
  logVersion,
  NarratorAbortedError,
  NarratorBlockedError,
  type Rng,
  runDeferredWorldTasks,
  type SaveMeta,
  serializeRecord,
  stateOf,
  type TurnCheckpoint,
  voidedSeqs,
  type WorldState,
} from "@cp/core";
import {
  type BackgroundWorldStatus,
  backgroundWorldStatus,
  hasWorldTasks,
  nextWorldFollowup,
  pendingWorldFollowups,
  WORLD_FOLLOWUP_TASK,
  type WorldFollowupResult,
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

/**
 * Persistent per-save world worker. Network work never holds the save lock;
 * a durable attempt and exact source/version checks protect every result.
 * Running attempts restored after a refresh require explicit player retry.
 */
export class BackgroundWorldWorker {
  private readonly workers = new Map<string, AbortController>();
  private readonly attempts = new Map<AbortController, number>();
  private readonly cancellations = new Map<string, Set<number>>();
  private readonly errors = new Map<string, string>();
  private readonly pauses = new Map<string, number>();
  private readonly restartRequested = new Set<string>();

  constructor(private readonly deps: BackgroundWorldWorkerDeps) {}

  isRunning(id: string): boolean {
    return this.workers.has(id);
  }

  status(id: string, records: readonly LogRecord[]): BackgroundWorldStatus {
    const pending = pendingWorldFollowups(records);
    const error = this.errors.get(id);
    const canceled = this.cancellations.get(id);
    const recoveringCancellation = pending.some(
      (item) =>
        item.status === "running" && item.resultSeq !== undefined && canceled?.has(item.resultSeq),
    );
    const status = error
      ? { status: "error" as const, pending: pending.length, error }
      : backgroundWorldStatus(
          pending,
          recoveringCancellation || this.workers.get(id)?.signal.aborted === false,
        );
    if (recoveringCancellation || nextWorldFollowup(pending)) this.schedule(id);
    return status;
  }

  forget(id: string): void {
    this.cancel(id);
    this.errors.delete(id);
    this.cancellations.delete(id);
    this.restartRequested.delete(id);
    this.changed(id);
  }

  private changed(id: string): void {
    this.deps.backgroundEvents?.publish(id);
  }

  cancel(saveId: string): void {
    const controller = this.workers.get(saveId);
    if (!controller) return;
    controller.abort();
    const attempt = this.attempts.get(controller);
    if (attempt !== undefined) {
      const canceled = this.cancellations.get(saveId) ?? new Set<number>();
      canceled.add(attempt);
      this.cancellations.set(saveId, canceled);
    }
  }

  async withPaused<T>(saveId: string, work: () => Promise<T>): Promise<T> {
    this.pauses.set(saveId, (this.pauses.get(saveId) ?? 0) + 1);
    this.cancel(saveId);
    try {
      return await work();
    } finally {
      const remaining = (this.pauses.get(saveId) ?? 1) - 1;
      if (remaining > 0) this.pauses.set(saveId, remaining);
      else this.pauses.delete(saveId);
      this.schedule(saveId);
    }
  }

  /** 后台失败只能由用户主动恢复；待处理事实、成功部分及拒答分类都保留在日志里。 */
  retry(id: string): Promise<BackgroundWorldReply> {
    this.cancel(id);
    return this.deps.locks.run(id, async () => {
      const { records } = await this.deps.load(id);
      if (this.deps.hub.running(id)) {
        return { status: 409, body: { error: "本轮仍在生成，请结束后再恢复后台更新" } };
      }
      const pending = pendingWorldFollowups(records);
      const { checkpoint, checkpointError } = await this.deps.checkpointState(id);
      if (checkpointError || checkpoint) {
        return {
          status: 409,
          body: { error: checkpointError ?? "请先继续或放弃未完成回合，再恢复后台更新" },
        };
      }
      const failed = pending.filter((job) => job.status !== "pending");
      const version = logVersion(records);
      const lines = failed.map((job, index) =>
        serializeRecord({
          kind: "background",
          seq: version + index,
          at: this.deps.clock.now().toISOString(),
          sourceSeq: job.source.seq,
          sceneId: String(job.source.scene ?? 0),
          task: WORLD_FOLLOWUP_TASK,
          payload: {
            status: "pending",
            remaining: job.tasks,
            errors: [],
            notes: ["玩家主动恢复后台更新"],
            generationSteps: [],
          } satisfies WorldFollowupResult,
          patches: [],
        }),
      );
      if (lines.length > 0) await this.deps.saves.appendManyAt(id, version, lines);
      this.errors.delete(id);
      this.changed(id);
      this.schedule(id);
      return { status: 200, body: { pending: pending.length, version: version + lines.length } };
    });
  }

  schedule(id: string): void {
    const existing = this.workers.get(id);
    if (existing) {
      // Canceled network streams must unwind before another worker starts for
      // this save. Foreground operations never wait for that network cleanup.
      if (existing.signal.aborted) this.restartRequested.add(id);
      return;
    }
    if (this.errors.has(id) || this.pauses.has(id) || this.deps.hub.running(id)) return;
    const controller = new AbortController();
    this.workers.set(id, controller);
    void this.run(id, controller)
      .catch(async (error) => {
        if (controller.signal.aborted) return;
        const redact = await this.deps.config.redactor();
        if (controller.signal.aborted || this.workers.get(id) !== controller) return;
        const message = redact(error instanceof Error ? error.message : String(error));
        this.errors.set(
          id,
          `后台更新结果尚未可靠保存：${message}；正文和待办仍保留，请勿刷新，可手动重试`,
        );
        this.deps.log(`存档 ${id} 后台更新失败：${message}`);
        this.changed(id);
      })
      .finally(() => {
        const attempted = this.attempts.has(controller);
        this.attempts.delete(controller);
        if (this.workers.get(id) === controller) this.workers.delete(id);
        // A blocked/no-op start must not publish: state() can schedule pending
        // tasks, so publishing every no-op would create an endless refetch loop.
        if (attempted) this.changed(id);
        if (this.restartRequested.delete(id)) this.schedule(id);
      });
  }

  private async run(id: string, controller: AbortController): Promise<void> {
    const signal = controller.signal;
    while (!signal.aborted) {
      const job = await this.deps.locks.run(id, async () => {
        if (signal.aborted || this.deps.hub.running(id) || this.pauses.has(id)) return;
        let loaded = await this.deps.load(id);
        // 闪回期间冻结现实世界；原始待办留在日志，回到现在后再恢复。
        if (characterRules.CharacterStateSchema.parse(stateOf(loaded.world, "character")).flashback)
          return;
        const { checkpoint, checkpointError } = await this.deps.checkpointState(id);
        if (checkpointError || checkpoint) return;
        let pending = pendingWorldFollowups(loaded.records);
        const canceled = this.cancellations.get(id);
        if (canceled) {
          const interrupted = pending.filter(
            (item) =>
              item.status === "running" &&
              item.resultSeq !== undefined &&
              canceled.has(item.resultSeq),
          );
          const resumed: BackgroundRecord[] = interrupted.map((item, index) => ({
            kind: "background",
            seq: loaded.records.length + index,
            at: this.deps.clock.now().toISOString(),
            sourceSeq: item.source.seq,
            sceneId: String(item.source.scene ?? 0),
            task: WORLD_FOLLOWUP_TASK,
            payload: {
              status: "pending",
              remaining: item.tasks,
              errors: [],
              notes: ["新操作已取消旧后台请求，待办将按最新状态重算"],
              generationSteps: [],
            } satisfies WorldFollowupResult,
            patches: [],
          }));
          if (resumed.length > 0) {
            await this.deps.saves.appendManyAt(
              id,
              loaded.records.length,
              resumed.map(serializeRecord),
            );
            loaded = { ...loaded, records: [...loaded.records, ...resumed] };
            pending = pendingWorldFollowups(loaded.records);
            this.changed(id);
          }
          this.cancellations.delete(id);
        }
        const next = nextWorldFollowup(pending);
        if (!next) return;
        const turns = effectiveTurns(loaded.records);
        const last = turns.at(-1);
        // 未定稿仍可按账目改写；不要让补丁插在原回合和替换回合之间。
        if (last?.draft || last?.unsettled !== undefined) return;
        const latest = turns.findLast(
          (turn) => !turn.ooc && !turn.draft && turn.unsettled === undefined,
        );
        if (!latest) return;
        const beforeSource = await this.deps.worldAt(
          id,
          loaded.meta,
          loaded.records.slice(0, next.source.seq),
        );
        const beforeLatest =
          latest.seq === next.source.seq
            ? beforeSource
            : await this.deps.worldAt(id, loaded.meta, loaded.records.slice(0, latest.seq));
        if (signal.aborted || this.deps.hub.running(id) || this.pauses.has(id)) return;
        const attempt: BackgroundRecord = {
          kind: "background",
          seq: logVersion(loaded.records),
          at: this.deps.clock.now().toISOString(),
          sourceSeq: next.source.seq,
          sceneId: String(next.source.scene ?? 0),
          task: WORLD_FOLLOWUP_TASK,
          payload: {
            status: "running",
            remaining: next.tasks,
            errors: [],
            notes: ["后台请求已登记；刷新或意外中断后须手动重试"],
            generationSteps: [],
          } satisfies WorldFollowupResult,
          patches: [],
        };
        this.attempts.set(controller, attempt.seq);
        await this.deps.saves.appendAt(id, attempt.seq, serializeRecord(attempt));
        this.changed(id);
        return {
          ...loaded,
          records: [...loaded.records, attempt],
          next,
          latest,
          beforeSource,
          beforeLatest,
          version: attempt.seq + 1,
        };
      });
      if (!job || signal.aborted) return;
      const runtime = { data: this.deps.dataFor(job.meta) };
      const redact = await this.deps.config.redactor();
      const trace = new GenerationTrace(await this.deps.config.secrets(), () => undefined);
      let payload: WorldFollowupResult;
      let patches: BackgroundRecord["patches"] = [];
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
            onGenerationStep: (step) => trace.snapshot({ ...step, model: profile.model }),
            onGenerationDelta: (delta) => trace.delta(delta),
          },
          {
            source: job.next.source,
            beforeSource: job.beforeSource,
            world: job.world,
            records: job.records,
            tasks: job.next.tasks,
            latest: job.latest,
            beforeLatest: job.beforeLatest,
          },
        );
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
          usage: result.usage,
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
      if (signal.aborted) return;
      const committed = await this.deps.locks.run(id, async () => {
        if (signal.aborted || this.deps.hub.running(id) || this.pauses.has(id)) return false;
        const { records } = await this.deps.load(id);
        const version = logVersion(records);
        if (voidedSeqs(records).has(job.next.source.seq)) return false;
        const active = pendingWorldFollowups(records).find(
          (item) => item.source.seq === job.next.source.seq,
        );
        // 另一标签已完成、重试或接手同一待办时，旧 attempt 不能覆盖它的状态。
        if (active?.resultSeq !== job.version - 1) return false;
        const { checkpoint, checkpointError } = await this.deps.checkpointState(id);
        if (checkpointError || checkpoint) return false;
        if (signal.aborted || this.deps.hub.running(id) || this.pauses.has(id)) return false;
        const stale = version !== job.version;
        let mergePatches = patches;
        let incompatible = false;
        if (stale) {
          // 按变更域兼容合并：检查前台自 job.version 以来实际改动的 slice；
          // 若本次后台补丁只改动前台完全未碰过的 slice，则安全直接合入，避免流畅游玩时后台反复白算饿死。
          const foregroundSlices = new Set<string>();
          for (const rec of records.slice(job.version)) {
            const recPatches = "patches" in rec && Array.isArray(rec.patches) ? rec.patches : [];
            for (const p of recPatches) {
              if (
                Array.isArray(p.path) &&
                p.path[0] === "slices" &&
                typeof p.path[1] === "string"
              ) {
                foregroundSlices.add(p.path[1]);
              } else {
                foregroundSlices.add("*");
              }
            }
          }
          if (foregroundSlices.has("*")) {
            incompatible = true;
            mergePatches = [];
          } else {
            const compatible = patches.filter(
              (p) =>
                Array.isArray(p.path) &&
                p.path[0] === "slices" &&
                typeof p.path[1] === "string" &&
                !foregroundSlices.has(p.path[1]),
            );
            incompatible = compatible.length !== patches.length;
            mergePatches = incompatible ? [] : compatible;
          }
        }
        const savedPayload = incompatible
          ? {
              ...payload,
              status:
                payload.status === "blocked" || payload.status === "error"
                  ? payload.status
                  : ("pending" as const),
              remaining: job.next.tasks,
              notes: [
                ...payload.notes,
                "后台期间前台改动了同一状态域，旧补丁已放弃并保留待办按最新状态重算",
              ],
            }
          : stale && mergePatches.length > 0
            ? {
                ...payload,
                notes: [
                  ...payload.notes,
                  "前台推进期间改动了互不冲突的状态域，本次后台演进已安全合入",
                ],
              }
            : payload;
        const record: BackgroundRecord = {
          kind: "background",
          seq: version,
          at: this.deps.clock.now().toISOString(),
          sourceSeq: job.next.source.seq,
          sceneId: String(job.next.source.scene ?? 0),
          task: WORLD_FOLLOWUP_TASK,
          payload: savedPayload,
          patches: incompatible ? [] : mergePatches,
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
      // 陈旧结果整组弃用，原始待办仍在；下次状态读取/回合提交从最新状态重算。
      if (!committed || payload.status === "error" || payload.status === "blocked") return;
    }
  }
}
