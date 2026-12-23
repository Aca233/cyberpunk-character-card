import type { TurnEvent } from "@cp/core";
import type { LocalBackend } from "@cp/runtime/browser";

/**
 * 纯前端静态运行层：整个游戏在浏览器里运行，存档与密钥存在 IndexedDB，
 * 网页拿玩家自己的密钥直接调模型，事件流直接订阅内存里的 TurnHub。
 */

/**
 * Web Locks 负责明确的标签页接管；IndexedDB 代际负责每次事务的最终写守卫。
 * 不支持 Web Locks 时仍领取独立代际，旧页的持久化事务也会被后一个页拒绝。
 */
export type TabState = "checking" | "owner" | "elsewhere" | "taken";

const LOCK = "cp-local-backend";
let tab: TabState = "checking";
const watchers = new Set<() => void>();
let takeOver: (() => void) | undefined;
let backend: Promise<LocalBackend> | undefined;
let origin = "http://localhost";

function setTab(next: TabState) {
  if (tab === "taken") return;
  tab = next;
  for (const watch of watchers) watch();
}

/** DB 已打开；获锁时同步排入代际事务，旧页面没有延迟加载后重新夺权的窗口。 */
function waitForLock(claim: () => Promise<void>): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = (options: LockOptions) => {
      let granted = false;
      navigator.locks
        .request(LOCK, options, async (lock) => {
          if (options.signal?.aborted || tab === "taken") return;
          if (!lock) {
            const waiting = new AbortController();
            takeOver = () => {
              waiting.abort();
              takeOver = undefined;
              setTab("checking");
              request({ steal: true });
            };
            request({ signal: waiting.signal });
            setTab("elsewhere");
            return;
          }
          granted = true;
          takeOver = undefined;
          try {
            await claim();
            resolve();
          } catch (error) {
            reject(error);
            return;
          }
          // 持有到页面关闭或被接管。即使失锁通知延迟，旧写入也过不了数据库守卫。
          return new Promise<never>(() => {});
        })
        .catch((error: unknown) => {
          if (options.signal?.aborted) return;
          if (granted) setTab("taken");
          reject(error);
        });
    };
    request({ ifAvailable: true });
  });
}

function localBackend(): Promise<LocalBackend> {
  backend ??= import("@cp/runtime/browser").then(async (module) => {
    origin = module.LOCAL_ORIGIN;
    const local = await module.createLocalBackend({
      ownership: {
        ...(typeof navigator !== "undefined" && navigator.locks ? { waitForLock } : {}),
        onOwnershipLost: () => setTab("taken"),
      },
    });
    setTab("owner");
    return local;
  });
  return backend;
}

/** 预热失败仍由正式请求呈现，不能在写权事务完成前开放页面。 */
export function warmLocalBackend(): void {
  if (tab !== "taken") void localBackend().catch(() => {});
}

export function subscribeTab(watch: () => void): () => void {
  warmLocalBackend();
  watchers.add(watch);
  return () => watchers.delete(watch);
}
export const tabState = (): TabState => tab;

export function takeOverTab() {
  if (tab === "elsewhere") takeOver?.();
}

class TabTakenError extends Error {
  override name = "TabTakenError";
  constructor() {
    super("游戏已经在另一个标签页继续，这个标签页停用了；刷新后可以重新接管");
  }
}

/** 和 fetch 一样用；path 不带 /api 前缀。另一个标签页在用时会等到这里拿到锁 */
export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  if (tab === "taken") throw new TabTakenError();
  const local = await localBackend();
  if (tabState() === "taken") throw new TabTakenError();
  return local.fetch(new Request(`${origin}/api${path}`, init));
}

export interface TurnSubscriber {
  readonly onEvent: (event: TurnEvent) => void;
  readonly onLost: (reason: string) => void;
}

/**
 * 持久化后台状态变化后重新读取存档。注册完成时同步通知一次，
 * 补上初次读取与异步取得本地后端之间可能漏掉的更新。
 */
export function followLocalBackground(
  saveId: string,
  onChange: () => void,
  onLost?: (reason: string) => void,
): () => void {
  let closed = false;
  let unsubscribe: (() => void) | undefined;
  let unwatchTab: (() => void) | undefined;
  const close = () => {
    if (closed) return;
    closed = true;
    unsubscribe?.();
    unwatchTab?.();
  };
  const lost = (reason: string) => {
    if (closed) return;
    close();
    onLost?.(reason);
  };
  unwatchTab = subscribeTab(() => {
    if (tabState() === "taken") lost(new TabTakenError().message);
  });
  void (async () => {
    const local = await localBackend();
    if (closed) return;
    if (tabState() === "taken") {
      lost(new TabTakenError().message);
      return;
    }
    unsubscribe = local.backgroundEvents.subscribe(saveId, () => {
      if (!closed) onChange();
    });
    onChange();
  })().catch((error: unknown) => {
    lost(`读取后台更新进度出错：${error instanceof Error ? error.message : String(error)}`);
  });
  return close;
}

/**
 * 本地模式下订阅一轮的事件：直接跟内存里的 TurnHub，从第一个事件开始补收，到终止事件为止。
 * 返回取消订阅的函数
 */
export function followLocalTurn(
  saveId: string,
  turnId: string,
  isTerminal: (event: TurnEvent) => boolean,
  handlers: TurnSubscriber,
): () => void {
  let closed = false;
  const close = () => {
    closed = true;
  };
  void (async () => {
    const { hub } = await localBackend();
    const run = hub.get(saveId, turnId);
    if (!run) {
      if (!closed) handlers.onLost("这一轮已经找不到了，可能已经过期或页面刷新过");
      close();
      return;
    }
    for await (const [, event] of hub.follow(run, 0, () => closed)) {
      if (closed) return;
      handlers.onEvent(event);
      if (isTerminal(event)) {
        close();
        return;
      }
    }
  })().catch((error: unknown) => {
    if (closed) return;
    close();
    handlers.onLost(
      `读取这一轮的进度出错：${error instanceof Error ? error.message : String(error)}`,
    );
  });
  return close;
}
