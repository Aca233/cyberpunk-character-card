import { cyberwareRules } from "@cp/core";
import type { CSSProperties, ReactNode } from "react";
import type { AssetId } from "../../assets";
import { Asset, cssUrl, NineSlice } from "../../ui/Asset";
import { CellFrame } from "../../ui/FrameBox";
import { ITEM_ELEMENT_META, itemArtOf, itemElementOf } from "./art";
import { CYBER_SLOT_ICON } from "./cyberwareMeta";
import neural from "./neural.module.css";
import type { View } from "./view";

export type CyberSlot = View["cyberware"][number]["slot"];

export const CYBER_LABELS: Readonly<Record<CyberSlot, string>> = cyberwareRules.SLOT_LABELS;

/** 全栈统一 BodyRig 9 大解剖分区（创角、NPC 与义体医生共用同一套挂点拓扑） */
export type BodyRigRegionId =
  | "head_brain"
  | "eyes"
  | "face_sense"
  | "spine"
  | "torso"
  | "arms"
  | "pelvis"
  | "legs"
  | "fbc";

export interface BodyRigRegionDef {
  readonly id: BodyRigRegionId;
  readonly label: string;
  readonly nodeIds: readonly string[];
  readonly defaultCategory: cyberwareRules.CyberwareCategoryId;
  readonly isFbc?: boolean;
}

export const BODY_RIG_REGIONS: readonly BodyRigRegionDef[] = [
  { id: "head_brain", label: "大脑中枢", nodeIds: ["head_brain"], defaultCategory: "cyberdeck" },
  { id: "eyes", label: "义眼", nodeIds: ["left_eye", "right_eye"], defaultCategory: "optics" },
  { id: "face_sense", label: "耳颌面容", nodeIds: ["face_sense"], defaultCategory: "sensory" },
  { id: "spine", label: "脊柱中枢", nodeIds: ["spine"], defaultCategory: "spineDrive" },
  { id: "torso", label: "躯干脏器", nodeIds: ["torso"], defaultCategory: "torso" },
  {
    id: "arms",
    label: "上肢与手掌",
    nodeIds: ["left_arm", "right_arm", "extra_arm_l", "extra_arm_r"],
    defaultCategory: "arms",
  },
  { id: "pelvis", label: "骨盆枢纽", nodeIds: ["pelvis", "tail"], defaultCategory: "lifestyle" },
  {
    id: "legs",
    label: "下肢与足底",
    nodeIds: ["left_leg", "right_leg"],
    defaultCategory: "legDrive",
  },
  { id: "fbc", label: "FBC 底盘", nodeIds: [], defaultCategory: "chassis", isFbc: true },
];

export function regionForNode(nodeId: string): BodyRigRegionId {
  for (const reg of BODY_RIG_REGIONS) {
    if (reg.nodeIds.includes(nodeId)) return reg.id;
  }
  return "torso";
}

export function defaultCategoryForRegion(
  regionId: BodyRigRegionId,
): cyberwareRules.CyberwareCategoryId {
  return BODY_RIG_REGIONS.find((r) => r.id === regionId)?.defaultCategory ?? "torso";
}

export function offerMatchesRegion(
  offer: {
    readonly id: string;
    readonly name: string;
    readonly slot: string;
    readonly category?: cyberwareRules.CyberwareCategoryId | undefined;
    readonly archetypeId?: string | undefined;
    readonly exclusiveGroup?: cyberwareRules.ExclusiveGroup | undefined;
    readonly armor?: boolean | undefined;
    readonly accelerator?: boolean | undefined;
    readonly deckProfile?: string | undefined;
  },
  regionId: BodyRigRegionId,
): boolean {
  const def = BODY_RIG_REGIONS.find((r) => r.id === regionId);
  if (!def) return true;
  const cat =
    offer.category ??
    cyberwareRules.cyberwareCategoryOf({
      id: offer.id,
      name: offer.name,
      slot: offer.slot as cyberwareRules.CyberwareSlot,
      ...(offer.exclusiveGroup ? { exclusiveGroup: offer.exclusiveGroup } : {}),
      ...(offer.armor ? { armor: true } : {}),
      ...(offer.accelerator ? { accelerator: true } : {}),
      ...(offer.deckProfile ? { deckProfile: offer.deckProfile } : {}),
    });
  const isFbcOffer = cat === "chassis" || offer.exclusiveGroup === "fullBorg";
  if (def.isFbc) return isFbcOffer;
  if (isFbcOffer) return false;

  const archId =
    offer.archetypeId ??
    cyberwareRules.resolveArchetypeId({
      id: offer.id,
      name: offer.name,
      slot: offer.slot as cyberwareRules.CyberwareSlot,
      rarity: "common",
      iconic: false,
      price: 0,
      ability: "",
      humanityCost: 0,
      armor: Boolean(offer.armor),
      accelerator: Boolean(offer.accelerator),
      ...(offer.category ? { category: offer.category } : {}),
      ...(offer.exclusiveGroup ? { exclusiveGroup: offer.exclusiveGroup } : {}),
      ...(offer.deckProfile ? { deckProfile: offer.deckProfile } : {}),
    });
  const arch = cyberwareRules.archetypeOf(archId);
  if (arch && !arch.allowedNodes.includes("*")) {
    return arch.allowedNodes.some((nid) => def.nodeIds.includes(nid));
  }
  switch (cat) {
    case "cyberdeck":
    case "neural":
      return regionId === "head_brain";
    case "optics":
      return regionId === "eyes";
    case "sensory":
      return regionId === "face_sense";
    case "spineDrive":
      return regionId === "spine";
    case "arms":
    case "extremities":
      return regionId === "arms";
    case "legDrive":
      return regionId === "legs";
    case "lifestyle":
      return regionId === "pelvis" || regionId === "torso";
    default:
      return regionId === "torso";
  }
}

const MINI_NODE_SHORT: Readonly<Record<string, string>> = {
  head_brain: "大脑中枢",
  left_eye: "左眼",
  right_eye: "右眼",
  face_sense: "耳颌面容",
  spine: "脊柱中枢",
  torso: "躯干脏器",
  left_arm: "左上肢",
  right_arm: "右上肢",
  extra_arm_l: "左副臂",
  extra_arm_r: "右副臂",
  pelvis: "骨盆枢纽",
  left_leg: "左下肢",
  right_leg: "右下肢",
  tail: "机械尾",
};

const MINI_CHILD_ORDER: Readonly<Record<string, number>> = {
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

const MINI_NODE_ICON: Readonly<Record<string, CyberSlot>> = {
  head_brain: "frontalCortex",
  left_eye: "eyes",
  right_eye: "eyes",
  face_sense: "nervous",
  spine: "os",
  torso: "circulatory",
  left_arm: "arms",
  right_arm: "arms",
  extra_arm_l: "arms",
  extra_arm_r: "arms",
  pelvis: "skeleton",
  left_leg: "legs",
  right_leg: "legs",
  tail: "skeleton",
};

/** 一格的底子：原作切角底、金色电路纹、外框和稀有度竖条 */
function CyberCellFace() {
  return (
    <>
      <NineSlice
        id="cyber.cellShape"
        tint="var(--cp-surface-raised)"
        slice={0}
        className={neural.cellSquare}
      />
      <NineSlice
        id="cyber.cellTexture"
        tint="var(--cell-texture)"
        slice={0}
        className={neural.cellSquare}
      />
      <NineSlice
        id="cyber.cellFrame"
        tint="var(--cell-line)"
        slice={0}
        className={neural.cellSquare}
      />
      <NineSlice
        id="cyber.cellRarity"
        tint="var(--cell-strip)"
        slice={0}
        className={neural.cellStrip}
      />
    </>
  );
}

/** 列表/主位/诊所里单件义体的缩略方格 */
export function CyberItemCell({
  id,
  name,
  slot,
  on = false,
  rarity,
  iconic = false,
  broken = false,
  size,
}: {
  readonly id: string;
  readonly name: string;
  readonly slot?: CyberSlot | undefined;
  readonly on?: boolean;
  readonly rarity?: string | undefined;
  readonly iconic?: boolean | undefined;
  readonly broken?: boolean | undefined;
  readonly size?: number | undefined;
}) {
  const art = itemArtOf(id);
  const element = itemElementOf(id);
  const style = size !== undefined ? ({ "--cell": `${size}px` } as CSSProperties) : undefined;
  return (
    <span
      className={neural.cyberCell}
      data-item
      data-on={on || undefined}
      data-broken={broken || undefined}
      data-rarity={rarity}
      data-iconic={iconic || undefined}
      data-element={element}
      style={style}
      aria-hidden
    >
      <CyberCellFace />
      {art ? (
        <Asset id={art as AssetId} alt={name} className={neural.cyberArt} />
      ) : slot ? (
        <span
          aria-hidden
          className={neural.cellFallbackIcon}
          style={{
            maskImage: cssUrl(CYBER_SLOT_ICON[slot]),
            WebkitMaskImage: cssUrl(CYBER_SLOT_ICON[slot]),
          }}
        />
      ) : (
        <span className={neural.cyberCellName}>{name}</span>
      )}
      {element && (
        <span className={neural.cyberElementBadge}>{ITEM_ELEMENT_META[element].badge}</span>
      )}
      {broken && (
        <Asset
          id="cyber.disabled"
          tint="var(--cp-danger)"
          height={14}
          alt="已损坏"
          className={neural.cyberBroken}
        />
      )}
    </span>
  );
}

/** 挂点制 BodyRig 实时供电与隐患预演顶栏（创角页与 NPC 义体编辑共用） */
export function BodyRigPowerBar({
  rig: precomputedRig,
  telemetry: precomputedTelemetry,
  installed = [],
  offers = [],
  extra,
}: {
  readonly rig?: cyberwareRules.BodyRig | undefined;
  readonly telemetry?: ReturnType<typeof cyberwareRules.rigTelemetrySummary> | undefined;
  readonly installed?: ReadonlyArray<{
    readonly id: string;
    readonly slot: CyberSlot;
    readonly armSide?: cyberwareRules.ArmSide | undefined;
    readonly nodeId?: string | undefined;
    readonly mountId?: string | undefined;
  }>;
  readonly offers?: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly slot: string;
    readonly ability?: string | undefined;
    readonly price?: number | undefined;
    readonly humanityCost?: number | undefined;
    readonly grade?: cyberwareRules.CyberwareGrade | undefined;
    readonly archetypeId?: string | undefined;
    readonly powerDraw?: 0 | 1 | 2 | 3 | undefined;
    readonly volumeCost?: number | undefined;
    readonly armor?: boolean | undefined;
    readonly category?: cyberwareRules.CyberwareCategoryId | undefined;
  }>;
  readonly extra?: ReactNode;
}) {
  let rig = precomputedRig;
  let telemetry = precomputedTelemetry;
  if (!rig || !telemetry) {
    const catalog = new Map<string, cyberwareRules.CyberwareDef>();
    for (const o of offers) {
      catalog.set(o.id, {
        id: o.id,
        name: o.name,
        slot: o.slot as cyberwareRules.CyberwareSlot,
        rarity: "common",
        iconic: false,
        accelerator: false,
        price: o.price ?? 0,
        ability: o.ability ?? "",
        humanityCost: o.humanityCost ?? 0,
        ...(o.category ? { category: o.category } : {}),
        ...(o.grade ? { grade: o.grade } : {}),
        ...(o.archetypeId ? { archetypeId: o.archetypeId } : {}),
        ...(o.powerDraw !== undefined ? { powerDraw: o.powerDraw } : {}),
        ...(o.volumeCost !== undefined ? { volumeCost: o.volumeCost } : {}),
        armor: Boolean(o.armor),
      });
    }
    rig = cyberwareRules.buildRigFromInstalled(
      installed.map((c) => ({
        id: c.id,
        slot: c.slot,
        ...(c.armSide ? { armSide: c.armSide } : {}),
        ...(c.nodeId ? { nodeId: c.nodeId } : {}),
        ...(c.mountId ? { mountId: c.mountId } : {}),
      })),
      catalog,
    );
    const models = new Map<string, cyberwareRules.ModelLookup>();
    for (const def of catalog.values()) {
      models.set(def.id, {
        id: def.id,
        name: def.name,
        ability: def.ability,
        grade: cyberwareRules.resolveCyberwareGrade(def),
        archetypeId: cyberwareRules.resolveArchetypeId(def),
        armor: def.armor,
      });
    }
    telemetry = cyberwareRules.rigTelemetrySummary(rig, models);
  }
  const hasCritical = telemetry.hazards.some((h) => h.severity === "critical");
  const tone: "ok" | "warn" | "bad" = hasCritical
    ? "bad"
    : telemetry.hazards.length > 0 || telemetry.power.offlineCount > 0
      ? "warn"
      : "ok";
  const fillPct = Math.min(
    100,
    Math.round((telemetry.power.onlineDraw / Math.max(1, telemetry.power.maxPower)) * 100),
  );
  const firstHazard = telemetry.hazards[0];

  return (
    <section
      className={neural.loadBarShell}
      data-tone={tone}
      aria-label={`义体供电 ${telemetry.power.onlineDraw}/${telemetry.power.maxPower}`}
    >
      <CellFrame />
      <div className={neural.loadBarMain}>
        <div className={neural.loadBarRow}>
          <span className={neural.loadBarLabel}>
            <span className={neural.loadBarCode}>BODY-RIG POWER</span>
            {cyberwareRules.CHASSIS_TYPE_LABELS[rig.chassisType]}
          </span>
          <div
            className={neural.loadTrack}
            role="progressbar"
            aria-valuenow={telemetry.power.onlineDraw}
            aria-valuemin={0}
            aria-valuemax={telemetry.power.maxPower}
          >
            <span className={neural.loadFill} data-tone={tone} style={{ width: `${fillPct}%` }} />
            <span className={neural.loadTicks} aria-hidden />
          </div>
          <span className={neural.loadReadout} data-tone={tone}>
            <span className={neural.loadReadoutVal}>
              {telemetry.power.onlineDraw}
              <span className={neural.loadReadoutCap}>/{telemetry.power.maxPower}</span>
            </span>
            <span className={neural.loadReadoutState}>
              {telemetry.power.offlineCount > 0
                ? `${telemetry.power.offlineCount} 件休眠`
                : "供电充裕"}
            </span>
          </span>
          {firstHazard && (
            <span className={neural.loadReason} data-tone={hasCritical ? "bad" : "warn"}>
              {firstHazard.title}
              {telemetry.hazards.length > 1 ? ` 等 ${telemetry.hazards.length} 项` : ""}
            </span>
          )}
        </div>
      </div>
      {extra && <div className={neural.loadBarExtra}>{extra}</div>}
    </section>
  );
}

/**
 * 创角与 NPC 装备台共用的 BodyRig 迷你纵向解剖树（精确单节点选择）：
 * - 直接反映角色实时 BodyRig 树结构、左右独立节点、动态派生附肢/子挂点与力学隐患；
 * - 点击任意解剖节点（如左上肢/右上肢/左眼/右眼/左副臂/机械尾）即在右侧展开该节点所有挂点槽位。
 */
export function BodyRigMiniTree({
  rig,
  telemetry,
  models,
  activeNodeId,
  onSelectNode,
}: {
  readonly rig: cyberwareRules.BodyRig;
  readonly telemetry: ReturnType<typeof cyberwareRules.rigTelemetrySummary>;
  readonly models: ReadonlyMap<string, cyberwareRules.ModelLookup>;
  readonly activeNodeId: string;
  readonly onSelectNode: (nodeId: string) => void;
}) {
  const allNodes = Object.values(rig.nodes);
  const root = rig.nodes.head_brain ?? allNodes.find((n) => !n.parentNodeId) ?? allNodes[0] ?? null;
  const childrenByParent = new Map<string, cyberwareRules.BodyNode[]>();
  for (const node of allNodes) {
    if (!node.parentNodeId) continue;
    const list = childrenByParent.get(node.parentNodeId) ?? [];
    list.push(node);
    childrenByParent.set(node.parentNodeId, list);
  }
  for (const list of childrenByParent.values()) {
    list.sort(
      (a, b) =>
        (MINI_CHILD_ORDER[a.id] ?? 99) - (MINI_CHILD_ORDER[b.id] ?? 99) ||
        a.label.localeCompare(b.label, "zh-CN"),
    );
  }

  const activePath = new Set<string>();
  if (activeNodeId !== "fbc") {
    let cur: string | undefined = activeNodeId;
    let guard = 0;
    while (cur && guard < 12) {
      activePath.add(cur);
      cur = rig.nodes[cur]?.parentNodeId;
      guard += 1;
    }
  }

  const itemsByNode = new Map<string, cyberwareRules.InstalledItem[]>();
  for (const item of Object.values(rig.items)) {
    const list = itemsByNode.get(item.nodeId) ?? [];
    list.push(item);
    itemsByNode.set(item.nodeId, list);
  }
  const summaryById = new Map(telemetry.nodes.map((n) => [n.id, n]));

  const renderBranch = (
    node: cyberwareRules.BodyNode,
    depth: number,
    isLast: boolean,
  ): ReactNode => {
    const selected = activeNodeId === node.id;
    const onPath = activePath.has(node.id);
    const items = itemsByNode.get(node.id) ?? [];
    const sum = summaryById.get(node.id);
    const hasHazard = (sum?.hazardCount ?? 0) > 0;
    const children = childrenByParent.get(node.id) ?? [];
    const mountsList = Object.values(node.mounts);
    const mountsTotal = mountsList.length;
    const spawnedMountCount = mountsList.filter((m) => Boolean(m.spawnedByItemId)).length;
    const first = items[0];
    const firstName = first
      ? (models.get(first.modelId)?.name ??
        cyberwareRules.archetypeOf(first.archetypeId)?.name ??
        first.modelId)
      : null;
    const slotIcon = MINI_NODE_ICON[node.id] ?? "skeleton";

    return (
      <li
        key={node.id}
        className={neural.miniBranch}
        data-depth={depth}
        data-last={isLast ? "true" : undefined}
        data-on-path={onPath ? "true" : undefined}
      >
        <button
          type="button"
          className={neural.miniNodeBtn}
          data-selected={selected ? "true" : undefined}
          data-chrome={items.length > 0 ? "true" : undefined}
          data-hazard={hasHazard ? "true" : undefined}
          onClick={() => onSelectNode(node.id)}
        >
          <span className={neural.miniGlyph} aria-hidden>
            <span
              className={neural.miniGlyphMask}
              style={{
                maskImage: cssUrl(CYBER_SLOT_ICON[slotIcon]),
                WebkitMaskImage: cssUrl(CYBER_SLOT_ICON[slotIcon]),
              }}
            />
          </span>
          <span className={neural.miniText}>
            <span className={neural.miniTop}>
              <strong className={neural.miniName}>{MINI_NODE_SHORT[node.id] ?? node.label}</strong>
              {hasHazard && <span className={neural.miniWarn}>⚠</span>}
              {spawnedMountCount > 0 && (
                <span
                  className={neural.miniSpawnTag}
                  title={`已派生 ${spawnedMountCount} 个子挂点`}
                >
                  +{spawnedMountCount}口
                </span>
              )}
              <span className={neural.miniCount}>
                {items.length}/{mountsTotal}
              </span>
            </span>
            <span className={neural.miniSub}>
              {firstName
                ? items.length > 1
                  ? `${firstName} +${items.length - 1}`
                  : firstName
                : "原生"}
            </span>
          </span>
        </button>
        {children.length > 0 && (
          <ul className={neural.miniChildren}>
            {children.map((child, idx) =>
              renderBranch(child, depth + 1, idx === children.length - 1),
            )}
          </ul>
        )}
      </li>
    );
  };

  return (
    <div className={neural.miniTreePane}>
      <CellFrame />
      <div className={neural.miniTreeHead}>
        <span className={neural.miniTreeKicker}>{"BODY-TREE // 挂点树"}</span>
        <span className={neural.miniTreeChassis}>
          {cyberwareRules.CHASSIS_TYPE_LABELS[rig.chassisType]}
        </span>
      </div>
      <div className={neural.miniTreeBody}>
        {root && <ul className={neural.miniRoot}>{renderBranch(root, 0, true)}</ul>}
      </div>
      <button
        type="button"
        className={neural.miniFbcBtn}
        data-selected={activeNodeId === "fbc" ? "true" : undefined}
        data-chrome={rig.chassisType !== "human" ? "true" : undefined}
        onClick={() => onSelectNode("fbc")}
      >
        <span>FBC 全身机架底盘</span>
        <strong className={neural.miniFbcVal}>
          {rig.chassisType !== "human"
            ? cyberwareRules.CHASSIS_TYPE_LABELS[rig.chassisType]
            : "原生肉身"}
        </strong>
      </button>
    </div>
  );
}
