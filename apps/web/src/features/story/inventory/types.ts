import type { inventoryRules } from "@cp/core";
import type { View } from "../view";

/** 物品格九宫格切法，同四角在场的人用的 map.filterCell* */
export const CELL_SLICE = [20, 30, 30, 20] as const;

export type PlaceInventoryItem = (
  action: "leave" | "take",
  item: string,
  where: string,
  source?: "backpack" | "worn" | "quick",
  count?: number,
) => Promise<void>;

export type TransferInventoryItem = (
  item: string,
  from: string,
  to: string,
  count?: number,
) => Promise<void>;

/** 物品栏一级位置视图：carried 随身，loot 战场战利品，npc:id 同行同伴装备，elsewhere 剧情留置汇总，其余为自有容器 key（home:id / vehicle:id） */
export type InventoryViewKey = "carried" | "loot" | "elsewhere" | string;

export type StorageGroup = View["safehouse"]["storage"][number];
export type StoredItem = StorageGroup["items"][number];
export type VehicleView = View["travel"]["vehicles"][number];
export type QuickSlotItem = NonNullable<View["inventory"]["healing"]>;
export type CarriedChipView = View["shards"]["carried"][number];
export type ItemDetailView = NonNullable<View["inventory"]["details"]>[string];

export type InventoryEntry =
  | {
      readonly entryType: "item";
      readonly key: string;
      readonly id: string;
      readonly count: number;
      readonly worn: boolean;
      readonly slot?: inventoryRules.ClothingSlot | undefined;
    }
  | {
      readonly entryType: "vehicle";
      readonly key: string;
      readonly id: string;
      readonly vehicle: VehicleView;
    }
  | {
      readonly entryType: "stored";
      readonly key: string;
      readonly id: string;
      readonly item: StoredItem;
      readonly group: StorageGroup;
    };

export type PickedItem = {
  id: string;
  worn?: boolean;
  entryType?: "item" | "vehicle" | "stored";
  groupKey?: string;
  fallbackIndex?: number;
};

export type RunDirectUse = (
  task: () => Promise<void>,
  successMessage?: string,
  itemId?: string,
) => Promise<void>;

export type SelectedItemCtx = {
  readonly id: string;
  readonly count: number;
  readonly to: string | undefined;
  readonly detail: ItemDetailView | undefined;
  readonly chip: CarriedChipView | undefined;
  readonly quick: QuickSlotItem | undefined;
  readonly kind: string | undefined;
  readonly usable: boolean;
  readonly remaining: number | null | undefined;
  readonly useSpare: boolean;
  readonly directHeal: boolean;
  readonly directSuppressant: boolean;
  readonly isFieldAid: boolean;
  readonly directFieldAid: boolean;
  readonly directConsumable: boolean;
  readonly fieldAidBlocked: string | undefined;
  readonly tacticalDraft: { readonly label: string; readonly draft: string } | null;
  readonly useBlocked: string | undefined;
  readonly directUseMissing: boolean;
};
