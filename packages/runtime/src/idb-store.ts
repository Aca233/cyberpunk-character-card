import {
  effectiveTurns,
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
  isSaveId,
  SaveExistsError,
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
const DB_VERSION = 2;
/** 整份文本，键是路径（characters/c-1.json、presets/active.json、config.json） */
const DOCS = "docs";
/** 存档的 meta，键是存档 id，值是 JSON 文本 */
const METAS = "metas";
/** 回合日志，键是 [存档 id, seq]，值是一整行（带换行） */
const LOG = "log";
/** 快照，键是 [存档 id, nextSeq]，值是 JSON 文本 */
const SNAPSHOTS = "snapshots";
/** 仅存去重键 [存档 id, 记录种类, requestId] 和已建索引的版本 [存档 id]。 */
const REQUESTS = "requests";
const STORES = [DOCS, METAS, LOG, SNAPSHOTS, OWNERSHIP, REQUESTS] as const;

/** 列表元信息只是只读投影，不解释存档版本或解析完整主板、工坊数据。 */
const SaveListMetaSchema = SaveMetaSchema.pick({
  title: true,
  characterId: true,
  createdAt: true,
  startTime: true,
}).strip();

async function openUnclaimedGameDb(name: string, factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open(name, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const store of STORES) {
        if (!db.objectStoreNames.contains(store)) db.createObjectStore(store);
      }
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
    indexHistory(requests, id, parseCurrentSaveLog(lines.join("")).records);
  } else if (indexed !== count) {
    throw new Error("存档请求索引与日志版本不一致，原始数据已保留");
  }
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
    const value: unknown = await inTx(this.db, [DOCS], "readonly", (tx) =>
      req(tx.objectStore(DOCS).get(path)),
    );
    if (value !== undefined && typeof value !== "string")
      throw new Error("文档存储格式损坏，原始数据已保留");
    return value;
  }

  /** 浏览器里没有文件权限这回事；带密钥的内容（模型配置）只存在这个网站自己的存储里 */
  async write(path: string, text: string, _options?: { readonly secret?: boolean }): Promise<void> {
    checkPath(path);
    if (path.startsWith("turn-checkpoints/")) throw new CheckpointConflictError();
    await inTx(this.db, [DOCS], "readwrite", async (tx) => {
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
          const { records } = parseLog(rows.map(String).join(""));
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
    await inTx(this.db, [METAS, LOG, SNAPSHOTS, DOCS, REQUESTS], "readwrite", async (tx) => {
      const metas = tx.objectStore(METAS);
      if ((await req(metas.count(id))) > 0) throw new SaveExistsError(`存档已存在：${id}`);
      await checkCheckpoint(tx, id, null);
      tx.objectStore(REQUESTS).delete(requestRange(id));
      indexHistory(tx.objectStore(REQUESTS), id, []);
      // 万一有以前留下的同名日志或快照，一起清掉，新存档从空日志开始
      tx.objectStore(LOG).delete(saveRange(id));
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

  async readLog(id: string): Promise<string> {
    return (await this.readLogTail(id, 0)).join("");
  }

  /** 已验证的热读取前缀之后只拉本库的 append-only 尾段，元信息、count 与行范围同事务读取。 */
  async readLogTail(id: string, fromSeq: number): Promise<readonly string[]> {
    checkSaveId(id);
    if (!Number.isSafeInteger(fromSeq) || fromSeq < 0) throw new Error("增量日志起始版本不合法");
    return inTx(this.db, [METAS, LOG], "readonly", async (tx) => {
      await requireMeta(tx, id);
      const log = tx.objectStore(LOG);
      const count = await req(log.count(saveRange(id)));
      if (count < fromSeq) throw new SaveMovedError(fromSeq, count);
      const rows = await req(log.getAll(saveRange(id, fromSeq)));
      if (rows.length + fromSeq !== count) throw new Error("增量日志范围不连续，存档数据已保留");
      if (rows.some((row) => typeof row !== "string" || !row.endsWith("\n"))) {
        throw new Error("增量日志包含不完整记录，存档数据已保留");
      }
      return rows as string[];
    });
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
    await inTx(this.db, [METAS, LOG, DOCS, REQUESTS], "readwrite", async (tx) => {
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
      for (const [offset, line] of lines.entries()) log.add(line, [id, count + offset]);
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
    const allSnapshots = new Map((options.snapshots ?? []).map((entry) => [entry.nextSeq, entry]));
    allSnapshots.set(snapshot.nextSeq, snapshot);
    if (!allSnapshots.has(0)) allSnapshots.set(0, { nextSeq: 0, world: saveInitialWorld(meta) });
    await inTx(this.db, [METAS, LOG, SNAPSHOTS, DOCS, REQUESTS], "readwrite", async (tx) => {
      const metas = tx.objectStore(METAS);
      if ((await req(metas.count(id))) > 0) throw new SaveExistsError(`存档已存在：${id}`);
      const checkpointPath = await checkCheckpoint(tx, id, null);
      const log = tx.objectStore(LOG);
      tx.objectStore(REQUESTS).delete(requestRange(id));
      indexHistory(tx.objectStore(REQUESTS), id, importedRecords);
      log.delete(saveRange(id));
      const snapshots = tx.objectStore(SNAPSHOTS);
      snapshots.delete(saveRange(id));
      // 不逐条等：任何请求失败都会中止同一个事务，inTx 等 complete 才返回。
      for (const [seq, line] of lines.entries()) log.add(line, [id, seq]);
      for (const entry of allSnapshots.values()) {
        snapshots.add(JSON.stringify(SnapshotFileSchema.parse(entry)), [id, entry.nextSeq]);
      }
      if (options.checkpoint) {
        tx.objectStore(DOCS).add(JSON.stringify(options.checkpoint), checkpointPath);
      }
      await req(metas.add(body, id));
    });
  }

  /** 每行都是整行写进去的，不会有写到一半的尾巴 */
  async loadLog(id: string): Promise<ParsedLog> {
    return parseCurrentSaveLog(await this.readLog(id));
  }

  /** 当前快照必须完整符合当前结构，损坏数据明确报错并保留原值。 */
  async readSnapshots(id: string): Promise<readonly Snapshot[]> {
    checkSaveId(id);
    const rows = await inTx(this.db, [METAS, SNAPSHOTS], "readonly", async (tx) => {
      await requireMeta(tx, id);
      return req(tx.objectStore(SNAPSHOTS).getAll(saveRange(id)));
    });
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
    return inTx(this.db, [METAS, LOG, SNAPSHOTS, DOCS, REQUESTS], "readwrite", async (tx) => {
      const metas = tx.objectStore(METAS);
      if ((await req(metas.count(id))) === 0) return false;
      metas.delete(id);
      tx.objectStore(REQUESTS).delete(requestRange(id));
      tx.objectStore(DOCS).delete(`images/bindings/${id}.json`);
      tx.objectStore(DOCS).delete(`embeddings/${id}.json`);
      tx.objectStore(LOG).delete(saveRange(id));
      tx.objectStore(SNAPSHOTS).delete(saveRange(id));
      tx.objectStore(DOCS).delete(`turn-checkpoints/${id}.json`);
      tx.objectStore(DOCS).delete(`migration-backups/${id}-v1.json`);
      tx.objectStore(DOCS).delete(`migration-backups/${id}-v2.json`);
      return true;
    });
  }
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
