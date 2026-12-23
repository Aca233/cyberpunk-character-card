import { isDeepStrictEqual } from "node:util";
import {
  type cyberwareRules,
  type ExtractShape,
  type economyRules,
  type hackingRules,
  type healthRules,
  type heatRules,
  type humanityRules,
  type inventoryRules,
  type npcRules,
  stateOf,
  type WorldState,
} from "@cp/core";
import type { Change } from "./case";

function inventory(world: WorldState) {
  const state = stateOf<inventoryRules.InventoryState>(world, "inventory");
  const { heldWeapons, clothing, healing, grenade } = state;
  const counts = new Map(Object.entries(state.backpack));
  for (const id of [...Object.values(clothing), healing?.id, grenade?.id]) {
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return {
    counts,
    objects: state.objects,
    slots: { heldWeapons, clothing, healing: healing?.id, grenade: grenade?.id },
  };
}

function gain(keys: Set<Change>, id: string) {
  keys.add("inventory.gain");
  keys.add(`inventory.gain:${id}`);
}

function cash(keys: Set<Change>, delta: number) {
  if (!delta) return;
  keys.add("cash.changed");
  keys.add(`cash.delta:${delta}`);
}

const balance = (world: WorldState) => stateOf<economyRules.EconomyState>(world, "economy").eddies;

/** 只读第一份回复的归一化提议，不能拿修复后的结果或最终状态替首次抽取过关。 */
export function proposedChanges(before: WorldState, changes: ExtractShape["narrativeChanges"]) {
  const keys = new Set<Change>();
  const { counts, objects } = inventory(before);
  let amount = 0;
  for (const row of changes.updates) {
    const { kind, id } = row.target;
    const set = row.set ?? {};
    const delta = "delta" in row && typeof row.delta === "object" ? row.delta : undefined;
    if (kind === "economy") {
      if (delta && "eddies" in delta && typeof delta.eddies === "number") amount += delta.eddies;
      if ("eddies" in set && typeof set.eddies === "number") amount += set.eddies - balance(before);
    }
    if (
      kind === "holding" &&
      ((delta && "quantity" in delta && typeof delta.quantity === "number" && delta.quantity > 0) ||
        ("quantity" in set &&
          typeof set.quantity === "number" &&
          set.quantity > (counts.get(id) ?? 0)))
    )
      gain(keys, id);
    if (
      kind === "item" &&
      "holder" in set &&
      set.holder === "player" &&
      objects[id]?.holder !== "player"
    )
      gain(keys, id);
    if (kind === "equipment") keys.add("inventory.equip");
    if (kind === "heat") keys.add("heat.event");
    if (kind === "combat" || kind === "foe") keys.add("combat");
    if (kind === "health" && "condition" in set && set.condition === "dead")
      keys.add("player.death");
    if (
      kind === "npc" &&
      (("alive" in set && set.alive === false) || ("condition" in set && set.condition !== "up"))
    )
      keys.add("npc.harm");
    if (kind === "cyberware" && "installed" in set && set.installed === true)
      keys.add("cyberware.install");
    if (kind === "hacking" && ("breaches" in set || "footholds" in set || "effects" in set))
      keys.add("hacking.success");
  }
  cash(keys, amount);
  for (const row of changes.creates) {
    if (row.kind === "item" && row.value.holder === "player") gain(keys, `new:${row.localId}`);
    if (row.kind === "injury")
      keys.add(row.value.owner && row.value.owner !== "player" ? "npc.harm" : "player.injury");
    if (row.kind === "symptom" && (!row.value.owner || row.value.owner === "player"))
      keys.add("player.symptom");
    if (row.kind === "foe") keys.add("combat");
  }
  return keys;
}

/** 已应用只认世界差量，不把 narrative.update 的同值写入或 NPC 的伤势当成玩家变化。 */
export function appliedChanges(before: WorldState, after: WorldState) {
  const keys = new Set<Change>();
  cash(keys, balance(after) - balance(before));
  const previous = inventory(before);
  const current = inventory(after);
  for (const [id, count] of current.counts)
    if (count > (previous.counts.get(id) ?? 0)) gain(keys, id);
  if (!isDeepStrictEqual(previous.slots, current.slots)) keys.add("inventory.equip");
  const health = stateOf<healthRules.HealthState>(after, "health");
  const oldHealth = stateOf<healthRules.HealthState>(before, "health");
  if (health.injuries.some((row) => !oldHealth.injuries.some((old) => old.id === row.id)))
    keys.add("player.injury");
  if (health.condition === "dead" && oldHealth.condition !== "dead") keys.add("player.death");
  const symptoms = (world: WorldState) =>
    stateOf<humanityRules.HumanityState>(world, "humanity").symptoms;
  const was = symptoms(before);
  if (symptoms(after).some((row) => !was.some((old) => isDeepStrictEqual(old, row))))
    keys.add("player.symptom");
  const installed = (world: WorldState) =>
    stateOf<cyberwareRules.CyberwareState>(world, "cyberware").installed;
  const original = installed(before);
  if (
    installed(after).some(
      (item) => !original.some((old) => old.id === item.id && old.armSide === item.armSide),
    )
  )
    keys.add("cyberware.install");
  const oldNpcs = stateOf<npcRules.NpcState>(before, "npc").npcs;
  for (const npc of Object.values(stateOf<npcRules.NpcState>(after, "npc").npcs)) {
    const old = oldNpcs[npc.id];
    if (
      (old?.alive && !npc.alive) ||
      (npc.vitals?.injuries.length ?? 0) > (old?.vitals?.injuries.length ?? 0) ||
      (npc.vitals &&
        npc.vitals.condition !== "up" &&
        npc.vitals.condition !== old?.vitals?.condition)
    )
      keys.add("npc.harm");
  }
  if (!isDeepStrictEqual(stateOf(before, "combat"), stateOf(after, "combat"))) keys.add("combat");
  const oldHeat = stateOf<heatRules.HeatState>(before, "heat");
  const heat = stateOf<heatRules.HeatState>(after, "heat");
  if (
    heat.stars > oldHeat.stars ||
    !isDeepStrictEqual(heat.recent, oldHeat.recent) ||
    !isDeepStrictEqual(heat.warrants, oldHeat.warrants) ||
    !isDeepStrictEqual(heat.bounties, oldHeat.bounties)
  )
    keys.add("heat.event");
  const oldHacks = stateOf<hackingRules.HackingState>(before, "hacking");
  const hacks = stateOf<hackingRules.HackingState>(after, "hacking");
  for (const key of ["breachedNetworks", "breachedTargets", "activeEffects"] as const) {
    if (hacks[key].some((entry) => !oldHacks[key].some((old) => isDeepStrictEqual(entry, old))))
      keys.add("hacking.success");
  }
  return keys;
}
