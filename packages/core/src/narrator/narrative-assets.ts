import { containerHolderTag, parseContainerHolder } from "../shared/containers";
import { evidenceMatches } from "../shared/evidence";
import { ITEM_ART_IDS } from "../shared/item-art";
import { cyberwareCatalog } from "../systems/cyberware/apply";
import {
  itemCatalog,
  reconcileHeldWeapons,
  relocateVehiclePlaced,
  shopList,
  syncWeaponModCustody,
  withWorldObjects,
} from "../systems/inventory/apply";
import { ensureMerchant } from "../systems/inventory/merchants";
import {
  type InventoryState,
  type ItemDef,
  ItemDefSchema,
  type PlacedItem,
  WorldObjectSchema,
} from "../systems/inventory/schema";
import { NPC_GEAR_MAX } from "../systems/npc/schema";
import { TRIPS_KEPT } from "../systems/travel/schema";
import { vehicleCatalog } from "../systems/travel/vehicles";
import { catalogNameAliases, foldEntityAlias } from "./entity-aliases";
import { NarrativeChangeConflictError, type NarrativeDraft, requireState } from "./narrative-draft";

function custody(d: NarrativeDraft, ref: string, site?: string) {
  const position = site ? d.place(site) : null;
  if (ref === "player" || ref === "world" || ref === "consumed")
    return { holder: ref, location: position };
  const container = parseContainerHolder(ref);
  if (!container) {
    const actor = d.personOrPlayer(ref);
    if (actor === "player") return { holder: "player", location: position };
    const npc = d.person(actor);
    if (position && npc.location && position !== npc.location)
      throw new NarrativeChangeConflictError(`${ref} 与物品位置不一致`);
    return {
      holder: containerHolderTag("npc", npc.id),
      location: position ?? npc.location,
      placement: { kind: "npc", target: npc.id } as const,
    };
  }
  const { kind } = container;
  let { target } = container;
  let location: string | null;
  switch (kind) {
    case "vehicle": {
      target = d.resolve("vehicle", target);
      location = requireState(
        d.edit("travel").vehicles.find((row) => row.id === target),
        `车辆 ${target}`,
      ).location;
      break;
    }
    case "home":
      location = requireState(
        d.edit("safehouse").homes.find((row) => row.id === target),
        `住所 ${target}`,
      ).location;
      break;
    case "place":
      target = d.place(target);
      location = target;
      break;
  }
  if (position && location && position !== location)
    throw new NarrativeChangeConflictError(`${ref} 与物品位置不一致`);
  return {
    holder: containerHolderTag(kind, target),
    location: position ?? location,
    placement: { kind, target } as const,
  };
}

function resolveVehicleModel(raw: string, catalog: ReturnType<typeof vehicleCatalog>) {
  const direct = catalog.get(raw.trim());
  if (direct) return direct;
  const key = foldEntityAlias(raw);
  if (!key) return undefined;
  for (const def of catalog.values()) {
    if (foldEntityAlias(def.id) === key || foldEntityAlias(def.name) === key) return def;
  }
  const hits = [...catalog.values()].filter((def) =>
    [def.name, ...catalogNameAliases(def.name)].some((alias) => {
      const folded = foldEntityAlias(alias);
      return folded.length >= 2 && (key.includes(folded) || folded.includes(key));
    }),
  );
  return hits.length === 1 ? hits[0] : undefined;
}

function applyVehicles(d: NarrativeDraft) {
  for (const { id, value, evidence } of d.creates("vehicle")) {
    d.runSoft(`登记车辆 ${id}`, evidence, () => {
      const model = requireState(
        resolveVehicleModel(value.model, vehicleCatalog(d.data)),
        `车型 ${value.model}`,
      );
      d.edit("travel").vehicles.push({
        id,
        model: model.id,
        capacity: model.capacity,
        condition: value.condition ?? "intact",
        location: value.location ? d.place(value.location) : d.edit("world").location,
        stolen: value.stolen ?? false,
        abandoned: value.abandoned ?? false,
        since: d.time,
      });
    });
  }
  for (const { id, set, evidence } of d.updates("vehicle")) {
    d.runSoft(`车辆更新 ${id}`, evidence, () => {
      const vehicle = requireState(
        d.edit("travel").vehicles.find((row) => row.id === id),
        `车辆 ${id}`,
      );
      Object.assign(vehicle, set);
      if (set.location) {
        vehicle.location = d.place(set.location);
        relocateVehiclePlaced(d.edit("inventory"), id, vehicle.location);
        for (const part of Object.values(d.edit("cyberware").parts))
          if (part.holder === `vehicle:${id}`) part.location = vehicle.location;
      }
    });
  }
  for (const { value, evidence } of d.creates("trip")) {
    d.runSoft("出行记录", evidence, () => {
      const travel = d.edit("travel");
      const vehicle = value.vehicle ? d.resolve("vehicle", value.vehicle) : undefined;
      if (vehicle)
        requireState(
          travel.vehicles.find((row) => row.id === vehicle),
          `车辆 ${vehicle}`,
        );
      travel.trips.push({
        ...value,
        from: d.place(value.from),
        to: d.place(value.to),
        ...(vehicle ? { vehicle } : {}),
        at: d.time,
        encounter: null,
      });
      travel.trips = travel.trips.slice(-TRIPS_KEPT);
    });
  }
  for (const { id, value, evidence } of d.creates("part")) {
    d.runSoft(`义体零件 ${id}`, evidence, () => {
      const model = d.resolve("cyberware", value.model);
      requireState(cyberwareCatalog(d.data).get(model), `义体型号 ${value.model}`);
      const { holder, location } = custody(d, value.holder, value.location);
      d.edit("cyberware").parts[id] = {
        id,
        model,
        condition: value.condition ?? "intact",
        holder,
        location,
        source: evidence?.[0] ?? "正文",
        at: d.time,
      };
    });
  }
  for (const { id, set, evidence } of d.updates("part")) {
    d.runSoft(`义体零件更新 ${id}`, evidence, () => {
      const part = requireState(d.edit("cyberware").parts[id], `义体零件 ${id}`);
      if (set.holder) {
        const { holder, location } = custody(d, set.holder, set.location);
        part.holder = holder;
        part.location = location;
      } else if (set.location) part.location = d.place(set.location);
      if (set.condition) part.condition = set.condition;
    });
  }
}

export function carried(state: InventoryState) {
  const total = new Map(Object.entries(state.backpack));
  for (const id of [...Object.values(state.clothing), state.healing?.id, state.grenade?.id]) {
    if (id) total.set(id, (total.get(id) ?? 0) + 1);
  }
  return total;
}

function hasAbilityEvidence(d: NarrativeDraft, id: string, ability: string) {
  const { narrative } = d;
  if (!narrative || !evidenceMatches(narrative, ability)) return false;
  // 分组后会合并同一物件的引文，不能借用另一条转交或余量更新的证据。
  return d.changes.updates.some(
    ({ target, set, evidence }) =>
      target.kind === "item" &&
      set &&
      "ability" in set &&
      set.ability === ability &&
      d.resolve("item", target.id) === id &&
      evidence?.some(
        (quote) => evidenceMatches(narrative, quote) && evidenceMatches(quote, ability),
      ),
  );
}

function applyObjects(d: NarrativeDraft, inv: InventoryState, total: Map<string, number>) {
  const moved = new Map<string, number>();
  function transfer(id: string, ref: string, site?: string, isNew = false) {
    const obj = requireState(inv.objects[id], id);
    if (obj.holder === "consumed" && ref !== "consumed")
      throw new NarrativeChangeConflictError(`物件 ${id} 已消耗，不能作为同一件重新取得`);
    const { holder, location, placement } = custody(d, ref, site);
    const previous = isNew ? undefined : obj.holder;
    if (previous && previous !== holder) {
      const prevNpc = d.edit("npc").npcs[previous];
      if (prevNpc?.body?.gear.includes(id)) {
        prevNpc.body.gear = prevNpc.body.gear.filter((item) => item !== id);
      }
    }
    if (placement?.kind === "npc") {
      const ownerNpc = d.person(placement.target);
      const npcBody = ownerNpc.body ?? { gear: [], cyberware: [] };
      if (!npcBody.gear.includes(id)) {
        if (npcBody.gear.length >= NPC_GEAR_MAX) {
          throw new NarrativeChangeConflictError(
            `${ownerNpc.name} 随身装备已达上限（${NPC_GEAR_MAX} 件），无法再接手 ${id}`,
          );
        }
        npcBody.gear.push(id);
      }
      ownerNpc.body = npcBody;
    }
    inv.placed = inv.placed.filter((row) => row.item !== id);
    if (placement) inv.placed.push({ ...placement, item: id, count: 1, location, since: d.time });
    obj.holder = holder;
    obj.location = location;
    obj.changedAt = d.time;
    const quantity = holder === "player" ? 1 : 0;
    total.set(id, quantity);
    moved.set(id, quantity);
    syncWeaponModCustody(inv, id, d.time, obj.lastChange);
  }
  for (const { id, value, evidence } of d.creates("item")) {
    d.runSoft(`独立物品 ${id}`, evidence, () => {
      if (inv.objects[id]) {
        d.notes.push(`物品 ${id} 已登记，已转为更新其流向`);
        transfer(id, value.holder, value.location, false);
        return;
      }
      const origin = value.origin ?? evidence?.[0]?.slice(0, 240) ?? "正文";
      const definition = { id, kind: "misc", ...value.definition };
      if (definition.art && !ITEM_ART_IDS.some((art) => art === definition.art))
        definition.art = "notify.inventory";
      const item = ItemDefSchema.parse(definition);
      inv.objects[id] = WorldObjectSchema.parse({
        definition: item,
        origin,
        holder: "world",
        location: null,
        changedAt: d.time,
        lastChange: origin,
        remaining: value.remaining ?? null,
      });
      transfer(id, value.holder, value.location, true);
    });
  }
  for (const { id, set, evidence } of d.updates(
    "item",
    (id) => inv.objects[id]?.remaining ?? undefined,
  )) {
    d.runSoft(`独立物品更新 ${id}`, evidence, () => {
      const obj = requireState(inv.objects[id], `独立物品 ${id}`);
      if (
        set.ability &&
        set.ability !== obj.definition.ability &&
        !hasAbilityEvidence(d, id, set.ability)
      )
        throw new NarrativeChangeConflictError(
          `物品「${obj.definition.name}」能力变更缺少包含新能力的定稿引文`,
        );
      obj.changedAt = d.time;
      obj.lastChange = evidence[0]?.slice(0, 240) ?? "正文";
      if (set.holder) transfer(id, set.holder, set.location);
      else if (set.location) {
        obj.location = custody(d, obj.holder, set.location).location;
        for (const row of inv.placed) if (row.item === id) row.location = obj.location;
        syncWeaponModCustody(inv, id, d.time, obj.lastChange);
      }
      if (set.remaining !== undefined) {
        if (obj.definition.charges !== undefined && set.remaining > obj.definition.charges)
          throw new NarrativeChangeConflictError(`物品 ${id} 的剩余用量超过完整数量`);
        obj.remaining = set.remaining;
        for (const slot of [inv.healing, inv.grenade])
          if (slot?.id === id) slot.charges = set.remaining;
      }
      if (set.ability) obj.definition.ability = set.ability;
    });
  }
  const original = carried(d.original("inventory"));
  const catalog = itemCatalog(
    withWorldObjects(d.data.items ? d.data : { ...d.data, items: [] }, inv.objects),
  );
  for (const { id, set } of d.updates("holding", (id) => original.get(id) ?? 0)) {
    if (!original.has(id) && !catalog.has(id))
      throw new NarrativeChangeConflictError(`无法定位物品 ${id}，新增物品需登记名称与去向`);
    const quantity = requireState(set.quantity, "随身总数");
    if (inv.objects[id]) {
      if (quantity > 1 || (moved.has(id) && moved.get(id) !== quantity))
        throw new NarrativeChangeConflictError(`独立物品 ${id} 的持有状态冲突`);
      if (!moved.has(id) && (original.get(id) ?? 0) !== quantity)
        transfer(id, quantity ? "player" : "consumed");
    }
    total.set(id, quantity);
  }
  return catalog;
}

function applySlots(
  d: NarrativeDraft,
  inv: InventoryState,
  total: Map<string, number>,
  catalog: ReadonlyMap<string, ItemDef>,
) {
  const [row] = d.updates("equipment", () => inv.parts);
  const set = row?.set;
  if (set?.parts !== undefined) inv.parts = set.parts;
  for (const slot of set?.removeClothing ?? []) delete inv.clothing[slot];
  for (const { slot, item } of set?.clothing ?? []) {
    const id = d.resolve("item", item);
    if (
      catalog.get(id)?.clothingSlot !== slot ||
      set?.removeClothing?.includes(slot) ||
      set?.clothing?.some((entry) => entry.slot === slot && entry.item !== item)
    )
      throw new NarrativeChangeConflictError(`穿戴位置 ${slot} 与 ${id} 冲突`);
    inv.clothing[slot] = id;
  }
  for (const slot of set?.clearQuick ?? []) inv[slot] = null;
  for (const slot of ["healing", "grenade"] as const) {
    const ref = set?.[slot];
    if (ref) {
      const id = d.resolve("item", ref);
      const def = requireState(catalog.get(id), id);
      if (def.kind !== slot || !def.charges || set?.clearQuick?.includes(slot))
        throw new NarrativeChangeConflictError(`快捷栏 ${slot} 与 ${id} 冲突`);
      if (inv[slot]?.id !== id)
        inv[slot] = { id, charges: inv.objects[id]?.remaining ?? def.charges, max: def.charges };
    }
  }
  function reserve(id: string, explicit: boolean) {
    const available = total.get(id) ?? 0;
    if (!available && explicit) throw new NarrativeChangeConflictError(`无法装备未持有物品 ${id}`);
    if (available) total.set(id, available - 1);
    return available > 0;
  }
  for (const slot of Object.keys(inv.clothing) as (keyof typeof inv.clothing)[]) {
    const id = inv.clothing[slot];
    if (id && !reserve(id, !!set?.clothing?.some((row) => row.slot === slot)))
      delete inv.clothing[slot];
  }
  for (const slot of ["healing", "grenade"] as const) {
    const entry = inv[slot];
    if (entry && !reserve(entry.id, !!set?.[slot])) inv[slot] = null;
  }
  for (const [id, count] of total) {
    if (count) inv.backpack[id] = count;
    else delete inv.backpack[id];
  }
  if (set?.heldWeapons) inv.heldWeapons = set.heldWeapons.map((ref) => d.resolve("item", ref));
  reconcileHeldWeapons(inv, catalog);
  if (set?.heldWeapons && inv.heldWeapons?.length !== set.heldWeapons.length)
    throw new NarrativeChangeConflictError("持用物与实际随身物品不一致");
}

function applyStock(d: NarrativeDraft, inv: InventoryState, catalog: ReadonlyMap<string, ItemDef>) {
  function merchant(id: string) {
    const saved = inv.merchants[id];
    if (saved) return saved;
    const shop = requireState(
      shopList(d.data).find((row) => row.id === id),
      `商店 ${id}`,
    );
    return ensureMerchant(inv, shop, catalog, d.time);
  }
  function placement(id: string, ref?: string) {
    const { placement } = custody(d, requireState(ref, "留置目标"));
    const { kind, target } = requireState(placement, "留置容器");
    return inv.placed.find((row) => row.item === id && row.kind === kind && row.target === target);
  }
  for (const { id, set, evidence } of d.updates("placement", (id, _, fields) => {
    try {
      return placement(id, fields.holder)?.count ?? 0;
    } catch {
      return undefined;
    }
  })) {
    d.runSoft(`留置物品 ${id}`, evidence, () => {
      requireState(catalog.get(id), id);
      if (inv.objects[id])
        throw new NarrativeChangeConflictError(`独立物品 ${id} 应直接更新保管者`);
      const current = placement(id, set.holder);
      const count = requireState(set.quantity ?? current?.count, "留置数量");
      if (current) {
        if (!count) inv.placed = inv.placed.filter((row) => row !== current);
        else {
          current.count = count;
          if (set.note) current.note = set.note;
        }
      } else if (count) {
        const { placement, location } = custody(d, requireState(set.holder, "留置目标"));
        const item: PlacedItem = {
          ...requireState(placement, "留置容器"),
          item: id,
          count,
          location,
          since: d.time,
          ...(set.note ? { note: set.note } : {}),
        };
        inv.placed.push(item);
      }
    });
  }
  for (const { id, set, evidence } of d.updates("shopStock", (id, _, fields) => {
    try {
      return merchant(id).stock[requireState(fields.item, "商品")];
    } catch {
      return undefined;
    }
  })) {
    d.runSoft(`商店库存 ${id}`, evidence, () => {
      const item = requireState(set.item, "商品");
      const { stock } = merchant(id);
      requireState(catalog.get(item), item);
      stock[item] = requireState(set.quantity, "商品数量");
    });
  }
}

export function applyAssets(d: NarrativeDraft) {
  applyVehicles(d);
  const inventoryKinds = new Set(["item", "holding", "equipment", "placement", "shopStock"]);
  if (
    d.changes.creates.some((row) => row.kind === "item") ||
    d.changes.updates.some((row) => inventoryKinds.has(row.target.kind)) ||
    d.changes.removals.some((row) => row.target.kind === "holding")
  ) {
    const inv = d.edit("inventory");
    const total = carried(inv);
    const catalog = applyObjects(d, inv, total);
    applySlots(d, inv, total, catalog);
    applyStock(d, inv, catalog);
  }
  const owners = [...d.creates("npc")].map((row) => row.id);
  for (const row of d.changes.updates) {
    if (row.target.kind === "npc" && row.set && "gear" in row.set)
      owners.push(d.resolve("npc", row.target.id));
  }
  for (const owner of owners) {
    const { objects } = d.edit("inventory");
    const person = d.person(owner);
    if (!person.body?.gear.length) continue;
    const filtered: string[] = [];
    for (const item of person.body.gear) {
      if (objects[item] && objects[item]?.holder !== owner) {
        d.notes.push(`人物 ${owner} 的装备 ${item} 与实际保管者不一致，已按物品保管者为准修正`);
        continue;
      }
      filtered.push(item);
    }
    person.body.gear = filtered;
  }
  for (const { target, evidence } of d.changes.removals) {
    if (target.kind === "part") {
      d.runSoft(`移除义体零件 ${target.id}`, evidence, () => {
        const parts = d.edit("cyberware").parts;
        const id = d.resolve("part", target.id);
        requireState(parts[id], `义体零件 ${id}`);
        delete parts[id];
      });
    }
    if (target.kind === "vehicle") {
      d.runSoft(`移除车辆 ${target.id}`, evidence, () => {
        const id = d.resolve("vehicle", target.id);
        const { vehicles } = d.edit("travel");
        const index = vehicles.findIndex((row) => row.id === id);
        if (index < 0) throw new NarrativeChangeConflictError(`找不到车辆 ${id}`);
        if (
          d
            .edit("inventory")
            .placed.some((entry) => entry.kind === "vehicle" && entry.target === id) ||
          Object.values(d.edit("cyberware").parts).some((part) => part.holder === `vehicle:${id}`)
        )
          throw new NarrativeChangeConflictError(`移除车辆 ${id} 需交代车内物品去向`);
        vehicles.splice(index, 1);
      });
    }
  }
}
