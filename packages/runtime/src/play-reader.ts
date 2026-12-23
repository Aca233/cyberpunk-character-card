import {
  type LogRecord,
  pickSnapshot,
  replay,
  type SaveMeta,
  type Snapshot,
  type WorldState,
} from "@cp/core";
import { WORLD_FOLLOWUP_TASK, WorldFollowupResultSchema } from "./background-world";
import { type SaveStorage, SNAPSHOT_KEEP } from "./ports";
import { readTailRecord, validateCurrentWorld, verifySnapshots } from "./save-migration";

interface PlayState {
  readonly id: string;
  readonly meta: SaveMeta;
  readonly records: readonly LogRecord[];
  readonly world: WorldState;
  readonly steps: ReadonlySet<number>;
  readonly snapshots: readonly Snapshot[];
}

/** 只缓存最近一份已验证的只追加时间线。导出和诊断始终从原始记录取完整生成过程。 */
export class PlayReader {
  private current: PlayState | undefined;
  constructor(private readonly saves: SaveStorage) {}

  forget(id: string): void {
    if (this.current?.id === id) this.current = undefined;
  }

  async load(id: string): Promise<PlayState> {
    const { saves } = this;
    const cached = this.current?.id === id && saves.readLogTail ? this.current : undefined;
    const offset = cached?.records.length ?? 0;
    const meta = cached?.meta ?? (await saves.readMeta(id));
    const rows = saves.readLogTail ? await saves.readLogTail(id, offset) : undefined;
    if (cached && rows?.length === 0) return cached;
    const steps = new Set(cached?.steps);
    const records = [...(cached?.records ?? [])];
    const retain = (row: LogRecord) => {
      if (row.kind === "turn" && row.generationSteps) {
        const { generationSteps, ...story } = row;
        if (generationSteps.length > 0) steps.add(row.seq);
        records.push(story);
      } else if (row.kind === "background" && row.task === WORLD_FOLLOWUP_TASK) {
        const { generationSteps: _trace, ...payload } = WorldFollowupResultSchema.parse(
          row.payload,
        );
        records.push({ ...row, payload });
      } else records.push(row);
    };
    if (rows) {
      for (const row of rows) retain(readTailRecord(row, records.length));
    } else {
      for (const row of (await saves.loadLog(id)).records) retain(row);
    }
    const snapshots =
      cached?.snapshots ?? verifySnapshots(meta, records, await saves.readSnapshots(id));
    const base = pickSnapshot(snapshots, records);
    if (!base) throw new Error("缺少可用的开局基线，未修改原档");
    const world = replay(base, records);
    validateCurrentWorld(world);
    // 最近几个内存快照供变更通知和撤销重放，不持久化；零号始终保留。
    const recent = snapshots
      .filter((s) => s.nextSeq > 0 && s.nextSeq < records.length)
      .slice(1 - SNAPSHOT_KEEP);
    this.current = {
      id,
      meta,
      records,
      steps,
      world,
      snapshots: [
        { nextSeq: 0, world: snapshots[0]?.world ?? base.world },
        ...recent,
        ...(records.length ? [{ nextSeq: records.length, world }] : []),
      ],
    };
    return this.current;
  }

  async snapshots(
    id: string,
    meta: SaveMeta,
    records: readonly LogRecord[],
  ): Promise<readonly Snapshot[]> {
    if (this.current?.id === id && this.saves.readLogTail) return this.current.snapshots;
    return verifySnapshots(
      meta,
      records,
      (await this.saves.readSnapshots(id)).filter((s) => s.nextSeq <= records.length),
    );
  }
}
