import { stateOf } from "../../domains";
import type { ViewContext } from "../../kernel/system";
import { cyberwareCatalog } from "../cyberware";
import { HealthStateSchema } from "../health";
import {
  type ClothingSlot,
  defaultInstanceStateFromDef,
  formatWeaponWithMods,
  InventoryStateSchema,
  itemArtView,
  itemCatalog,
  PROTECTION_COVERAGE_LABELS,
  PROTECTION_LEVEL_LABELS,
  summarizeGearEffects,
  withWorldObjects,
} from "../inventory";
import { bodyView, currentVitals, type NpcState } from "../npc";
import {
  BODY_PART_LABELS,
  CombatStateSchema,
  DRIFT_LABELS,
  FOE_STATE_LABELS,
  HOLDER_LABELS,
  type LootItemSpec,
  MOURNER_LABELS,
} from "./schema";

const FOE_TIER_LABELS: Readonly<Record<string, string>> = {
  street: "街头杂兵",
  veteran: "老练打手",
  elite: "精锐重装",
  legend: "传奇人物",
};

/** 玩家可见的战斗：谁在场、倒下的人身上有什么；案底里的死者、伤、疤、流言、录像 */
export function combatView({ world, data }: ViewContext) {
  const combat = CombatStateSchema.parse(stateOf(world, "combat"));
  const health =
    stateOf(world, "health") === undefined
      ? undefined
      : HealthStateSchema.parse(stateOf(world, "health"));
  const active = combat.active;
  const now = world.time;
  const here =
    (stateOf(world, "world") as { location?: string | null } | undefined)?.location ?? null;
  const npcs = (stateOf(world, "npc") as NpcState | undefined)?.npcs ?? {};
  const stillCarried = (
    npc: string | null,
    ids: readonly string[],
    requireIncapacitated = false,
  ) => {
    if (npc === null) return ids;
    const card = npcs[npc];
    if (!card || (card.location !== null && card.location !== here)) return [];
    if (
      requireIncapacitated &&
      card.alive &&
      card.vitals?.condition !== "down" &&
      card.vitals?.condition !== "dying"
    ) {
      return [];
    }
    return ids.filter((id) => card.body?.gear.includes(id));
  };
  const invParsed =
    stateOf(world, "inventory") !== undefined
      ? InventoryStateSchema.safeParse(stateOf(world, "inventory"))
      : undefined;
  const objects = invParsed?.success ? invParsed.data.objects : {};
  const effectiveData =
    data.items !== undefined && Object.keys(objects).length > 0
      ? withWorldObjects(data, objects)
      : data;
  const catalog = effectiveData.items === undefined ? undefined : itemCatalog(effectiveData);
  const named = (ids: readonly string[], specs: Readonly<Record<string, LootItemSpec>> = {}) =>
    ids.map((id) => {
      const spec = specs[id];
      const obj = objects[id];
      const def = spec?.definition ?? catalog?.get(id) ?? obj?.definition;
      const ws =
        spec?.weaponState ??
        obj?.weaponState ??
        (def ? defaultInstanceStateFromDef(def) : undefined);
      const baseName = def?.name ?? (ws ? catalog?.get(ws.baseId)?.name : undefined) ?? id;
      const name = ws ? formatWeaponWithMods(baseName, ws, catalog ?? new Map()) : baseName;
      const baseId = ws?.baseId;
      return {
        id,
        ...(baseId && baseId !== id ? { baseId } : {}),
        name,
        kind: def?.kind ?? "misc",
        ...itemArtView(def),
        clothingSlot: def?.clothingSlot ?? null,
        rarity: def?.rarity ?? "common",
        ...(def?.iconic ? { iconic: true } : {}),
        ...(def?.ability ? { ability: def.ability } : {}),
      };
    });
  const lootable = (state: string) => state === "down" || state === "dead";
  const foeNpcIds = new Set((active?.foes ?? []).flatMap((f) => (f.npc !== null ? [f.npc] : [])));
  const chromeCatalog = data.cyberware === undefined ? undefined : cyberwareCatalog(data);
  const activeAllies = active
    ? Object.values(npcs)
        .filter((n) => n.alive && n.following && !foeNpcIds.has(n.id))
        .map((n) => {
          const vitals = currentVitals(n, data, now);
          const wound = bodyView(n, data, now).wound;
          const gearIds = n.body?.gear ?? [];
          const allyItems = n.body?.itemDefs?.length
            ? new Map([
                ...(catalog?.entries() ?? []),
                ...n.body.itemDefs.map((def) => [def.id, def] as const),
              ])
            : catalog;
          const allyChrome = n.body?.cyberwareDefs?.length
            ? new Map([
                ...(chromeCatalog?.entries() ?? []),
                ...n.body.cyberwareDefs.map((def) => [def.id, def] as const),
              ])
            : chromeCatalog;
          const weapons = gearIds
            .filter((id) => allyItems?.get(id)?.kind === "weapon")
            .map((id) => allyItems?.get(id)?.name ?? id);
          const scannedChromeIds =
            n.vitals?.scannedAt != null
              ? (n.vitals.scannedSnapshot?.cyberware ?? n.body?.cyberware ?? [])
              : [];
          const chromes = scannedChromeIds.slice(0, 3).map((id) => allyChrome?.get(id)?.name ?? id);
          const npcClothing: Partial<Record<ClothingSlot, string>> = {};
          if (allyItems) {
            for (const id of gearIds) {
              const def = allyItems.get(id);
              if (def?.kind === "clothing" && def.clothingSlot && !npcClothing[def.clothingSlot]) {
                npcClothing[def.clothingSlot] = id;
              }
            }
          }
          const npcEffects = allyItems
            ? summarizeGearEffects({ clothing: npcClothing, backpack: {}, objects }, allyItems)
            : null;
          const armorSummary = npcEffects
            ? (["torso", "head", "limbs"] as const).flatMap((part) => {
                const level = npcEffects.protection[part];
                return level
                  ? [`${PROTECTION_COVERAGE_LABELS[part]}${PROTECTION_LEVEL_LABELS[level]}`]
                  : [];
              })
            : [];
          return {
            id: n.id,
            name: n.name,
            role: n.role,
            condition: vitals.condition,
            wound,
            gearSummary: [...weapons, ...chromes].slice(0, 4),
            armorSummary,
          };
        })
    : [];
  return {
    active: active && {
      district: active.district,
      allies: activeAllies,
      foes: active.foes.map((f) => ({
        id: f.id,
        npc: f.npc,
        name: f.name,
        gang: f.gang,
        tier: f.tier,
        tierLabel: FOE_TIER_LABELS[f.tier] ?? f.tier,
        state: f.state,
        stateLabel: FOE_STATE_LABELS[f.state],
        carry: lootable(f.state) ? named(stillCarried(f.npc, f.carry), f.carrySpecs) : [],
      })),
    },
    loot: combat.groundLoot
      .filter((l) => l.location === here && l.items.length > 0)
      .map((l) => ({
        from: l.from,
        name: l.name,
        items: named(stillCarried(l.npc, l.items, true), l.itemSpecs),
      }))
      .filter((l) => l.items.length > 0),
    dead: combat.dead.map((d) => ({
      ...d,
      mournerLabel: MOURNER_LABELS[d.mourner],
    })),
    wounds: (health?.injuries ?? []).flatMap((injury) =>
      injury.combatSource && injury.part !== null
        ? [
            {
              id: injury.id,
              ...injury.combatSource,
              part: injury.part,
              tier: injury.tier,
              at: injury.at,
              treated: injury.treated,
              healsAt: injury.healsAt,
              partLabel: BODY_PART_LABELS[injury.part],
              /** 还要几天长好，向上取整 */
              daysLeft:
                injury.healsAt === null ? 0 : Math.max(0, Math.ceil((injury.healsAt - now) / 1440)),
            },
          ]
        : [],
    ),
    scars: (health?.scars ?? []).map((s) => ({ ...s, partLabel: BODY_PART_LABELS[s.part] })),
    rumors: combat.rumors.map((r) => {
      const latest = r.hops[r.hops.length - 1];
      return {
        ...r,
        latest,
        driftLabels: (latest?.drifts ?? []).map((d) => DRIFT_LABELS[d]),
      };
    }),
    footage: combat.footage.map((f) => ({ ...f, holderLabel: HOLDER_LABELS[f.holder] })),
    last: combat.last,
  };
}
