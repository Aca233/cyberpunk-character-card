import { inventoryRules } from "@cp/core";
import { useState } from "react";
import { Asset } from "../../../ui/Asset";
import { Button } from "../../../ui/Button";
import { itemArtOf } from "../art";
import styles from "../inventory.module.css";
import type { View } from "../view";
import type { PickedItem, RunDirectUse } from "./types";

const WARDROBE_SLOTS = inventoryRules.ClothingSlotSchema.options;

const WARDROBE_EMPTY_LABELS: Readonly<Record<inventoryRules.ClothingSlot, string>> = {
  head: "头部未穿",
  face: "面部未穿",
  outer: "外套未穿",
  inner: "内衣未穿",
  legs: "腿部未穿",
  feet: "鞋子未穿",
};

type WornClothingEntry = View["inventory"]["clothing"][number];

export function WardrobePanel({
  inventory,
  wornBySlot,
  bagClothingCountsBySlot,
  clothingSlotFilter,
  itemName,
  usingItem,
  disabledReason,
  onSelectSlot,
  onUnequip,
  onOutfitPreset,
  runDirectUse,
}: {
  readonly inventory: View["inventory"];
  readonly wornBySlot: ReadonlyMap<inventoryRules.ClothingSlot, WornClothingEntry>;
  readonly bagClothingCountsBySlot: Readonly<Record<inventoryRules.ClothingSlot, number>>;
  readonly clothingSlotFilter: inventoryRules.ClothingSlot | null;
  readonly itemName: (id: string) => string;
  readonly usingItem: boolean;
  readonly disabledReason: string | undefined;
  readonly onSelectSlot: (
    nextSlot: inventoryRules.ClothingSlot | null,
    picked: PickedItem | null,
  ) => void;
  readonly onUnequip?: ((id: string) => void) | undefined;
  readonly onOutfitPreset?:
    | ((
        action: "save" | "apply" | "delete",
        opts?: { readonly id?: string; readonly name?: string },
      ) => Promise<void>)
    | undefined;
  readonly runDirectUse: RunDirectUse;
}) {
  const [savingOutfit, setSavingOutfit] = useState(false);
  const [outfitName, setOutfitName] = useState("");

  return (
    <section className={styles.wardrobePanel} aria-label="全身六格穿搭与方案">
      <div className={styles.wardrobeGrid}>
        {WARDROBE_SLOTS.map((slot) => {
          const worn = wornBySlot.get(slot);
          const art = worn ? itemArtOf(worn.id) : null;
          const bagCount = bagClothingCountsBySlot[slot];
          const isSlotActive = clothingSlotFilter === slot;
          const slotLabel = inventoryRules.CLOTHING_SLOT_LABELS[slot];
          return (
            <div
              key={slot}
              className={styles.wardrobeSlot}
              data-empty={worn ? undefined : ""}
              data-active={isSlotActive ? "" : undefined}
            >
              <button
                type="button"
                className={styles.wardrobeSlotBtn}
                aria-pressed={isSlotActive}
                title={
                  worn
                    ? `${slotLabel}：${itemName(worn.id)}${worn.ability ? `\n${worn.ability}` : ""}\n点击按「${slotLabel}」筛选`
                    : `${WARDROBE_EMPTY_LABELS[slot]} · 点击筛选背包里的${slotLabel}衣物`
                }
                onClick={() => {
                  const nextSlot = isSlotActive ? null : slot;
                  onSelectSlot(
                    nextSlot,
                    nextSlot && worn ? { id: worn.id, worn: true, entryType: "item" } : null,
                  );
                }}
              >
                <span className={styles.wardrobeSlotHead}>
                  <span>{slotLabel}</span>
                </span>
                {worn ? (
                  <>
                    {art && <Asset id={art} className={styles.wardrobeSlotArt} />}
                    <span className={styles.wardrobeSlotName}>{itemName(worn.id)}</span>
                  </>
                ) : (
                  <span className={styles.wardrobeSlotEmpty}>
                    <span>{WARDROBE_EMPTY_LABELS[slot]}</span>
                    <span className={styles.wardrobeSlotHint}>
                      {bagCount > 0 ? `背包 ${bagCount} 件` : "空槽"}
                    </span>
                  </span>
                )}
              </button>
              {worn && onUnequip && !disabledReason && !usingItem && (
                <button
                  type="button"
                  className={styles.wardrobeUnequipBtn}
                  title={`一键脱下「${itemName(worn.id)}」`}
                  aria-label={`脱下${itemName(worn.id)}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    onUnequip(worn.id);
                  }}
                >
                  ×
                </button>
              )}
            </div>
          );
        })}
      </div>

      <div className={styles.outfitRow}>
        <span className={styles.outfitLabel}>
          穿搭方案 {inventory.outfits.length}/{inventoryRules.OUTFIT_PRESET_MAX}
        </span>
        <div className={styles.outfitChips}>
          {inventory.outfits.map((preset) => {
            const summary = preset.entries
              .map((e) => `${e.slotLabel}：${e.name}${e.available ? "" : "（不在随身）"}`)
              .join("\n");
            return (
              <div
                key={preset.id}
                className={styles.outfitChipGroup}
                data-active={preset.active ? "" : undefined}
              >
                <button
                  type="button"
                  className={styles.outfitChip}
                  disabled={!onOutfitPreset || usingItem || Boolean(disabledReason)}
                  title={
                    summary
                      ? `${preset.name}\n${summary}\n点击一键换装`
                      : `${preset.name}（空穿搭）`
                  }
                  onClick={() => {
                    if (!onOutfitPreset) return;
                    void runDirectUse(
                      () => onOutfitPreset("apply", { id: preset.id }),
                      preset.missingCount > 0
                        ? `已切换「${preset.name}」（${preset.missingCount} 件不在随身，已跳过）`
                        : `已一键切换穿搭「${preset.name}」`,
                    );
                  }}
                >
                  <span>{preset.name}</span>
                  {preset.missingCount > 0 && (
                    <span className={styles.outfitMissing}>缺{preset.missingCount}</span>
                  )}
                </button>
                {onOutfitPreset && (
                  <button
                    type="button"
                    className={styles.outfitDelBtn}
                    disabled={usingItem || Boolean(disabledReason)}
                    title={`删除方案「${preset.name}」`}
                    aria-label={`删除穿搭方案 ${preset.name}`}
                    onClick={() =>
                      void runDirectUse(
                        () => onOutfitPreset("delete", { id: preset.id }),
                        `已删除穿搭方案「${preset.name}」`,
                      )
                    }
                  >
                    ×
                  </button>
                )}
              </div>
            );
          })}

          {onOutfitPreset &&
            inventory.outfits.length < inventoryRules.OUTFIT_PRESET_MAX &&
            (savingOutfit ? (
              <form
                className={styles.outfitForm}
                onSubmit={(event) => {
                  event.preventDefault();
                  const trimmed = outfitName.trim();
                  if (!trimmed || !onOutfitPreset) return;
                  void runDirectUse(async () => {
                    await onOutfitPreset("save", { name: trimmed });
                    setOutfitName("");
                    setSavingOutfit(false);
                  }, `已保存穿搭方案「${trimmed}」`);
                }}
              >
                <input
                  type="text"
                  maxLength={16}
                  className={styles.outfitInput}
                  value={outfitName}
                  placeholder="如：夜店潜入 / 重甲火拼"
                  onChange={(event) => setOutfitName(event.target.value)}
                />
                <Button
                  small
                  primary
                  type="submit"
                  disabled={!outfitName.trim() || usingItem || Boolean(disabledReason)}
                >
                  保存
                </Button>
                <Button
                  small
                  onClick={() => {
                    setSavingOutfit(false);
                    setOutfitName("");
                  }}
                >
                  取消
                </Button>
              </form>
            ) : (
              <Button
                small
                disabled={usingItem || Boolean(disabledReason) || inventory.clothing.length === 0}
                onClick={() => {
                  setOutfitName("");
                  setSavingOutfit(true);
                }}
              >
                + 存当前穿搭
              </Button>
            ))}
        </div>

        {clothingSlotFilter !== null && (
          <button
            type="button"
            className={styles.outfitSlotReset}
            onClick={() => onSelectSlot(null, null)}
          >
            仅看{inventoryRules.CLOTHING_SLOT_LABELS[clothingSlotFilter]} · 查看全部 ×
          </button>
        )}
      </div>
    </section>
  );
}
