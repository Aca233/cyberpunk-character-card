import {
  effectiveTurns,
  type ParsedLog,
  parseLog,
  type SaveMeta,
  SaveMetaSchema,
  type Snapshot,
  type TurnCheckpoint,
} from "@cp/core";
import { ImageBindingError, StoredImageSchema } from "./images";
import {
  type DocStore,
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
  prepareSaveBundle,
  rawSaveRecords,
  saveBundleLines,
  saveInitialWorld,
  validateCurrentWorld,
} from "./save-migration";

/**
 * IndexedDB 版存储：纯前端（静态网站）用，角色卡、预设、模型配置和存档都存在浏览器里。
 * 不依赖 Node；测试里用 fake-indexeddb。
 * 每次读写都在一个事务里，等事务 complete 才返回：返回了就是真的写进去了，出错时整个事务作废、什么都不留
 */

export const DB_NAME = "cyberpunk-character-card";
const DB_VERSION = 1;
/** 整份文本，键是路径（characters/c-1.json、presets/active.json、config.json） */
const DOCS = "docs";
/** 存档的 meta，键是存档 id，值是 JSON 文本 */
const METAS = "metas";
/** 回合日志，键是 [存档 id, seq]，值是一整行（带换行） */
const LOG = "log";
/** 快照，键是 [存档 id, nextSeq]，值是 JSON 文本 */
const SNAPSHOTS = "snapshots";
const STORES = [DOCS, METAS, LOG, SNAPSHOTS] as const;

/** 列表元信息只是只读投影，不解释存档版本或解析完整主板、工坊数据。 */
const SaveListMetaSchema = SaveMetaSchema.pick({
  title: true,
  characterId: true,
  createdAt: true,
  startTime: true,
}).strip();

export function openGameDb(
  name = DB_NAME,
  factory: IDBFactory = globalThis.indexedDB,
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(name, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const store of STORES) {
        if (!db.objectStoreNames.contains(store)) db.createObjectStore(store);
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      // 别的标签页要升级数据库时先让开，免得把它卡住
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error("打不开浏览器存储（IndexedDB）"));
  });
}

function req<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("浏览器存储读写失败"));
  });
}

/**
 * 在一个事务里跑 body，等事务 complete 才返回结果。
 * body 抛错时中止事务（已经发出的写入全部作废）再把错误抛出去；不自动重试
 */
async function inTx<T>(
  db: IDBDatabase,
  stores: string[],
  mode: IDBTransactionMode,
  body: (tx: IDBTransaction) => Promise<T>,
): Promise<T> {
  const tx = db.transaction(stores, mode);
  const finished = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("浏览器存储写入失败"));
    tx.onabort = () => reject(tx.error ?? new Error("浏览器存储的事务被中止"));
  });
  // 先挂上处理，免得 body 出错中止事务时报未处理的拒绝；真正的结果在下面 await
  finished.catch(() => undefined);
  let result: T;
  try {
    result = await body(tx);
  } catch (error) {
    try {
      tx.abort();
    } catch {
      // 事务已经结束了
    }
    throw error;
  }
  await finished;
  return result;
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
const saveRange = (id: string) => IDBKeyRange.bound([id, 0], [id, Number.POSITIVE_INFINITY]);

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
    return typeof value === "string" ? value : undefined;
  }

  /** 浏览器里没有文件权限这回事；带密钥的内容（模型配置）只存在这个网站自己的存储里 */
  async write(path: string, text: string, _options?: { readonly secret?: boolean }): Promise<void> {
    checkPath(path);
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

  async remove(path: string): Promise<boolean> {
    checkPath(path);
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
    await inTx(this.db, [METAS, LOG, SNAPSHOTS], "readwrite", async (tx) => {
      const metas = tx.objectStore(METAS);
      if ((await req(metas.count(id))) > 0) throw new SaveExistsError(`存档已存在：${id}`);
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
    await this.ensureCurrent(id);
    const text: unknown = await inTx(this.db, [METAS], "readonly", (tx) =>
      req(tx.objectStore(METAS).get(id)),
    );
    if (typeof text !== "string") throw new SaveNotFoundError(`没有这个存档：${id}`);
    return SaveMetaSchema.parse(JSON.parse(text));
  }

  async readLog(id: string): Promise<string> {
    checkSaveId(id);
    await this.ensureCurrent(id);
    const rows = await inTx(this.db, [METAS, LOG], "readonly", async (tx) => {
      await requireMeta(tx, id);
      return req(tx.objectStore(LOG).getAll(saveRange(id)));
    });
    return rows.map(String).join("");
  }

  /** 追加一整行；调用方负责持有存档锁 */
  appendLog(id: string, line: string): Promise<void> {
    return this.append(id, [line]);
  }

  /** 写回前的快照核对：数条数和追加在同一个事务里，条数不对时抛 SaveMovedError、什么都不写 */
  appendAt(id: string, seq: number, line: string): Promise<void> {
    return this.append(id, [line], seq);
  }

  appendManyAt(id: string, seq: number, lines: readonly string[]): Promise<void> {
    return this.append(id, lines, seq);
  }

  private async append(id: string, lines: readonly string[], expected?: number): Promise<void> {
    checkSaveId(id);
    for (const line of lines) checkLine(line);
    await inTx(this.db, [METAS, LOG], "readwrite", async (tx) => {
      await requireMeta(tx, id);
      const log = tx.objectStore(LOG);
      const count = await req(log.count(saveRange(id)));
      if (expected !== undefined && count !== expected) throw new SaveMovedError(expected, count);
      for (const [offset, line] of lines.entries()) {
        await req(log.add(line, [id, count + offset]));
      }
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
    if (snapshot.nextSeq !== lines.length) throw new Error("导入快照的版本与日志条数不一致");
    SnapshotFileSchema.parse(snapshot);
    const allSnapshots = new Map((options.snapshots ?? []).map((entry) => [entry.nextSeq, entry]));
    allSnapshots.set(snapshot.nextSeq, snapshot);
    if (!allSnapshots.has(0)) allSnapshots.set(0, { nextSeq: 0, world: saveInitialWorld(meta) });
    await inTx(this.db, [METAS, LOG, SNAPSHOTS, DOCS], "readwrite", async (tx) => {
      const metas = tx.objectStore(METAS);
      if ((await req(metas.count(id))) > 0) throw new SaveExistsError(`存档已存在：${id}`);
      const log = tx.objectStore(LOG);
      log.delete(saveRange(id));
      const snapshots = tx.objectStore(SNAPSHOTS);
      snapshots.delete(saveRange(id));
      // 不逐条等：任何请求失败都会中止同一个事务，inTx 等 complete 才返回。
      for (const [seq, line] of lines.entries()) log.add(line, [id, seq]);
      for (const entry of allSnapshots.values()) {
        snapshots.add(JSON.stringify(SnapshotFileSchema.parse(entry)), [id, entry.nextSeq]);
      }
      if (options.checkpoint) {
        tx.objectStore(DOCS).add(JSON.stringify(options.checkpoint), `turn-checkpoints/${id}.json`);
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
    await this.ensureCurrent(id);
    const rows = await inTx(this.db, [SNAPSHOTS], "readonly", (tx) =>
      req(tx.objectStore(SNAPSHOTS).getAll(saveRange(id))),
    );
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
    await inTx(this.db, [METAS, SNAPSHOTS], "readwrite", async (tx) => {
      await requireMeta(tx, id);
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
    return inTx(this.db, [METAS, LOG, SNAPSHOTS, DOCS], "readwrite", async (tx) => {
      const metas = tx.objectStore(METAS);
      if ((await req(metas.count(id))) === 0) return false;
      metas.delete(id);
      tx.objectStore(LOG).delete(saveRange(id));
      tx.objectStore(SNAPSHOTS).delete(saveRange(id));
      tx.objectStore(DOCS).delete(`turn-checkpoints/${id}.json`);
      tx.objectStore(DOCS).delete(`migration-backups/${id}-v1.json`);
      tx.objectStore(DOCS).delete(`migration-backups/${id}-v2.json`);
      return true;
    });
  }

  /** 所有旧数据先在内存完整验证；正式数据、断点和原始备份同一事务提交。 */
  private async ensureCurrent(id: string): Promise<void> {
    await inTx(this.db, [METAS, LOG, SNAPSHOTS, DOCS], "readwrite", async (tx) => {
      const metas = tx.objectStore(METAS);
      const text: unknown = await req(metas.get(id));
      if (typeof text !== "string") throw new SaveNotFoundError(`没有这个存档：${id}`);
      const meta: unknown = JSON.parse(text);
      if (SaveMetaSchema.safeParse(meta).success) {
        parseCurrentSaveMeta(meta);
        return;
      }
      const log = tx.objectStore(LOG);
      const snapshots = tx.objectStore(SNAPSHOTS);
      const docs = tx.objectStore(DOCS);
      const rows = await req(log.getAll(saveRange(id)));
      const snapshotRows = await req(snapshots.getAll(saveRange(id)));
      const checkpointPath = `turn-checkpoints/${id}.json`;
      const checkpointText: unknown = await req(docs.get(checkpointPath));
      const bundle = prepareSaveBundle({
        meta,
        records: rawSaveRecords(rows.map(String).join("")),
        snapshots: snapshotRows.map((row) => JSON.parse(String(row))),
        ...(typeof checkpointText === "string" ? { checkpoint: JSON.parse(checkpointText) } : {}),
      });
      if (bundle.checkpoint && bundle.checkpoint.saveId !== id) {
        throw new Error("未完成回合的断点属于其他存档，原始数据已保留，未迁移");
      }
      const fromVersion =
        typeof meta === "object" && meta !== null && "schemaVersion" in meta
          ? meta.schemaVersion
          : 1;
      const backupPath = `migration-backups/${id}-v${String(fromVersion)}.json`;
      if ((await req(docs.count(backupPath))) > 0) {
        throw new Error("此存档已存在迁移备份但仍是旧结构，原始数据已保留，请先导出检查");
      }
      await req(
        docs.add(
          JSON.stringify({
            meta: text,
            lines: rows,
            snapshots: snapshotRows,
            checkpoint: checkpointText ?? null,
          }),
          backupPath,
        ),
      );
      await req(metas.put(JSON.stringify(bundle.meta), id));
      await req(log.delete(saveRange(id)));
      for (const [seq, line] of saveBundleLines(bundle).entries()) log.add(line, [id, seq]);
      await req(snapshots.delete(saveRange(id)));
      for (const snapshot of bundle.snapshots)
        snapshots.add(JSON.stringify(snapshot), [id, snapshot.nextSeq]);
      if (bundle.checkpoint) docs.put(JSON.stringify(bundle.checkpoint), checkpointPath);
    });
  }
}

function checkSaveId(id: string): void {
  if (!isSaveId(id)) throw new Error(`存档 id 不合法：${id}`);
}

async function requireMeta(tx: IDBTransaction, id: string): Promise<void> {
  if ((await req(tx.objectStore(METAS).count(id))) === 0) {
    throw new SaveNotFoundError(`没有这个存档：${id}`);
  }
}
