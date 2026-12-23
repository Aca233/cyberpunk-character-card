import { SaveOwnershipError } from "./ports";
import { randomHex } from "./random";

/** 和全站 Web Lock 一致：一次接管使旧连接在任意存档上的在途写入全部失效。 */
export const OWNERSHIP = "ownership";
const OWNER = "writer";

export interface WriterOptions {
  /** 在取得 Web Lock 的回调内立即发起 claim；无 Web Locks 时也必须领取一次。 */
  readonly waitForLock?: (claim: () => Promise<void>) => Promise<void>;
  readonly onOwnershipLost?: () => void;
}

interface Writer {
  readonly token: string;
  readonly options: WriterOptions;
  lost: boolean;
}

// 按连接绑定，不按库名共享；旧连接不能通过重新构造 Store、后台唤醒或重试得到新代际。
const writers = new WeakMap<IDBDatabase, Writer>();

export function req<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("浏览器存储读写失败"));
  });
}

/**
 * 在一个事务里跑 body，等事务 complete 才返回结果。
 * body 抛错时中止事务（已经发出的写入全部作废）再把错误抛出去；不自动重试
 */
async function transaction<T>(
  db: IDBDatabase,
  stores: string[],
  mode: IDBTransactionMode,
  body: (tx: IDBTransaction) => Promise<T>,
): Promise<T> {
  const tx = db.transaction(stores, mode);
  const finished = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    // 请求错误先冒泡 error，随后才整体回滚并触发 abort；不能在前者就报告处理完成。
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
    await finished.catch(() => undefined);
    throw error;
  }
  await finished;
  return result;
}

/** 唯一不带代际校验的写事务。每个连接只允许领取一次，失败或失权后不自动重领。 */
export async function acquireWriter(db: IDBDatabase, options: WriterOptions): Promise<void> {
  if (writers.has(db)) throw new SaveOwnershipError();
  const writer = { token: randomHex(16), options, lost: false };
  writers.set(db, writer);
  let claimed = false;
  const claim = async () => {
    if (claimed) throw new SaveOwnershipError();
    claimed = true;
    // 在第一次 await 前同步排入事务，不能先等动态导入或打开数据库再写回过时的接管请求。
    await transaction(db, [OWNERSHIP], "readwrite", async (tx) => {
      await req(tx.objectStore(OWNERSHIP).put(writer.token, OWNER));
    });
  };
  if (options.waitForLock) await options.waitForLock(claim);
  else await claim();
  if (!claimed) throw new SaveOwnershipError();
}

async function verifyWriter(tx: IDBTransaction): Promise<void> {
  const writer = writers.get(tx.db);
  if (!writer || writer.lost) throw new SaveOwnershipError();
  if ((await req(tx.objectStore(OWNERSHIP).get(OWNER))) !== writer.token) {
    writer.lost = true;
    writer.options.onOwnershipLost?.();
    throw new SaveOwnershipError();
  }
}

/** 仅用于请求前尽早停用失去写权的页面；真正的校验在每次写入的同一事务内。 */
export function checkWriter(db: IDBDatabase): Promise<void> {
  return transaction(db, [OWNERSHIP], "readonly", verifyWriter);
}

/** 所有存档、断点、绑定与文档写入必经此处，不能用先读代际、另开事务写的方式替代。 */
export function inTx<T>(
  db: IDBDatabase,
  stores: string[],
  mode: "readonly" | "readwrite",
  body: (tx: IDBTransaction) => Promise<T>,
): Promise<T> {
  if (mode === "readonly") return transaction(db, stores, mode, body);
  return transaction(db, [...stores, OWNERSHIP], mode, async (tx) => {
    await verifyWriter(tx);
    return body(tx);
  });
}
