import { cyberwareRules } from "@cp/core";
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
import { CyberItemCell, NeuralLoadBar } from "./CyberDoll";
import { CYBER_SLOT_ICON, RARITY_ORDER, rarityLabelOf, rarityTintOf } from "./cyberwareMeta";
import rip from "./ripperdoc.module.css";
import styles from "./story.module.css";
import type { View } from "./view";

type Doc = NonNullable<View["ripperdoc"]>;
type ShelfItem = Doc["shelf"][number];
type CategoryId = cyberwareRules.CyberwareCategoryId;
type CategoryFilter = "all" | "installed" | CategoryId;

type FocusRef =
  | { readonly kind: "shelf"; readonly id: string }
  | { readonly kind: "installed"; readonly id: string };

const CATEGORY_ORDER = cyberwareRules.CYBERWARE_CATEGORY_IDS;
const CATEGORY_LABELS = cyberwareRules.CYBERWARE_CATEGORY_LABELS;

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

/** 义体医生诊所终端 v2：复用三段式神经承载条、8 核心主位 + 5 扩展区分类、元素变体收拢与真左右臂手术 */
export function Ripperdoc({
  view,
  doc,
  initialCategory = "all",
  initialInstalledId,
  onBuy,
  onRemove,
  onRepay,
  onRepair,
  onClose,
}: {
  readonly view: View;
  readonly doc: Doc;
  readonly initialCategory?: CategoryFilter | undefined;
  readonly initialInstalledId?: string | undefined;
  readonly onBuy?:
    | ((
        id: string,
        credit: boolean,
        options?: {
          readonly armSide?: cyberwareRules.ArmSide;
          readonly replace?: string;
          readonly forNpc?: string;
        },
      ) => Promise<void>)
    | undefined;
  readonly onRemove?: ((id: string) => Promise<void>) | undefined;
  readonly onRepay?: (() => Promise<void>) | undefined;
  readonly onRepair?: ((id: string) => Promise<void>) | undefined;
  readonly onClose: () => void;
}) {
  const [catFilter, setCatFilter] = useState<CategoryFilter>(initialCategory);
  const [rarityFilter, setRarityFilter] = useState<string>("all");
  const saveImages = useSaveImages();
  const [onlyAffordable, setOnlyAffordable] = useState(false);
  const [onlyInStock, setOnlyInStock] = useState(false);
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const inspectorRef = useRef<HTMLElement>(null);
  const gridUrl = cssUrl("fx.grid");
  const hasActiveFilter =
    catFilter !== "all" ||
    rarityFilter !== "all" ||
    onlyInStock ||
    onlyAffordable ||
    query.trim().length > 0;
  const resetFilters = () => {
    setCatFilter("all");
    setRarityFilter("all");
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
  const [selectedArmSide, setSelectedArmSide] = useState<cyberwareRules.ArmSide>("both");
  const [focus, setFocus] = useState<FocusRef | null>(() => {
    if (initialInstalledId && view.cyberware.some((c) => c.id === initialInstalledId)) {
      return { kind: "installed", id: initialInstalledId };
    }
    const catMatch =
      initialCategory !== "all" && initialCategory !== "installed"
        ? doc.shelf.find((item) => item.category === initialCategory)
        : undefined;
    if (catMatch) return { kind: "shelf", id: catMatch.id };
    if (doc.shelf[0]) return { kind: "shelf", id: doc.shelf[0].id };
    if (view.cyberware[0]) return { kind: "installed", id: view.cyberware[0].id };
    return null;
  });
  const [confirming, setConfirming] = useState<{
    readonly item: ShelfItem;
    readonly armSide?: cyberwareRules.ArmSide;
    readonly replace?: string;
    readonly replaceName?: string;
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

  const activeInstalledProbes = useMemo<readonly cyberwareRules.LoadProbe[]>(
    () =>
      view.cyberware
        .filter((c) => !c.broken)
        .map((c) => ({
          id: c.id,
          name: c.name,
          slot: c.slot,
          category: c.category,
          humanityCost: c.humanityCost,
          iconic: c.iconic,
          armor: c.armor,
          accelerator: c.accelerator,
          ...(c.armSide ? { armSide: c.armSide } : {}),
          ...(c.defaultArmSide ? { defaultArmSide: c.defaultArmSide } : {}),
          ...(c.capacityBonus !== undefined ? { capacityBonus: c.capacityBonus } : {}),
          ...(c.safeLineBonus !== undefined ? { safeLineBonus: c.safeLineBonus } : {}),
          ...(c.chassisProfile ? { chassisProfile: c.chassisProfile } : {}),
          ...(c.deckProfile ? { deckProfile: c.deckProfile } : {}),
          ...(c.deckTraits ? { deckTraits: c.deckTraits } : {}),
          ...(c.exclusiveGroup ? { exclusiveGroup: c.exclusiveGroup } : {}),
        })),
    [view.cyberware],
  );

  const currentLoad = useMemo(
    () => cyberwareRules.cyberwareLoadProfile(activeInstalledProbes),
    [activeInstalledProbes],
  );

  const evaluateShelfInstall = (item: ShelfItem, armSide?: cyberwareRules.ArmSide) => {
    const isArm = item.category === "arms";
    const side = isArm ? (armSide ?? cyberwareRules.defaultArmSideFor(item)) : undefined;
    const probe: cyberwareRules.LoadProbe = {
      id: item.id,
      name: item.name,
      slot: item.slot,
      category: item.category,
      humanityCost: item.humanityCost,
      iconic: item.iconic,
      armor: item.armor,
      accelerator: item.accelerator,
      ...(side ? { armSide: side } : {}),
      ...(item.defaultArmSide ? { defaultArmSide: item.defaultArmSide } : {}),
      ...(item.capacityBonus !== undefined ? { capacityBonus: item.capacityBonus } : {}),
      ...(item.safeLineBonus !== undefined ? { safeLineBonus: item.safeLineBonus } : {}),
      ...(item.chassisProfile ? { chassisProfile: item.chassisProfile } : {}),
      ...(item.deckProfile ? { deckProfile: item.deckProfile } : {}),
      ...(item.deckTraits ? { deckTraits: item.deckTraits } : {}),
      ...(item.exclusiveGroup ? { exclusiveGroup: item.exclusiveGroup } : {}),
    };
    const conflict = cyberwareRules.cyberwareConflicts(probe, activeInstalledProbes);
    const replaceBlocker = !conflict.ok ? (conflict.blockers[0] ?? null) : null;
    const replaceId = replaceBlocker?.id ?? item.replacesId ?? undefined;
    const replaceName = replaceBlocker?.name ?? item.replaces ?? undefined;
    const check = cyberwareRules.checkCyberwareInstall(probe, activeInstalledProbes, {
      ignoreIds: replaceId ? [item.id, replaceId] : [item.id],
    });
    return { side, replaceId, replaceName, check };
  };

  const creditFrozen = Boolean(doc.debt?.overdue);
  const availableCredit = creditFrozen ? 0 : Math.max(0, doc.credit - (doc.debt?.amount ?? 0));
  const creditable = (item: ShelfItem) =>
    !creditFrozen && availableCredit > 0 && item.net - eddies <= availableCredit;
  const shortReason = creditFrozen
    ? "存在逾期欠款，须先还清才能继续赊账"
    : doc.credit > 0
      ? "欧元和剩余可赊额度不足"
      : "欧元不够";
  const owed = confirming ? Math.max(0, confirming.item.net - eddies) : 0;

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

  const equippedByCat = useMemo(() => {
    const counts = new Map<CategoryId, number>();
    for (const part of view.cyberware) {
      counts.set(part.category, (counts.get(part.category) ?? 0) + 1);
    }
    return counts;
  }, [view.cyberware]);

  const shelfByCatCount = useMemo(() => {
    const counts = new Map<CategoryId, number>();
    for (const item of doc.shelf) {
      counts.set(item.category, (counts.get(item.category) ?? 0) + 1);
    }
    return counts;
  }, [doc.shelf]);

  const filteredInstalled = useMemo(() => {
    return view.cyberware.filter((c) => {
      if (catFilter !== "all" && catFilter !== "installed" && c.category !== catFilter) {
        return false;
      }
      if (rarityFilter !== "all" && c.rarity !== rarityFilter) return false;
      if (!normalizedQuery) return true;
      return `${c.name} ${c.categoryLabel} ${c.ability ?? ""}`
        .toLowerCase()
        .includes(normalizedQuery);
    });
  }, [view.cyberware, catFilter, rarityFilter, normalizedQuery]);

  const filteredShelf = useMemo(() => {
    if (catFilter === "installed") return [];
    return doc.shelf.filter((item) => {
      if (catFilter !== "all" && item.category !== catFilter) return false;
      if (rarityFilter !== "all" && item.rarity !== rarityFilter) return false;
      if (onlyInStock && item.inStock <= 0) return false;
      if (onlyAffordable && item.net > eddies + availableCredit) return false;
      if (!normalizedQuery) return true;
      return `${item.name} ${item.categoryLabel} ${item.ability}`
        .toLowerCase()
        .includes(normalizedQuery);
    });
  }, [
    doc.shelf,
    catFilter,
    rarityFilter,
    onlyInStock,
    onlyAffordable,
    eddies,
    availableCredit,
    normalizedQuery,
  ]);

  const activeShelf =
    focus?.kind === "shelf"
      ? (filteredShelf.find((i) => i.id === focus.id) ?? doc.shelf.find((i) => i.id === focus.id))
      : undefined;
  const activeInstalled =
    focus?.kind === "installed"
      ? (filteredInstalled.find((i) => i.id === focus.id) ??
        view.cyberware.find((i) => i.id === focus.id))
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
      const rarityLabel = rarityLabelOf(item.rarity, item.iconic);
      const short = item.net > eddies;
      const credit = short && creditable(item);
      const isArm = item.category === "arms";
      const { side, replaceId, replaceName, check } = evaluateShelfInstall(
        item,
        isArm ? selectedArmSide : undefined,
      );
      const afterLoad = check.ok ? check.nextLoad : (check.nextLoad ?? null);
      const effectiveLock = item.locked ?? (!check.ok ? check.reason : null);
      const itemLoad = cyberwareRules.effectiveCyberwareLoad(
        {
          id: item.id,
          slot: item.slot,
          humanityCost: item.humanityCost,
          category: item.category,
          ...(item.exclusiveGroup ? { exclusiveGroup: item.exclusiveGroup } : {}),
          ...(side ? { armSide: side } : {}),
        },
        side,
      );

      const loadDelta = afterLoad
        ? afterLoad.activeLoadScore - currentLoad.activeLoadScore
        : itemLoad;
      const curPct = Math.min(
        100,
        Math.round((currentLoad.activeLoadScore / Math.max(1, currentLoad.hardCap)) * 100),
      );
      const nextCap = afterLoad?.hardCap ?? currentLoad.hardCap;
      const nextPct = afterLoad
        ? Math.min(100, Math.round((afterLoad.activeLoadScore / Math.max(1, nextCap)) * 100))
        : curPct;
      const safePct = Math.min(
        100,
        Math.round(((afterLoad?.safeCap ?? currentLoad.safeCap) / Math.max(1, nextCap)) * 100),
      );
      const afterEddies = targetCompanion ? eddies - item.price : eddies - item.net;
      const effectiveCost = targetCompanion ? item.price : item.net;
      const effectiveShort = targetCompanion ? item.price > eddies : short;
      const effectiveCredit = !targetCompanion && credit;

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
                {targetCompanion ? `TARGET // ${targetCompanion.name}` : "SURGICAL PREVIEW // 01"}
              </span>
              <span className={rip.showcaseRarityPill}>
                {item.iconic ? "★ " : ""}
                {rarityLabel}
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
              <span className={rip.showcaseSlotChip}>{item.categoryLabel}</span>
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
            {itemLoad > 0 && (
              <span className={rip.inspectorLoadChip}>
                神经承载 <b>{itemLoad}</b>
              </span>
            )}
          </div>

          <p className={rip.inspectorAbility}>{item.ability}</p>

          {isArm && !item.installed && !targetCompanion && (
            <fieldset className={rip.armChoiceBar} aria-label="选择手臂手术侧别">
              <span className={rip.armChoiceLabel}>手术侧别</span>
              {(["left", "right", "both"] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  className={rip.variantPill}
                  data-active={selectedArmSide === s || undefined}
                  onClick={() => setSelectedArmSide(s)}
                >
                  {cyberwareRules.ARM_SIDE_LABELS[s]}
                  {s === "both" ? " · 100%" : " · 60%"}
                </button>
              ))}
            </fieldset>
          )}

          {afterLoad && !item.installed && !targetCompanion && (
            <div
              className={rip.loadDeltaBox}
              data-tone={
                afterLoad.activeLoadScore > afterLoad.hardCap
                  ? "bad"
                  : afterLoad.overloaded
                    ? "warn"
                    : "ok"
              }
            >
              <div className={rip.loadDeltaHead}>
                <span className={rip.loadDeltaLabel}>术后神经承载预演</span>
                <span className={rip.loadDeltaNums}>
                  {currentLoad.activeLoadScore} → <b>{afterLoad.activeLoadScore}</b> / {nextCap}
                  <em className={rip.loadDeltaTag}>
                    {loadDelta > 0 ? `+${loadDelta}` : loadDelta < 0 ? `${loadDelta}` : "±0"}
                  </em>
                </span>
              </div>
              <div className={rip.loadDeltaTrack} aria-hidden="true">
                <span
                  className={rip.loadDeltaBase}
                  style={{ width: `${Math.min(curPct, nextPct)}%` }}
                />
                {nextPct > curPct && (
                  <span
                    className={rip.loadDeltaGain}
                    style={{ left: `${curPct}%`, width: `${nextPct - curPct}%` }}
                  />
                )}
                {nextPct < curPct && (
                  <span
                    className={rip.loadDeltaSave}
                    style={{ left: `${nextPct}%`, width: `${curPct - nextPct}%` }}
                  />
                )}
                <span className={rip.loadDeltaSafeMark} style={{ left: `${safePct}%` }} />
              </div>
              <div className={rip.loadDeltaFoot}>
                <span>安全线 {afterLoad.safeCap}</span>
                <span>{afterLoad.label}</span>
              </div>
            </div>
          )}

          <div className={rip.impactList}>
            <div className={rip.impactRow}>
              <span>装配方式</span>
              <strong data-tone={replaceName ? "warn" : "cyan"}>
                {targetCompanion
                  ? `同伴手术 · ${targetCompanion.name}`
                  : replaceName
                    ? `替换旧件 · ${replaceName}`
                    : isArm && side
                      ? `直接加装 · ${cyberwareRules.ARM_SIDE_LABELS[side]}`
                      : "直接加装"}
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
                data-tone={
                  effectiveShort && !effectiveCredit ? "bad" : effectiveCredit ? "cyan" : "yellow"
                }
              >
                €$ {money(effectiveCost)}
              </strong>
            </div>
            <div className={rip.impactRow}>
              <span>{effectiveCredit ? "赊账额度" : "术后余额"}</span>
              <strong
                data-tone={
                  effectiveShort && !effectiveCredit ? "bad" : effectiveCredit ? "cyan" : undefined
                }
              >
                {effectiveCredit
                  ? `实付 €$ ${money(eddies)} · 赊账 €$ ${money(item.net - eddies)}`
                  : afterEddies >= 0
                    ? `€$ ${money(afterEddies)}`
                    : `尚差 €$ ${money(-afterEddies)}`}
              </strong>
            </div>
            {!targetCompanion && afterLoad?.overloaded && check.ok && (
              <p className={rip.impactWarn}>
                术后将越过安全线进入超载（
                {afterLoad.alertReason ?? `${afterLoad.activeLoadScore}/${afterLoad.hardCap}`}
                ），高强度行动或断药时可能诱发排异症状。
              </p>
            )}
            {effectiveLock && <p className={rip.impactWarn}>{effectiveLock}</p>}
          </div>

          <div className={rip.inspectorActions}>
            {item.installed ? (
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
                  onClick={() => onRemove && void run(() => onRemove(item.id))}
                >
                  {doc.buyback[item.id]
                    ? `卸下并回收 €$ ${money(doc.buyback[item.id] ?? 0)}`
                    : "卸下此义体"}
                </Button>
              </>
            ) : (
              <Button
                primary
                disabled={
                  !onBuy ||
                  working ||
                  effectiveLock !== null ||
                  (effectiveShort && !effectiveCredit)
                }
                reason={
                  effectiveLock ?? (effectiveShort && !effectiveCredit ? shortReason : undefined)
                }
                onClick={() =>
                  setConfirming({
                    item,
                    ...(side ? { armSide: side } : {}),
                    ...(replaceId ? { replace: replaceId } : {}),
                    ...(replaceName ? { replaceName } : {}),
                  })
                }
              >
                {targetCompanion
                  ? `为 ${targetCompanion.name} 手术 · €$ ${money(item.price)}`
                  : effectiveCredit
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
      const rarityLabel = rarityLabelOf(part.rarity, part.iconic);
      const repairPrice = doc.repair[part.id];
      const buyback = doc.buyback[part.id] ?? 0;

      return (
        <div
          key={`inst-${part.id}`}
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
              <span className={rip.showcaseCode}>{"INSTALLED // 机载义体"}</span>
              {rarityLabel && (
                <span className={rip.showcaseRarityPill}>
                  {part.iconic ? "★ " : ""}
                  {rarityLabel}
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
                {[part.categoryLabel, part.armSideLabel].filter(Boolean).join(" · ")}
              </span>
              <span className={rip.showcaseStockChip} data-tone={part.broken ? "bad" : "ok"}>
                {part.broken ? "已损毁 · 待修" : "正常运行"}
              </span>
            </div>
          </div>

          <div className={rip.inspectorHead}>
            <h3 className={rip.inspectorTitle}>{part.name}</h3>
            {part.effectiveLoad > 0 && (
              <span className={rip.inspectorLoadChip}>
                占用承载 <b>{part.effectiveLoad}</b>
              </span>
            )}
          </div>

          {part.ability && <p className={rip.inspectorAbility}>{part.ability}</p>}

          <div className={rip.impactList}>
            <div className={rip.impactRow}>
              <span>硬件状况</span>
              <strong data-tone={part.broken ? "bad" : "ok"}>
                {part.broken ? "已损毁（失去功能）" : "正常运行"}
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
            <Button
              disabled={!onRemove || working}
              onClick={() => onRemove && void run(() => onRemove(part.id))}
            >
              {buyback > 0 ? `卸下并回收 €$ ${money(buyback)}` : "卸下此义体"}
            </Button>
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

            <NeuralLoadBar load={currentLoad} />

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

            <nav className={rip.navSection} aria-label="诊所货架筛选">
              <div className={rip.catRows}>
                <div className={rip.catGroup}>
                  <span className={rip.catGroupLabel}>核心主位</span>
                  <div className={rip.catTabs}>
                    <button
                      type="button"
                      className={rip.catTab}
                      aria-pressed={catFilter === "all"}
                      onClick={() => setCatFilter("all")}
                    >
                      全部
                    </button>
                    <button
                      type="button"
                      className={rip.catTab}
                      aria-pressed={catFilter === "installed"}
                      onClick={() => setCatFilter("installed")}
                    >
                      <span>已装</span>
                      <span className={rip.catCount}>{view.cyberware.length}</span>
                    </button>
                    {(
                      [
                        "chassis",
                        "cyberdeck",
                        "spineDrive",
                        "optics",
                        "arms",
                        "legDrive",
                        "skinArmor",
                      ] as const
                    ).map((cat) => {
                      const eq = equippedByCat.get(cat) ?? 0;
                      const shelfN = shelfByCatCount.get(cat) ?? 0;
                      if (eq === 0 && shelfN === 0) return null;
                      return (
                        <button
                          key={cat}
                          type="button"
                          className={rip.catTab}
                          aria-pressed={catFilter === cat}
                          onClick={() => setCatFilter(cat)}
                        >
                          <span>{CATEGORY_LABELS[cat]}</span>
                          {eq > 0 && <span className={rip.catCount}>{eq}</span>}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div className={rip.catGroup}>
                  <span className={rip.catGroupLabel}>扩展与外观</span>
                  <div className={rip.catTabs}>
                    {cyberwareRules.EXTENSION_ZONE_IDS.map((zone) => {
                      const eq = equippedByCat.get(zone) ?? 0;
                      const shelfN = shelfByCatCount.get(zone) ?? 0;
                      if (eq === 0 && shelfN === 0) return null;
                      const limit = currentLoad.zoneLimits[zone];
                      return (
                        <button
                          key={zone}
                          type="button"
                          className={rip.catTab}
                          aria-pressed={catFilter === zone}
                          onClick={() => setCatFilter(zone)}
                        >
                          <span>{CATEGORY_LABELS[zone]}</span>
                          <span className={rip.catCount}>
                            {limit === null ? eq : `${eq}/${limit}`}
                          </span>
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
                    aria-pressed={rarityFilter === "all"}
                    onClick={() => setRarityFilter("all")}
                  >
                    全稀有度
                  </button>
                  {RARITY_ORDER.map((r) => (
                    <button
                      key={r}
                      type="button"
                      className={rip.filterChip}
                      data-rarity={r}
                      aria-pressed={rarityFilter === r}
                      onClick={() => setRarityFilter((cur) => (cur === r ? "all" : r))}
                    >
                      {rarityLabelOf(r)}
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

            <div className={rip.clinicSplit}>
              <div className={rip.leftCol}>
                {filteredInstalled.length > 0 && (
                  <section className={rip.groupSection}>
                    <h3 className={rip.groupTitle} data-installed>
                      <span>身上已装义体（{filteredInstalled.length}）</span>
                    </h3>
                    <ul className={rip.cardList}>
                      {filteredInstalled.map((c) => {
                        const isSelected = inspectedInstalled?.id === c.id;
                        const rarityTint = rarityTintOf(c.rarity, c.iconic);
                        const rarityLabel = rarityLabelOf(c.rarity, c.iconic);
                        const repairPrice = doc.repair[c.id];
                        const buyback = doc.buyback[c.id] ?? 0;
                        return (
                          <li
                            key={c.id}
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
                              onClick={() => selectCard({ kind: "installed", id: c.id })}
                            >
                              <CyberItemCell
                                id={c.id}
                                name={c.name}
                                slot={c.slot}
                                rarity={c.rarity ?? undefined}
                                iconic={c.iconic}
                                broken={c.broken}
                                on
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
                                  {rarityLabel && (
                                    <span
                                      className={rip.cardRarityTag}
                                      style={{ color: rarityTint }}
                                    >
                                      {rarityLabel}
                                    </span>
                                  )}
                                  <span className={rip.cardMetaTag}>
                                    {[c.categoryLabel, c.armSideLabel].filter(Boolean).join(" · ")}
                                  </span>
                                  {c.effectiveLoad > 0 && (
                                    <span className={rip.cardLoadTag}>承载 {c.effectiveLoad}</span>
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
                                disabled={!onRemove || working}
                                onClick={() => onRemove && void run(() => onRemove(c.id))}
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
                              const short = item.net > eddies;
                              const credit = short && creditable(item);
                              const isArm = item.category === "arms";
                              const { side, replaceId, replaceName, check } = evaluateShelfInstall(
                                item,
                                isArm ? selectedArmSide : undefined,
                              );
                              const lockMsg = item.locked ?? (!check.ok ? check.reason : null);
                              return (
                                <li
                                  key={groupId ?? item.id}
                                  className={rip.card}
                                  data-selected={isSelected || undefined}
                                  data-locked={lockMsg !== null || undefined}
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
                                      on={item.installed}
                                      size={44}
                                    />
                                    <span className={rip.cardInfo}>
                                      <span className={rip.cardNameRow}>
                                        <strong className={rip.cardName}>{item.name}</strong>
                                        {item.installed && (
                                          <span className={rip.cardBadge} data-tone="ok">
                                            已装机
                                          </span>
                                        )}
                                        {replaceName && !item.installed && (
                                          <span className={rip.cardBadge} data-tone="cyan">
                                            ⇄ 换下 {replaceName}
                                          </span>
                                        )}
                                      </span>
                                      <span className={rip.cardTags}>
                                        <span
                                          className={rip.cardRarityTag}
                                          style={{ color: rarityTint }}
                                        >
                                          {item.rarityLabel}
                                        </span>
                                        {item.humanityCost > 0 && (
                                          <span className={rip.cardLoadTag}>
                                            承载 {item.humanityCost}
                                          </span>
                                        )}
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
                                      {lockMsg && <p className={rip.lockNote}>{lockMsg}</p>}
                                    </span>
                                  </button>
                                  <div className={rip.cardRight}>
                                    <div className={rip.priceBlock}>
                                      <span
                                        className={rip.priceMain}
                                        data-credit={credit || undefined}
                                        data-short={(short && !credit) || undefined}
                                      >
                                        €$ {money(item.net)}
                                      </span>
                                      {item.tradeIn > 0 && replaceName && (
                                        <span className={rip.priceSub}>
                                          <s>{money(item.price)}</s> · 抵 {money(item.tradeIn)}
                                        </span>
                                      )}
                                    </div>
                                    {!item.installed && (
                                      <Button
                                        small
                                        disabled={
                                          !onBuy ||
                                          working ||
                                          lockMsg !== null ||
                                          (short && !credit)
                                        }
                                        reason={
                                          lockMsg ?? (short && !credit ? shortReason : undefined)
                                        }
                                        onClick={() =>
                                          setConfirming({
                                            item,
                                            ...(side ? { armSide: side } : {}),
                                            ...(replaceId ? { replace: replaceId } : {}),
                                            ...(replaceName ? { replaceName } : {}),
                                          })
                                        }
                                      >
                                        {credit ? "赊账装上" : "装上"}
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
              : `装上${confirming.item.name}？`
          }
          tone="info"
          onClose={() => setConfirming(null)}
          actions={
            <>
              <Button
                primary
                disabled={
                  working ||
                  !onBuy ||
                  confirming.item.locked !== null ||
                  (targetCompanion
                    ? eddies < confirming.item.price
                    : owed > 0 && !creditable(confirming.item))
                }
                onClick={() =>
                  onBuy &&
                  void run(() =>
                    targetCompanion
                      ? onBuy(confirming.item.id, false, { forNpc: targetCompanion.id })
                      : onBuy(confirming.item.id, owed > 0, {
                          ...(confirming.armSide ? { armSide: confirming.armSide } : {}),
                          ...(confirming.replace ? { replace: confirming.replace } : {}),
                        }),
                  )
                }
              >
                {working
                  ? "装着呢…"
                  : targetCompanion
                    ? `付 ${money(confirming.item.price)} 欧元给 ${targetCompanion.name} 装`
                    : owed > 0
                      ? `付 ${money(eddies)}，赊 ${money(owed)}`
                      : `付 ${money(confirming.item.net)} 欧元`}
              </Button>
              <Button onClick={() => setConfirming(null)}>再想想</Button>
            </>
          }
        >
          <p>
            {confirming.item.categoryLabel}
            {confirming.armSide ? ` · ${cyberwareRules.ARM_SIDE_LABELS[confirming.armSide]}` : ""} ·{" "}
            {rarityLabelOf(confirming.item.rarity, confirming.item.iconic)}
          </p>
          <p>{confirming.item.ability}</p>
          {confirming.replaceName && (
            <p>
              换下旧件：{confirming.replaceName}（折抵 {money(confirming.item.tradeIn)} 欧元）
            </p>
          )}
          {owed > 0 && (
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
