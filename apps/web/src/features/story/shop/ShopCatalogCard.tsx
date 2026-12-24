import type { CSSProperties, ReactNode } from "react";
import type { AssetId } from "../../../assets";
import type { GearArtId } from "../../../assets/customArt";
import { Asset, cssUrl } from "../../../ui/Asset";
import { Button } from "../../../ui/Button";
import { CellFrame } from "../../../ui/FrameBox";
import { useCardTilt } from "../../../ui/useCardTilt";
import { itemArtIsFallback, itemArtOf, weaponHudIconOf } from "../art";
import { rarityLabelOf, rarityTintOf } from "../cyberwareMeta";
import shopCss from "../shop.module.css";
import type { WeaponStateSummary } from "../view";

export type ViewLayout = "grid" | "list";

export interface InspectorMetaRow {
  readonly label: string;
  readonly value: string;
  readonly tone?: "yellow" | "cyan" | "bad";
}

export const CARD_FOCUS_BTN_STYLE: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 10,
  flex: "1 1 12rem",
  minWidth: 0,
  padding: 0,
  border: 0,
  background: "transparent",
  color: "inherit",
  font: "inherit",
  textAlign: "left",
  cursor: "inherit",
};

export function money(n: number): string {
  return n.toLocaleString("en-US");
}

export function resolveArtOrIcon(
  id: string,
  baseId: string | undefined,
  kind: string | undefined,
  subLabel: string,
  fallbackIcon: AssetId,
): { readonly asset: GearArtId; readonly isArtwork: boolean } {
  const art = itemArtOf(id);
  if (art) return { asset: art, isArtwork: art !== "notify.inventory" };
  if (kind === "weapon") {
    return { asset: weaponHudIconOf(baseId ?? id, subLabel), isArtwork: false };
  }
  return { asset: fallbackIcon, isArtwork: false };
}

export function ShowcaseStage({
  asset,
  isArtwork,
  alt,
  rarityTint,
  rarityText,
  cornerBadge,
}: {
  readonly asset: GearArtId;
  readonly isArtwork: boolean;
  readonly alt: string;
  readonly rarityTint: string;
  readonly rarityText: string | null;
  readonly cornerBadge?: ReactNode;
}) {
  const tilt = useCardTilt<HTMLDivElement>({ maxRotate: 5.5, shadowShift: 4 });

  return (
    <div className={shopCss.inspectShowcase} {...tilt}>
      <CellFrame />
      <span
        className={shopCss.inspectGrid}
        style={{ backgroundImage: cssUrl("fx.grid") }}
        aria-hidden
      />
      <span
        className={shopCss.inspectScanlines}
        style={{ backgroundImage: cssUrl("fx.scanlines") }}
        aria-hidden
      />
      <span className={shopCss.inspectGlare} aria-hidden />
      <div className={shopCss.inspectStageTop}>
        {rarityText ? <span className={shopCss.gridRarityTag}>{rarityText}</span> : <span />}
        {cornerBadge}
      </div>
      {isArtwork ? (
        <Asset id={asset} alt={alt} className={shopCss.inspectArt} />
      ) : (
        <Asset id={asset} height={54} tint={rarityTint} className={shopCss.inspectArt} />
      )}
      <span className={shopCss.inspectStageCode} aria-hidden>
        <Asset id="fluff.code" height={12} tint={rarityTint} />
      </span>
    </div>
  );
}

export function ShopCatalogCard({
  layout,
  id,
  baseId,
  kind,
  name,
  group,
  subLabel,
  rarity,
  rarityLabel,
  iconic,
  bulky,
  selected,
  locked,
  statusText,
  weaponSummary,
  pills,
  fallbackIcon,
  priceText,
  priceTone,
  actionLabel,
  actionDisabled,
  actionReason,
  onFocus,
  onAction,
}: {
  readonly layout: ViewLayout;
  readonly id: string;
  readonly baseId?: string | undefined;
  readonly kind?: string | undefined;
  readonly name: string;
  readonly group: string;
  readonly subLabel: string;
  readonly rarity: string | null;
  readonly rarityLabel: string | null;
  readonly iconic: boolean;
  readonly bulky: boolean;
  readonly selected: boolean;
  readonly locked: boolean;
  readonly statusText?: string | null;
  readonly weaponSummary?: WeaponStateSummary | null | undefined;
  readonly pills?: ReactNode;
  readonly fallbackIcon: AssetId;
  readonly priceText: string;
  readonly priceTone?: "short" | "sell" | "bad";
  readonly actionLabel: string;
  readonly actionDisabled: boolean;
  readonly actionReason?: string | undefined;
  readonly onFocus: () => void;
  readonly onAction: () => void;
}) {
  const rarityTint = rarityTintOf(rarity, iconic);
  const rarityText = rarityLabelOf(rarity, iconic) ?? rarityLabel;
  const visual = resolveArtOrIcon(id, baseId, kind, subLabel, fallbackIcon);
  const metaText = [
    subLabel && subLabel !== group ? subLabel : group,
    bulky ? "占手" : null,
    statusText,
  ]
    .filter(Boolean)
    .join(" · ");

  if (layout === "grid") {
    return (
      <li
        className={shopCss.gridCard}
        data-selected={selected || undefined}
        data-locked={locked || undefined}
        style={{ "--item-tint": rarityTint } as CSSProperties}
      >
        <CellFrame />
        <button type="button" className={shopCss.gridFocusBtn} onClick={onFocus}>
          <span className={shopCss.gridStage} aria-hidden>
            <span
              className={shopCss.gridStageGrid}
              style={{ backgroundImage: cssUrl("fx.grid") }}
            />
            <span className={shopCss.gridStageTop}>
              {rarityText ? <span className={shopCss.gridRarityTag}>{rarityText}</span> : <span />}
              <span className={shopCss.gridCornerPills}>{pills}</span>
            </span>
            {visual.isArtwork ? (
              <Asset id={visual.asset} alt={name} className={shopCss.gridArt} />
            ) : (
              <Asset id={visual.asset} height={32} tint={rarityTint} className={shopCss.gridArt} />
            )}
          </span>

          <span className={shopCss.gridInfo}>
            <span className={shopCss.gridNameRow}>
              <strong className={shopCss.gridName} title={name}>
                {name}
              </strong>
              {weaponSummary && weaponSummary.mods.length > 0 && (
                <span className={shopCss.ownedPill}>{weaponSummary.mods.length}改</span>
              )}
              {weaponSummary?.smartLink && <span className={shopCss.ownedPill}>联锁</span>}
            </span>
            <span className={shopCss.gridMeta} title={weaponSummary?.inlineText ?? metaText}>
              {weaponSummary?.inlineText ? `${metaText} · ${weaponSummary.inlineText}` : metaText}
            </span>
          </span>
        </button>

        <div className={shopCss.gridFooter}>
          <span
            className={shopCss.priceTag}
            data-short={priceTone === "short" || undefined}
            data-sell={priceTone === "sell" || undefined}
            data-tone={priceTone === "bad" ? "bad" : priceTone === "sell" ? "cyan" : undefined}
          >
            {priceText}
          </span>
          <Button small disabled={actionDisabled} reason={actionReason} onClick={onAction}>
            {actionLabel}
          </Button>
        </div>
      </li>
    );
  }

  const listMetaText = [
    rarityText,
    subLabel && subLabel !== group ? subLabel : null,
    bulky ? "占手" : null,
    statusText,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <li
      className={shopCss.itemCard}
      data-selected={selected || undefined}
      data-locked={locked || undefined}
      style={{ "--item-tint": rarityTint } as CSSProperties}
    >
      <CellFrame />
      <button type="button" style={CARD_FOCUS_BTN_STYLE} onClick={onFocus}>
        <span className={shopCss.thumbBox} aria-hidden>
          {visual.isArtwork ? (
            <Asset id={visual.asset} alt={name} className={shopCss.thumbImg} />
          ) : (
            <Asset id={visual.asset} height={26} tint={rarityTint} className={shopCss.thumbImg} />
          )}
        </span>

        <span className={shopCss.itemBody}>
          <span className={shopCss.itemTitleRow}>
            <strong className={shopCss.itemName}>{name}</strong>
            {pills}
            {weaponSummary && weaponSummary.mods.length > 0 && (
              <span className={shopCss.ownedPill}>已装 {weaponSummary.mods.length} 改</span>
            )}
            {weaponSummary?.smartLink && <span className={shopCss.ownedPill}>智能联锁</span>}
          </span>
          {listMetaText && <span className={shopCss.itemMeta}>{listMetaText}</span>}
          {weaponSummary?.inlineText && (
            <span className={shopCss.itemModLine}>{weaponSummary.inlineText}</span>
          )}
        </span>
      </button>

      <div className={shopCss.itemAside}>
        <span
          className={shopCss.priceTag}
          data-short={priceTone === "short" || undefined}
          data-sell={priceTone === "sell" || undefined}
          data-tone={priceTone === "bad" ? "bad" : priceTone === "sell" ? "cyan" : undefined}
        >
          {priceText}
        </span>
        <Button small disabled={actionDisabled} reason={actionReason} onClick={onAction}>
          {actionLabel}
        </Button>
      </div>
    </li>
  );
}

export function ShopInspector({
  mode,
  id,
  baseId,
  kind,
  name,
  group,
  subLabel,
  rarity,
  rarityLabel,
  iconic,
  bulky,
  chargesText,
  healPercent,
  ability,
  weaponSummary,
  fallbackIcon,
  stageBadge,
  primaryLabel,
  primaryValue,
  primaryTone,
  rows,
  alert,
  actionLabel,
  actionDisabled,
  actionReason,
  onAction,
}: {
  readonly mode: "buy" | "sell";
  readonly id: string;
  readonly baseId?: string | undefined;
  readonly kind?: string | undefined;
  readonly name: string;
  readonly group: string;
  readonly subLabel: string;
  readonly rarity: string | null;
  readonly rarityLabel: string | null;
  readonly iconic: boolean;
  readonly bulky: boolean;
  readonly chargesText: string | null;
  readonly healPercent: number | null;
  readonly ability: string | null;
  readonly weaponSummary?: WeaponStateSummary | null | undefined;
  readonly fallbackIcon: AssetId;
  readonly stageBadge?: ReactNode;
  readonly primaryLabel: string;
  readonly primaryValue: string;
  readonly primaryTone?: "yellow" | "cyan" | "bad";
  readonly rows: readonly InspectorMetaRow[];
  readonly alert: string | null;
  readonly actionLabel: string;
  readonly actionDisabled: boolean;
  readonly actionReason?: string | undefined;
  readonly onAction: () => void;
}) {
  const rarityTint = rarityTintOf(rarity, iconic);
  const rarityText = rarityLabelOf(rarity, iconic) ?? rarityLabel;
  const visual = resolveArtOrIcon(id, baseId, kind, subLabel, fallbackIcon);

  return (
    <aside
      className={shopCss.inspector}
      data-split="true"
      aria-label="商品详情检视"
      style={{ "--item-tint": rarityTint } as CSSProperties}
    >
      <CellFrame />
      <div className={shopCss.inspectScroll}>
        <ShowcaseStage
          asset={visual.asset}
          isArtwork={visual.isArtwork}
          alt={name}
          rarityTint={rarityTint}
          rarityText={rarityText}
          cornerBadge={stageBadge}
        />
        {itemArtIsFallback(id) && <p className={shopCss.inspectArtCaption}>同类示意图</p>}

        <div className={shopCss.inspectHeader}>
          <h3>{name}</h3>
          <p>{subLabel || group}</p>
        </div>

        <div className={shopCss.inspectTags}>
          <span className={shopCss.inspectTag}>{group}</span>
          {subLabel && subLabel !== group && <span className={shopCss.inspectTag}>{subLabel}</span>}
          {rarityText && (
            <span
              className={shopCss.inspectTag}
              data-rarity={rarity ?? (iconic ? "iconic" : undefined)}
              data-tone="rarity"
            >
              {rarityText}
            </span>
          )}
          {bulky && (
            <span className={shopCss.inspectTag} data-tone="yellow">
              占手大件
            </span>
          )}
          {chargesText && <span className={shopCss.inspectTag}>{chargesText}</span>}
          {healPercent !== null && (
            <span className={shopCss.inspectTag}>回复 {healPercent}% 生命</span>
          )}
        </div>

        <p className={shopCss.inspectAbility}>
          {ability?.trim() || "尚未记录这件物品的详细描述。"}
        </p>

        {weaponSummary && (
          <div className={shopCss.inspectWeaponState}>
            <span className={shopCss.inspectWeaponTitle}>{"WEAPON CONFIG // 随枪改装"}</span>
            {weaponSummary.smartLink && (
              <div className={shopCss.inspectMetaRow}>
                <span>结构改造</span>
                <strong data-tone="cyan">智能靶向联锁</strong>
              </div>
            )}
            {weaponSummary.mods.map((m) => (
              <div key={m.slot} className={shopCss.inspectMetaRow}>
                <span>{m.slotLabel}改装</span>
                <strong>
                  {m.modName}
                  {m.locked ? "（固锁）" : ""}
                </strong>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className={shopCss.inspectFooter}>
        <div
          className={shopCss.ledgerCard}
          data-mode={mode}
          data-bad={primaryTone === "bad" || undefined}
        >
          <div className={shopCss.ledgerPrimary}>
            <span>{primaryLabel}</span>
            <strong className={shopCss.ledgerPrice} data-tone={primaryTone}>
              {primaryValue}
            </strong>
          </div>
          <div className={shopCss.inspectMetaGrid}>
            {rows.map((row) => (
              <div key={row.label} className={shopCss.inspectMetaRow}>
                <span>{row.label}</span>
                <strong data-tone={row.tone}>{row.value}</strong>
              </div>
            ))}
          </div>
        </div>

        {alert && <p className={shopCss.inspectAlert}>{alert}</p>}

        <div className={shopCss.inspectActions}>
          <Button primary disabled={actionDisabled} reason={actionReason} onClick={onAction}>
            {actionLabel}
          </Button>
        </div>
      </div>
    </aside>
  );
}
