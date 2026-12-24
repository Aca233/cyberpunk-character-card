import { cyberwareRules, type PlayerAction } from "@cp/core";
import { type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AssetId } from "../../assets";
import { Asset, cssUrl } from "../../ui/Asset";
import { Button } from "../../ui/Button";
import { CellFrame } from "../../ui/FrameBox";
import styles from "./body-rig-terminal.module.css";
import { CyberItemCell } from "./CyberDoll";
import { CYBER_BODY_ART, CYBER_BODY_FRAME, CYBER_SLOT_ICON, type CyberSlot } from "./cyberwareMeta";
import type { View } from "./view";

type LayerMode = "tissue" | "thermal" | "armor";
type MapViewMode = "tree" | "holo";
type InspectorTab = "node" | "all" | "hazards" | "parts";
type ItemFilter = "all" | "online" | "offline" | "issue";
type RigConfigAction = Extract<PlayerAction, { type: "cyberwareRigConfig" }>;
type RigInstallAction = Extract<PlayerAction, { type: "cyberwareRigInstall" }>;
type RigRemoveAction = Extract<PlayerAction, { type: "cyberwareRigRemove" }>;

interface NodeDisplaySpec {
  readonly short: string;
  readonly side: "left" | "right";
  readonly order: number;
  /** 人体全息图上的相对百分比锚点（精确贴合 1089×1861 剪影） */
  readonly bodyX: number;
  readonly bodyY: number;
  /** 空部位时的原作部位图标 */
  readonly fallbackSlot: CyberSlot;
}

/** 11 标准节点 + 3 动态派生节点双翼排布（上下严格单调不交叉，零引线打架） */
const NODE_SPECS: Readonly<Record<string, NodeDisplaySpec>> = {
  // 左翼（自上而下）
  head_brain: {
    short: "大脑中枢",
    side: "left",
    order: 1,
    bodyX: 50,
    bodyY: 6.5,
    fallbackSlot: "frontalCortex",
  },
  left_eye: {
    short: "左眼",
    side: "left",
    order: 2,
    bodyX: 46,
    bodyY: 11,
    fallbackSlot: "eyes",
  },
  extra_arm_l: {
    short: "左副臂",
    side: "left",
    order: 3,
    bodyX: 18,
    bodyY: 30,
    fallbackSlot: "arms",
  },
  left_arm: {
    short: "左上肢",
    side: "left",
    order: 4,
    bodyX: 25,
    bodyY: 39,
    fallbackSlot: "arms",
  },
  pelvis: {
    short: "骨盆枢纽",
    side: "left",
    order: 5,
    bodyX: 50,
    bodyY: 51,
    fallbackSlot: "skeleton",
  },
  left_leg: {
    short: "左下肢",
    side: "left",
    order: 6,
    bodyX: 41,
    bodyY: 70,
    fallbackSlot: "legs",
  },

  // 右翼（自上而下）
  right_eye: {
    short: "右眼",
    side: "right",
    order: 1,
    bodyX: 54,
    bodyY: 11,
    fallbackSlot: "eyes",
  },
  face_sense: {
    short: "耳颌面容",
    side: "right",
    order: 2,
    bodyX: 50,
    bodyY: 15.5,
    fallbackSlot: "nervous",
  },
  spine: {
    short: "脊柱中枢",
    side: "right",
    order: 3,
    bodyX: 50,
    bodyY: 25,
    fallbackSlot: "os",
  },
  torso: {
    short: "躯干脏器",
    side: "right",
    order: 4,
    bodyX: 50,
    bodyY: 36,
    fallbackSlot: "circulatory",
  },
  extra_arm_r: {
    short: "右副臂",
    side: "right",
    order: 5,
    bodyX: 82,
    bodyY: 30,
    fallbackSlot: "arms",
  },
  right_arm: {
    short: "右上肢",
    side: "right",
    order: 6,
    bodyX: 75,
    bodyY: 39,
    fallbackSlot: "arms",
  },
  tail: {
    short: "机械尾",
    side: "right",
    order: 7,
    bodyX: 60,
    bodyY: 54,
    fallbackSlot: "skeleton",
  },
  right_leg: {
    short: "右下肢",
    side: "right",
    order: 8,
    bodyX: 59,
    bodyY: 70,
    fallbackSlot: "legs",
  },
};

const BODY_BASE_ASSETS = [...new Set(Object.values(CYBER_BODY_ART).map(({ base }) => base))];

interface HoloVisual {
  readonly base: AssetId;
  readonly detailSlot?: CyberSlot | undefined;
  readonly clip?: "left" | "right" | undefined;
}

function holoVisualOf(layer: LayerMode, focusNodeId: string | null, hasFbc: boolean): HoloVisual {
  if (layer === "thermal") return { base: "cyber.bodyCirculatory" };
  if (layer === "armor") return { base: "cyber.bodySkeleton" };
  switch (focusNodeId) {
    case "head_brain":
      return { base: "cyber.bodySkin", detailSlot: "frontalCortex" };
    case "left_eye":
      return { base: "cyber.bodySkin", detailSlot: "eyes", clip: "left" };
    case "right_eye":
      return { base: "cyber.bodySkin", detailSlot: "eyes", clip: "right" };
    case "face_sense":
      return { base: "cyber.bodySkin", detailSlot: "eyes" };
    case "spine":
      return { base: "cyber.bodySkin", detailSlot: "os" };
    case "torso":
      return { base: "cyber.bodyCirculatory" };
    case "left_arm":
    case "extra_arm_l":
      return { base: "cyber.bodySkin", detailSlot: "arms", clip: "left" };
    case "right_arm":
    case "extra_arm_r":
      return { base: "cyber.bodySkin", detailSlot: "arms", clip: "right" };
    case "pelvis":
    case "tail":
      return { base: "cyber.bodySkeleton" };
    case "left_leg":
      return { base: "cyber.bodySkin", detailSlot: "legs", clip: "left" };
    case "right_leg":
      return { base: "cyber.bodySkin", detailSlot: "legs", clip: "right" };
    default:
      return { base: hasFbc ? "cyber.bodySkeleton" : "cyber.bodySkin" };
  }
}

function clinicCategoryForMount(
  nodeId: string,
  mountId: string,
): cyberwareRules.CyberwareCategoryId {
  if (mountId.includes("deck") || mountId.includes("chip") || mountId.includes("neural")) {
    return "neural";
  }
  if (mountId.includes("skin") || mountId.includes("subdermal")) return "skinArmor";
  if (mountId.includes("palm") || mountId.includes("foot")) return "extremities";
  if (mountId.includes("shoulder") || mountId.includes("skeleton") || mountId.includes("rib")) {
    return "torso";
  }
  if (mountId.includes("intimate")) return "lifestyle";
  switch (nodeId) {
    case "head_brain":
      return "neural";
    case "left_eye":
    case "right_eye":
      return "optics";
    case "face_sense":
      return "sensory";
    case "spine":
      return "spineDrive";
    case "left_arm":
    case "right_arm":
      return "arms";
    case "left_leg":
    case "right_leg":
      return "legDrive";
    default:
      return "torso";
  }
}

function nodeStateOf(
  layer: LayerMode,
  summary: View["bodyRig"]["telemetry"]["nodes"][number] | undefined,
): "organic" | "chrome" | "warn" | "bad" {
  if (!summary) return "organic";
  if (summary.cascadeDisabled || summary.tissueState === "amputated") return "bad";
  if (layer === "thermal") {
    if (summary.thermalState === "throttled" || summary.thermalState === "overheated") return "bad";
    if (summary.thermalState === "warm") return "warn";
    return "organic";
  }
  if (layer === "armor") {
    return summary.armorTier === "none" ? "organic" : "chrome";
  }
  if (summary.hazardCount > 0) return "warn";
  if (
    summary.tissueState === "fbc" ||
    summary.tissueState === "replaced" ||
    summary.itemCount > 0
  ) {
    return "chrome";
  }
  return "organic";
}

/** 树状图同级子节点按人体从头到脚、先左后右的自然解剖顺序排布 */
const ANATOMY_CHILD_ORDER: Readonly<Record<string, number>> = {
  left_eye: 1,
  right_eye: 2,
  face_sense: 3,
  spine: 4,
  torso: 1,
  extra_arm_l: 2,
  extra_arm_r: 3,
  pelvis: 4,
  left_arm: 1,
  right_arm: 2,
  left_leg: 1,
  right_leg: 2,
  tail: 3,
};

interface FlatItem {
  readonly inst: cyberwareRules.InstalledItem;
  readonly node: cyberwareRules.BodyNode;
  readonly mount: cyberwareRules.MountPoint;
  readonly info: View["cyberware"][number] | undefined;
  readonly arch: cyberwareRules.CyberwareArchetype | undefined;
}

/** 2077 挂点制解剖终端：双翼 11+ 解剖部位全览卡片 + SVG 引线直连全息人体 + 右侧实时挂点检视台 */
export function BodyRigTerminal({
  view,
  busy = false,
  onRipperdoc,
  onOpenDeck,
  onActionDraft,
  onRigConfig,
  onRigInstall,
  onRigRemove,
}: {
  readonly view: View;
  readonly busy?: boolean | undefined;
  readonly onRipperdoc: (focus?: {
    readonly category?: cyberwareRules.CyberwareCategoryId | "installed" | "parts" | undefined;
    readonly installedId?: string | undefined;
    readonly nodeId?: string | undefined;
    readonly mountId?: string | undefined;
  }) => void;
  readonly onOpenDeck?: (() => void) | undefined;
  readonly onActionDraft?: ((text: string) => void) | undefined;
  readonly onRigConfig?: ((action: RigConfigAction) => Promise<void>) | undefined;
  readonly onRigInstall?: ((action: RigInstallAction) => Promise<void>) | undefined;
  readonly onRigRemove?: ((action: RigRemoveAction) => Promise<void>) | undefined;
}) {
  const { rig, telemetry, briefing } = view.bodyRig;
  const [mapView, setMapView] = useState<MapViewMode>("tree");
  const [layer, setLayer] = useState<LayerMode>("tissue");
  const [tab, setTab] = useState<InspectorTab>("node");
  const [itemFilter, setItemFilter] = useState<ItemFilter>("all");
  const [selectedNodeId, setSelectedNodeId] = useState<string>(() => {
    const hazardNode = telemetry.hazards.find((h) => h.nodeId && rig.nodes[h.nodeId])?.nodeId;
    if (hazardNode) return hazardNode;
    const populated = Object.values(rig.nodes).find((n) =>
      Object.values(n.mounts).some((m) => m.installedItemIds.length > 0),
    );
    return populated?.id ?? "torso";
  });
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [expandedCardId, setExpandedCardId] = useState<string | null>(null);
  const [showBriefing, setShowBriefing] = useState(false);
  const [working, setWorking] = useState(false);
  const [notice, setNotice] = useState<{
    readonly tone: "ok" | "warn" | "bad";
    readonly text: string;
  } | null>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const [lines, setLines] = useState<
    ReadonlyArray<{
      readonly id: string;
      readonly side: "left" | "right";
      readonly x1: number;
      readonly y1: number;
      readonly x2: number;
      readonly y2: number;
    }>
  >([]);
  const [boardSize, setBoardSize] = useState<{ readonly w: number; readonly h: number }>({
    w: 0,
    h: 0,
  });

  const summaryById = useMemo(
    () => new Map(telemetry.nodes.map((n) => [n.id, n])),
    [telemetry.nodes],
  );
  const cyberById = useMemo(() => new Map(view.cyberware.map((c) => [c.id, c])), [view.cyberware]);

  const { allItems, itemsByNode, totalMountCount } = useMemo(() => {
    const flat: FlatItem[] = [];
    const byNode = new Map<string, FlatItem[]>();
    let mountCount = 0;
    for (const node of Object.values(rig.nodes)) {
      const nodeList: FlatItem[] = [];
      const mounts = Object.values(node.mounts);
      mountCount += mounts.length;
      for (const mount of mounts) {
        for (const instId of mount.installedItemIds) {
          const inst = rig.items[instId];
          if (!inst) continue;
          const entry: FlatItem = {
            inst,
            node,
            mount,
            info: cyberById.get(inst.modelId),
            arch: cyberwareRules.archetypeOf(inst.archetypeId),
          };
          flat.push(entry);
          nodeList.push(entry);
        }
      }
      byNode.set(node.id, nodeList);
    }
    return { allItems: flat, itemsByNode: byNode, totalMountCount: mountCount };
  }, [rig, cyberById]);

  const { leftNodes, rightNodes } = useMemo(() => {
    const left: cyberwareRules.BodyNode[] = [];
    const right: cyberwareRules.BodyNode[] = [];
    for (const node of Object.values(rig.nodes)) {
      const spec = NODE_SPECS[node.id];
      if (spec?.side === "left") left.push(node);
      else right.push(node);
    }
    left.sort((a, b) => (NODE_SPECS[a.id]?.order ?? 99) - (NODE_SPECS[b.id]?.order ?? 99));
    right.sort((a, b) => (NODE_SPECS[a.id]?.order ?? 99) - (NODE_SPECS[b.id]?.order ?? 99));
    return { leftNodes: left, rightNodes: right };
  }, [rig.nodes]);

  const onlineCount = allItems.filter(
    (x) => x.inst.online && x.inst.integrity !== "disabled" && x.inst.integrity !== "destroyed",
  ).length;
  const offlineCount = allItems.filter(
    (x) => !x.inst.online && x.inst.integrity !== "disabled" && x.inst.integrity !== "destroyed",
  ).length;
  const issueCount = allItems.filter(
    (x) =>
      x.inst.integrity !== "intact" || x.inst.defects.some((d) => d.revealed) || x.inst.juryRigged,
  ).length;

  const filteredItems = useMemo(() => {
    if (itemFilter === "online") {
      return allItems.filter(
        (x) => x.inst.online && x.inst.integrity !== "disabled" && x.inst.integrity !== "destroyed",
      );
    }
    if (itemFilter === "offline") {
      return allItems.filter(
        (x) =>
          !x.inst.online && x.inst.integrity !== "disabled" && x.inst.integrity !== "destroyed",
      );
    }
    if (itemFilter === "issue") {
      return allItems.filter(
        (x) =>
          x.inst.integrity !== "intact" ||
          x.inst.defects.some((d) => d.revealed) ||
          x.inst.juryRigged,
      );
    }
    return allItems;
  }, [allItems, itemFilter]);

  const activeNode =
    rig.nodes[selectedNodeId] ??
    rig.nodes.left_arm ??
    rig.nodes.torso ??
    Object.values(rig.nodes)[0];
  const activeSummary = activeNode ? summaryById.get(activeNode.id) : undefined;
  const activeNodeItems = activeNode ? (itemsByNode.get(activeNode.id) ?? []) : [];
  const activeNodeHazards = activeNode
    ? telemetry.hazards.filter((h) => h.nodeId === activeNode.id)
    : [];

  /** 计算当前聚焦节点到根节点的祖先路径（用于树状图高亮传导链路） */
  const holoFocusId = hoveredNodeId ?? activeNode?.id ?? null;
  const ancestorChain = useMemo(() => {
    const set = new Set<string>();
    let cur = holoFocusId;
    let guard = 0;
    while (cur && guard < 12) {
      set.add(cur);
      cur = rig.nodes[cur]?.parentNodeId ?? null;
      guard += 1;
    }
    return set;
  }, [holoFocusId, rig.nodes]);

  /** 按真实 parentNodeId 递归构建纵向解剖干线树（从头到脚自然排序，自动容纳所有动态派生节点） */
  const { treeRoot, childrenByParent } = useMemo(() => {
    const all = Object.values(rig.nodes);
    const root = rig.nodes.head_brain ?? all.find((n) => !n.parentNodeId) ?? all[0] ?? null;
    const map = new Map<string, cyberwareRules.BodyNode[]>();
    for (const node of all) {
      if (!node.parentNodeId) continue;
      const list = map.get(node.parentNodeId) ?? [];
      list.push(node);
      map.set(node.parentNodeId, list);
    }
    for (const list of map.values()) {
      list.sort(
        (a, b) =>
          (ANATOMY_CHILD_ORDER[a.id] ?? 99) - (ANATOMY_CHILD_ORDER[b.id] ?? 99) ||
          a.label.localeCompare(b.label, "zh-CN"),
      );
    }
    return { treeRoot: root, childrenByParent: map };
  }, [rig.nodes]);

  const holoFocusNode = holoFocusId ? rig.nodes[holoFocusId] : undefined;
  const holoVisual = holoVisualOf(layer, holoFocusId, rig.chassisType !== "human");
  const activeDetail = holoVisual.detailSlot
    ? CYBER_BODY_ART[holoVisual.detailSlot].detail
    : undefined;

  const hotZones = cyberwareRules.THERMAL_ZONES.filter((z) => rig.thermal[z] !== "normal");
  const hasCriticalHazard = telemetry.hazards.some((h) => h.severity === "critical");
  const topTone: "ok" | "warn" | "bad" = hasCriticalHazard
    ? "bad"
    : telemetry.hazards.length > 0 || offlineCount > 0
      ? "warn"
      : "ok";

  const runTask = async (fn: () => Promise<void>, okText?: string) => {
    setWorking(true);
    try {
      await fn();
      if (okText) setNotice({ tone: "ok", text: okText });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "操作未能完成";
      setNotice({ tone: "bad", text: msg });
    } finally {
      setWorking(false);
    }
  };

  const openClinic = (focus?: {
    readonly category?: cyberwareRules.CyberwareCategoryId | "installed" | "parts" | undefined;
    readonly installedId?: string | undefined;
    readonly nodeId?: string | undefined;
    readonly mountId?: string | undefined;
  }) => {
    if (!view.ripperdoc) {
      const place = view.names.location ?? view.location ?? "当前地点";
      setNotice({
        tone: "warn",
        text: `当前位于「${place}」，不在义体诊所；外科手术请先通过地图（M）前往义体医生诊所。机械快拆件可直接在「自带零件」装卸。`,
      });
      return;
    }
    setNotice(null);
    onRipperdoc(focus);
  };

  const selectNode = (nodeId: string) => {
    setSelectedNodeId(nodeId);
    setTab("node");
  };

  useLayoutEffect(() => {
    if (mapView !== "holo") return;
    const board = boardRef.current;
    if (!board) return;
    const measure = () => {
      const br = board.getBoundingClientRect();
      if (br.width <= 0 || br.height <= 0) return;
      const next: Array<{
        id: string;
        side: "left" | "right";
        x1: number;
        y1: number;
        x2: number;
        y2: number;
      }> = [];
      for (const cardEl of board.querySelectorAll<HTMLElement>("[data-wing-node]")) {
        const id = cardEl.dataset.wingNode;
        const side = cardEl.dataset.side === "left" ? "left" : "right";
        if (!id) continue;
        const anchorEl = board.querySelector<HTMLElement>(`[data-anchor-node="${id}"]`);
        if (!anchorEl) continue;
        const cr = cardEl.getBoundingClientRect();
        const ar = anchorEl.getBoundingClientRect();
        next.push({
          id,
          side,
          x1: side === "left" ? cr.right - br.left : cr.left - br.left,
          y1: cr.top + cr.height / 2 - br.top,
          x2: ar.left + ar.width / 2 - br.left,
          y2: ar.top + ar.height / 2 - br.top,
        });
      }
      setBoardSize({ w: br.width, h: br.height });
      setLines(next);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(board);
    const mo = new MutationObserver(measure);
    mo.observe(board, { childList: true, subtree: true });
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  }, [mapView]);

  /** 递归渲染纵向中枢干线解剖树：清晰展示父子传导干线 + 全名义体胶囊 + 派生子挂点 + 实时隐患 */
  const renderAnatomyBranch = (
    node: cyberwareRules.BodyNode,
    depth: number,
    isLast: boolean,
  ): ReactNode => {
    const spec = NODE_SPECS[node.id] ?? {
      short: node.label,
      side: "right" as const,
      order: 99,
      bodyX: 50,
      bodyY: 50,
      fallbackSlot: "skeleton" as CyberSlot,
    };
    const items = itemsByNode.get(node.id) ?? [];
    const allNodeMounts = Object.values(node.mounts);
    const mountsTotal = allNodeMounts.length;
    const sum = summaryById.get(node.id);
    const nodeHazards = telemetry.hazards.filter((h) => h.nodeId === node.id);
    const hasCritical =
      nodeHazards.some((h) => h.severity === "critical") ||
      Boolean(sum?.cascadeDisabled) ||
      node.tissueState === "amputated";
    const state = nodeStateOf(layer, sum);
    const selected = tab === "node" && activeNode?.id === node.id;
    const onActivePath = ancestorChain.has(node.id);
    const children = childrenByParent.get(node.id) ?? [];
    const isCompactOrganic = items.length === 0 && nodeHazards.length === 0 && state === "organic";

    // 只在树节点胶囊里展示顶层件，把挂在某主件派生子口上的改件合并标在其父件胶囊上
    const topItems = items.filter((entry) => !entry.mount.spawnedByItemId);

    return (
      <li
        key={node.id}
        className={styles.vBranch}
        data-depth={depth}
        data-last={isLast ? "true" : undefined}
        data-on-path={onActivePath ? "true" : undefined}
        data-bad={hasCritical ? "true" : undefined}
      >
        <div
          className={styles.vNodeCard}
          data-root={depth === 0 ? "true" : undefined}
          data-state={state}
          data-selected={selected ? "true" : undefined}
          data-ancestor={!selected && onActivePath ? "true" : undefined}
          data-compact={isCompactOrganic ? "true" : undefined}
          data-hazard={nodeHazards.length > 0 ? (hasCritical ? "critical" : "warn") : undefined}
        >
          <div className={styles.vNodeRow}>
            <button
              type="button"
              className={styles.vNodeHead}
              aria-label={`${node.label}，已装 ${items.length} 件，共 ${mountsTotal} 挂点`}
              onMouseEnter={() => setHoveredNodeId(node.id)}
              onMouseLeave={() => setHoveredNodeId(null)}
              onClick={() => selectNode(node.id)}
            >
              <span className={styles.vNodeGlyphBox} aria-hidden>
                <span
                  className={styles.vNodeGlyph}
                  style={{
                    maskImage: cssUrl(CYBER_SLOT_ICON[spec.fallbackSlot]),
                    WebkitMaskImage: cssUrl(CYBER_SLOT_ICON[spec.fallbackSlot]),
                  }}
                />
              </span>
              <span className={styles.vNodeName}>{spec.short}</span>
              {depth === 0 && <span className={styles.rootTag}>ROOT</span>}
              {isCompactOrganic && <span className={styles.vOrganicHint}>原生</span>}
            </button>

            {topItems.length > 0 && (
              <div className={styles.vItemStrip}>
                {topItems.map((entry) => {
                  const name = entry.info?.name ?? entry.arch?.name ?? entry.inst.modelId;
                  const damaged =
                    entry.inst.integrity === "disabled" || entry.inst.integrity === "destroyed";
                  const spawnedMounts = allNodeMounts.filter(
                    (m) => m.spawnedByItemId === entry.inst.instanceId,
                  );
                  const spawnedLoaded = spawnedMounts.reduce(
                    (acc, m) => acc + m.installedItemIds.length,
                    0,
                  );
                  return (
                    <button
                      key={entry.inst.instanceId}
                      type="button"
                      className={styles.vItemChip}
                      data-status={damaged ? "bad" : !entry.inst.online ? "offline" : "online"}
                      onMouseEnter={() => setHoveredNodeId(node.id)}
                      onMouseLeave={() => setHoveredNodeId(null)}
                      onClick={() => selectNode(node.id)}
                    >
                      <CyberItemCell
                        id={entry.inst.modelId}
                        name={name}
                        slot={entry.info?.slot ?? spec.fallbackSlot}
                        rarity={entry.info?.rarity ?? undefined}
                        iconic={entry.info?.iconic}
                        broken={damaged}
                        on={entry.inst.online}
                        size={19}
                      />
                      <span className={styles.vItemName}>{name}</span>
                      {damaged ? (
                        <span className={styles.vItemState} data-tone="bad">
                          损毁
                        </span>
                      ) : !entry.inst.online ? (
                        <span className={styles.vItemState} data-tone="offline">
                          休眠
                        </span>
                      ) : entry.inst.powerDraw > 0 ? (
                        <span className={styles.vItemPower}>⚡{entry.inst.powerDraw}</span>
                      ) : null}
                      {spawnedMounts.length > 0 && (
                        <span className={styles.vSpawnBadge}>
                          ↳
                          {spawnedLoaded > 0
                            ? `${spawnedLoaded}/${spawnedMounts.length}`
                            : `+${spawnedMounts.length}口`}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            <button
              type="button"
              className={styles.vNodeRight}
              aria-label={`查看 ${node.label} 详情`}
              onMouseEnter={() => setHoveredNodeId(node.id)}
              onMouseLeave={() => setHoveredNodeId(null)}
              onClick={() => selectNode(node.id)}
            >
              {sum?.cascadeDisabled && (
                <span className={styles.vAlertPill} data-tone="bad">
                  断连
                </span>
              )}
              {!sum?.cascadeDisabled && nodeHazards.length > 0 && (
                <span className={styles.vAlertPill} data-tone={hasCritical ? "bad" : "warn"}>
                  ⚠ {nodeHazards[0]?.kind === "structural" ? "缺锚点" : `${nodeHazards.length}隐患`}
                </span>
              )}
              {layer === "thermal" && sum && sum.thermalState !== "normal" && (
                <span
                  className={styles.vAlertPill}
                  data-tone={sum.thermalState === "warm" ? "warn" : "bad"}
                >
                  {cyberwareRules.THERMAL_STATE_LABELS[sum.thermalState]}
                </span>
              )}
              {layer === "armor" && sum && sum.armorTier !== "none" && (
                <span className={styles.vAlertPill} data-tone="cyan">
                  护甲:{sum.armorTier}
                </span>
              )}
              <span
                className={styles.vMountCount}
                data-filled={items.length > 0 ? "true" : undefined}
              >
                {items.length}/{mountsTotal}
              </span>
            </button>
          </div>
        </div>

        {children.length > 0 && (
          <ul className={styles.vChildren}>
            {children.map((child, idx) =>
              renderAnatomyBranch(child, depth + 1, idx === children.length - 1),
            )}
          </ul>
        )}
      </li>
    );
  };

  /** 像素级精准 SVG 战术引线（由 ResizeObserver 实时锁定卡片内沿与人体光点中心） */
  const renderLeaderLines = () => {
    if (boardSize.w <= 0 || boardSize.h <= 0 || lines.length === 0) return null;
    return (
      <svg className={styles.leaderSvg} viewBox={`0 0 ${boardSize.w} ${boardSize.h}`} aria-hidden>
        {lines.map((line) => {
          const isActive = holoFocusId === line.id;
          const sum = summaryById.get(line.id);
          const state = nodeStateOf(layer, sum);
          const elbowX = line.side === "left" ? line.x1 + 14 : line.x1 - 14;
          const stroke = isActive
            ? "#fcee0a"
            : state === "bad"
              ? "rgba(255, 0, 60, 0.72)"
              : state === "warn"
                ? "rgba(255, 76, 98, 0.65)"
                : state === "chrome"
                  ? "rgba(94, 246, 255, 0.48)"
                  : "rgba(148, 168, 188, 0.24)";
          return (
            <polyline
              key={line.id}
              points={`${line.x1},${line.y1} ${elbowX},${line.y1} ${line.x2},${line.y2}`}
              fill="none"
              stroke={stroke}
              strokeWidth={isActive ? 2 : 1.1}
              strokeDasharray={state === "organic" && !isActive ? "4 3" : undefined}
            />
          );
        })}
      </svg>
    );
  };

  const renderWingCard = (node: cyberwareRules.BodyNode, side: "left" | "right") => {
    const spec = NODE_SPECS[node.id] ?? {
      short: node.label,
      side,
      order: 99,
      bodyX: 50,
      bodyY: 50,
      fallbackSlot: "skeleton" as CyberSlot,
    };
    const items = itemsByNode.get(node.id) ?? [];
    const mountsTotal = Object.keys(node.mounts).length;
    const sum = summaryById.get(node.id);
    const hasOff = items.some((x) => !x.inst.online);
    const state = nodeStateOf(layer, sum);
    const selected = tab === "node" && activeNode?.id === node.id;
    const primary = items[0];
    const primaryName = primary
      ? (primary.info?.name ?? primary.arch?.name ?? primary.inst.modelId)
      : null;

    const subText = primaryName
      ? items.length > 1
        ? `${primaryName} +${items.length - 1}`
        : primaryName
      : `原生 · ${mountsTotal} 挂点`;

    return (
      <button
        key={node.id}
        type="button"
        className={styles.nodeCard}
        data-wing-node={node.id}
        data-side={side}
        data-state={state}
        data-selected={selected ? "true" : undefined}
        aria-label={`${node.label}，已装 ${items.length} 件，共 ${mountsTotal} 挂点`}
        onMouseEnter={() => setHoveredNodeId(node.id)}
        onMouseLeave={() => setHoveredNodeId(null)}
        onClick={() => selectNode(node.id)}
      >
        {primary ? (
          <CyberItemCell
            id={primary.inst.modelId}
            name={primaryName ?? node.label}
            slot={primary.info?.slot ?? spec.fallbackSlot}
            rarity={primary.info?.rarity ?? undefined}
            iconic={primary.info?.iconic}
            broken={primary.inst.integrity === "disabled" || primary.inst.integrity === "destroyed"}
            on={primary.inst.online}
            size={34}
          />
        ) : (
          <span className={styles.nodeIconBox} aria-hidden>
            <span
              className={styles.nodeSlotGlyph}
              style={{
                maskImage: cssUrl(CYBER_SLOT_ICON[spec.fallbackSlot]),
                WebkitMaskImage: cssUrl(CYBER_SLOT_ICON[spec.fallbackSlot]),
              }}
            />
          </span>
        )}
        <span className={styles.nodeCardBody}>
          <span className={styles.nodeCardTop}>
            <span className={styles.nodeCardName}>{spec.short}</span>
            <span className={styles.nodeCardCount}>
              {sum && sum.hazardCount > 0
                ? "⚠"
                : hasOff
                  ? "休眠"
                  : `${items.length}/${mountsTotal}`}
            </span>
          </span>
          <span className={styles.nodeCardSub}>{subText}</span>
        </span>
      </button>
    );
  };

  const renderItemCard = ({ inst, node, mount, info, arch }: FlatItem, showNodeLink: boolean) => {
    const name = info?.name ?? arch?.name ?? inst.modelId;
    const damaged = inst.integrity === "disabled" || inst.integrity === "destroyed";
    const revealedDefects = inst.defects.filter((d) => d.revealed);
    const drive = info?.activeDrive ?? arch?.activeDrive ?? null;
    const isCyberdeck =
      inst.archetypeId === "cyberdeck_core" ||
      inst.archetypeId === "cyberdeck_military" ||
      info?.category === "cyberdeck" ||
      false;
    const expanded = expandedCardId === inst.instanceId;
    const desc = info?.ability ?? arch?.summary ?? "";

    return (
      <li
        key={inst.instanceId}
        className={styles.itemCard}
        data-rarity={info?.rarity}
        data-iconic={info?.iconic ? "true" : undefined}
        data-offline={!inst.online && !damaged ? "true" : undefined}
        data-damaged={damaged ? "true" : undefined}
        onMouseEnter={() => setHoveredNodeId(node.id)}
        onMouseLeave={() => setHoveredNodeId(null)}
      >
        <CellFrame />
        <div className={styles.itemInner}>
          <div className={styles.itemTop}>
            <CyberItemCell
              id={inst.modelId}
              name={name}
              slot={info?.slot}
              rarity={info?.rarity ?? undefined}
              iconic={info?.iconic}
              broken={damaged}
              on={inst.online && !damaged}
              size={42}
            />
            <div className={styles.itemHeadMeta}>
              <div className={styles.itemNameRow}>
                <span className={styles.itemName} title={name}>
                  {name}
                </span>
                <span
                  className={styles.statusBadge}
                  data-tone={damaged ? "bad" : inst.online ? undefined : "warn"}
                >
                  {damaged
                    ? cyberwareRules.INTEGRITY_STATE_LABELS[inst.integrity]
                    : inst.online
                      ? "在线"
                      : "休眠"}
                </span>
              </div>
              <div className={styles.itemMetaLine}>
                {showNodeLink ? (
                  <button
                    type="button"
                    className={styles.locLink}
                    onClick={() => selectNode(node.id)}
                  >
                    {NODE_SPECS[node.id]?.short ?? node.label} · {mount.label}
                  </button>
                ) : (
                  <span>
                    {mount.label} · {cyberwareRules.MOUNT_KIND_LABELS[mount.kind]}
                  </span>
                )}
                {info?.gradeLabel && <span>{info.gradeLabel}</span>}
                {inst.powerDraw > 0 && <span className={styles.powTag}>⚡{inst.powerDraw}</span>}
              </div>
            </div>
          </div>

          {desc && (
            <button
              type="button"
              className={styles.itemDescBtn}
              data-expanded={expanded ? "true" : undefined}
              onClick={() => setExpandedCardId(expanded ? null : inst.instanceId)}
              title="点击展开/收起完整说明"
            >
              {desc}
            </button>
          )}

          {revealedDefects.map((d) => (
            <div key={d.id} className={styles.defectNote}>
              暗伤：{d.description}
            </div>
          ))}

          <div className={styles.itemActions}>
            {inst.powerDraw > 0 && !damaged && onRigConfig && (
              <button
                type="button"
                className={styles.actBtn}
                data-tone={inst.online ? undefined : "warn"}
                disabled={busy || working}
                onClick={() =>
                  void runTask(
                    () =>
                      onRigConfig({
                        type: "cyberwareRigConfig",
                        action: "toggleOnline",
                        instanceId: inst.instanceId,
                        online: !inst.online,
                      }),
                    inst.online
                      ? `已将「${name}」切换为离线休眠（释放 ⚡${inst.powerDraw}）`
                      : `已将「${name}」切换为在线运行${
                          telemetry.power.onlineDraw + inst.powerDraw > telemetry.power.maxPower
                            ? "（供电满载时已自动休眠其他低优先级件）"
                            : ""
                        }`,
                  )
                }
              >
                {inst.online ? "休眠省电" : "开机运行"}
              </button>
            )}

            {drive && inst.online && !damaged && onActionDraft && (
              <button
                type="button"
                className={styles.actBtn}
                data-tone="cyan"
                onClick={() =>
                  onActionDraft(
                    drive === "berserk"
                      ? `启动${name}进入狂暴状态，阻断痛觉以近身爆发强冲压制目标。`
                      : `启动${name}进入神经加速时间，抢占先手观察局势并采取行动。`,
                  )
                }
              >
                {drive === "berserk" ? "启动狂暴" : "开启加速"}
              </button>
            )}

            {isCyberdeck && inst.online && !damaged && onOpenDeck && (
              <button type="button" className={styles.actBtn} data-tone="cyan" onClick={onOpenDeck}>
                管理快速破解
              </button>
            )}

            {inst.integrity === "disabled" && onRigConfig && (
              <button
                type="button"
                className={styles.actBtn}
                data-tone="warn"
                disabled={busy || working}
                onClick={() =>
                  void runTask(
                    () =>
                      onRigConfig({
                        type: "cyberwareRigConfig",
                        action: "juryRig",
                        instanceId: inst.instanceId,
                      }),
                    `已对「${name}」执行战地土法急救强启`,
                  )
                }
              >
                战地土法强启
              </button>
            )}

            {mount.operation === "modular" && onRigRemove && (
              <button
                type="button"
                className={styles.actBtn}
                disabled={busy || working}
                onClick={() =>
                  void runTask(
                    () =>
                      onRigRemove({
                        type: "cyberwareRigRemove",
                        instanceId: inst.instanceId,
                        disposition: "keep",
                      }),
                    `已将「${name}」快拆收入「自带零件」`,
                  )
                }
              >
                快拆入包
              </button>
            )}
          </div>
        </div>
      </li>
    );
  };

  return (
    <div className={styles.root}>
      {/* 顶部供电与模式条 */}
      <header className={styles.topBar} data-tone={topTone}>
        <CellFrame />
        <div className={styles.powerGroup}>
          <span className={styles.kickerPair}>
            <span className={styles.kicker}>{"CHASSIS //"}</span>
            <span className={styles.chassisName}>
              {cyberwareRules.CHASSIS_TYPE_LABELS[rig.chassisType]}
            </span>
          </span>

          <div className={styles.powerMeter} title="供电额度：超限不拦手术，超出项休眠">
            <span className={styles.kicker}>POWER</span>
            <span className={styles.powerTrack} aria-hidden>
              {Array.from({ length: Math.max(6, telemetry.power.maxPower) }, (_, i) => i + 1).map(
                (slotNum) => (
                  <span
                    key={`pip-${slotNum}`}
                    className={styles.powerPip}
                    data-on={slotNum <= telemetry.power.onlineDraw}
                    data-warn={
                      telemetry.power.offlineCount > 0 && slotNum <= telemetry.power.onlineDraw
                        ? "true"
                        : undefined
                    }
                  />
                ),
              )}
            </span>
            <span
              className={styles.powerVal}
              data-warn={telemetry.power.offlineCount > 0 ? "true" : undefined}
            >
              {telemetry.power.onlineDraw}
              <span className={styles.powerCap}>/{telemetry.power.maxPower}</span>
            </span>
          </div>

          {offlineCount > 0 && (
            <button
              type="button"
              className={styles.offlineJump}
              onClick={() => {
                setTab("all");
                setItemFilter("offline");
              }}
            >
              <span>⚡ {offlineCount} 件休眠</span>
              <span>管理 →</span>
            </button>
          )}
        </div>

        <div className={styles.topActions}>
          {onRigConfig && (
            <div className={styles.segGroup}>
              {rig.profiles.map((prof) => (
                <button
                  key={prof.id}
                  type="button"
                  className={styles.segBtn}
                  data-active={rig.activeProfileId === prof.id}
                  disabled={busy || working}
                  onClick={() =>
                    void runTask(
                      () =>
                        onRigConfig({
                          type: "cyberwareRigConfig",
                          action: "switchProfile",
                          profileId: prof.id,
                        }),
                      `已切换配电方案：${prof.name}`,
                    )
                  }
                >
                  {prof.name}
                </button>
              ))}
            </div>
          )}

          {onRigConfig && (
            <button
              type="button"
              className={styles.tacBtn}
              data-tone={rig.networkMode === "air_gapped" ? "warn" : undefined}
              data-active={rig.networkMode === "air_gapped"}
              disabled={busy || working}
              onClick={() =>
                void runTask(
                  () =>
                    onRigConfig({
                      type: "cyberwareRigConfig",
                      action: "setNetworkMode",
                      mode: rig.networkMode === "air_gapped" ? "connected" : "air_gapped",
                    }),
                  rig.networkMode === "air_gapped"
                    ? "已恢复常规联网模式"
                    : "已开启物理断网（免疫远程黑入，断开智能武器联动）",
                )
              }
            >
              {rig.networkMode === "air_gapped" ? "已物理断网" : "物理断网"}
            </button>
          )}

          {onRigConfig && hotZones.length > 0 && (
            <button
              type="button"
              className={styles.tacBtn}
              data-tone="warn"
              disabled={busy || working || rig.coolantCharges <= 0}
              onClick={() =>
                void runTask(
                  () =>
                    onRigConfig({
                      type: "cyberwareRigConfig",
                      action: "useCoolant",
                      zone: hotZones[0] ?? "core",
                    }),
                  "已喷洒冷却液降低局部过热",
                )
              }
            >
              冷却液 ({rig.coolantCharges})
            </button>
          )}

          <button
            type="button"
            className={styles.tacBtn}
            data-active={showBriefing}
            onClick={() => setShowBriefing((v) => !v)}
          >
            {showBriefing ? "收起简报" : "AI 简报"}
          </button>

          <Button small primary={Boolean(view.ripperdoc)} onClick={() => openClinic()}>
            {view.ripperdoc ? `${view.ripperdoc.name} · 手术台` : "需在诊所手术"}
          </Button>
        </div>
      </header>

      {/* 操作即时反馈条 */}
      {notice && (
        <div className={styles.noticeBar} data-tone={notice.tone} role="status">
          <span>{notice.text}</span>
          <button
            type="button"
            className={styles.noticeClose}
            aria-label="关闭提示"
            onClick={() => setNotice(null)}
          >
            ×
          </button>
        </div>
      )}

      {/* 可折叠 AI 工况简报透视窗 */}
      {showBriefing && (
        <section className={styles.briefingDrawer} aria-label="AI 躯体工况简报">
          <CellFrame />
          <div className={styles.briefingHead}>
            <span className={styles.briefingTitle}>
              <span className={styles.kicker}>{"PROJECTOR //"}</span>
              <span>《躯体工况简报》AI 裁判唯一事实投影</span>
            </span>
            <button type="button" className={styles.tacBtn} onClick={() => setShowBriefing(false)}>
              关闭
            </button>
          </div>
          <pre className={styles.briefingPre}>{briefing}</pre>
        </section>
      )}

      {/* 主双栏：左 2077 双翼全解剖映射台 + 右实时挂点检视台 */}
      <div className={styles.split}>
        <section className={styles.mapPane} data-layer={layer} aria-label="全身解剖挂点映射图">
          <CellFrame />
          <span className={styles.mapGrid} aria-hidden />

          <div className={styles.mapHead}>
            <div className={styles.mapHeadLeft}>
              <span className={styles.kicker}>
                {mapView === "tree" ? "BODY-TREE //" : "BODY-RIG //"}
              </span>
              <span className={styles.mapFocusLabel}>
                {holoFocusNode ? holoFocusNode.label : "全身解剖拓扑树"}
              </span>
            </div>
            <div className={styles.headRightControls}>
              <div className={styles.layerTabs} role="tablist" aria-label="主视图模式">
                <button
                  type="button"
                  role="tab"
                  aria-selected={mapView === "tree"}
                  className={styles.layerTab}
                  data-active={mapView === "tree"}
                  onClick={() => setMapView("tree")}
                >
                  树状图
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mapView === "holo"}
                  className={styles.layerTab}
                  data-active={mapView === "holo"}
                  onClick={() => setMapView("holo")}
                >
                  全息人像
                </button>
              </div>
              <div className={styles.layerTabs} role="tablist" aria-label="扫描图层">
                {(
                  [
                    ["tissue", "解剖"],
                    ["thermal", "热力"],
                    ["armor", "护甲"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={layer === key}
                    className={styles.layerTab}
                    data-active={layer === key}
                    onClick={() => setLayer(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {mapView === "tree" ? (
            <div className={styles.vTreeWrap}>
              {treeRoot && (
                <ul className={styles.vTreeRoot}>{renderAnatomyBranch(treeRoot, 0, true)}</ul>
              )}
            </div>
          ) : (
            <div ref={boardRef} className={styles.anatomyBoard}>
              {renderLeaderLines()}

              {/* 左翼解剖节点卡 */}
              <div className={styles.wingCol}>
                {leftNodes.map((node) => renderWingCard(node, "left"))}
              </div>

              {/* 中央 2077 全息人体扫描图 */}
              <div className={styles.holoCenter}>
                <div
                  className={styles.holoFrame}
                  style={{ aspectRatio: `${CYBER_BODY_FRAME.width} / ${CYBER_BODY_FRAME.height}` }}
                >
                  {BODY_BASE_ASSETS.map((asset) => (
                    <Asset
                      key={asset}
                      id={asset}
                      alt=""
                      className={styles.holoBase}
                      data-active={holoVisual.base === asset || undefined}
                    />
                  ))}

                  {activeDetail && layer === "tissue" && (
                    <span
                      className={styles.holoDetailWrap}
                      style={{
                        left: `${(activeDetail.left / CYBER_BODY_FRAME.width) * 100}%`,
                        top: `${(activeDetail.top / CYBER_BODY_FRAME.height) * 100}%`,
                        width: `${(activeDetail.width / CYBER_BODY_FRAME.width) * 100}%`,
                        height: `${(activeDetail.height / CYBER_BODY_FRAME.height) * 100}%`,
                      }}
                    >
                      <span className={styles.holoDetailClip} data-clip={holoVisual.clip}>
                        <Asset id={activeDetail.id} alt="" className={styles.holoDetail} />
                      </span>
                    </span>
                  )}

                  {Object.values(rig.nodes).map((node) => {
                    const spec = NODE_SPECS[node.id];
                    if (!spec) return null;
                    const sum = summaryById.get(node.id);
                    const state = nodeStateOf(layer, sum);
                    const isActive = holoFocusId === node.id;
                    return (
                      <button
                        key={node.id}
                        type="button"
                        className={styles.bodyAnchor}
                        data-anchor-node={node.id}
                        style={{ left: `${spec.bodyX}%`, top: `${spec.bodyY}%` }}
                        data-state={state}
                        data-active={isActive ? "true" : undefined}
                        title={`${node.label}（${sum?.tissueLabel ?? ""}）`}
                        aria-label={`定位 ${node.label}`}
                        onMouseEnter={() => setHoveredNodeId(node.id)}
                        onMouseLeave={() => setHoveredNodeId(null)}
                        onClick={() => selectNode(node.id)}
                      >
                        <i aria-hidden />
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 右翼解剖节点卡 */}
              <div className={styles.wingCol}>
                {rightNodes.map((node) => renderWingCard(node, "right"))}
              </div>
            </div>
          )}

          <footer className={styles.mapFoot}>
            <span>
              <strong>{Object.keys(rig.nodes).length}</strong> 解剖节点 · 已装{" "}
              <strong>{allItems.length}</strong> 件 · 共 <strong>{totalMountCount}</strong> 处挂点
            </span>
            <span>
              在线 <strong>{onlineCount}</strong>/{allItems.length}
            </span>
          </footer>
        </section>

        {/* 右侧检视台：选中部位全部挂点 / 全身列表 / 隐患诊断 */}
        <section className={styles.workPane} aria-label="部位挂点与工况检视">
          <CellFrame />

          <nav className={styles.workTabs} aria-label="检视台切换">
            <div className={styles.tabRow}>
              <button
                type="button"
                className={styles.workTab}
                aria-pressed={tab === "node"}
                onClick={() => setTab("node")}
              >
                <span>
                  {activeNode ? (NODE_SPECS[activeNode.id]?.short ?? activeNode.label) : "部位"}挂点
                </span>
                <span className={styles.tabBadge}>
                  {activeNodeItems.length}/{activeNode ? Object.keys(activeNode.mounts).length : 0}
                </span>
              </button>

              <button
                type="button"
                className={styles.workTab}
                aria-pressed={tab === "all"}
                onClick={() => setTab("all")}
              >
                <span>全身已装</span>
                <span className={styles.tabBadge}>{allItems.length}</span>
              </button>

              <button
                type="button"
                className={styles.workTab}
                aria-pressed={tab === "hazards"}
                onClick={() => setTab("hazards")}
              >
                <span>隐患</span>
                <span
                  className={styles.tabBadge}
                  data-tone={
                    hasCriticalHazard ? "bad" : telemetry.hazards.length > 0 ? "warn" : undefined
                  }
                >
                  {telemetry.hazards.length}
                </span>
              </button>

              {view.cyberwareParts.length > 0 && (
                <button
                  type="button"
                  className={styles.workTab}
                  aria-pressed={tab === "parts"}
                  onClick={() => setTab("parts")}
                >
                  <span>自带零件</span>
                  <span className={styles.tabBadge}>{view.cyberwareParts.length}</span>
                </button>
              )}
            </div>
          </nav>

          <div className={styles.workScroll}>
            {/* Tab 1: 当前部位的完整挂点详情 */}
            {tab === "node" && activeNode && (
              <>
                <div className={styles.nodeBanner}>
                  <div className={styles.nodeTitleWrap}>
                    <span className={styles.nodeTitle}>{activeNode.label}</span>
                    <span
                      className={styles.statusBadge}
                      data-tone={activeNode.tissueState === "amputated" ? "bad" : undefined}
                    >
                      {cyberwareRules.TISSUE_STATE_LABELS[activeNode.tissueState]}
                    </span>
                    {activeNode.hasOsseointegrationBase && (
                      <span className={styles.statusBadge}>骨整合</span>
                    )}
                  </div>
                  {activeSummary && (
                    <div className={styles.nodeStats}>
                      <span>
                        热区:{cyberwareRules.THERMAL_STATE_LABELS[activeSummary.thermalState]}
                      </span>
                      {activeSummary.armorTier !== "none" && (
                        <span>护甲:{activeSummary.armorTier}</span>
                      )}
                    </div>
                  )}
                </div>

                {activeNodeHazards.map((h) => (
                  <div key={h.id} className={styles.nodeHazardNote}>
                    <div>
                      <strong>{h.title}</strong>
                      <span>{h.rulingHint ?? h.detail}</span>
                    </div>
                    {h.kind === "structural" && (
                      <button
                        type="button"
                        className={styles.actBtn}
                        data-tone="warn"
                        onClick={() =>
                          openClinic({
                            nodeId: h.nodeId,
                            mountId: h.nodeId === "pelvis" ? "pelvic_skeleton" : "shoulder_anchor",
                          })
                        }
                      >
                        补装
                      </button>
                    )}
                  </div>
                ))}

                {/* 嵌套挂载树：顶层挂点 -> 已装义体卡 -> 派生子挂点（↳） / 可用空挂点 */}
                {(() => {
                  const allMounts = Object.values(activeNode.mounts);
                  const rootMounts = allMounts.filter((m) => !m.spawnedByItemId);
                  const hasStructuralWarning = activeNodeHazards.some(
                    (h) => h.kind === "structural",
                  );

                  const renderMountEmptyRow = (mount: cyberwareRules.MountPoint) => {
                    const used = mount.installedItemIds.reduce(
                      (sum, id) => sum + (rig.items[id]?.volumeCost ?? 1),
                      0,
                    );
                    const isFull =
                      mount.kind === "exclusive" || mount.kind === "layer"
                        ? mount.installedItemIds.length > 0
                        : used >= mount.capacity;
                    if (isFull) return null;
                    const capNote =
                      mount.kind === "bay" || mount.kind === "aux"
                        ? `容积 ${used}/${mount.capacity}`
                        : cyberwareRules.MOUNT_KIND_LABELS[mount.kind];
                    const missingAnchor =
                      hasStructuralWarning &&
                      (mount.id === "shoulder_anchor" || mount.id === "pelvic_skeleton");
                    return (
                      <button
                        key={`empty-${mount.id}`}
                        type="button"
                        className={styles.emptyMountRow}
                        data-missing-anchor={missingAnchor ? "true" : undefined}
                        onClick={() =>
                          openClinic({
                            category: clinicCategoryForMount(activeNode.id, mount.id),
                            nodeId: activeNode.id,
                            mountId: mount.id,
                          })
                        }
                      >
                        <span className={styles.emptyMountLeft}>
                          <span className={styles.emptyMountPlus}>+</span>
                          <span>
                            {mount.label}
                            {missingAnchor ? "（缺力学锚点）" : ""}
                          </span>
                        </span>
                        <span className={styles.emptyMountMeta}>
                          {cyberwareRules.MOUNT_OPERATION_LABELS[mount.operation]} · {capNote}
                        </span>
                      </button>
                    );
                  };

                  return (
                    <ul className={styles.mountTree}>
                      {rootMounts.map((mount) => {
                        const mounted = mount.installedItemIds
                          .map((id) => activeNodeItems.find((e) => e.inst.instanceId === id))
                          .filter((e): e is FlatItem => Boolean(e));
                        return (
                          <li key={mount.id} className={styles.mountTreeBranch}>
                            {mounted.map((entry) => {
                              const spawnedMounts = allMounts.filter(
                                (m) => m.spawnedByItemId === entry.inst.instanceId,
                              );
                              return (
                                <div key={entry.inst.instanceId}>
                                  <ul className={styles.cardList}>
                                    {renderItemCard(entry, false)}
                                  </ul>
                                  {spawnedMounts.length > 0 && (
                                    <div className={styles.spawnedSubTree}>
                                      <span className={styles.spawnedLabel}>
                                        ↳ 派生子挂点（随本件共存）
                                      </span>
                                      {spawnedMounts.map((sub) => {
                                        const subItems = sub.installedItemIds
                                          .map((id) =>
                                            activeNodeItems.find((e) => e.inst.instanceId === id),
                                          )
                                          .filter((e): e is FlatItem => Boolean(e));
                                        return (
                                          <div key={sub.id} className={styles.mountTreeBranch}>
                                            {subItems.length > 0 && (
                                              <ul className={styles.cardList}>
                                                {subItems.map((si) => renderItemCard(si, false))}
                                              </ul>
                                            )}
                                            {renderMountEmptyRow(sub)}
                                          </div>
                                        );
                                      })}
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                            {renderMountEmptyRow(mount)}
                          </li>
                        );
                      })}
                    </ul>
                  );
                })()}
              </>
            )}

            {/* Tab 2: 全身已装列表 */}
            {tab === "all" && (
              <>
                <div className={styles.chipRow}>
                  <button
                    type="button"
                    className={styles.chip}
                    aria-pressed={itemFilter === "all"}
                    onClick={() => setItemFilter("all")}
                  >
                    全部 {allItems.length}
                  </button>
                  <button
                    type="button"
                    className={styles.chip}
                    aria-pressed={itemFilter === "online"}
                    onClick={() => setItemFilter("online")}
                  >
                    在线 {onlineCount}
                  </button>
                  {offlineCount > 0 && (
                    <button
                      type="button"
                      className={styles.chip}
                      data-tone="warn"
                      aria-pressed={itemFilter === "offline"}
                      onClick={() => setItemFilter("offline")}
                    >
                      休眠 {offlineCount}
                    </button>
                  )}
                  {issueCount > 0 && (
                    <button
                      type="button"
                      className={styles.chip}
                      data-tone="warn"
                      aria-pressed={itemFilter === "issue"}
                      onClick={() => setItemFilter("issue")}
                    >
                      异常 {issueCount}
                    </button>
                  )}
                </div>

                {filteredItems.length === 0 ? (
                  <div className={styles.emptyState}>当前筛选下没有义体组件。</div>
                ) : (
                  <ul className={styles.cardList}>
                    {filteredItems.map((entry) => renderItemCard(entry, true))}
                  </ul>
                )}
              </>
            )}

            {/* Tab 3: 实时隐患诊断 */}
            {tab === "hazards" &&
              (telemetry.hazards.length === 0 ? (
                <div className={styles.emptyState}>
                  全躯体力学锚点、供电与热区状态正常，无派生隐患。
                </div>
              ) : (
                <div className={styles.hazardList}>
                  {telemetry.hazards.map((h) => {
                    const targetNodeId = h.nodeId;
                    const targetNode = targetNodeId ? rig.nodes[targetNodeId] : undefined;
                    return (
                      <div
                        key={h.id}
                        className={styles.hazardCard}
                        data-critical={h.severity === "critical" ? "true" : undefined}
                      >
                        <div className={styles.hazardHead}>
                          <span className={styles.hazardTitle}>{h.title}</span>
                          <span
                            className={styles.statusBadge}
                            data-tone={h.severity === "critical" ? "bad" : "warn"}
                          >
                            {h.severity === "critical" ? "危急" : "警示"}
                          </span>
                        </div>
                        <p className={styles.hazardBody}>{h.rulingHint ?? h.detail}</p>
                        <div className={styles.itemActions}>
                          {targetNodeId && targetNode && (
                            <button
                              type="button"
                              className={styles.actBtn}
                              data-tone="cyan"
                              onMouseEnter={() => setHoveredNodeId(targetNodeId)}
                              onMouseLeave={() => setHoveredNodeId(null)}
                              onClick={() => selectNode(targetNodeId)}
                            >
                              定位 {NODE_SPECS[targetNodeId]?.short ?? targetNode.label}
                            </button>
                          )}
                          {h.kind === "power" && (
                            <button
                              type="button"
                              className={styles.actBtn}
                              data-tone="warn"
                              onClick={() => {
                                setTab("all");
                                setItemFilter("offline");
                              }}
                            >
                              管理休眠义体
                            </button>
                          )}
                          {h.kind === "structural" && (
                            <button
                              type="button"
                              className={styles.actBtn}
                              data-tone="warn"
                              onClick={() =>
                                openClinic({
                                  nodeId: h.nodeId,
                                  mountId:
                                    h.nodeId === "pelvis" ? "pelvic_skeleton" : "shoulder_anchor",
                                })
                              }
                            >
                              去诊所补装锚点
                            </button>
                          )}
                          {h.kind === "heat" && onRigConfig && rig.coolantCharges > 0 && (
                            <button
                              type="button"
                              className={styles.actBtn}
                              data-tone="cyan"
                              disabled={busy || working}
                              onClick={() =>
                                void runTask(
                                  () =>
                                    onRigConfig({
                                      type: "cyberwareRigConfig",
                                      action: "useCoolant",
                                      zone: hotZones[0] ?? "core",
                                    }),
                                  "已喷洒冷却液降温",
                                )
                              }
                            >
                              立即喷洒冷却液 ({rig.coolantCharges})
                            </button>
                          )}
                          {h.kind === "defect" && (
                            <button
                              type="button"
                              className={styles.actBtn}
                              data-tone="warn"
                              onClick={() => openClinic({ category: "installed" })}
                            >
                              诊所排雷修复
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ))}

            {/* Tab 4: 自带零件库（支持机械快拆免手术就地装回，或去诊所仅付手术费安装） */}
            {tab === "parts" &&
              (view.cyberwareParts.length === 0 ? (
                <div className={styles.emptyState}>
                  当前没有随身自带的义体零件。快拆或无菌拆下保留的义体会存放在这里。
                </div>
              ) : (
                <ul className={styles.cardList}>
                  {view.cyberwareParts.map((part) => {
                    const arch = part.archetypeId
                      ? cyberwareRules.archetypeOf(part.archetypeId)
                      : undefined;
                    const candidateNodeId =
                      arch?.allowedNodes.find(
                        (nid) => nid !== "*" && Boolean(rig.nodes[nid]?.mounts[arch.mountId]),
                      ) ??
                      Object.values(rig.nodes).find((n) =>
                        arch ? Boolean(n.mounts[arch.mountId]) : false,
                      )?.id;
                    const targetNode = candidateNodeId ? rig.nodes[candidateNodeId] : undefined;
                    const targetMount =
                      targetNode && arch ? targetNode.mounts[arch.mountId] : undefined;
                    const isModular =
                      targetMount?.operation === "modular" || arch?.surgeryTier === "modular";
                    return (
                      <li key={part.id} className={styles.itemCard}>
                        <CellFrame />
                        <div className={styles.itemInner}>
                          <div className={styles.itemTop}>
                            <CyberItemCell
                              id={part.model}
                              name={part.name}
                              rarity={part.rarity ?? undefined}
                              broken={part.condition !== "intact"}
                              size={40}
                            />
                            <div className={styles.itemHeadMeta}>
                              <div className={styles.itemNameRow}>
                                <span className={styles.itemName}>{part.name}</span>
                                <span
                                  className={styles.statusBadge}
                                  data-tone={part.condition !== "intact" ? "bad" : undefined}
                                >
                                  {part.condition === "intact" ? "完好零件" : "已损毁"}
                                </span>
                              </div>
                              <div className={styles.itemMetaLine}>
                                {targetNode && targetMount && (
                                  <span>
                                    适配：{NODE_SPECS[targetNode.id]?.short ?? targetNode.label} ·{" "}
                                    {targetMount.label}
                                  </span>
                                )}
                                {part.gradeLabel && <span>{part.gradeLabel}</span>}
                                {part.powerDraw > 0 && (
                                  <span className={styles.powTag}>⚡{part.powerDraw}</span>
                                )}
                              </div>
                            </div>
                          </div>
                          {part.ability && <p className={styles.hazardBody}>{part.ability}</p>}
                          <div className={styles.itemActions}>
                            {isModular &&
                              part.condition === "intact" &&
                              candidateNodeId &&
                              onRigInstall && (
                                <button
                                  type="button"
                                  className={styles.actBtn}
                                  data-tone="cyan"
                                  disabled={busy || working}
                                  onClick={() =>
                                    void runTask(
                                      () =>
                                        onRigInstall({
                                          type: "cyberwareRigInstall",
                                          part: part.id,
                                          modelId: part.model,
                                          nodeId: candidateNodeId,
                                          mountId: arch?.mountId,
                                          disposition: "keep",
                                        }),
                                      `已将「${part.name}」免手术快装至${
                                        NODE_SPECS[candidateNodeId]?.short ?? candidateNodeId
                                      }`,
                                    )
                                  }
                                >
                                  免手术快装
                                </button>
                              )}
                            {!isModular &&
                              part.condition === "intact" &&
                              candidateNodeId &&
                              view.ripperdoc &&
                              onRigInstall && (
                                <button
                                  type="button"
                                  className={styles.actBtn}
                                  data-tone="cyan"
                                  disabled={busy || working}
                                  onClick={() =>
                                    void runTask(
                                      () =>
                                        onRigInstall({
                                          type: "cyberwareRigInstall",
                                          doc: view.ripperdoc?.id,
                                          part: part.id,
                                          modelId: part.model,
                                          nodeId: candidateNodeId,
                                          mountId: arch?.mountId,
                                          disposition: "keep",
                                        }),
                                      `已由${view.ripperdoc?.name}将自带「${part.name}」装回身体`,
                                    )
                                  }
                                >
                                  在 {view.ripperdoc.name} 诊所装回
                                </button>
                              )}
                            {!isModular && !view.ripperdoc && (
                              <span className={styles.emptyMountMeta}>外科件须在义体诊所装回</span>
                            )}
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ))}
          </div>
        </section>
      </div>
    </div>
  );
}
