import {
  applyRecordPatches,
  consolidateDomainWorld,
  expandDomainWorld,
  type LogRecord,
  legacyHealthStorageInitial,
  legacyNpcTieKnowledgeInitial,
  migrateCityThreadOwnership,
  migrateHealthStorage,
  migrateNpcTieKnowledge,
  newGameWorld,
  type ParsedLog,
  parseLog,
  type SaveMeta,
  SaveMetaSchema,
  type Snapshot,
  serializeRecord,
  type TurnCheckpoint,
  TurnCheckpointSchema,
  validateDomainWorld,
  validateThreadCityReferences,
  voidedSeqs,
  type WorldState,
} from "@cp/core";
import { z } from "zod";
import { pendingWorldFollowups } from "./background-world";
import { workshopRuntime } from "./workshop-content";

const WorldSchema = z.strictObject({
  time: z.number().int(),
  slices: z.record(z.string(), z.unknown()),
});
const SnapshotSchema = z.strictObject({ nextSeq: z.number().int().min(0), world: WorldSchema });
const LegacyMetaSchema = SaveMetaSchema.omit({ schemaVersion: true }).extend({
  schemaVersion: z.union([z.literal(1), z.literal(2)]).optional(),
});
type HistoricalVersion = 1 | 2;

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
  readonly migrated: boolean;
}

/** 转换只在此入口运行一次；运行时系统、重放与指令层始终只处理当前 owner。 */
function convertWorld(
  world: WorldState,
  version: HistoricalVersion,
  previous?: WorldState,
): WorldState {
  const flat =
    version === 1
      ? migrateNpcTieKnowledge(
          migrateCityThreadOwnership(
            migrateHealthStorage(world),
            previous === undefined ? undefined : expandDomainWorld(previous),
          ),
        )
      : world;
  const converted = consolidateDomainWorld(flat);
  // 两种方向都必须原样保留：不能靠 Zod 的默认值或去字段掩盖旧档损坏。
  if (!equal(flat, expandDomainWorld(converted))) {
    throw new Error("存档领域转换无法原样保留历史状态，原始数据已保留");
  }
  return converted;
}

export function saveInitialWorld(meta: SaveMeta): WorldState {
  const runtime = workshopRuntime(
    meta.workshopPacks ?? [],
    meta.board?.customCyberware,
    meta.board?.kit?.customItems,
    [...(meta.board?.npcOverrides ?? []), ...(meta.board?.people ?? [])],
  );
  return newGameWorld(meta, runtime.content);
}

/** 仅用于旧日志从零重放，不能拿当前 schema 补默认值后解释旧路径。 */
function historicalInitialWorld(meta: SaveMeta, version: HistoricalVersion): WorldState {
  const flat = expandDomainWorld(saveInitialWorld(meta));
  if (version === 2) return flat;
  const world = legacyNpcTieKnowledgeInitial(legacyHealthStorageInitial(flat));
  const city: Record<string, unknown> = {
    ...(world.slices.city as Record<string, unknown>),
    events: [],
  };
  delete city.eventFacts;
  delete city.eventPins;
  return { ...world, slices: { ...world.slices, city } };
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

/** 旧元信息允许补已有默认值，但不能丢失或改写任何已保存的字段。 */
function preservesInput(raw: unknown, parsed: unknown): boolean {
  if (Object.is(raw, parsed)) return true;
  if (typeof raw !== "object" || raw === null || typeof parsed !== "object" || parsed === null)
    return false;
  if (Array.isArray(raw) !== Array.isArray(parsed)) return false;
  if (Array.isArray(raw) && raw.length !== (parsed as unknown[]).length) return false;
  return Object.keys(raw).every(
    (key) =>
      Object.hasOwn(parsed, key) && preservesInput(Reflect.get(raw, key), Reflect.get(parsed, key)),
  );
}

export function parseCurrentSaveMeta(raw: unknown): SaveMeta {
  const meta = SaveMetaSchema.parse(raw);
  if (!equal(raw, meta)) throw new Error("存档元信息含旧字段或缺少版本 3 必填字段");
  return meta;
}

type Patches = Extract<LogRecord, { kind: "turn" }>["patches"];
/** 对象递归、数组按整体替换；不执行指令、不掷骰、不修改旧输入。 */
function changes(before: unknown, after: unknown, path: (string | number)[] = []): Patches {
  if (equal(before, after)) return [];
  if (
    typeof before !== "object" ||
    before === null ||
    Array.isArray(before) ||
    typeof after !== "object" ||
    after === null ||
    Array.isArray(after)
  )
    return [{ op: "replace", path, value: after }];
  const patches: Patches = [];
  for (const key of Object.keys(before)) {
    if (!Object.hasOwn(after, key)) patches.push({ op: "remove", path: [...path, key] });
  }
  for (const key of Object.keys(after)) {
    if (!Object.hasOwn(before, key)) {
      patches.push({ op: "add", path: [...path, key], value: Reflect.get(after, key) });
    } else
      patches.push(...changes(Reflect.get(before, key), Reflect.get(after, key), [...path, key]));
  }
  return patches;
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

const HistoricalRollSchema = z.strictObject({
  purpose: z.string(),
  sides: z.number().int().min(2),
  faces: z.array(z.number().int().min(1)).min(1),
});
const HistoricalCheckSchema = z.strictObject({
  kind: z.literal("check"),
  seq: z.number().int().min(0),
  at: z.string(),
  requestId: z.string().min(1),
  checkId: z.string().min(1),
  roll: HistoricalRollSchema,
});
const HistoricalMechanicsSchema = z.strictObject({
  dice: z.array(HistoricalRollSchema).optional(),
  voices: z.array(z.unknown()).optional(),
  check: z.unknown().optional(),
  resolves: z.string().optional(),
});

/** 历史机械记录只在迁移边界识别；审计载荷保留原值，不再参与当前结算。 */
function historicalRecords(raw: readonly unknown[]): readonly LogRecord[] {
  return recordsOf(
    raw.map((record) => {
      const source = z.record(z.string(), z.unknown()).parse(record);
      if (source.kind === "check") {
        const old = HistoricalCheckSchema.parse(source);
        return {
          kind: "audit",
          seq: old.seq,
          at: old.at,
          requestId: old.requestId,
          source: "legacy-check",
          payload: { checkId: old.checkId, roll: old.roll },
        };
      }
      if (source.kind !== "turn") return source;
      const { dice, voices, check, resolves, ...current } = source;
      const mechanics = Object.fromEntries(
        Object.entries({ dice, voices, check, resolves }).filter(([key]) =>
          Object.hasOwn(source, key),
        ),
      );
      if (Object.keys(mechanics).length === 0) return current;
      HistoricalMechanicsSchema.parse(mechanics);
      const audit = current.audit === undefined ? [] : z.array(z.unknown()).parse(current.audit);
      return {
        ...current,
        audit: [...audit, { source: "legacy-turn-mechanics", payload: mechanics }],
      };
    }),
  );
}

/** 存储文本先校验完整性，再保留原始 JSON 字段进入整包校验，避免 parseLog 静默去字段。 */
export function rawSaveRecords(text: string): readonly unknown[] {
  // 不先用当前 LogRecordSchema 解释历史行；旧 kind/check 字段仅由迁移器读取。
  if (text !== "" && !text.endsWith("\n"))
    throw new Error("存档日志末尾不完整，原始数据已保留，未迁移");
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

function runPrefix(initial: WorldState, records: readonly LogRecord[]): WorldState {
  const voided = voidedSeqs(records);
  let world = initial;
  for (const record of records) {
    if (record.kind === "void" || record.kind === "audit" || voided.has(record.seq)) continue;
    world = applyRecordPatches(world, record.patches);
  }
  return world;
}

/** 保留每条记录的身份和撤销语义；重新生成的是 owner 改变后的差量，而非只换最终快照。 */
function migrateRecords(
  initial: WorldState,
  records: readonly LogRecord[],
  version: HistoricalVersion,
) {
  const currentInitial = convertWorld(initial, version);
  validateCurrentWorld(currentInitial);
  const migrated: LogRecord[] = [];
  const states: (WorldState | undefined)[] = [currentInitial];
  const legacyStates: (WorldState | undefined)[] = [initial];
  let oldWorld = initial;
  let currentWorld = currentInitial;
  let replayedWorld = currentInitial;
  for (const record of records) {
    // 一次撤销会原子写入连续多条 void；批次中间不是可读取或保存快照的世界。
    if (record.kind === "void" && records[record.seq + 1]?.kind === "void") {
      migrated.push(record);
      states.push(undefined);
      legacyStates.push(undefined);
      continue;
    }
    const invalidates =
      record.kind === "void" || (record.kind === "turn" && record.replaces !== undefined);
    if (invalidates) {
      const prefix = records.slice(0, record.seq + 1);
      const voided = voidedSeqs(prefix);
      oldWorld = initial;
      currentWorld = currentInitial;
      for (const prior of prefix.slice(0, -1)) {
        if (prior.kind === "void" || prior.kind === "audit" || voided.has(prior.seq)) continue;
        oldWorld = applyRecordPatches(oldWorld, prior.patches);
        currentWorld = convertWorld(oldWorld, version, currentWorld);
      }
    }
    if (record.kind === "void" || record.kind === "audit") {
      migrated.push(record);
    } else {
      const after = applyRecordPatches(oldWorld, record.patches);
      const converted = convertWorld(after, version, currentWorld);
      migrated.push({ ...record, patches: changes(currentWorld, converted) });
      oldWorld = after;
      currentWorld = converted;
    }
    const latest = migrated[migrated.length - 1];
    if (invalidates) replayedWorld = runPrefix(currentInitial, migrated);
    else if (latest && latest.kind !== "audit" && latest.kind !== "void") {
      replayedWorld = applyRecordPatches(replayedWorld, latest.patches);
    }
    if (!equal(replayedWorld, currentWorld)) {
      throw new Error(`第 ${record.seq} 条日志迁移后撤销/替换重放不一致，原始存档未更改`);
    }
    validateCurrentWorld(currentWorld);
    states.push(currentWorld);
    legacyStates.push(oldWorld);
  }
  return { records: migrated, states, legacyStates };
}

function currentWorlds(initial: WorldState, records: readonly LogRecord[]) {
  validateCurrentWorld(initial);
  const worlds: (WorldState | undefined)[] = [initial];
  let world = initial;
  for (const record of records) {
    if (record.kind === "void" && records[record.seq + 1]?.kind === "void") {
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

function migrateCheckpoint(
  raw: unknown,
  legacyBase: WorldState,
  currentBase: WorldState,
  version: HistoricalVersion,
): TurnCheckpoint {
  const source = z.record(z.string(), z.unknown()).parse(raw);
  if (
    version === 2
      ? source.schemaVersion !== 2
      : source.schemaVersion !== undefined && source.schemaVersion !== 1
  ) {
    throw new Error("旧存档的未完成回合断点结构版本不一致，原始断点未更改");
  }
  const extracted = source.extracted;
  let converted = source;
  if (extracted !== undefined) {
    const old = z.record(z.string(), z.unknown()).parse(extracted);
    const oldWorld = WorldSchema.parse(old.settledWorld);
    const oldPatches = z.array(z.unknown()).parse(old.settledPatches) as Patches;
    if (!equal(applyRecordPatches(legacyBase, oldPatches), oldWorld)) {
      throw new Error("未完成回合的结算补丁与旧世界不一致，原始断点未更改");
    }
    const settledWorld = convertWorld(oldWorld, version, currentBase);
    validateCurrentWorld(settledWorld);
    converted = {
      ...source,
      extracted: { ...old, settledWorld, settledPatches: changes(currentBase, settledWorld) },
    };
  }
  const current = { ...converted, schemaVersion: 3 };
  const parsed = TurnCheckpointSchema.parse(current);
  if (!preservesInput(current, parsed))
    throw new Error("未完成回合的断点含无法保留的字段，原始断点未更改");
  return parsed;
}

function validateCheckpoint(checkpoint: TurnCheckpoint, base: WorldState): void {
  if (checkpoint.stage !== "extracted") return;
  const extracted = checkpoint.extracted;
  if (!extracted) throw new Error("未完成回合缺少已结算结果，原始断点未更改");
  validateCurrentWorld(extracted.settledWorld);
  if (!equal(applyRecordPatches(base, extracted.settledPatches), extracted.settledWorld)) {
    throw new Error("未完成回合的结算补丁与世界不一致，原始断点未更改");
  }
}

/** 纯准备阶段：全部校验成功后调用方才可用一个原子事务替换整包。 */
function prepareBundle(raw: RawSaveBundle): CurrentSaveBundle {
  const version = z.record(z.string(), z.unknown()).parse(raw.meta).schemaVersion;
  if (version !== undefined && version !== 1 && version !== 2 && version !== 3) {
    throw new Error(`存档结构版本 ${String(version)} 不受支持，原始数据已保留`);
  }
  const migrated = version !== 3;
  const historicalVersion: HistoricalVersion = version === 2 ? 2 : 1;
  let meta: SaveMeta;
  if (migrated) {
    const legacy = LegacyMetaSchema.parse(raw.meta);
    if (!preservesInput(raw.meta, legacy))
      throw new Error("旧存档元信息含无法转换的字段，原始数据已保留");
    meta = SaveMetaSchema.parse({ ...legacy, schemaVersion: 3 });
  } else meta = parseCurrentSaveMeta(raw.meta);
  const original = migrated ? historicalRecords(raw.records) : recordsOf(raw.records);
  pendingWorldFollowups(original);
  const snapshots = raw.snapshots.map((snapshot) => SnapshotSchema.parse(snapshot));
  let records = original;
  let worlds: readonly (WorldState | undefined)[];
  let oldWorlds: readonly (WorldState | undefined)[];
  if (migrated) {
    const fromMeta = historicalInitialWorld(meta, historicalVersion);
    // v2 的零号快照包含当时的静态内容种子，应按当时初态解释旧补丁。
    const initial = snapshots.find((snapshot) => snapshot.nextSeq === 0)?.world ?? fromMeta;
    const result = migrateRecords(initial, original, historicalVersion);
    records = result.records;
    worlds = result.states;
    oldWorlds = result.legacyStates;
  } else {
    const initial =
      snapshots.find((snapshot) => snapshot.nextSeq === 0)?.world ?? saveInitialWorld(meta);
    worlds = currentWorlds(initial, records);
    oldWorlds = worlds;
  }
  const convertedSnapshots: Snapshot[] = [];
  for (const snapshot of snapshots) {
    const expected = oldWorlds[snapshot.nextSeq];
    const current = worlds[snapshot.nextSeq];
    if (!expected || !current || !equal(snapshot.world, expected)) {
      throw new Error(`快照 ${snapshot.nextSeq} 与对应日志不一致，原始存档未更改`);
    }
    if (!convertedSnapshots.some((entry) => entry.nextSeq === snapshot.nextSeq)) {
      convertedSnapshots.push({ nextSeq: snapshot.nextSeq, world: current });
    }
  }
  for (const nextSeq of [0, records.length]) {
    if (!convertedSnapshots.some((snapshot) => snapshot.nextSeq === nextSeq)) {
      const world = worlds[nextSeq];
      if (!world) throw new Error("存档停留在未完成的连续撤销中，原始数据已保留");
      convertedSnapshots.push({ nextSeq, world });
    }
  }
  let checkpoint: TurnCheckpoint | undefined;
  if (raw.checkpoint !== undefined) {
    const version = z.record(z.string(), z.unknown()).parse(raw.checkpoint).baseVersion;
    if (
      !Number.isInteger(version) ||
      typeof version !== "number" ||
      !worlds[version] ||
      !oldWorlds[version]
    ) {
      throw new Error("未完成回合的断点版本不在日志范围内，原始断点未更改");
    }
    checkpoint = migrated
      ? migrateCheckpoint(raw.checkpoint, oldWorlds[version], worlds[version], historicalVersion)
      : TurnCheckpointSchema.parse(raw.checkpoint);
    validateCheckpoint(checkpoint, worlds[version]);
  }
  return {
    meta,
    records,
    snapshots: convertedSnapshots.sort((a, b) => a.nextSeq - b.nextSeq),
    ...(checkpoint ? { checkpoint } : {}),
    migrated,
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

export function saveBundleLines(bundle: CurrentSaveBundle): readonly string[] {
  return bundle.records.map(serializeRecord);
}
