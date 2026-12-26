import type { Draft } from "immer";
import type { ApplyOutcome } from "../../kernel/system";
import {
  parseContainerHolder,
  physicalTransferIssue,
  containerHolderTag as placedHolderTag,
} from "../../shared/containers";
import type { Rarity } from "../economy";
import type { NpcState } from "../npc";
import {
  availableQuickSupply,
  CLOTHING_SLOT_LABELS,
  type ClothingSlot,
  ClothingSlotSchema,
  canAttachMod,
  carriedHeldWeaponIds,
  defaultWeaponSlots,
  type InventoryInternal,
  type InventoryState,
  ItemCatalogSchema,
  type ItemCommand,
  type ItemDef,
  ItemDefSchema,
  type ItemKind,
  MOD_SLOT_LABELS,
  type ModSlot,
  OUTFIT_PRESET_MAX,
  type PlacedKind,
  type QuickSlotName,
  SELL_RATE,
  type Shop,
  ShopListSchema,
  type WeaponHoldCommand,
  type WeaponInstanceState,
  weaponHands,
} from "./schema";

type Inventory = Draft<InventoryState>;

export { placedHolderTag };

const ok = (...notes: string[]): ApplyOutcome => ({ ok: true, notes });
const fail = (reason: string): ApplyOutcome => ({ ok: false, reason });

/** 独立配件装在宿主上时不是另一件可单独领取、留置或交易的实物。 */
export function mountedWeaponOf(draft: InventoryState, modId: string): string | undefined {
  return Object.entries(draft.objects).find(([, object]) =>
    Object.values(object.weaponState?.mods ?? {}).includes(modId),
  )?.[0];
}

/** 配件依附武器实体转移归属，不另生成背包/留置数量；拆卸后再恢复独立持有。 */
export function syncWeaponModCustody(
  draft: Inventory,
  weaponId: string,
  now: number,
  reason: string,
): void {
  const weapon = draft.objects[weaponId];
  if (!weapon?.weaponState) return;
  for (const modId of Object.values(weapon.weaponState.mods)) {
    if (modId === undefined) continue;
    const mod = draft.objects[modId];
    if (!mod) continue;
    mod.holder = weapon.holder;
    mod.location = weapon.location;
    mod.changedAt = now;
    mod.lastChange = `随宿主 ${weaponId}：${reason}`.slice(0, 240);
  }
}

function initialWeaponModIssue(draft: Inventory, state: WeaponInstanceState): string | undefined {
  return Object.values(state.mods).some((id) => id !== undefined && draft.objects[id] !== undefined)
    ? "独立改装件必须从真实来源装配，不能通过新武器状态复制"
    : undefined;
}

function nextWeaponInstanceId(draft: Inventory, baseId: string): string {
  let candidate = `wpn:${baseId}:${draft.nextWeaponSeq}`;
  draft.nextWeaponSeq += 1;
  while (draft.objects[candidate] !== undefined) {
    candidate = `wpn:${baseId}:${draft.nextWeaponSeq}`;
    draft.nextWeaponSeq += 1;
  }
  return candidate;
}

export function isCleanWeaponState(
  ws: Pick<WeaponInstanceState, "mods" | "lockedSlots" | "smartLink">,
): boolean {
  return (
    Object.values(ws.mods).every((v) => v === undefined) &&
    ws.lockedSlots.length === 0 &&
    !ws.smartLink
  );
}

export function cloneWeaponState(ws: WeaponInstanceState): WeaponInstanceState {
  return {
    baseId: ws.baseId,
    mods: { ...ws.mods },
    lockedSlots: [...ws.lockedSlots],
    ...(ws.smartLink ? { smartLink: true } : {}),
  };
}

export function defaultInstanceStateFromDef(def: ItemDef): WeaponInstanceState | undefined {
  if (def.kind !== "weapon") return undefined;
  const hasPre =
    def.preInstalledMods !== undefined && Object.values(def.preInstalledMods).some(Boolean);
  const hasLocked = def.lockedModSlots !== undefined && def.lockedModSlots.length > 0;
  if (!hasPre && !hasLocked) return undefined;
  return {
    baseId: def.id,
    mods: { ...(def.preInstalledMods ?? {}) },
    lockedSlots: [...(def.lockedModSlots ?? [])],
  };
}

export function validateWeaponState(
  weaponDef: ItemDef,
  ws: WeaponInstanceState,
  catalog: ReadonlyMap<string, ItemDef>,
  requireExactBase = false,
): string | null {
  if (weaponDef.kind !== "weapon" || weaponDef.category === undefined) {
    return "只有武器才能附带改装状态";
  }
  if (ws.smartLink && weaponDef.weaponType !== "smart") {
    return `${weaponDef.name} 不是智能武器，不能附带智能靶向联锁改造`;
  }
  if (requireExactBase && ws.baseId !== weaponDef.id) {
    return `weaponState.baseId "${ws.baseId}" 必须与模板武器 "${weaponDef.id}" 一致`;
  }
  if (ws.baseId !== weaponDef.id && catalog.get(ws.baseId)?.kind !== "weapon") {
    return `weaponState.baseId "${ws.baseId}" 不是有效的武器模板`;
  }
  const allowedSlots = defaultWeaponSlots(weaponDef);
  for (const slot of ws.lockedSlots) {
    if (!allowedSlots.includes(slot)) {
      return `${weaponDef.name} 没有${MOD_SLOT_LABELS[slot]}槽位`;
    }
  }
  for (const [slot, modId] of Object.entries(ws.mods)) {
    if (modId === undefined) continue;
    const modDef = catalog.get(modId);
    if (!modDef) return `改装件 ${modId} 不存在`;
    const check = canAttachMod(weaponDef, modDef, ws, { ignoreLock: true });
    if (!check.ok) return check.reason;
    if (check.slot !== slot) {
      return `${modDef.name} 只能装到${MOD_SLOT_LABELS[check.slot]}，不能装到${MOD_SLOT_LABELS[slot as ModSlot]}`;
    }
  }
  return null;
}

export function materializeWeapon(
  draft: Inventory,
  def: ItemDef,
  ws: WeaponInstanceState,
  origin: string,
  lastChange: string,
  now: number,
): string {
  const instanceId = nextWeaponInstanceId(draft, ws.baseId);
  draft.objects[instanceId] = {
    kind: "customized",
    definition: { ...def, id: instanceId },
    origin: origin.slice(0, 240),
    holder: "player",
    location: null,
    changedAt: now,
    lastChange: lastChange.slice(0, 240),
    remaining: null,
    weaponState: cloneWeaponState(ws),
  };
  // 只有原模板已被移出背包且确实占着持用位置时，才把那一件映射成新实例。
  const heldCount = draft.heldWeapons?.filter((id) => id === def.id).length ?? 0;
  if (draft.heldWeapons && heldCount > (draft.backpack[def.id] ?? 0)) {
    const index = draft.heldWeapons.indexOf(def.id);
    if (index >= 0) draft.heldWeapons[index] = instanceId;
  }
  return instanceId;
}

export function foldBackWeapon(draft: Inventory, instanceId: string): boolean {
  const obj = draft.objects[instanceId];
  if (obj?.kind !== "customized" || obj.holder !== "player" || !obj.weaponState) {
    return false;
  }
  if (
    obj.definition.iconic ||
    obj.definition.preInstalledMods !== undefined ||
    obj.definition.lockedModSlots !== undefined
  ) {
    return false;
  }
  if (!isCleanWeaponState(obj.weaponState)) return false;
  if (!take(draft, instanceId)) return false;
  put(draft, obj.weaponState.baseId);
  if (draft.heldWeapons) {
    draft.heldWeapons = draft.heldWeapons.map((id) =>
      id === instanceId ? (obj.weaponState?.baseId ?? id) : id,
    );
  }
  Reflect.deleteProperty(draft.objects, instanceId);
  return true;
}

const catalogs = new WeakMap<object, ReadonlyMap<string, ItemDef>>();
const extendedCatalogs = new WeakMap<object, WeakMap<object, Readonly<Record<string, unknown>>>>();

/** 各系统使用同一份已保存的物件定义，读档后名称和能力不会丢失。 */
export function withWorldObjects(
  data: Readonly<Record<string, unknown>>,
  objects: InventoryState["objects"],
): Readonly<Record<string, unknown>> {
  if (Object.keys(objects).length === 0) return data;
  let cache = extendedCatalogs.get(objects);
  if (!cache) {
    cache = new WeakMap();
    extendedCatalogs.set(objects, cache);
  }
  const cached = cache.get(data);
  if (cached) return cached;
  const base = Array.isArray(data.items) ? data.items.filter((item) => !objects[item.id]) : [];
  const merged = {
    ...data,
    baseData: data,
    worldObjects: objects,
    items: [...base, ...Object.values(objects).map((o) => o.definition)],
  };
  cache.set(data, merged);
  return merged;
}

/** 读取并校验物品表，同一份数据只校验一次；没有物品表时报错，不用空表代替 */
export function itemCatalog(data: Readonly<Record<string, unknown>>): ReadonlyMap<string, ItemDef> {
  const raw = data.items;
  if (typeof raw !== "object" || raw === null) {
    throw new Error("结算环境里没有物品表（data.items）");
  }
  const cached = catalogs.get(raw);
  if (cached) return cached;
  const catalog = new Map<string, ItemDef>();
  for (const item of ItemCatalogSchema.parse(raw)) {
    if (catalog.has(item.id)) throw new Error(`物品表里的 id 重复：${item.id}`);
    catalog.set(item.id, item);
  }
  catalogs.set(raw, catalog);
  return catalog;
}

export function quickSlotFor(kind: ItemKind): QuickSlotName | undefined {
  return kind === "healing" || kind === "grenade" ? kind : undefined;
}

export function putToBackpack(draft: Inventory, id: string): void {
  draft.backpack[id] = (draft.backpack[id] ?? 0) + 1;
}
const put = putToBackpack;

export function stowDetachedMod(draft: Inventory, id: string, now: number, reason: string): void {
  put(draft, id);
  moveObject(draft, id, "player", null, now, reason);
}

function takeFromPlayer(
  draft: Inventory,
  id: string,
  count: number,
  source?: "backpack" | "worn" | "quick",
): boolean {
  if (source !== undefined && source !== "backpack" && count !== 1) return false;
  let available = source === undefined || source === "backpack" ? (draft.backpack[id] ?? 0) : 0;
  for (const slot of Object.keys(draft.clothing) as ClothingSlot[]) {
    if ((source === undefined || source === "worn") && draft.clothing[slot] === id) available += 1;
  }
  for (const slot of ["healing", "grenade"] as const) {
    const held = draft[slot];
    if ((source === undefined || source === "quick") && held?.id === id && held.charges > 0)
      available += 1;
  }
  if (physicalTransferIssue({ quantity: count, available }) !== undefined) return false;
  let left = count;
  if (source === undefined || source === "backpack") {
    while (left > 0 && take(draft, id)) left -= 1;
  }
  for (const slot of Object.keys(draft.clothing) as ClothingSlot[]) {
    if (left <= 0) break;
    if ((source === undefined || source === "worn") && draft.clothing[slot] === id) {
      Reflect.deleteProperty(draft.clothing, slot);
      left -= 1;
    }
  }
  for (const slot of ["healing", "grenade"] as const) {
    if (left <= 0) break;
    const held = draft[slot];
    if ((source === undefined || source === "quick") && held?.id === id && held.charges > 0) {
      const obj = draft.objects[id];
      if (obj) obj.remaining = held.charges;
      draft[slot] = null;
      left -= 1;
    }
  }
  return left === 0;
}

function mergePlaced(
  draft: Inventory,
  entry: {
    readonly item: string;
    readonly count: number;
    readonly kind: PlacedKind;
    readonly target: string;
    readonly location: string | null;
    readonly note?: string | undefined;
    readonly since: number;
  },
): void {
  const existing = draft.placed.find(
    (p) => p.item === entry.item && p.kind === entry.kind && p.target === entry.target,
  );
  if (existing) {
    existing.count += entry.count;
    existing.location = entry.location;
    if (entry.note !== undefined) existing.note = entry.note;
    existing.since = entry.since;
    return;
  }
  draft.placed.push({
    item: entry.item,
    count: entry.count,
    kind: entry.kind,
    target: entry.target,
    location: entry.location,
    ...(entry.note !== undefined ? { note: entry.note } : {}),
    since: entry.since,
  });
}

/** 留置或取回：支持从背包/穿戴/快捷栏直接留下，或把现场物体直接放进车/家/某人处。 */
export function applyPlaceItem(
  draft: Inventory,
  command: Extract<InventoryInternal, { type: "inventory.place" }>,
  catalog: ReadonlyMap<string, ItemDef>,
  now = 0,
): ApplyOutcome {
  const { action, item: id, count, kind, target, location, note, reason } = command;
  const mounted = draft.objects[id] ? mountedWeaponOf(draft, id) : undefined;
  if (mounted) return fail(`这件配件仍安装在 ${mounted}，须先真实拆卸后再转移`);
  const holder = placedHolderTag(kind, target);
  const summary = (note ?? reason ?? (action === "leave" ? "留在别处" : "取回随身")).slice(0, 240);

  if (action === "leave") {
    if (command.definition !== undefined) {
      const origin = command.origin?.trim();
      if (!origin) return fail("新物件必须说明真实来源 origin");
      if (command.source !== undefined) return fail("随身来源只能引用已有物品");
      if (count !== 1) return fail("首次登记独立物件每次只能留置 1 件，多件物品请分别使用独立 id");
      if (catalog.has(id) || draft.objects[id]) return fail("已有物件不可重新定义，直接使用原 id");
      if (command.definition.id !== id) return fail("物件定义的 id 必须与物品 id 一致");
      const parsed = ItemDefSchema.safeParse(command.definition);
      if (!parsed.success) return fail("新物件定义不完整");
      const def = parsed.data;
      const initialWs = defaultInstanceStateFromDef(def);
      if (initialWs) {
        const wsError = validateWeaponState(def, initialWs, catalog);
        if (wsError) return fail(wsError);
        const custodyIssue = initialWeaponModIssue(draft, initialWs);
        if (custodyIssue) return fail(custodyIssue);
      }
      draft.objects[id] = {
        kind: "story",
        definition: def,
        origin,
        holder,
        location,
        changedAt: now,
        lastChange: summary,
        remaining: def.charges ?? null,
        ...(initialWs ? { weaponState: initialWs } : {}),
      };
      mergePlaced(draft, { item: id, count, kind, target, location, note, since: now });
      return ok();
    }
    const def = catalog.get(id) ?? draft.objects[id]?.definition;
    if (!def) return fail(`未登记物件 ${id}：首次留置需提供 definition 与 origin`);
    const object = draft.objects[id];
    if (object && count > 1) return fail("独立物件每次只能留置 1 件");
    if (object && object.holder !== "player") {
      if (command.source !== undefined) return fail("玩家没有随身携带这件物件");
      if (object.holder === "consumed") return fail("这件物件已经耗尽");
      if (object.holder === holder) return fail("这件物件已经留在那里了");
      if (
        object.holder === "world" &&
        (object.location === null || location === null || object.location === location)
      ) {
        moveObject(draft, id, holder, location, now, summary);
        mergePlaced(draft, { item: id, count, kind, target, location, note, since: now });
        return ok();
      }
      return fail("玩家没有随身携带这件物件");
    }
    if (!takeFromPlayer(draft, id, count, command.source))
      return fail(`指定来源没有足够的${def.name}`);
    moveObject(draft, id, holder, location, now, summary);
    mergePlaced(draft, { item: id, count, kind, target, location, note, since: now });
    return { ok: true, notes: [], signals: ["inventory.changed"] };
  }

  if (command.source !== undefined) return fail("取回物品不指定随身来源");
  const index = draft.placed.findIndex(
    (p) => p.item === id && p.kind === kind && p.target === target,
  );
  const entry = index >= 0 ? draft.placed[index] : undefined;
  if (!entry) return fail(`指定位置没有足够的 ${id}`);
  const object = draft.objects[id];
  const transferIssue = physicalTransferIssue({
    quantity: count,
    available: entry.count,
    unique: object !== undefined,
    ...(object ? { actualHolder: object.holder, expectedHolder: holder } : {}),
  });
  if (transferIssue === "insufficient") return fail(`指定位置没有足够的 ${id}`);
  if (transferIssue === "unique-count")
    return fail("独立物件的留置数量无效，不能将同一实物身份作为多件取回");
  if (transferIssue === "holder") return fail("留置记录与独立物件的实际归属不一致，不能重复取回");
  if (entry.count === count) draft.placed.splice(index, 1);
  else entry.count -= count;
  const def = catalog.get(id) ?? draft.objects[id]?.definition;
  for (let i = 0; i < count; i += 1) put(draft, id);
  moveObject(draft, id, "player", null, now, summary);
  if (def) autoQuick(draft, def);
  return ok();
}

export function relocateVehiclePlaced(draft: Inventory, vehicle: string, location: string): void {
  for (const entry of draft.placed) {
    if (entry.kind === "vehicle" && entry.target === vehicle) entry.location = location;
  }
  const tag = placedHolderTag("vehicle", vehicle);
  for (const object of Object.values(draft.objects)) {
    if (object.holder === tag) object.location = location;
  }
}

function moveObject(
  draft: Inventory,
  id: string,
  holder: string,
  location: string | null,
  now: number,
  reason: string,
): void {
  const object = draft.objects[id];
  if (!object) return;
  if (object.holder === "consumed" && holder !== "consumed") return;
  object.holder = holder;
  object.location = location;
  object.changedAt = now;
  object.lastChange = reason.slice(0, 240);
  syncWeaponModCustody(draft, id, now, reason);
}

export function takeFromBackpack(draft: Inventory, id: string): boolean {
  const count = draft.backpack[id] ?? 0;
  if (count < 1) return false;
  if (count === 1) Reflect.deleteProperty(draft.backpack, id);
  else draft.backpack[id] = count - 1;
  return true;
}
const take = takeFromBackpack;

/** 每次库存结算后收拢失效持用引用；同模板双持也按剩余实物数量裁剪。 */
export function reconcileHeldWeapons(
  draft: Inventory,
  catalog: ReadonlyMap<string, ItemDef>,
): void {
  draft.heldWeapons = carriedHeldWeaponIds(draft, catalog);
}

/** 记录已发生的持用事实；不是拿到武器后自动装备，也不替玩家切换战术。 */
export function applyWeaponHold(
  draft: Inventory,
  command: WeaponHoldCommand,
  catalog: ReadonlyMap<string, ItemDef>,
  facts: Readonly<Record<string, unknown>> = {},
): ApplyOutcome {
  const used = new Map<string, number>();
  let hands = 0;
  const names: string[] = [];
  for (const id of command.weapons) {
    const obj = draft.objects[id];
    const def = catalog.get(id) ?? obj?.definition;
    if (def?.kind !== "weapon") return fail(`${id} 不是已登记武器`);
    const count = (used.get(id) ?? 0) + 1;
    if (count > (draft.backpack[id] ?? 0) || (obj && obj.holder !== "player")) {
      return fail(`随身没有足够的${def.name}，不能记录为正在持用`);
    }
    used.set(id, count);
    hands += weaponHands(def);
    names.push(def.name);
  }
  const maxHands = typeof facts.availableHands === "number" ? facts.availableHands : 2;
  if (hands > maxHands) {
    return fail(
      maxHands === 0
        ? "双臂缺失或失能，当前无法握持任何武器"
        : maxHands === 1
          ? "单臂缺失或失能，无法稳持双手长枪/重武器或双持，请改用单手武器"
          : "这些武器无法同时正常持握，请按正文记录最终实际持用的武器",
    );
  }
  draft.heldWeapons = [...command.weapons];
  return ok(names.length > 0 ? `当前持用：${names.join("、")}` : "已收起手中武器");
}

/** 快捷栏实物放回背包；已耗尽的空包不能变成一份备用补给。 */
function stow(draft: Inventory, slot: QuickSlotName): void {
  const held = draft[slot];
  if (!held) return;
  if (held.charges > 0) {
    put(draft, held.id);
    const object = draft.objects[held.id];
    if (object) object.remaining = held.charges;
  }
  draft[slot] = null;
}

export function applyItem(
  draft: Inventory,
  command: ItemCommand,
  catalog: ReadonlyMap<string, ItemDef>,
  now = 0,
  location: string | null = null,
  npcs: NpcState["npcs"] = {},
  options: { readonly shopTransfer?: boolean; readonly autoQuick?: boolean } = {},
): ApplyOutcome {
  let def = catalog.get(command.id) ?? draft.objects[command.id]?.definition;
  const mounted = draft.objects[command.id] ? mountedWeaponOf(draft, command.id) : undefined;
  if (mounted) return fail(`这件配件仍安装在 ${mounted}，须先真实拆卸后再单独取得或转移`);
  if (command.weaponState !== undefined && command.action !== "gain") {
    return fail("只有获得物品时才能指定 weaponState");
  }
  if (command.definition !== undefined) {
    if (command.action !== "gain") return fail("只有首次获得物件时才能登记定义");
    if (def || draft.objects[command.id]) return fail("已有物件不可重新定义，直接使用原 id");
    if (command.definition.id !== command.id) return fail("物件定义的 id 必须与取得的 id 一致");
    const origin = command.origin?.trim();
    if (!origin) return fail("新物件必须说明真实来源 origin");
    const parsed = ItemDefSchema.safeParse(command.definition);
    if (!parsed.success) return fail("新物件定义不完整");
    def = parsed.data;
    const fromExistingNpcDef = Object.values(npcs).some((person) =>
      person.body?.itemDefs?.some((row) => row.id === def?.id),
    );
    if (
      !fromExistingNpcDef &&
      (def.iconic ||
        def.rarity === "legendary" ||
        def.grantsSmartLink === true ||
        (def.price ?? 0) > 25_000)
    ) {
      return fail(
        "目录外自定义物件不能凭空设为不朽/传说级、自带智能联锁或高价神装（价格须 ≤ 25,000 欧元）；原著传说/不朽装备须使用已有物品表 id",
      );
    }
    const initialWs = command.weaponState ?? defaultInstanceStateFromDef(def);
    if (initialWs) {
      const wsError = validateWeaponState(def, initialWs, catalog);
      if (wsError) return fail(wsError);
      const custodyIssue = initialWeaponModIssue(draft, initialWs);
      if (custodyIssue) return fail(custodyIssue);
    }
    draft.objects[def.id] = {
      kind: "story",
      definition: def,
      origin,
      holder: "world",
      location,
      changedAt: now,
      lastChange: command.reason.slice(0, 240),
      remaining: def.charges ?? null,
      ...(initialWs ? { weaponState: cloneWeaponState(initialWs) } : {}),
    };
  }
  if (!def) return fail(`未登记物件 ${command.id}：首次取得需提供 definition 与 origin`);
  const object = draft.objects[def.id];
  if (command.action === "gain" && command.definition === undefined) {
    if (object && command.weaponState !== undefined) {
      return fail("已有独立物件不能重新指定 weaponState");
    }
    if (!object) {
      if (def.chipContentId || def.chipStorage) {
        let id: string;
        do {
          id = `chip:${def.id}:${draft.nextChipSeq}`;
          draft.nextChipSeq += 1;
        } while (draft.objects[id] !== undefined);
        draft.objects[id] = {
          kind: "story",
          definition: { ...def, id },
          baseId: def.id,
          origin: command.origin ?? command.reason,
          holder: "player",
          location: null,
          changedAt: now,
          lastChange: command.reason.slice(0, 240),
          remaining: null,
        };
        put(draft, id);
        return { ok: true, notes: [`获得 ${def.name}（载体 ${id}）；尚未读取`] };
      }
      const initialWs = command.weaponState ?? defaultInstanceStateFromDef(def);
      if (initialWs) {
        const wsError = validateWeaponState(def, initialWs, catalog, true);
        if (wsError) return fail(wsError);
        const custodyIssue = initialWeaponModIssue(draft, initialWs);
        if (custodyIssue) return fail(custodyIssue);
        if (!isCleanWeaponState(initialWs)) {
          const instanceId = materializeWeapon(
            draft,
            def,
            initialWs,
            command.origin ?? command.reason,
            command.reason,
            now,
          );
          put(draft, instanceId);
          return {
            ok: true,
            notes: [def.iconic ? `获得不朽物品：${def.name}` : `获得 ${def.name}`],
            emit: [],
          };
        }
      }
    }
  }
  const isShopHolder = (holder: string) =>
    options.shopTransfer === true || holder.startsWith("shop:");
  const fromNpc =
    object && !isShopHolder(object.holder)
      ? Object.values(npcs).find((n) => n.id === object.holder || n.name === object.holder)
      : undefined;
  const toNpc =
    command.recipient && !isShopHolder(command.recipient)
      ? Object.values(npcs).find((n) => n.id === command.recipient || n.name === command.recipient)
      : undefined;
  if (command.action === "lose" && toNpc) {
    if (!toNpc.alive) return fail(`${toNpc.name}已经死亡，不能接收物品`);
    if (location !== null && toNpc.location !== location)
      return fail(`${toNpc.name}不在这里，不能隔空交付物品`);
    if (toNpc.body?.gear.includes(def.id))
      return fail(`${toNpc.name}已经持有同款物品，不能把另一件合并丢失`);
  }
  if (command.action === "gain" && object) {
    if (object.holder === "player") return fail("这件独立物件已经属于玩家，不能重复获得");
    if (object.holder === "consumed") return fail("这件物件已经耗尽，不能凭空重新获得");
    if (parseContainerHolder(object.holder)) {
      return fail("这件物件留在了别处，在现场用 itemPlace take 取回");
    }
    if (object.holder.startsWith("shop:") && !options.shopTransfer) {
      return fail("这件物件目前在商店货架上，需要通过商店交易购入");
    }
    const sourceLocation = fromNpc?.location ?? object.location;
    if (sourceLocation !== null && sourceLocation !== location)
      return fail("这件物件仍在别处，不能隔空取得");
    if (fromNpc && !fromNpc.body?.gear.includes(def.id))
      return fail("原持有人已不再带着这件物件，无法转交");
  }
  switch (command.action) {
    case "gain":
      put(draft, def.id);
      moveObject(draft, def.id, "player", null, now, command.reason);
      if (options.autoQuick !== false) autoQuick(draft, def);
      return {
        ok: true,
        notes: [def.iconic ? `获得不朽物品：${def.name}` : `获得 ${def.name}`],
        emit: fromNpc ? [{ type: "npcGear", id: fromNpc.id, action: "remove", item: def.id }] : [],
      };
    case "lose": {
      const result = lose(draft, def);
      if (result.ok)
        moveObject(
          draft,
          def.id,
          toNpc?.id ?? command.recipient ?? "world",
          location,
          now,
          command.reason,
        );
      return result.ok
        ? {
            ...result,
            signals: ["inventory.changed"],
            ...(toNpc
              ? { emit: [{ type: "npcGear", id: toNpc.id, action: "add", item: def.id }] }
              : {}),
          }
        : result;
    }
    case "equip":
      return equip(draft, def);
    case "unequip":
      return unequip(draft, def);
    case "use": {
      const result = use(draft, def, catalog, now);
      if (result.ok && (def.kind === "consumable" || def.consumableEffect?.type === "field-aid"))
        moveObject(draft, def.id, "consumed", location, now, command.reason);
      return result;
    }
  }
}

/** 只有芯片资料系统能写入；物品数量和已存在的载体身份均保持不变。 */
export function applyChipWrite(
  draft: Inventory,
  command: Extract<InventoryInternal, { type: "inventory.chipWrite" }>,
  now: number,
): ApplyOutcome {
  const destination = draft.objects[command.destination];
  if (destination?.holder !== "player" || !draft.backpack[command.destination])
    return fail("写入目标不是实际随身携带的独立载体");
  if (!destination.definition.chipStorage) return fail("目标物件没有芯片存储能力");
  if (destination.definition.chipContentId) {
    if (
      destination.definition.chipContentId === command.contentId &&
      destination.copiedFrom === command.source
    )
      return ok();
    return fail("目标已有内容，不能把另一次写入或复制悄悄覆盖上去");
  }
  if (command.source) {
    if (command.source === command.destination) return fail("复制来源与去向不能相同");
    const source = draft.objects[command.source];
    if (source?.holder !== "player" || !draft.backpack[command.source])
      return fail("复制来源已经不在随身物品中");
    if (source.definition.chipContentId !== command.contentId)
      return fail("复制内容与原载体不一致");
    destination.copiedFrom = command.source;
  }
  destination.definition.chipContentId = command.contentId;
  if (command.title) {
    destination.definition.name = command.source
      ? `芯片副本·${command.title}`
      : `数据芯片·${command.title}`;
  }
  destination.changedAt = now;
  destination.lastChange = command.reason;
  return ok("内容已经写入实际载体；写入不等于角色已经阅读");
}

/** 信用芯片提空后同步降低载体残值与名称标识，防止空壳按原价倒卖。 */
export function applyChipDrain(
  draft: Inventory,
  command: Extract<InventoryInternal, { type: "inventory.chipDrain" }>,
  now: number,
): ApplyOutcome {
  const carrier = draft.objects[command.carrier];
  if (!carrier) return ok();
  carrier.definition.price = 20;
  if (!carrier.definition.name.includes("已提空")) {
    carrier.definition.name = `${carrier.definition.name}（已提空）`;
  }
  carrier.changedAt = now;
  carrier.lastChange = command.reason;
  return ok();
}

/** 超梦录制系统生成新的物理卷轴载体，幂等放入随身背包。 */
export function applyChipMint(
  draft: Inventory,
  command: Extract<InventoryInternal, { type: "inventory.chipMint" }>,
  catalog: ReadonlyMap<string, ItemDef>,
  now: number,
  location: string | null = null,
): ApplyOutcome {
  const existing = draft.objects[command.id];
  if (existing) {
    if (existing.definition.chipContentId === command.contentId) return ok();
    return fail(`载体 ${command.id} 已存在且关联不同内容`);
  }
  if (catalog.has(command.id)) return fail(`载体 ${command.id} 与物品目录冲突，请更换载体 id`);
  const definition: ItemDef = {
    id: command.id,
    name: command.name,
    kind: "misc",
    iconic: false,
    chipContentId: command.contentId,
    ...(command.ability ? { ability: command.ability } : {}),
  };
  draft.objects[command.id] = {
    kind: "story",
    definition,
    origin: command.origin,
    holder: "player",
    location,
    changedAt: now,
    lastChange: command.reason,
    remaining: null,
  };
  put(draft, command.id);
  return ok(`生成实体超梦载体：${command.name}`);
}

/** 失去整件武器（含其已安装改装件） */
function lose(draft: Inventory, def: ItemDef): ApplyOutcome {
  const ws = draft.objects[def.id]?.weaponState;
  const hadMods = ws !== undefined && Object.values(ws.mods).some((m) => m !== undefined);
  const outcome = loseOne(draft, def);
  if (outcome.ok && hadMods) {
    return ok(`失去 ${def.name}（连同所装改装件）`);
  }
  return outcome;
}

function loseOne(draft: Inventory, def: ItemDef): ApplyOutcome {
  if (take(draft, def.id)) return ok(`失去 ${def.name}`);
  const quick = quickSlotFor(def.kind);
  if (quick && draft[quick]?.id === def.id) {
    draft[quick] = null;
    return ok(`失去 ${def.name}`);
  }
  if (def.clothingSlot && draft.clothing[def.clothingSlot] === def.id) {
    Reflect.deleteProperty(draft.clothing, def.clothingSlot);
    return ok(`失去 ${def.name}`);
  }
  return fail(`身上没有 ${def.name}`);
}

function hasCarriedWeapon(draft: Inventory, weaponId: string): boolean {
  if ((draft.backpack[weaponId] ?? 0) >= 1) return true;
  return Object.entries(draft.backpack).some(
    ([id, count]) =>
      count >= 1 &&
      draft.objects[id]?.kind === "customized" &&
      draft.objects[id]?.weaponState?.baseId === weaponId,
  );
}

function equip(draft: Inventory, def: ItemDef): ApplyOutcome {
  const quick = quickSlotFor(def.kind);
  if (quick) return equipQuick(draft, def, quick);
  if (def.clothingSlot) return wear(draft, def, def.clothingSlot);
  // 胸挂、携行包和工具等杂物随身即可取用或生效；重复确认不移动实物，也不叠加效果。
  if (def.kind === "misc") {
    const object = draft.objects[def.id];
    if ((draft.backpack[def.id] ?? 0) < 1 || (object && object.holder !== "player")) {
      return fail(`随身没有 ${def.name}`);
    }
    return ok(`${def.name} 已随身携带，可按实际动作取用，无需单独装备`);
  }
  if (def.kind !== "weapon") return fail(`${def.name} 不能装到装备栏`);
  if (!hasCarriedWeapon(draft, def.id)) return fail(`背包里没有 ${def.name}`);
  return ok();
}

/** 穿上一件服装：同一格的旧衣服放回背包 */
function wear(draft: Inventory, def: ItemDef, slot: ClothingSlot): ApplyOutcome {
  if (draft.clothing[slot] === def.id) return fail(`${def.name} 已经穿着了`);
  if (!take(draft, def.id)) return fail(`背包里没有 ${def.name}`);
  const old = draft.clothing[slot];
  if (old !== undefined) put(draft, old);
  draft.clothing[slot] = def.id;
  return ok(
    `穿上 ${def.name}（${CLOTHING_SLOT_LABELS[slot]}）${old === undefined ? "" : "，换下的放回背包"}`,
  );
}

function equipQuick(draft: Inventory, def: ItemDef, slot: QuickSlotName): ApplyOutcome {
  // 物品栏精简（用户定的方案 A）：拿到时已自动放进快捷栏，开局随后的 equip 不再算失败，否则旧存档重放开局会读档失败
  if (draft[slot]?.id === def.id) return ok(`${def.name} 已经在快捷栏`);
  const max = def.charges ?? 1;
  const charges = draft.objects[def.id]?.remaining ?? max;
  if (charges < 1) return fail("这份补给已经耗尽");
  if (!take(draft, def.id)) return fail(`背包里没有 ${def.name}`);
  stow(draft, slot);
  draft[slot] = { id: def.id, charges, max };
  return ok(`${def.name} 放进快捷栏，剩 ${charges} / ${max} 次`);
}

/** 物品栏精简（用户定的方案 A）：快捷栏不再让玩家手动摆，拿到治疗品或手雷时对应的格空着就自动放进去 */
export function autoQuick(draft: Inventory, def: ItemDef): void {
  const slot = quickSlotFor(def.kind);
  if (!slot || (draft[slot]?.charges ?? 0) > 0) return;
  const object = draft.objects[def.id];
  if (object && object.holder !== "player") return;
  const max = def.charges ?? 1;
  const charges = object?.remaining ?? max;
  if (charges < 1 || !take(draft, def.id)) return;
  draft[slot] = { id: def.id, charges, max };
}

function unequip(draft: Inventory, def: ItemDef): ApplyOutcome {
  if (def.kind === "weapon") {
    if (hasCarriedWeapon(draft, def.id)) return ok();
    return fail(`没有带着 ${def.name}`);
  }
  const quick = quickSlotFor(def.kind);
  if (quick && draft[quick]?.id === def.id) {
    stow(draft, quick);
    return ok(`${def.name} 放回背包`);
  }
  if (def.clothingSlot && draft.clothing[def.clothingSlot] === def.id) {
    Reflect.deleteProperty(draft.clothing, def.clothingSlot);
    put(draft, def.id);
    return ok(`脱下 ${def.name}，放回背包`);
  }
  return fail(`没有装备 ${def.name}`);
}

/** 界面动作：保存、一键整套换装或删除穿搭方案 */
export function applyOutfitPreset(
  draft: Inventory,
  command: Extract<InventoryInternal, { type: "inventory.outfit" }>,
  catalog: ReadonlyMap<string, ItemDef>,
): ApplyOutcome {
  if (command.action === "save") {
    const slots: Partial<Record<ClothingSlot, string>> = {};
    for (const slot of ClothingSlotSchema.options) {
      const id = draft.clothing[slot];
      if (id) slots[slot] = id;
    }
    if (Object.keys(slots).length === 0) return fail("当前身上没穿任何服装，无法存为穿搭方案");
    const name = command.name?.trim() || `穿搭 ${draft.outfits.length + 1}`;
    const existingIdx = command.id
      ? draft.outfits.findIndex((o) => o.id === command.id)
      : draft.outfits.findIndex((o) => o.name === name);
    if (existingIdx >= 0) {
      const prev = draft.outfits[existingIdx];
      if (prev) {
        draft.outfits[existingIdx] = { id: prev.id, name, slots };
      }
      return ok(`已更新穿搭方案「${name}」`);
    }
    if (draft.outfits.length >= OUTFIT_PRESET_MAX) {
      return fail(`最多保存 ${OUTFIT_PRESET_MAX} 套穿搭方案，请先删除或覆盖旧方案`);
    }
    let id = command.id;
    if (!id) {
      do {
        id = `outfit-${draft.nextOutfitSeq}`;
        draft.nextOutfitSeq += 1;
      } while (draft.outfits.some((o) => o.id === id));
    }
    draft.outfits.push({ id, name, slots });
    return ok(`已保存穿搭方案「${name}」`);
  }

  if (command.action === "delete") {
    const idx = draft.outfits.findIndex((o) => o.id === command.id);
    if (idx < 0) return fail("找不到这套穿搭方案");
    const [removed] = draft.outfits.splice(idx, 1);
    return ok(`已删除穿搭方案「${removed?.name ?? command.id}」`);
  }

  // apply：一键整套换装
  const preset = draft.outfits.find((o) => o.id === command.id);
  if (!preset) return fail("找不到这套穿搭方案");
  const missing: string[] = [];
  let changed = 0;

  // 1. 先把与目标不一致的已穿服装脱回背包
  for (const slot of ClothingSlotSchema.options) {
    const cur = draft.clothing[slot];
    const target = preset.slots[slot];
    if (cur && cur !== target) {
      Reflect.deleteProperty(draft.clothing, slot);
      put(draft, cur);
      changed += 1;
    }
  }
  // 2. 逐格穿上目标方案里的随身衣物
  for (const slot of ClothingSlotSchema.options) {
    const target = preset.slots[slot];
    if (!target || draft.clothing[slot] === target) continue;
    const def = catalog.get(target);
    if (!def || def.clothingSlot !== slot) {
      missing.push(def?.name ?? target);
      continue;
    }
    if (!take(draft, target)) {
      missing.push(def.name);
      continue;
    }
    draft.clothing[slot] = target;
    changed += 1;
  }
  if (changed === 0 && missing.length === 0) return ok(`当前已穿着方案「${preset.name}」`);
  const missNote = missing.length > 0 ? `（未在随身背包：${missing.join("、")}）` : "";
  return ok(`已切换至穿搭方案「${preset.name}」${missNote}`);
}

/** 统一结算消耗品/随身急救品的使用与派生状态指令（由 ItemDef.consumableEffect 数据驱动） */
export function applyConsumableEffect(draft: Inventory, def: ItemDef): ApplyOutcome {
  const effect = def.consumableEffect;
  if (def.kind === "consumable") {
    if (!take(draft, def.id)) return fail(`背包里没有 ${def.name}`);
  } else if (def.kind === "misc") {
    if (effect?.type === "field-aid") {
      if (!take(draft, def.id)) return fail(`背包里没有 ${def.name}`);
      return ok(`使用 ${def.name}`);
    }
    return (draft.backpack[def.id] ?? 0) > 0
      ? ok(`使用 ${def.name}`)
      : fail(`背包里没有 ${def.name}`);
  } else {
    return fail(`${def.name} 不是一次性物品`);
  }
  if (!effect) return ok(`用掉 ${def.name}`);
  switch (effect.type) {
    case "rest":
      return {
        ok: true,
        notes: [effect.note ?? `用掉 ${def.name}`],
        emit: [
          {
            type: "world.rest",
            mode: effect.mode,
            minutes: effect.minutes,
            reason: `使用${def.name}`,
          },
        ],
      };
    case "drug":
      return {
        ok: true,
        notes: [`用掉 ${def.name}`],
        emit: [{ type: "world.drug", drug: effect.drug, reason: `使用${def.name}` }],
      };
    case "flavor":
      return ok(`${def.name}：${effect.note}`);
    case "field-aid":
      return ok(`使用 ${def.name}`);
  }
}

function use(
  draft: Inventory,
  def: ItemDef,
  catalog: ReadonlyMap<string, ItemDef>,
  now: number,
): ApplyOutcome {
  switch (def.kind) {
    case "healing":
      return fail("治疗品用 heal 指令（source: maxdoc）结算");
    case "grenade":
      return spend(draft, "grenade", catalog, def.id, now);
    case "consumable":
    case "misc":
      return applyConsumableEffect(draft, def);
    case "weapon":
    case "clothing":
      return fail(`${def.name} 不是一次性物品`);
    case "mod":
      return fail(`${def.name} 是改装件，在装备栏里装到武器上`);
  }
}

/** 拆封后以独立实物保存余量；全新模板补给仍可堆叠。 */
function materializeSupply(draft: Inventory, def: ItemDef, charges: number, now: number): string {
  let instanceId: string;
  do {
    instanceId = `supply:${def.id}:${draft.nextSupplyInstanceSeq}`;
    draft.nextSupplyInstanceSeq += 1;
  } while (draft.objects[instanceId] !== undefined);
  draft.objects[instanceId] = {
    kind: "supply",
    definition: { ...def, id: instanceId },
    baseId: def.id,
    origin: `${def.name}拆封后独立记录的随身补给`.slice(0, 240),
    holder: "player",
    location: null,
    changedAt: now,
    lastChange: "拆封并使用补给",
    remaining: charges,
  };
  return instanceId;
}

/** 扣一次快捷栏实物次数；耗尽时只从背包取得同模板备用补给。 */
export function spend(
  draft: Inventory,
  slot: QuickSlotName,
  catalog: ReadonlyMap<string, ItemDef>,
  id?: string,
  now = 0,
): ApplyOutcome {
  let held = draft[slot];
  if (!held || (id !== undefined && held.id !== id)) return fail("快捷栏里没有这件物品");
  const available = availableQuickSupply(draft, slot);
  if (!available) return fail("这份补给已经耗尽，需要实际取得补充品");
  const def = draft.objects[available.id]?.definition ?? catalog.get(available.id);
  if (!def || def.kind !== slot) return fail("快捷栏补给没有有效定义");
  if (held.charges < 1 || available.id !== held.id) {
    if (!take(draft, available.id)) return fail("没有可用的备用补给");
    held = { ...available };
    draft[slot] = held;
  }
  if (!draft.objects[held.id]) held.id = materializeSupply(draft, def, held.charges, now);
  held.charges -= 1;
  const object = draft.objects[held.id];
  if (object) {
    object.remaining = held.charges;
    object.changedAt = now;
    object.lastChange = `使用补给，剩 ${held.charges} / ${held.max} 次`;
  }
  if (held.charges === 0) moveObject(draft, held.id, "consumed", null, now, "这份补给已经耗尽");
  return { ok: true, notes: [`剩 ${held.charges} / ${held.max} 次`] };
}

const shopLists = new WeakMap<object, readonly Shop[]>();

/** 读取并校验商店表；没有时是空表 */
export function shopList(data: Readonly<Record<string, unknown>>): readonly Shop[] {
  const raw = data.shops;
  if (typeof raw !== "object" || raw === null) return [];
  const cached = shopLists.get(raw);
  if (cached) return cached;
  const list = ShopListSchema.parse(raw);
  shopLists.set(raw, list);
  return list;
}

/** 每批进几件（本作改编）：治疗品和手雷 5，普通和没标稀有度的 3，uncommon 2，rare 及以上 1 */
export function stockOf(def: ItemDef): number {
  if (quickSlotFor(def.kind)) return 5;
  if (def.rarity === undefined || def.rarity === "common") return 3;
  if (def.rarity === "uncommon") return 2;
  return 1;
}

/** 未另行约定时的收购参考价；没有标价则须先谈妥报价。 */
export function sellValue(def: ItemDef): number {
  if (def.price === undefined) return 0;
  return Math.floor((def.price * SELL_RATE) / 10) * 10;
}

/** 改装件：attach 从背包装到武器上（必要时按需物化为独立实例），同位置的旧件放回背包；detach 拆下放回背包并在空净时折叠还原 */
export function applyMod(
  draft: Inventory,
  action: "attach" | "detach",
  weaponId: string,
  modId: string,
  catalog: ReadonlyMap<string, ItemDef>,
  now = 0,
): ApplyOutcome {
  const obj = draft.objects[weaponId];
  const weapon = obj?.definition ?? catalog.get(weaponId);
  const mod = catalog.get(modId);
  if (weapon?.kind !== "weapon" || weapon.category === undefined) {
    return fail(`物品表里没有武器 ${weaponId}`);
  }
  if (mod?.kind !== "mod" || mod.modSlot === undefined) {
    return fail(`物品表里没有改装件 ${modId}`);
  }
  if ((draft.backpack[weaponId] ?? 0) < 1 || (obj && obj.holder !== "player")) {
    return fail(`身上没有 ${weapon.name}`);
  }
  const slot = mod.modSlot;
  if (action === "detach") {
    const fitted = obj?.weaponState?.mods;
    if (!obj?.weaponState || fitted?.[slot] !== modId) {
      return fail(`${weapon.name} 上没装 ${mod.name}`);
    }
    if (obj.weaponState.lockedSlots.includes(slot)) {
      return fail(`${weapon.name} 的${MOD_SLOT_LABELS[slot]}已锁定，需前往枪匠工坊改动`);
    }
    Reflect.deleteProperty(obj.weaponState.mods, slot);
    stowDetachedMod(draft, modId, now, `从 ${weaponId} 拆下`);
    obj.changedAt = now;
    obj.lastChange = `拆下 ${mod.name}`;
    foldBackWeapon(draft, weaponId);
    return ok(`从 ${weapon.name} 上拆下 ${mod.name}，放回背包`);
  }
  const check = canAttachMod(weapon, mod, obj?.weaponState);
  if (!check.ok) return fail(check.reason);
  if (obj?.weaponState?.mods[slot] === modId) {
    return fail(`${weapon.name} 上已经装着 ${mod.name}`);
  }
  const modObject = draft.objects[modId];
  if (modObject) {
    const mounted = mountedWeaponOf(draft, modId);
    if (mounted) return fail(`${mod.name}已安装在 ${mounted}，不能复制安装`);
    if (modObject.holder !== "player" || draft.backpack[modId] !== 1)
      return fail(`${mod.name}的独立实物归属或数量与背包不一致`);
  }
  if (!take(draft, modId)) return fail(`背包里没有 ${mod.name}`);
  if (obj) {
    if (!obj.weaponState) {
      obj.weaponState = {
        baseId: weapon.id,
        mods: { ...(weapon.preInstalledMods ?? {}) },
        lockedSlots: [...(weapon.lockedModSlots ?? [])],
      };
    }
    const old = obj.weaponState.mods[slot];
    if (old !== undefined) stowDetachedMod(draft, old, now, `从 ${weaponId} 换下`);
    obj.weaponState.mods[slot] = modId;
    obj.changedAt = now;
    obj.lastChange = `加装 ${mod.name}`;
    syncWeaponModCustody(draft, weaponId, now, `加装 ${mod.name}`);
    return ok(
      `${mod.name} 装到 ${weapon.name} 的${MOD_SLOT_LABELS[slot]}${old === undefined ? "" : "，换下的放回背包"}`,
    );
  }
  if (!take(draft, weaponId)) {
    put(draft, modId);
    return fail(`身上没有 ${weapon.name}`);
  }
  const initialWs: WeaponInstanceState = {
    baseId: weapon.id,
    mods: { ...(weapon.preInstalledMods ?? {}), [slot]: modId },
    lockedSlots: [...(weapon.lockedModSlots ?? [])],
  };
  const instanceId = materializeWeapon(
    draft,
    weapon,
    initialWs,
    `由${weapon.name}加装改装件定制`,
    `加装 ${mod.name}`,
    now,
  );
  put(draft, instanceId);
  syncWeaponModCustody(draft, instanceId, now, `加装 ${mod.name}`);
  return ok(`${mod.name} 装到 ${weapon.name} 的${MOD_SLOT_LABELS[slot]}`);
}

/** 物品的稀有度；没写稀有度的按普通 */
export function rarityOf(def: ItemDef): Rarity {
  return def.rarity ?? "common";
}
