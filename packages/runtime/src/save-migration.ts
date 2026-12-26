import {
  applyRecordPatches,
  type LogRecord,
  LogRecordSchema,
  newGameWorld,
  type ParsedLog,
  parseLog,
  pickSnapshot,
  replay,
  type SaveMeta,
  SaveMetaSchema,
  type Snapshot,
  type TurnCheckpoint,
  TurnCheckpointSchema,
  validateCheckpointReplay,
  validateDomainWorld,
  validateThreadCityReferences,
  voidedSeqs,
  type WorldState,
} from "@cp/core";
import { z } from "zod";
import { pendingWorldFollowups, storyEnded } from "./background-world";
import { replacementPrefix } from "./replacement";
import { workshopRuntime } from "./workshop-content";

const WorldSchema = z.strictObject({
  time: z.number().int(),
  slices: z.record(z.string(), z.unknown()),
});
const SnapshotSchema = z.strictObject({ nextSeq: z.number().int().min(0), world: WorldSchema });

export interface RawSaveBundle {
  readonly meta: unknown;
  readonly records: readonly unknown[];
  readonly snapshots: readonly unknown[];
  readonly checkpoint?: unknown;
}

export interface CurrentSaveBundle {
  readonly meta: SaveMeta;
  readonly records: readonly LogRecord[];
  readonly snapshots: readonly Snapshot[];
  readonly checkpoint?: TurnCheckpoint;
}

export function saveRuntime(meta: SaveMeta) {
  return workshopRuntime(
    meta.workshopPacks ?? [],
    meta.board?.customCyberware,
    meta.board?.kit?.customItems,
    [...(meta.board?.npcOverrides ?? []), ...(meta.board?.people ?? [])],
    meta.opening,
  );
}

export function saveInitialWorld(meta: SaveMeta): WorldState {
  return newGameWorld(meta, saveRuntime(meta).content);
}

function equal(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && equal(Reflect.get(a, key), Reflect.get(b, key)))
  );
}

export function parseCurrentSaveMeta(raw: unknown): SaveMeta {
  const version = z.record(z.string(), z.unknown()).parse(raw).schemaVersion;
  if (version !== 3) {
    throw new Error(
      `存档结构版本 ${String(version ?? 1)} 已停用，当前仅支持版本 3 存档，原始数据未更改`,
    );
  }
  const meta = SaveMetaSchema.parse(raw);
  if (!equal(raw, meta)) throw new Error("存档元信息含旧字段或缺少版本 3 必填字段");
  return meta;
}

export function validateCurrentWorld(world: WorldState): void {
  WorldSchema.parse(world);
  try {
    // 领域入口同时校验严格 schema 与人物顺序/资产身份等跨字段索引，不补默认值。
    validateDomainWorld(world);
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    throw new Error(`世界状态不符合版本 3：${why}`);
  }
  validateThreadCityReferences(world);
}

function recordsOf(raw: readonly unknown[]): readonly LogRecord[] {
  const records = parseLog(raw.map((record) => `${JSON.stringify(record)}\n`).join("")).records;
  if (!equal(raw, records)) throw new Error("回合日志含当前版本不支持的字段，原始数据已保留");
  return records;
}

/** 存储文本先校验完整性，再保留原始 JSON 字段进入整包校验，避免 parseLog 静默去字段。 */
export function rawSaveRecords(text: string): readonly unknown[] {
  if (text !== "" && !text.endsWith("\n")) throw new Error("存档日志末尾不完整，原始数据已保留");
  if (text === "") return [];
  return text
    .slice(0, -1)
    .split("\n")
    .map((row, index): unknown => {
      try {
        return JSON.parse(row);
      } catch {
        throw new Error(`回合日志第 ${index + 1} 行不是合法的 JSON，原始数据已保留`);
      }
    });
}

export function parseCurrentSaveLog(text: string): ParsedLog {
  const records = recordsOf(rawSaveRecords(text));
  return { records, droppedPartialTail: false, cleanLength: text.length };
}

/** 热读取只反序列化本次追加；序号、作废引用等跨行约束由随后 replay 全局验证。 */
export function readTailRecord(line: string, seq: number): LogRecord {
  const rows = rawSaveRecords(line);
  if (rows.length !== 1) throw new Error(`日志 ${seq} 行数错误，未修改原档`);
  const record = LogRecordSchema.parse(rows[0]);
  if (record.seq !== seq || !equal(rows[0], record))
    throw new Error(`日志 ${seq} 序号或字段不合法，未修改原档`);
  return record;
}

/** 零号快照不可以自证。基于冻结的开局资料重新构建，并按实际持久化 JSON 比较。 */
function initialOf(meta: SaveMeta): WorldState {
  return JSON.parse(JSON.stringify(saveInitialWorld(meta)));
}

/** 本地首次读取及完整导出时验证所有快照，后续只使用已验过的前缀。 */
export function verifySnapshots(
  meta: SaveMeta,
  records: readonly LogRecord[],
  snapshots: readonly Snapshot[],
): Snapshot[] {
  const verified: Snapshot[] = [{ nextSeq: 0, world: initialOf(meta) }];
  for (const snapshot of [...snapshots].sort((a, b) => a.nextSeq - b.nextSeq)) {
    const prefix = records.slice(0, snapshot.nextSeq);
    const base = pickSnapshot(verified, prefix);
    if (
      !base ||
      snapshot.nextSeq > records.length ||
      !equal(snapshot.world, replay(base, prefix))
    ) {
      throw new Error(`快照 ${snapshot.nextSeq} 与对应日志不一致，原始存档未更改`);
    }
    if (snapshot.nextSeq !== verified.at(-1)?.nextSeq) verified.push(snapshot);
  }
  return verified;
}

function runPrefix(initial: WorldState, records: readonly LogRecord[]): WorldState {
  const voided = voidedSeqs(records);
  let world = initial;
  for (const record of records) {
    if (record.kind === "void" || record.kind === "audit" || voided.has(record.seq)) continue;
    world = applyRecordPatches(world, record.patches);
  }
  return world;
}

/** 相邻的 void 可能来自多次撤销。有快照的边界必须按当时的日志前缀重放并核对。 */
function skipVoidPrefix(
  record: LogRecord,
  records: readonly LogRecord[],
  snapshotVersions: ReadonlySet<number>,
): boolean {
  const nextSeq = record.seq + 1;
  return (
    record.kind === "void" && records[nextSeq]?.kind === "void" && !snapshotVersions.has(nextSeq)
  );
}

function currentWorlds(
  initial: WorldState,
  records: readonly LogRecord[],
  snapshotVersions: ReadonlySet<number>,
) {
  validateCurrentWorld(initial);
  const worlds: (WorldState | undefined)[] = [initial];
  let world = initial;
  for (const record of records) {
    if (skipVoidPrefix(record, records, snapshotVersions)) {
      worlds.push(undefined);
      continue;
    }
    if (record.kind === "void" || (record.kind === "turn" && record.replaces !== undefined)) {
      world = runPrefix(initial, records.slice(0, record.seq + 1));
    } else if (record.kind !== "audit") world = applyRecordPatches(world, record.patches);
    validateCurrentWorld(world);
    worlds.push(world);
  }
  return worlds;
}

function validateCheckpoint(
  checkpoint: TurnCheckpoint,
  records: readonly LogRecord[],
  meta: SaveMeta,
  worlds: { readonly initial?: WorldState; readonly current?: WorldState | undefined },
): void {
  if (checkpoint.baseVersion !== records.length)
    throw new Error("未完成回合不属于当前存档版本，原始断点未更改");
  const prefix =
    checkpoint.regenerateFrom === undefined
      ? []
      : replacementPrefix(
          records,
          checkpoint.regenerateFrom,
          checkpoint.inputKey,
          checkpoint.updatedAt,
        );
  const history = prefix.length ? [...records, ...prefix] : records;
  const base =
    worlds.current && !prefix.length
      ? worlds.current
      : runPrefix(worlds.initial ?? initialOf(meta), history);
  if (storyEnded(base)) throw new Error("故事已经结束，不能继续未完成回合");
  validateCheckpointReplay(checkpoint, base, history, saveRuntime(meta).data);
  if (checkpoint.stage !== "extracted") return;
  const extracted = checkpoint.extracted;
  if (!extracted) throw new Error("未完成回合缺少已结算结果，原始断点未更改");
  validateCurrentWorld(extracted.settledWorld);
  if (!equal(applyRecordPatches(base, extracted.settledPatches), extracted.settledWorld)) {
    throw new Error("未完成回合的结算补丁与世界不一致，原始断点未更改");
  }
}

/** 单独读取断点只能校验结构，导出时还要确保它能在这份日志上恢复。 */
export function canReplayCheckpoint(
  checkpoint: TurnCheckpoint,
  records: readonly LogRecord[],
  meta: SaveMeta,
  worlds: { readonly initial?: WorldState; readonly current?: WorldState | undefined },
): boolean {
  try {
    validateCheckpoint(checkpoint, records, meta, worlds);
    return true;
  } catch {
    return false;
  }
}

/** 纯准备阶段：仅校验当前版本 3 整包一致性，遇到旧格式或损坏数据明确报错。 */
function prepareBundle(raw: RawSaveBundle): CurrentSaveBundle {
  const meta = parseCurrentSaveMeta(raw.meta);
  const records = recordsOf(raw.records);
  pendingWorldFollowups(records);
  const snapshots = raw.snapshots.map((snapshot) => SnapshotSchema.parse(snapshot));
  const snapshotVersions = new Set(snapshots.map((snapshot) => snapshot.nextSeq));
  const initial = initialOf(meta);
  const worlds = currentWorlds(initial, records, snapshotVersions);
  const validatedSnapshots: Snapshot[] = [];
  for (const snapshot of snapshots) {
    const expected = worlds[snapshot.nextSeq];
    if (!expected || !equal(snapshot.world, expected)) {
      throw new Error(`快照 ${snapshot.nextSeq} 与对应日志不一致，原始存档未更改`);
    }
    if (!validatedSnapshots.some((entry) => entry.nextSeq === snapshot.nextSeq)) {
      validatedSnapshots.push({ nextSeq: snapshot.nextSeq, world: expected });
    }
  }
  for (const nextSeq of [0, records.length]) {
    if (!validatedSnapshots.some((snapshot) => snapshot.nextSeq === nextSeq)) {
      const world = worlds[nextSeq];
      if (!world) throw new Error("存档停留在未完成的连续撤销中，原始数据已保留");
      validatedSnapshots.push({ nextSeq, world });
    }
  }
  let checkpoint: TurnCheckpoint | undefined;
  if (raw.checkpoint !== undefined) {
    const baseVersion = z.record(z.string(), z.unknown()).parse(raw.checkpoint).baseVersion;
    if (!Number.isInteger(baseVersion) || typeof baseVersion !== "number" || !worlds[baseVersion]) {
      throw new Error("未完成回合的断点版本不在日志范围内，原始断点未更改");
    }
    if (z.record(z.string(), z.unknown()).parse(raw.checkpoint).schemaVersion !== 5)
      throw new Error("未完成回合使用旧版记账协议，无法恢复。原始存档和断点已保留。");
    checkpoint = TurnCheckpointSchema.parse(raw.checkpoint);
    try {
      validateCheckpoint(checkpoint, records, meta, { initial, current: worlds[records.length] });
    } catch (error) {
      throw new Error(
        `未完成回合无法按存档重放，未导入：${error instanceof Error ? error.message : "断点数据不一致"}`,
      );
    }
  }
  return {
    meta,
    records,
    snapshots: validatedSnapshots.sort((a, b) => a.nextSeq - b.nextSeq),
    ...(checkpoint ? { checkpoint } : {}),
  };
}

export function prepareSaveBundle(raw: RawSaveBundle): CurrentSaveBundle {
  try {
    return prepareBundle(raw);
  } catch (error) {
    if (error instanceof z.ZodError) {
      throw new Error(`存档数据结构损坏或版本不受支持，原始数据已保留：${error.message}`);
    }
    throw error;
  }
}
