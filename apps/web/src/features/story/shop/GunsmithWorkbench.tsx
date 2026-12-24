import type { inventoryRules } from "@cp/core";
import { type CSSProperties, useState } from "react";
import { Asset } from "../../../ui/Asset";
import { Button } from "../../../ui/Button";
import { CellFrame } from "../../../ui/FrameBox";
import { itemArtOf, weaponHudIconOf } from "../art";
import { rarityLabelOf, rarityTintOf } from "../cyberwareMeta";
import shopCss from "../shop.module.css";
import {
  CONCEALMENT_LABELS,
  NOISE_LABELS,
  type View,
  type WeaponConcealment,
  type WeaponNoise,
} from "../view";
import { money, ShowcaseStage } from "./ShopCatalogCard";

type ShopView = View["shops"][number];
type GunsmithView = NonNullable<ShopView["gunsmith"]>;
export type GunsmithWeapon = GunsmithView["weapons"][number];
export type GunsmithPayload = Omit<inventoryRules.GunsmithAction, "type" | "shop">;

export interface GunsmithPreview {
  readonly concealment: WeaponConcealment;
  readonly noise: WeaponNoise;
  readonly smartLink: boolean;
}

export interface GunsmithConfirm {
  readonly kind: "gunsmith";
  readonly weapon: GunsmithWeapon;
  readonly title: string;
  readonly description: string;
  readonly payload: GunsmithPayload;
  readonly partsFee: number;
  readonly serviceFee: number;
  readonly total: number;
  readonly preview: GunsmithPreview;
}

export function GunsmithInspector({
  weapon,
  eddies,
  working,
  blocked,
  onConfirm,
}: {
  readonly weapon: GunsmithWeapon;
  readonly eddies: number;
  readonly working: boolean;
  readonly blocked: string | null;
  readonly onConfirm: (confirm: GunsmithConfirm) => void;
}) {
  const [hoveredPreview, setHoveredPreview] = useState<GunsmithPreview | null>(null);
  const art = itemArtOf(weapon.id);
  const hudIcon = weaponHudIconOf(weapon.baseId ?? weapon.id, weapon.subLabel);
  const rarityTint = rarityTintOf(weapon.rarity, weapon.iconic);
  const rarityText = rarityLabelOf(weapon.rarity, weapon.iconic) ?? weapon.rarityLabel;
  const isMelee = weapon.subLabel.includes("刀剑") || weapon.subLabel.includes("钝器");

  const activePreview = hoveredPreview;
  const concealChanged = Boolean(activePreview && activePreview.concealment !== weapon.concealment);
  const noiseChanged = Boolean(activePreview && activePreview.noise !== weapon.noise);
  const smartChanged = Boolean(activePreview && activePreview.smartLink !== weapon.grantsSmartLink);
  const installedCount = weapon.slots.filter((s) => s.installed !== null).length;

  const previewBind = (preview: GunsmithPreview) => ({
    onMouseEnter: () => setHoveredPreview(preview),
    onMouseLeave: () => setHoveredPreview(null),
    onFocus: () => setHoveredPreview(preview),
    onBlur: () => setHoveredPreview(null),
  });

  const smartTotal = weapon.smartLinkConvert.total;
  const smartShort = smartTotal !== null && smartTotal > eddies;
  const smartDisabled =
    working ||
    Boolean(blocked) ||
    !weapon.smartLinkConvert.eligible ||
    weapon.smartLinkConvert.installed ||
    smartTotal === null ||
    Boolean(weapon.smartLinkConvert.locked) ||
    smartShort;
  const smartReason =
    blocked ?? weapon.smartLinkConvert.locked ?? (smartShort ? "欧元不够" : undefined);

  return (
    <aside
      className={shopCss.inspector}
      aria-label="枪匠工坊检视台"
      style={{ "--item-tint": rarityTint } as CSSProperties}
    >
      <CellFrame />
      <ShowcaseStage
        asset={art ?? hudIcon}
        isArtwork={Boolean(art)}
        alt={weapon.name}
        rarityTint={rarityTint}
        rarityText={rarityText}
        cornerBadge={
          <span className={shopCss.ownedPill}>
            槽位 {installedCount}/{weapon.slots.length}
          </span>
        }
      />

      <div className={shopCss.inspectHeader}>
        <h3>{weapon.name}</h3>
        <p>{weapon.subLabel}</p>
      </div>

      <div className={shopCss.gsPreviewBox}>
        <div className={shopCss.gsMetric} data-changed={concealChanged || undefined}>
          <span className={shopCss.gsMetricLabel}>隐蔽携行</span>
          <strong className={shopCss.gsMetricValue}>
            {CONCEALMENT_LABELS[weapon.concealment]}
            {concealChanged && activePreview
              ? ` → ${CONCEALMENT_LABELS[activePreview.concealment]}`
              : ""}
          </strong>
        </div>
        {!isMelee && (
          <div className={shopCss.gsMetric} data-changed={noiseChanged || undefined}>
            <span className={shopCss.gsMetricLabel}>声学特征</span>
            <strong className={shopCss.gsMetricValue}>
              {NOISE_LABELS[weapon.noise]}
              {noiseChanged && activePreview ? ` → ${NOISE_LABELS[activePreview.noise]}` : ""}
            </strong>
          </div>
        )}
        {(weapon.grantsSmartLink || weapon.smartLinkConvert.eligible || smartChanged) && (
          <div className={shopCss.gsMetric} data-changed={smartChanged || undefined}>
            <span className={shopCss.gsMetricLabel}>智能联锁</span>
            <strong className={shopCss.gsMetricValue}>
              {weapon.grantsSmartLink ? "已激活" : "未激活"}
              {smartChanged && activePreview
                ? ` → ${activePreview.smartLink ? "已激活" : "未激活"}`
                : ""}
            </strong>
          </div>
        )}
      </div>

      {blocked && <p className={shopCss.inspectAlert}>{blocked}</p>}

      {weapon.smartLinkConvert.eligible && (
        <section className={shopCss.gsSection} aria-label="结构改造">
          <h4 className={shopCss.gsSectionTitle}>
            <Asset id="interaction.engineering" height={13} tint="var(--cp-yellow)" />
            结构改造
          </h4>
          <div className={shopCss.gsServiceCard}>
            <div className={shopCss.gsServiceInfo}>
              <strong>智能靶向联锁模块</strong>
              <small>
                {weapon.smartLinkConvert.installed
                  ? "当前武器已具备自主智能自导联锁"
                  : smartTotal !== null
                    ? `配件 ${money(weapon.smartLinkConvert.partsFee ?? 0)} + 工时 ${money(weapon.smartLinkConvert.serviceFee ?? 0)} = ${money(smartTotal)} 欧元`
                    : (weapon.smartLinkConvert.locked ?? "暂不可改造")}
              </small>
            </div>
            {!weapon.smartLinkConvert.installed && smartTotal !== null && (
              <div
                className={shopCss.gsActionWrap}
                {...previewBind(weapon.smartLinkConvert.preview)}
              >
                <Button
                  small
                  primary={!smartDisabled}
                  disabled={smartDisabled}
                  reason={smartReason}
                  onClick={() => {
                    const payload: GunsmithPayload = {
                      action: "convert",
                      conversion: "smart-link",
                      weapon: weapon.id,
                    };
                    onConfirm({
                      kind: "gunsmith",
                      weapon,
                      title: "加装智能靶向联锁",
                      description: `为 ${weapon.name} 加装独立智能校准联锁模块，无需手部智能连接义体亦可激活自导锁定。`,
                      payload,
                      partsFee: weapon.smartLinkConvert.partsFee ?? 0,
                      serviceFee: weapon.smartLinkConvert.serviceFee ?? 0,
                      total: smartTotal,
                      preview: weapon.smartLinkConvert.preview,
                    });
                  }}
                >
                  {`加装 ${money(smartTotal)}€`}
                </Button>
              </div>
            )}
          </div>
        </section>
      )}

      <section className={shopCss.gsSection} aria-label="改装槽位与货架直装">
        <h4 className={shopCss.gsSectionTitle}>
          <Asset id="interaction.techie" height={13} tint="var(--cp-yellow)" />
          槽位深改与货架直装
        </h4>
        {weapon.slots.map((slotEntry) => {
          const installed = slotEntry.installed;
          const detachFee = installed?.detachFee ?? null;
          const detachShort = detachFee !== null && detachFee > eddies;
          const detachDisabled =
            working ||
            Boolean(blocked) ||
            detachFee === null ||
            Boolean(installed?.detachLocked) ||
            detachShort;
          const lockFee = installed?.lockFee ?? null;
          const lockShort = lockFee !== null && lockFee > eddies;
          const lockDisabled =
            working ||
            Boolean(blocked) ||
            lockFee === null ||
            Boolean(installed?.lockLocked) ||
            lockShort;

          return (
            <div
              key={slotEntry.slot}
              className={shopCss.gsSlotCard}
              data-locked-slot={slotEntry.lockedSlot || undefined}
            >
              <div className={shopCss.gsSlotHead}>
                <strong>{slotEntry.label}</strong>
                <span className={slotEntry.lockedSlot ? shopCss.stockPill : shopCss.ownedPill}>
                  {slotEntry.lockedSlot ? "精工固锁" : "常规槽位"}
                </span>
              </div>

              {installed ? (
                <div className={shopCss.gsInstalledRow}>
                  <div className={shopCss.gsInstalledCopy}>
                    <b>{installed.name}</b>
                    {installed.ability && <small>{installed.ability}</small>}
                  </div>
                  <div className={shopCss.gsInstalledBtns}>
                    {slotEntry.lockedSlot && detachFee !== null && (
                      <div
                        className={shopCss.gsActionWrap}
                        {...previewBind(installed.detachPreview)}
                      >
                        <Button
                          small
                          disabled={detachDisabled}
                          reason={
                            blocked ??
                            installed.detachLocked ??
                            (detachShort ? "欧元不够" : undefined)
                          }
                          onClick={() => {
                            const payload: GunsmithPayload = {
                              action: "detach",
                              weapon: weapon.id,
                              mod: installed.id,
                              slot: slotEntry.slot,
                            };
                            onConfirm({
                              kind: "gunsmith",
                              weapon,
                              title: `解锁并拆下 ${installed.name}`,
                              description: `由枪匠解除 ${weapon.name} 的${slotEntry.label}固锁并将 ${installed.name} 完整拆下退回背包。`,
                              payload,
                              partsFee: 0,
                              serviceFee: detachFee,
                              total: detachFee,
                              preview: installed.detachPreview,
                            });
                          }}
                        >
                          {`解锁拆下 ${money(detachFee)}€`}
                        </Button>
                      </div>
                    )}
                    {!slotEntry.lockedSlot && lockFee !== null && (
                      <Button
                        small
                        disabled={lockDisabled}
                        reason={
                          blocked ?? installed.lockLocked ?? (lockShort ? "欧元不够" : undefined)
                        }
                        onClick={() => {
                          const payload: GunsmithPayload = {
                            action: "convert",
                            conversion: "precision-lock",
                            weapon: weapon.id,
                            slot: slotEntry.slot,
                          };
                          onConfirm({
                            kind: "gunsmith",
                            weapon,
                            title: `精工固锁 ${slotEntry.label}`,
                            description: `将当前安装在${slotEntry.label}的 ${installed.name} 进行精工校准固锁，避免松动偏移。`,
                            payload,
                            partsFee: 0,
                            serviceFee: lockFee,
                            total: lockFee,
                            preview: installed.lockPreview,
                          });
                        }}
                      >
                        {`固锁 ${money(lockFee)}€`}
                      </Button>
                    )}
                  </div>
                </div>
              ) : (
                <p className={shopCss.gsEmptySlot}>该槽位当前空置</p>
              )}

              {slotEntry.options.length > 0 ? (
                <ul className={shopCss.gsOptList}>
                  {slotEntry.options.map((opt) => {
                    const total = opt.total;
                    const optShort = total !== null && total > eddies;
                    const optDisabled =
                      working ||
                      Boolean(blocked) ||
                      total === null ||
                      Boolean(opt.locked) ||
                      optShort;
                    const optReason = blocked ?? opt.locked ?? (optShort ? "欧元不够" : undefined);
                    const optArt = itemArtOf(opt.id);
                    const payload: GunsmithPayload = {
                      action: "install",
                      weapon: weapon.id,
                      mod: opt.id,
                      source: opt.source,
                      ...(installed ? { replace: installed.id } : {}),
                    };

                    return (
                      <li
                        key={`${opt.source}:${opt.id}`}
                        className={shopCss.gsOptItem}
                        style={{ "--item-tint": rarityTintOf(opt.rarity) } as CSSProperties}
                        {...previewBind(opt.preview)}
                      >
                        {optArt && <Asset id={optArt} className={shopCss.gsOptArt} />}
                        <div className={shopCss.gsOptCopy}>
                          <div className={shopCss.gsOptTop}>
                            <b>{opt.name}</b>
                            <span className={shopCss.stockPill}>
                              {opt.source === "shelf"
                                ? `货架 · 剩 ${opt.left}`
                                : `背包自带 · ×${opt.left}`}
                            </span>
                          </div>
                          {opt.ability && <small>{opt.ability}</small>}
                          {total !== null && (
                            <span className={shopCss.gsOptPrice}>
                              {opt.partsFee
                                ? `配件 ${money(opt.partsFee)} + 工时 ${money(opt.serviceFee ?? 0)} = ${money(total)} 欧元`
                                : `工时 ${money(total)} 欧元`}
                            </span>
                          )}
                        </div>
                        <Button
                          small
                          disabled={optDisabled}
                          reason={optReason}
                          onClick={() => {
                            if (total === null) return;
                            onConfirm({
                              kind: "gunsmith",
                              weapon,
                              title: `${installed ? "换装" : "安装"} ${opt.name}`,
                              description: `${
                                opt.source === "shelf"
                                  ? "从本店货架购入并由枪匠"
                                  : "使用背包自带配件并由枪匠"
                              }为 ${weapon.name} 的${slotEntry.label}${
                                installed ? `换装（替换下的 ${installed.name} 退回背包）` : "加装"
                              }。`,
                              payload,
                              partsFee: opt.partsFee ?? 0,
                              serviceFee: opt.serviceFee ?? 0,
                              total,
                              preview: opt.preview,
                            });
                          }}
                        >
                          {installed ? "换装" : "安装"}
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className={shopCss.gsEmptySlot}>本店货架与背包暂无可装配件</p>
              )}
            </div>
          );
        })}
      </section>
    </aside>
  );
}
