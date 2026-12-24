import { cyberwareRules, type PlayerAction } from "@cp/core";
import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react";
import { Asset, cssUrl } from "../../ui/Asset";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { CellFrame } from "../../ui/FrameBox";
import { useLayer } from "../../ui/layers";
import { Panel } from "../../ui/Panel";
import { Portrait } from "../../ui/Portrait";
import { useSaveImages } from "../images/SaveImagesContext";
import { itemArtOf, portraitOf } from "./art";
import { CyberItemCell } from "./CyberDoll";
import { CYBER_SLOT_ICON, rarityTintOf } from "./cyberwareMeta";
import rip from "./ripperdoc.module.css";
import quotes from "./ripperdoc-quotes.module.css";
import styles from "./story.module.css";
import type { View } from "./view";

type Doc = NonNullable<View["ripperdoc"]>;
type ShelfItem = Doc["shelf"][number];
type CategoryId = cyberwareRules.CyberwareCategoryId;
type CategoryFilter = "all" | "installed" | "parts" | CategoryId;
type AnatomyRegionId =
  | "all"
  | "head_brain"
  | "eyes"
  | "face_sense"
  | "spine"
  | "torso"
  | "arms"
  | "pelvis"
  | "legs"
  | "fbc";

interface AnatomyRegionDef {
  readonly id: Exclude<AnatomyRegionId, "all">;
  readonly label: string;
  readonly nodeIds: readonly string[];
  readonly defaultNodeId: string;
  readonly isFbc?: boolean;
}

const ANATOMY_REGIONS: readonly AnatomyRegionDef[] = [
  { id: "head_brain", label: "大脑中枢", nodeIds: ["head_brain"], defaultNodeId: "head_brain" },
  { id: "eyes", label: "义眼", nodeIds: ["left_eye", "right_eye"], defaultNodeId: "left_eye" },
  { id: "face_sense", label: "耳颌面容", nodeIds: ["face_sense"], defaultNodeId: "face_sense" },
  { id: "spine", label: "脊柱中枢", nodeIds: ["spine"], defaultNodeId: "spine" },
  { id: "torso", label: "躯干脏器", nodeIds: ["torso"], defaultNodeId: "torso" },
  {
    id: "arms",
    label: "上肢与手掌",
    nodeIds: ["left_arm", "right_arm", "extra_arm_l", "extra_arm_r"],
    defaultNodeId: "left_arm",
  },
  { id: "pelvis", label: "骨盆枢纽", nodeIds: ["pelvis", "tail"], defaultNodeId: "pelvis" },
  {
    id: "legs",
    label: "下肢与足底",
    nodeIds: ["left_leg", "right_leg"],
    defaultNodeId: "left_leg",
  },
  { id: "fbc", label: "FBC 底盘", nodeIds: ["torso"], defaultNodeId: "torso", isFbc: true },
];

const GRADE_ORDER: readonly cyberwareRules.CyberwareGrade[] = [
  "civilian",
  "commercial",
  "military",
];

function regionForNode(nodeId?: string): AnatomyRegionId {
  if (!nodeId) return "all";
  for (const reg of ANATOMY_REGIONS) {
    if (!reg.isFbc && reg.nodeIds.includes(nodeId)) return reg.id;
  }
  return "all";
}

function regionForCategory(cat?: CategoryFilter): AnatomyRegionId {
  switch (cat) {
    case "neural":
    case "cyberdeck":
      return "head_brain";
    case "optics":
      return "eyes";
    case "sensory":
      return "face_sense";
    case "spineDrive":
      return "spine";
    case "torso":
    case "skinArmor":
      return "torso";
    case "arms":
    case "extremities":
      return "arms";
    case "legDrive":
      return "legs";
    case "chassis":
      return "fbc";
    default:
      return "all";
  }
}

type FocusRef =
  | { readonly kind: "shelf"; readonly id: string }
  | { readonly kind: "installed"; readonly id: string };

const CATEGORY_ORDER = cyberwareRules.CYBERWARE_CATEGORY_IDS;
const CATEGORY_LABELS = cyberwareRules.CYBERWARE_CATEGORY_LABELS;

function matchesRegion(item: ShelfItem, region: AnatomyRegionId): boolean {
  if (region === "all") return true;
  const def = ANATOMY_REGIONS.find((r) => r.id === region);
  if (!def) return true;
  if (def.isFbc) return item.category === "chassis";
  if (item.category === "chassis") return false;
  if (item.allowedNodes.includes("*")) {
    return regionForCategory(item.category) === region;
  }
  return item.allowedNodes.some((nid) => def.nodeIds.includes(nid));
}

function money(n: number): string {
  return n.toLocaleString("en-US");
}

function groupShelfByCategory(shelf: readonly ShelfItem[]): [CategoryId, string, ShelfItem[]][] {
  const groups = new Map<CategoryId, ShelfItem[]>();
  for (const item of shelf) {
    const list = groups.get(item.category);
    if (list) list.push(item);
    else groups.set(item.category, [item]);
  }
  return CATEGORY_ORDER.flatMap((cat) => {
    const items = groups.get(cat);
    return items ? ([[cat, CATEGORY_LABELS[cat], items]] as const) : [];
  });
}

/** 义体医生诊所终端（挂点制三色术前预演 + 拆机保留/回收 + 自带零件安装 + 二手排雷 + 同伴同步） */
export function Ripperdoc({
  view,
  doc,
  initialCategory = "all",
  initialInstalledId,
  initialNodeId,
  initialMountId,
  onBuy,
  onRigInstall,
  onRigRemove,
  onRigConfig,
  onRemove,
  onRepay,
  onRepair,
  onClose,
}: {
  readonly view: View;
  readonly doc: Doc;
  readonly initialCategory?: CategoryFilter | undefined;
  readonly initialInstalledId?: string | undefined;
  readonly initialNodeId?: string | undefined;
  readonly initialMountId?: string | undefined;
  readonly onBuy?:
    | ((
        id: string,
        credit: boolean,
        options?: {
          readonly armSide?: cyberwareRules.ArmSide;
          readonly replace?: string;
          readonly disposition?: "sell" | "keep";
          readonly forNpc?: string;
        },
      ) => Promise<void>)
    | undefined;
  readonly onRigInstall?:
    | ((action: Extract<PlayerAction, { type: "cyberwareRigInstall" }>) => Promise<void>)
    | undefined;
  readonly onRigRemove?:
    | ((action: Extract<PlayerAction, { type: "cyberwareRigRemove" }>) => Promise<void>)
    | undefined;
  readonly onRigConfig?:
    | ((action: Extract<PlayerAction, { type: "cyberwareRigConfig" }>) => Promise<void>)
    | undefined;
  readonly onRemove?:
    | ((
        id: string,
        options?: { readonly disposition?: "sell" | "keep"; readonly forNpc?: string },
      ) => Promise<void>)
    | undefined;
  readonly onRepay?: (() => Promise<void>) | undefined;
  readonly onRepair?: ((id: string) => Promise<void>) | undefined;
  readonly onClose: () => void;
}) {
  const [catFilter, setCatFilter] = useState<CategoryFilter>(() =>
    initialCategory === "installed" || initialCategory === "parts" ? initialCategory : "all",
  );
  const [regionFilter, setRegionFilter] = useState<AnatomyRegionId>(() =>
    initialNodeId ? regionForNode(initialNodeId) : regionForCategory(initialCategory),
  );
  const [mountFilter, setMountFilter] = useState<{
    readonly nodeId: string;
    readonly mountId: string;
  } | null>(() =>
    initialNodeId && initialMountId ? { nodeId: initialNodeId, mountId: initialMountId } : null,
  );
  const [gradeFilter, setGradeFilter] = useState<"all" | cyberwareRules.CyberwareGrade>("all");
  const saveImages = useSaveImages();
  const [onlyAffordable, setOnlyAffordable] = useState(false);
  const [onlyInStock, setOnlyInStock] = useState(false);
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const inspectorRef = useRef<HTMLElement>(null);
  const gridUrl = cssUrl("fx.grid");
  const hasActiveFilter =
    catFilter !== "all" ||
    regionFilter !== "all" ||
    mountFilter !== null ||
    gradeFilter !== "all" ||
    onlyInStock ||
    onlyAffordable ||
    query.trim().length > 0;
  const resetFilters = () => {
    setCatFilter("all");
    setRegionFilter("all");
    setMountFilter(null);
    setGradeFilter("all");
    setOnlyInStock(false);
    setOnlyAffordable(false);
    setQuery("");
  };
  const selectCard = (next: FocusRef) => {
    setFocus(next);
    if (typeof window !== "undefined" && window.innerWidth < 920) {
      inspectorRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  };
  const [variantChoice, setVariantChoice] = useState<
    Readonly<Record<string, cyberwareRules.ElementVariantKey>>
  >({});
  const [selectedNodeId, setSelectedNodeId] = useState<string>(initialNodeId ?? "");
  const [oldDisposition, setOldDisposition] = useState<"sell" | "keep">("sell");
  const { rig, telemetry } = view.bodyRig;
  const rigModels = useMemo(() => {
    const map = new Map<string, cyberwareRules.ModelLookup>();
    for (const s of doc.shelf) {
      map.set(s.id, {
        id: s.id,
        name: s.name,
        ability: s.ability,
        grade: s.grade,
        archetypeId: s.archetypeId,
        armor: s.armor,
      });
    }
    for (const c of view.cyberware) {
      if (!map.has(c.id)) {
        map.set(c.id, {
          id: c.id,
          name: c.name,
          ability: c.ability ?? "",
          grade: c.grade,
          archetypeId: c.archetypeId,
          armor: c.armor,
        });
      }
    }
    return map;
  }, [doc.shelf, view.cyberware]);
  const [focus, setFocus] = useState<FocusRef | null>(() => {
    if (initialInstalledId && view.cyberware.some((c) => c.id === initialInstalledId)) {
      return { kind: "installed", id: initialInstalledId };
    }
    if (initialNodeId && initialMountId) {
      const mountMatch = doc.shelf.find(
        (item) =>
          item.mountId === initialMountId &&
          (item.allowedNodes.includes("*") || item.allowedNodes.includes(initialNodeId)),
      );
      if (mountMatch) return { kind: "shelf", id: mountMatch.id };
    }
    const catMatch =
      initialCategory !== "all" && initialCategory !== "installed" && initialCategory !== "parts"
        ? doc.shelf.find((item) => item.category === initialCategory)
        : undefined;
    if (catMatch) return { kind: "shelf", id: catMatch.id };
    if (doc.shelf[0]) return { kind: "shelf", id: doc.shelf[0].id };
    if (view.cyberware[0]) return { kind: "installed", id: view.cyberware[0].id };
    return null;
  });
  const [confirming, setConfirming] = useState<{
    readonly item: ShelfItem;
    readonly nodeId: string;
  } | null>(null);
  const [working, setWorking] = useState(false);
  const [installForNpcId, setInstallForNpcId] = useState<string>("");
  const companions = useMemo(
    () => view.npcs.filter((n) => n.following && n.alive && n.here),
    [view.npcs],
  );
  const targetCompanion = companions.find((n) => n.id === installForNpcId) ?? null;

  const eddies = view.money.eddies;
  const brokenCount = view.cyberware.filter((c) => c.broken).length;
  const neuralRisk = view.humanity.stage !== "stable" && !view.humanity.suppressed;
  const hasCriticalHazard = telemetry.hazards.some((h) => h.severity === "critical");
  const firstStructuralHazard = telemetry.hazards.find((h) => h.kind === "structural" && h.nodeId);

  // 在筛选和元素变体折叠之前选定报价。货架、详情与确认框都使用这份手术条件。
  const quotedShelf = useMemo(
    () =>
      doc.shelf.map((item) => {
        if (targetCompanion) {
          return {
            ...item,
            installed: false,
            net: item.price,
            tradeIn: 0,
            replaces: null,
            replacesId: null,
            replacesRarity: null,
            armSide: undefined,
            locked: doc.companionLock ?? (item.inStock < 1 ? "诊所没有这件义体的实际现货" : null),
          };
        }
        return item;
      }),
    [doc.shelf, doc.companionLock, targetCompanion],
  );

  const creditFrozen = Boolean(doc.debt?.overdue);
  const availableCredit =
    creditFrozen || targetCompanion ? 0 : Math.max(0, doc.credit - (doc.debt?.amount ?? 0));
  const creditable = (item: ShelfItem) =>
    !creditFrozen && availableCredit > 0 && item.net - eddies <= availableCredit;
  const shortReason = targetCompanion
    ? "欧元不够"
    : creditFrozen
      ? "存在逾期欠款，须先还清才能继续赊账"
      : doc.credit > 0
        ? "欧元和剩余可赊额度不足"
        : "欧元不够";
  const confirmingPreview = useMemo(() => {
    if (!confirming || targetCompanion) return null;
    return cyberwareRules.previewInstallOnRig(
      rig,
      {
        modelId: confirming.item.id,
        archetypeId: confirming.item.archetypeId,
        nodeId: confirming.nodeId,
        mountId: confirming.item.mountId,
        volumeCost: confirming.item.volumeCost,
        powerDraw: confirming.item.powerDraw,
        provenance: doc.blackMarket ? "salvaged" : "factory",
      },
      rigModels,
    );
  }, [confirming, targetCompanion, rig, doc.blackMarket, rigModels]);

  const confirmingTradeIn = useMemo(() => {
    if (!confirming || targetCompanion || oldDisposition !== "sell") return 0;
    if (confirmingPreview && confirmingPreview.blockers.length > 0) {
      let sum = 0;
      for (const b of confirmingPreview.blockers) {
        sum += doc.buyback[b.modelId] ?? 0;
      }
      return Math.min(confirming.item.price, sum);
    }
    return confirming.item.tradeIn;
  }, [confirming, targetCompanion, oldDisposition, confirmingPreview, doc.buyback]);

  const confirmingNet = confirming
    ? targetCompanion
      ? confirming.item.price
      : Math.max(0, confirming.item.price - confirmingTradeIn)
    : 0;
  const owed = confirming ? Math.max(0, confirmingNet - eddies) : 0;

  // Esc 分层：有检索词先清空搜索，再关闭诊所；按 `/` 快速聚焦检索框
  useLayer(() => setQuery(""), !confirming && query.length > 0);
  useLayer(onClose, !confirming && query.length === 0);

  useEffect(() => {
    if (confirming) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      requestAnimationFrame(() => {
        searchRef.current?.focus();
        searchRef.current?.select();
      });
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [confirming]);

  const run = async (task: () => Promise<void>) => {
    setWorking(true);
    try {
      await task();
      setConfirming(null);
    } catch {
      // 失败原因由外层状态栏或弹窗说明
    } finally {
      setWorking(false);
    }
  };

  const normalizedQuery = query.trim().toLowerCase();

  const regionStats = useMemo(() => {
    const map = new Map<
      Exclude<AnatomyRegionId, "all">,
      { installed: number; shelf: number; hazard: boolean }
    >();
    for (const def of ANATOMY_REGIONS) {
      let installed = 0;
      let hazard = false;
      if (!def.isFbc) {
        for (const nid of def.nodeIds) {
          const sum = telemetry.nodes.find((n) => n.id === nid);
          if (sum) {
            installed += sum.itemCount;
            if (sum.hazardCount > 0 || sum.cascadeDisabled) hazard = true;
          }
        }
      }
      const shelf = doc.shelf.filter((item) => {
        if (def.isFbc) return item.category === "chassis";
        if (item.category === "chassis") return false;
        if (item.allowedNodes.includes("*")) return regionForCategory(item.category) === def.id;
        return item.allowedNodes.some((nid) => def.nodeIds.includes(nid));
      }).length;
      map.set(def.id, { installed, shelf, hazard });
    }
    return map;
  }, [doc.shelf, telemetry.nodes]);

  const cyberById = useMemo(() => new Map(view.cyberware.map((c) => [c.id, c])), [view.cyberware]);

  /** 按 BodyRig 真实挂载实例构造「身上已装」清单（左右眼/双臂各独立可单独拆修，计数与树状图 1:1 一致） */
  const rigInstalledRows = useMemo(() => {
    return Object.values(rig.items).map((inst) => {
      const info = cyberById.get(inst.modelId);
      const node = rig.nodes[inst.nodeId];
      const mount = node?.mounts[inst.mountId];
      const arch = cyberwareRules.archetypeOf(inst.archetypeId);
      const broken = inst.integrity === "disabled" || inst.integrity === "destroyed";
      return {
        instanceId: inst.instanceId,
        id: inst.modelId,
        inst,
        name: info?.name ?? arch?.name ?? inst.modelId,
        slot: info?.slot ?? ("os" as const),
        rarity: info?.rarity ?? null,
        iconic: info?.iconic ?? false,
        grade: info?.grade ?? "commercial",
        gradeLabel: info?.gradeLabel ?? cyberwareRules.CYBERWARE_GRADE_LABELS.commercial,
        categoryLabel: info?.categoryLabel ?? "",
        ability: info?.ability ?? arch?.summary ?? null,
        nodeId: inst.nodeId,
        nodeLabel: node?.label ?? inst.nodeId,
        mountLabel: mount?.label ?? inst.mountId,
        online: inst.online,
        broken,
        powerDraw: inst.powerDraw,
        volumeCost: inst.volumeCost,
      };
    });
  }, [rig, cyberById]);

  const filteredInstalled = useMemo(() => {
    if (mountFilter || catFilter === "parts") return [];
    return rigInstalledRows.filter((row) => {
      if (regionFilter !== "all" && catFilter !== "installed") {
        const reg = ANATOMY_REGIONS.find((r) => r.id === regionFilter);
        if (reg && !reg.nodeIds.includes(row.nodeId)) return false;
      }
      if (gradeFilter !== "all" && row.grade !== gradeFilter) return false;
      if (!normalizedQuery) return true;
      return `${row.name} ${row.nodeLabel} ${row.mountLabel} ${row.gradeLabel} ${row.ability ?? ""}`
        .toLowerCase()
        .includes(normalizedQuery);
    });
  }, [rigInstalledRows, catFilter, regionFilter, mountFilter, gradeFilter, normalizedQuery]);

  /** 计算任意货架义体在当前 BodyRig 上的可装节点、已装节点与默认目标节点（支持双侧/多节点分别装机） */
  const mountPlanFor = (item: ShelfItem) => {
    const allowedNodes = item.allowedNodes.includes("*")
      ? Object.keys(rig.nodes)
      : item.allowedNodes.filter((nid) => Boolean(rig.nodes[nid]));
    const installedNodes = Object.values(rig.items)
      .filter((inst) => inst.modelId === item.id)
      .map((inst) => inst.nodeId);
    const freeNodes = allowedNodes.filter((nid) => !installedNodes.includes(nid));
    const fullyInstalled = allowedNodes.length > 0 && freeNodes.length === 0;
    const chosenNodeId =
      selectedNodeId && freeNodes.includes(selectedNodeId)
        ? selectedNodeId
        : (freeNodes.find((nid) => item.defaultNodes.includes(nid)) ??
          freeNodes[0] ??
          (selectedNodeId && allowedNodes.includes(selectedNodeId) ? selectedNodeId : undefined) ??
          item.defaultNodes.find((nid) => allowedNodes.includes(nid)) ??
          allowedNodes[0] ??
          "torso");
    return { allowedNodes, installedNodes, freeNodes, fullyInstalled, chosenNodeId };
  };

  const filteredShelf = useMemo(() => {
    if (catFilter === "installed" || catFilter === "parts") return [];
    return quotedShelf.filter((item) => {
      if (mountFilter) {
        const nodeOk =
          item.allowedNodes.includes("*") || item.allowedNodes.includes(mountFilter.nodeId);
        if (!nodeOk || item.mountId !== mountFilter.mountId) return false;
      } else if (regionFilter !== "all" && !matchesRegion(item, regionFilter)) {
        return false;
      }
      if (gradeFilter !== "all" && item.grade !== gradeFilter) return false;
      if (onlyInStock && item.inStock <= 0) return false;
      if (onlyAffordable && item.net > eddies + availableCredit) return false;
      if (!normalizedQuery) return true;
      return `${item.name} ${item.categoryLabel} ${item.gradeLabel} ${item.ability}`
        .toLowerCase()
        .includes(normalizedQuery);
    });
  }, [
    quotedShelf,
    catFilter,
    regionFilter,
    mountFilter,
    gradeFilter,
    onlyInStock,
    onlyAffordable,
    eddies,
    availableCredit,
    normalizedQuery,
  ]);

  const activeShelf =
    focus?.kind === "shelf" ? filteredShelf.find((i) => i.id === focus.id) : undefined;
  const activeInstalled =
    focus?.kind === "installed"
      ? filteredInstalled.find((i) => i.instanceId === focus.id || i.id === focus.id)
      : undefined;

  const fallbackShelf = !activeShelf && !activeInstalled ? filteredShelf[0] : undefined;
  const fallbackInstalled =
    !activeShelf && !activeInstalled && !fallbackShelf ? filteredInstalled[0] : undefined;

  const inspectedShelf = activeShelf ?? fallbackShelf;
  const inspectedInstalled = !inspectedShelf ? (activeInstalled ?? fallbackInstalled) : undefined;

  const groupedShelf = groupShelfByCategory(filteredShelf);

  const foldShelfItems = (items: readonly ShelfItem[]) =>
    cyberwareRules.foldCyberwareVariants(items, {
      disabled: normalizedQuery.length > 0,
      chosen: variantChoice,
      isPreferred: (item) => item.installed,
    });

  const renderInspector = () => {
    if (inspectedShelf) {
      const item = inspectedShelf;
      const art = itemArtOf(item.id);
      const rarityTint = rarityTintOf(item.rarity, item.iconic);
      const short = item.net > eddies;
      const credit = short && creditable(item);
      const { replaces: replaceName, locked: effectiveLock } = item;
      const { allowedNodes, installedNodes, fullyInstalled, chosenNodeId } = mountPlanFor(item);
      const alreadyOnChosenNode = installedNodes.includes(chosenNodeId);
      const targetMountLabel =
        rig.nodes[chosenNodeId]?.mounts[item.mountId]?.label ??
        Object.values(rig.nodes).find((n) => n.mounts[item.mountId])?.mounts[item.mountId]?.label ??
        item.mountId;
      const rigPreview = !targetCompanion
        ? cyberwareRules.previewInstallOnRig(
            rig,
            {
              modelId: item.id,
              archetypeId: item.archetypeId,
              nodeId: chosenNodeId,
              mountId: item.mountId,
              volumeCost: item.volumeCost,
              powerDraw: item.powerDraw,
              provenance: doc.blackMarket ? "salvaged" : "factory",
            },
            rigModels,
          )
        : null;
      const canUseRigMountInstall =
        !targetCompanion && Boolean(onRigInstall) && item.inStock > 0 && Boolean(chosenNodeId);
      const nodePrice = item.price;
      const nodeShort = nodePrice > eddies;
      const nodeCredit = nodeShort && !creditFrozen && nodePrice - eddies <= availableCredit;

      const afterEddies = eddies - item.net;
      return (
        <div
          key={`shelf-${item.id}`}
          className={rip.inspector}
          data-rarity={item.rarity ?? undefined}
          data-iconic={item.iconic || undefined}
          style={{ "--rarity": rarityTint } as CSSProperties}
        >
          <CellFrame />
          <div className={rip.showcaseStage}>
            {gridUrl && (
              <span
                className={rip.showcaseGrid}
                style={{ backgroundImage: gridUrl }}
                aria-hidden="true"
              />
            )}
            <div className={rip.showcaseTopBar}>
              <span className={rip.showcaseCode}>
                {targetCompanion ? `TARGET // ${targetCompanion.name}` : "MOUNT PREVIEW // 01"}
              </span>
              <span className={rip.showcaseRarityPill}>
                {item.iconic ? "★ " : ""}
                {item.gradeLabel}
              </span>
            </div>
            <div className={rip.showcaseArtWrap}>
              {art ? (
                <Asset id={art} alt={item.name} className={rip.showcaseArt} />
              ) : (
                <Asset id={CYBER_SLOT_ICON[item.slot]} height={56} tint={rarityTint} />
              )}
            </div>
            <div className={rip.showcaseFootBar}>
              <span className={rip.showcaseSlotChip}>
                {rig.nodes[chosenNodeId]?.label ?? item.categoryLabel} · {targetMountLabel}
              </span>
              <span
                className={rip.showcaseStockChip}
                data-tone={
                  effectiveLock ? "bad" : item.installed ? "cyan" : item.inStock > 0 ? "ok" : "bad"
                }
              >
                {item.installed
                  ? "已装机"
                  : effectiveLock
                    ? "不可手术"
                    : item.inStock > 0
                      ? `现货 ${item.inStock} 件`
                      : "暂无现货"}
              </span>
            </div>
          </div>

          <div className={rip.inspectorHead}>
            <h3 className={rip.inspectorTitle}>{item.name}</h3>
            <span className={rip.inspectorLoadChip}>
              ⚡<b>{item.powerDraw}</b> · 容积 <b>{item.volumeCost}</b>
            </span>
          </div>

          <p className={rip.inspectorAbility}>{item.ability}</p>

          {/* 挂点制节点选择 + 本地毫秒级三色术前预演 */}
          {!targetCompanion && rigPreview && (
            <div
              className={rip.loadDeltaBox}
              data-tone={
                rigPreview.light === "red" ? "bad" : rigPreview.light === "yellow" ? "warn" : "ok"
              }
            >
              <div className={rip.loadDeltaHead}>
                <span className={rip.loadDeltaLabel}>
                  挂点术前预演 ·{" "}
                  {rigPreview.light === "green"
                    ? "绿灯合规"
                    : rigPreview.light === "yellow"
                      ? "黄灯强装提醒"
                      : "红灯挂点冲突"}
                </span>
                <span className={rip.loadDeltaNums}>
                  供电 {telemetry.power.onlineDraw} → <b>{rigPreview.nextOnlinePower}</b>/
                  {rigPreview.nextMaxPower}
                </span>
              </div>
              {allowedNodes.length > 1 && (
                <div className={rip.armChoiceBar}>
                  <span className={rip.armChoiceLabel}>目标节点</span>
                  {allowedNodes.map((nid) => (
                    <button
                      key={nid}
                      type="button"
                      className={rip.variantPill}
                      data-active={chosenNodeId === nid || undefined}
                      onClick={() => setSelectedNodeId(nid)}
                    >
                      {rig.nodes[nid]?.label ?? nid}
                      {installedNodes.includes(nid) ? " ✓" : ""}
                    </button>
                  ))}
                </div>
              )}
              <div className={rip.loadDeltaFoot}>
                <span>{rigPreview.reason}</span>
                <span>
                  {cyberwareRules.SURGERY_TIER_LABELS[rigPreview.surgeryTier]}
                  {rigPreview.healDays > 0 ? ` · 愈合 ${rigPreview.healDays} 天` : ""}
                </span>
              </div>
              {rigPreview.addedHazards.length > 0 && (
                <p className={rip.impactWarn}>
                  强装新增隐患：{rigPreview.addedHazards.map((h) => h.title).join("；")}
                </p>
              )}
            </div>
          )}

          <div className={rip.impactList}>
            <div className={rip.impactRow}>
              <span>装配挂点</span>
              <strong data-tone={replaceName ? "warn" : "cyan"}>
                {targetCompanion
                  ? `同伴手术 · ${targetCompanion.name}`
                  : rigPreview && rigPreview.blockers.length > 0
                    ? `替换旧件（${rigPreview.blockers.length} 件）`
                    : `${rig.nodes[chosenNodeId]?.label ?? chosenNodeId} · ${targetMountLabel}`}
              </strong>
            </div>
            <div className={rip.impactRow}>
              <span>手术标价</span>
              <strong>€$ {money(item.price)}</strong>
            </div>
            {!targetCompanion && item.tradeIn > 0 && replaceName && (
              <div className={rip.impactRow}>
                <span>旧件折抵（{replaceName}）</span>
                <strong data-tone="ok">−€$ {money(item.tradeIn)}</strong>
              </div>
            )}
            <div className={rip.impactRow} data-total>
              <span>实际应付</span>
              <strong
                className={rip.totalPrice}
                data-tone={short && !credit ? "bad" : credit ? "cyan" : "yellow"}
              >
                €$ {money(item.net)}
              </strong>
            </div>
            <div className={rip.impactRow}>
              <span>{credit ? "赊账额度" : "术后余额"}</span>
              <strong data-tone={short && !credit ? "bad" : credit ? "cyan" : undefined}>
                {credit
                  ? `实付 €$ ${money(eddies)} · 赊账 €$ ${money(item.net - eddies)}`
                  : afterEddies >= 0
                    ? `€$ ${money(afterEddies)}`
                    : `尚差 €$ ${money(-afterEddies)}`}
              </strong>
            </div>
            {effectiveLock && <p className={rip.impactWarn}>{effectiveLock}</p>}
          </div>

          <div className={rip.inspectorActions}>
            {alreadyOnChosenNode && fullyInstalled ? (
              <>
                {doc.repair[item.id] !== undefined && (
                  <Button
                    primary
                    disabled={!onRepair || working || (doc.repair[item.id] ?? 0) > eddies}
                    reason={(doc.repair[item.id] ?? 0) > eddies ? "欧元不够" : undefined}
                    onClick={() => onRepair && void run(() => onRepair(item.id))}
                  >
                    维修（€$ {money(doc.repair[item.id] ?? 0)}）
                  </Button>
                )}
                <Button
                  disabled={!onRemove || working}
                  onClick={() =>
                    onRemove && void run(() => onRemove(item.id, { disposition: "sell" }))
                  }
                >
                  {doc.buyback[item.id]
                    ? `卸下并回收 €$ ${money(doc.buyback[item.id] ?? 0)}`
                    : "卸下并回收"}
                </Button>
                <Button
                  disabled={!onRemove || working}
                  onClick={() =>
                    onRemove && void run(() => onRemove(item.id, { disposition: "keep" }))
                  }
                >
                  无菌拆下留包
                </Button>
              </>
            ) : (
              <Button
                primary
                disabled={
                  working ||
                  effectiveLock !== null ||
                  alreadyOnChosenNode ||
                  (canUseRigMountInstall
                    ? !onRigInstall ||
                      (nodeShort && !nodeCredit) ||
                      (rigPreview?.light === "red" && rigPreview.blockers.length === 0)
                    : !onBuy || (short && !credit))
                }
                reason={
                  effectiveLock ??
                  (alreadyOnChosenNode
                    ? `${rig.nodes[chosenNodeId]?.label ?? chosenNodeId}已装有同款，请切换目标节点`
                    : canUseRigMountInstall
                      ? nodeShort && !nodeCredit
                        ? shortReason
                        : rigPreview?.light === "red" && rigPreview.blockers.length === 0
                          ? rigPreview.reason
                          : undefined
                      : short && !credit
                        ? shortReason
                        : undefined)
                }
                onClick={() => setConfirming({ item, nodeId: chosenNodeId })}
              >
                {targetCompanion
                  ? `为 ${targetCompanion.name} 手术 · €$ ${money(item.price)}`
                  : canUseRigMountInstall
                    ? nodeCredit
                      ? `赊账装入「${rig.nodes[chosenNodeId]?.label ?? chosenNodeId}」`
                      : `装入「${rig.nodes[chosenNodeId]?.label ?? chosenNodeId}」· €$ ${money(item.price)}`
                    : credit
                      ? `赊账安装 · 实付 €$ ${money(eddies)}`
                      : `预约安装手术 · €$ ${money(item.net)}`}
              </Button>
            )}
          </div>
        </div>
      );
    }

    if (inspectedInstalled) {
      const part = inspectedInstalled;
      const art = itemArtOf(part.id);
      const rarityTint = rarityTintOf(part.rarity, part.iconic);
      const repairPrice = doc.repair[part.id];
      const buyback = doc.buyback[part.id] ?? 0;
      const rigInst = part.inst;
      return (
        <div
          key={`inst-${part.instanceId}`}
          className={rip.inspector}
          data-rarity={part.rarity ?? undefined}
          data-iconic={part.iconic || undefined}
          data-broken={part.broken || undefined}
          style={{ "--rarity": rarityTint } as CSSProperties}
        >
          <CellFrame />
          <div className={rip.showcaseStage}>
            {gridUrl && (
              <span
                className={rip.showcaseGrid}
                style={{ backgroundImage: gridUrl }}
                aria-hidden="true"
              />
            )}
            <div className={rip.showcaseTopBar}>
              <span className={rip.showcaseCode}>{"INSTALLED // 已挂载义体"}</span>
              {part.gradeLabel && (
                <span className={rip.showcaseRarityPill}>
                  {part.iconic ? "★ " : ""}
                  {part.gradeLabel}
                </span>
              )}
            </div>
            <div className={rip.showcaseArtWrap}>
              {art ? (
                <Asset id={art} alt={part.name} className={rip.showcaseArt} />
              ) : (
                <Asset id={CYBER_SLOT_ICON[part.slot]} height={56} tint={rarityTint} />
              )}
            </div>
            <div className={rip.showcaseFootBar}>
              <span className={rip.showcaseSlotChip}>
                {part.nodeLabel} · {part.mountLabel}
              </span>
              <span
                className={rip.showcaseStockChip}
                data-tone={part.broken ? "bad" : !part.online ? "warn" : "ok"}
              >
                {part.broken ? "已损毁 · 待修" : !part.online ? "离线休眠" : "在线运行"}
              </span>
            </div>
          </div>

          <div className={rip.inspectorHead}>
            <h3 className={rip.inspectorTitle}>{part.name}</h3>
            <span className={rip.inspectorLoadChip}>
              ⚡<b>{part.powerDraw}</b> · 容积 <b>{part.volumeCost}</b>
            </span>
          </div>

          {part.ability && <p className={rip.inspectorAbility}>{part.ability}</p>}

          <div className={rip.impactList}>
            <div className={rip.impactRow}>
              <span>所在挂点</span>
              <strong data-tone="cyan">
                {part.nodeLabel} · {part.mountLabel}
              </strong>
            </div>
            <div className={rip.impactRow}>
              <span>硬件状况</span>
              <strong data-tone={part.broken ? "bad" : !part.online ? "warn" : "ok"}>
                {part.broken
                  ? "已损毁（失去功能）"
                  : !part.online
                    ? "离线休眠（未占供电）"
                    : "在线运行"}
              </strong>
            </div>
            {buyback > 0 && (
              <div className={rip.impactRow}>
                <span>折价回收</span>
                <strong data-tone="ok">+€$ {money(buyback)}</strong>
              </div>
            )}
            {repairPrice !== undefined && (
              <div className={rip.impactRow}>
                <span>维修报价</span>
                <strong data-tone={repairPrice > eddies ? "bad" : "yellow"}>
                  €$ {money(repairPrice)}
                </strong>
              </div>
            )}
          </div>

          <div className={rip.inspectorActions}>
            {repairPrice !== undefined && (
              <Button
                primary
                disabled={!onRepair || working || repairPrice > eddies}
                reason={repairPrice > eddies ? "欧元不够" : undefined}
                onClick={() => onRepair && void run(() => onRepair(part.id))}
              >
                修好 · €$ {money(repairPrice)}
              </Button>
            )}
            {(() => {
              const doRemove = (disposition: "sell" | "keep") => {
                if (onRigRemove) {
                  return onRigRemove({
                    type: "cyberwareRigRemove",
                    doc: doc.id,
                    instanceId: rigInst.instanceId,
                    disposition,
                  });
                }
                if (onRemove) return onRemove(part.id, { disposition });
                return Promise.resolve();
              };
              const revealed = rigInst.defects.find((d) => d.revealed);
              const hasHidden = rigInst.defects.some((d) => !d.revealed);
              return (
                <>
                  <Button
                    disabled={(!onRemove && !onRigRemove) || working}
                    onClick={() => void run(() => doRemove("sell"))}
                  >
                    {buyback > 0
                      ? `拆下（${part.nodeLabel}）并回收 €$ ${money(buyback)}`
                      : `拆下（${part.nodeLabel}）`}
                  </Button>
                  <Button
                    disabled={(!onRemove && !onRigRemove) || working}
                    onClick={() => void run(() => doRemove("keep"))}
                  >
                    无菌拆下留包
                  </Button>
                  {(rigInst.provenance === "salvaged" || hasHidden) && onRigConfig && (
                    <Button
                      small
                      disabled={working || eddies < 500}
                      onClick={() =>
                        void run(() =>
                          onRigConfig({
                            type: "cyberwareRigConfig",
                            action: "inspectDefects",
                            doc: doc.id,
                            instanceId: rigInst.instanceId,
                          }),
                        )
                      }
                    >
                      拆机排雷检测 · €$ 500
                    </Button>
                  )}
                  {revealed && onRigConfig && (
                    <Button
                      small
                      primary
                      disabled={working}
                      onClick={() =>
                        void run(() =>
                          onRigConfig({
                            type: "cyberwareRigConfig",
                            action: "fixDefect",
                            doc: doc.id,
                            instanceId: rigInst.instanceId,
                            defectId: revealed.id,
                          }),
                        )
                      }
                    >
                      根治已暴露暗伤
                    </Button>
                  )}
                </>
              );
            })()}
          </div>
        </div>
      );
    }

    return <div className={rip.emptyState}>当前筛选条件下没有可展示的义体。</div>;
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: 点击半透明遮罩关闭诊所，键盘 Esc 由 useLayer 负责
    // biome-ignore lint/a11y/useKeyWithClickEvents: Esc 已由 useLayer 注册
    <div
      className={styles.journalBackdrop}
      onClick={(e) => {
        if (e.target === e.currentTarget && !confirming && !working) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`义体医生${doc.name}`}
        className={rip.clinicModal}
      >
        <Panel as="div" title={`义体诊所 · ${doc.name}`} line="var(--cp-cyan)" frame>
          <div className={rip.clinicShell}>
            <header className={rip.clinicTop}>
              <div className={rip.docProfile}>
                <div className={rip.docAvatarBox}>
                  {(() => {
                    const keeperNpc = doc.keeperNpc ?? doc.id;
                    const docCard = view.npcs.find((n) => n.id === keeperNpc);
                    const docPortrait = portraitOf(
                      keeperNpc,
                      docCard
                        ? {
                            name: docCard.name,
                            pronoun: docCard.pronoun,
                            portraitId: docCard.portraitId,
                          }
                        : { name: doc.name },
                    );
                    const docImageId = saveImages?.bindings.npcs[keeperNpc] ?? null;
                    return docPortrait || docImageId ? (
                      <Portrait
                        imageId={docImageId}
                        assetId={docPortrait}
                        name={doc.name}
                        size="md"
                        line="var(--cp-cyan)"
                      />
                    ) : (
                      <>
                        <CellFrame />
                        <Asset id="map.poi.ripperdoc" height={28} tint="var(--cp-cyan)" />
                      </>
                    );
                  })()}
                </div>
                <div className={rip.docMeta}>
                  <span className={rip.docKicker}>{"RIPPERDOC // SURGERY TERMINAL"}</span>
                  <div className={rip.docBadges}>
                    <span className={rip.docBadge} data-tone={doc.blackMarket ? "warn" : "cyan"}>
                      {doc.blackMarket ? "黑市货源 · −20% 无保修" : "认证诊所"}
                    </span>
                    {doc.mood && (
                      <span
                        className={rip.docBadge}
                        data-tone={
                          doc.mood.factor === null || doc.mood.factor > 1 ? "bad" : "neutral"
                        }
                      >
                        {doc.mood.label}
                      </span>
                    )}
                    {doc.credit > 0 && (
                      <span className={rip.docBadge} data-tone={creditFrozen ? "bad" : "ok"}>
                        {creditFrozen ? "逾期冻结赊账" : `可赊 €$ ${money(availableCredit)}`}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className={rip.vitalsLine}>
                <div className={rip.vitalChip} data-tone="yellow">
                  <small>账户余额</small>
                  <b>€$ {money(eddies)}</b>
                </div>
                <div className={rip.vitalChip} data-tone={neuralRisk ? "bad" : "cyan"}>
                  <small>神经稳态</small>
                  <b>{view.humanity.stageLabel}</b>
                </div>
                {brokenCount > 0 && (
                  <button
                    type="button"
                    className={rip.vitalChipBtn}
                    data-tone="bad"
                    onClick={() => setCatFilter("installed")}
                  >
                    <small>待修义体</small>
                    <b>{brokenCount} 件 →</b>
                  </button>
                )}
                <Button small onClick={onClose}>
                  离开 · ESC
                </Button>
              </div>
            </header>

            {/* BodyRig 挂点供电与工况顶栏（取代旧版 NeuralLoadBar） */}
            <section
              className={rip.rigPowerBar}
              data-tone={
                hasCriticalHazard
                  ? "bad"
                  : telemetry.hazards.length > 0 || telemetry.power.offlineCount > 0
                    ? "warn"
                    : "ok"
              }
              aria-label="当前躯体供电与工况"
            >
              <CellFrame />
              <div className={rip.rigPowerLeft}>
                <span className={rip.rigKicker}>{"BODY-RIG //"}</span>
                <span className={rip.rigChassis}>
                  {cyberwareRules.CHASSIS_TYPE_LABELS[rig.chassisType]}
                </span>
                <span className={rip.rigKicker}>POWER</span>
                <span className={rip.rigPipTrack} aria-hidden>
                  {Array.from(
                    { length: Math.max(6, telemetry.power.maxPower) },
                    (_, i) => i + 1,
                  ).map((slotNum) => (
                    <span
                      key={`doc-pip-${slotNum}`}
                      className={rip.rigPip}
                      data-on={slotNum <= telemetry.power.onlineDraw}
                      data-warn={
                        telemetry.power.offlineCount > 0 && slotNum <= telemetry.power.onlineDraw
                          ? "true"
                          : undefined
                      }
                    />
                  ))}
                </span>
                <span
                  className={rip.rigPowerNum}
                  data-warn={telemetry.power.offlineCount > 0 ? "true" : undefined}
                >
                  {telemetry.power.onlineDraw}/{telemetry.power.maxPower}
                </span>
                {telemetry.power.offlineCount > 0 && (
                  <span className={rip.docBadge} data-tone="warn">
                    ⚡ {telemetry.power.offlineCount} 件休眠（超限不拦手术）
                  </span>
                )}
              </div>

              <div className={rip.rigPowerRight}>
                {firstStructuralHazard?.nodeId && (
                  <button
                    type="button"
                    className={rip.rigAlertChip}
                    data-tone="bad"
                    onClick={() => {
                      const nid = firstStructuralHazard.nodeId;
                      if (!nid) return;
                      const mid = nid === "pelvis" ? "pelvic_skeleton" : "shoulder_anchor";
                      setCatFilter("all");
                      setRegionFilter(regionForNode(nid));
                      setMountFilter({ nodeId: nid, mountId: mid });
                      setSelectedNodeId(nid);
                    }}
                  >
                    <span>⚠ {firstStructuralHazard.title}</span>
                    <span>一键筛补装 →</span>
                  </button>
                )}
              </div>
            </section>

            {doc.mood?.lock && (
              <div className={rip.debtBanner} role="alert">
                <CellFrame />
                <Asset id="notify.warning" height={18} tint="var(--cp-red)" />
                <span className={rip.debtText}>{doc.mood.lock}</span>
              </div>
            )}

            {doc.debt && (
              <div className={rip.debtBanner} role="status">
                <CellFrame />
                <Asset id="notify.warning" height={18} tint="var(--cp-red)" />
                <span className={rip.debtText}>
                  欠 {doc.name} <b>{money(doc.debt.amount)}</b> 欧元，
                  {doc.debt.overdue
                    ? `已逾期（原期限：${doc.debt.due}），须先还清才能继续赊账`
                    : doc.debt.due === "未约定期限"
                      ? "未约定还款期限"
                      : `最早还款期限：${doc.debt.due}`}
                </span>
                <Button
                  small
                  primary={doc.debt.amount <= eddies}
                  disabled={!onRepay || working || doc.debt.amount > eddies}
                  reason={doc.debt.amount > eddies ? "欧元不够" : undefined}
                  onClick={() => onRepay && void run(onRepay)}
                >
                  还清欠款
                </Button>
              </div>
            )}

            <nav className={rip.navSection} aria-label="诊所解剖挂点筛选">
              <div className={rip.catRows}>
                <div className={rip.catGroup}>
                  <span className={rip.catGroupLabel}>解剖节点</span>
                  <div className={rip.catTabs}>
                    <button
                      type="button"
                      className={rip.catTab}
                      aria-pressed={catFilter === "all" && regionFilter === "all" && !mountFilter}
                      onClick={() => {
                        setMountFilter(null);
                        setCatFilter("all");
                        setRegionFilter("all");
                      }}
                    >
                      全部货架
                    </button>
                    <button
                      type="button"
                      className={rip.catTab}
                      aria-pressed={catFilter === "installed"}
                      onClick={() => {
                        setMountFilter(null);
                        setRegionFilter("all");
                        setCatFilter("installed");
                      }}
                    >
                      <span>身上已装</span>
                      <span className={rip.catCount}>{rigInstalledRows.length}</span>
                    </button>
                    {view.cyberwareParts.length > 0 && (
                      <button
                        type="button"
                        className={rip.catTab}
                        aria-pressed={catFilter === "parts"}
                        onClick={() => {
                          setMountFilter(null);
                          setRegionFilter("all");
                          setCatFilter("parts");
                        }}
                      >
                        <span>自带零件</span>
                        <span className={rip.catCount}>{view.cyberwareParts.length}</span>
                      </button>
                    )}
                    {ANATOMY_REGIONS.map((reg) => {
                      const stat = regionStats.get(reg.id);
                      if (!stat || (stat.shelf === 0 && stat.installed === 0)) return null;
                      return (
                        <button
                          key={reg.id}
                          type="button"
                          className={rip.catTab}
                          aria-pressed={catFilter === "all" && regionFilter === reg.id}
                          onClick={() => {
                            setMountFilter(null);
                            setCatFilter("all");
                            setRegionFilter(reg.id);
                            setSelectedNodeId(reg.defaultNodeId);
                          }}
                        >
                          <span>{reg.label}</span>
                          {stat.hazard ? (
                            <span className={rip.nodeWarnDot}>⚠</span>
                          ) : stat.installed > 0 ? (
                            <span className={rip.catCount}>{stat.installed}</span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div className={rip.filterRow}>
                {catFilter !== "installed" && companions.length > 0 && (
                  <div className={rip.rarityRow} style={{ marginRight: 8 }}>
                    <button
                      type="button"
                      className={rip.filterChip}
                      aria-pressed={!targetCompanion}
                      onClick={() => setInstallForNpcId("")}
                    >
                      给自己装
                    </button>
                    {companions.map((comp) => (
                      <button
                        key={comp.id}
                        type="button"
                        className={rip.filterChip}
                        aria-pressed={targetCompanion?.id === comp.id}
                        onClick={() => setInstallForNpcId(comp.id)}
                      >
                        给 {comp.name} 装
                      </button>
                    ))}
                  </div>
                )}
                <div className={rip.rarityRow}>
                  <button
                    type="button"
                    className={rip.filterChip}
                    aria-pressed={gradeFilter === "all"}
                    onClick={() => setGradeFilter("all")}
                  >
                    全规格
                  </button>
                  {GRADE_ORDER.map((g) => (
                    <button
                      key={g}
                      type="button"
                      className={rip.filterChip}
                      aria-pressed={gradeFilter === g}
                      onClick={() => setGradeFilter((cur) => (cur === g ? "all" : g))}
                    >
                      {cyberwareRules.CYBERWARE_GRADE_LABELS[g]}
                    </button>
                  ))}
                  {catFilter !== "installed" && (
                    <>
                      <button
                        type="button"
                        className={rip.filterChip}
                        aria-pressed={onlyInStock}
                        onClick={() => setOnlyInStock((v) => !v)}
                      >
                        仅看现货
                      </button>
                      <button
                        type="button"
                        className={rip.filterChip}
                        aria-pressed={onlyAffordable}
                        onClick={() => setOnlyAffordable((v) => !v)}
                      >
                        仅看可负担
                      </button>
                    </>
                  )}
                  {hasActiveFilter && (
                    <button type="button" className={rip.resetFilterBtn} onClick={resetFilters}>
                      重置筛选
                    </button>
                  )}
                </div>

                <div className={rip.searchWrap}>
                  <CellFrame />
                  <span className={rip.searchSlash} aria-hidden="true">
                    /
                  </span>
                  <input
                    ref={searchRef}
                    type="search"
                    className={rip.searchInput}
                    aria-label="筛选义体名称或效果"
                    placeholder="检索义体名称 / 定位 / 效果…"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                  {query && (
                    <button
                      type="button"
                      className={rip.searchClear}
                      aria-label="清空检索"
                      onClick={() => {
                        setQuery("");
                        searchRef.current?.focus();
                      }}
                    >
                      ×
                    </button>
                  )}
                </div>
              </div>
            </nav>

            <div className={`${rip.clinicSplit} ${quotes.stack}`}>
              <div className={rip.leftCol}>
                {catFilter === "all" &&
                  !targetCompanion &&
                  regionFilter !== "all" &&
                  regionFilter !== "fbc" &&
                  (() => {
                    const regDef = ANATOMY_REGIONS.find((r) => r.id === regionFilter);
                    const regionNodes = (regDef?.nodeIds ?? [])
                      .map((nid) => rig.nodes[nid])
                      .filter((n): n is cyberwareRules.BodyNode => Boolean(n));
                    const clinicNode =
                      regionNodes.find((n) => n.id === (mountFilter?.nodeId ?? selectedNodeId)) ??
                      regionNodes[0];
                    if (!clinicNode) return null;
                    const mounts = Object.values(clinicNode.mounts);
                    const nodeHazards = telemetry.hazards.filter((h) => h.nodeId === clinicNode.id);
                    return (
                      <section
                        className={rip.mountStrip}
                        aria-label={`${clinicNode.label}实时挂点槽位`}
                      >
                        <div className={rip.mountStripHead}>
                          <div className={rip.mountNodeTabs}>
                            {regionNodes.length > 1 ? (
                              regionNodes.map((n) => {
                                const active = n.id === clinicNode.id;
                                const nHazard = telemetry.hazards.some((h) => h.nodeId === n.id);
                                return (
                                  <button
                                    key={n.id}
                                    type="button"
                                    className={rip.mountNodeTab}
                                    aria-pressed={active}
                                    onClick={() => {
                                      setSelectedNodeId(n.id);
                                      setMountFilter((prev) =>
                                        prev && n.mounts[prev.mountId]
                                          ? { nodeId: n.id, mountId: prev.mountId }
                                          : null,
                                      );
                                    }}
                                  >
                                    <span>{n.label}</span>
                                    {nHazard && <span className={rip.nodeWarnDot}>⚠</span>}
                                  </button>
                                );
                              })
                            ) : (
                              <strong className={rip.mountNodeTitle}>{clinicNode.label}</strong>
                            )}
                            <span className={rip.mountTissueTag}>
                              {cyberwareRules.TISSUE_STATE_LABELS[clinicNode.tissueState]}
                            </span>
                          </div>
                          {mountFilter && (
                            <button
                              type="button"
                              className={rip.mountResetBtn}
                              onClick={() => setMountFilter(null)}
                            >
                              看本部位全部挂点
                            </button>
                          )}
                        </div>
                        {nodeHazards.length > 0 && (
                          <div className={rip.mountHazardLine}>
                            ⚠ {nodeHazards.map((h) => h.title).join("；")}
                          </div>
                        )}
                        <div className={rip.mountPillRow}>
                          {mounts.map((m) => {
                            const active =
                              mountFilter?.nodeId === clinicNode.id &&
                              mountFilter?.mountId === m.id;
                            const usedVol = cyberwareRules.usedMountVolume(rig, m);
                            const isBay = m.kind === "bay" || m.kind === "aux";
                            const firstInst = m.installedItemIds[0]
                              ? rig.items[m.installedItemIds[0]]
                              : undefined;
                            const firstName = firstInst
                              ? (rigModels.get(firstInst.modelId)?.name ??
                                cyberwareRules.archetypeOf(firstInst.archetypeId)?.name ??
                                firstInst.modelId)
                              : null;
                            const isChild = Boolean(m.spawnedByItemId);
                            return (
                              <button
                                key={m.id}
                                type="button"
                                className={rip.mountPill}
                                data-child={isChild ? "true" : undefined}
                                data-filled={m.installedItemIds.length > 0 ? "true" : undefined}
                                aria-pressed={active}
                                onClick={() => {
                                  setSelectedNodeId(clinicNode.id);
                                  setMountFilter(
                                    active ? null : { nodeId: clinicNode.id, mountId: m.id },
                                  );
                                }}
                              >
                                <span className={rip.mountPillTop}>
                                  <span>
                                    {isChild ? "↳ " : ""}
                                    {m.label}
                                  </span>
                                  <span className={rip.mountPillCap}>
                                    {isBay
                                      ? `${usedVol}/${m.capacity}`
                                      : m.installedItemIds.length > 0
                                        ? "1/1"
                                        : "0/1"}
                                  </span>
                                </span>
                                <span className={rip.mountPillSub}>
                                  {firstName
                                    ? m.installedItemIds.length > 1
                                      ? `${firstName} +${m.installedItemIds.length - 1}`
                                      : firstName
                                    : m.operation === "modular"
                                      ? "空 · 快拆"
                                      : "空 · 手术"}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </section>
                    );
                  })()}

                {mountFilter && (
                  <div className={rip.debtBanner} role="status">
                    <CellFrame />
                    <span className={rip.debtText}>
                      精准适配挂点：
                      <b>
                        {rig.nodes[mountFilter.nodeId]?.label ?? mountFilter.nodeId} ·{" "}
                        {rig.nodes[mountFilter.nodeId]?.mounts[mountFilter.mountId]?.label ??
                          mountFilter.mountId}
                      </b>
                      （仅显示可装入此挂点的义体）
                    </span>
                    <Button small onClick={() => setMountFilter(null)}>
                      显示全部货架
                    </Button>
                  </div>
                )}

                {catFilter === "parts" && (
                  <section className={rip.groupSection}>
                    <h3 className={rip.groupTitle} data-installed>
                      <span>随身自带零件（{view.cyberwareParts.length}）</span>
                    </h3>
                    {view.cyberwareParts.length === 0 ? (
                      <div className={rip.emptyState}>背包里没有自带义体零件。</div>
                    ) : (
                      <ul className={rip.cardList}>
                        {view.cyberwareParts.map((part) => {
                          const arch = part.archetypeId
                            ? cyberwareRules.archetypeOf(part.archetypeId)
                            : undefined;
                          const nodeId =
                            arch?.allowedNodes.find(
                              (nid) => nid !== "*" && Boolean(rig.nodes[nid]?.mounts[arch.mountId]),
                            ) ??
                            Object.values(rig.nodes).find((n) =>
                              arch ? Boolean(n.mounts[arch.mountId]) : false,
                            )?.id;
                          return (
                            <li key={part.id} className={rip.card} data-installed-card="">
                              <CellFrame />
                              <div className={rip.cardMain}>
                                <CyberItemCell
                                  id={part.model}
                                  name={part.name}
                                  rarity={part.rarity ?? undefined}
                                  broken={part.condition !== "intact"}
                                  size={42}
                                />
                                <span className={rip.cardInfo}>
                                  <span className={rip.cardNameRow}>
                                    <strong className={rip.cardName}>{part.name}</strong>
                                    <span
                                      className={rip.cardBadge}
                                      data-tone={part.condition === "intact" ? "ok" : "bad"}
                                    >
                                      {part.condition === "intact" ? "完好自带" : "已损毁"}
                                    </span>
                                  </span>
                                  <span className={rip.cardTags}>
                                    {part.gradeLabel && (
                                      <span className={rip.cardMetaTag}>{part.gradeLabel}</span>
                                    )}
                                    {nodeId && (
                                      <span className={rip.cardMetaTag}>
                                        适配：{rig.nodes[nodeId]?.label ?? nodeId}
                                      </span>
                                    )}
                                  </span>
                                  {part.ability && (
                                    <span className={rip.cardSnippet}>{part.ability}</span>
                                  )}
                                </span>
                              </div>
                              <div className={rip.cardActions}>
                                <Button
                                  small
                                  primary
                                  disabled={
                                    !onRigInstall ||
                                    working ||
                                    part.condition !== "intact" ||
                                    !nodeId
                                  }
                                  onClick={() =>
                                    onRigInstall &&
                                    nodeId &&
                                    void run(() =>
                                      onRigInstall({
                                        type: "cyberwareRigInstall",
                                        doc: doc.id,
                                        part: part.id,
                                        modelId: part.model,
                                        nodeId,
                                        mountId: arch?.mountId,
                                        disposition: "keep",
                                      }),
                                    )
                                  }
                                >
                                  手术装回
                                </Button>
                                {part.condition !== "scrapped" && onRigConfig && (
                                  <Button
                                    small
                                    disabled={working}
                                    onClick={() =>
                                      void run(() =>
                                        onRigConfig({
                                          type: "cyberwareRigConfig",
                                          action: "sellPart",
                                          doc: doc.id,
                                          part: part.id,
                                        }),
                                      )
                                    }
                                  >
                                    卖出（+€${" "}
                                    {money(
                                      part.condition === "intact"
                                        ? Math.max(100, Math.round((part.price * 0.2) / 100) * 100)
                                        : Math.max(
                                            100,
                                            Math.round((part.price * 0.08) / 100) * 100,
                                          ),
                                    )}
                                    ）
                                  </Button>
                                )}
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </section>
                )}

                {filteredInstalled.length > 0 && (
                  <section className={rip.groupSection}>
                    <h3 className={rip.groupTitle} data-installed>
                      <span>身上已装义体（{filteredInstalled.length}）</span>
                    </h3>
                    <ul className={rip.cardList}>
                      {filteredInstalled.map((c) => {
                        const isSelected = inspectedInstalled?.instanceId === c.instanceId;
                        const rarityTint = rarityTintOf(c.rarity, c.iconic);
                        const repairPrice = doc.repair[c.id];
                        const buyback = doc.buyback[c.id] ?? 0;
                        return (
                          <li
                            key={c.instanceId}
                            className={rip.card}
                            data-selected={isSelected || undefined}
                            data-broken={c.broken || undefined}
                            data-installed-card=""
                            style={{ "--rarity": rarityTint } as CSSProperties}
                          >
                            <CellFrame />
                            <button
                              type="button"
                              className={rip.cardMain}
                              onClick={() => selectCard({ kind: "installed", id: c.instanceId })}
                            >
                              <CyberItemCell
                                id={c.id}
                                name={c.name}
                                slot={c.slot}
                                rarity={c.rarity ?? undefined}
                                iconic={c.iconic}
                                broken={c.broken}
                                on={c.online}
                                size={42}
                              />
                              <span className={rip.cardInfo}>
                                <span className={rip.cardNameRow}>
                                  <strong className={rip.cardName}>{c.name}</strong>
                                  <span
                                    className={rip.cardBadge}
                                    data-tone={c.broken ? "bad" : !c.online ? "warn" : "ok"}
                                  >
                                    {c.broken ? "已损毁" : !c.online ? "休眠" : "在线"}
                                  </span>
                                </span>
                                <span className={rip.cardTags}>
                                  <span className={rip.cardRarityTag} style={{ color: rarityTint }}>
                                    {c.gradeLabel}
                                  </span>
                                  <span className={rip.cardMetaTag}>
                                    {c.nodeLabel} · {c.mountLabel}
                                  </span>
                                  {c.powerDraw > 0 && (
                                    <span className={rip.cardLoadTag}>⚡{c.powerDraw}</span>
                                  )}
                                </span>
                                {c.ability && <span className={rip.cardSnippet}>{c.ability}</span>}
                              </span>
                            </button>
                            <div className={rip.cardActions}>
                              {repairPrice !== undefined && (
                                <Button
                                  small
                                  primary
                                  disabled={!onRepair || working || repairPrice > eddies}
                                  reason={repairPrice > eddies ? "欧元不够" : undefined}
                                  onClick={() => onRepair && void run(() => onRepair(c.id))}
                                >
                                  修好（{money(repairPrice)}）
                                </Button>
                              )}
                              <Button
                                small
                                disabled={(!onRigRemove && !onRemove) || working}
                                onClick={() =>
                                  void run(() =>
                                    onRigRemove
                                      ? onRigRemove({
                                          type: "cyberwareRigRemove",
                                          doc: doc.id,
                                          instanceId: c.instanceId,
                                          disposition: "sell",
                                        })
                                      : onRemove
                                        ? onRemove(c.id, { disposition: "sell" })
                                        : Promise.resolve(),
                                  )
                                }
                              >
                                {buyback > 0 ? `卸下（+${money(buyback)}）` : "卸下"}
                              </Button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                )}

                {catFilter !== "installed" &&
                  catFilter !== "parts" &&
                  (groupedShelf.length === 0 ? (
                    <div className={rip.emptyState}>
                      当前筛选条件在{doc.name}的货架里没有匹配的义体。
                    </div>
                  ) : (
                    groupedShelf.map(([cat, label, items]) => {
                      const rows = foldShelfItems(items);
                      return (
                        <section key={cat} className={rip.groupSection}>
                          <h3 className={rip.groupTitle}>{label}</h3>
                          <ul className={rip.cardList}>
                            {rows.map(({ active: item, groupId, variants }) => {
                              const isSelected = inspectedShelf?.id === item.id;
                              const rarityTint = rarityTintOf(item.rarity, item.iconic);
                              const { replaces: replaceName, locked: lockMsg } = item;
                              const plan = mountPlanFor(item);
                              const cardShort = item.price > eddies;
                              const cardCredit =
                                cardShort &&
                                !creditFrozen &&
                                item.price - eddies <= availableCredit;
                              const cardLocked = targetCompanion
                                ? lockMsg
                                : item.inStock < 1
                                  ? "诊所暂无现货"
                                  : null;
                              return (
                                <li
                                  key={groupId ?? item.id}
                                  className={rip.card}
                                  data-selected={isSelected || undefined}
                                  data-locked={cardLocked !== null || undefined}
                                  style={{ "--rarity": rarityTint } as CSSProperties}
                                >
                                  <CellFrame />
                                  <button
                                    type="button"
                                    className={rip.cardMain}
                                    onClick={() => selectCard({ kind: "shelf", id: item.id })}
                                  >
                                    <CyberItemCell
                                      id={item.id}
                                      name={item.name}
                                      slot={item.slot}
                                      rarity={item.rarity}
                                      iconic={item.iconic}
                                      on={plan.installedNodes.length > 0}
                                      size={44}
                                    />
                                    <span className={rip.cardInfo}>
                                      <span className={rip.cardNameRow}>
                                        <strong className={rip.cardName}>{item.name}</strong>
                                        {plan.fullyInstalled ? (
                                          <span className={rip.cardBadge} data-tone="ok">
                                            已装满
                                          </span>
                                        ) : plan.installedNodes.length > 0 ? (
                                          <span className={rip.cardBadge} data-tone="cyan">
                                            已装 {plan.installedNodes.length}/
                                            {plan.allowedNodes.length}
                                          </span>
                                        ) : replaceName ? (
                                          <span className={rip.cardBadge} data-tone="cyan">
                                            ⇄ 换下 {replaceName}
                                          </span>
                                        ) : null}
                                      </span>
                                      <span className={rip.cardTags}>
                                        <span
                                          className={rip.cardRarityTag}
                                          style={{ color: rarityTint }}
                                        >
                                          {item.gradeLabel}
                                        </span>
                                        <span className={rip.cardLoadTag}>
                                          {item.powerDraw > 0 ? `⚡${item.powerDraw}` : "无源"} ·
                                          容积 {item.volumeCost}
                                        </span>
                                        <span
                                          className={rip.cardMetaTag}
                                          data-tone={item.inStock > 0 ? undefined : "bad"}
                                        >
                                          {item.inStock > 0 ? `现货 ${item.inStock}` : "缺货"}
                                        </span>
                                      </span>
                                      {item.ability && (
                                        <span className={rip.cardSnippet}>{item.ability}</span>
                                      )}
                                      {cardLocked && <p className={rip.lockNote}>{cardLocked}</p>}
                                    </span>
                                  </button>
                                  <div className={rip.cardRight}>
                                    <div className={rip.priceBlock}>
                                      <span
                                        className={rip.priceMain}
                                        data-credit={cardCredit || undefined}
                                        data-short={(cardShort && !cardCredit) || undefined}
                                      >
                                        €$ {money(item.price)}
                                      </span>
                                      {item.tradeIn > 0 &&
                                        replaceName &&
                                        plan.installedNodes.length === 0 && (
                                          <span className={rip.priceSub}>
                                            抵后 {money(item.net)}
                                          </span>
                                        )}
                                    </div>
                                    {!plan.fullyInstalled && (
                                      <Button
                                        small
                                        disabled={
                                          (targetCompanion ? !onBuy : !onRigInstall && !onBuy) ||
                                          working ||
                                          cardLocked !== null ||
                                          (cardShort && !cardCredit)
                                        }
                                        reason={
                                          cardLocked ??
                                          (cardShort && !cardCredit ? shortReason : undefined)
                                        }
                                        onClick={() => {
                                          selectCard({ kind: "shelf", id: item.id });
                                          setSelectedNodeId(plan.chosenNodeId);
                                          setConfirming({ item, nodeId: plan.chosenNodeId });
                                        }}
                                      >
                                        {cardCredit ? "赊账装上" : "装上"}
                                      </Button>
                                    )}
                                  </div>
                                  {groupId && variants && (
                                    <fieldset
                                      className={rip.variantRow}
                                      aria-label={`${item.name}元素变体`}
                                    >
                                      {variants.map((v) => (
                                        <button
                                          key={v.key}
                                          type="button"
                                          className={rip.variantPill}
                                          data-active={v.item.id === item.id || undefined}
                                          onClick={() => {
                                            setVariantChoice((prev) => ({
                                              ...prev,
                                              [groupId]: v.key,
                                            }));
                                            setFocus({ kind: "shelf", id: v.item.id });
                                          }}
                                        >
                                          {cyberwareRules.ELEMENT_VARIANT_LABELS[v.key]}
                                        </button>
                                      ))}
                                    </fieldset>
                                  )}
                                </li>
                              );
                            })}
                          </ul>
                        </section>
                      );
                    })
                  ))}
              </div>

              <aside ref={inspectorRef} className={rip.rightCol} aria-label="手术详情预览">
                {renderInspector()}
              </aside>
            </div>
          </div>
        </Panel>
      </div>

      {confirming && (
        <Dialog
          title={
            targetCompanion
              ? `为同行同伴 ${targetCompanion.name} 安装${confirming.item.name}？`
              : `装入「${rig.nodes[confirming.nodeId]?.label ?? confirming.nodeId}」：${confirming.item.name}？`
          }
          tone="info"
          onClose={() => setConfirming(null)}
          actions={
            <>
              <Button
                primary
                disabled={
                  working ||
                  (targetCompanion
                    ? !onBuy || confirming.item.locked !== null || eddies < confirming.item.price
                    : (!onRigInstall && !onBuy) ||
                      confirming.item.inStock < 1 ||
                      (owed > 0 && (creditFrozen || owed > availableCredit)))
                }
                onClick={() =>
                  void run(() => {
                    if (targetCompanion) {
                      return onBuy
                        ? onBuy(confirming.item.id, false, { forNpc: targetCompanion.id })
                        : Promise.resolve();
                    }
                    if (onRigInstall) {
                      return onRigInstall({
                        type: "cyberwareRigInstall",
                        doc: doc.id,
                        modelId: confirming.item.id,
                        nodeId: confirming.nodeId,
                        mountId: confirming.item.mountId,
                        replaceInstanceIds:
                          confirmingPreview?.blockers.map((b) => b.instanceId) ?? [],
                        disposition: oldDisposition,
                        ...(owed > 0 ? { credit: true } : {}),
                      });
                    }
                    return onBuy
                      ? onBuy(confirming.item.id, owed > 0, {
                          ...(confirming.item.replacesId
                            ? { replace: confirming.item.replacesId, disposition: oldDisposition }
                            : {}),
                        })
                      : Promise.resolve();
                  })
                }
              >
                {working
                  ? "装着呢…"
                  : targetCompanion
                    ? `付 ${money(confirming.item.price)} 欧元给 ${targetCompanion.name} 装`
                    : owed > 0
                      ? `付 ${money(eddies)}，赊 ${money(owed)}`
                      : `付 ${money(confirmingNet)} 欧元`}
              </Button>
              <Button onClick={() => setConfirming(null)}>再想想</Button>
            </>
          }
        >
          <p>
            目标挂点：{rig.nodes[confirming.nodeId]?.label ?? confirming.nodeId} ·{" "}
            {rig.nodes[confirming.nodeId]?.mounts[confirming.item.mountId]?.label ??
              confirming.item.mountId}
            {" ｜ "}
            {confirming.item.gradeLabel} · ⚡{confirming.item.powerDraw} · 容积{" "}
            {confirming.item.volumeCost}
          </p>
          <p>{confirming.item.ability}</p>
          {confirmingPreview && confirmingPreview.blockers.length > 0 && !targetCompanion && (
            <div>
              <p>
                换下旧件：
                {confirmingPreview.blockers
                  .map((b) => rigModels.get(b.modelId)?.name ?? b.modelId)
                  .join("、")}
                {oldDisposition === "sell"
                  ? `（折抵 ${money(confirmingTradeIn)} 欧元）`
                  : "（无菌拆下收入背包保留，不折抵）"}
              </p>
              <div style={{ display: "flex", gap: 6, marginTop: 4 }}>
                <Button
                  small
                  primary={oldDisposition === "sell"}
                  onClick={() => setOldDisposition("sell")}
                >
                  折抵回收（−€$ {money(confirmingTradeIn)}）
                </Button>
                <Button
                  small
                  primary={oldDisposition === "keep"}
                  onClick={() => setOldDisposition("keep")}
                >
                  拆下保留进背包
                </Button>
              </div>
            </div>
          )}
          {confirmingPreview?.addedHazards && confirmingPreview.addedHazards.length > 0 && (
            <p>强装提示：{confirmingPreview.addedHazards.map((h) => h.title).join("；")}</p>
          )}
          {!targetCompanion && owed > 0 && (
            <p>
              将向 {doc.name} 赊账 {money(owed)} 欧元
              {doc.creditDays ? `，约定 ${doc.creditDays} 天内归还` : ""}。
            </p>
          )}
        </Dialog>
      )}
    </div>
  );
}
