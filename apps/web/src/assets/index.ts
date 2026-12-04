import { useSyncExternalStore } from "react";
import type { AudioAssetId, BgmId, SfxAssetId } from "./audio-ids.gen";
import type { AssetId as BaseAssetId } from "./ids.gen";

export {
  AUDIO_ASSET_IDS,
  AUDIO_LABELS,
  type AudioAssetId,
  BGM_IDS,
  type BgmId,
  SFX_ASSET_IDS,
  type SfxAssetId,
} from "./audio-ids.gen";
export type GeneratedPortraitAssetId = `portrait.generated.${string}`;
export type AssetId = BaseAssetId | GeneratedPortraitAssetId;

/**
 * 素材索引：pick.ts 生成的 index.json。网页只通过这里拿素材地址（check-assets 会检查别处有没有直接写路径）。
 * 缺图不退回任何替代样式：记进缺图列表，界面显示报错框
 */

/**
 * 站点根路径：本机是 /，部署到子路径（如 GitHub Pages 的 /仓库名/）时由构建的 base 决定。
 * index.json 里的路径都以 / 开头，取用时在前面拼上它
 */
const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

const INDEX_URL = `${BASE}/assets/local/ui/index.json`;
const AUDIO_INDEX_URL = `${BASE}/assets/local/audio/index.json`;
const PORTRAIT_INDEX_URL = `${BASE}/media/portraits/manifest.json`;

interface AudioEntry {
  readonly path: string;
  readonly kind: "bgm" | "sfx";
  readonly label: string;
  readonly duration: number;
  readonly source: "demo" | "release";
}

export interface AudioAssetInfo {
  readonly url: string;
  readonly kind: "bgm" | "sfx";
  readonly label: string;
  readonly duration: number;
}

interface Entry {
  readonly path: string;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly source: "demo" | "release" | "generated";
  /** 独立发布肖像的列表用缩略图；没有或对不上时回落原图 */
  readonly thumbs?: Readonly<Partial<Record<PortraitThumbTier, ThumbEntry>>>;
}

interface ThumbEntry {
  readonly url: string;
  readonly width: number;
  readonly height: number;
}

/** 缩略图档位：sm 给小头像，lg 给大头像；原图只留给放大预览 */
export type PortraitThumbTier = "sm" | "lg";

export interface AssetInfo {
  readonly url: string;
  /** 原图像素 */
  readonly width: number;
  readonly height: number;
  /** 原图相对 1080p 的倍数；CSS 像素 = 原图像素 / scale */
  readonly scale: number;
  readonly displayWidth: number;
  readonly displayHeight: number;
}

let entries: Readonly<Record<string, Entry>> = {};
let audioEntries: Readonly<Record<string, AudioEntry>> = {};
let audioIndexLoaded = false;
let tier: "demo" | "release" | null = null;
const missing = new Set<string>();
let missingList: readonly string[] = [];
const listeners = new Set<() => void>();
const audioListeners = new Set<() => void>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 缩略图条目：路径必须落在本肖像的 thumb 目录下，尺寸为正整数；不合规就当没有这一档 */
function thumbEntryOf(key: string, value: unknown): ThumbEntry | undefined {
  if (!isRecord(value)) return undefined;
  if (
    typeof value.file !== "string" ||
    !value.file.startsWith("thumb/") ||
    !value.file.endsWith(`/${key}.webp`) ||
    typeof value.width !== "number" ||
    !Number.isInteger(value.width) ||
    value.width <= 0 ||
    typeof value.height !== "number" ||
    !Number.isInteger(value.height) ||
    value.height <= 0
  ) {
    return undefined;
  }
  return { url: `${BASE}/media/portraits/${value.file}`, width: value.width, height: value.height };
}

/** 独立发布的默认肖像为可选资源；尚未生成的人物继续使用已有头像与占位。 */
async function loadPortraitEntries(): Promise<Readonly<Record<string, Entry>>> {
  try {
    const response = await fetch(PORTRAIT_INDEX_URL, { cache: "no-cache" });
    if (!response.ok) return {};
    const data: unknown = await response.json();
    if (
      !isRecord(data) ||
      data.version !== 1 ||
      typeof data.style !== "string" ||
      !data.style ||
      !isRecord(data.portraits)
    ) {
      return {};
    }
    const portraits: Record<string, Entry> = {};
    for (const [key, value] of Object.entries(data.portraits)) {
      if (
        !/^[a-z0-9][a-z0-9-]*$/.test(key) ||
        !isRecord(value) ||
        value.file !== `${key}.webp` ||
        typeof value.width !== "number" ||
        !Number.isInteger(value.width) ||
        value.width <= 0 ||
        typeof value.height !== "number" ||
        !Number.isInteger(value.height) ||
        value.height <= 0 ||
        (value.sha256 !== undefined &&
          (typeof value.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(value.sha256)))
      ) {
        continue;
      }
      // 老 manifest 没有 thumbs 字段：整条肖像照旧可用，只是列表里拉原图
      const thumbs: Partial<Record<PortraitThumbTier, ThumbEntry>> = {};
      if (isRecord(value.thumbs)) {
        for (const tier of ["sm", "lg"] as const) {
          const thumb = thumbEntryOf(key, value.thumbs[tier]);
          if (thumb) thumbs[tier] = thumb;
        }
      }
      portraits[`portrait.generated.${key}`] = {
        path: `/media/portraits/${value.file}`,
        width: value.width,
        height: value.height,
        scale: 1,
        source: "generated",
        ...(thumbs.sm || thumbs.lg ? { thumbs } : {}),
      };
    }
    return portraits;
  } catch {
    return {};
  }
}

export async function loadAssetIndex(): Promise<{ ok: true } | { ok: false; error: string }> {
  const portraitEntries = loadPortraitEntries();
  let response: Response;
  try {
    response = await fetch(INDEX_URL, { cache: "no-cache" });
  } catch {
    return { ok: false, error: "素材索引读不到：开发服务器没有启动？" };
  }
  if (!response.ok) {
    return { ok: false, error: "没有素材索引 index.json：在项目根目录运行 pnpm pick-assets" };
  }
  try {
    const data = (await response.json()) as {
      tier: "demo" | "release";
      assets: Record<string, Entry>;
    };
    entries = { ...data.assets, ...(await portraitEntries) };
    tier = data.tier;
  } catch {
    return { ok: false, error: "素材索引 index.json 格式不对：重新运行 pnpm pick-assets" };
  }
  return { ok: true };
}

export function assetTier(): "demo" | "release" | null {
  return tier;
}

function report(id: string): void {
  if (missing.has(id)) return;
  missing.add(id);
  missingList = [...missing].sort();
  for (const listener of listeners) listener();
}

/** 拿素材；索引里没有时记进缺图列表并返回 undefined */
export function asset(id: AssetId): AssetInfo | undefined {
  const entry = entries[id];
  if (!entry) {
    // 渲染期间不能同步通知订阅者，挪到微任务里
    queueMicrotask(() => report(id));
    return undefined;
  }
  return {
    url: `${BASE}${entry.path}`,
    width: entry.width,
    height: entry.height,
    scale: entry.scale,
    displayWidth: entry.width / entry.scale,
    displayHeight: entry.height / entry.scale,
  };
}

export function assetUrl(id: AssetId): string | undefined {
  return asset(id)?.url;
}

/** 仅供预载器使用：仅读取已载入索引中的地址，不触发缺图告警列表 */
export function assetUrlIfExists(id: AssetId): string | undefined {
  const entry = entries[id];
  return entry ? `${BASE}${entry.path}` : undefined;
}

/**
 * 肖像按展示档位取图：列表里用缩略图省解码显存，放大预览用原图。
 * 非独立发布肖像（原作 avatars 图集）没有缩略图，一律返回原图地址。
 * 索引里没有时记进缺图列表（与 asset() 一致），返回 undefined 让调用方落到下一级。
 */
export function portraitUrl(id: AssetId, tier: PortraitThumbTier): string | undefined {
  const entry = entries[id];
  if (!entry) {
    queueMicrotask(() => report(id));
    return undefined;
  }
  return entry.thumbs?.[tier]?.url ?? `${BASE}${entry.path}`;
}

/** 仅供预载器使用：按档位取地址，不触发缺图告警列表 */
export function portraitUrlIfExists(id: AssetId, tier: PortraitThumbTier): string | undefined {
  const entry = entries[id];
  if (!entry) return undefined;
  return entry.thumbs?.[tier]?.url ?? `${BASE}${entry.path}`;
}

/** 当前索引中实际已载入的全部素材 ID（供分层后台预载筛选） */
export function loadedAssetIds(): readonly AssetId[] {
  return Object.keys(entries) as AssetId[];
}

/**
 * 地图瓦片：解包目录下的 build_map_tiles.py 从原作 3D 地图的网格烘焙，
 * 第 z 级把整张底图切成 2^z × 2^z 块，每块 tile 像素。没有瓦片时返回 null，地图退回 map.roads 整图
 */
const TILES_URL = `${BASE}/assets/local/maptiles`;

export interface MapTiles {
  /** 每块的像素边长 */
  readonly tile: number;
  readonly maxZoom: number;
  readonly url: (z: number, x: number, y: number) => string;
}

let tilesPromise: Promise<MapTiles | null> | null = null;
let tilesCache: MapTiles | null = null;

export function loadedMapTiles(): MapTiles | null {
  return tilesCache;
}

export function loadMapTiles(): Promise<MapTiles | null> {
  tilesPromise ??= fetch(`${TILES_URL}/index.json`, { cache: "no-cache" })
    .then(async (response) => {
      if (!response.ok) return null;
      const data = (await response.json()) as { tile: number; maxZoom: number; format: string };
      tilesCache = {
        tile: data.tile,
        maxZoom: data.maxZoom,
        url: (z: number, x: number, y: number) => `${TILES_URL}/${z}/${x}_${y}.${data.format}`,
      };
      return tilesCache;
    })
    .catch(() => null);
  return tilesPromise;
}

export async function loadAudioAssetIndex(): Promise<boolean> {
  try {
    const response = await fetch(AUDIO_INDEX_URL, { cache: "no-cache" });
    if (!response.ok) return false;
    const data = (await response.json()) as { assets?: Record<string, AudioEntry> };
    if (!data.assets || typeof data.assets !== "object") return false;
    audioEntries = data.assets;
    audioIndexLoaded = Object.keys(audioEntries).length > 0;
    for (const listener of audioListeners) listener();
    return audioIndexLoaded;
  } catch {
    return false;
  }
}

export function audioAsset(id: AudioAssetId | BgmId | SfxAssetId): AudioAssetInfo | undefined {
  const entry = audioEntries[id];
  if (!entry) return undefined;
  return {
    url: `${BASE}${entry.path}`,
    kind: entry.kind,
    label: entry.label,
    duration: entry.duration,
  };
}

export function audioAssetUrl(id: AudioAssetId | BgmId | SfxAssetId): string | undefined {
  return audioAsset(id)?.url;
}

export function audioAssetsReady(): boolean {
  return audioIndexLoaded;
}

export function loadedAudioCount(): number {
  return Object.keys(audioEntries).length;
}

export function subscribeAudioIndex(listener: () => void): () => void {
  audioListeners.add(listener);
  return () => audioListeners.delete(listener);
}

export function useMissingAssets(): readonly string[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => missingList,
  );
}
