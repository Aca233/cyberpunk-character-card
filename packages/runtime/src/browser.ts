import exampleConfig from "../../../config.example.json";
import { createApp } from "./app";
import { BackgroundWorldEvents } from "./background-world-events";
import { CharacterStore } from "./characters";
import { TurnCheckpointStore } from "./checkpoints";
import { ConfigService } from "./config";
import { EmbeddingCacheStore } from "./embedding-cache";
import { IdbDocStore, IdbSaveStore, openGameDb } from "./idb-store";
import { checkWriter, type WriterOptions } from "./idb-transaction";
import { ImageStore } from "./images";
import { PresetStore } from "./presets";
import { TurnHub } from "./turns";
import { WorkshopStore } from "./workshop";
import { WorldbookStore } from "./worldbooks";

/**
 * 浏览器端纯静态运行时：使用 Hono 在页面内存里分发虚拟路由（app.fetch），
 * 所有存档、角色卡、预设、图片与模型配置均保存在浏览器 IndexedDB，无独立后端进程。
 * 回合事件流直接订阅内存中的 TurnHub；不依赖 Node。
 */

export interface LocalBackend {
  /** 和 fetch 一样用；路径要带 /api 前缀 */
  readonly fetch: (request: Request) => Promise<Response>;
  readonly hub: TurnHub;
  readonly backgroundEvents: BackgroundWorldEvents;
}

/** 本地请求用的地址：只认本机来源的校验会放行，不会真的发到网络上 */
export const LOCAL_ORIGIN = "http://localhost";

const EXAMPLE_FILE = "config.example.json";

export async function createLocalBackend(
  options: {
    readonly dbName?: string;
    readonly factory?: IDBFactory;
    readonly ownership?: WriterOptions;
  } = {},
): Promise<LocalBackend> {
  const db = await openGameDb(options.dbName, options.factory, options.ownership);
  const docs = new IdbDocStore(db);
  // 示例配置跟着网页版本走：每次启动都写一份最新的，「用示例创建」照它建 config.json
  await docs.write(EXAMPLE_FILE, `${JSON.stringify(exampleConfig, null, 2)}\n`);
  // 浏览器里没有「文件」这回事：第一次打开就照示例建好 config.json，省掉「创建本机配置」那一步。
  // 已经有了就什么都不做（init 会拒绝覆盖）；示例本身不带连接，所以新存档是一份空配置
  const config = new ConfigService(docs, "config.json");
  await config.init();
  const hub = new TurnHub();
  const backgroundEvents = new BackgroundWorldEvents();
  const app = createApp({
    config,
    saves: new IdbSaveStore(db),
    characters: new CharacterStore(docs),
    presets: new PresetStore(docs),
    worldbooks: new WorldbookStore(docs),
    images: new ImageStore(docs),
    checkpoints: new TurnCheckpointStore(docs),
    embeddingCache: new EmbeddingCacheStore(docs),
    workshop: new WorkshopStore(docs),
    hub,
    backgroundEvents,
    log: (message) => console.warn(message),
  });
  return {
    fetch: async (request) => {
      // 没有 Web Locks 通知时，先拦住已失权页面的模型请求，持久化仍由写事务独立核对。
      if (!options.ownership?.waitForLock) await checkWriter(db);
      return app.fetch(request);
    },
    hub,
    backgroundEvents,
  };
}
