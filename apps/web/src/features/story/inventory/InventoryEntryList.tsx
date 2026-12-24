import { inventoryRules } from "@cp/core";
import type { RefObject } from "react";
import { Asset, cssUrl, NineSlice } from "../../../ui/Asset";
import { itemArtOf } from "../art";
import styles from "../inventory.module.css";
import { UnreadBadge } from "../Phone";
import { vehicleArtOf } from "../vehicle-art";
import type { View } from "../view";
import {
  type CarriedChipView,
  CELL_SLICE,
  type InventoryEntry,
  type QuickSlotItem,
  type StorageGroup,
} from "./types";

export function InventoryEntryList({
  listRef,
  isCarriedView,
  isElsewhereView,
  visibleEntries,
  selectedEntry,
  inventory,
  quickItems,
  carriedChipById,
  storageByKey,
  flashId,
  itemName,
  onSelectEntry,
  onDoubleClickEntry,
}: {
  readonly listRef: RefObject<HTMLUListElement | null>;
  readonly isCarriedView: boolean;
  readonly isElsewhereView: boolean;
  readonly visibleEntries: readonly InventoryEntry[];
  readonly selectedEntry: InventoryEntry | null;
  readonly inventory: View["inventory"];
  readonly quickItems: readonly QuickSlotItem[];
  readonly carriedChipById: ReadonlyMap<string, CarriedChipView>;
  readonly storageByKey: ReadonlyMap<string, StorageGroup>;
  readonly flashId: string | null;
  readonly itemName: (id: string) => string;
  readonly onSelectEntry: (entry: InventoryEntry, index: number) => void;
  readonly onDoubleClickEntry: (entry: InventoryEntry, index: number) => void;
}) {
  return (
    <ul
      ref={listRef}
      className={styles.itemList}
      aria-label={isCarriedView ? "选择随身物品" : "选择存放物品"}
    >
      {visibleEntries.map((entry, index) => {
        const isSelected = selectedEntry?.key === entry.key;

        if (entry.entryType === "vehicle") {
          const { vehicle } = entry;
          const art = vehicleArtOf(vehicle.model);
          const trunk = storageByKey.get(entry.key);
          const trunkCount = trunk ? trunk.items.reduce((sum, row) => sum + row.count, 0) : 0;
          const locationSummary =
            vehicle.location === null
              ? "位置未知"
              : vehicle.here
                ? `停在当前地点 · ${vehicle.locationName}`
                : `停在 ${vehicle.locationName}`;

          return (
            <li key={entry.key}>
              <button
                type="button"
                data-item-index={index}
                className={styles.itemRow}
                aria-pressed={isSelected}
                data-vehicle-here={vehicle.here || undefined}
                onClick={() => onSelectEntry(entry, index)}
                onDoubleClick={() => onDoubleClickEntry(entry, index)}
              >
                <NineSlice
                  id="map.filterCellBg"
                  tint="var(--item-fill, var(--cp-surface))"
                  slice={CELL_SLICE}
                />
                <NineSlice id="map.filterCellFg" tint="var(--item-line)" slice={CELL_SLICE} />

                <span className={styles.itemThumb} aria-hidden>
                  <span
                    className={styles.itemThumbGrid}
                    style={{ backgroundImage: cssUrl("fx.grid") }}
                  />
                  {art ? (
                    <Asset id={art} className={styles.itemArt} />
                  ) : (
                    <Asset id="notify.inventory" tint="var(--cp-cyan)" height={18} />
                  )}
                </span>

                <span className={styles.itemInfo}>
                  <span className={styles.itemTopLine}>
                    <strong className={styles.itemName}>{vehicle.name}</strong>
                    {vehicle.here && (
                      <span className={styles.miniTag} data-tone="green">
                        在身边
                      </span>
                    )}
                    {vehicle.condition === "wrecked" && (
                      <span className={styles.miniTag} data-tone="danger">
                        报废
                      </span>
                    )}
                    {vehicle.condition === "damaged" && (
                      <span className={styles.miniTag} data-tone="yellow">
                        受损
                      </span>
                    )}
                    {vehicle.stolen && (
                      <span className={styles.miniTag} data-tone="yellow">
                        赃车
                      </span>
                    )}
                  </span>

                  <span className={styles.itemSubLine}>
                    <span className={styles.itemSubText}>
                      {vehicle.classLabel ? `${vehicle.classLabel} · ` : ""}
                      {locationSummary}
                    </span>
                  </span>
                </span>

                <span className={styles.itemMeta}>
                  {trunk && (
                    <span className={styles.itemCarryTag}>
                      {trunkCount > 0 ? `后备箱 ${trunkCount}` : "后备箱空"}
                    </span>
                  )}
                </span>
              </button>
            </li>
          );
        }

        if (entry.entryType === "stored") {
          const { item, group } = entry;
          const art = itemArtOf(item.id);
          return (
            <li key={entry.key}>
              <button
                type="button"
                data-item-index={index}
                className={styles.itemRow}
                aria-pressed={isSelected}
                data-rarity={item.rarity ?? undefined}
                data-iconic={item.iconic || undefined}
                data-flash={flashId === item.id || undefined}
                onClick={() => onSelectEntry(entry, index)}
                onDoubleClick={() => onDoubleClickEntry(entry, index)}
              >
                <NineSlice
                  id="map.filterCellBg"
                  tint="var(--item-fill, var(--cp-surface))"
                  slice={CELL_SLICE}
                />
                <NineSlice id="map.filterCellFg" tint="var(--item-line)" slice={CELL_SLICE} />
                {item.rarity && (
                  <NineSlice
                    id="cyber.cellRarity"
                    tint="var(--rarity)"
                    slice={0}
                    className={styles.itemRarityBar}
                  />
                )}

                <span className={styles.itemThumb} aria-hidden>
                  <span
                    className={styles.itemThumbGrid}
                    style={{ backgroundImage: cssUrl("fx.grid") }}
                  />
                  {art ? (
                    <Asset id={art} className={styles.itemArt} />
                  ) : (
                    <Asset id="notify.inventory" tint="var(--cp-cyan)" height={18} />
                  )}
                </span>

                <span className={styles.itemInfo}>
                  <span className={styles.itemTopLine}>
                    <strong className={styles.itemName}>{item.name}</strong>
                    {isElsewhereView && <span className={styles.miniTag}>{group.name}</span>}
                  </span>
                  <span className={styles.itemSubLine}>
                    <span className={styles.itemSubText}>
                      {item.subLabel}
                      {item.rarityLabel && (
                        <>
                          {" · "}
                          <span className={styles.itemRarityWord}>{item.rarityLabel}</span>
                        </>
                      )}
                      {isElsewhereView && ` · ${group.locationName}`}
                    </span>
                  </span>
                </span>

                <span className={styles.itemMeta}>
                  {item.count > 1 && <b className={styles.itemCount}>×{item.count}</b>}
                  {item.remaining !== null && item.charges ? (
                    <span className={styles.itemCarryTag}>
                      {item.remaining}/{item.charges}
                    </span>
                  ) : item.carryUnits > 0 ? (
                    <span
                      className={styles.itemCarryTag}
                      title={`单件携带负担 ${item.carryUnits} 分`}
                    >
                      负担 {item.carryUnits}
                    </span>
                  ) : null}
                </span>
              </button>
            </li>
          );
        }

        const { id, count, worn } = entry;
        const quick = worn ? undefined : quickItems.find((item) => item.id === id);
        const detail = inventory.details?.[id];
        const chip = worn ? undefined : carriedChipById.get(id);
        const art = itemArtOf(id);
        const rarity = detail?.rarity ?? inventory.rarity[id];
        const isHeld =
          !worn && detail?.kind === "weapon" && Boolean(inventory.heldWeapons?.includes(id));
        const isSilenced =
          !worn &&
          detail?.kind === "weapon" &&
          detail.noise === "silent" &&
          !detail.subLabel.includes("刀剑") &&
          !detail.subLabel.includes("钝器");
        const modSlots = !worn && detail?.kind === "weapon" ? detail.modSlots : [];
        const carryUnits = worn ? 0 : (detail?.carryUnits ?? 0);
        const subLabel =
          detail?.subLabel ??
          (entry.slot ? inventoryRules.CLOTHING_SLOT_LABELS[entry.slot] : "物品");
        const chipStatusTags = chip
          ? [
              chip.categoryLabel,
              chip.encrypted ? chip.encryptionLabel : null,
              chip.inspected && chip.hazard && chip.hazard !== "none"
                ? chip.hazardLabel
                : !chip.inspected && chip.category === "daemon"
                  ? "未查毒"
                  : null,
              chip.eddiesRemaining > 0 ? `含 ${chip.eddiesRemaining} €$` : null,
            ]
              .filter(Boolean)
              .join(" · ")
          : null;

        return (
          <li key={entry.key}>
            <button
              type="button"
              data-item-index={index}
              className={styles.itemRow}
              aria-pressed={isSelected}
              data-worn={worn || undefined}
              data-rarity={rarity ?? undefined}
              data-iconic={detail?.iconic || undefined}
              data-flash={flashId === id || undefined}
              onClick={() => onSelectEntry(entry, index)}
              onDoubleClick={() => onDoubleClickEntry(entry, index)}
            >
              <NineSlice
                id="map.filterCellBg"
                tint="var(--item-fill, var(--cp-surface))"
                slice={CELL_SLICE}
              />
              <NineSlice id="map.filterCellFg" tint="var(--item-line)" slice={CELL_SLICE} />
              {rarity && (
                <NineSlice
                  id="cyber.cellRarity"
                  tint="var(--rarity)"
                  slice={0}
                  className={styles.itemRarityBar}
                />
              )}

              <span className={styles.itemThumb} aria-hidden>
                <span
                  className={styles.itemThumbGrid}
                  style={{ backgroundImage: cssUrl("fx.grid") }}
                />
                {art ? (
                  <Asset id={art} className={styles.itemArt} />
                ) : (
                  <Asset id="notify.inventory" tint="var(--cp-cyan)" height={18} />
                )}
              </span>

              <span className={styles.itemInfo}>
                <span className={styles.itemTopLine}>
                  <strong className={styles.itemName}>{itemName(id)}</strong>
                  {worn && (
                    <span className={styles.miniTag} data-tone="yellow">
                      已穿
                    </span>
                  )}
                  {isHeld && (
                    <span className={styles.miniTag} data-tone="yellow">
                      持用
                    </span>
                  )}
                  {isSilenced && <span className={styles.miniTag}>消音</span>}
                  {detail?.grantsSmartLink && (
                    <span className={styles.miniTag} data-tone="yellow">
                      智能
                    </span>
                  )}
                  {chip?.slotted && (
                    <span className={styles.miniTag} data-tone="green">
                      插槽
                    </span>
                  )}
                </span>

                <span className={styles.itemSubLine}>
                  <span className={styles.itemSubText}>
                    {chipStatusTags ?? (
                      <>
                        {subLabel}
                        {detail?.rarityLabel && (
                          <>
                            {" · "}
                            <span className={styles.itemRarityWord}>{detail.rarityLabel}</span>
                          </>
                        )}
                      </>
                    )}
                  </span>
                  {modSlots.length > 0 && (
                    <span
                      className={styles.modPips}
                      title={`${modSlots.length} 个改装槽位`}
                      aria-hidden="true"
                    >
                      {modSlots.map((slot) => {
                        const locked = detail?.weaponState?.lockedSlots.includes(slot) ?? false;
                        const filled = Boolean(detail?.weaponState?.mods[slot]);
                        return (
                          <i
                            key={slot}
                            className={styles.modPip}
                            data-state={locked ? "locked" : filled ? "filled" : "empty"}
                          />
                        );
                      })}
                    </span>
                  )}
                </span>
              </span>

              <span className={styles.itemMeta}>
                {quick ? (
                  <UnreadBadge>{`${quick.charges}/${quick.max}`}</UnreadBadge>
                ) : count > 1 ? (
                  <b className={styles.itemCount}>×{count}</b>
                ) : null}
                {carryUnits > 0 && (
                  <span
                    className={styles.itemCarryTag}
                    data-bulky={detail?.bulky || undefined}
                    title={`单件携带负担 ${carryUnits} 分`}
                  >
                    负担 {carryUnits}
                  </span>
                )}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
