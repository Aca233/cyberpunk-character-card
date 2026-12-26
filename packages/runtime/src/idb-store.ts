import {
  effectiveTurns,
  type GenerationStep,
  GenerationStepSchema,
  type LogRecord,
  LogRecordSchema,
  type ParsedLog,
  parseLog,
  type SaveMeta,
  SaveMetaSchema,
  type Snapshot,
  type TurnCheckpoint,
  TurnCheckpointSchema,
  TurnInputSchema,
  turnInputKey,
} from "@cp/core";
import { z } from "zod";
import { WORLD_FOLLOWUP_TASK } from "./background-world";
import { TurnCheckpointCorruptError } from "./checkpoints";
import { acquireWriter, inTx, OWNERSHIP, req, type WriterOptions } from "./idb-transaction";
import { ImageBindingError, StoredImageSchema } from "./images";
import {
  type AppendOptions,
  assertCheckpointMatches,
  CheckpointConflictError,
  type CheckpointExpectation,
  checkpointForWrite,
  type DocStore,
  DuplicateRequestError,
  generationCacheComplete,
  isSaveId,
  type PlayLogRow,
  SaveExistsError,
  SaveIntegrityError,
  type SaveListMeta,
  SaveMovedError,
  SaveNotFoundError,
  type SaveStorage,
  SNAPSHOT_KEEP,
  SnapshotFileSchema,
} from "./ports";
import { AbortedError } from "./providers/http";
import {
  parseCurrentSaveLog,
  parseCurrentSaveMeta,
  readTailRecord,
  saveInitialWorld,
  validateCurrentWorld,
} from "./save-migration";

/**
 * IndexedDB 版存储：纯前端（静态网站）用，角色卡、预设、模型配置和存档都存在浏览器里。
 * 不依赖 Node；测试里用 fake-indexeddb。
 * 每次读写都在一个事务里，等事务 complete 才返回：返回了就是真的写进去了，出错时整个事务作废、什么都不留
 */

export const DB_NAME = "cyberpunk-character-card";
// 旧连接收到 versionchange 会关闭，不能让旧版客户端绕过写权继续修改同一个库。
const DB_VERSION = 3;
/** 整份文本，键是路径（characters/c-1.json、presets/active.json、config.json） */
const DOCS = "docs";
/** 存档的 meta，键是存档 id，值是 JSON 文本 */
const METAS = "metas";
/** 回合日志，键是 [存档 id, seq]；带详情的行另有轻摘要，不含步骤正文 */
const LOG = "log";
/** 快照，键是 [存档 id, nextSeq]，值是 JSON 文本 */
const SNAPSHOTS = "snapshots";
/** 仅存去重键 [存档 id, 记录种类, requestId] 和已建索引的版本 [存档 id]。 */
const REQUESTS = "requests";
/** 只按 [存档 id, seq] 取回；与轻日志同事务增删。 */
const STEPS = "generationSteps";
const SAVE_STORES = [DOCS, METAS, LOG, SNAPSHOTS, REQUESTS, STEPS];
const STORES = [...SAVE_STORES, OWNERSHIP];

/** 列表元信息只是只读投影，不解释存档版本或解析完整主板、工坊数据。 */
const SaveListMetaSchema = SaveMetaSchema.pick({
  title: true,
  characterId: true,
  createdAt: true,
  startTime: true,
})
  .strip()
  .extend({
    // 列表只返回开档时的身份，不读当前角色库，也不把完整简介放进列表缓存。
    character: SaveMetaSchema.shape.character
      .unwrap()
      .pick({
        name: true,
        visual: true,
        traits: true,
        brief: true,
      })
      .transform(({ name, visual, traits, brief }) => ({
        name,
        alias: visual?.alias ?? "",
        // 无主板出身特质的手写卡只在 characterBrief 首行记录了出身。
        origin:
          traits?.find((trait) => trait.slot === "origin")?.label ??
          brief.split("\n", 1)[0]?.split("，出身：")[1] ??
          "",
      }))
      .optional(),
  });

// 轻行自带引用，不能因冷表丢行就把有详情的记录导出成「从未生成」。
const SplitRowSchema = z.strictObject({
  line: z.string(),
  seq: z.number().int().nonnegative(),
  count: z.number().int().nonnegative(),
  cacheComplete: z.boolean(),
});
type SplitRow = z.infer<typeof SplitRowSchema>;
// 校验但不重排步骤对象键；原版 readLog 是逐字返回写入的 JSONL。
const GenerationSteps = z.array(GenerationStepSchema);
const StepsSchema = z.custom<GenerationStep[]>((value) => GenerationSteps.safeParse(value).success);
const DetailSchema = z.strictObject({
  seq: z.number().int().nonnegative(),
  position: z.number().int().nonnegative(),
  length: z.number().int().positive(),
  steps: StepsSchema,
});
type Detail = z.infer<typeof DetailSchema>;
type Split = { hot: SplitRow; cold: Detail | string };
type JoinedRow = { line: string; detail?: Detail; original?: string };

function traceOwner(row: Record<string, unknown>): Record<string, unknown> | undefined {
  if (row.kind === "turn") return row;
  if (
    row.kind === "background" &&
    row.task === WORLD_FOLLOWUP_TASK &&
    typeof row.payload === "object" &&
    row.payload !== null &&
    !Array.isArray(row.payload)
  ) {
    return row.payload as Record<string, unknown>;
  }
  return undefined;
}

/** 只拆指定位置的数组；不把字段顺序、内容包中的同名字段或空数组丢掉。 */
function splitLine(line: string, seq: number): Split | undefined {
  if (!line.includes("generationSteps") && !line.includes("\\u")) return undefined;
  const raw: Record<string, unknown> = JSON.parse(line);
  if (raw?.seq !== seq) return undefined;
  const owner = traceOwner(raw);
  if (!owner || !Object.hasOwn(owner, "generationSteps")) return undefined;

  const steps = StepsSchema.parse(owner.generationSteps);
  const position = Object.keys(owner).indexOf("generationSteps");
  // 应用写出的规范行只保存数组；手工留有空白或特殊转义的旧行按原文冷存，保证逐字还原。
  const canonical = `${JSON.stringify(raw)}\n` === line;
  delete owner.generationSteps;
  return {
    hot: {
      line: `${JSON.stringify(raw)}\n`,
      seq,
      count: steps.length,
      cacheComplete: generationCacheComplete(steps),
    },
    cold: canonical ? { seq, position, steps, length: line.length } : line,
  };
}

function hotRow(value: unknown, seq: number): PlayLogRow {
  const row =
    typeof value === "string"
      ? { line: value, seq, count: 0, cacheComplete: false }
      : SplitRowSchema.parse(value);
  checkLine(row.line);
  if (row.seq !== seq) throw new Error(`生成详情引用与日志 ${seq} 不一致，原始数据已保留`);
  return row;
}

/** 校验引用后保持冷热分离；导出对象和单轮读取无需再串成整份 JSONL。 */
function joinRow(value: unknown, cold: unknown, seq: number): JoinedRow {
  const row = hotRow(value, seq);
  const invalid = () => new Error(`日志 ${seq} 的生成详情缺失、损坏或与记录不一致，原始数据已保留`);
  if (typeof value === "string") {
    if (cold !== undefined) throw invalid();
    return { line: row.line };
  }
  let detail: Detail;
  if (typeof cold === "string") {
    const original = splitLine(cold, seq);
    if (!original || original.hot.line !== row.line) throw invalid();
    const owner = traceOwner(JSON.parse(cold));
    if (!owner) throw invalid();
    detail = {
      seq,
      position: Object.keys(owner).indexOf("generationSteps"),
      length: cold.length,
      steps: StepsSchema.parse(owner.generationSteps),
    };
  } else {
    const parsed = DetailSchema.safeParse(cold);
    if (!parsed.success || parsed.data.seq !== seq) throw invalid();
    detail = parsed.data;
  }
  const raw = JSON.parse(row.line);
  const owner = traceOwner(raw);
  if (
    !owner ||
    raw.seq !== seq ||
    Object.hasOwn(owner, "generationSteps") ||
    detail.position > Object.keys(owner).length ||
    detail.steps.length !== row.count ||
    generationCacheComplete(detail.steps) !== row.cacheComplete
  )
    throw invalid();
  return { line: row.line, detail, ...(typeof cold === "string" ? { original: cold } : {}) };
}

/** 仅 Storage.readLog 需要恢复 JSON 原始字段位置。 */
function originalLine({ line, detail, original }: JoinedRow): string {
  if (!detail) return line;
  if (original !== undefined) return original;
  const raw = JSON.parse(line);
  const owner = traceOwner(raw);
  if (!owner) throw new Error(`日志 ${detail.seq} 的生成详情归属不明`);
  const fields = Object.entries(owner);
  fields.splice(detail.position, 0, ["generationSteps", detail.steps]);
  const restored = Object.fromEntries(fields);
  if (owner !== raw) raw.payload = restored;
  return `${JSON.stringify(owner === raw ? restored : raw)}\n`;
}

/** 版本事务独占整个库。只拆原来可辨认的行，其余原样保留交给严格读档报错。
 * 游标每次只持有一行；add/update 的任何请求失败均中止版本事务，不会提交半次升级。 */
function upgradeLog(tx: IDBTransaction): void {
  const cursor = tx.objectStore(LOG).openCursor();
  const details = tx.objectStore(STEPS);
  cursor.onsuccess = () => {
    const row = cursor.result;
    if (!row) return;
    const key = row.primaryKey;
    const line: unknown = row.value;
    if (
      typeof line === "string" &&
      Array.isArray(key) &&
      typeof key[1] === "number" &&
      line.endsWith("\n") &&
      line.indexOf("\n") === line.length - 1
    ) {
      let split: Split | undefined;
      try {
        split = splitLine(line, key[1]);
      } catch (error) {
        // 不用一个坏档挡住其他存档或设置，也绝不把损坏数据重写成合法空数组。
        if (!(error instanceof SyntaxError || error instanceof z.ZodError)) throw error;
      }
      if (split) {
        details.add(split.cold, key);
        row.update(split.hot);
      }
    }
    row.continue();
  };
}

async function openUnclaimedGameDb(name: string, factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open(name, DB_VERSION);
    request.onupgradeneeded = (event) => {
      const db = request.result;
      for (const store of STORES) {
        if (!db.objectStoreNames.contains(store)) db.createObjectStore(store);
      }
      if (event.oldVersion > 0 && request.transaction) upgradeLog(request.transaction);
    };
    request.onsuccess = () => {
      const db = request.result;
      // 别的标签页要升级数据库时先让开，免得把它卡住。
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error("打不开浏览器存储（IndexedDB）"));
  });
}

export async function openGameDb(
  name = DB_NAME,
  factory: IDBFactory = globalThis.indexedDB,
  options: WriterOptions = {},
): Promise<IDBDatabase> {
  const db = await openUnclaimedGameDb(name, factory);
  try {
    await acquireWriter(db, options);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function checkPath(path: string): string {
  const parts = path.split("/");
  if (parts.some((p) => p === "" || p === "." || p === ".." || p.includes("\\"))) {
    throw new Error(`路径不合法：${path}`);
  }
  return path;
}

function checkLine(line: string): void {
  if (!line.endsWith("\n") || line.indexOf("\n") !== line.length - 1) {
    throw new Error("每次只能追加一行完整的记录");
  }
}

/** 一个存档的全部日志行或快照：键 [id, 0] 到 [id, ∞] */
const saveRange = (id: string, from = 0) =>
  IDBKeyRange.bound([id, from], [id, Number.POSITIVE_INFINITY]);
const requestRange = (id: string) => IDBKeyRange.bound([id], [id, []]);

/** 已有日志（含导入包）只做去重投影，不改动历史；新追加则必须是唯一请求。 */
function indexHistory(store: IDBObjectStore, id: string, records: readonly LogRecord[]) {
  for (const record of records) {
    if (record.kind === "turn" || record.kind === "action") {
      store.put(record.seq, [id, record.kind, record.requestId]);
    }
  }
  store.put(records.length, [id]);
}

function addRows(
  tx: IDBTransaction,
  id: string,
  offset: number,
  lines: readonly string[],
  split: readonly (Split | undefined)[],
) {
  const log = tx.objectStore(LOG);
  const steps = tx.objectStore(STEPS);
  for (const [i, line] of lines.entries()) {
    const key = [id, offset + i];
    const row = split[i];
    log.add(row?.hot ?? line, key);
    if (row) steps.add(row.cold, key);
  }
}

/** 老库可能还没建立索引；已有索引必须与同一事务中的日志长度严格一致。 */
function checkIndexedVersion(indexed: unknown, count: number): void {
  if (indexed !== undefined && indexed !== count)
    throw new SaveIntegrityError(
      "存档请求索引与日志版本不一致，日志可能缺失，原始数据已保留。请从完整备份恢复。",
    );
}

async function indexAppend(
  tx: IDBTransaction,
  id: string,
  count: number,
  records: readonly LogRecord[],
) {
  const requests = tx.objectStore(REQUESTS);
  const indexed: unknown = await req(requests.get([id]));
  if (indexed === undefined) {
    // 升级前的存档只在首次写入时建一次索引；不能在只读路径偷偷做迁移。
    const lines = await req(tx.objectStore(LOG).getAll(saveRange(id)));
    indexHistory(
      requests,
      id,
      parseCurrentSaveLog(lines.map((row, seq) => hotRow(row, seq).line).join("")).records,
    );
  } else checkIndexedVersion(indexed, count);
  for (const record of records) {
    if (record.kind !== "turn" && record.kind !== "action") continue;
    const key = [id, record.kind, record.requestId];
    if (await req(requests.count(key))) throw new DuplicateRequestError();
    requests.add(record.seq, key);
  }
  requests.put(count + records.length, [id]);
}

async function checkCheckpoint(tx: IDBTransaction, id: string, expected: CheckpointExpectation) {
  const docs = tx.objectStore(DOCS);
  const path = `turn-checkpoints/${id}.json`;
  if (expected === null) {
    if (await req(docs.count(path))) throw new CheckpointConflictError();
  } else {
    const raw: unknown = await req(docs.get(path));
    if (typeof raw !== "string") throw new CheckpointConflictError();
    assertCheckpointMatches(id, raw, expected);
  }
  return path;
}

/** 角色卡、预设、模型配置、评测草稿：按路径存整份文本 */
export class IdbDocStore implements DocStore {
  constructor(private readonly db: IDBDatabase) {}

  async list(folder: string): Promise<string[]> {
    const prefix = `${checkPath(folder)}/`;
    const keys = await inTx(this.db, [DOCS], "readonly", (tx) =>
      req(tx.objectStore(DOCS).getAllKeys(IDBKeyRange.bound(prefix, `${prefix}￿`))),
    );
    return keys
      .filter((k): k is string => typeof k === "string")
      .map((k) => k.slice(prefix.length))
      .filter((name) => name !== "" && !name.includes("/"))
      .sort();
  }

  async read(path: string): Promise<string | undefined> {
    checkPath(path);
    // getAll 可区分缺键和键存在但存储值为 undefined 的情况。
    const values: unknown[] = await inTx(this.db, [DOCS], "readonly", (tx) =>
      req(tx.objectStore(DOCS).getAll(path, 1)),
    );
    if (!values.length) return undefined;
    const value = values[0];
    if (typeof value === "string") return value;
    const saveId = /^turn-checkpoints\/([a-z0-9-]+)\.json$/.exec(path)?.[1];
    if (saveId) throw new TurnCheckpointCorruptError(saveId, ["存储类型"]);
    throw new Error("文档存储格式损坏，原始数据已保留");
  }

  /** 浏览器里没有文件权限这回事；带密钥的内容（模型配置）只存在这个网站自己的存储里 */
  async write(path: string, text: string, _options?: { readonly secret?: boolean }): Promise<void> {
    checkPath(path);
    if (path.startsWith("turn-checkpoints/")) throw new CheckpointConflictError();
    // 即使多个运行时各持一份缓存，删档和迟到的预热写回也必须按同一存档串行。
    const embeddingSave = /^embeddings\/([a-z0-9-]+)\.json$/.exec(path)?.[1];
    await inTx(this.db, embeddingSave ? [DOCS, METAS] : [DOCS], "readwrite", async (tx) => {
      if (embeddingSave && !(await req(tx.objectStore(METAS).count(embeddingSave)))) return;
      await req(tx.objectStore(DOCS).put(text, path));
    });
  }

  /** 校验目标和比较绑定共用一个事务，防止其他标签页在读写之间覆盖选择。 */
  async updateImageBindings(
    saveId: string,
    update: (current: string | undefined) => string,
    options: {
      readonly imageId?: string;
      readonly turnSeq?: number;
      readonly signal?: AbortSignal;
    } = {},
  ): Promise<string> {
    if (!isSaveId(saveId)) throw new ImageBindingError("存档 id 不合法", 404);
    const { imageId, turnSeq, signal } = options;
    if (signal?.aborted) throw new AbortedError();

    let committed = false;
    let abort: (() => void) | undefined;
    const ensureActive = () => {
      if (signal?.aborted) throw new AbortedError();
    };
    try {
      return await inTx(this.db, [DOCS, METAS, LOG], "readwrite", async (tx) => {
        tx.addEventListener(
          "complete",
          () => {
            committed = true;
          },
          { once: true },
        );
        abort = () => {
          try {
            tx.abort();
          } catch {
            // 已提交的事务无法再取消；complete 是绑定写入的成功点。
          }
        };
        signal?.addEventListener("abort", abort, { once: true });
        ensureActive();

        if ((await req(tx.objectStore(METAS).count(saveId))) === 0) {
          throw new ImageBindingError("存档不存在，未绑定图片", 404);
        }
        ensureActive();
        const docs = tx.objectStore(DOCS);
        if (imageId !== undefined) {
          const imageText: unknown = await req(docs.get(`images/items/${imageId}.json`));
          ensureActive();
          let valid = false;
          if (typeof imageText === "string") {
            try {
              const parsed = StoredImageSchema.safeParse(JSON.parse(imageText));
              valid = parsed.success && parsed.data.id === imageId;
            } catch {
              // 不存在或损坏的图片不可成为新的绑定目标。
            }
          }
          if (!valid) throw new ImageBindingError("图片不存在或已损坏，未绑定图片", 404);
        }
        if (turnSeq !== undefined) {
          const rows = await req(tx.objectStore(LOG).getAll(saveRange(saveId)));
          ensureActive();
          const { records } = parseLog(rows.map((row, seq) => hotRow(row, seq).line).join(""));
          if (!effectiveTurns(records).some((turn) => turn.seq === turnSeq)) {
            throw new ImageBindingError("回合不存在或已作废，未绑定图片", 409);
          }
        }

        const path = `images/bindings/${saveId}.json`;
        const current: unknown = await req(docs.get(path));
        ensureActive();
        const next = update(typeof current === "string" ? current : undefined);
        ensureActive();
        await req(docs.put(next, path));
        return next;
      });
    } catch (error) {
      if (!committed && signal?.aborted) throw new AbortedError();
      throw error;
    } finally {
      if (abort) signal?.removeEventListener("abort", abort);
    }
  }

  async discardNonTextCheckpoint(saveId: string): Promise<boolean> {
    checkSaveId(saveId);
    return inTx(this.db, [DOCS, METAS], "readwrite", async (tx) => {
      await requireMeta(tx, saveId);
      const docs = tx.objectStore(DOCS);
      const path = `turn-checkpoints/${saveId}.json`;
      const values: unknown[] = await req(docs.getAll(path, 1));
      if (!values.length) return false;
      if (typeof values[0] === "string") throw new CheckpointConflictError();
      await req(docs.delete(path));
      return true;
    });
  }

  async writeCheckpoint(
    saveId: string,
    text: string | undefined,
    expected: CheckpointExpectation,
  ): Promise<boolean> {
    checkSaveId(saveId);
    const checkpoint = text === undefined ? undefined : checkpointForWrite(saveId, text, expected);
    return inTx(this.db, [DOCS, METAS, LOG], "readwrite", async (tx) => {
      await requireMeta(tx, saveId);
      if (checkpoint) {
        const count = await req(tx.objectStore(LOG).count(saveRange(saveId)));
        if (checkpoint.baseVersion !== count)
          throw new SaveMovedError(checkpoint.baseVersion, count);
      }
      const docs = tx.objectStore(DOCS);
      const path = await checkCheckpoint(tx, saveId, expected);
      if (text === undefined) {
        if (expected === null) return false;
        await req(docs.delete(path));
        return true;
      }
      await req(docs.put(text, path));
      return true;
    });
  }

  async remove(path: string): Promise<boolean> {
    checkPath(path);
    if (path.startsWith("turn-checkpoints/")) throw new CheckpointConflictError();
    return inTx(this.db, [DOCS], "readwrite", async (tx) => {
      const store = tx.objectStore(DOCS);
      if ((await req(store.count(path))) === 0) return false;
      await req(store.delete(path));
      return true;
    });
  }
}

/** 存档：meta、只追加的回合日志、快照。日志行的 seq 总是从 0 连续往上，所以条数就是下一条的 seq */
export class IdbSaveStore implements SaveStorage {
  constructor(private readonly db: IDBDatabase) {}

  async list(): Promise<string[]> {
    const keys = await inTx(this.db, [METAS], "readonly", (tx) =>
      req(tx.objectStore(METAS).getAllKeys()),
    );
    return keys.filter((k): k is string => typeof k === "string" && isSaveId(k)).sort();
  }

  async readSummary(id: string): Promise<SaveListMeta> {
    checkSaveId(id);
    const text: unknown = await inTx(this.db, [METAS], "readonly", (tx) =>
      req(tx.objectStore(METAS).get(id)),
    );
    if (typeof text !== "string") throw new SaveNotFoundError(`没有这个存档：${id}`);
    return SaveListMetaSchema.parse(JSON.parse(text));
  }

  async create(id: string, meta: SaveMeta): Promise<void> {
    checkSaveId(id);
    const body = `${JSON.stringify(SaveMetaSchema.parse(meta), null, 2)}\n`;
    await inTx(this.db, SAVE_STORES, "readwrite", async (tx) => {
      const metas = tx.objectStore(METAS);
      if ((await req(metas.count(id))) > 0) throw new SaveExistsError(`存档已存在：${id}`);
      await checkCheckpoint(tx, id, null);
      tx.objectStore(REQUESTS).delete(requestRange(id));
      indexHistory(tx.objectStore(REQUESTS), id, []);
      // 万一有以前留下的同名日志或快照，一起清掉，新存档从空日志开始
      tx.objectStore(LOG).delete(saveRange(id));
      tx.objectStore(STEPS).delete(saveRange(id));
      tx.objectStore(SNAPSHOTS).delete(saveRange(id));
      tx.objectStore(SNAPSHOTS).add(JSON.stringify({ nextSeq: 0, world: saveInitialWorld(meta) }), [
        id,
        0,
      ]);
      await req(metas.add(body, id));
    });
  }

  async readMeta(id: string): Promise<SaveMeta> {
    checkSaveId(id);
    return inTx(this.db, [METAS], "readonly", (tx) => requireMeta(tx, id));
  }

  /** 完整读取只用于导出、显式调试等冷路径；同一只读事务取两表，按键对齐，拒绝孤行。 */
  private async joinedRows(id: string): Promise<JoinedRow[]> {
    checkSaveId(id);
    const [rows, logKeys, keys, details, indexed] = await inTx(
      this.db,
      [METAS, LOG, STEPS, REQUESTS],
      "readonly",
      async (tx) => {
        await requireMeta(tx, id);
        const cold = tx.objectStore(STEPS);
        const range = saveRange(id);
        return Promise.all([
          req(tx.objectStore(LOG).getAll(range)),
          req(tx.objectStore(LOG).getAllKeys(range)),
          req(cold.getAllKeys(range)),
          req(cold.getAll(range)),
          req(tx.objectStore(REQUESTS).get([id])),
        ]);
      },
    );
    checkIndexedVersion(indexed, rows.length);
    let at = 0;
    const lines = rows.map((row, seq) => {
      const logKey = logKeys[seq];
      if (!Array.isArray(logKey) || logKey.length !== 2 || logKey[1] !== seq)
        throw new Error(`存档日志 ${seq} 的存储键不连续，原始数据已保留`);
      const key = keys[at];
      const match = Array.isArray(key) && key.length === 2 && key[1] === seq;
      if (match && typeof row === "string")
        throw new Error(`日志 ${seq} 含未关联的生成详情，原始数据已保留`);
      return joinRow(row, match ? details[at++] : undefined, seq);
    });
    if (at !== keys.length) throw new Error("存档含未对应到日志的生成详情，原始数据已保留");
    return lines;
  }

  async readLog(id: string): Promise<string> {
    return (await this.joinedRows(id)).map(originalLine).join("");
  }

  /** 只对轻日志做整包语义检查。冷步骤已经逐条严格校验，避免把长档的完整提示词重复拼接、解析多次。 */
  async loadLog(id: string): Promise<ParsedLog> {
    const rows = await this.joinedRows(id);
    const log = parseCurrentSaveLog(rows.map(({ line }) => line).join(""));
    let cleanLength = 0;
    for (const [seq, { line, detail }] of rows.entries()) {
      cleanLength += detail?.length ?? line.length;
      if (!detail) continue;
      const record = log.records[seq];
      const owner = record && traceOwner(record);
      if (!owner) throw new Error(`日志 ${seq} 的生成详情归属不明`);
      owner.generationSteps = detail.steps;
    }
    return { ...log, cleanLength };
  }

  async readGenerationSteps(id: string, seq: number): Promise<GenerationStep[] | undefined> {
    checkSaveId(id);
    if (!Number.isSafeInteger(seq) || seq < 0) throw new Error("生成详情序号不合法");
    const [row, cold] = await inTx(this.db, [METAS, LOG, STEPS], "readonly", async (tx) => {
      await requireMeta(tx, id);
      const key = [id, seq];
      return Promise.all([req(tx.objectStore(LOG).get(key)), req(tx.objectStore(STEPS).get(key))]);
    });
    if (row === undefined && cold === undefined) return undefined;
    const restored = joinRow(row, cold, seq);
    if (restored.detail) return restored.detail.steps;
    const record = readTailRecord(restored.line, seq);
    const owner = traceOwner(record);
    return owner?.generationSteps === undefined
      ? undefined
      : StepsSchema.parse(owner.generationSteps);
  }

  async readLogTail(id: string, fromSeq: number): Promise<readonly string[]> {
    return (await this.readPlayTail(id, fromSeq)).rows.map(({ line }) => line);
  }

  /** 已验证的热读取前缀之后只拉本库的 append-only 尾段，元信息、count 与行范围同事务读取。 */
  async readPlayTail(id: string, fromSeq: number, includeSnapshots = false) {
    checkSaveId(id);
    if (!Number.isSafeInteger(fromSeq) || fromSeq < 0) throw new Error("增量日志起始版本不合法");
    const stores = includeSnapshots ? [METAS, LOG, REQUESTS, SNAPSHOTS] : [METAS, LOG, REQUESTS];
    const [meta, count, rows, snapshots, indexed] = await inTx(
      this.db,
      stores,
      "readonly",
      async (tx) => {
        const log = tx.objectStore(LOG);
        return Promise.all([
          requireMeta(tx, id),
          req(log.count(saveRange(id))),
          req(log.getAll(saveRange(id, fromSeq))),
          includeSnapshots ? req(tx.objectStore(SNAPSHOTS).getAll(saveRange(id))) : undefined,
          req(tx.objectStore(REQUESTS).get([id])),
        ]);
      },
    );
    checkIndexedVersion(indexed, count);
    if (count < fromSeq) throw new SaveMovedError(fromSeq, count);
    if (rows.length + fromSeq !== count) throw new Error("增量日志范围不连续，存档数据已保留");
    return {
      meta,
      rows: rows.map((row, offset) => hotRow(row, fromSeq + offset)),
      ...(snapshots ? { snapshots: parseSnapshots(snapshots) } : {}),
    };
  }

  readonly atomicCheckpoints = true;

  /** 追加一整行；存储事务内再次核对写权、版本、去重键和未完成断点。 */
  appendLog(id: string, line: string): Promise<void> {
    return this.append(id, [line]);
  }

  appendAt(id: string, seq: number, line: string, options?: AppendOptions): Promise<void> {
    return this.append(id, [line], seq, options);
  }

  appendManyAt(
    id: string,
    seq: number,
    lines: readonly string[],
    options?: AppendOptions,
  ): Promise<void> {
    return this.append(id, lines, seq, options);
  }

  private async append(
    id: string,
    lines: readonly string[],
    expected?: number,
    options: AppendOptions = {},
  ): Promise<void> {
    checkSaveId(id);
    for (const line of lines) checkLine(line);
    const parsed = lines.map((line) => {
      const value: unknown = JSON.parse(line);
      return LogRecordSchema.parse(value);
    });
    const split = parsed.map((record, offset) => splitLine(lines[offset] as string, record.seq));
    const last = parsed.at(-1);
    const clearCheckpoint = options.clearCheckpoint;
    if (
      clearCheckpoint &&
      (last?.kind !== "turn" ||
        clearCheckpoint.saveId !== id ||
        turnInputKey(TurnInputSchema.parse(last.input)) !== clearCheckpoint.inputKey)
    ) {
      throw new CheckpointConflictError();
    }
    if (options.requestId !== undefined) {
      if (last?.kind !== "turn" || last.requestId !== options.requestId) {
        throw new Error("提交请求 id 与最后一条回合日志不一致");
      }
    }
    await inTx(this.db, [METAS, LOG, DOCS, REQUESTS, STEPS], "readwrite", async (tx) => {
      await requireMeta(tx, id);
      const log = tx.objectStore(LOG);
      const count = await req(log.count(saveRange(id)));
      if (expected !== undefined && count !== expected) throw new SaveMovedError(expected, count);
      for (const [offset, record] of parsed.entries()) {
        if (record.seq !== count + offset) {
          throw new SaveMovedError(record.seq, count + offset);
        }
      }

      if (clearCheckpoint && clearCheckpoint.baseVersion !== count)
        throw new CheckpointConflictError();
      const path = await checkCheckpoint(tx, id, clearCheckpoint ?? null);
      if (lines.length === 0) return;
      await indexAppend(tx, id, count, parsed);
      addRows(tx, id, count, lines, split);
      if (clearCheckpoint) tx.objectStore(DOCS).delete(path);
    });
  }

  /** 导入新存档的全部内容共用一个事务，配额或任一步写入失败时整份回滚。 */
  async createImported(
    id: string,
    meta: SaveMeta,
    lines: readonly string[],
    snapshot: Snapshot,
    options: {
      readonly snapshots?: readonly Snapshot[];
      readonly checkpoint?: TurnCheckpoint;
    } = {},
  ): Promise<void> {
    checkSaveId(id);
    const body = `${JSON.stringify(SaveMetaSchema.parse(meta), null, 2)}\n`;
    for (const line of lines) checkLine(line);
    const importedRecords = parseCurrentSaveLog(lines.join("")).records;
    if (snapshot.nextSeq !== lines.length) throw new Error("导入快照的版本与日志条数不一致");
    SnapshotFileSchema.parse(snapshot);
    if (options.checkpoint) {
      const checkpoint = TurnCheckpointSchema.parse(options.checkpoint);
      if (checkpoint.saveId !== id || checkpoint.baseVersion !== lines.length) {
        throw new Error("导入断点与存档 id 或日志版本不一致");
      }
    }
    const split = lines.map(splitLine);
    const allSnapshots = new Map((options.snapshots ?? []).map((entry) => [entry.nextSeq, entry]));
    allSnapshots.set(snapshot.nextSeq, snapshot);
    if (!allSnapshots.has(0)) allSnapshots.set(0, { nextSeq: 0, world: saveInitialWorld(meta) });
    await inTx(this.db, SAVE_STORES, "readwrite", async (tx) => {
      const metas = tx.objectStore(METAS);
      if ((await req(metas.count(id))) > 0) throw new SaveExistsError(`存档已存在：${id}`);
      const checkpointPath = await checkCheckpoint(tx, id, null);
      const log = tx.objectStore(LOG);
      tx.objectStore(REQUESTS).delete(requestRange(id));
      indexHistory(tx.objectStore(REQUESTS), id, importedRecords);
      log.delete(saveRange(id));
      tx.objectStore(STEPS).delete(saveRange(id));
      const snapshots = tx.objectStore(SNAPSHOTS);
      snapshots.delete(saveRange(id));
      // 不逐条等：任何请求失败都会中止同一个事务，inTx 等 complete 才返回。
      addRows(tx, id, 0, lines, split);
      for (const entry of allSnapshots.values()) {
        snapshots.add(JSON.stringify(SnapshotFileSchema.parse(entry)), [id, entry.nextSeq]);
      }
      if (options.checkpoint) {
        tx.objectStore(DOCS).add(JSON.stringify(options.checkpoint), checkpointPath);
      }
      await req(metas.add(body, id));
    });
  }

  /** 当前快照必须完整符合当前结构，损坏数据明确报错并保留原值。 */
  async readSnapshots(id: string): Promise<readonly Snapshot[]> {
    checkSaveId(id);
    const rows = await inTx(this.db, [METAS, SNAPSHOTS], "readonly", async (tx) => {
      await requireMeta(tx, id);
      return req(tx.objectStore(SNAPSHOTS).getAll(saveRange(id)));
    });
    return parseSnapshots(rows);
  }

  async writeSnapshot(id: string, snapshot: Snapshot): Promise<void> {
    checkSaveId(id);
    SnapshotFileSchema.parse(snapshot);
    validateCurrentWorld(snapshot.world);
    await inTx(this.db, [METAS, LOG, SNAPSHOTS], "readwrite", async (tx) => {
      await requireMeta(tx, id);
      const count = await req(tx.objectStore(LOG).count(saveRange(id)));
      if (snapshot.nextSeq !== count) throw new SaveMovedError(snapshot.nextSeq, count);
      const store = tx.objectStore(SNAPSHOTS);
      await req(store.put(JSON.stringify(snapshot), [id, snapshot.nextSeq]));
      // 键按 nextSeq 从小到大排，只留最近 SNAPSHOT_KEEP 个
      const keys = await req(store.getAllKeys(saveRange(id)));
      const recent = keys.filter((key) => Array.isArray(key) && key[1] !== 0);
      for (const old of recent.slice(0, Math.max(0, recent.length - SNAPSHOT_KEEP)))
        store.delete(old);
    });
  }

  /** 彻底删除存档、未完成断点与这份存档的一次性迁移备份。 */
  async remove(id: string): Promise<boolean> {
    checkSaveId(id);
    return inTx(this.db, SAVE_STORES, "readwrite", async (tx) => {
      const metas = tx.objectStore(METAS);
      if ((await req(metas.count(id))) === 0) return false;
      metas.delete(id);
      tx.objectStore(REQUESTS).delete(requestRange(id));
      tx.objectStore(DOCS).delete(`images/bindings/${id}.json`);
      tx.objectStore(DOCS).delete(`embeddings/${id}.json`);
      tx.objectStore(LOG).delete(saveRange(id));
      tx.objectStore(STEPS).delete(saveRange(id));
      tx.objectStore(SNAPSHOTS).delete(saveRange(id));
      tx.objectStore(DOCS).delete(`turn-checkpoints/${id}.json`);
      tx.objectStore(DOCS).delete(`migration-backups/${id}-v1.json`);
      tx.objectStore(DOCS).delete(`migration-backups/${id}-v2.json`);
      return true;
    });
  }
}

function parseSnapshots(rows: readonly unknown[]): Snapshot[] {
  const snapshots: Snapshot[] = [];
  for (const row of rows) {
    try {
      const snapshot = SnapshotFileSchema.parse(JSON.parse(String(row)));
      validateCurrentWorld(snapshot.world);
      snapshots.push(snapshot);
    } catch (error) {
      throw new Error(
        `存档快照损坏或不符合版本 3，原始数据已保留：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return snapshots.sort((a, b) => a.nextSeq - b.nextSeq);
}

function checkSaveId(id: string): void {
  if (!isSaveId(id)) throw new Error(`存档 id 不合法：${id}`);
}

/** 严格拒绝旧格式，读路径不再尝试迁移或改写玩家数据。 */
async function requireMeta(tx: IDBTransaction, id: string): Promise<SaveMeta> {
  const text: unknown = await req(tx.objectStore(METAS).get(id));
  if (text === undefined) throw new SaveNotFoundError(`没有这个存档：${id}`);
  try {
    if (typeof text !== "string") throw new Error("不是文本");
    return parseCurrentSaveMeta(JSON.parse(text));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`存档元信息不是有效的当前版本，原始数据已保留：${reason}`);
  }
}
