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
import { LooseMountPicker } from "./LooseMountPicker";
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
  { id: "head_brain", label: "大脑", nodeIds: ["head_brain"], defaultNodeId: "head_brain" },
  { id: "eyes", label: "义眼", nodeIds: ["left_eye", "right_eye"], defaultNodeId: "left_eye" },
  { id: "face_sense", label: "面容", nodeIds: ["face_sense"], defaultNodeId: "face_sense" },
  { id: "spine", label: "脊柱", nodeIds: ["spine"], defaultNodeId: "spine" },
  { id: "torso", label: "躯干", nodeIds: ["torso"], defaultNodeId: "torso" },
  {
    id: "arms",
    label: "上肢",
    nodeIds: ["left_arm", "right_arm", "extra_arm_l", "extra_arm_r"],
    defaultNodeId: "left_arm",
  },
  { id: "pelvis", label: "骨盆", nodeIds: ["pelvis", "tail"], defaultNodeId: "pelvis" },
  {
    id: "legs",
    label: "下肢",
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
    return item.offers.some((offer) => def.nodeIds.includes(offer.nodeId));
  }
  return item.allowedNodes.some((nid) => def.nodeIds.includes(nid));
}

function money(n: number): string {
  return n.toLocaleString("en-US");
}

function formatDuration(minutes: number): string {
  if (minutes <= 0) return "即时完成";
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = minutes / 60;
  return `${Number.isInteger(hours) ? hours : hours.toFixed(1)} 小时`;
}

function mountLabelFor(rig: cyberwareRules.BodyRig, nodeId: string, mountId: string): string {
  return (
    rig.nodes[nodeId]?.mounts[mountId]?.label ??
    cyberwareRules.findMountCatalogEntry(nodeId, mountId)?.mount.label ??
    (mountId === "chassis_frame" ? "全机械机架底盘" : mountId)
  );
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
  onRepay,
  onRepair,
  onRemoveCompanion,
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
          readonly nodeId?: string;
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
  readonly onRepay?: (() => Promise<void>) | undefined;
  readonly onRepair?:
    | ((id: string, instanceId?: string, part?: string) => Promise<void>)
    | undefined;
  readonly onRemoveCompanion?:
    | ((forNpc: string, id: string, nodeId: string, disposition: "sell" | "keep") => Promise<void>)
    | undefined;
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
    setSelectedNodeId("");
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
  const [fbcKeepIds, setFbcKeepIds] = useState<readonly string[]>([]);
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
  const brokenCount = Object.values(rig.items).filter((c) => c.integrity !== "intact").length;
  const neuralRisk = view.humanity.stage !== "stable" && !view.humanity.suppressed;
  const hasCriticalHazard = telemetry.hazards.some((h) => h.severity === "critical");

  const region = ANATOMY_REGIONS.find((r) => r.id === regionFilter);
  const selected = mountFilter?.nodeId ?? selectedNodeId;
  const targetNode =
    region && !region.isFbc && !targetCompanion
      ? region.nodeIds.includes(selected) && rig.nodes[selected]
        ? selected
        : region.defaultNodeId
      : "";

  const chooseNode = (id: string) => {
    setSelectedNodeId(id);
    if (regionFilter !== "all") setRegionFilter(regionForNode(id));
    setMountFilter((prev) =>
      prev && rig.nodes[id]?.mounts[prev.mountId] ? { nodeId: id, mountId: prev.mountId } : null,
    );
  };

  // 货架、报价和下单始终使用同一侧。全部货架未指定侧别时才采用空位推荐。
  const quotedShelf = useMemo(
    () =>
      doc.shelf.map((item) => {
        if (targetCompanion) {
          const target = item.companionTargets[targetCompanion.id];
          return {
            ...item,
            nodeId: target?.nodeId ?? item.nodeId,
            installed: false,
            installedNodes: [],
            net: item.price,
            tradeIn: 0,
            replaces: null,
            replacesId: null,
            replaceInstanceIds: [],
            locked:
              doc.companionLock ??
              (item.inStock < 1
                ? "诊所没有这件义体的实际现货"
                : target
                  ? target.locked
                  : "同伴不在场"),
          };
        }
        const offer = item.offers.find((o) => o.nodeId === (targetNode || selected));
        return offer
          ? { ...item, ...offer, installed: item.installedNodes.includes(offer.nodeId) }
          : item;
      }),
    [doc.shelf, doc.companionLock, targetCompanion, targetNode, selected],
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
  const openConfirm = (item: ShelfItem, nodeId: string) => {
    setOldDisposition("sell");
    if (!targetCompanion && item.mountId === "chassis_frame") {
      const arch = cyberwareRules.archetypeOf(item.archetypeId);
      if (arch?.fbcChassis && arch.fbcChassis !== "human") {
        setFbcKeepIds(
          cyberwareRules.fbcTransferableItems(rig, arch.fbcChassis).map((i) => i.instanceId),
        );
      } else {
        setFbcKeepIds([]);
      }
    } else {
      setFbcKeepIds([]);
    }
    setConfirming({ item, nodeId });
  };

  const confirmingPreview = useMemo(() => {
    if (!confirming || targetCompanion) return null;
    return cyberwareRules.previewInstallOnRig(
      rig,
      {
        modelId: confirming.item.id,
        archetypeId: confirming.item.archetypeId,
        nodeId: confirming.nodeId,
        replaceInstanceIds: confirming.item.replaceInstanceIds,
        mountId: confirming.item.mountId,
        allowedNodes: confirming.item.allowedNodes,
        volumeCost: confirming.item.volumeCost,
        provenance: doc.blackMarket ? "salvaged" : "factory",
        ...(confirming.item.mountId === "chassis_frame" ? { keepModularIds: fbcKeepIds } : {}),
      },
      rigModels,
    );
  }, [confirming, targetCompanion, rig, doc.blackMarket, rigModels, fbcKeepIds]);

  const saleValue = confirming?.item.tradeIn ?? 0;
  const confirmingTradeIn = oldDisposition === "sell" ? saleValue : 0;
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
      if (def.isFbc) {
        installed = Object.values(rig.items).filter((i) => i.mountId === "chassis_frame").length;
      } else {
        for (const nid of def.nodeIds) {
          const sum = telemetry.nodes.find((n) => n.id === nid);
          if (sum) {
            installed += sum.itemCount;
            if (sum.hazardCount > 0 || sum.cascadeDisabled) hazard = true;
          }
        }
      }
      const shelf = doc.shelf.filter((item) => matchesRegion(item, def.id)).length;
      map.set(def.id, { installed, shelf, hazard });
    }
    return map;
  }, [doc.shelf, rig.items, telemetry.nodes]);

  const cyberById = useMemo(() => new Map(view.cyberware.map((c) => [c.id, c])), [view.cyberware]);
  const partList = (items: readonly cyberwareRules.InstalledItem[]) =>
    items
      .map(
        (i) =>
          `${rig.nodes[i.nodeId]?.label ?? i.nodeId} · ${cyberById.get(i.modelId)?.name ?? i.modelId}`,
      )
      .join("、") || "无";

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
        status:
          telemetry.availability[inst.instanceId] ?? cyberwareRules.itemAvailability(rig, inst),
        broken,
        volumeCost: inst.volumeCost,
      };
    });
  }, [rig, cyberById, telemetry.availability]);

  const filteredInstalled = useMemo(() => {
    if (mountFilter || catFilter === "parts" || (targetCompanion && catFilter !== "installed"))
      return [];
    return rigInstalledRows.filter((row) => {
      if (targetNode && row.nodeId !== targetNode) return false;
      if (regionFilter !== "all" && catFilter !== "installed") {
        const reg = ANATOMY_REGIONS.find((r) => r.id === regionFilter);
        if (reg?.isFbc) {
          if (row.inst.mountId !== "chassis_frame") return false;
        } else if (reg && !reg.nodeIds.includes(row.nodeId)) {
          return false;
        }
      }
      if (gradeFilter !== "all" && row.grade !== gradeFilter) return false;
      if (!normalizedQuery) return true;
      return `${row.name} ${row.nodeLabel} ${row.mountLabel} ${row.gradeLabel} ${row.ability ?? ""}`
        .toLowerCase()
        .includes(normalizedQuery);
    });
  }, [
    rigInstalledRows,
    targetCompanion,
    catFilter,
    regionFilter,
    mountFilter,
    gradeFilter,
    normalizedQuery,
    targetNode,
  ]);

  const filteredShelf = useMemo(() => {
    if (catFilter === "installed" || catFilter === "parts") return [];
    return quotedShelf.filter((item) => {
      if (targetNode && item.nodeId !== targetNode) {
        // 机械尾尚未安装时，在骨盆页展示带有明确前置提示的尾端件，不允许下单。
        if (
          !(
            targetNode === "pelvis" &&
            !rig.nodes.tail &&
            item.mountId === "tail_tip" &&
            item.locked
          )
        )
          return false;
      }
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
      const mount = mountLabelFor(rig, item.nodeId, item.mountId);
      const arch = cyberwareRules.archetypeOf(item.archetypeId);
      const extensions = [...(arch?.spawnsMounts ?? []), ...(arch?.spawnsNodes ?? [])]
        .map((m) => m.label)
        .join(" ");
      return `${item.name} ${item.categoryLabel} ${item.gradeLabel} ${mount} ${extensions} ${item.ability}`
        .toLowerCase()
        .includes(normalizedQuery);
    });
  }, [
    quotedShelf,
    targetNode,
    rig,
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
  const companionInstalledList = targetCompanion
    ? (doc.companionInstalled[targetCompanion.id] ?? [])
    : [];
  const activeCompanionInstalled =
    targetCompanion && catFilter === "installed" && focus?.kind === "installed"
      ? companionInstalledList.find((i) => i.instanceId === focus.id || i.id === focus.id)
      : undefined;
  const activeInstalled =
    !targetCompanion && focus?.kind === "installed"
      ? filteredInstalled.find((i) => i.instanceId === focus.id || i.id === focus.id)
      : undefined;

  const fallbackShelf =
    !activeShelf && !activeInstalled && !activeCompanionInstalled ? filteredShelf[0] : undefined;
  const fallbackInstalled =
    !targetCompanion && !activeShelf && !activeInstalled && !fallbackShelf
      ? filteredInstalled[0]
      : undefined;
  const fallbackCompanionInstalled =
    targetCompanion && catFilter === "installed" && !activeCompanionInstalled
      ? companionInstalledList[0]
      : undefined;

  const inspectedShelf = activeShelf ?? fallbackShelf;
  const inspectedInstalled = !inspectedShelf ? (activeInstalled ?? fallbackInstalled) : undefined;
  const inspectedCompanionInstalled =
    targetCompanion && catFilter === "installed"
      ? (activeCompanionInstalled ?? fallbackCompanionInstalled)
      : undefined;

  const groupedShelf = groupShelfByCategory(filteredShelf);

  const foldShelfItems = (items: readonly ShelfItem[]) =>
    cyberwareRules.foldCyberwareVariants(items, {
      disabled: normalizedQuery.length > 0,
      chosen: variantChoice,
      isPreferred: (item) => item.installed,
    });

  const renderPartActions = (inst: cyberwareRules.InstalledItem, compact = false) => {
    const { modelId, instanceId, mountId, integrity } = inst;
    const repairPrice = doc.repair[instanceId];
    const removeFee = doc.removeFee[instanceId] ?? 0;
    const buyback = doc.buyback[modelId] ?? 0;
    const destroyed = integrity === "destroyed";
    const remove = (disposition: "keep" | "sell" | "scrap") => {
      if (onRigRemove)
        void run(() =>
          onRigRemove({ type: "cyberwareRigRemove", doc: doc.id, instanceId, disposition }),
        );
    };
    return (
      <>
        {repairPrice !== undefined && (
          <Button
            small={compact}
            primary
            disabled={!onRepair || working || repairPrice > eddies}
            reason={repairPrice > eddies ? "欧元不够" : undefined}
            onClick={() => onRepair && void run(() => onRepair(modelId, instanceId))}
          >
            修好 · €$ {money(repairPrice)}
          </Button>
        )}
        {mountId === "chassis_frame" ? (
          <small>全身机架只能换壳</small>
        ) : destroyed ? (
          <Button
            small={compact}
            disabled={!onRigRemove || working || removeFee > eddies}
            reason={removeFee > eddies ? "欧元不够" : undefined}
            onClick={() => remove("scrap")}
          >
            清理报废件{removeFee > 0 ? ` · €$ ${money(removeFee)}` : ""}
          </Button>
        ) : (
          <>
            {buyback > 0 && (
              <Button
                small={compact}
                disabled={!onRigRemove || working}
                onClick={() => remove("sell")}
              >
                {compact
                  ? `卸下（+${money(buyback)}）`
                  : `拆下（${rig.nodes[inst.nodeId]?.label ?? inst.nodeId}）并回收 €$ ${money(buyback)}`}
              </Button>
            )}
            {(!compact || !buyback) && (
              <Button
                small={compact}
                disabled={!onRigRemove || working || removeFee > eddies}
                reason={removeFee > eddies ? "欧元不够" : undefined}
                onClick={() => remove("keep")}
              >
                无菌拆下留包{removeFee > 0 ? ` · €$ ${money(removeFee)}` : ""}
              </Button>
            )}
          </>
        )}
      </>
    );
  };

  const renderInspector = () => {
    if (inspectedShelf) {
      const item = inspectedShelf;
      const art = itemArtOf(item.id);
      const rarityTint = rarityTintOf(item.rarity, item.iconic);
      const short = item.net > eddies;
      const credit = short && creditable(item);
      const { replaces: replaceName, locked: effectiveLock } = item;
      const { installedNodes, nodeId: chosenNodeId } = item;
      const allowedNodes = item.offers.filter((o) => rig.nodes[o.nodeId]).map((o) => o.nodeId);
      const chosenLabel = targetCompanion
        ? (item.companionTargets[targetCompanion.id]?.label ?? "暂无适配部位")
        : (rig.nodes[chosenNodeId]?.label ??
          (chosenNodeId === "tail" ? "机械尾" : item.categoryLabel));
      const mounted =
        !targetCompanion &&
        Object.values(rig.items).find(
          (inst) => inst.modelId === item.id && inst.nodeId === chosenNodeId,
        );
      const targetMountLabel = mountLabelFor(rig, chosenNodeId, item.mountId);
      const rigPreview = !targetCompanion
        ? cyberwareRules.previewInstallOnRig(
            rig,
            {
              modelId: item.id,
              archetypeId: item.archetypeId,
              nodeId: chosenNodeId,
              replaceInstanceIds: item.replaceInstanceIds,
              mountId: item.mountId,
              allowedNodes: item.allowedNodes,
              volumeCost: item.volumeCost,
              provenance: doc.blackMarket ? "salvaged" : "factory",
            },
            rigModels,
          )
        : null;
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
                {chosenLabel} · {targetMountLabel}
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
          </div>

          <p className={rip.inspectorAbility}>{item.ability}</p>

          {/* 挂点制节点选择 + 本地毫秒级三色术前预演 */}
          {!targetCompanion && rigPreview && (
            <div
              className={rip.surgeryPreviewBox}
              data-tone={
                mounted
                  ? "ok"
                  : rigPreview.light === "red"
                    ? "bad"
                    : rigPreview.light === "yellow"
                      ? "warn"
                      : "ok"
              }
            >
              <div className={rip.surgeryPreviewHead}>
                <span className={rip.surgeryPreviewLabel}>
                  术前预览 ·{" "}
                  {mounted
                    ? "当前装配"
                    : rigPreview.light === "green"
                      ? "可以安装"
                      : rigPreview.light === "yellow"
                        ? "需确认"
                        : "无法直接安装"}
                </span>
              </div>
              {allowedNodes.length > 1 && (
                <div className={rip.armChoiceBar}>
                  <span className={rip.armChoiceLabel}>安装部位</span>
                  {allowedNodes.map((nid) => {
                    const sideOffer = item.offers.find((o) => o.nodeId === nid);
                    const isHere = installedNodes.includes(nid);
                    return (
                      <button
                        key={nid}
                        type="button"
                        className={rip.variantPill}
                        data-active={chosenNodeId === nid || undefined}
                        onClick={() => chooseNode(nid)}
                      >
                        {rig.nodes[nid]?.label ?? nid}
                        {isHere
                          ? " ✓"
                          : sideOffer?.replaces
                            ? ` · 换下 ${sideOffer.replaces}`
                            : " · 空"}
                      </button>
                    );
                  })}
                </div>
              )}
              <div className={rip.surgeryPreviewFoot}>
                <span>{mounted ? "已安装在当前挂点" : rigPreview.reason}</span>
                <span>
                  {cyberwareRules.SURGERY_TIER_LABELS[rigPreview.surgeryTier]}
                  {(() => {
                    const offer = item.offers.find((o) => o.nodeId === chosenNodeId);
                    return offer ? ` · ${formatDuration(offer.surgeryMinutes)}` : "";
                  })()}
                  {rigPreview.healDays > 0 ? ` · 愈合 ${rigPreview.healDays} 天` : ""}
                </span>
              </div>
              {rigPreview.osseointegrationUpgrade && (
                <p className={rip.impactOk}>骨整合快速换代（免大手术）</p>
              )}
              {(() => {
                const arch = cyberwareRules.archetypeOf(item.archetypeId);
                const spawns = [
                  ...(arch?.spawnsMounts ?? []).map((m) => m.label),
                  ...(arch?.spawnsNodes ?? []).map((n) => n.label),
                ];
                return spawns.length > 0 ? (
                  <p className={rip.impactHint}>解锁扩展：{spawns.join("、")}</p>
                ) : null;
              })()}
              {rigPreview.addedHazards.length > 0 && (
                <p className={rip.impactWarn}>
                  安装提醒：{rigPreview.addedHazards.map((h) => h.title).join("；")}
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
                  : !mounted && rigPreview && item.replaceInstanceIds.length > 0
                    ? `替换旧件（${item.replaceInstanceIds.length} 件）`
                    : `${chosenLabel} · ${targetMountLabel}`}
              </strong>
            </div>
            {!mounted && (
              <>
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
              </>
            )}
          </div>

          <div className={rip.inspectorActions}>
            {mounted ? (
              renderPartActions(mounted)
            ) : (
              <Button
                primary
                disabled={
                  working ||
                  effectiveLock !== null ||
                  (targetCompanion ? !onBuy : !onRigInstall) ||
                  (short && !credit)
                }
                reason={effectiveLock ?? (short && !credit ? shortReason : undefined)}
                onClick={() => openConfirm(item, chosenNodeId)}
              >
                {targetCompanion
                  ? `为 ${targetCompanion.name} 手术 · €$ ${money(item.price)}`
                  : credit
                    ? `赊账装入「${chosenLabel}」`
                    : `装入「${chosenLabel}」· €$ ${money(item.net)}`}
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
      const buyback =
        part.inst.mountId === "chassis_frame" || part.inst.integrity === "destroyed"
          ? 0
          : (doc.buyback[part.id] ?? 0);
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
                data-tone={part.broken ? "bad" : part.status.label !== "可用" ? "warn" : "ok"}
              >
                {part.status.label}
              </span>
            </div>
          </div>

          <div className={rip.inspectorHead}>
            <h3 className={rip.inspectorTitle}>{part.name}</h3>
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
              <strong
                data-tone={part.broken ? "bad" : part.status.label !== "可用" ? "warn" : "ok"}
              >
                {part.status.reason ?? part.status.label}
              </strong>
            </div>
            {buyback > 0 && (
              <div className={rip.impactRow}>
                <span>折价回收</span>
                <strong data-tone="ok">+€$ {money(buyback)}</strong>
              </div>
            )}
            {renderPartActions(rigInst)}
            {(() => {
              const revealed = rigInst.defects.find((d) => d.revealed);
              const hasHidden = rigInst.defects.some((d) => !d.revealed);
              const inspectFee = doc.inspectDefectFee;
              const fixFee = doc.defectFixFee[rigInst.instanceId];
              return (
                <>
                  {(rigInst.provenance === "salvaged" || hasHidden) && onRigConfig && (
                    <Button
                      small
                      disabled={working || eddies < inspectFee}
                      reason={eddies < inspectFee ? "欧元不够" : undefined}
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
                      拆机排雷检测 · €$ {money(inspectFee)}
                    </Button>
                  )}
                  {revealed && onRigConfig && (
                    <Button
                      small
                      primary
                      disabled={working || (fixFee !== undefined && eddies < fixFee)}
                      reason={fixFee !== undefined && eddies < fixFee ? "欧元不够" : undefined}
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
                      根治已暴露暗伤{fixFee !== undefined ? ` · €$ ${money(fixFee)}` : ""}
                    </Button>
                  )}
                </>
              );
            })()}
          </div>
        </div>
      );
    }

    if (inspectedCompanionInstalled && targetCompanion) {
      const part = inspectedCompanionInstalled;
      const art = itemArtOf(part.id);
      const rarityTint = rarityTintOf(part.rarity, part.iconic);
      return (
        <div
          key={`comp-inst-${part.instanceId}`}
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
              <span className={rip.showcaseCode}>{`COMPANION // ${targetCompanion.name}`}</span>
              <span className={rip.showcaseRarityPill}>
                {part.iconic ? "★ " : ""}
                {part.gradeLabel}
              </span>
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
              <span className={rip.showcaseStockChip} data-tone={part.broken ? "bad" : "ok"}>
                {part.broken ? "已损毁" : "已装机"}
              </span>
            </div>
          </div>

          <div className={rip.inspectorHead}>
            <h3 className={rip.inspectorTitle}>{part.name}</h3>
          </div>
          {part.ability && <p className={rip.inspectorAbility}>{part.ability}</p>}
          <div className={rip.impactList}>
            <div className={rip.impactRow}>
              <span>所在挂点</span>
              <strong data-tone="cyan">
                {part.nodeLabel} · {part.mountLabel}
              </strong>
            </div>
            {part.buyback > 0 && (
              <div className={rip.impactRow}>
                <span>折价回收</span>
                <strong data-tone="ok">+€$ {money(part.buyback)}</strong>
              </div>
            )}
          </div>
          <div className={rip.inspectorActions}>
            {!part.removable ? (
              <small>该件为全身机架或专属未登记型号，无法在此拆卸</small>
            ) : (
              <>
                {part.buyback > 0 && (
                  <Button
                    small
                    disabled={!onRemoveCompanion || working || Boolean(doc.companionLock)}
                    reason={doc.companionLock ?? undefined}
                    onClick={() =>
                      onRemoveCompanion &&
                      void run(() =>
                        onRemoveCompanion(targetCompanion.id, part.id, part.nodeId, "sell"),
                      )
                    }
                  >
                    拆下并回收 (+€$ {money(part.buyback)})
                  </Button>
                )}
                <Button
                  small
                  disabled={
                    !onRemoveCompanion ||
                    working ||
                    Boolean(doc.companionLock) ||
                    part.removeFee > eddies
                  }
                  reason={doc.companionLock ?? (part.removeFee > eddies ? "欧元不够" : undefined)}
                  onClick={() =>
                    onRemoveCompanion &&
                    void run(() =>
                      onRemoveCompanion(targetCompanion.id, part.id, part.nodeId, "keep"),
                    )
                  }
                >
                  无菌拆下留包{part.removeFee > 0 ? ` · €$ ${money(part.removeFee)}` : ""}
                </Button>
              </>
            )}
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

            {/* 身体与手术概览 */}
            <section
              className={rip.rigSummaryBar}
              data-tone={hasCriticalHazard ? "bad" : telemetry.hazards.length > 0 ? "warn" : "ok"}
              aria-label="身体与手术概览"
            >
              <CellFrame />
              <div className={rip.rigSummaryLeft}>
                <button
                  type="button"
                  className={rip.rigChassisBtn}
                  data-chrome={rig.chassisType !== "human" ? "true" : undefined}
                  data-active={catFilter === "all" && regionFilter === "fbc" ? "true" : undefined}
                  title="点击切换至 FBC 全身义体机架底盘货架"
                  onClick={() => {
                    setMountFilter(null);
                    setCatFilter("all");
                    setRegionFilter("fbc");
                    setSelectedNodeId("torso");
                  }}
                >
                  <span className={rip.rigKicker}>{"BODY-RIG //"}</span>
                  <span className={rip.rigChassis}>
                    {cyberwareRules.CHASSIS_TYPE_LABELS[rig.chassisType]}
                  </span>
                  <span className={rip.rigChassisHint}>
                    {rig.chassisType !== "human" ? "换壳 →" : "装 FBC →"}
                  </span>
                </button>
                <span className={rip.rigSummaryNum}>
                  可用 {telemetry.usableCount}/{rigInstalledRows.length} 件
                </span>
              </div>

              <div className={rip.rigSummaryRight}>
                {!targetCompanion && doc.coolantRefill.missing > 0 && onRigConfig && (
                  <Button
                    small
                    disabled={
                      working || Boolean(doc.companionLock) || eddies < doc.coolantRefill.totalPrice
                    }
                    reason={
                      doc.companionLock ??
                      (eddies < doc.coolantRefill.totalPrice ? "欧元不够" : undefined)
                    }
                    onClick={() =>
                      void run(() =>
                        onRigConfig({
                          type: "cyberwareRigConfig",
                          action: "refillCoolant",
                          doc: doc.id,
                        }),
                      )
                    }
                  >
                    补充冷却液 (+{doc.coolantRefill.missing}) · €${" "}
                    {money(doc.coolantRefill.totalPrice)}
                  </Button>
                )}
                {telemetry.hazards.length > 0 && (
                  <button
                    type="button"
                    className={rip.rigAlertChip}
                    data-tone={hasCriticalHazard ? "bad" : "warn"}
                    onClick={() => {
                      setMountFilter(null);
                      setCatFilter("installed");
                    }}
                  >
                    {telemetry.hazards[0]?.title}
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
                        setSelectedNodeId("");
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
                      <span>{targetCompanion ? `${targetCompanion.name}已装` : "身上已装"}</span>
                      <span className={rip.catCount}>
                        {targetCompanion ? companionInstalledList.length : rigInstalledRows.length}
                      </span>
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
                      if (!stat || (!reg.isFbc && stat.shelf === 0 && stat.installed === 0)) {
                        return null;
                      }
                      return (
                        <button
                          key={reg.id}
                          type="button"
                          className={rip.catTab}
                          data-fbc={reg.isFbc ? "true" : undefined}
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
                          ) : reg.isFbc && stat.shelf > 0 ? (
                            <span className={rip.catCount}>{stat.shelf}</span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div className={rip.filterRow}>
                {catFilter !== "installed" && catFilter !== "parts" && companions.length > 0 && (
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
                        onClick={() => {
                          setMountFilter(null);
                          setInstallForNpcId(comp.id);
                        }}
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
                {catFilter === "all" && !targetCompanion && regionFilter === "fbc" && (
                  <section className={rip.mountStrip} aria-label="FBC 全身义体机架底盘说明">
                    <div className={rip.mountStripHead}>
                      <div className={rip.mountNodeTabs}>
                        <strong className={rip.mountNodeTitle}>FBC 全身义体机架底盘</strong>
                        <span className={rip.mountTissueTag}>
                          {cyberwareRules.CHASSIS_TYPE_LABELS[rig.chassisType]}
                        </span>
                      </div>
                      <span className={rip.fbcRuleHint}>
                        全身换壳 · 保留脑舱兼容件 · 术后适应 72 小时
                      </span>
                    </div>
                  </section>
                )}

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
                                    onClick={() => chooseNode(n.id)}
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
                          <button
                            type="button"
                            className={rip.mountPillCompact}
                            aria-pressed={!mountFilter}
                            onClick={() => setMountFilter(null)}
                          >
                            全部挂点
                          </button>
                          {mounts.map((m) => {
                            const active =
                              mountFilter?.nodeId === clinicNode.id &&
                              mountFilter?.mountId === m.id;
                            const count = m.installedItemIds.length;
                            const isChild = Boolean(m.spawnedByItemId);
                            return (
                              <button
                                key={m.id}
                                type="button"
                                className={rip.mountPillCompact}
                                data-child={isChild ? "true" : undefined}
                                data-filled={count > 0 ? "true" : undefined}
                                aria-pressed={active}
                                onClick={() => {
                                  setSelectedNodeId(clinicNode.id);
                                  setMountFilter(
                                    active ? null : { nodeId: clinicNode.id, mountId: m.id },
                                  );
                                }}
                              >
                                <span>
                                  {isChild ? "↳ " : ""}
                                  {m.label}
                                </span>
                                {count > 0 && <span className={rip.catCount}>{count}</span>}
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
                          const pq = doc.partQuotes[part.id];
                          const buyback = pq?.buyback ?? 0;
                          const repairPrice = pq?.repairPrice ?? null;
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
                                      {part.condition === "intact"
                                        ? "完好自带"
                                        : part.condition === "scrapped"
                                          ? "已报废"
                                          : "已损坏"}
                                    </span>
                                  </span>
                                  <span className={rip.cardTags}>
                                    {part.gradeLabel && (
                                      <span className={rip.cardMetaTag}>{part.gradeLabel}</span>
                                    )}
                                  </span>
                                  {part.ability && (
                                    <span className={rip.cardSnippet}>{part.ability}</span>
                                  )}
                                </span>
                              </div>
                              <div className={rip.cardActions}>
                                <LooseMountPicker
                                  view={view}
                                  part={part}
                                  servicePrice={pq?.servicePrice}
                                  disabled={working || !onRigInstall}
                                  onInstall={(action) => {
                                    if (onRigInstall) void run(() => onRigInstall(action));
                                  }}
                                />
                                {part.condition === "damaged" &&
                                  repairPrice !== null &&
                                  onRepair && (
                                    <Button
                                      small
                                      primary
                                      disabled={working || repairPrice > eddies}
                                      reason={repairPrice > eddies ? "欧元不够" : undefined}
                                      onClick={() =>
                                        void run(() => onRepair(part.model, undefined, part.id))
                                      }
                                    >
                                      修好零件 · €$ {money(repairPrice)}
                                    </Button>
                                  )}
                                {part.condition !== "scrapped" && buyback > 0 && onRigConfig && (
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
                                    卖出（+€$ {money(buyback)}）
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

                {targetCompanion && catFilter === "installed" && (
                  <section className={rip.groupSection}>
                    <h3 className={rip.groupTitle} data-installed>
                      <span>
                        {targetCompanion.name}已装义体（{companionInstalledList.length}）
                      </span>
                    </h3>
                    {companionInstalledList.length === 0 ? (
                      <div className={rip.emptyState}>
                        {targetCompanion.name}当前没有可显示的已装义体。
                      </div>
                    ) : (
                      <ul className={rip.cardList}>
                        {companionInstalledList.map((c) => {
                          const isSelected =
                            inspectedCompanionInstalled?.instanceId === c.instanceId;
                          const rarityTint = rarityTintOf(c.rarity, c.iconic);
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
                                  on={!c.broken}
                                  size={42}
                                />
                                <span className={rip.cardInfo}>
                                  <span className={rip.cardNameRow}>
                                    <strong className={rip.cardName}>{c.name}</strong>
                                    <span
                                      className={rip.cardBadge}
                                      data-tone={c.broken ? "bad" : "ok"}
                                    >
                                      {c.broken ? "已损毁" : "已装机"}
                                    </span>
                                  </span>
                                  <span className={rip.cardTags}>
                                    <span
                                      className={rip.cardRarityTag}
                                      style={{ color: rarityTint }}
                                    >
                                      {c.gradeLabel}
                                    </span>
                                    <span className={rip.cardMetaTag}>
                                      {c.nodeLabel} · {c.mountLabel}
                                    </span>
                                  </span>
                                  {c.ability && (
                                    <span className={rip.cardSnippet}>{c.ability}</span>
                                  )}
                                </span>
                              </button>
                              <div className={rip.cardActions}>
                                {!c.removable ? (
                                  <small>不可单拆</small>
                                ) : (
                                  <>
                                    {c.buyback > 0 && (
                                      <Button
                                        small
                                        disabled={
                                          !onRemoveCompanion ||
                                          working ||
                                          Boolean(doc.companionLock)
                                        }
                                        onClick={() =>
                                          onRemoveCompanion &&
                                          void run(() =>
                                            onRemoveCompanion(
                                              targetCompanion.id,
                                              c.id,
                                              c.nodeId,
                                              "sell",
                                            ),
                                          )
                                        }
                                      >
                                        拆下回收 (+{money(c.buyback)})
                                      </Button>
                                    )}
                                    <Button
                                      small
                                      disabled={
                                        !onRemoveCompanion ||
                                        working ||
                                        Boolean(doc.companionLock) ||
                                        c.removeFee > eddies
                                      }
                                      onClick={() =>
                                        onRemoveCompanion &&
                                        void run(() =>
                                          onRemoveCompanion(
                                            targetCompanion.id,
                                            c.id,
                                            c.nodeId,
                                            "keep",
                                          ),
                                        )
                                      }
                                    >
                                      无菌拆下留包
                                    </Button>
                                  </>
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
                                on={c.status.usable}
                                size={42}
                              />
                              <span className={rip.cardInfo}>
                                <span className={rip.cardNameRow}>
                                  <strong className={rip.cardName}>{c.name}</strong>
                                  <span
                                    className={rip.cardBadge}
                                    data-tone={
                                      c.broken ? "bad" : c.status.label !== "可用" ? "warn" : "ok"
                                    }
                                  >
                                    {c.status.label}
                                  </span>
                                </span>
                                <span className={rip.cardTags}>
                                  <span className={rip.cardRarityTag} style={{ color: rarityTint }}>
                                    {c.gradeLabel}
                                  </span>
                                  <span className={rip.cardMetaTag}>
                                    {c.nodeLabel} · {c.mountLabel}
                                  </span>
                                </span>
                                {c.ability && <span className={rip.cardSnippet}>{c.ability}</span>}
                              </span>
                            </button>
                            <div className={rip.cardActions}>{renderPartActions(c.inst, true)}</div>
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
                      {regionFilter === "fbc" &&
                      !normalizedQuery &&
                      gradeFilter === "all" &&
                      !onlyInStock &&
                      !onlyAffordable
                        ? `${doc.name}诊所暂未上架 FBC 全身机架，可前往维克多、市中心、狗镇或各区诊所换壳。`
                        : `当前筛选条件在${doc.name}的货架里没有匹配的义体。`}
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
                              const fullyInstalled =
                                item.offers.length > 0 &&
                                item.offers.every((o) => item.installedNodes.includes(o.nodeId));
                              const cardShort = item.net > eddies;
                              const cardCredit =
                                cardShort && !creditFrozen && item.net - eddies <= availableCredit;
                              const cardLocked = lockMsg;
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
                                      on={item.installedNodes.length > 0}
                                      size={44}
                                    />
                                    <span className={rip.cardInfo}>
                                      <span className={rip.cardNameRow}>
                                        <strong className={rip.cardName}>{item.name}</strong>
                                        {fullyInstalled ? (
                                          <span className={rip.cardBadge} data-tone="ok">
                                            已装满
                                          </span>
                                        ) : item.installedNodes.length > 0 ? (
                                          <span className={rip.cardBadge} data-tone="cyan">
                                            已装 {item.installedNodes.length}/{item.offers.length}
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
                                        {item.inStock <= 0 && (
                                          <span className={rip.cardMetaTag} data-tone="bad">
                                            缺货
                                          </span>
                                        )}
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
                                      {item.tradeIn > 0 && replaceName && (
                                        <span className={rip.priceSub}>抵后 {money(item.net)}</span>
                                      )}
                                    </div>
                                    {!item.installedNodes.includes(item.nodeId) && (
                                      <Button
                                        small
                                        disabled={
                                          (targetCompanion ? !onBuy : !onRigInstall) ||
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
                                          setSelectedNodeId(item.nodeId);
                                          openConfirm(item, item.nodeId);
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
                    : !onRigInstall ||
                      !confirmingPreview?.canInstall ||
                      confirming.item.locked !== null ||
                      confirming.item.inStock < 1 ||
                      (owed > 0 && (creditFrozen || owed > availableCredit)))
                }
                onClick={() =>
                  void run(() => {
                    if (targetCompanion) {
                      return onBuy
                        ? onBuy(confirming.item.id, false, {
                            forNpc: targetCompanion.id,
                            nodeId: confirming.nodeId,
                          })
                        : Promise.resolve();
                    }
                    if (onRigInstall) {
                      const nextUnoccupied =
                        confirming.item.inStock > 1
                          ? confirming.item.offers.find(
                              (o) =>
                                o.nodeId !== confirming.nodeId &&
                                !confirming.item.installedNodes.includes(o.nodeId) &&
                                rig.nodes[o.nodeId],
                            )?.nodeId
                          : undefined;
                      return onRigInstall({
                        type: "cyberwareRigInstall",
                        doc: doc.id,
                        modelId: confirming.item.id,
                        nodeId: confirming.nodeId,
                        mountId: confirming.item.mountId,
                        replaceInstanceIds: confirming.item.replaceInstanceIds,
                        disposition: oldDisposition,
                        ...(confirming.item.mountId === "chassis_frame"
                          ? { keepModularIds: [...fbcKeepIds] }
                          : {}),
                        ...(owed > 0 ? { credit: true } : {}),
                      }).then(() => {
                        if (nextUnoccupied) setSelectedNodeId(nextUnoccupied);
                      });
                    }
                    return Promise.resolve();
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
            目标挂点：
            {targetCompanion
              ? confirming.item.companionTargets[targetCompanion.id]?.label
              : (rig.nodes[confirming.nodeId]?.label ?? confirming.nodeId)}{" "}
            · {mountLabelFor(rig, confirming.nodeId, confirming.item.mountId)}
            {" ｜ "}
            {confirming.item.gradeLabel}
          </p>
          <p>{confirming.item.ability}</p>
          {confirmingPreview?.conversion &&
            (() => {
              const arch = cyberwareRules.archetypeOf(confirming.item.archetypeId);
              const chassis =
                arch?.fbcChassis && arch.fbcChassis !== "human" ? arch.fbcChassis : null;
              const transferable = chassis ? cyberwareRules.fbcTransferableItems(rig, chassis) : [];
              const transferableSet = new Set(transferable.map((t) => t.instanceId));
              const mandatoryRetained = confirmingPreview.conversion.retained.filter(
                (i) => !transferableSet.has(i.instanceId),
              );
              return (
                <div className={rip.fbcTransferBox}>
                  <p>随脑舱必留：{partList(mandatoryRetained)}</p>
                  {transferable.length > 0 && (
                    <div className={rip.fbcTransferList}>
                      <div className={rip.fbcTransferHead}>
                        <span>
                          可选移植兼容模块（{fbcKeepIds.length}/{transferable.length}）
                        </span>
                        <div className={rip.fbcTransferQuick}>
                          <Button
                            small
                            onClick={() => setFbcKeepIds(transferable.map((t) => t.instanceId))}
                          >
                            全选移植
                          </Button>
                          <Button small onClick={() => setFbcKeepIds([])}>
                            全部拆回背包
                          </Button>
                        </div>
                      </div>
                      {transferable.map((item) => {
                        const checked = fbcKeepIds.includes(item.instanceId);
                        const label = `${rig.nodes[item.nodeId]?.label ?? item.nodeId} · ${cyberById.get(item.modelId)?.name ?? item.modelId}`;
                        return (
                          <label key={item.instanceId} className={rip.fbcTransferItem}>
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                setFbcKeepIds((prev) =>
                                  e.target.checked
                                    ? [...new Set([...prev, item.instanceId])]
                                    : prev.filter((id) => id !== item.instanceId),
                                );
                              }}
                            />
                            <span>{label}</span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                  <p>拆回背包留存：{partList(confirmingPreview.conversion.returnedToStock)}</p>
                  <p>换壳后会出现感官疏离，适应期结束不代表症状自动消失。</p>
                </div>
              );
            })()}
          {confirmingPreview && !confirmingPreview.conversion && confirmingPreview.healDays > 0 && (
            <p>术后恢复：约 {confirmingPreview.healDays} 天</p>
          )}
          {confirmingPreview &&
            (!confirmingPreview.canInstall || confirming.item.mountId === "chassis_frame") && (
              <p>{confirmingPreview.reason}</p>
            )}
          {confirmingPreview &&
            confirming.item.replaceInstanceIds.length > 0 &&
            !targetCompanion && (
              <div>
                <p>
                  换下旧件：
                  {confirming.item.replaces}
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
                    折抵回收（−€$ {money(saleValue)}）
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
          {confirmingPreview?.affectedChildren.length ? (
            <p>随旧件拆回背包（不折抵）：{partList(confirmingPreview.affectedChildren)}</p>
          ) : null}
          {confirmingPreview?.addedHazards && confirmingPreview.addedHazards.length > 0 && (
            <p>安装提醒：{confirmingPreview.addedHazards.map((h) => h.title).join("；")}</p>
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
