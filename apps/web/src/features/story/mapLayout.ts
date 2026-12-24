import { MAX_ZOOM, type MapZoomTier, POI_ZOOM } from "./mapCamera";

/**
 * 地图低倍聚类与四向名牌避让算法：
 * 由剧情地图（MapPanel）与开局选点地图（StartMapPicker）共用，
 * 保证缩小时密集地点聚合清爽、图钉与名牌不叠压、城区大字不被遮挡。
 */

export interface Box {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

export type LabelSide = "right" | "left" | "bottom" | "top" | "hidden";

export interface ClusterInput<T> {
  readonly id: string;
  readonly item: T;
  readonly x: number;
  readonly y: number;
  readonly left: number;
  readonly top: number;
  /** 越大越优先作为聚类代表与优先摆名牌 */
  readonly priority: number;
  /** 当前位置与已选目标不参与聚合，始终独立展示 */
  readonly pinned?: boolean;
}

export interface MapCluster<T> {
  readonly key: string;
  readonly primary: ClusterInput<T>;
  readonly members: readonly ClusterInput<T>[];
  readonly x: number;
  readonly y: number;
  readonly left: number;
  readonly top: number;
}

/**
 * 按屏幕距离聚合密集图钉：
 * - pinned（当前位置 / 已选中）永远独立；
 * - 其余按优先级降序做贪心聚合，代表点取优先级最高项的精确坐标，避免聚合点漂移到水面或路外。
 */
export function clusterMapItems<T>(
  items: readonly ClusterInput<T>[],
  radiusPx: number,
): MapCluster<T>[] {
  const ordered = [...items].sort(
    (a, b) => b.priority - a.priority || a.id.localeCompare(b.id, "en"),
  );
  const pinnedOut: MapCluster<T>[] = [];
  const clusters: {
    readonly primary: ClusterInput<T>;
    readonly members: ClusterInput<T>[];
  }[] = [];

  for (const entry of ordered) {
    if (entry.pinned || radiusPx <= 0) {
      const single: MapCluster<T> = {
        key: entry.id,
        primary: entry,
        members: [entry],
        x: entry.x,
        y: entry.y,
        left: entry.left,
        top: entry.top,
      };
      if (entry.pinned) pinnedOut.push(single);
      else clusters.push({ primary: entry, members: [entry] });
      continue;
    }

    let best: (typeof clusters)[number] | null = null;
    let bestDist = Number.POSITIVE_INFINITY;
    for (const c of clusters) {
      const dist = Math.hypot(entry.left - c.primary.left, entry.top - c.primary.top);
      if (dist <= radiusPx && dist < bestDist) {
        best = c;
        bestDist = dist;
      }
    }
    if (best) {
      best.members.push(entry);
    } else {
      clusters.push({ primary: entry, members: [entry] });
    }
  }

  return [
    ...pinnedOut,
    ...clusters.map((c) => ({
      key: c.members.length > 1 ? `cluster:${c.primary.id}` : c.primary.id,
      primary: c.primary,
      members: c.members,
      x: c.primary.x,
      y: c.primary.y,
      left: c.primary.left,
      top: c.primary.top,
    })),
  ];
}

/** 计算点击聚合点时平滑放大展开的目标中心与倍率 */
export function clusterExpandTarget<T>(
  cluster: MapCluster<T>,
  baseK: number,
  currentZoom: number,
): { readonly x: number; readonly y: number; readonly zoom: number } {
  const n = cluster.members.length;
  let sumX = 0;
  let sumY = 0;
  for (const m of cluster.members) {
    sumX += m.x;
    sumY += m.y;
  }
  const cx = sumX / n;
  const cy = sumY / n;

  // 算出成员间最小距离，确保放大后能清晰分开且越过聚合门槛
  let minDistPct = Number.POSITIVE_INFINITY;
  for (let i = 0; i < n; i++) {
    const a = cluster.members[i];
    if (!a) continue;
    for (let j = i + 1; j < n; j++) {
      const b = cluster.members[j];
      if (!b) continue;
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (d > 0.05 && d < minDistPct) minDistPct = d;
    }
  }
  const effectivePct = Number.isFinite(minDistPct) ? Math.max(minDistPct, 0.35) : 0.8;
  const desiredZoom = baseK > 0 ? 30 / (effectivePct * baseK) : POI_ZOOM + 0.5;
  const zoom = Math.min(
    MAX_ZOOM,
    Math.max(POI_ZOOM + 0.35, currentZoom * 1.55, Math.min(desiredZoom, 4.2)),
  );
  return { x: cx, y: cy, zoom };
}

/** 估算中英混排文案宽度（px） */
function estimateTextWidth(text: string, fontPx: number): number {
  let width = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x7f || ch === "·" || ch === "—" || ch === "…") {
      width += fontPx * 0.62;
    } else {
      width += fontPx * 1.02;
    }
  }
  return width;
}

const LABEL_GAP_PX = 4;

function labelStyleMetrics(rootFontPx: number, tier: MapZoomTier) {
  const overview = tier === "overview";
  const fontPx = (overview ? 0.72 : 0.78) * rootFontPx;
  const padX = (overview ? 0.38 : 0.42) * rootFontPx;
  const padY = (overview ? 0.05 : 0.06) * rootFontPx;
  const borderPx = 2;
  const height = fontPx * 1.35 + padY * 2 + 2;
  return {
    fontPx,
    padX: padX * 2 + borderPx,
    height,
    offsetX: (overview ? 0.72 : 0.85) * rootFontPx,
    offsetY: (overview ? 0.76 : 0.92) * rootFontPx,
    hereOffsetX: (overview ? 1.2 : 1.55) * rootFontPx,
    hereOffsetY: (overview ? 1.15 : 1.45) * rootFontPx,
  };
}

function candidateBox(
  text: string,
  left: number,
  top: number,
  side: Exclude<LabelSide, "hidden">,
  m: ReturnType<typeof labelStyleMetrics>,
  isHere: boolean,
  extraWidthPx: number,
): Box {
  const w = estimateTextWidth(text, m.fontPx) + m.padX + extraWidthPx + (isHere ? 6 : 0);
  const h = m.height + (isHere ? 2 : 0);
  const ox = isHere ? m.hereOffsetX : m.offsetX;
  const oy = isHere ? m.hereOffsetY : m.offsetY;
  switch (side) {
    case "right":
      return { x0: left + ox, y0: top - h / 2, x1: left + ox + w, y1: top + h / 2 };
    case "left":
      return { x0: left - ox - w, y0: top - h / 2, x1: left - ox, y1: top + h / 2 };
    case "bottom":
      return { x0: left - w / 2, y0: top + oy, x1: left + w / 2, y1: top + oy + h };
    case "top":
      return { x0: left - w / 2, y0: top - oy - h, x1: left + w / 2, y1: top - oy };
  }
}

function expandBox(b: Box, gap: number): Box {
  return { x0: b.x0 - gap, y0: b.y0 - gap, x1: b.x1 + gap, y1: b.y1 + gap };
}

function overlapArea(a: Box, b: Box): number {
  const dx = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  if (dx <= 0) return 0;
  const dy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  if (dy <= 0) return 0;
  return dx * dy;
}

function overlapsAny(a: Box, list: readonly Box[]): boolean {
  return list.some((b) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0);
}

function insideBounds(a: Box, bounds: Box): boolean {
  return a.x0 >= bounds.x0 && a.x1 <= bounds.x1 && a.y0 >= bounds.y0 && a.y1 <= bounds.y1;
}

/** 计算城区大字的屏幕占位盒（对应 .mapName[data-level="district"]） */
export function districtNameBox(name: string, left: number, top: number, rootFontPx: number): Box {
  const fontPx = 1.05 * rootFontPx;
  const letterGap = 0.35 * fontPx;
  const halfW = Math.max(22, (name.length * (fontPx + letterGap) - letterGap) / 2 + 4);
  const halfH = fontPx * 0.65 + 2;
  return { x0: left - halfW, y0: top - halfH, x1: left + halfW, y1: top + halfH };
}

export interface LabelRequest {
  readonly id: string;
  readonly text: string;
  readonly left: number;
  readonly top: number;
  readonly priority: number;
  readonly isHere?: boolean;
  /** 聚合标签附加徽章（如 +3）的额外估算宽度 */
  readonly extraWidthPx?: number;
  /** 图钉上方已有“当前位置/开局在这里”角标时跳过 top 方向 */
  readonly skipTop?: boolean;
  /** 强制展示（当前位置）：若四向皆碰撞则择重叠面积最小且不出界的方向 */
  readonly forceVisible?: boolean;
}

/**
 * 四向（右 → 左 → 下 → 上）名牌避让：
 * 按优先级放置，保证不压图钉、不压城区大字、不压附属角标、不裁出视口或底栏。
 */
export function placeMapLabels(
  requests: readonly LabelRequest[],
  initialObstacles: readonly Box[],
  viewport: {
    readonly w: number;
    readonly h: number;
    readonly padTop?: number;
    readonly padRight?: number;
    readonly padBottom?: number;
    readonly padLeft?: number;
  },
  tier: MapZoomTier,
  rootFontPx: number,
): Map<string, LabelSide> {
  const sides = new Map<string, LabelSide>();
  if (viewport.w <= 0 || viewport.h <= 0) return sides;

  const m = labelStyleMetrics(rootFontPx, tier);
  const bounds: Box = {
    x0: viewport.padLeft ?? 8,
    y0: viewport.padTop ?? 8,
    x1: viewport.w - (viewport.padRight ?? 8),
    y1: viewport.h - (viewport.padBottom ?? 38),
  };
  const obstacles: Box[] = [...initialObstacles];
  const ordered = [...requests].sort(
    (a, b) => b.priority - a.priority || a.id.localeCompare(b.id, "en"),
  );

  for (const req of ordered) {
    const dirs: readonly Exclude<LabelSide, "hidden">[] = req.skipTop
      ? ["right", "left", "bottom"]
      : ["right", "left", "bottom", "top"];

    let chosen: Exclude<LabelSide, "hidden"> | null = null;
    let chosenBox: Box | null = null;

    for (const dir of dirs) {
      const box = candidateBox(
        req.text,
        req.left,
        req.top,
        dir,
        m,
        Boolean(req.isHere),
        req.extraWidthPx ?? 0,
      );
      if (insideBounds(box, bounds) && !overlapsAny(box, obstacles)) {
        chosen = dir;
        chosenBox = box;
        break;
      }
    }

    if (chosen && chosenBox) {
      sides.set(req.id, chosen);
      obstacles.push(expandBox(chosenBox, LABEL_GAP_PX));
      continue;
    }

    if (req.forceVisible) {
      let bestDir: Exclude<LabelSide, "hidden"> = "right";
      let bestBox = candidateBox(
        req.text,
        req.left,
        req.top,
        "right",
        m,
        Boolean(req.isHere),
        req.extraWidthPx ?? 0,
      );
      let bestPenalty = Number.POSITIVE_INFINITY;
      for (const dir of dirs) {
        const box = candidateBox(
          req.text,
          req.left,
          req.top,
          dir,
          m,
          Boolean(req.isHere),
          req.extraWidthPx ?? 0,
        );
        const outPenalty = insideBounds(box, bounds) ? 0 : 100000;
        let area = outPenalty;
        for (const obs of obstacles) area += overlapArea(box, obs);
        if (area < bestPenalty) {
          bestPenalty = area;
          bestDir = dir;
          bestBox = box;
        }
      }
      sides.set(req.id, bestDir);
      obstacles.push(expandBox(bestBox, LABEL_GAP_PX));
      continue;
    }

    sides.set(req.id, "hidden");
  }

  return sides;
}

/** 读取当前根字号（兼容设置页调节字号与非浏览器环境） */
export function readRootFontPx(): number {
  if (typeof document === "undefined") return 16;
  return Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
}

/** 标志性夜之城地标关键词：总览抽稀时优先展示著名建筑、据点与地标，延后冗长交叉路口名 */
const ICONIC_LANDMARK_HINTS = [
  "荒坂塔",
  "荒坂工业园",
  "荒坂地产",
  "荒坂海滨",
  "全食品厂区",
  "露天影院",
  "德拉曼总部",
  "红泥酒吧",
  "暴乱夜总会",
  "超级摩天楼",
  "日落汽车旅馆",
  "阳光汽车旅馆",
  "探戈岭汽车旅馆",
  "梅德斯基加油站",
  "夜游鬼营地",
  "流浪者营地",
  "移动营房",
  "大坝",
  "油田",
  "石脊山",
  "太阳能发电站",
  "边防检查站",
  "太平洲浮桥码头",
  "巴蒂大酒店",
  "西风公寓",
  "体育场",
  "富丽太平洋",
  "金庭木广场",
  "豪华公寓",
  "骨灰龛",
  "金海滩游艇码头",
  "市中心中央",
  "市中心北",
  "协和公园",
  "罐头厂广场",
  "临海公园",
  "谷地区公寓",
  "余烬",
  "肯德尔公园",
  "科罗纳多农场",
  "拖车公园",
  "派多美",
  "城北工业区",
  "埃布尼克码头",
  "北区公寓",
  "长滩堆料场",
  "克雷斯街",
  "樱花市集",
  "赤木市场",
  "暗物质",
] as const;

/** 计算地标在低倍总览态的代表性权重 */
export function landmarkScore(name: string, isMetro: boolean): number {
  let score = isMetro ? 230 : 210;
  if (ICONIC_LANDMARK_HINTS.some((hint) => name.includes(hint))) {
    score += 120;
  }
  // 冗长的 “XX街和YY街” 交叉路口延后到高倍再展开
  if (name.includes("和") && name.length >= 7) {
    score -= 90;
  }
  if (isMetro && name.startsWith("地铁：")) {
    score -= 30;
  }
  score += Math.max(0, 12 - name.length) * 3;
  return score;
}

export interface SpatialCandidate<T> {
  readonly id: string;
  readonly item: T;
  readonly left: number;
  readonly top: number;
  readonly score: number;
  /** 所属街区或城区键，用于优先补齐尚无地标的空缺区域 */
  readonly regionKey?: string | null;
}

/**
 * 空间均匀抽稀（两轮 Poisson-disc）：
 * - 第 1 轮：优先为尚无核心锚点的空缺街区/城区补齐 1 处最具代表性的地标；
 * - 第 2 轮：在大面积空旷区（如圣多明戈、海伍德、市政中心、恶土等）按 minSpacingPx 均匀补点。
 * 保证全图分布均衡、既不过度稀少扎堆在沃森，也不在高密区堆叠。
 */
export function selectSpatialLandmarks<T>(
  candidates: readonly SpatialCandidate<T>[],
  anchors: readonly {
    readonly left: number;
    readonly top: number;
    readonly regionKey?: string | null;
  }[],
  minSpacingPx: number,
): T[] {
  if (minSpacingPx <= 0) return candidates.map((c) => c.item);

  const placed: { readonly left: number; readonly top: number }[] = anchors.map((a) => ({
    left: a.left,
    top: a.top,
  }));
  const coveredRegions = new Set<string>();
  for (const a of anchors) {
    if (a.regionKey) coveredRegions.add(a.regionKey);
  }

  const ordered = [...candidates].sort(
    (a, b) => b.score - a.score || a.id.localeCompare(b.id, "en"),
  );
  const pickedIds = new Set<string>();
  const out: T[] = [];

  const tryPick = (c: SpatialCandidate<T>, spacing: number) => {
    if (pickedIds.has(c.id)) return false;
    for (const p of placed) {
      if (Math.hypot(c.left - p.left, c.top - p.top) < spacing) return false;
    }
    pickedIds.add(c.id);
    placed.push({ left: c.left, top: c.top });
    if (c.regionKey) coveredRegions.add(c.regionKey);
    out.push(c.item);
    return true;
  };

  // 第 1 轮：补齐每个尚无地标的空缺街区/城区
  const regionSpacing = Math.max(42, minSpacingPx * 0.8);
  for (const c of ordered) {
    if (c.regionKey && !coveredRegions.has(c.regionKey)) {
      tryPick(c, regionSpacing);
    }
  }

  // 第 2 轮：按常规最小间距均匀铺满剩余空白区域
  for (const c of ordered) {
    tryPick(c, minSpacingPx);
  }

  return out;
}
