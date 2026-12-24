import { inventoryRules } from "@cp/core";
import { ActionButton } from "../../../ui/ActionButton";
import { Asset, cssUrl, NineSlice } from "../../../ui/Asset";
import { Button } from "../../../ui/Button";
import { CellFrame } from "../../../ui/FrameBox";
import { itemArtIsFallback, itemArtOf } from "../art";
import mediaStyles from "../content-media.module.css";
import styles from "../inventory.module.css";
import { vehicleArtOf } from "../vehicle-art";
import { CONCEALMENT_LABELS, NOISE_LABELS, type View, woundTelemetry } from "../view";
import { type ShopModMeta, WeaponSlotInspector } from "../WeaponSlotInspector";
import type {
  InventoryEntry,
  InventoryViewKey,
  PickedItem,
  PlaceInventoryItem,
  RunDirectUse,
  SelectedItemCtx,
  StorageGroup,
  TransferInventoryItem,
} from "./types";

type CompanionView = View["npcs"][number];

export function InventoryDetailPane({
  view,
  selectedEntry,
  selectedCtx,
  selectedIsWorn,
  selectedIndex,
  allCarried,
  storageByKey,
  ownGroups,
  storeTargets,
  storeTarget,
  canDirectStoreNow,
  canExchangeGearNow,
  nearbyCompanions,
  shopModMeta,
  openSlotPicker,
  usingItem,
  disabledReason,
  itemName,
  setPickedItem,
  setOpenSlotPicker,
  setPreferredStoreKey,
  onSelectView,
  onCallVehicle,
  onPlaceItem,
  onTransferItem,
  onEquip,
  onUnequip,
  onMod,
  onHeal,
  onSuppressant,
  onFieldAid,
  onUseConsumable,
  onUse,
  onActionDraft,
  onChipAction,
  onExchangeCompanionGear,
  triggerEquip,
  triggerUnequip,
  triggerMod,
  runDirectUse,
}: {
  readonly view: View;
  readonly selectedEntry: InventoryEntry | null;
  readonly selectedCtx: SelectedItemCtx | null;
  readonly selectedIsWorn: boolean;
  readonly selectedIndex: number;
  readonly allCarried: readonly (readonly [string, number])[];
  readonly storageByKey: ReadonlyMap<string, StorageGroup>;
  readonly ownGroups: readonly StorageGroup[];
  readonly storeTargets: readonly StorageGroup[];
  readonly storeTarget: StorageGroup | null;
  readonly canDirectStoreNow: boolean;
  readonly canExchangeGearNow: boolean;
  readonly nearbyCompanions: readonly CompanionView[];
  readonly shopModMeta: ReadonlyMap<string, ShopModMeta>;
  readonly openSlotPicker: {
    readonly weaponId: string;
    readonly slot: inventoryRules.ModSlot;
  } | null;
  readonly usingItem: boolean;
  readonly disabledReason: string | undefined;
  readonly itemName: (id: string) => string;
  readonly setPickedItem: (picked: PickedItem | null) => void;
  readonly setOpenSlotPicker: (
    next: { readonly weaponId: string; readonly slot: inventoryRules.ModSlot } | null,
  ) => void;
  readonly setPreferredStoreKey: (key: string | null) => void;
  readonly onSelectView: (viewKey: InventoryViewKey) => void;
  readonly onCallVehicle?: ((id: string) => Promise<void>) | undefined;
  readonly onPlaceItem?: PlaceInventoryItem | undefined;
  readonly onTransferItem?: TransferInventoryItem | undefined;
  readonly onEquip?: ((id: string) => void) | undefined;
  readonly onUnequip?: ((id: string) => void) | undefined;
  readonly onMod?: ((action: "attach" | "detach", weapon: string, mod: string) => void) | undefined;
  readonly onHeal?: ((id: string) => Promise<void>) | undefined;
  readonly onSuppressant?: (() => Promise<void>) | undefined;
  readonly onFieldAid?: ((id: string) => Promise<void>) | undefined;
  readonly onUseConsumable?: ((id: string) => Promise<void>) | undefined;
  readonly onUse?: ((id: string) => void) | undefined;
  readonly onActionDraft?: ((text: string) => void) | undefined;
  readonly onChipAction?:
    | ((action: "inspect" | "equip" | "unequip", carrier: string) => Promise<void>)
    | undefined;
  readonly onExchangeCompanionGear?:
    | ((id: string, action: "give" | "take", item: string) => Promise<void>)
    | undefined;
  readonly triggerEquip: (id: string, kind: string | undefined) => void;
  readonly triggerUnequip: (id: string) => void;
  readonly triggerMod: (action: "attach" | "detach", weapon: string, mod: string) => void;
  readonly runDirectUse: RunDirectUse;
}) {
  const { inventory } = view;

  if (selectedEntry?.entryType === "vehicle") {
    const { vehicle } = selectedEntry;
    const art = vehicleArtOf(vehicle.model);
    const trunk = storageByKey.get(selectedEntry.key);
    const trunkCount = trunk ? trunk.items.reduce((sum, row) => sum + row.count, 0) : 0;
    const trunkReachable = Boolean(trunk && (trunk.canTake || trunk.canStore));
    const locationText =
      vehicle.location === null
        ? "位置未知"
        : vehicle.here
          ? `停在当前地点 · ${vehicle.locationName}`
          : `停在 ${vehicle.locationName}`;

    return (
      <article key={selectedEntry.key} className={styles.detailCard} aria-label="选中车辆详情">
        <CellFrame />
        <span
          className={styles.detailGrid}
          style={{ backgroundImage: cssUrl("fx.grid") }}
          aria-hidden
        />

        <header className={styles.detailHead}>
          <div className={styles.detailTitleRow}>
            <strong className={styles.detailTitle}>{vehicle.name}</strong>
            {vehicle.maker && <span className={styles.itemCarryTag}>{vehicle.maker}</span>}
          </div>
          <div className={styles.detailTags}>
            <span className={styles.pill}>
              <NineSlice id="cyber.gaugeLabel" tint="rgb(94 246 255 / 16%)" slice={4} />
              <span className={styles.pillText}>{vehicle.classLabel || "载具"}</span>
            </span>
            {vehicle.here && (
              <span className={styles.pillActive}>
                <NineSlice id="cyber.gaugeLabel" tint="var(--cp-yellow)" slice={4} />
                <span className={styles.pillText}>在身边</span>
              </span>
            )}
            <span className={styles.pill}>
              <NineSlice
                id="cyber.gaugeLabel"
                tint={
                  vehicle.condition === "wrecked"
                    ? "rgb(255 68 68 / 28%)"
                    : vehicle.condition === "damaged"
                      ? "rgb(252 238 10 / 22%)"
                      : "rgb(74 222 128 / 18%)"
                }
                slice={4}
              />
              <span className={styles.pillText}>车况：{vehicle.conditionLabel}</span>
            </span>
            {vehicle.stolen && (
              <span className={styles.pill}>
                <NineSlice id="cyber.gaugeLabel" tint="rgb(252 238 10 / 22%)" slice={4} />
                <span className={styles.pillText}>赃车</span>
              </span>
            )}
            {vehicle.seats > 0 && (
              <span className={styles.pill}>
                <NineSlice id="cyber.gaugeLabel" tint="rgb(148 163 184 / 16%)" slice={4} />
                <span className={styles.pillText}>{vehicle.seats} 座</span>
              </span>
            )}
          </div>
        </header>

        <div className={styles.detailScroll}>
          {art && (
            <div className={styles.showcase} aria-hidden>
              <CellFrame />
              <span
                className={styles.showcaseGrid}
                style={{ backgroundImage: cssUrl("fx.grid") }}
              />
              {vehicle.classLabel && (
                <span className={styles.showcaseCornerLeft}>{vehicle.classLabel}</span>
              )}
              {vehicle.speed > 0 && (
                <span className={styles.showcaseCornerRight}>极速 {vehicle.speed}</span>
              )}
              <Asset id={art} className={styles.showcaseArt} />
            </div>
          )}

          <div className={styles.detailCopy}>
            <p className={styles.detailDesc}>{locationText}</p>
            <p className={styles.detailStat}>
              {trunk
                ? trunkCount > 0
                  ? `后备箱内存放 ${trunkCount} 件物品${trunkReachable ? "（当前就在现场，可直接存取）" : "（远端只读）"}`
                  : `后备箱为空${trunkReachable ? "（当前就在现场，可将随身物品存入）" : ""}`
                : "该车辆暂无可用储物空间"}
            </p>
            {trunk?.blockedReason && <p className={styles.actionHint}>{trunk.blockedReason}</p>}
          </div>
        </div>

        <footer className={styles.detailFooter}>
          <div className={styles.actionRow}>
            {!vehicle.here &&
              !vehicle.stolen &&
              vehicle.condition !== "wrecked" &&
              onCallVehicle && (
                <Button
                  small
                  primary
                  disabled={Boolean(disabledReason) || Boolean(view.combat.active)}
                  onClick={() => void onCallVehicle(vehicle.id)}
                >
                  呼叫到当前位置
                </Button>
              )}
            {trunk && (
              <Button
                small
                primary={trunkReachable}
                onClick={() => onSelectView(selectedEntry.key)}
              >
                {trunkReachable
                  ? trunkCount > 0
                    ? `打开后备箱（${trunkCount} 件）→`
                    : "打开后备箱 →"
                  : `查看后备箱（${trunkCount} 件）→`}
              </Button>
            )}
          </div>
          <p className={styles.actionHint}>
            {trunkReachable
              ? "双击车辆条目或按 Enter 可直接切到后备箱。"
              : vehicle.stolen
                ? "偷来的车未绑定自动驾驶呼叫链路，需返回车辆停放地点使用。"
                : vehicle.condition === "wrecked"
                  ? "车辆已报废，无法远程呼叫。"
                  : "可以远程呼叫爱车自动驶来（约 5 分钟），或自行前往取车。"}
          </p>
        </footer>
      </article>
    );
  }

  if (selectedEntry?.entryType === "stored") {
    const { item, group } = selectedEntry;
    const art = itemArtOf(item.id);
    const canOperate = Boolean(
      !disabledReason && !view.combat.active && view.health.condition === "up",
    );
    const canTakeHere = Boolean(group.canTake && onPlaceItem && canOperate);
    const batchTakeCount = item.count > 1 ? Math.min(item.count, 99) : 0;
    const transferTargets =
      canTakeHere && onTransferItem
        ? ownGroups.filter((other) => other.key !== group.key && other.canStore)
        : [];

    return (
      <article
        key={selectedEntry.key}
        className={styles.detailCard}
        data-rarity={item.rarity ?? undefined}
        data-iconic={item.iconic || undefined}
        aria-label="选中存放物品详情"
      >
        <CellFrame />
        <span
          className={styles.detailGrid}
          style={{ backgroundImage: cssUrl("fx.grid") }}
          aria-hidden
        />
        {item.rarity && (
          <NineSlice
            id="cyber.cellRarity"
            tint="var(--rarity)"
            slice={0}
            className={styles.detailRarityBar}
          />
        )}

        <header className={styles.detailHead}>
          <div className={styles.detailTitleRow}>
            <strong className={styles.detailTitle}>{item.name}</strong>
            {item.count > 1 && <b className={styles.detailCount}>×{item.count}</b>}
          </div>
          <div className={styles.detailTags}>
            {item.rarityLabel && (
              <span className={styles.pillRarity}>
                <NineSlice id="cyber.gaugeLabel" tint="var(--rarity, var(--cp-cyan))" slice={4} />
                <span className={styles.pillText}>{item.rarityLabel}</span>
              </span>
            )}
            <span className={styles.pill}>
              <NineSlice id="cyber.gaugeLabel" tint="rgb(94 246 255 / 16%)" slice={4} />
              <span className={styles.pillText}>{item.subLabel}</span>
            </span>
            <span className={styles.pill}>
              <NineSlice
                id="cyber.gaugeLabel"
                tint={group.canTake ? "rgb(74 222 128 / 18%)" : "rgb(148 163 184 / 16%)"}
                slice={4}
              />
              <span className={styles.pillText}>
                {group.name} · {group.locationName}
              </span>
            </span>
            {item.carryUnits > 0 && (
              <span className={styles.pill}>
                <NineSlice id="cyber.gaugeLabel" tint="rgb(148 163 184 / 16%)" slice={4} />
                <span className={styles.pillText}>负担 {item.carryUnits}</span>
              </span>
            )}
            {item.remaining !== null && item.charges && (
              <span className={styles.pill}>
                <NineSlice id="cyber.gaugeLabel" tint="rgb(94 246 255 / 16%)" slice={4} />
                <span className={styles.pillText}>
                  剩余 {item.remaining}/{item.charges} 次
                </span>
              </span>
            )}
          </div>
        </header>

        <div className={styles.detailScroll}>
          {art && (
            <div className={styles.showcase} aria-hidden>
              <CellFrame />
              <span
                className={styles.showcaseGrid}
                style={{ backgroundImage: cssUrl("fx.grid") }}
              />
              {item.rarityLabel && (
                <span className={styles.showcaseCornerLeft}>{item.rarityLabel}</span>
              )}
              {item.carryUnits > 0 && (
                <span className={styles.showcaseCornerRight}>负担 {item.carryUnits}</span>
              )}
              <Asset id={art} className={styles.showcaseArt} />
              {itemArtIsFallback(item.id) && (
                <span className={styles.showcaseCaption}>同类示意图</span>
              )}
            </div>
          )}

          <div className={styles.detailCopy}>
            <p className={styles.detailDesc}>
              {item.ability?.trim() || "尚未记录这件物品的详细描述。"}
            </p>
            {item.origin && <p className={styles.detailStat}>来源：{item.origin}</p>}
          </div>
        </div>

        <footer className={styles.detailFooter}>
          {canTakeHere && onPlaceItem ? (
            <>
              <div className={styles.actionRow}>
                <Button
                  small
                  primary
                  disabled={usingItem}
                  onClick={() => {
                    const nextFallback = Math.max(selectedIndex, 0);
                    if (item.count <= 1) {
                      setPickedItem({
                        id: item.id,
                        entryType: "stored",
                        groupKey: group.key,
                        fallbackIndex: nextFallback,
                      });
                    }
                    void runDirectUse(
                      () => onPlaceItem("take", item.id, group.target, undefined, 1),
                      `已从${group.name}取回「${item.name}」`,
                      item.id,
                    );
                  }}
                >
                  {usingItem ? "正在处理…" : item.count > 1 ? "取回 1 件" : "取回随身"}
                </Button>
                {batchTakeCount > 1 && (
                  <Button
                    small
                    disabled={usingItem}
                    onClick={() => {
                      const nextFallback = Math.max(selectedIndex, 0);
                      setPickedItem({
                        id: item.id,
                        entryType: "stored",
                        groupKey: group.key,
                        fallbackIndex: nextFallback,
                      });
                      void runDirectUse(
                        () => onPlaceItem("take", item.id, group.target, undefined, batchTakeCount),
                        `已从${group.name}取回「${item.name}」×${batchTakeCount}`,
                        item.id,
                      );
                    }}
                  >
                    全部取回 ({batchTakeCount})
                  </Button>
                )}
              </div>

              {transferTargets.length > 0 && onTransferItem && (
                <div className={styles.storeBar}>
                  <div className={styles.storeActions}>
                    {transferTargets.map((dest) => (
                      <Button
                        key={dest.key}
                        small
                        disabled={usingItem}
                        onClick={() => {
                          const nextFallback = Math.max(selectedIndex, 0);
                          if (item.count <= 1) {
                            setPickedItem({
                              id: item.id,
                              entryType: "stored",
                              groupKey: group.key,
                              fallbackIndex: nextFallback,
                            });
                          }
                          void runDirectUse(
                            () => onTransferItem(item.id, group.target, dest.target, 1),
                            `已将「${item.name}」转至${dest.name}`,
                            item.id,
                          );
                        }}
                      >
                        {item.count > 1 ? `转 1 件到${dest.name}` : `转到${dest.name}`}
                      </Button>
                    ))}
                    {batchTakeCount > 1 &&
                      transferTargets.map((dest) => (
                        <Button
                          key={`${dest.key}:all`}
                          small
                          disabled={usingItem}
                          onClick={() => {
                            const nextFallback = Math.max(selectedIndex, 0);
                            setPickedItem({
                              id: item.id,
                              entryType: "stored",
                              groupKey: group.key,
                              fallbackIndex: nextFallback,
                            });
                            void runDirectUse(
                              () =>
                                onTransferItem(item.id, group.target, dest.target, batchTakeCount),
                              `已将「${item.name}」×${batchTakeCount} 转至${dest.name}`,
                              item.id,
                            );
                          }}
                        >
                          全部转到{dest.name} ({batchTakeCount})
                        </Button>
                      ))}
                  </div>
                </div>
              )}
            </>
          ) : (
            <p className={styles.actionHint}>
              {disabledReason ||
                (view.combat.active
                  ? "交战中存取物品需要在行动里描述"
                  : view.health.condition !== "up"
                    ? "当前无法自行存取物品"
                    : (group.blockedReason ?? "当前位置只读"))}
            </p>
          )}
        </footer>
      </article>
    );
  }

  if (!selectedCtx) return null;

  const {
    id,
    count,
    to,
    detail,
    chip,
    quick,
    kind,
    usable,
    remaining,
    useSpare,
    directHeal,
    directSuppressant,
    isFieldAid,
    directFieldAid,
    directConsumable,
    fieldAidBlocked,
    tacticalDraft,
    useBlocked,
    directUseMissing,
  } = selectedCtx;
  const art = itemArtOf(id);
  const rarity = detail?.rarity ?? inventory.rarity[id];
  const modSlot =
    kind === "mod"
      ? inventoryRules.ModSlotSchema.options.find(
          (s) => detail?.subLabel === `改装 · ${inventoryRules.MOD_SLOT_LABELS[s]}`,
        )
      : undefined;
  const modTargets = selectedIsWorn ? [] : (inventory.modTargets[id] ?? []);
  const carryUnits = detail?.carryUnits ?? 0;

  return (
    <article
      key={id}
      className={styles.detailCard}
      data-rarity={rarity ?? undefined}
      data-iconic={detail?.iconic || undefined}
      aria-label="选中物品详情"
    >
      <CellFrame />
      <span
        className={styles.detailGrid}
        style={{ backgroundImage: cssUrl("fx.grid") }}
        aria-hidden
      />
      {rarity && (
        <NineSlice
          id="cyber.cellRarity"
          tint="var(--rarity)"
          slice={0}
          className={styles.detailRarityBar}
        />
      )}

      {/* 固定头部 */}
      <header className={styles.detailHead}>
        <div className={styles.detailTitleRow}>
          <strong className={styles.detailTitle}>{itemName(id)}</strong>
          {count > 1 && <b className={styles.detailCount}>×{count}</b>}
        </div>
        <div className={styles.detailTags}>
          {detail?.rarityLabel && (
            <span className={styles.pillRarity}>
              <NineSlice id="cyber.gaugeLabel" tint="var(--rarity, var(--cp-cyan))" slice={4} />
              <span className={styles.pillText}>{detail.rarityLabel}</span>
            </span>
          )}
          {detail?.subLabel && (
            <span className={styles.pill}>
              <NineSlice id="cyber.gaugeLabel" tint="rgb(94 246 255 / 16%)" slice={4} />
              <span className={styles.pillText}>{detail.subLabel}</span>
            </span>
          )}
          {carryUnits > 0 && (
            <span className={styles.pill}>
              <NineSlice
                id="cyber.gaugeLabel"
                tint={detail?.bulky ? "rgb(252 238 10 / 22%)" : "rgb(148 163 184 / 16%)"}
                slice={4}
              />
              <span className={styles.pillText}>
                {detail?.bulky ? `大件 · 负担 ${carryUnits}` : `负担 ${carryUnits}`}
              </span>
            </span>
          )}
          {kind === "weapon" && detail?.concealment && (
            <span className={styles.pill}>
              <NineSlice id="cyber.gaugeLabel" tint="rgb(94 246 255 / 12%)" slice={4} />
              <span className={styles.pillText}>{CONCEALMENT_LABELS[detail.concealment]}</span>
            </span>
          )}
          {kind === "weapon" &&
            detail?.noise === "silent" &&
            !detail.subLabel.includes("刀剑") &&
            !detail.subLabel.includes("钝器") && (
              <span className={styles.pill}>
                <NineSlice id="cyber.gaugeLabel" tint="rgb(94 246 255 / 22%)" slice={4} />
                <span className={styles.pillText}>{NOISE_LABELS[detail.noise]}</span>
              </span>
            )}
          {kind === "weapon" && detail?.grantsSmartLink && (
            <span className={styles.pill}>
              <NineSlice id="cyber.gaugeLabel" tint="rgb(252 238 10 / 20%)" slice={4} />
              <span className={styles.pillText}>智能联锁</span>
            </span>
          )}
          {(detail?.effectTags ?? []).map((tag) => (
            <span key={tag} className={styles.pill}>
              <NineSlice id="cyber.gaugeLabel" tint="rgb(63 242 160 / 18%)" slice={4} />
              <span className={styles.pillText}>{tag}</span>
            </span>
          ))}
          {selectedIsWorn && (
            <span className={styles.pillActive}>
              <NineSlice id="cyber.gaugeLabel" tint="var(--cp-yellow)" slice={4} />
              <span className={styles.pillText}>当前穿着</span>
            </span>
          )}
          {kind === "weapon" && inventory.heldWeapons?.includes(id) && (
            <span className={styles.pillActive}>
              <NineSlice id="cyber.gaugeLabel" tint="var(--cp-yellow)" slice={4} />
              <span className={styles.pillText}>当前持用</span>
            </span>
          )}
          {quick ? (
            <span className={styles.pillActive}>
              <NineSlice id="cyber.gaugeLabel" tint="var(--cp-yellow)" slice={4} />
              <span className={styles.pillText}>
                快捷栏 · {quick.charges}/{quick.max} 次
              </span>
            </span>
          ) : remaining !== null && remaining !== undefined && detail?.charges ? (
            <span className={styles.pill}>
              <NineSlice id="cyber.gaugeLabel" tint="rgb(94 246 255 / 16%)" slice={4} />
              <span className={styles.pillText}>
                剩余 {remaining}/{detail.charges} 次
              </span>
            </span>
          ) : null}
        </div>
      </header>

      {/* 中间独立滚动区 */}
      <div className={styles.detailScroll}>
        {art && (
          <div className={styles.showcase} aria-hidden>
            <CellFrame />
            <span className={styles.showcaseGrid} style={{ backgroundImage: cssUrl("fx.grid") }} />
            {detail?.rarityLabel && (
              <span className={styles.showcaseCornerLeft}>{detail.rarityLabel}</span>
            )}
            {carryUnits > 0 && (
              <span className={styles.showcaseCornerRight}>负担 {carryUnits}</span>
            )}
            <Asset id={art} className={styles.showcaseArt} />
            {itemArtIsFallback(id) && <span className={styles.showcaseCaption}>同类示意图</span>}
          </div>
        )}

        <div className={styles.detailCopy}>
          {chip ? (
            <>
              <div className={mediaStyles.badgeRow}>
                {chip.slotted && (
                  <span className={`${mediaStyles.badge} ${mediaStyles.badgeActive}`}>
                    已插入神经槽
                  </span>
                )}
                {chip.encrypted && (
                  <span className={`${mediaStyles.badge} ${mediaStyles.badgeWarn}`}>
                    加密：{chip.encryptionLabel}
                    {chip.lockedParts > 0 ? `（${chip.lockedParts} 段未破译）` : ""}
                  </span>
                )}
                {!chip.inspected && (chip.encrypted || chip.category === "daemon") && (
                  <span className={`${mediaStyles.badge} ${mediaStyles.badgeWarn}`}>尚未查毒</span>
                )}
                {chip.category === "behavior" && !view.shards.hasBehaviorChrome && (
                  <span className={`${mediaStyles.badge} ${mediaStyles.badgeWarn}`}>
                    需安装完好行为芯片义体
                  </span>
                )}
                {chip.inspected && chip.hazard && (
                  <span
                    className={`${mediaStyles.badge} ${
                      chip.hazard === "none" ? mediaStyles.badgeActive : mediaStyles.badgeDanger
                    }`}
                  >
                    查毒：{chip.hazardLabel}
                  </span>
                )}
                {chip.eddiesRemaining > 0 && (
                  <span className={`${mediaStyles.badge} ${mediaStyles.badgeWarn}`}>
                    未提取：{chip.eddiesRemaining} 欧元
                  </span>
                )}
                {chip.totalParts > 0 && (
                  <span className={mediaStyles.badge}>
                    已读 {chip.readParts}/{chip.totalParts} 段
                  </span>
                )}
              </div>
              <p className={styles.detailDesc}>{chip.summary}</p>
              {chip.ability && <p className={styles.detailStat}>插槽能力：{chip.ability}</p>}
              {chip.protocol && <p className={styles.detailStat}>行为协议：{chip.protocol}</p>}
            </>
          ) : (
            <p className={styles.detailDesc}>
              {detail?.ability?.trim() || "尚未记录这件物品的详细描述。"}
            </p>
          )}
          {detail?.origin && <p className={styles.detailStat}>来源：{detail.origin}</p>}

          {kind === "healing" && detail?.healPercent && (
            <p className={styles.detailStat}>
              便携医疗急救 · 当前伤势：
              {woundTelemetry(view.health, view.combat, view.cyberware).title}
            </p>
          )}
        </div>

        {kind === "weapon" && detail && (
          <WeaponSlotInspector
            weaponId={id}
            detail={detail}
            installedList={inventory.mods[id]}
            allCarried={allCarried}
            details={inventory.details}
            modTargets={inventory.modTargets}
            shopModMeta={shopModMeta}
            itemName={itemName}
            onMod={usingItem ? undefined : triggerMod}
            openSlot={openSlotPicker?.weaponId === id ? openSlotPicker.slot : null}
            onToggleSlot={(slot) => setOpenSlotPicker(slot ? { weaponId: id, slot } : null)}
          />
        )}

        {/* 改装件反向装配：富武器目标卡 */}
        {kind === "mod" && modTargets.length > 0 && (
          <section className={styles.modTargetsSection} aria-label="可装配的目标武器">
            <span className={styles.modTargetsHead}>可装配武器（{modTargets.length}）</span>
            <ul className={styles.modTargetsGrid}>
              {modTargets.map((w) => {
                const wDetail = inventory.details?.[w];
                const wArt = itemArtOf(w);
                const existingId = modSlot ? wDetail?.weaponState?.mods[modSlot] : undefined;
                const alreadyFitted = existingId === id;
                return (
                  <li key={w} className={styles.modTargetCard}>
                    <span className={styles.modTargetThumb} aria-hidden>
                      {wArt ? (
                        <Asset id={wArt} className={styles.modTargetArt} />
                      ) : (
                        <Asset id="notify.inventory" tint="var(--cp-cyan)" height={16} />
                      )}
                    </span>
                    <span className={styles.modTargetCopy}>
                      <b>{itemName(w)}</b>
                      <small>
                        {alreadyFitted
                          ? "已装配此配件"
                          : existingId
                            ? `当前已装：${itemName(existingId)}（装上将替换）`
                            : `${wDetail?.subLabel ?? "武器"} · 槽位空余`}
                      </small>
                    </span>
                    {onMod && (
                      <ActionButton
                        disabled={alreadyFitted || usingItem}
                        onClick={() => triggerMod("attach", w, id)}
                      >
                        {alreadyFitted ? "已装" : existingId ? "替换" : "装上"}
                      </ActionButton>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>

      {/* 底部固定操作栏 */}
      <footer className={styles.detailFooter}>
        {/* 芯片 / 超梦专属动作 */}
        {chip && onActionDraft && (
          <div className={styles.actionRow}>
            {(chip.category === "skill" || chip.category === "behavior") && (
              <Button
                small
                primary={!chip.slotted}
                disabled={
                  Boolean(disabledReason) ||
                  (!chip.slotted && chip.category === "behavior" && !view.shards.hasBehaviorChrome)
                }
                reason={
                  !chip.slotted && chip.category === "behavior" && !view.shards.hasBehaviorChrome
                    ? "需先在义体医生处安装完好的玩偶行为芯片（doll-behavior-chip）"
                    : undefined
                }
                onClick={() => {
                  if (onChipAction) {
                    void onChipAction(chip.slotted ? "unequip" : "equip", id);
                  } else {
                    onActionDraft(
                      chip.slotted
                        ? `从颈后个人神经槽拔出${itemName(id)}`
                        : `把${itemName(id)}插入颈后个人神经槽`,
                    );
                  }
                }}
              >
                {chip.slotted ? "拔出神经槽" : "插入神经槽"}
              </Button>
            )}
            {chip.category === "braindance" && (
              <Button
                small
                primary
                disabled={Boolean(disabledReason)}
                onClick={() => onActionDraft(`用超梦头环播放${itemName(id)}`)}
              >
                播放超梦
              </Button>
            )}
            {chip.category !== "braindance" &&
              chip.totalParts > 0 &&
              chip.readParts < chip.totalParts && (
                <Button
                  small
                  primary={chip.category === "intel"}
                  disabled={Boolean(disabledReason)}
                  onClick={() => onActionDraft(`读取芯片「${itemName(id)}」里的内容`)}
                >
                  读取内容
                </Button>
              )}
            {!chip.inspected &&
              (view.shards.hasReader || chip.encrypted || chip.category === "daemon") && (
                <Button
                  small
                  disabled={Boolean(disabledReason)}
                  onClick={() => {
                    if (onChipAction && view.shards.hasReader) {
                      void onChipAction("inspect", id);
                    } else {
                      onActionDraft(
                        view.shards.hasReader
                          ? `用隔离芯片读写器对${itemName(id)}进行沙盒查毒`
                          : `检查${itemName(id)}是否带加密或恶意陷阱`,
                      );
                    }
                  }}
                >
                  {view.shards.hasReader ? "隔离查毒" : "检查风险"}
                </Button>
              )}
            {(chip.encrypted || chip.eddiesRemaining > 0) && (
              <Button
                small
                disabled={Boolean(disabledReason)}
                onClick={() =>
                  onActionDraft(
                    chip.eddiesRemaining > 0
                      ? `离线破译${itemName(id)}并提取里面的 ${chip.eddiesRemaining} 欧元`
                      : `离线破译${itemName(id)}的加密层`,
                  )
                }
              >
                {chip.eddiesRemaining > 0 ? "破译并提款" : "破译加密"}
              </Button>
            )}
          </div>
        )}

        {/* 主操作行：使用 / 战地急救 / 战术工具 / 穿戴 / 脱下 / 设为快捷栏 */}
        {(usable ||
          isFieldAid ||
          (tacticalDraft !== null && Boolean(onActionDraft)) ||
          (to === "quick" && !quick) ||
          (selectedIsWorn && onUnequip) ||
          (to === "clothing" && onEquip)) && (
          <>
            <div className={styles.actionRow}>
              {usable && (
                <Button
                  small
                  primary={!useBlocked}
                  disabled={Boolean(useBlocked) || directUseMissing}
                  onClick={() => {
                    if (useBlocked) return;
                    if (directHeal && onHeal) {
                      void runDirectUse(() => onHeal(id), `已使用「${itemName(id)}」`, id);
                    } else if (directSuppressant && onSuppressant) {
                      void runDirectUse(onSuppressant, "已注射赛博精神病压制剂", id);
                    } else if (directFieldAid && onFieldAid) {
                      void runDirectUse(
                        () => onFieldAid(id),
                        `已使用「${itemName(id)}」处理伤口`,
                        id,
                      );
                    } else if (directConsumable && onUseConsumable) {
                      void runDirectUse(() => onUseConsumable(id), `已使用「${itemName(id)}」`, id);
                    } else {
                      onUse?.(id);
                    }
                  }}
                >
                  {directHeal
                    ? "使用治疗品"
                    : directSuppressant
                      ? "注射压制剂"
                      : directFieldAid
                        ? "现场急救"
                        : directConsumable
                          ? "直接使用"
                          : kind === "grenade"
                            ? "准备投掷"
                            : "准备使用"}
                </Button>
              )}

              {!usable && isFieldAid && (
                <Button
                  small
                  primary={!fieldAidBlocked}
                  disabled={Boolean(fieldAidBlocked) || !onFieldAid}
                  onClick={() => {
                    if (fieldAidBlocked || !onFieldAid) return;
                    void runDirectUse(
                      () => onFieldAid(id),
                      `已使用「${itemName(id)}」处理伤口`,
                      id,
                    );
                  }}
                >
                  紧急包扎
                </Button>
              )}

              {!usable && tacticalDraft && onActionDraft && (
                <Button
                  small
                  primary
                  disabled={Boolean(disabledReason)}
                  onClick={() => onActionDraft(tacticalDraft.draft)}
                >
                  {tacticalDraft.label}
                </Button>
              )}

              {to === "quick" && !quick && (
                <Button
                  small
                  primary={Boolean(useBlocked)}
                  disabled={
                    !onEquip || Boolean(disabledReason) || usingItem || Boolean(view.combat.active)
                  }
                  onClick={() => triggerEquip(id, kind)}
                >
                  {kind === "healing" ? "设为当前治疗品" : "设为当前手雷"}
                </Button>
              )}

              {selectedIsWorn && onUnequip && (
                <Button
                  small
                  disabled={usingItem || Boolean(disabledReason)}
                  onClick={() => triggerUnequip(id)}
                >
                  脱下
                </Button>
              )}

              {to === "clothing" && onEquip && (
                <Button
                  small
                  primary
                  disabled={usingItem || Boolean(disabledReason)}
                  onClick={() => triggerEquip(id, kind)}
                >
                  穿上
                </Button>
              )}
            </div>

            {usable &&
              (useBlocked ? (
                <p className={styles.actionHint}>{useBlocked}</p>
              ) : useSpare ? (
                <p className={styles.actionHint}>将取用随身携带的同款备用补给。</p>
              ) : !directHeal && !directSuppressant && !directFieldAid && !directConsumable ? (
                <p className={styles.actionHint}>填入行动输入框，由你确认后执行。</p>
              ) : null)}

            {!usable && isFieldAid && fieldAidBlocked && (
              <p className={styles.actionHint}>{fieldAidBlocked}</p>
            )}

            {!usable && tacticalDraft && onActionDraft && (
              <p className={styles.actionHint}>填入行动输入框，由你确认后执行。</p>
            )}
          </>
        )}

        {/* 交给同行同伴：仅背包中的非穿戴物品可在场直接转交 */}
        {canExchangeGearNow &&
          onExchangeCompanionGear &&
          !selectedIsWorn &&
          (inventory.backpack[id] ?? 0) >= 1 &&
          (chip?.slotted ? (
            <p className={styles.actionHint}>请先从个人神经芯片槽拔下后再交给同伴</p>
          ) : (
            <div className={styles.storeBar}>
              <span className={styles.giveLabel}>交给同行同伴</span>
              <div className={styles.storeActions}>
                {nearbyCompanions.map((comp) => {
                  const compGear = comp.body?.gear ?? [];
                  const alreadyHas = compGear.some((g) => g.id === id);
                  const isFull = compGear.length >= 12;
                  return (
                    <Button
                      key={comp.id}
                      small
                      disabled={usingItem || alreadyHas || isFull}
                      onClick={() => {
                        const nextFallback = Math.max(selectedIndex, 0);
                        if (count <= 1) {
                          setPickedItem({
                            id,
                            entryType: "item",
                            worn: false,
                            fallbackIndex: nextFallback,
                          });
                        }
                        void runDirectUse(
                          () => onExchangeCompanionGear(comp.id, "give", id),
                          `已将「${itemName(id)}」交给${comp.name}`,
                          id,
                        );
                      }}
                    >
                      {alreadyHas
                        ? `${comp.name} 已有`
                        : isFull
                          ? `${comp.name} 栏满`
                          : `交给 ${comp.name}`}
                    </Button>
                  );
                })}
              </div>
            </div>
          ))}

        {/* 存放区块：仅当身边存在可达容器时出现；无可达容器时保持详情底栏干净 */}
        {canDirectStoreNow && storeTarget && onPlaceItem ? (
          chip?.slotted ? (
            <p className={styles.actionHint}>请先从个人神经芯片槽拔下后再存放</p>
          ) : (
            (() => {
              const backpackCount = selectedIsWorn ? 0 : (inventory.backpack[id] ?? 0);
              const batchStoreCount =
                !selectedIsWorn && backpackCount > 1 ? Math.min(backpackCount, 99) : 0;
              const singleSource: "backpack" | "worn" | "quick" = selectedIsWorn
                ? "worn"
                : backpackCount > 0
                  ? "backpack"
                  : "quick";
              return (
                <div className={styles.storeBar}>
                  {storeTargets.length > 1 && (
                    <fieldset className={styles.storeTargetPills} aria-label="选择存放点">
                      {storeTargets.map((group) => (
                        <button
                          key={group.key}
                          type="button"
                          className={styles.storeTargetChip}
                          aria-pressed={group.key === storeTarget.key}
                          disabled={usingItem}
                          onClick={() => setPreferredStoreKey(group.key)}
                        >
                          {group.name}
                        </button>
                      ))}
                    </fieldset>
                  )}
                  <div className={styles.storeActions}>
                    <Button
                      small
                      disabled={usingItem}
                      onClick={() => {
                        const nextFallback = Math.max(selectedIndex, 0);
                        if (count <= 1) {
                          setPickedItem({
                            id,
                            entryType: "item",
                            worn: selectedIsWorn,
                            fallbackIndex: nextFallback,
                          });
                        }
                        void runDirectUse(
                          () => onPlaceItem("leave", id, storeTarget.target, singleSource, 1),
                          `已将「${itemName(id)}」存入${storeTarget.name}`,
                          id,
                        );
                      }}
                    >
                      {usingItem
                        ? "正在处理…"
                        : count > 1
                          ? `存放 1 件到${storeTarget.name}`
                          : `存放到${storeTarget.name}`}
                    </Button>
                    {batchStoreCount > 1 && (
                      <Button
                        small
                        disabled={usingItem}
                        onClick={() => {
                          const nextFallback = Math.max(selectedIndex, 0);
                          if (batchStoreCount >= count) {
                            setPickedItem({
                              id,
                              entryType: "item",
                              worn: false,
                              fallbackIndex: nextFallback,
                            });
                          }
                          void runDirectUse(
                            () =>
                              onPlaceItem(
                                "leave",
                                id,
                                storeTarget.target,
                                "backpack",
                                batchStoreCount,
                              ),
                            `已将「${itemName(id)}」×${batchStoreCount} 存入${storeTarget.name}`,
                            id,
                          );
                        }}
                      >
                        {quick ? `存备用 (${batchStoreCount})` : `全部存入 (${batchStoreCount})`}
                      </Button>
                    )}
                  </div>
                </div>
              );
            })()
          )
        ) : null}
      </footer>
    </article>
  );
}
