import { LoadMeter, PinTabs } from "./Corners";
import styles from "./corners.module.css";
import { InventoryPage, type InventoryViewKey, partitionStorageGroups } from "./InventoryPage";
import neuralStyles from "./neural.module.css";
import type { StoryPanels } from "./useStoryPanels";
import type { StorySession } from "./useStorySession";
import type { View } from "./view";

/** 位置分组、数量统计和操作只在打开物品栏后构建。 */
export default function StoryInventory({
  view,
  session,
  panels,
}: {
  view: View;
  session: StorySession;
  panels: StoryPanels;
}) {
  const { busy, act } = session;
  const {
    inventoryView,
    setInventoryView,
    inventoryFocus,
    locked,
    draftAction,
    setBuyingHome,
    narrow,
  } = panels;
  const unavailable = locked || !!view.combat.active;
  const storagePartition = partitionStorageGroups(view);
  const nearbyCompanions = view.npcs.filter((n) => n.alive && n.following && n.here);
  const lootTotalCount = view.combat.loot.reduce((sum, group) => sum + group.items.length, 0);
  const load = view.inventory.loadout;
  const gearDisabledReason =
    view.death || view.ended
      ? "这份存档已结束，只能查看物品"
      : busy
        ? "正在处理行动，请稍候"
        : undefined;
  const carriedUniqueCount =
    view.inventory.clothing.length +
    view.travel.vehicles.length +
    new Set([
      ...Object.entries(view.inventory.backpack)
        .filter(([, n]) => n > 0)
        .map(([id]) => id),
      ...[view.inventory.healing, view.inventory.grenade].flatMap((slot) =>
        slot ? [slot.id] : [],
      ),
    ]).size;
  const placeItemAction = locked
    ? undefined
    : async (
        action: "leave" | "take",
        item: string,
        where: string,
        source?: "backpack" | "worn" | "quick",
        count?: number,
      ) => {
        await act(
          {
            type: "placeItem",
            action,
            item,
            where,
            ...(source ? { source } : {}),
            ...(count && count > 1 ? { count } : {}),
          },
          "storage",
          true,
        );
      };
  const transferItemAction = locked
    ? undefined
    : async (item: string, from: string, to: string, count?: number) => {
        await act(
          {
            type: "transferItem",
            item,
            from,
            to,
            ...(count && count > 1 ? { count } : {}),
          },
          "storage",
          true,
        );
      };
  const elsewhereTotalCount = storagePartition.elsewhere.reduce(
    (sum, group) => sum + group.items.reduce((s, item) => s + item.count, 0),
    0,
  );
  const gearTabItems: readonly (
    | readonly [InventoryViewKey, string, number]
    | readonly [InventoryViewKey, string, number, boolean]
  )[] = [
    ["carried", "随身", carriedUniqueCount],
    ...(lootTotalCount > 0
      ? ([["loot", "战利品", lootTotalCount, !view.combat.active]] as const)
      : []),
    ...nearbyCompanions.map((comp): readonly [InventoryViewKey, string, number, boolean] => [
      `npc:${comp.id}`,
      comp.name,
      comp.body?.gear.length ?? 0,
      !view.combat.active,
    ]),
    ...storagePartition.own.map((group): readonly [InventoryViewKey, string, number, boolean] => [
      group.key,
      group.name,
      group.items.reduce((sum, item) => sum + item.count, 0),
      group.canStore || group.canTake,
    ]),
    ...(storagePartition.elsewhere.length > 0
      ? ([["elsewhere", "别处", elsewhereTotalCount]] as const)
      : []),
  ];
  const effectiveInventoryView = gearTabItems.some(([key]) => key === inventoryView)
    ? inventoryView
    : "carried";
  return (
    <>
      <header className={styles.weaponDrawerHead}>
        <PinTabs<InventoryViewKey>
          tabs={gearTabItems}
          value={effectiveInventoryView}
          onChange={setInventoryView}
        />
        <span className={styles.weaponDrawerMeta}>
          <LoadMeter
            units={load.carryUnits}
            max={load.carryMax}
            level={load.carryLevel}
            label={load.carryLabel}
          />
          {!narrow && <kbd title="快捷键 O 开关，Q/E 切换位置">O</kbd>}
        </span>
      </header>
      <div className={`${neuralStyles.pinBody} ${neuralStyles.pinPane}`}>
        <InventoryPage
          view={view}
          activeView={effectiveInventoryView}
          onSelectView={setInventoryView}
          initialFocus={inventoryFocus}
          disabledReason={gearDisabledReason}
          onHeal={locked ? undefined : (id) => act({ type: "useHealing", id }, "healing", true)}
          onSuppressant={
            locked ? undefined : () => act({ type: "useSuppressant" }, "suppressant", true)
          }
          onUse={
            locked
              ? undefined
              : (id) => {
                  const name = view.names.items[id] ?? id;
                  const verb = view.inventory.details?.[id]?.kind === "grenade" ? "投掷" : "使用";
                  draftAction?.(`${verb}${name}`);
                }
          }
          onActionDraft={draftAction}
          onChipAction={
            unavailable
              ? undefined
              : (action, carrier) =>
                  act(
                    {
                      type:
                        action === "inspect"
                          ? "inspectChip"
                          : action === "equip"
                            ? "equipChip"
                            : "unequipChip",
                      carrier,
                    },
                    "shards",
                    true,
                  )
          }
          onEquip={unavailable ? undefined : (id) => void act({ type: "equipItem", id }, "gear")}
          onUnequip={
            unavailable ? undefined : (id) => void act({ type: "unequipItem", id }, "gear")
          }
          onOutfitPreset={
            unavailable
              ? undefined
              : (action, opts) =>
                  act(
                    {
                      type: "outfitPreset",
                      action,
                      ...(opts?.id ? { id: opts.id } : {}),
                      ...(opts?.name ? { name: opts.name } : {}),
                    },
                    "gear",
                    true,
                  )
          }
          onFieldAid={
            unavailable ? undefined : (id) => act({ type: "useFieldAid", id }, "healing", true)
          }
          onUseConsumable={
            unavailable ? undefined : (id) => act({ type: "useConsumable", id }, "gear", true)
          }
          onMod={
            unavailable
              ? undefined
              : (action, weapon, mod) =>
                  void act({ type: "modWeapon", action, weapon, mod }, "gear")
          }
          onPlaceItem={placeItemAction}
          onTransferItem={transferItemAction}
          onLootCombatItem={
            unavailable
              ? undefined
              : (from, item) => act({ type: "lootCombatItem", from, item }, "loot", true)
          }
          onLootCombatAll={
            unavailable
              ? undefined
              : (from) => act({ type: "lootCombatAll", ...(from ? { from } : {}) }, "loot", true)
          }
          onExchangeCompanionGear={
            unavailable
              ? undefined
              : (id, action, item) =>
                  act({ type: "npcExchangeGear", id, action, item }, "gear", true)
          }
          onBuyHome={locked ? undefined : setBuyingHome}
          onCallVehicle={
            unavailable ? undefined : (id) => act({ type: "callVehicle", id }, "vehicle", true)
          }
        />
      </div>
    </>
  );
}
