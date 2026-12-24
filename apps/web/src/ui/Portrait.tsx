import { useQuery } from "@tanstack/react-query";
import type { CSSProperties, ReactNode } from "react";
import { useState } from "react";
import { api } from "../api/client";
import { type AssetId, assetUrlIfExists, portraitUrl } from "../assets";
import { useNarrativePrefs } from "../features/settings/prefs";
import { cssUrl, NineSlice } from "./Asset";
import styles from "./portrait.module.css";

/**
 * 全站统一的人物头像格。
 *
 * 回退链只有这一处实现（改前各面板各写一套，同一个人在不同界面显示不同东西）：
 *   1. 玩家 AI 生图（imageId，走 react-query 读 IndexedDB）
 *   2. 独立发布的写实立绘 portrait.generated.*（assetId）
 *   3. 名字首字
 * 任何一级加载失败（查询报错或 <img> onError）都自动落到下一级，不再留空白。
 *
 * 头像一律用写实立绘（用户 2026-12-04 定的）：原作 avatars 图集是 450×450 的方形图形纹章、
 * portrait.unknown 是带编号的问号卡、塔罗牌是 334×666 的竖长牌面，比例都对不上 3:4 头像格，
 * 塞进来要么被裁掉两侧、要么两侧留空，所以都不再作为头像素材。
 *
 * 尺寸一律 3:4，与写实立绘的 864×1152 对齐；框线用原作 map.filterCell* 九宫格。
 */

/** 原作 MapPanel 筛选格 map.filterCell* 的切法 */
const CELL_SLICE = [20, 30, 30, 20] as const;

export type PortraitSize = "xs" | "sm" | "md" | "lg" | "xl" | "hero";

/** xl / hero 两档最大，2 倍屏下展示尺寸会超过 sm 缩略图的 192×256 */
function thumbTierOf(size: PortraitSize): "sm" | "lg" {
  return size === "xl" || size === "hero" ? "lg" : "sm";
}

function useStoredImage(imageId: string | null) {
  return useQuery({
    queryKey: ["image", imageId ?? ""],
    queryFn: () => api.getImage(imageId as string),
    enabled: imageId !== null,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
    // 切人物时沿用上一张图，列表里不再闪一下骨架
    placeholderData: (previous) => previous,
  });
}

function monogramOf(name: string): string {
  return ([...name.trim()][0] ?? "?").toUpperCase();
}

/** 一张写实立绘；加载失败时通知父级落到首字占位 */
function AssetArt({
  id,
  alt,
  tier,
  onBroken,
}: {
  readonly id: AssetId;
  readonly alt: string;
  readonly tier: "sm" | "lg";
  readonly onBroken: () => void;
}) {
  const url = portraitUrl(id, tier);
  if (!url) return null;
  return (
    <img
      src={url}
      alt={alt}
      className={styles.art}
      draggable={false}
      decoding="async"
      onError={onBroken}
    />
  );
}

export interface PortraitProps {
  /** 玩家 AI 生图的 id（存档绑定）；没有就传 null 或不传 */
  readonly imageId?: string | null | undefined;
  /** portraitOf() / characterPortraitOf() 的结果：独立发布的写实立绘 */
  readonly assetId?: AssetId | undefined;
  /** 用于首字占位与读屏标签 */
  readonly name: string;
  readonly size?: PortraitSize | undefined;
  readonly dead?: boolean | undefined;
  /** 在场标记（头像右下角青色菱形） */
  readonly present?: boolean | undefined;
  /** 叠一层原作扫描线 */
  readonly scan?: boolean | undefined;
  /** 框线颜色，默认 --cp-cyan-dim */
  readonly line?: string | undefined;
  /** 底板颜色，默认 --cp-surface-strong */
  readonly tint?: string | undefined;
  /** 传了就包成按钮，点开看大图 */
  readonly onOpen?: (() => void) | undefined;
  readonly className?: string | undefined;
}

export function Portrait({
  imageId,
  assetId,
  name,
  size = "md",
  dead,
  present,
  scan,
  line,
  tint,
  onOpen,
  className,
}: PortraitProps) {
  const tier = thumbTierOf(size);
  const storedId = imageId?.trim() || null;
  const stored = useStoredImage(storedId);

  // 记下哪一级已经坏了，坏了就落到下一级
  const [broken, setBroken] = useState<ReadonlySet<string>>(() => new Set());
  const markBroken = (level: string) =>
    setBroken((prev) => (prev.has(level) ? prev : new Set(prev).add(level)));

  const storedData = storedId === null ? undefined : stored.data;
  const storedBroken = storedId !== null && (broken.has(storedId) || stored.isError);
  const storedPending = storedId !== null && storedData === undefined && !storedBroken;

  const monogram = (
    <b className={styles.monogram} aria-hidden>
      {monogramOf(name)}
    </b>
  );

  const { portraitStyle } = useNarrativePrefs();
  const resolvedAssetId = (() => {
    if (!assetId?.startsWith("portrait.generated.")) return assetId;
    const rawKey = assetId.slice("portrait.generated.".length);
    const baseKey = rawKey.endsWith("-anime") ? rawKey.slice(0, -"-anime".length) : rawKey;
    const preferred: AssetId =
      portraitStyle === "anime"
        ? `portrait.generated.${baseKey}-anime`
        : `portrait.generated.${baseKey}`;
    const fallback: AssetId =
      portraitStyle === "anime"
        ? `portrait.generated.${baseKey}`
        : `portrait.generated.${baseKey}-anime`;
    return assetUrlIfExists(preferred)
      ? preferred
      : assetUrlIfExists(fallback)
        ? fallback
        : assetId;
  })();

  // assetId 不在索引里时 portraitUrl 返回 undefined，直接当这一级坏了，别等 <img> 报错
  const assetReady =
    resolvedAssetId !== undefined &&
    !broken.has(resolvedAssetId) &&
    portraitUrl(resolvedAssetId, tier) !== undefined;

  let art: ReactNode;
  if (storedData && !broken.has(storedId as string)) {
    art = (
      <img
        src={storedData.dataUrl}
        alt={name}
        className={styles.art}
        draggable={false}
        decoding="async"
        onError={() => markBroken(storedId as string)}
      />
    );
  } else if (assetReady) {
    art = (
      <AssetArt
        id={resolvedAssetId as AssetId}
        alt={name}
        tier={tier}
        onBroken={() => markBroken(resolvedAssetId as AssetId)}
      />
    );
  } else if (storedPending) {
    // 首次加载：同尺寸骨架，不放字符（改前是居中的 …，小头像里会抖）
    art = <span className={styles.skeleton} />;
  } else {
    art = monogram;
  }

  const frame = (
    <span
      className={[styles.frame, className].filter(Boolean).join(" ")}
      data-size={size}
      data-dead={dead || undefined}
      role="img"
      aria-label={name}
      style={
        {
          "--portrait-line": line,
          "--portrait-tint": tint,
        } as CSSProperties
      }
    >
      <NineSlice
        id="map.filterCellBg"
        tint="var(--portrait-tint, var(--cp-surface-strong))"
        slice={CELL_SLICE}
        className={styles.bg}
      />
      {art}
      {scan && <span className={styles.scan} style={{ backgroundImage: cssUrl("fx.scanlines") }} />}
      <NineSlice
        id="map.filterCellFg"
        tint="var(--portrait-line, var(--cp-cyan-dim))"
        slice={CELL_SLICE}
        className={styles.fg}
      />
    </span>
  );

  const beacon = present && !dead ? <i className={styles.beacon} title="就在现场" /> : null;

  if (!onOpen) {
    return (
      <span className={styles.wrap}>
        {frame}
        {beacon}
      </span>
    );
  }

  return (
    <span className={styles.wrap}>
      <button
        type="button"
        className={styles.trigger}
        onClick={onOpen}
        aria-label={`查看 ${name} 的立绘`}
      >
        {frame}
      </button>
      {beacon}
    </span>
  );
}
