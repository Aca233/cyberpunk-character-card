import { querySnapshot } from "../kernel/query";
import { containerHolderTag, parseContainerHolder } from "../shared/containers";
import { evidenceMatches } from "../shared/evidence";
import { ITEM_ART_IDS } from "../shared/item-art";
import { cyberwareCatalog } from "../systems/cyberware/apply";
import { treatInjury } from "../systems/health/apply";
import { INJURY_HEAL_MINUTES } from "../systems/health/injuries";
import {
  applyItem,
  applyMod,
  autoQuick,
  itemCatalog,
  reconcileHeldWeapons,
  relocateVehiclePlaced,
  shopList,
  spend,
  syncWeaponModCustody,
  withWorldObjects,
} from "../systems/inventory/apply";
import { applyGunsmith } from "../systems/inventory/gunsmith";
import { applyShopBusiness, ensureMerchant } from "../systems/inventory/merchants";
import {
  evaluateFieldAidUse,
  type InventoryState,
  type ItemDef,
  ItemDefSchema,
  type PlacedItem,
  WorldObjectSchema,
} from "../systems/inventory/schema";
import { applyShopOrder } from "../systems/inventory/supply";
import { isNpcOnStage } from "../systems/npc/presence";
import { NPC_GEAR_MAX } from "../systems/npc/schema";
import { TRIPS_KEPT } from "../systems/travel/schema";
import { vehicleCatalog } from "../systems/travel/vehicles";
import { applyWorldDrug, applyWorldRest } from "../systems/world/apply";
import type { WorldDrug, WorldRest } from "../systems/world/schema";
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
      holder: npc.id,
      location: position ?? npc.location,
      npcOwner: npc.id,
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
      if (part.holder === "installed" || part.instanceId)
        throw new NarrativeChangeConflictError(`已安装的义体零件 ${id} 不能通过拆件清单改写`);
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
  const explicit = new Set<string>();
  function transfer(id: string, ref: string, site?: string, isNew = false) {
    const obj = requireState(inv.objects[id], id);
    if (obj.holder === "consumed" && ref !== "consumed")
      throw new NarrativeChangeConflictError(`物件 ${id} 已消耗，不能作为同一件重新取得`);
    const { holder, location, placement, npcOwner } = custody(d, ref, site);
    const previous = isNew ? undefined : obj.holder;
    if (previous && previous !== holder) {
      const prevNpc = d.edit("npc").npcs[previous];
      if (prevNpc?.body?.gear.includes(id)) {
        prevNpc.body.gear = prevNpc.body.gear.filter((item) => item !== id);
      }
    }
    if (npcOwner) {
      const ownerNpc = d.person(npcOwner);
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
    explicit.add(id);
    const quantity = requireState(set.quantity, "随身总数");
    const looted = d.lootQuantities.get(id);
    if (looted) {
      if (quantity !== (original.get(id) ?? 0) + looted)
        throw new NarrativeChangeConflictError(`战利品 ${id} 取得数量与随身账不符`);
      continue;
    }
    if (inv.objects[id]) {
      if (quantity > 1 || (moved.has(id) && moved.get(id) !== quantity))
        throw new NarrativeChangeConflictError(`独立物品 ${id} 的持有状态冲突`);
      if (!moved.has(id) && (original.get(id) ?? 0) !== quantity)
        transfer(id, quantity ? "player" : "consumed");
    }
    total.set(id, quantity);
  }
  for (const id of d.lootQuantities.keys()) {
    if (!explicit.has(id))
      throw new NarrativeChangeConflictError(`战利品 ${id} 缺少 items.holdings 取得记录`);
  }
  return { catalog, explicit };
}

function applySlots(
  d: NarrativeDraft,
  inv: InventoryState,
  total: Map<string, number>,
  catalog: ReadonlyMap<string, ItemDef>,
) {
  const [row] = d.updates("equipment");
  const set = row?.set;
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
  const beforeCarried = carried(d.original("inventory"));
  const beforeQuickhacks = new Set(d.original("inventory").claimedQuickhacks);
  const ownedHacks = new Set([
    ...beforeQuickhacks,
    ...d.original("hacking").programs,
    ...d.original("hacking").ownedPrograms,
  ]);
  for (const [id, count] of Object.entries(inv.backpack)) {
    const added = count - (beforeCarried.get(id) ?? 0);
    if (added <= 0) continue;
    const def = catalog.get(id) ?? inv.objects[id]?.definition;
    if (!def) continue;
    // 1) 快速破解芯片购入/取得后直接收录进芯片库，不占普通背包格
    if (def.quickhackId && !ownedHacks.has(def.quickhackId)) {
      if (!inv.claimedQuickhacks.includes(def.quickhackId)) {
        inv.claimedQuickhacks.push(def.quickhackId);
      }
      ownedHacks.add(def.quickhackId);
      if (count <= 1) delete inv.backpack[id];
      else inv.backpack[id] = count - 1;
      d.notes.push(`收录快速破解芯片「${def.name}」至接入仓芯片库`);
      continue;
    }
    // 2) 新增治疗品或手雷且对应快捷栏为空时自动入栏（显式 clearQuick 时除外）
    if (
      (def.kind === "healing" || def.kind === "grenade") &&
      !set?.clearQuick?.includes(def.kind)
    ) {
      autoQuick(inv, def);
    }
  }

  const refreshCatalog = () =>
    itemCatalog(withWorldObjects(d.data.items ? d.data : { ...d.data, items: [] }, inv.objects));

  // 3) 按次拆封消耗快捷栏/随身补给（复用 spend + materializeSupply）
  for (const op of set?.supplyUses ?? []) {
    const curCatalog = refreshCatalog();
    if (op.item) {
      const targetId = d.resolve("item", op.item);
      if (inv[op.slot]?.id !== targetId) {
        const equipped = applyItem(
          inv,
          { type: "item", action: "equip", id: targetId, reason: "正文拆用补给" },
          curCatalog,
          d.time,
          d.current("world").location,
          d.current("npc").npcs,
        );
        if (!equipped.ok) throw new NarrativeChangeConflictError(equipped.reason);
      }
    }
    const uses = op.uses ?? 1;
    for (let i = 0; i < uses; i += 1) {
      const res = spend(inv, op.slot, refreshCatalog(), undefined, d.time);
      if (!res.ok) throw new NarrativeChangeConflictError(res.reason);
      if (res.notes) d.notes.push(...res.notes);
    }
  }

  // 4) 常规消耗品与现场急救品（复用 applyConsumableEffect + world.rest/world.drug/health.treat）
  for (const op of set?.consumptions ?? []) {
    const itemId = d.resolve("item", op.item);
    const curCatalog = refreshCatalog();
    const def = inv.objects[itemId]?.definition ?? curCatalog.get(itemId);
    if (!def) throw new NarrativeChangeConflictError(`未登记消耗品 ${op.item}`);
    const times = op.count ?? 1;
    for (let i = 0; i < times; i += 1) {
      if (def.kind !== "consumable" && def.kind !== "misc")
        throw new NarrativeChangeConflictError(`${def.name} 不是一次性物品`);
      const effect = def.consumableEffect;
      if (op.targetNpc && effect?.type !== "field-aid")
        throw new NarrativeChangeConflictError("此消耗品不支持同伴使用");
      if (effect?.type === "field-aid") {
        const health = d.edit("health");
        if (health.condition !== "up")
          throw new NarrativeChangeConflictError("当前伤势过重，无法包扎");
        const npc = op.targetNpc ? d.person(op.targetNpc) : undefined;
        if (npc) {
          if (!effect.allowCompanion)
            throw new NarrativeChangeConflictError(`${def.name}不支持替同伴使用`);
          if (!npc.alive || !isNpcOnStage(npc, d.current("world")))
            throw new NarrativeChangeConflictError(`${npc.name}不在现场或已经死亡，无法包扎`);
        }
        const target = npc ? requireState(npc.vitals, `${npc.name}的伤情`) : health;
        const candidates = target.injuries.filter(
          (row) => row.healsAt === null || row.healsAt > d.time,
        );
        const check = evaluateFieldAidUse(
          {
            condition: target.condition,
            injuries: candidates.map((row) => ({
              ...row,
              treated: row.treated && !d.justTreated.has(row),
            })),
          },
          effect,
          npc?.name,
        );
        if (!check.ok) throw new NarrativeChangeConflictError(check.reason);
        const wound = requireState(candidates[check.injuryIndex], "急救目标伤口");
        d.justTreated.delete(wound);
        if (npc) {
          wound.treated = true;
          wound.healsAt ??= d.time + INJURY_HEAL_MINUTES[wound.tier];
          d.notes.push(`用${def.name}替${npc.name}处理伤口`);
        } else {
          const result = treatInjury(health, wound.id, d.time);
          if (!result.ok) throw new NarrativeChangeConflictError(result.reason);
          if (result.notes) d.notes.push(...result.notes);
        }
      }
      const before = inv.backpack[itemId] ?? 0;
      const res = applyItem(
        inv,
        { type: "item", action: "use", id: itemId, reason: "正文使用物品" },
        curCatalog,
        d.time,
        d.current("world").location,
        d.current("npc").npcs,
      );
      if (!res.ok) throw new NarrativeChangeConflictError(res.reason);
      if (res.notes) d.notes.push(...res.notes);
      for (const emitted of res.emit ?? []) {
        if (emitted.type === "world.rest") {
          const restRes = applyWorldRest(d.edit("world"), emitted as WorldRest, d.time);
          if (restRes.ok && restRes.notes) d.notes.push(...restRes.notes);
        } else if (emitted.type === "world.drug") {
          const drugRes = applyWorldDrug(d.edit("world"), emitted as WorldDrug, d.time);
          if (drugRes.ok && drugRes.notes) d.notes.push(...drugRes.notes);
        }
      }
      const debit = before - (inv.backpack[itemId] ?? 0);
      if (debit) d.consumed.set(itemId, (d.consumed.get(itemId) ?? 0) + debit);
    }
  }

  // 5) 随身常规改装件装卸（复用 applyMod）
  for (const op of set?.weaponMods ?? []) {
    const weaponId = d.resolve("item", op.weapon);
    const modId = d.resolve("item", op.mod);
    const res = applyMod(inv, op.action, weaponId, modId, refreshCatalog(), d.time);
    if (!res.ok) throw new NarrativeChangeConflictError(res.reason);
    if (res.notes) d.notes.push(...res.notes);
  }

  // 6) 枪匠工坊定制服务（复用 applyGunsmith；现金已由 cash 域核销，不重复扣款）
  for (const op of set?.gunsmith ?? []) {
    const weaponId = d.resolve("item", op.weapon);
    const modId = op.mod ? d.resolve("item", op.mod) : undefined;
    const replaceId = op.replace ? d.resolve("item", op.replace) : undefined;
    const snap = querySnapshot(d.time, {
      inventory: inv,
      economy: d.original("economy"),
      world: d.current("world"),
      npc: d.current("npc"),
      factions: d.current("factions"),
      commerce: d.current("commerce"),
      logistics: d.current("logistics"),
    });
    const res = applyGunsmith(
      inv,
      {
        type: "gunsmith",
        shop: op.shop,
        action: op.action,
        weapon: weaponId,
        ...(modId ? { mod: modId } : {}),
        ...(op.slot ? { slot: op.slot } : {}),
        ...(op.source ? { source: op.source } : {}),
        ...(replaceId ? { replace: replaceId } : {}),
        ...(op.lock !== undefined ? { lock: op.lock } : {}),
        ...(op.conversion ? { conversion: op.conversion } : {}),
        reason: "定稿枪匠改装",
      },
      snap,
      d.data,
      { inCombat: Boolean(d.original("combat").active) },
    );
    if (!res.ok) throw new NarrativeChangeConflictError(res.reason);
    if (res.notes) d.notes.push(...res.notes);
    for (const fee of res.emit ?? []) {
      if (fee.type === "money" && typeof fee.delta === "number" && fee.delta < 0)
        d.smithFees.push({ shop: op.shop, amount: -fee.delta });
    }
  }

  // 7) 商铺经营变更与玩家订货（复用 applyShopBusiness / applyShopOrder）
  for (const op of set?.merchantOps ?? []) {
    const evText = row?.evidence?.[0] ?? op.reason ?? "定稿经营变更";
    const ctx = {
      now: d.time,
      data: withWorldObjects(d.data, inv.objects),
      rng: { roll: () => 1 },
      facts: {
        narrative: d.narrative ?? evText,
        tradeNarrative: d.narrative ?? evText,
        inCombat: Boolean(d.original("combat").active),
      },
      read: <T>(domainId: string) => d.current(domainId as never) as T,
    };
    if (op.kind === "business") {
      if (op.action !== "open" && op.action !== "close" && op.action !== "staff") {
        throw new NarrativeChangeConflictError(`无效的商店经营动作：${op.action}`);
      }
      const res = applyShopBusiness(
        inv,
        {
          type: "shopBusiness",
          shop: op.shop,
          action: op.action,
          ...(op.keeperNpc ? { keeperNpc: d.resolve("npc", op.keeperNpc) } : {}),
          ...(op.serviceNpcs
            ? { serviceNpcs: op.serviceNpcs.map((ref) => d.resolve("npc", ref)) }
            : {}),
          reason: op.reason ?? evText,
          evidence: evText,
          ...(op.sourceEvent ? { sourceEvent: op.sourceEvent } : {}),
        },
        ctx,
      );
      if (!res.ok) throw new NarrativeChangeConflictError(res.reason);
      if (res.notes) d.notes.push(...res.notes);
    } else {
      if (op.action !== "place" && op.action !== "cancel") {
        throw new NarrativeChangeConflictError(`无效的商店订货动作：${op.action}`);
      }
      const orderId = op.orderId ?? `order:${op.shop}:${d.time}`;
      const res = applyShopOrder(
        inv,
        {
          type: "shopOrder",
          action: op.action,
          id: orderId,
          shop: op.shop,
          ...(op.item ? { item: d.resolve("item", op.item) } : {}),
          ...(op.quantity !== undefined ? { quantity: op.quantity } : {}),
          evidence: evText,
        },
        ctx,
      );
      if (!res.ok) throw new NarrativeChangeConflictError(res.reason);
      if (res.notes) d.notes.push(...res.notes);
    }
  }

  const finalCatalog = refreshCatalog();
  if (set?.heldWeapons) inv.heldWeapons = set.heldWeapons.map((ref) => d.resolve("item", ref));
  reconcileHeldWeapons(inv, finalCatalog);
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
      const delta = count - (current?.count ?? 0);
      d.placementTransfers.set(id, (d.placementTransfers.get(id) ?? 0) + delta);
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
    d.lootQuantities.size > 0 ||
    d.changes.creates.some((row) => row.kind === "item") ||
    d.changes.updates.some((row) => inventoryKinds.has(row.target.kind)) ||
    d.changes.removals.some((row) => row.target.kind === "holding")
  ) {
    const inv = d.edit("inventory");
    const total = carried(inv);
    const { catalog, explicit } = applyObjects(d, inv, total);
    applyStock(d, inv, catalog);
    // 容器间挪动物品不构成对外交付。没另填随身终值时从另一端自动配平。
    for (const [id, placed] of d.placementTransfers) {
      if (explicit.has(id)) continue;
      const rest = (total.get(id) ?? 0) - placed;
      if (rest < 0) throw new NarrativeChangeConflictError(`没有足够的 ${id} 可以留置`);
      total.set(id, rest);
    }
    applySlots(d, inv, total, catalog);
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
        const part = requireState(parts[id], `义体零件 ${id}`);
        if (part.holder === "installed" || part.instanceId)
          throw new NarrativeChangeConflictError(`已安装的义体零件 ${id} 不能通过拆件清单移除`);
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
