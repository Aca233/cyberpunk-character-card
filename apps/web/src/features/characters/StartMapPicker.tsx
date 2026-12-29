import {
  DISTRICT_SHAPES,
  MAP_POIS,
  type MapPoiKind,
  SUBDISTRICT_SHAPES,
} from "@cp/content/mapShapes";
import { RADAR_ANCHORS, type RadarAnchor } from "@cp/content/radar";
import { type CSSProperties, type ReactNode, useId, useMemo, useState } from "react";
import { asset } from "../../assets";
import { cssUrl, MissingAsset } from "../../ui/Asset";
import { Button } from "../../ui/Button";
import { FrameBox } from "../../ui/FrameBox";
import { MapShapes } from "../story/MapPanel";
import {
  iconStyle,
  MAP,
  mapZoomTier,
  onOverlay,
  POI_ZOOM,
  pinVars,
  poiIcon,
  SUB_ZOOM,
  shapesViewBox,
  tileImages,
  useMapCamera,
  useMapTiles,
} from "../story/mapCamera";
import {
  type Box,
  clusterExpandTarget,
  clusterMapItems,
  districtNameBox,
  landmarkScore,
  type MapCluster,
  placeMapLabels,
  readRootFontPx,
  selectSpatialLandmarks,
} from "../story/mapLayout";
import story from "../story/story.module.css";
import styles from "./characters.module.css";

/**
 * 自由沙盘开局地点选择器：
 * 可选的点就是周边雷达的锚点 RADAR_ANCHORS，和服务端白名单同一份；坐标照原作，不编。
 * 未手动指定时，开局地点跟随当前所选出身的生活圈默认地点（街头/沃森 H10、恶土、公司广场等）。
 */

/** 找不到出身对应地点时的兜底开局锚点：超级摩天楼 H10 */
export const DEFAULT_START = "megabuilding-h10";

const ANCHOR = new Map(RADAR_ANCHORS.map((a) => [a.id, a]));
/** 服务点锚点 id 是 poi:<原作 id>，图标照原作同类标记 */
const POI_KIND = new Map<string, MapPoiKind>(MAP_POIS.map((p) => [`poi:${p.id}`, p.kind]));
/** 低倍聚类代表优先级：核心地标优先代表所属聚合簇 */
const START_HUB_IDS: ReadonlySet<string> = new Set([
  "megabuilding-h10",
  "lizzies-bar",
  "afterlife",
  "kabuki-market",
  "japantown",
  "corpo-plaza",
  "coyote-cojo",
  "megabuilding-h4",
  "arroyo",
  "grand-imperial-mall",
  "dogtown",
  "badlands",
  "kerry-estate",
]);

/** 锚点的显示名：服务点没有店名时 name 就是类别名，不再重复 */
export function anchorLabel(a: RadarAnchor): string {
  return a.kind && a.kind !== a.name ? `${a.name} · ${a.kind}` : a.name;
}

/** 按 id 找锚点；旧草稿里的地点不在表里时返回 undefined，调用方退回默认 */
export function startAnchor(id: string | undefined): RadarAnchor | undefined {
  return id === undefined ? undefined : ANCHOR.get(id);
}

export function StartMapPicker({
  value,
  defaultStart = DEFAULT_START,
  automatic = false,
  resetLabel = "跟随出身",
  automaticLabel = "已跟随出身",
  fillHeight = false,
  onChange,
  topActions,
}: {
  /** 选中的锚点 id */
  readonly value: string;
  /** 默认开局锚点 id */
  readonly defaultStart?: string;
  readonly automatic?: boolean;
  /** 复位到默认起点按钮文案（非默认态） */
  readonly resetLabel?: string;
  /** 复位到默认起点按钮文案（当前已是默认态） */
  readonly automaticLabel?: string;
  /** 全屏大地图容器里铺满剩余高度，不被窄屏固定高度截断 */
  readonly fillHeight?: boolean;
  readonly onChange: (id: string) => void;
  /** 地图顶栏右侧附加按钮（如全屏选点弹窗的“完成 / 关闭”） */
  readonly topActions?: ReactNode;
}) {
  const tiles = useMapTiles();
  const {
    viewport,
    size,
    cam,
    zoom,
    dragging,
    zoomBy,
    reset,
    lookAt,
    toScreen,
    onScreen,
    dragStart,
    dragMove,
    dragEnd,
    keyPan,
  } = useMapCamera();
  const [query, setQuery] = useState("");
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const searchId = useId();
  const picked = ANCHOR.get(value);
  const hovered = hoveredId ? ANCHOR.get(hoveredId) : undefined;
  const resetAnchor = ANCHOR.get(defaultStart) ?? ANCHOR.get(DEFAULT_START);
  const info = asset(MAP);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q === "") return [];
    return RADAR_ANCHORS.filter(
      (a) => a.name.toLowerCase().includes(q) || (a.kind ?? "").toLowerCase().includes(q),
    );
  }, [query]);

  const choose = (a: RadarAnchor, focus: boolean) => {
    onChange(a.id);
    if (focus) lookAt(a.x, a.y, POI_ZOOM);
  };

  // 空间均衡三级缩放：
  // - overview（< 1.35×）：核心地标与已选点先聚合，再按最小间距 64px 在空缺街区/区域补齐标志性地标，全城均衡分布；
  // - district（1.35×–1.89×）：展开 19 座 NCART 地铁站、稀疏商铺，同时把空间补点间距收紧至 46px；
  // - detail（>= 1.9×）：展开街头地标与全量商铺，关闭聚合。
  const zoomTier = mapZoomTier(zoom);
  const baseK = zoom > 0 ? cam.k / zoom : cam.k;
  const clusterRadius = zoomTier === "overview" ? 28 : zoomTier === "district" ? 24 : 0;

  const anchorPriority = (a: RadarAnchor): number => {
    if (a.id === value) return 1000;
    if (a.kind === null) return START_HUB_IDS.has(a.id) ? 540 : 500;
    if (a.kind === "地铁站") return 320;
    return landmarkScore(a.name, false);
  };

  const pickedScreen = size.w > 0 && picked ? toScreen(picked.x, picked.y) : null;
  const basePinIds = new Set<string>();
  const pinInputs = (() => {
    if (size.w === 0) return [];
    const pinStep = 24;
    const detailCells = new Set<string>();
    const out: {
      readonly id: string;
      readonly item: RadarAnchor;
      readonly x: number;
      readonly y: number;
      readonly left: number;
      readonly top: number;
      readonly priority: number;
      readonly pinned: boolean;
    }[] = [];

    // 第一轮：已选点、核心固定地点、以及中倍以上的 NCART 地铁站
    for (const a of RADAR_ANCHORS) {
      if (POI_KIND.has(a.id) && a.id !== value) continue;
      const isSelected = a.id === value;
      const isFixed = a.kind === null;
      const isMetro = a.kind === "地铁站";
      if (!isSelected && !isFixed && !(isMetro && zoom >= SUB_ZOOM)) continue;
      basePinIds.add(a.id);
      const at = toScreen(a.x, a.y);
      if (!onScreen(at)) continue;
      // 总览态避开已选点准星正下方 20px 内的紧邻非选中点，免得被选中光环盖住
      if (
        zoomTier === "overview" &&
        !isSelected &&
        pickedScreen &&
        Math.hypot(at.left - pickedScreen.left, at.top - pickedScreen.top) < 20
      ) {
        continue;
      }
      detailCells.add(`${Math.round(at.left / pinStep)}:${Math.round(at.top / pinStep)}`);
      out.push({
        id: a.id,
        item: a,
        x: a.x,
        y: a.y,
        left: at.left,
        top: at.top,
        priority: anchorPriority(a),
        pinned: isSelected,
      });
    }

    // 第二轮：放大至 detail 级别（>= 1.9×）后再展开街头快速移动地标，并按格去重（避免“来生”与“来生酒吧”叠压）
    if (zoom >= POI_ZOOM) {
      for (const a of RADAR_ANCHORS) {
        if (a.id === value || a.kind === null || a.kind === "地铁站" || POI_KIND.has(a.id)) {
          continue;
        }
        const at = toScreen(a.x, a.y);
        if (!onScreen(at)) continue;
        const cell = `${Math.round(at.left / pinStep)}:${Math.round(at.top / pinStep)}`;
        if (detailCells.has(cell)) continue;
        detailCells.add(cell);
        out.push({
          id: a.id,
          item: a,
          x: a.x,
          y: a.y,
          left: at.left,
          top: at.top,
          priority: anchorPriority(a),
          pinned: false,
        });
      }
    }

    return out;
  })();

  const basePinClusters = clusterMapItems(pinInputs, clusterRadius);
  const pinClusters = (() => {
    if (size.w === 0 || zoomTier === "detail") return basePinClusters;
    const minSpacing = zoomTier === "overview" ? 72 : 50;
    const regionKeyOf = (a: RadarAnchor) =>
      a.sub ? `${a.district ?? ""}:${a.sub}` : (a.district ?? null);
    const anchors = basePinClusters.map((c) => ({
      left: c.left,
      top: c.top,
      regionKey: regionKeyOf(c.primary.item),
    }));
    const candidates = RADAR_ANCHORS.flatMap((a) => {
      if (basePinIds.has(a.id) || a.kind === null || POI_KIND.has(a.id)) return [];
      const at = toScreen(a.x, a.y);
      if (at.left < 14 || at.left > size.w - 14 || at.top < 14 || at.top > size.h - 34) return [];
      return [
        {
          id: a.id,
          item: { a, at },
          left: at.left,
          top: at.top,
          score: landmarkScore(a.name, a.kind === "地铁站"),
          regionKey: regionKeyOf(a),
        },
      ];
    });
    const extras = selectSpatialLandmarks(candidates, anchors, minSpacing).map(({ a, at }) => {
      const entry = {
        id: a.id,
        item: a,
        x: a.x,
        y: a.y,
        left: at.left,
        top: at.top,
        priority: anchorPriority(a),
        pinned: false,
      };
      return {
        key: a.id,
        primary: entry,
        members: [entry],
        x: a.x,
        y: a.y,
        left: at.left,
        top: at.top,
      };
    });
    return [...basePinClusters, ...extras];
  })();

  const pois: { readonly a: RadarAnchor; readonly style: CSSProperties }[] = [];
  if (size.w > 0 && zoom >= SUB_ZOOM) {
    const poiStep = zoom >= POI_ZOOM ? 24 : 40;
    const poiCells = new Set<string>();
    for (const a of RADAR_ANCHORS) {
      if (a.id === value) continue;
      const kind = POI_KIND.get(a.id);
      if (!kind) continue;
      const at = toScreen(a.x, a.y);
      if (!onScreen(at)) continue;
      if (pinClusters.some((c) => Math.hypot(at.left - c.left, at.top - c.top) < 18)) continue;
      const cell = `${Math.round(at.left / poiStep)}:${Math.round(at.top / poiStep)}`;
      const style = iconStyle(poiIcon(kind), at);
      if (poiCells.has(cell) || !style) continue;
      poiCells.add(cell);
      pois.push({ a, style });
    }
  }

  // 四向名牌避让：计入图钉、已选“开局在这里”角标、总览城区大字与视口边界
  const sides = (() => {
    if (size.w === 0 || size.h === 0)
      return new Map<string, "right" | "left" | "bottom" | "top" | "hidden">();
    const rootFontPx = readRootFontPx();
    const obstacles: Box[] = [];
    const pinHalf = zoomTier === "overview" ? 10 : 13;

    if (zoomTier === "overview") {
      for (const ds of DISTRICT_SHAPES) {
        const at = toScreen(ds.label[0], ds.label[1]);
        if (onScreen(at)) obstacles.push(districtNameBox(ds.name, at.left, at.top, rootFontPx));
      }
    }

    for (const c of pinClusters) {
      const a = c.primary.item;
      const isSelected = a.id === value;
      const r = isSelected ? pinHalf + 3 : pinHalf;
      obstacles.push({ x0: c.left - r, y0: c.top - r, x1: c.left + r, y1: c.top + r });
      if (isSelected) {
        obstacles.push({
          x0: c.left - 48,
          y0: c.top - 42,
          x1: c.left + 48,
          y1: c.top - 14,
        });
      }
    }

    return placeMapLabels(
      pinClusters.map((c) => {
        const a = c.primary.item;
        const isSelected = a.id === value;
        const isCluster = c.members.length > 1;
        return {
          id: c.key,
          text: a.name,
          left: c.left,
          top: c.top,
          priority: c.primary.priority + (isCluster ? 15 : 0),
          extraWidthPx: isCluster ? 26 : 0,
          skipTop: isSelected,
          forceVisible: isSelected,
        };
      }),
      obstacles,
      { w: size.w, h: size.h, padTop: 10, padRight: 10, padBottom: 38, padLeft: 10 },
      zoomTier,
      rootFontPx,
    );
  })();

  const renderCluster = (cluster: MapCluster<RadarAnchor>) => {
    const a = cluster.primary.item;
    const isCluster = cluster.members.length > 1;
    const extraCount = cluster.members.length - 1;
    const here = !isCluster && a.id === value;
    const kind = !isCluster ? POI_KIND.get(a.id) : undefined;
    const memberNames = cluster.members.map((m) => m.item.name);
    const labelSide = sides.get(cluster.key) ?? "hidden";
    const title = isCluster
      ? `${a.name} 等 ${cluster.members.length} 处：${memberNames.join("、")}（点击放大展开）`
      : anchorLabel(a);
    return (
      <div
        key={cluster.key}
        className={story.mapDest}
        data-picked={here || undefined}
        data-cluster={isCluster || undefined}
        data-metro-station={(!isCluster && a.kind === "地铁站") || undefined}
        data-terminal={(!isCluster && a.kind === "地标") || undefined}
        style={{ left: cluster.left, top: cluster.top }}
      >
        {here && <span className={story.mapHereTag}>开局在这里</span>}
        <i className={story.mapPinShadow} aria-hidden="true" />
        {isCluster && <span className={story.mapClusterRing} aria-hidden="true" />}
        <button
          type="button"
          className={story.mapDestPin}
          style={kind ? iconStyle(poiIcon(kind)) : undefined}
          title={title}
          aria-label={
            isCluster
              ? `${a.name} 等 ${cluster.members.length} 处，点击放大展开`
              : `开局地点：${anchorLabel(a)}`
          }
          aria-pressed={here}
          onMouseEnter={() => {
            if (!isCluster) setHoveredId(a.id);
          }}
          onMouseLeave={() => {
            if (!isCluster) setHoveredId((cur) => (cur === a.id ? null : cur));
          }}
          onFocus={() => {
            if (!isCluster) setHoveredId(a.id);
          }}
          onBlur={() => {
            if (!isCluster) setHoveredId((cur) => (cur === a.id ? null : cur));
          }}
          onClick={() => {
            if (isCluster) {
              const target = clusterExpandTarget(cluster, baseK, zoom);
              lookAt(target.x, target.y, target.zoom);
              return;
            }
            choose(a, false);
          }}
        />
        {isCluster && (
          <span className={story.mapClusterBadge} aria-hidden="true">
            +{extraCount}
          </span>
        )}
        <span
          className={story.mapDestLabel}
          data-side={here && labelSide === "hidden" ? "right" : labelSide}
        >
          {a.name}
          {isCluster && <em className={story.mapClusterLabelCount}>+{extraCount}</em>}
        </span>
        {isCluster && (
          <span className={story.mapClusterPreview} aria-hidden="true">
            <b
              className={story.mapClusterPreviewHead}
            >{`${cluster.members.length} 处可选开局点`}</b>
            <span className={story.mapClusterPreviewNames}>
              {memberNames.slice(0, 5).join(" / ")}
              {memberNames.length > 5 ? " 等" : ""}
            </span>
            <small className={story.mapClusterPreviewHint}>点击放大展开</small>
          </span>
        )}
      </div>
    );
  };

  return (
    <div className={styles.startPicker}>
      <div className={styles.startSearch}>
        <label htmlFor={searchId}>搜地点</label>
        <FrameBox className={styles.searchBox}>
          <input
            id={searchId}
            type="search"
            value={query}
            placeholder="名字或类别，比如：义体医生、地铁站"
            onChange={(e) => setQuery(e.target.value)}
          />
        </FrameBox>
        <Button
          small
          disabled={!resetAnchor || automatic}
          onClick={() => {
            if (resetAnchor) {
              onChange("");
              lookAt(resetAnchor.x, resetAnchor.y, POI_ZOOM);
            }
          }}
        >
          {automatic ? automaticLabel : resetLabel} · {resetAnchor?.name ?? "默认起点"}
        </Button>
      </div>
      {query.trim() !== "" && (
        <ul className={styles.startResults} aria-label="搜到的地点">
          {results.length === 0 && <li className={story.dim}>地图上没有叫这个的地方</li>}
          {results.map((a) => (
            <li key={a.id}>
              <Button small pressed={a.id === value} onClick={() => choose(a, true)}>
                {anchorLabel(a)}
              </Button>
            </li>
          ))}
        </ul>
      )}

      <section
        aria-label="开局地点地图"
        className={styles.startMap}
        data-fill={fillHeight || undefined}
        style={pinVars()}
      >
        {/* 不借剧情地图的 mapTop：它带下边框和渐变，捏人页不新加这两样（项目约束） */}
        <header className={styles.startMapTop}>
          <h3 className={story.mapTopTitle}>夜之城</h3>
          <span className={story.dim}>
            {hovered
              ? `悬停：${anchorLabel(hovered)}`
              : picked
                ? `开局地点：${anchorLabel(picked)}`
                : "还没选开局地点"}
          </span>
          <div className={story.mapTools}>
            {picked && (
              <Button
                small
                label="定位到已选开局地点"
                onClick={() => lookAt(picked.x, picked.y, Math.max(zoom, POI_ZOOM))}
              >
                定位当前选点
              </Button>
            )}
            <span className={story.mapZoom}>
              <Button small label="缩小" onClick={() => zoomBy(1 / 1.4)}>
                −
              </Button>
              <span className={story.dim}>{zoom.toFixed(1)}×</span>
              <Button small label="放大" onClick={() => zoomBy(1.4)}>
                ＋
              </Button>
              <Button small onClick={reset}>
                复位
              </Button>
            </span>
            {topActions}
          </div>
        </header>

        <div
          ref={viewport}
          className={story.mapViewport}
          data-dragging={dragging || undefined}
          data-zoom-tier={zoomTier}
          role="application"
          aria-label="选开局地点的地图：滚轮或加减号缩放，拖动或方向键平移，点图钉选地点"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: 地图要能用键盘平移和缩放
          tabIndex={0}
          onPointerDown={(e) => {
            if (onOverlay(e.target)) return;
            dragStart(e);
          }}
          onPointerMove={(e) => {
            dragMove(e);
          }}
          onPointerUp={(e) => dragEnd(e)}
          onPointerCancel={(e) => dragEnd(e)}
          onKeyDown={(e) => {
            keyPan(e);
          }}
        >
          {size.w > 0 && (
            <>
              <div
                className={story.mapWorld}
                style={{
                  left: toScreen(0, 0).left,
                  top: toScreen(0, 0).top,
                  width: cam.k * 100,
                  height: cam.k * 100,
                }}
              >
                {tiles ? null : info ? (
                  <img src={info.url} alt="" className={story.mapImage} draggable={false} />
                ) : (
                  <MissingAsset id={MAP} />
                )}
                {tileImages(tiles, cam, size, toScreen(0, 0)).map((t) => (
                  <img
                    key={t.key}
                    src={t.src}
                    alt=""
                    className={story.mapTile}
                    draggable={false}
                    decoding="async"
                    style={{ left: t.left, top: t.top, width: t.size, height: t.size }}
                  />
                ))}
              </div>
              <span
                className={story.mapGrid}
                style={{ backgroundImage: cssUrl("fx.grid") }}
                aria-hidden
              />
              <MapShapes labels={false} viewBox={shapesViewBox(cam, size)} />

              {zoom >= SUB_ZOOM &&
                SUBDISTRICT_SHAPES.map((s) => {
                  const at = toScreen(s.label[0], s.label[1]);
                  return onScreen(at) ? (
                    <span key={s.id} className={story.mapName} data-level="sub" style={at}>
                      {s.name}
                    </span>
                  ) : null;
                })}
              {DISTRICT_SHAPES.map((d) => {
                const at = toScreen(d.label[0], d.label[1]);
                return onScreen(at) ? (
                  <span
                    key={d.id}
                    className={story.mapName}
                    data-level="district"
                    data-faint={zoom >= SUB_ZOOM || undefined}
                    style={at}
                  >
                    {d.name}
                  </span>
                ) : null;
              })}

              {pois.map(({ a, style }) => (
                <button
                  key={a.id}
                  type="button"
                  className={story.mapPoi}
                  data-kind={POI_KIND.get(a.id)}
                  data-go=""
                  style={style}
                  title={anchorLabel(a)}
                  aria-label={`开局地点：${anchorLabel(a)}`}
                  aria-pressed={false}
                  onMouseEnter={() => setHoveredId(a.id)}
                  onMouseLeave={() => setHoveredId((cur) => (cur === a.id ? null : cur))}
                  onFocus={() => setHoveredId(a.id)}
                  onBlur={() => setHoveredId((cur) => (cur === a.id ? null : cur))}
                  onClick={() => choose(a, false)}
                />
              ))}
              {pinClusters.map(renderCluster)}
              {hovered && POI_KIND.has(hovered.id) && hovered.id !== value && (
                <span className={styles.mapPoiTip} style={toScreen(hovered.x, hovered.y)}>
                  {anchorLabel(hovered)}
                </span>
              )}
            </>
          )}
          <p className={story.mapHint}>
            {zoomTier === "overview"
              ? "滚轮放大至 1.4× 展开地铁站与商铺 · 点击聚合点可展开 · "
              : zoomTier === "district"
                ? "继续放大至 2.0× 展开街头地标与全部商铺 · "
                : ""}
            悬停查看点名 · 支持顶部搜索任意地点
          </p>
        </div>
      </section>
    </div>
  );
}
