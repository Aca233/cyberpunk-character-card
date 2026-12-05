import { stateOf } from "../domains";
import type { Command } from "../kernel/system";
import type { WorldState } from "../kernel/world";
import { CommerceStateSchema } from "../systems/commerce";
import { canonicalQuoteTerms, type QuoteSelector } from "../systems/commerce/quotes";
import { QuoteTermsSchema } from "../systems/commerce/schema";
import {
  CyberwareStateSchema,
  clinicIdentityIds,
  cyberwareCatalog,
  ripperdocList,
} from "../systems/cyberware";
import { FactionCatalogSchema } from "../systems/factions/schema";
import {
  InventoryStateSchema,
  itemCatalog,
  type ModSlot,
  shopList,
  withMerchants,
  withWorldObjects,
} from "../systems/inventory";
import { ModSlotSchema } from "../systems/inventory/schema";
import { NO_FACTION, NpcStateSchema, onStage } from "../systems/npc";
import { createPlace, resolveLocation, withPlaces } from "../systems/world/places";
import {
  locationCatalog,
  WorldClockStateSchema,
  WorldCommandSchema,
} from "../systems/world/schema";
import { catalogNameAliases, foldEntityAlias } from "./entity-aliases";
import type { RepairPath } from "./repair-preservation";

interface NameIndex {
  readonly ids: ReadonlySet<string>;
  readonly exactToId: ReadonlyMap<string, string>;
  readonly foldedToId: ReadonlyMap<string, string>;
}

export interface IdLookup {
  readonly npcs: NameIndex;
  readonly locations: NameIndex;
  readonly factions: NameIndex;
  readonly items: NameIndex;
  readonly cyberware: NameIndex;
  readonly clinics: NameIndex;
  readonly shops: NameIndex;
  readonly providers: NameIndex;
  readonly offers: ReadonlyMap<string, QuoteSelector>;
  readonly storedOfferIds: ReadonlySet<string>;
  readonly modSlots: ReadonlyMap<string, ModSlot>;
}

/**
 * 建立严格唯一精确映射：
 * - 大小写不同的 id
 * - 全表唯一精确名称 / 外号
 * - 去标点与空格后的规范中文/英文名（如 "大卫·马丁内斯" 与 "大卫马丁内斯"、"M-10AF 莱克星顿" 与 "M10AF莱克星顿"）
 * 重名绝不猜测映射。
 */
function buildNameIndex(
  entries: readonly { id: string; aliases?: readonly string[] }[],
): NameIndex {
  const ids = new Set<string>();
  const exact = new Map<string, string | null>();
  const folded = new Map<string, string | null>();
  const add = (index: Map<string, string | null>, key: string, id: string) => {
    if (!index.has(key)) index.set(key, id);
    else if (index.get(key) !== id) index.set(key, null);
  };
  const register = (key: string, id: string) => {
    const trimmed = key.trim();
    if (!trimmed) return;
    const lowered = trimmed.toLowerCase();
    add(exact, lowered, id);
    const keyFolded = foldEntityAlias(trimmed);
    if (keyFolded.length >= 2) add(folded, keyFolded, id);
  };

  for (const entry of entries) {
    ids.add(entry.id);
    register(entry.id, entry.id);
    for (const alias of entry.aliases ?? []) register(alias, entry.id);
  }

  const unique = (index: ReadonlyMap<string, string | null>) =>
    new Map([...index].flatMap(([key, id]) => (id === null ? [] : [[key, id] as const])));
  return { ids, exactToId: unique(exact), foldedToId: unique(folded) };
}

function resolveUnique(value: unknown, index: NameIndex): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || index.ids.has(trimmed)) return undefined;
  return (
    index.exactToId.get(trimmed.toLowerCase()) ?? index.foldedToId.get(foldEntityAlias(trimmed))
  );
}

/** 收集当前世界 + 静态目录 + 本轮新创建实体的规范 id 索引，用于确定性归一与落盘前规则预检。 */
export function buildIdLookup(
  world: WorldState,
  data: Readonly<Record<string, unknown>> = {},
  plannedChanges: readonly unknown[] = [],
): IdLookup {
  const knownNpcs = Object.values(NpcStateSchema.parse(stateOf(world, "npc")).npcs).map((npc) => ({
    id: npc.id,
    name: npc.name,
    alias: npc.alias,
  }));
  const npcEntries = knownNpcs.map((npc) => ({
    id: npc.id,
    aliases: [npc.name, ...(npc.alias ? [npc.alias] : [])],
  }));
  const plannedNames = new Map<string, Set<string>>();
  for (const item of plannedChanges) {
    if (typeof item !== "object" || item === null) continue;
    const rec = item as Record<string, unknown>;
    if (rec.type !== "npc" || typeof rec.id !== "string" || typeof rec.name !== "string") continue;
    const id = rec.id.trim();
    const names = plannedNames.get(id) ?? new Set<string>();
    names.add(rec.name.trim().toLowerCase());
    plannedNames.set(id, names);
  }
  const newItemEntries: { id: string; aliases: readonly string[] }[] = [];
  for (const item of plannedChanges) {
    if (typeof item !== "object" || item === null) continue;
    const rec = item as Record<string, unknown>;
    if (rec.type === "npc" && typeof rec.id === "string" && rec.id.trim()) {
      const id = rec.id.trim();
      const aliases: string[] = [];
      if (typeof rec.name === "string" && rec.name.trim()) aliases.push(rec.name.trim());
      if (typeof rec.alias === "string" && rec.alias.trim()) aliases.push(rec.alias.trim());
      // 与 applyNpc 的同名兜底一致：只有全名唯一相同、且 id 没被占用时才合并。
      // 临时新 id 只作本轮别名，建卡和后续引用都归到原卡，不能再登记为真实新卡。
      const same = knownNpcs.filter(
        (npc) =>
          typeof rec.name === "string" &&
          npc.name.trim().toLowerCase() === rec.name.trim().toLowerCase(),
      );
      const canonical =
        !knownNpcs.some((npc) => npc.id === id) &&
        plannedNames.get(id)?.size === 1 &&
        same.length === 1
          ? (same[0]?.id ?? id)
          : id;
      npcEntries.push({ id: canonical, aliases: canonical === id ? aliases : [id, ...aliases] });
      if (
        canonical === id &&
        !knownNpcs.some((npc) => npc.id === id) &&
        typeof rec.name === "string"
      ) {
        knownNpcs.push({
          id,
          name: rec.name,
          alias: typeof rec.alias === "string" ? rec.alias : undefined,
        });
      }
    } else if ((rec.type === "item" || rec.type === "itemPlace") && rec.definition) {
      const id = rec.type === "item" ? rec.id : rec.item;
      if (typeof id !== "string" || !id.trim()) continue;
      const definition = rec.definition as { name?: unknown };
      newItemEntries.push({
        id: id.trim(),
        aliases: typeof definition.name === "string" ? catalogNameAliases(definition.name) : [],
      });
    } else if (
      rec.type === "commerce.offer" &&
      ((rec.kind === "item" && rec.action === "buy") ||
        (rec.kind === "gunsmith" && rec.action === "install" && rec.source !== "backpack")) &&
      typeof rec.definition === "object" &&
      rec.definition !== null
    ) {
      const definition = rec.definition as { id?: unknown; name?: unknown };
      if (typeof definition.id !== "string" || !definition.id.trim()) continue;
      newItemEntries.push({
        id: definition.id.trim(),
        aliases: typeof definition.name === "string" ? catalogNameAliases(definition.name) : [],
      });
    } else if (rec.type === "cyberware.part" && typeof rec.part === "string" && rec.part.trim()) {
      newItemEntries.push({ id: rec.part.trim(), aliases: [] });
    }
  }

  // 只在 schema 克隆上预演合法的地点变更，沿用实际建点编号与名称解析；不发布世界状态。
  let plannedClock = WorldClockStateSchema.parse(stateOf(world, "world"));
  for (const raw of plannedChanges) {
    if (typeof raw !== "object" || raw === null || !("type" in raw) || raw.type !== "world")
      continue;
    const parsed = WorldCommandSchema.safeParse(raw);
    if (!parsed.success || parsed.data.location === undefined) continue;
    const location = parsed.data.location;
    const nextClock = WorldClockStateSchema.parse(plannedClock);
    const placeData = withPlaces(data, nextClock.places);
    if (typeof location === "object") {
      if (!createPlace(nextClock, location, placeData, world.time).ok) continue;
    } else {
      const resolved = resolveLocation(nextClock, location, placeData, world.time);
      if (!resolved.ok) continue;
      nextClock.location = resolved.id;
    }
    plannedClock = nextClock;
  }
  const locCatalog = locationCatalog(withPlaces(data, plannedClock.places));
  const locationEntries = [...locCatalog.values()].map((loc) => ({
    id: loc.id,
    aliases: [loc.name],
  }));

  const parsedFactions = FactionCatalogSchema.safeParse(data.factions);
  const factionEntries = [
    ...(parsedFactions.success
      ? parsedFactions.data.map((f) => ({ id: f.id, aliases: [f.name] }))
      : []),
    { id: NO_FACTION, aliases: ["无", "无势力"] },
  ];

  const inventory = InventoryStateSchema.parse(stateOf(world, "inventory"));
  const cyber = CyberwareStateSchema.parse(stateOf(world, "cyberware"));
  const items = itemCatalog(withWorldObjects(data, inventory.objects));
  const modSlots = new Map<string, ModSlot>(
    [...items.values()].flatMap((item) =>
      item.kind === "mod" && item.modSlot ? [[item.id, item.modSlot] as const] : [],
    ),
  );
  const itemEntries = [
    ...[...items.values()].map((it) => ({ id: it.id, aliases: catalogNameAliases(it.name) })),
    ...newItemEntries,
    // 实物 ID 与型号属于不同命名空间；留置零件时保留其独立身份。
    ...Object.keys(cyber.parts).map((id) => ({ id })),
  ];

  const chrome = cyberwareCatalog(data);
  const chromeEntries = [...chrome.values()].map((part) => ({
    id: part.id,
    aliases: catalogNameAliases(part.name),
  }));
  const clinics = ripperdocList(data, cyber);
  const shops = shopList(withMerchants(data, inventory.merchants));
  const keeperNames = (id: string | undefined): readonly string[] => {
    const npc = knownNpcs.find((npc) => npc.id === id);
    return npc ? [npc.name, ...(npc.alias ? [npc.alias] : [])] : [];
  };
  const clinicEntries = clinics.map((doc) => ({
    id: doc.id,
    aliases: [doc.name],
  }));
  const shopEntries = shops.map((shop) => ({
    id: shop.id,
    aliases: [shop.name],
  }));
  const commerce = CommerceStateSchema.parse(stateOf(world, "commerce"));
  const offers = new Map<string, QuoteSelector>(
    Object.entries(commerce.quotes)
      .filter(([, quote]) => quote.status === "offered")
      .map(([id, quote]) => [id, quote]),
  );
  for (const raw of plannedChanges) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
    const change = raw as Record<string, unknown>;
    const definition = change.definition;
    if (
      (change.type === "commerce.offer" || change.type === "item" || change.type === "itemPlace") &&
      typeof definition === "object" &&
      definition !== null &&
      "id" in definition &&
      typeof definition.id === "string" &&
      "kind" in definition &&
      definition.kind === "mod" &&
      "modSlot" in definition
    ) {
      const slot = ModSlotSchema.safeParse(definition.modSlot);
      if (slot.success) modSlots.set(definition.id, slot.data);
    }
    if (change.type !== "commerce.offer" || typeof change.id !== "string") continue;
    const parsed = QuoteTermsSchema.safeParse(change);
    if (parsed.success) offers.set(change.id, parsed.data);
  }

  return {
    npcs: buildNameIndex(npcEntries),
    locations: buildNameIndex(locationEntries),
    factions: buildNameIndex(factionEntries),
    items: buildNameIndex(itemEntries),
    cyberware: buildNameIndex(chromeEntries),
    clinics: buildNameIndex(
      clinics.map((doc) => ({
        id: doc.id,
        aliases: [
          doc.name,
          ...clinicIdentityIds(doc, cyber).flatMap((id) => [id, ...keeperNames(id)]),
        ],
      })),
    ),
    shops: buildNameIndex(
      shops.map((shop) => ({
        id: shop.id,
        aliases: [
          shop.name,
          shop.keeper,
          ...[...(shop.keeperNpc ? [shop.keeperNpc] : []), ...shop.serviceNpcs].flatMap((id) => [
            id,
            ...keeperNames(id),
          ]),
        ],
      })),
    ),
    providers: buildNameIndex([
      ...npcEntries,
      ...clinicEntries,
      ...shopEntries,
      ...Object.values(commerce.parties).map((party) => ({ id: party.id, aliases: [party.name] })),
    ]),
    offers,
    storedOfferIds: new Set(Object.keys(commerce.quotes)),
    modSlots,
  };
}

/** 只沿明确引用的报价补齐缺项；显式字段保留给共同报价严格比较，不猜旧报价缺失的条件。 */
function hydrateOfferFields(
  raw: Record<string, unknown>,
  lookup: IdLookup,
  mode: "buy" | "trade" | "gunsmith" | "cyberware",
): { readonly value: Record<string, unknown>; readonly notes: string[] } {
  if (mode === "buy" && typeof raw.serviceAction === "string" && raw.serviceAction !== "book")
    return { value: raw, notes: [] };
  const stored = typeof raw.offer === "string" ? lookup.offers.get(raw.offer) : undefined;
  if (!stored) return { value: raw, notes: [] };
  const offer = canonicalQuoteTerms(stored);
  if (
    (mode === "trade" &&
      ((offer.kind !== "item" && offer.kind !== "service") ||
        (offer.kind === "service" && offer.target === "neural-calibration"))) ||
    (mode === "gunsmith" && offer.kind !== "gunsmith") ||
    (mode === "cyberware" &&
      offer.kind !== "cyberware" &&
      !(offer.kind === "service" && offer.target === "neural-calibration"))
  )
    return { value: raw, notes: [] };
  const fields: Record<string, unknown> = {};
  const sellerField = mode === "gunsmith" ? "shop" : mode === "cyberware" ? "doc" : "with";
  fields[sellerField] = offer.seller;
  if (offer.kind === "item") {
    fields.item = offer.target;
    fields.action = offer.action;
  } else if (offer.kind === "service") {
    if (offer.target === "neural-calibration") {
      fields[mode === "cyberware" ? "action" : "operation"] = "calibrate";
    } else {
      fields.service = offer.service;
      fields.serviceTarget = offer.target;
      if (mode === "trade") fields.action = "service";
    }
  } else if (offer.kind === "cyberware") {
    fields[mode === "cyberware" ? "id" : "cyberware"] = offer.target;
    fields[mode === "cyberware" ? "action" : "operation"] = offer.action;
    for (const key of ["replace", "part", "disposition", "tradeIn"] as const)
      fields[key] = offer[key];
  } else {
    fields[mode === "gunsmith" ? "action" : "gunsmith"] = offer.action;
    if (offer.action === "install" || offer.action === "detach") fields.mod = offer.target;
    for (const key of ["weapon", "source", "slot", "lock", "conversion", "replace"] as const)
      fields[key] = offer[key];
  }
  const next = { ...raw };
  const notes: string[] = [];
  for (const [field, value] of Object.entries(fields)) {
    if (value === undefined || raw[field] !== undefined) continue;
    next[field] = value;
    notes.push(`已按报价 ${String(raw.offer)} 补齐 ${mode}.${field}`);
  }
  return { value: notes.length > 0 ? next : raw, notes };
}

/** 判断交易与抽取共用唯一名称映射；仅明确引用的报价能补全其已有条件。 */
export function normalizeBuyIds(
  raw: unknown,
  lookup: IdLookup,
): { readonly value: unknown; readonly notes: readonly string[] } {
  if (Array.isArray(raw)) {
    const rows = raw.map((proposal) => normalizeBuyIds(proposal, lookup));
    return { value: rows.map((row) => row.value), notes: rows.flatMap((row) => row.notes) };
  }
  if (typeof raw !== "object" || raw === null) return { value: raw, notes: [] };
  const hydrated = hydrateOfferFields(raw as Record<string, unknown>, lookup, "buy");
  const proposal = hydrated.value;
  const next = { ...proposal };
  const notes: string[] = [...hydrated.notes];
  const replace = (field: string, index: NameIndex) => {
    const mapped = resolveUnique(next[field], index);
    if (!mapped) return;
    next[field] = mapped;
    notes.push(`已将 buy.${field}「${String(proposal[field])}」归一为 id ${mapped}`);
  };
  const cyberware =
    proposal.cyberware !== undefined ||
    proposal.operation !== undefined ||
    proposal.serviceOrder !== undefined;
  replace("with", cyberware ? lookup.clinics : proposal.gunsmith ? lookup.shops : lookup.providers);
  replace("destination", lookup.locations);
  replace("item", lookup.items);
  replace("cyberware", lookup.cyberware);
  replace("weapon", lookup.items);
  replace("mod", lookup.items);
  replace("replace", proposal.gunsmith ? lookup.items : lookup.cyberware);
  return { value: notes.length > 0 ? next : raw, notes };
}

/** 需要引用已有 NPC 卡 id 的指令集合 */
export const EXISTING_NPC_ID_COMMANDS = new Set([
  "meet",
  "memory",
  "npcDeath",
  "doing",
  "relation",
  "npcOutfit",
  "ledger",
  "ledgerSettle",
  "learn",
  "npcHurt",
  "npcHeal",
  "npcGear",
  "npcChrome",
  "npcHumanity",
  "npcScan",
  "npcCompanion",
  "npcBehavior",
  "npcUpdate",
  "npcHack",
]);

/** 确定性归一单条指令里的唯一精确名称/外号/大小写偏差，零模糊猜测。 */
export function normalizeChangeIds(
  raw: unknown,
  lookup: IdLookup,
  normalizeNpcCreationId = true,
): { readonly value: unknown; readonly notes: readonly string[] } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { value: raw, notes: [] };
  }
  const src = raw as Record<string, unknown>;
  const type = typeof src.type === "string" ? src.type : undefined;
  if (!type) return { value: raw, notes: [] };

  const hydrated =
    type === "trade" || type === "gunsmith" || type === "cyberware"
      ? hydrateOfferFields(src, lookup, type)
      : { value: src, notes: [] };
  let next: Record<string, unknown> | undefined =
    hydrated.value === src ? undefined : hydrated.value;
  const notes: string[] = [...hydrated.notes];
  if (
    type === "cyberware.service" &&
    typeof src.request === "object" &&
    src.request !== null &&
    !Array.isArray(src.request)
  ) {
    const request = hydrateOfferFields(src.request as Record<string, unknown>, lookup, "cyberware");
    if (request.value !== src.request) next = { ...src, request: request.value };
    notes.push(...request.notes);
  }
  const replaceField = (field: string, index: NameIndex, label: string) => {
    const target = next ?? src;
    const mapped = resolveUnique(target[field], index);
    if (!mapped) return;
    const before = String(target[field]);
    if (!next) next = { ...src };
    next[field] = mapped;
    notes.push(`已将 ${type}.${field}「${before}」归一为${label} id ${mapped}`);
  };
  const replaceNestedField = (parent: string, field: string, index: NameIndex, label: string) => {
    const value = (next ?? src)[parent];
    if (typeof value !== "object" || value === null || Array.isArray(value)) return;
    const object = value as Record<string, unknown>;
    const mapped = resolveUnique(object[field], index);
    if (!mapped) return;
    if (!next) next = { ...src };
    next[parent] = { ...object, [field]: mapped };
    notes.push(
      `已将 ${type}.${parent}.${field}「${String(object[field])}」归一为${label} id ${mapped}`,
    );
  };
  const replaceNpcRows = (field: string) => {
    const rows = src[field];
    if (!Array.isArray(rows)) return;
    let changed = false;
    const mapped = rows.map((row: unknown) => {
      if (typeof row !== "object" || row === null || Array.isArray(row)) return row;
      const value = row as Record<string, unknown>;
      const id = resolveUnique(value.npc, lookup.npcs);
      if (!id) return row;
      changed = true;
      notes.push(`已将 ${type}.${field}.npc「${String(value.npc)}」归一为人物 id ${id}`);
      return { ...value, npc: id };
    });
    if (changed) {
      if (!next) next = { ...src };
      next[field] = mapped;
    }
  };

  if (
    (type === "npc" && normalizeNpcCreationId) ||
    type === "phoneContact" ||
    EXISTING_NPC_ID_COMMANDS.has(type)
  ) {
    replaceField("id", lookup.npcs, "人物");
  }
  replaceField("npc", lookup.npcs, "人物");
  if (type === "jobOffer") replaceField("fixer", lookup.npcs, "人物");
  if (type === "trade") replaceField("with", lookup.providers, "交易方");
  if (type === "commerce.offer" || type === "commerce.service") {
    replaceField("seller", lookup.providers, "交易方");
  }
  if (type === "commerce.offer") {
    if (src.kind === "item" || src.kind === "gunsmith") {
      replaceField("target", lookup.items, "物品");
      if (src.kind === "gunsmith") {
        replaceField("weapon", lookup.items, "物品");
        replaceField("replace", lookup.items, "物品");
      }
    } else if (src.kind === "cyberware") {
      replaceField("target", lookup.cyberware, "义体");
      replaceField("replace", lookup.cyberware, "义体");
    }
    replaceNestedField("party", "location", lookup.locations, "地点");
    if (
      src.kind === "gunsmith" &&
      src.action === "install" &&
      typeof src.id === "string" &&
      !lookup.storedOfferIds.has(src.id)
    ) {
      const offer = next ?? src;
      const defaults = {
        source: "shelf",
        lock: false,
        slot: typeof offer.target === "string" ? lookup.modSlots.get(offer.target) : undefined,
      };
      for (const [field, value] of Object.entries(defaults)) {
        if (offer[field] !== undefined || value === undefined) continue;
        if (!next) next = { ...src };
        next[field] = value;
        notes.push(`已按本轮新安装报价与实际配件定义补齐 commerce.offer.${field}`);
      }
    }
  }
  if (type.startsWith("phone.")) {
    replaceField("from", lookup.npcs, "人物");
    replaceField("to", lookup.npcs, "人物");
  }
  if (type === "combat") replaceNpcRows("foes");
  if (type === "jobEnd" || type === "jobPayment") replaceNpcRows("crewPayouts");
  if (type === "tie") {
    replaceField("a", lookup.npcs, "人物");
    replaceField("b", lookup.npcs, "人物");
  }
  if (type === "faction") {
    replaceField("id", lookup.factions, "势力");
    replaceField("rival", lookup.factions, "势力");
    replaceField("sponsor", lookup.npcs, "人物");
    replaceField("byNpc", lookup.npcs, "人物");
    replaceField("leaderNpc", lookup.npcs, "人物");
    replaceField("leadNpc", lookup.npcs, "人物");
  }
  if (type === "npc" || type === "npcUpdate") {
    replaceField("faction", lookup.factions, "势力");
    replaceField("home", lookup.locations, "地点");
    const body = (next ?? src).body;
    if (typeof body === "object" && body !== null && !Array.isArray(body)) {
      const b = body as Record<string, unknown>;
      let bodyChanged = false;
      let nextBody: Record<string, unknown> | undefined;
      if (Array.isArray(b.gear)) {
        const mappedGear = b.gear.map((g) => {
          const mapped = resolveUnique(g, lookup.items);
          if (mapped) {
            bodyChanged = true;
            notes.push(`已将 ${type}.body.gear「${String(g)}」归一为物品 id ${mapped}`);
            return mapped;
          }
          return g;
        });
        if (bodyChanged) nextBody = { ...b, gear: mappedGear };
      }
      if (Array.isArray(b.cyberware)) {
        let chromeChanged = false;
        const mappedChrome = b.cyberware.map((c) => {
          const mapped = resolveUnique(c, lookup.cyberware);
          if (mapped) {
            chromeChanged = true;
            notes.push(`已将 ${type}.body.cyberware「${String(c)}」归一为义体 id ${mapped}`);
            return mapped;
          }
          return c;
        });
        if (chromeChanged) {
          bodyChanged = true;
          nextBody = { ...(nextBody ?? b), cyberware: mappedChrome };
        }
      }
      if (bodyChanged && nextBody) {
        if (!next) next = { ...src };
        next.body = nextBody;
      }
    }
  }
  if (
    type === "world" ||
    type === "npc" ||
    type === "meet" ||
    type === "doing" ||
    type === "tension"
  ) {
    replaceField("location", lookup.locations, "地点");
  }
  if (type === "item" || type === "npcGear" || type === "trade") {
    const field = type === "item" ? "id" : "item";
    replaceField(field, lookup.items, "物品");
  }
  if (type === "weaponHold" && Array.isArray(src.weapons)) {
    let changed = false;
    const mappedWeapons = src.weapons.map((w) => {
      const mapped = resolveUnique(w, lookup.items);
      if (mapped) {
        changed = true;
        notes.push(`已将 weaponHold.weapons「${String(w)}」归一为物品 id ${mapped}`);
        return mapped;
      }
      return w;
    });
    if (changed) {
      if (!next) next = { ...src };
      next.weapons = mappedWeapons;
    }
  }
  if (type === "npcChrome") {
    replaceField("cyberware", lookup.cyberware, "义体");
  }
  if (type === "cyberware") {
    replaceField("id", lookup.cyberware, "义体");
    replaceField("replace", lookup.cyberware, "义体");
    replaceField("doc", lookup.clinics, "诊所");
  }
  if (type === "cyberware.service") {
    replaceNestedField("request", "id", lookup.cyberware, "义体");
    replaceNestedField("request", "replace", lookup.cyberware, "义体");
    replaceNestedField("request", "doc", lookup.clinics, "诊所");
  }
  if (type === "cyberware.part") {
    replaceField("model", lookup.cyberware, "义体");
    replaceField("location", lookup.locations, "地点");
    if (src.action === "takeStock") replaceField("from", lookup.clinics, "诊所");
  }
  if (type === "cyberware.clinic" || type === "cyberware.supply") {
    replaceField("doc", lookup.clinics, "诊所");
  }
  if (type === "gunsmith") {
    replaceField("weapon", lookup.items, "物品");
    replaceField("mod", lookup.items, "物品");
    replaceField("replace", lookup.items, "物品");
    replaceField("shop", lookup.shops, "商店");
  }
  if (type === "itemPlace") {
    replaceField("item", lookup.items, "物品");
  }
  if (type === "home") {
    replaceField("location", lookup.locations, "地点");
  }
  if (type === "jobOffer") {
    replaceField("location", lookup.locations, "地点");
  }

  return { value: next ?? raw, notes };
}

/** 场景摘要与事实锚点也沿用同一规范人物 id，避免建卡合并后把记忆当作未知人物丢弃。 */
export function normalizeMemoryNpcIds(raw: unknown, lookup: IdLookup): unknown {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return raw;
  const src = raw as Record<string, unknown>;
  let next: Record<string, unknown> | undefined;
  if (Array.isArray(src.people)) {
    const people = src.people.map((id: unknown) => resolveUnique(id, lookup.npcs) ?? id);
    if (people.some((id, index) => id !== (src.people as unknown[])[index])) {
      next = { ...src, people: [...new Set(people)] };
    }
  }
  if (Array.isArray(src.anchors)) {
    const anchors = src.anchors.map((anchor: unknown) => normalizeMemoryNpcIds(anchor, lookup));
    if (anchors.some((anchor, index) => anchor !== (src.anchors as unknown[])[index])) {
      next = { ...(next ?? src), anchors };
    }
  }
  return next ?? raw;
}

export interface IdRuleIssue {
  readonly key: string;
  readonly raw: Record<string, unknown>;
  readonly error: string;
  readonly kind: "npc" | "location" | "faction" | "cyberware" | "item";
  readonly paths: readonly RepairPath[];
}

/** 落盘前轻量规则预检：提前抓出引用不存在的实体 id，供单次精准语义修复挽回。 */
export function findIdRuleIssues(
  validated: ReadonlyMap<string, unknown>,
  lookup: IdLookup,
  world: WorldState,
  data: Readonly<Record<string, unknown>> = {},
): { readonly issues: readonly IdRuleIssue[]; readonly candidates: string } {
  const issues: IdRuleIssue[] = [];
  const needKinds = new Set<IdRuleIssue["kind"]>();

  for (const [key, value] of validated) {
    if (!key.startsWith("changes[")) continue;
    if (typeof value !== "object" || value === null) continue;
    const cmd = value as Command & Record<string, unknown>;
    const type = cmd.type;
    const errors: string[] = [];
    const paths: RepairPath[] = [];
    let firstKind: IdRuleIssue["kind"] | undefined;
    const add = (kind: IdRuleIssue["kind"], path: RepairPath, error: string): void => {
      firstKind ??= kind;
      needKinds.add(kind);
      paths.push(path);
      errors.push(error);
    };

    if (
      EXISTING_NPC_ID_COMMANDS.has(type) &&
      typeof cmd.id === "string" &&
      !lookup.npcs.ids.has(cmd.id)
    ) {
      add(
        "npc",
        ["id"],
        `没有 id 为 ${cmd.id} 的人物卡；id 必须填已有的人物卡 id（不能填事件 slug）`,
      );
    }

    if (type === "tie") {
      for (const field of ["a", "b"] as const)
        if (typeof cmd[field] === "string" && !lookup.npcs.ids.has(cmd[field]))
          add("npc", [field], `tie 引用了不存在的人物卡：${field}=${cmd[field]}`);
    }

    if (
      (type === "npc" || type === "meet") &&
      typeof cmd.location === "string" &&
      lookup.locations.ids.size > 0 &&
      !lookup.locations.ids.has(cmd.location)
    ) {
      add(
        "location",
        ["location"],
        `人物出场地点未登记或名称不唯一：${cmd.location}；填写已有地点 id，新地点先用 world.location 对象登记`,
      );
    }

    if (type === "faction" && typeof cmd.id === "string" && !lookup.factions.ids.has(cmd.id)) {
      add("faction", ["id"], `没有 id 为 ${cmd.id} 的势力`);
    }

    if (
      type === "npcChrome" &&
      typeof cmd.cyberware === "string" &&
      !lookup.cyberware.ids.has(cmd.cyberware)
    ) {
      add("cyberware", ["cyberware"], `义体表中没有 id 为 ${cmd.cyberware} 的义体`);
    }

    if (type === "npcGear" && typeof cmd.item === "string" && !lookup.items.ids.has(cmd.item)) {
      add("item", ["item"], `物品表中没有 id 为 ${cmd.item} 的物品`);
    }
    if (firstKind) issues.push({ key, raw: cmd, error: errors.join("；"), kind: firstKind, paths });
  }

  if (issues.length === 0) return { issues, candidates: "" };

  const sections: string[] = [];
  if (needKinds.has("npc")) {
    const clock = WorldClockStateSchema.parse(stateOf(world, "world"));
    const stage = { location: clock.location, sceneStartedAt: clock.sceneStartedAt };
    const npcs = Object.values(NpcStateSchema.parse(stateOf(world, "npc")).npcs).sort(
      (a, b) =>
        Number(onStage(b, stage)) - Number(onStage(a, stage)) ||
        Number(b.met) - Number(a.met) ||
        (b.lastSeenAt ?? -1) - (a.lastSeenAt ?? -1),
    );
    const list = npcs
      .slice(0, 80)
      .map((n) => `${n.id}（${n.name}${n.alias ? `/${n.alias}` : ""}，${n.role}）`)
      .join("；");
    sections.push(`【可用人物卡 id】${list || "（无）"}`);
  }
  if (needKinds.has("faction")) {
    const parsed = FactionCatalogSchema.safeParse(data.factions);
    if (parsed.success) {
      sections.push(`【可用势力 id】${parsed.data.map((f) => `${f.id}（${f.name}）`).join("；")}`);
    }
  }
  if (needKinds.has("location")) {
    const names = new Map<string, string>();
    for (const [alias, id] of lookup.locations.exactToId) {
      if (alias !== id.toLowerCase() && !names.has(id)) names.set(id, alias);
    }
    const list = [...lookup.locations.ids]
      .map((id) => (names.has(id) ? `${id}（${names.get(id)}）` : id))
      .join("；");
    sections.push(`【可用地点 id】${list}`);
  }
  if (needKinds.has("cyberware")) {
    const list = [...cyberwareCatalog(data).values()].map((c) => `${c.id}（${c.name}）`).join("、");
    sections.push(`【可用义体 id】${list}`);
  }
  if (needKinds.has("item")) {
    const list = [...itemCatalog(data).values()].map((it) => `${it.id}（${it.name}）`).join("、");
    sections.push(`【可用物品 id】${list}`);
  }

  return { issues, candidates: sections.join("\n") };
}
