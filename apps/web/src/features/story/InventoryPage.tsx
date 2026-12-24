import { inventoryRules } from "@cp/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActionButton } from "../../ui/ActionButton";
import { Button } from "../../ui/Button";
import { CellFrame, FrameBox } from "../../ui/FrameBox";
import { useLayer } from "../../ui/layers";
import { baseWeaponIdOf } from "./art";
import { CombatLootView, CompanionGearView } from "./inventory/CompanionAndLootView";
import { InventoryDetailPane } from "./inventory/InventoryDetailPane";
import { InventoryEntryList } from "./inventory/InventoryEntryList";
import type {
  InventoryEntry,
  InventoryViewKey,
  PickedItem,
  PlaceInventoryItem,
  SelectedItemCtx,
  StorageGroup,
  TransferInventoryItem,
} from "./inventory/types";
import { WardrobePanel } from "./inventory/WardrobePanel";
import styles from "./inventory.module.css";
import { displayItemName, type View } from "./view";
import type { ShopModMeta } from "./WeaponSlotInspector";

export type { InventoryViewKey, PlaceInventoryItem, StorageGroup, TransferInventoryItem };

const STORAGE_KIND_LABELS: Readonly<Record<StorageGroup["kind"], string>> = {
  home: "住处",
  vehicle: "后备箱",
  npc: "保管",
  place: "场景",
};

/** 区分玩家的自有容器（住处/名下未弃置车辆）与剧情留置（NPC 保管、场景、原住处/原车辆/弃车） */
export function partitionStorageGroups(view: View): {
  readonly own: readonly StorageGroup[];
  readonly elsewhere: readonly StorageGroup[];
} {
  const homeKeys = new Set(view.safehouse.homes.map((h) => `home:${h.id}`));
  const activeVehicleKeys = new Set(view.travel.vehicles.map((v) => `vehicle:${v.id}`));
  const own: StorageGroup[] = [];
  const elsewhere: StorageGroup[] = [];
  for (const group of view.safehouse.storage) {
    if (
      (group.kind === "home" && homeKeys.has(group.key)) ||
      (group.kind === "vehicle" && activeVehicleKeys.has(group.key))
    ) {
      own.push(group);
    } else if (group.items.length > 0) {
      elsewhere.push(group);
    }
  }
  return { own, elsewhere };
}

export type InventoryFilter =
  | "all"
  | "usable"
  | "weapon"
  | "clothing"
  | "mod"
  | "neural"
  | "vehicle"
  | "misc";

type InventorySort = "default" | "rarity" | "kind" | "carry";

const SORT_LABELS: Readonly<Record<InventorySort, string>> = {
  default: "默认",
  rarity: "品质",
  kind: "类型",
  carry: "负担",
};

const SORT_CYCLE: readonly InventorySort[] = ["default", "rarity", "kind", "carry"];

const RARITY_RANK: Readonly<Record<string, number>> = {
  legendary: 5,
  epic: 4,
  rare: 3,
  uncommon: 2,
  common: 1,
};

const KIND_RANK: Readonly<Record<string, number>> = {
  weapon: 1,
  healing: 2,
  grenade: 3,
  consumable: 4,
  clothing: 5,
  mod: 6,
  misc: 7,
  vehicle: 8,
};

function isTypingTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || target.closest("input, textarea, select") !== null)
  );
}

/**
 * 统一物品面板（O）：单套「左列表 + 右详情卡」覆盖随身行装、自有住处/后备箱与别处留置。
 * 顶栏由外层 Weapon 统一承载位置切换（[随身] [公寓 ●] [车辆 ●] [别处]）与随身负担刻度；
 * 看随身时可穿用、改装、或一键存入身边的住处/车辆；看容器时可取回随身或在同地点容器间直转。
 */
export function InventoryPage({
  view,
  activeView,
  onSelectView,
  initialFocus,
  onEquip,
  onUnequip,
  onOutfitPreset,
  onFieldAid,
  onUseConsumable,
  onMod,
  onBuyHome,
  onCallVehicle,
  onHeal,
  onSuppressant,
  onUse,
  onActionDraft,
  onChipAction,
  onPlaceItem,
  onTransferItem,
  onLootCombatItem,
  onLootCombatAll,
  onExchangeCompanionGear,
  disabledReason,
}: {
  readonly view: View;
  /** 当前所在位置视图："carried" | "loot" | "npc:xxx" | "elsewhere" | "home:xxx" | "vehicle:xxx" */
  readonly activeView: InventoryViewKey;
  /** 切换位置视图（例如从车辆条目直达该车后备箱） */
  readonly onSelectView: (viewKey: InventoryViewKey) => void;
  /** 从其他面板（如生物检测的神经芯片槽）跳入时的预设筛选与定位物品 */
  readonly initialFocus?:
    | { readonly filter?: InventoryFilter; readonly itemId?: string; readonly nonce: number }
    | null
    | undefined;
  /** 非战斗治疗、压制剂和常规消耗品直接结算；情境性使用交给行动输入，由玩家确认。 */
  readonly onHeal?: ((id: string) => Promise<void>) | undefined;
  readonly onSuppressant?: (() => Promise<void>) | undefined;
  readonly onFieldAid?: ((id: string) => Promise<void>) | undefined;
  readonly onUseConsumable?: ((id: string) => Promise<void>) | undefined;
  readonly onUse?: ((id: string) => void) | undefined;
  /** 将芯片/超梦等自由行动填入行动输入框，由玩家确认后提交。 */
  readonly onActionDraft?: ((text: string) => void) | undefined;
  /** 脱战时直接执行芯片查毒或插拔神经槽操作 */
  readonly onChipAction?:
    | ((action: "inspect" | "equip" | "unequip", carrier: string) => Promise<void>)
    | undefined;
  /** 在当前地点的自有住所或车辆中存取物品（支持批量） */
  readonly onPlaceItem?: PlaceInventoryItem | undefined;
  /** 在当前地点的两个自有容器之间直转物品（如住处 ↔ 后备箱） */
  readonly onTransferItem?: TransferInventoryItem | undefined;
  /** 战后拾取单件战场战利品 */
  readonly onLootCombatItem?: ((from: string, item: string) => Promise<void>) | undefined;
  /** 战后一键拾取当前地点指定目标或全部战利品 */
  readonly onLootCombatAll?: ((from?: string) => Promise<void>) | undefined;
  /** 与身边的同行同伴原子交接装备或物品 */
  readonly onExchangeCompanionGear?:
    | ((id: string, action: "give" | "take", item: string) => Promise<void>)
    | undefined;
  readonly disabledReason?: string | undefined;
  /** 换服装或快捷药剂/手雷；正在生成或战斗中时不传 */
  readonly onEquip?: ((id: string) => void) | undefined;
  readonly onUnequip?: ((id: string) => void) | undefined;
  /** 一键穿搭方案：保存、一键换装、删除 */
  readonly onOutfitPreset?:
    | ((
        action: "save" | "apply" | "delete",
        opts?: { readonly id?: string; readonly name?: string },
      ) => Promise<void>)
    | undefined;
  /** 改装件：attach 从背包装到武器上，detach 拆下放回背包 */
  readonly onMod?: ((action: "attach" | "detach", weapon: string, mod: string) => void) | undefined;
  /** 买下当前地点的一处公寓；正在生成时不传 */
  readonly onBuyHome?: ((id: string) => void) | undefined;
  readonly onCallVehicle?: ((id: string) => Promise<void>) | undefined;
}) {
  const { inventory } = view;
  const quickItems = useMemo(
    () => [inventory.healing, inventory.grenade].flatMap((item) => (item ? [item] : [])),
    [inventory.healing, inventory.grenade],
  );
  const carried = useMemo(() => {
    const next: Record<string, number> = { ...inventory.backpack };
    for (const item of quickItems) next[item.id] = (next[item.id] ?? 0) + 1;
    return next;
  }, [inventory.backpack, quickItems]);

  const carriedChipById = useMemo(
    () => new Map(view.shards.carried.map((chip) => [chip.carrier, chip])),
    [view.shards.carried],
  );
  const storageByKey = useMemo(
    () => new Map(view.safehouse.storage.map((group) => [group.key, group])),
    [view.safehouse.storage],
  );
  const { own: ownGroups, elsewhere: elsewhereGroups } = useMemo(
    () => partitionStorageGroups(view),
    [view],
  );
  const isCarriedView = activeView === "carried";
  const isLootView = activeView === "loot";
  const isElsewhereView = activeView === "elsewhere";
  const nearbyCompanions = useMemo(
    () => view.npcs.filter((n) => n.alive && n.following && n.here),
    [view.npcs],
  );
  const activeCompanion = useMemo(
    () =>
      activeView.startsWith("npc:")
        ? (nearbyCompanions.find((n) => `npc:${n.id}` === activeView) ?? null)
        : null,
    [activeView, nearbyCompanions],
  );
  const lootTotalCount = useMemo(
    () => view.combat.loot.reduce((sum, group) => sum + group.items.length, 0),
    [view.combat.loot],
  );
  const activeGroup = useMemo(
    () =>
      isCarriedView || isElsewhereView || isLootView || activeCompanion !== null
        ? null
        : (storageByKey.get(activeView) ?? null),
    [activeCompanion, activeView, isCarriedView, isElsewhereView, isLootView, storageByKey],
  );
  const [preferredStoreKey, setPreferredStoreKey] = useState<string | null>(null);

  const [filter, setFilter] = useState<InventoryFilter>(() => initialFocus?.filter ?? "all");
  const [clothingSlotFilter, setClothingSlotFilter] = useState<inventoryRules.ClothingSlot | null>(
    null,
  );
  const [sort, setSort] = useState<InventorySort>("default");
  const [search, setSearch] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const [pickedItem, setPickedItem] = useState<PickedItem | null>(() =>
    initialFocus?.itemId ? { id: initialFocus.itemId, worn: false, entryType: "item" } : null,
  );

  // 切换容器位置时重置当前选中与不适用于非随身的筛选
  const prevViewRef = useRef(activeView);
  useEffect(() => {
    if (prevViewRef.current === activeView) return;
    prevViewRef.current = activeView;
    setPickedItem(null);
    setOpenSlotPicker(null);
    setClothingSlotFilter(null);
    setUseError("");
    if (activeView !== "carried" && filter === "vehicle") {
      setFilter("all");
    }
  }, [activeView, filter]);

  useEffect(() => {
    if (!initialFocus) return;
    if (initialFocus.filter) setFilter(initialFocus.filter);
    if (initialFocus.itemId) {
      setPickedItem({ id: initialFocus.itemId, worn: false, entryType: "item" });
      setSearch("");
    }
  }, [initialFocus]);
  const [openSlotPicker, setOpenSlotPicker] = useState<{
    weaponId: string;
    slot: inventoryRules.ModSlot;
  } | null>(null);
  const [usingItem, setUsingItem] = useState(false);
  const actionPending = useRef(false);
  const [useError, setUseError] = useState("");
  const [receipt, setReceipt] = useState<string | null>(null);
  const [flashId, setFlashId] = useState<string | null>(null);
  const receiptTimer = useRef<number | undefined>(undefined);
  const flashTimer = useRef<number | undefined>(undefined);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  const showReceipt = useCallback((message: string, itemId?: string) => {
    window.clearTimeout(receiptTimer.current);
    setReceipt(message);
    receiptTimer.current = window.setTimeout(() => setReceipt(null), 2200);
    if (itemId) {
      window.clearTimeout(flashTimer.current);
      setFlashId(itemId);
      flashTimer.current = window.setTimeout(() => setFlashId(null), 400);
    }
  }, []);

  useEffect(() => {
    return () => {
      window.clearTimeout(receiptTimer.current);
      window.clearTimeout(flashTimer.current);
    };
  }, []);

  const isUsable = useCallback(
    (id: string) => {
      const kind = inventory.details?.[id]?.kind;
      return (
        quickItems.some((item) => item.id === id) ||
        kind === "healing" ||
        kind === "grenade" ||
        kind === "consumable"
      );
    },
    [inventory.details, quickItems],
  );

  const itemName = useCallback(
    (id: string) => displayItemName(view.names.items, id, inventory.details?.[id]?.baseId),
    [view.names.items, inventory.details],
  );

  const allCarried = useMemo(
    () => Object.entries(carried).filter(([, count]) => count > 0),
    [carried],
  );

  const wornBySlot = useMemo(
    () => new Map(inventory.clothing.map((entry) => [entry.slot, entry])),
    [inventory.clothing],
  );

  const bagClothingCountsBySlot = useMemo(() => {
    const counts: Record<inventoryRules.ClothingSlot, number> = {
      head: 0,
      face: 0,
      outer: 0,
      inner: 0,
      legs: 0,
      feet: 0,
    };
    for (const [id] of allCarried) {
      const slot = inventory.details?.[id]?.clothingSlot;
      if (slot) counts[slot] += 1;
    }
    return counts;
  }, [allCarried, inventory.details]);

  // 当前视图条目：随身（已穿服装 + 随身物品 + 名下车辆）/ 指定自有容器 / 别处留置汇总
  const allEntries = useMemo<readonly InventoryEntry[]>(() => {
    if (isCarriedView) {
      const wornEntries: InventoryEntry[] = inventory.clothing.map((entry) => ({
        entryType: "item",
        key: `worn:${entry.slot}:${entry.id}`,
        id: entry.id,
        count: 1,
        worn: true,
        slot: entry.slot,
      }));
      const bagEntries: InventoryEntry[] = allCarried.map(([id, count]) => ({
        entryType: "item",
        key: id,
        id,
        count,
        worn: false,
      }));
      const vehicleEntries: InventoryEntry[] = view.travel.vehicles.map((vehicle) => ({
        entryType: "vehicle",
        key: `vehicle:${vehicle.id}`,
        id: vehicle.id,
        vehicle,
      }));
      return [...wornEntries, ...bagEntries, ...vehicleEntries];
    }
    if (isElsewhereView) {
      return elsewhereGroups.flatMap((group) =>
        group.items.map(
          (item): InventoryEntry => ({
            entryType: "stored",
            key: `${group.key}::${item.id}`,
            id: item.id,
            item,
            group,
          }),
        ),
      );
    }
    if (!activeGroup) return [];
    return activeGroup.items.map(
      (item): InventoryEntry => ({
        entryType: "stored",
        key: `${activeGroup.key}::${item.id}`,
        id: item.id,
        item,
        group: activeGroup,
      }),
    );
  }, [
    activeGroup,
    allCarried,
    elsewhereGroups,
    inventory.clothing,
    isCarriedView,
    isElsewhereView,
    view.travel.vehicles,
  ]);

  const shopModMeta = useMemo(() => {
    const map = new Map<string, ShopModMeta>();
    for (const shop of view.shops) {
      for (const s of shop.shelf) {
        if (s.kind === "mod") {
          map.set(s.id, { rarity: s.rarity, rarityLabel: s.rarityLabel, ability: s.ability });
        }
      }
      for (const w of shop.gunsmith?.weapons ?? []) {
        for (const slot of w.slots) {
          if (slot.installed) {
            map.set(slot.installed.id, {
              rarity: slot.installed.rarity,
              rarityLabel: slot.installed.rarityLabel,
              ability: slot.installed.ability,
            });
          }
          for (const opt of slot.options) {
            map.set(opt.id, {
              rarity: opt.rarity,
              rarityLabel: opt.rarityLabel,
              ability: opt.ability,
            });
          }
        }
      }
    }
    return map;
  }, [view.shops]);

  // 各类目数量统计（按当前所在位置视图统计）
  const filterCounts = useMemo(() => {
    const counts: Record<InventoryFilter, number> = {
      all: allEntries.length,
      usable: 0,
      weapon: 0,
      clothing: 0,
      mod: 0,
      neural: 0,
      vehicle: 0,
      misc: 0,
    };
    for (const entry of allEntries) {
      if (entry.entryType === "vehicle") {
        counts.vehicle += 1;
        continue;
      }
      if (entry.entryType === "stored") {
        const { kind, neuralGroup } = entry.item;
        const isNeural = Boolean(neuralGroup);
        if (kind === "healing" || kind === "grenade" || kind === "consumable") counts.usable += 1;
        if (kind === "weapon") counts.weapon += 1;
        if (kind === "clothing") counts.clothing += 1;
        if (kind === "mod") counts.mod += 1;
        if (isNeural) counts.neural += 1;
        if (kind === "misc" && !isNeural) counts.misc += 1;
        continue;
      }
      if (entry.worn) {
        counts.clothing += 1;
        continue;
      }
      const detail = inventory.details?.[entry.id];
      const kind = detail?.kind;
      const isNeural = Boolean(detail?.neuralGroup);
      if (isUsable(entry.id)) counts.usable += 1;
      if (kind === "weapon") counts.weapon += 1;
      if (kind === "clothing") counts.clothing += 1;
      if (kind === "mod") counts.mod += 1;
      if (isNeural) counts.neural += 1;
      if (kind === "misc" && !isNeural) counts.misc += 1;
    }
    return counts;
  }, [allEntries, inventory.details, isUsable]);

  // 过滤 + 多字段搜索 + 排序
  const visibleEntries = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    const filtered = allEntries.filter((entry) => {
      if (entry.entryType === "vehicle") {
        if (filter !== "all" && filter !== "vehicle") return false;
        if (!query) return true;
        const { vehicle } = entry;
        const haystack = [
          vehicle.name,
          vehicle.maker ?? "",
          vehicle.classLabel,
          vehicle.locationName,
          vehicle.conditionLabel,
          vehicle.here ? "在身边 当前地点" : "",
          vehicle.stolen ? "赃车" : "",
          "车辆 载具 后备箱",
        ]
          .join(" ")
          .toLocaleLowerCase();
        return haystack.includes(query);
      }

      if (entry.entryType === "stored") {
        const { item, group } = entry;
        const isNeural = Boolean(item.neuralGroup);
        const matchesFilter =
          filter === "all" ||
          (filter === "usable"
            ? item.kind === "healing" || item.kind === "grenade" || item.kind === "consumable"
            : filter === "neural"
              ? isNeural
              : filter === "misc"
                ? item.kind === "misc" && !isNeural
                : item.kind === filter);
        if (!matchesFilter) return false;
        if (!query) return true;
        const haystack = [
          item.name,
          item.subLabel,
          item.rarityLabel ?? "",
          item.ability ?? "",
          group.name,
          group.locationName,
        ]
          .join(" ")
          .toLocaleLowerCase();
        return haystack.includes(query);
      }

      const detail = inventory.details?.[entry.id];
      const kind = entry.worn ? "clothing" : detail?.kind;
      const isNeural = !entry.worn && Boolean(detail?.neuralGroup);
      const matchesFilter =
        filter === "all" ||
        (filter === "usable"
          ? !entry.worn && isUsable(entry.id)
          : filter === "neural"
            ? isNeural
            : filter === "misc"
              ? kind === "misc" && !isNeural
              : kind === filter);
      if (!matchesFilter) return false;
      if (isCarriedView && filter === "clothing" && clothingSlotFilter !== null) {
        const itemSlot = entry.worn ? entry.slot : detail?.clothingSlot;
        if (itemSlot !== clothingSlotFilter) return false;
      }

      if (!query) return true;
      const chip = entry.worn ? undefined : carriedChipById.get(entry.id);
      const haystack = [
        itemName(entry.id),
        detail?.subLabel ?? (entry.slot ? inventoryRules.CLOTHING_SLOT_LABELS[entry.slot] : ""),
        detail?.rarityLabel ?? "",
        detail?.ability ?? "",
        entry.worn ? "已穿 穿着" : "",
        chip?.title ?? "",
        chip?.summary ?? "",
        chip?.categoryLabel ?? "",
      ]
        .join(" ")
        .toLocaleLowerCase();
      return haystack.includes(query);
    });

    if (sort === "default") return filtered;

    const entryIconic = (entry: InventoryEntry) =>
      entry.entryType === "stored"
        ? entry.item.iconic
        : entry.entryType === "item"
          ? Boolean(inventory.details?.[entry.id]?.iconic)
          : false;
    const entryRarity = (entry: InventoryEntry) =>
      entry.entryType === "stored"
        ? (RARITY_RANK[entry.item.rarity ?? ""] ?? 0)
        : entry.entryType === "item"
          ? (RARITY_RANK[
              inventory.details?.[entry.id]?.rarity ?? inventory.rarity[entry.id] ?? ""
            ] ?? 0)
          : 0;
    const entryKind = (entry: InventoryEntry) =>
      entry.entryType === "vehicle"
        ? "vehicle"
        : entry.entryType === "stored"
          ? entry.item.kind
          : entry.worn
            ? "clothing"
            : (inventory.details?.[entry.id]?.kind ?? "misc");
    const entryCarry = (entry: InventoryEntry) =>
      entry.entryType === "stored"
        ? entry.item.carryUnits
        : entry.entryType === "item" && !entry.worn
          ? (inventory.details?.[entry.id]?.carryUnits ?? 0)
          : 0;
    const entryName = (entry: InventoryEntry) =>
      entry.entryType === "vehicle"
        ? entry.vehicle.name
        : entry.entryType === "stored"
          ? entry.item.name
          : itemName(entry.id);

    return [...filtered].sort((a, b) => {
      if (sort === "rarity") {
        const iconicDiff = Number(entryIconic(b)) - Number(entryIconic(a));
        if (iconicDiff !== 0) return iconicDiff;
        const rDiff = entryRarity(b) - entryRarity(a);
        if (rDiff !== 0) return rDiff;
      } else if (sort === "kind") {
        const kDiff = (KIND_RANK[entryKind(a)] ?? 9) - (KIND_RANK[entryKind(b)] ?? 9);
        if (kDiff !== 0) return kDiff;
      } else if (sort === "carry") {
        const cDiff = entryCarry(b) - entryCarry(a);
        if (cDiff !== 0) return cDiff;
      }
      const aVehicle = a.entryType === "vehicle";
      const bVehicle = b.entryType === "vehicle";
      if (aVehicle !== bVehicle) return aVehicle ? 1 : -1;
      if (a.entryType === "item" && b.entryType === "item" && a.worn !== b.worn) {
        return a.worn ? -1 : 1;
      }
      return entryName(a).localeCompare(entryName(b), "zh-Hans-CN");
    });
  }, [
    allEntries,
    carriedChipById,
    clothingSlotFilter,
    filter,
    inventory.details,
    inventory.rarity,
    isCarriedView,
    isUsable,
    itemName,
    search,
    sort,
  ]);

  // 智能焦点保持：支持穿脱切换、车辆条目、容器条目、武器改装物化 ID 变化追踪与耗尽/存入后就近邻项补位
  const matchedEntry = pickedItem?.id
    ? (visibleEntries.find((entry) => {
        if (pickedItem.entryType && entry.entryType !== pickedItem.entryType) return false;
        if (entry.entryType === "vehicle") return entry.id === pickedItem.id;
        if (entry.entryType === "stored") {
          return (
            entry.id === pickedItem.id &&
            (!pickedItem.groupKey || entry.group.key === pickedItem.groupKey)
          );
        }
        return entry.id === pickedItem.id && entry.worn === Boolean(pickedItem.worn);
      }) ??
      visibleEntries.find((entry) => entry.entryType === "item" && entry.id === pickedItem.id) ??
      visibleEntries.find(
        (entry) =>
          entry.entryType === "item" &&
          !entry.worn &&
          inventory.details?.[entry.id]?.baseId ===
            (inventory.details?.[pickedItem.id]?.baseId ?? baseWeaponIdOf(pickedItem.id)),
      ))
    : undefined;
  const fallbackEntry =
    pickedItem?.fallbackIndex !== undefined && visibleEntries.length > 0
      ? visibleEntries[Math.min(pickedItem.fallbackIndex, visibleEntries.length - 1)]
      : visibleEntries[0];
  const selectedEntry = matchedEntry ?? fallbackEntry ?? null;
  const selectedIsWorn = selectedEntry?.entryType === "item" && selectedEntry.worn;
  const selectedIndex = selectedEntry
    ? visibleEntries.findIndex((entry) => entry.key === selectedEntry.key)
    : -1;

  const selectEntry = useCallback((entry: InventoryEntry, fallbackIndex?: number) => {
    setPickedItem({
      id: entry.id,
      entryType: entry.entryType,
      ...(entry.entryType === "item" ? { worn: entry.worn } : {}),
      ...(entry.entryType === "stored" ? { groupKey: entry.group.key } : {}),
      ...(fallbackIndex !== undefined ? { fallbackIndex } : {}),
    });
    setOpenSlotPicker(null);
    setUseError("");
  }, []);

  const runDirectUse = useCallback(
    async (task: () => Promise<void>, successMessage?: string, itemId?: string) => {
      if (actionPending.current || disabledReason) return;
      actionPending.current = true;
      setUsingItem(true);
      setUseError("");
      try {
        await task();
        if (successMessage) showReceipt(successMessage, itemId);
      } catch (error) {
        setUseError(error instanceof Error ? error.message : "操作失败，请重试");
      } finally {
        actionPending.current = false;
        setUsingItem(false);
      }
    },
    [disabledReason, showReceipt],
  );

  // 选中物品的派生操作状态（提取到顶层以便键盘 Enter 和双击动作复用）
  const selectedCtx = useMemo<SelectedItemCtx | null>(() => {
    if (selectedEntry?.entryType !== "item") return null;
    const { id, count, worn } = selectedEntry;
    const to = worn ? undefined : inventory.equipTo[id];
    const detail = inventory.details?.[id];
    const chip = worn ? undefined : carriedChipById.get(id);
    const quick = worn ? undefined : quickItems.find((q) => q.id === id);
    const kind = worn ? "clothing" : detail?.kind;
    const usable = !worn && (kind === "healing" || kind === "grenade" || kind === "consumable");
    const remaining = quick?.charges ?? detail?.remaining;
    const useSpare = Boolean(
      quick &&
        remaining === 0 &&
        (kind === "healing"
          ? inventory.quickSupplyAvailable.healing
          : kind === "grenade"
            ? inventory.quickSupplyAvailable.grenade
            : false),
    );
    const directHeal = kind === "healing" && !view.combat.active;
    const directSuppressant = Boolean(detail?.suppressant) && !view.combat.active;
    const isFieldAid = !worn && detail?.consumableEffect?.type === "field-aid";
    const directFieldAid = isFieldAid && !view.combat.active;
    const directConsumable = !worn && Boolean(detail?.directConsumable) && !view.combat.active;
    const fieldAidBlocked = isFieldAid
      ? disabledReason ||
        (usingItem
          ? "正在处理中…"
          : view.combat.active
            ? "交战中来不及自行包扎，请在行动里描述"
            : (detail?.fieldAidBlocked ?? undefined))
      : undefined;
    const tacticalDraft = !worn ? (detail?.actionHint ?? null) : null;
    const suppressantUntil = view.psychosis.suppressant.until;
    const useBlocked =
      disabledReason ||
      (usingItem
        ? "正在使用物品…"
        : (kind === "healing" || kind === "grenade") && remaining === 0 && !useSpare
          ? "这份补给已耗尽，需要取得另一份补给"
          : kind === "healing"
            ? (detail?.healingBlocked ?? undefined)
            : view.health.condition !== "up"
              ? "当前无法自行使用物品"
              : directSuppressant && suppressantUntil
                ? `压制剂仍在起效中（到 ${suppressantUntil}）`
                : directFieldAid && fieldAidBlocked
                  ? fieldAidBlocked
                  : !quick && kind === "grenade"
                    ? "先设为当前使用的物品"
                    : undefined);
    const directUseMissing = directHeal
      ? !onHeal
      : directSuppressant
        ? !onSuppressant
        : directFieldAid
          ? !onFieldAid
          : directConsumable
            ? !onUseConsumable
            : !onUse;
    return {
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
    };
  }, [
    carriedChipById,
    disabledReason,
    inventory.details,
    inventory.equipTo,
    inventory.quickSupplyAvailable.grenade,
    inventory.quickSupplyAvailable.healing,
    onFieldAid,
    onHeal,
    onSuppressant,
    onUse,
    onUseConsumable,
    quickItems,
    selectedEntry,
    usingItem,
    view.combat.active,
    view.health.condition,
    view.psychosis.suppressant.until,
  ]);

  const triggerEquip = useCallback(
    (id: string, kind: string | undefined) => {
      if (!onEquip || usingItem || disabledReason) return;
      if (kind === "clothing") {
        setPickedItem({ id, worn: true, entryType: "item" });
        showReceipt(`已穿上「${itemName(id)}」`, id);
      } else {
        setPickedItem({ id, worn: false, entryType: "item" });
        showReceipt(
          kind === "healing"
            ? `已将「${itemName(id)}」设为当前治疗品`
            : `已将「${itemName(id)}」设为当前手雷`,
          id,
        );
      }
      onEquip(id);
    },
    [disabledReason, itemName, onEquip, showReceipt, usingItem],
  );

  const triggerUnequip = useCallback(
    (id: string) => {
      if (!onUnequip || usingItem || disabledReason) return;
      setPickedItem({ id, worn: false, entryType: "item" });
      showReceipt(`已脱下「${itemName(id)}」并放回随身背包`, id);
      onUnequip(id);
    },
    [disabledReason, itemName, onUnequip, showReceipt, usingItem],
  );

  const triggerMod = useCallback(
    (action: "attach" | "detach", weaponId: string, modId: string) => {
      if (!onMod || usingItem || disabledReason) return;
      onMod(action, weaponId, modId);
      showReceipt(
        action === "attach"
          ? `已将「${itemName(modId)}」装到「${itemName(weaponId)}」`
          : `已从「${itemName(weaponId)}」拆下「${itemName(modId)}」`,
        weaponId,
      );
    },
    [disabledReason, itemName, onMod, showReceipt, usingItem],
  );

  // 安全快操：双击列表项或按 Enter 时执行“切至后备箱 / 取回容器物品 / 穿上 / 脱下 / 设为当前补给 / 非战斗治疗或压制剂 / 切至可装槽位”
  const triggerSafePrimary = useCallback(
    (entry: InventoryEntry) => {
      if (entry.entryType === "vehicle") {
        if (storageByKey.has(entry.key)) {
          onSelectView(entry.key);
        }
        return;
      }
      if (disabledReason || usingItem) return;
      if (entry.entryType === "stored") {
        if (
          !entry.group.canTake ||
          !onPlaceItem ||
          view.combat.active ||
          view.health.condition !== "up"
        ) {
          return;
        }
        const nextFallback = Math.max(selectedIndex, 0);
        if (entry.item.count <= 1) {
          setPickedItem({
            id: entry.item.id,
            entryType: "stored",
            groupKey: entry.group.key,
            fallbackIndex: nextFallback,
          });
        }
        void runDirectUse(
          () => onPlaceItem("take", entry.item.id, entry.group.target, undefined, 1),
          `已从${entry.group.name}取回「${entry.item.name}」`,
          entry.item.id,
        );
        return;
      }
      if (entry.worn) {
        if (onUnequip) triggerUnequip(entry.id);
        return;
      }
      const { id } = entry;
      const detail = inventory.details?.[id];
      const to = inventory.equipTo[id];
      const quick = quickItems.find((q) => q.id === id);
      if (to === "clothing" && onEquip) {
        triggerEquip(id, detail?.kind);
        return;
      }
      if (to === "quick" && !quick && onEquip && !view.combat.active) {
        triggerEquip(id, detail?.kind);
        return;
      }
      if (detail?.kind === "weapon") {
        const firstEmpty = detail.modSlots.find((slot) => {
          const installed = detail.weaponState?.mods[slot];
          if (installed) return false;
          const slotLabel = inventoryRules.MOD_SLOT_LABELS[slot];
          return allCarried.some(([modId]) => {
            const md = inventory.details?.[modId];
            return (
              md?.kind === "mod" &&
              md.subLabel === `改装 · ${slotLabel}` &&
              (inventory.modTargets[modId] ?? []).includes(id)
            );
          });
        });
        if (firstEmpty) {
          setOpenSlotPicker({ weaponId: id, slot: firstEmpty });
        }
        return;
      }
      if (selectedCtx && selectedCtx.id === id && !selectedCtx.useBlocked) {
        if (selectedCtx.directHeal && onHeal) {
          void runDirectUse(() => onHeal(id), `已使用「${itemName(id)}」`, id);
        } else if (selectedCtx.directSuppressant && onSuppressant) {
          void runDirectUse(onSuppressant, "已注射赛博精神病压制剂", id);
        } else if (selectedCtx.directConsumable && onUseConsumable) {
          void runDirectUse(() => onUseConsumable(id), `已使用「${itemName(id)}」`, id);
        }
      }
    },
    [
      allCarried,
      disabledReason,
      inventory.details,
      inventory.equipTo,
      inventory.modTargets,
      itemName,
      onEquip,
      onHeal,
      onPlaceItem,
      onSelectView,
      onSuppressant,
      onUnequip,
      onUseConsumable,
      quickItems,
      runDirectUse,
      selectedCtx,
      selectedIndex,
      storageByKey,
      triggerEquip,
      triggerUnequip,
      usingItem,
      view.combat.active,
      view.health.condition,
    ],
  );

  // 分层 Esc 接入全局面板栈：先关改装抽屉 → 退搜索框 → 清搜索 → 最后交回外层关面板
  useLayer(
    () => {
      if (openSlotPicker) {
        setOpenSlotPicker(null);
      } else if (searchFocused) {
        if (search) setSearch("");
        searchRef.current?.blur();
      } else {
        setSearch("");
      }
    },
    Boolean(openSlotPicker || searchFocused || search),
  );

  // 键盘流：↑/↓ 切换列表项，/ 聚焦搜索，Enter 执行安全主操作
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (isTypingTarget(event.target)) return;

      if (event.key === "/") {
        event.preventDefault();
        event.stopPropagation();
        searchRef.current?.focus();
        searchRef.current?.select();
        return;
      }

      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        if (visibleEntries.length === 0) return;
        event.preventDefault();
        const delta = event.key === "ArrowDown" ? 1 : -1;
        const cur = selectedIndex < 0 ? (delta > 0 ? -1 : 0) : selectedIndex;
        const nextIdx = (cur + delta + visibleEntries.length) % visibleEntries.length;
        const nextEntry = visibleEntries[nextIdx];
        if (nextEntry) {
          selectEntry(nextEntry, nextIdx);
          const row = listRef.current?.querySelector<HTMLElement>(`[data-item-index="${nextIdx}"]`);
          row?.scrollIntoView({ block: "nearest" });
        }
        return;
      }

      if (event.key === "Enter" && !event.repeat) {
        const activeEl = document.activeElement;
        if (
          activeEl instanceof HTMLElement &&
          activeEl.closest("button") &&
          !activeEl.hasAttribute("data-item-index")
        ) {
          return;
        }
        if (selectedEntry) {
          event.preventDefault();
          triggerSafePrimary(selectedEntry);
        }
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [selectEntry, selectedEntry, selectedIndex, triggerSafePrimary, visibleEntries]);

  const places = view.safehouse.forSale.length > 0;
  const storeTargets = ownGroups.filter((group) => group.canStore);
  const storeTarget =
    storeTargets.find((group) => group.key === preferredStoreKey) ?? storeTargets[0];
  const canDirectStoreNow = Boolean(
    storeTarget &&
      onPlaceItem &&
      !disabledReason &&
      !view.combat.active &&
      view.health.condition === "up",
  );
  const canLootNow = Boolean(
    !disabledReason && !view.combat.active && view.health.condition === "up",
  );
  const canExchangeGearNow = Boolean(
    nearbyCompanions.length > 0 &&
      onExchangeCompanionGear &&
      !disabledReason &&
      !view.combat.active &&
      view.health.condition === "up",
  );

  const filterTabs: readonly (readonly [InventoryFilter, string, number])[] = isCarriedView
    ? [
        ["all", "全部", filterCounts.all],
        ["usable", "可用", filterCounts.usable],
        ["weapon", "武器", filterCounts.weapon],
        ["clothing", "服装", filterCounts.clothing],
        ["mod", "改装件", filterCounts.mod],
        ["neural", "芯片/超梦", filterCounts.neural],
        ["vehicle", "车辆", filterCounts.vehicle],
        ["misc", "杂物", filterCounts.misc],
      ]
    : [
        ["all", "全部", filterCounts.all],
        ["usable", "可用", filterCounts.usable],
        ["weapon", "武器", filterCounts.weapon],
        ["clothing", "服装", filterCounts.clothing],
        ["mod", "改装件", filterCounts.mod],
        ["neural", "芯片/超梦", filterCounts.neural],
        ["misc", "杂物", filterCounts.misc],
      ];

  const cycleSort = () => {
    const idx = SORT_CYCLE.indexOf(sort);
    const next = SORT_CYCLE[(idx + 1) % SORT_CYCLE.length] ?? "default";
    setSort(next);
  };

  const activeGroupTotalCount = activeGroup
    ? activeGroup.items.reduce((sum, item) => sum + item.count, 0)
    : 0;
  const activeGroupReachable = Boolean(
    activeGroup && (activeGroup.canTake || activeGroup.canStore),
  );
  const elsewhereTotalCount = isElsewhereView
    ? elsewhereGroups.reduce(
        (sum, group) => sum + group.items.reduce((itemSum, item) => itemSum + item.count, 0),
        0,
      )
    : 0;

  return (
    <div className={styles.inventoryRoot}>
      {(disabledReason || view.combat.active || useError || receipt) && (
        <div className={styles.bannerStack}>
          {disabledReason && (
            <p role="status" className={styles.noticeBanner}>
              <span>{disabledReason}</span>
            </p>
          )}
          {!disabledReason && view.combat.active && (
            <p role="status" className={styles.combatBanner}>
              <span>交战锁定：换装、拆装改装件与存取物品需在行动中描述，使用快捷栏补给照常。</span>
            </p>
          )}
          {useError && (
            <p role="alert" className={styles.errorBanner}>
              <span>{useError}</span>
            </p>
          )}
          {receipt && (
            <p role="status" className={styles.receiptBanner}>
              <span>{receipt}</span>
            </p>
          )}
        </div>
      )}

      {/* 物品主区：战利品 / 同行同伴 / 随身与容器 */}
      <section
        className={styles.packSection}
        aria-label={
          isLootView
            ? "战场战利品"
            : activeCompanion
              ? `${activeCompanion.name}的随身装备`
              : isCarriedView
                ? "随身行装与背包"
                : isElsewhereView
                  ? "别处留置物品"
                  : activeGroup
                    ? `${activeGroup.name}储物清单`
                    : "储物清单"
        }
      >
        {isLootView ? (
          <CombatLootView
            loot={view.combat.loot}
            lootTotalCount={lootTotalCount}
            inCombat={Boolean(view.combat.active)}
            canLootNow={canLootNow}
            usingItem={usingItem}
            onLootCombatItem={onLootCombatItem}
            onLootCombatAll={onLootCombatAll}
            onSelectCarried={() => onSelectView("carried")}
            runDirectUse={runDirectUse}
          />
        ) : activeCompanion ? (
          <CompanionGearView
            companion={activeCompanion}
            inCombat={Boolean(view.combat.active)}
            canTakeCompanionGear={Boolean(
              onExchangeCompanionGear &&
                !disabledReason &&
                !view.combat.active &&
                view.health.condition === "up",
            )}
            usingItem={usingItem}
            onExchangeCompanionGear={onExchangeCompanionGear}
            onSelectCarried={() => onSelectView("carried")}
            runDirectUse={runDirectUse}
          />
        ) : (
          <>
            {isCarriedView && lootTotalCount > 0 && (
              <div className={styles.lootStrip}>
                <span className={styles.lootStripText}>
                  当前战场遗留 <strong>{lootTotalCount}</strong> 件战利品
                </span>
                <div className={styles.lootStripActions}>
                  <ActionButton onClick={() => onSelectView("loot")}>查看战利品</ActionButton>
                  {onLootCombatAll && (
                    <Button
                      small
                      primary
                      disabled={usingItem || !canLootNow}
                      onClick={() =>
                        void runDirectUse(
                          () => onLootCombatAll(),
                          `已拾取全部 ${lootTotalCount} 件战利品`,
                        )
                      }
                    >
                      {usingItem ? "正在拾取…" : "一键全部拾取"}
                    </Button>
                  )}
                </div>
              </div>
            )}
            {isCarriedView && inventory.gearEffects.badges.length > 0 && (
              <section className={styles.gearEffectsBar} aria-label="当前装备生效效果">
                <span className={styles.gearEffectsLabel}>着装与装备生效</span>
                <ul className={styles.gearEffectsList}>
                  {inventory.gearEffects.badges.map((badge) => (
                    <li key={badge} className={styles.gearEffectChip}>
                      {badge}
                    </li>
                  ))}
                </ul>
                {inventory.gearEffects.sets.some((set) => set.activeBonuses.length > 0) && (
                  <div className={styles.gearSetBonuses}>
                    {inventory.gearEffects.sets.flatMap((set) =>
                      set.activeBonuses.map((bonus) => (
                        <p key={`${set.id}-${bonus.pieces}`}>
                          <strong>
                            {set.name} · {bonus.pieces} 件
                          </strong>
                          <span>{bonus.ability}</span>
                        </p>
                      )),
                    )}
                  </div>
                )}
              </section>
            )}
            {isCarriedView && filter === "clothing" && (
              <WardrobePanel
                inventory={inventory}
                wornBySlot={wornBySlot}
                bagClothingCountsBySlot={bagClothingCountsBySlot}
                clothingSlotFilter={clothingSlotFilter}
                itemName={itemName}
                usingItem={usingItem}
                disabledReason={disabledReason}
                onSelectSlot={(nextSlot, picked) => {
                  setClothingSlotFilter(nextSlot);
                  setPickedItem(picked);
                  setUseError("");
                }}
                onUnequip={onUnequip ? triggerUnequip : undefined}
                onOutfitPreset={onOutfitPreset}
                runDirectUse={runDirectUse}
              />
            )}
            {!isCarriedView && activeGroup && (
              <div className={styles.containerBar} data-locked={!activeGroupReachable || undefined}>
                <div className={styles.containerBarMain}>
                  <span className={styles.containerKind}>
                    {STORAGE_KIND_LABELS[activeGroup.kind]}
                  </span>
                  <strong className={styles.containerName}>{activeGroup.name}</strong>
                  <span className={styles.containerMeta}>
                    {activeGroup.locationName} ·{" "}
                    {activeGroupTotalCount > 0 ? `共 ${activeGroupTotalCount} 件` : "当前为空"}
                  </span>
                </div>
                <span className={styles.containerStatus}>
                  {activeGroupReachable
                    ? "当前就在现场 · 可直接取回或转运"
                    : (activeGroup.blockedReason ?? "远端只读")}
                </span>
              </div>
            )}
            {isElsewhereView && (
              <div className={styles.containerBar} data-locked="">
                <div className={styles.containerBarMain}>
                  <span className={styles.containerKind}>留置</span>
                  <strong className={styles.containerName}>别处留置物品</strong>
                  <span className={styles.containerMeta}>
                    {elsewhereGroups.length} 处 · 共 {elsewhereTotalCount} 件
                  </span>
                </div>
                <span className={styles.containerStatus}>只读 · 需在行动中说明交接与取回</span>
              </div>
            )}

            <div className={styles.toolbar}>
              <nav className={styles.filterRow} aria-label="物品分类筛选">
                {filterTabs.map(([key, label, count]) => (
                  <button
                    key={key}
                    type="button"
                    className={styles.filterChip}
                    aria-pressed={filter === key}
                    data-zero={count === 0 && key !== "all" ? "" : undefined}
                    onClick={() => {
                      setFilter(key);
                      if (key !== "clothing") {
                        setClothingSlotFilter(null);
                      }
                      setPickedItem(null);
                      setUseError("");
                    }}
                  >
                    <span>{label}</span>
                    {count > 0 && <b className={styles.filterChipCount}>{count}</b>}
                  </button>
                ))}
              </nav>

              <div className={styles.toolbarRight}>
                <button
                  type="button"
                  className={styles.sortBtn}
                  title="点击切换排序方式：默认 / 品质 / 类型 / 负担"
                  onClick={cycleSort}
                >
                  <span>排序</span>
                  <b>{SORT_LABELS[sort]}</b>
                </button>
                <FrameBox className={styles.searchBox}>
                  <input
                    ref={searchRef}
                    type="search"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    onFocus={() => setSearchFocused(true)}
                    onBlur={() => setSearchFocused(false)}
                    placeholder="搜名称、类型、能力…"
                    aria-label="搜索物品（按 / 聚焦）"
                    className={styles.searchInput}
                  />
                  {search ? (
                    <button
                      type="button"
                      className={styles.searchClear}
                      aria-label="清空搜索"
                      onClick={() => setSearch("")}
                    >
                      ×
                    </button>
                  ) : (
                    <kbd className={styles.searchKey} aria-hidden>
                      /
                    </kbd>
                  )}
                </FrameBox>
              </div>
            </div>

            {visibleEntries.length === 0 ? (
              <div className={styles.emptyBox}>
                <CellFrame />
                <span>
                  {allEntries.length === 0
                    ? isCarriedView
                      ? "随身物品栏是空的。"
                      : activeGroup
                        ? activeGroup.canStore
                          ? `${activeGroup.name}里还没有存放物品，可切回「随身」将物品存入。`
                          : `${activeGroup.name}里没有存放物品。`
                        : "目前没有留在别处的物品。"
                    : search || filter !== "all"
                      ? "没有符合当前筛选条件的物品。"
                      : "当前列表为空。"}
                </span>
                {search || filter !== "all" ? (
                  <ActionButton
                    onClick={() => {
                      setFilter("all");
                      setSearch("");
                    }}
                  >
                    重置全部筛选
                  </ActionButton>
                ) : (
                  !isCarriedView &&
                  activeGroup?.canStore && (
                    <ActionButton onClick={() => onSelectView("carried")}>
                      切回随身存放物品
                    </ActionButton>
                  )
                )}
              </div>
            ) : (
              <div className={styles.browser}>
                <InventoryEntryList
                  listRef={listRef}
                  isCarriedView={isCarriedView}
                  isElsewhereView={isElsewhereView}
                  visibleEntries={visibleEntries}
                  selectedEntry={selectedEntry}
                  inventory={inventory}
                  quickItems={quickItems}
                  carriedChipById={carriedChipById}
                  storageByKey={storageByKey}
                  flashId={flashId}
                  itemName={itemName}
                  onSelectEntry={selectEntry}
                  onDoubleClickEntry={(entry, index) => {
                    selectEntry(entry, index);
                    triggerSafePrimary(entry);
                  }}
                />

                <InventoryDetailPane
                  view={view}
                  selectedEntry={selectedEntry}
                  selectedCtx={selectedCtx}
                  selectedIsWorn={selectedIsWorn}
                  selectedIndex={selectedIndex}
                  allCarried={allCarried}
                  storageByKey={storageByKey}
                  ownGroups={ownGroups}
                  storeTargets={storeTargets}
                  storeTarget={storeTarget ?? null}
                  canDirectStoreNow={canDirectStoreNow}
                  canExchangeGearNow={canExchangeGearNow}
                  nearbyCompanions={nearbyCompanions}
                  shopModMeta={shopModMeta}
                  openSlotPicker={openSlotPicker}
                  usingItem={usingItem}
                  disabledReason={disabledReason}
                  itemName={itemName}
                  setPickedItem={setPickedItem}
                  setOpenSlotPicker={setOpenSlotPicker}
                  setPreferredStoreKey={setPreferredStoreKey}
                  onSelectView={onSelectView}
                  onCallVehicle={onCallVehicle}
                  onPlaceItem={onPlaceItem}
                  onTransferItem={onTransferItem}
                  onEquip={onEquip}
                  onUnequip={onUnequip}
                  onMod={onMod}
                  onHeal={onHeal}
                  onSuppressant={onSuppressant}
                  onFieldAid={onFieldAid}
                  onUseConsumable={onUseConsumable}
                  onUse={onUse}
                  onActionDraft={onActionDraft}
                  onChipAction={onChipAction}
                  onExchangeCompanionGear={onExchangeCompanionGear}
                  triggerEquip={triggerEquip}
                  triggerUnequip={triggerUnequip}
                  triggerMod={triggerMod}
                  runDirectUse={runDirectUse}
                />
              </div>
            )}
          </>
        )}
      </section>

      {places && (
        <section className={styles.placesBar} aria-label="当前地点公寓">
          <CellFrame />
          <span className={styles.placesLabel}>当前地点</span>
          <div className={styles.placesActions}>
            {view.safehouse.forSale.map((home) => (
              <div className={styles.placeItem} key={home.id}>
                <span>{home.locked ?? home.note}</span>
                {onBuyHome && !home.locked && (
                  <Button
                    small
                    disabled={home.price > view.money.eddies}
                    onClick={() => onBuyHome(home.id)}
                  >
                    买下{home.name}（{home.price.toLocaleString("en-US")} €$）
                  </Button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
