import {
  type AssetLedger,
  cyberwareAssetFields,
  cyberwareAssetState,
  type InventoryAssetOrder,
  inventoryAssetFields,
  inventoryAssetState,
} from "./assets";
import { type OperationStateId, operationStateSchemas } from "./operation-state";
import type { DomainId } from "./schema";
import { parseOperationState } from "./validate";
import { equalDomainValue, type JsonObject, objectOf, omitKeys } from "./values";

export interface OwnedField {
  readonly owner: DomainId;
  readonly path: readonly string[];
  readonly value: unknown;
}

/**
 * Single declarative source of truth for whole-slice operation mappings.
 * Drives writes (`operationFields`), reads (`readOperation`), fast-path diffs,
 * ownership checks (`ownsOperationField`), and single-owner query caching (`SINGLE_OWNER_OF`).
 */
export const WHOLE_MAPPINGS = {
  character: ["character", "profile"],
  economy: ["character", "wallet"],
  health: ["body", "health"],
  humanity: ["body", "neural"],
  psychosis: ["body", "psychosis"],
  trauma: ["body", "trauma"],
  safehouse: ["inventory", "homes"],
  travel: ["inventory", "mobility"],
  factions: ["society", "factions"],
  jobs: ["jobs", "contracts"],
  sidegigs: ["jobs", "activities"],
  logistics: ["commerce", "logistics"],
  hacking: ["netspace", "hacking"],
  shards: ["netspace", "shards"],
  braindance: ["netspace", "braindance"],
  heat: ["law", "wanted"],
  ncpd: ["law", "incidents"],
  threads: ["worldSim", "scheduler"],
  fallout: ["memory", "working", "fallout"],
  chronicle: ["memory", "chapters"],
} as const satisfies Partial<Record<OperationStateId, readonly [DomainId, ...string[]]>>;

export type WholeOperationId = keyof typeof WHOLE_MAPPINGS;

export function isWholeOperation(id: string): id is WholeOperationId {
  return Object.hasOwn(WHOLE_MAPPINGS, id);
}

/** Single-owner operations whose read projection depends on exactly one domain slice. */
export const SINGLE_OWNER_OF: Partial<Record<OperationStateId, DomainId>> = {
  ...(Object.fromEntries(
    Object.entries(WHOLE_MAPPINGS).map(([op, [owner]]) => [op, owner]),
  ) as Partial<Record<OperationStateId, DomainId>>),
  npc: "society",
  arcs: "society",
  nemesis: "society",
  stealth: "tactical",
  tension: "tactical",
  city: "worldSim",
  commerce: "commerce",
  phone: "phone",
  memory: "memory",
  notes: "memory",
};

const INVENTORY_ASSET_KEYS = new Set([
  "objects",
  "backpack",
  "clothing",
  "healing",
  "grenade",
  "placed",
]);
const INVENTORY_NON_GEAR_KEYS = new Set([
  ...INVENTORY_ASSET_KEYS,
  "merchants",
  "supplyOrders",
  "nextSupply",
]);
const WORLD_SPLIT_KEYS = new Set(["deadlines", "blackLaceDoses", "blackLaceActiveUntil"]);

function readSlice(slices: Readonly<Record<string, unknown>>, id: DomainId): JsonObject {
  return objectOf(slices[id]);
}

function partitionRows(raw: unknown, kind: string): JsonObject {
  const prefix = `${kind}:`;
  return Object.fromEntries(
    Object.entries(objectOf(raw))
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, row]) => [key.slice(prefix.length), objectOf(row).value]),
  );
}

function orderedRows(raw: unknown, kind: string): unknown[] {
  return Object.entries(partitionRows(raw, kind))
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([, value]) => value);
}

/** Field-level ownership is the only bridge from application DTOs to persistent domains. */
export function operationFields(id: string, raw: unknown): readonly OwnedField[] {
  const value = parseOperationState(id, raw);
  const out: OwnedField[] = [];
  const put = (owner: DomainId, path: readonly string[], entry: unknown) =>
    out.push({ owner, path, value: entry });
  const rows = (owner: DomainId, path: string, kind: string, entries: unknown) => {
    for (const [key, item] of Object.entries(objectOf(entries))) {
      put(owner, [path, `${kind}:${key}`], { kind, value: item });
    }
  };
  const indexed = (owner: DomainId, path: string, kind: string, entries: unknown) => {
    if (!Array.isArray(entries)) throw new Error(`${id}.${path} 应为数组`);
    for (const [index, item] of entries.entries()) {
      put(owner, [path, `${kind}:${index}`], { kind, value: item });
    }
  };
  if (isWholeOperation(id)) {
    const [owner, ...path] = WHOLE_MAPPINGS[id];
    put(owner, path, id === "safehouse" ? value.homes : value);
    return out;
  }
  switch (id) {
    case "world":
      for (const [key, item] of Object.entries(value)) {
        if (key === "deadlines") {
          for (const [index, deadline] of (item as unknown[]).entries()) {
            const entry = objectOf(deadline);
            put("memory", ["anchors", `deadline:${index}`], {
              kind: "deadline",
              visibility: "player",
              dueAt: entry.due,
              value: omitKeys(entry, ["due"]),
            });
          }
        } else if (key === "blackLaceDoses" || key === "blackLaceActiveUntil") {
          put("body", ["drugs", key], item);
        } else {
          put("world", [key], item);
        }
      }
      break;
    case "inventory": {
      const physical = inventoryAssetFields(
        value as unknown as Parameters<typeof inventoryAssetFields>[0],
      );
      for (const [key, item] of Object.entries(physical.assets)) {
        put("inventory", ["assets", key], item);
      }
      put("inventory", ["assetOrder"], physical.order);
      for (const [key, item] of Object.entries(value)) {
        if (INVENTORY_ASSET_KEYS.has(key)) continue;
        if (key === "merchants") rows("commerce", "merchants", "shop", item);
        else if (key === "supplyOrders") rows("commerce", "orders", "shop", item);
        else if (key === "nextSupply") put("commerce", ["nextShopSupply"], item);
        else put("inventory", ["gear", key], item);
      }
      break;
    }
    case "cyberware":
      for (const [key, item] of Object.entries(value)) {
        if (key === "parts") {
          const parts = item as Parameters<typeof cyberwareAssetFields>[0];
          for (const [partId, entry] of Object.entries(cyberwareAssetFields(parts))) {
            put("inventory", ["assets", partId], entry);
          }
          put("inventory", ["partOrder"], Object.keys(parts));
        } else if (key === "clinics") rows("commerce", "merchants", "clinic", item);
        else if (key === "supplies") rows("commerce", "orders", "cyberware", item);
        else if (key === "services") put("commerce", ["surgeries"], item);
        else if (key === "debts") put("commerce", ["debts"], item);
        else if (key === "settled") put("commerce", ["cyberwareSettled"], item);
        else put("cyberware", [key], item);
      }
      break;
    case "npc":
      for (const [key, item] of Object.entries(objectOf(value.npcs))) {
        put("society", ["people", `npc:${key}`, "card"], item);
      }
      put("society", ["peopleOrder"], Object.keys(objectOf(value.npcs)));
      if (Object.hasOwn(value, "seedTags")) put("society", ["seedTags"], value.seedTags);
      break;
    case "arcs":
      for (const [key, item] of Object.entries(objectOf(value.arcs))) {
        put("society", ["people", `npc:${key}`, "personalArc"], item);
      }
      put("society", ["personalArcOrder"], Object.keys(objectOf(value.arcs)));
      break;
    case "nemesis":
      for (const item of value.nemeses as unknown[]) {
        put("society", ["people", `npc:${objectOf(item).npc}`, "vendetta"], item);
      }
      put(
        "society",
        ["vendettaOrder"],
        (value.nemeses as JsonObject[]).map((item) => item.npc),
      );
      put("society", ["vendettaArchive"], value.ended);
      put("society", ["recentCombatants"], value.recent);
      break;
    case "stealth":
    case "tension":
      for (const [key, item] of Object.entries(objectOf(value.sites))) {
        put("tactical", ["sites", `site:${key}`, id === "stealth" ? "alert" : "situation"], item);
      }
      put(
        "tactical",
        [id === "stealth" ? "alertOrder" : "situationOrder"],
        Object.keys(objectOf(value.sites)),
      );
      break;
    case "combat":
      for (const [key, item] of Object.entries(value)) {
        if (key === "rumors") indexed("worldSim", "rumors", "combat", item);
        else put("tactical", ["combat", key], item);
      }
      break;
    case "city":
      for (const [key, item] of Object.entries(value)) {
        if (key === "rumors") indexed("worldSim", "rumors", "street", item);
        else put("worldSim", [key], item);
      }
      break;
    case "commerce":
    case "phone":
      for (const [key, item] of Object.entries(value)) put(id, [key], item);
      break;
    case "memory":
      for (const [key, item] of Object.entries(value)) {
        if (key === "active" || key === "pending") put("memory", ["working", key], item);
        else if (key === "anchors") {
          for (const [anchor, entry] of Object.entries(objectOf(item))) {
            put("memory", ["anchors", `fact:${anchor}`], {
              kind: "fact",
              visibility: "player",
              value: entry,
            });
          }
        } else put("memory", [key], item);
      }
      break;
    case "notes":
      for (const [index, item] of (value.notes as unknown[]).entries()) {
        put("memory", ["anchors", `note:${index}`], {
          kind: "note",
          visibility: "gm",
          value: item,
        });
      }
      break;
    default:
      throw new Error(`操作输入没有字段所有者：${id}`);
  }
  return out;
}

/** A current operation DTO is a readonly query result, never another persistent owner. */
export function readOperation(slices: Readonly<Record<string, unknown>>, id: string): unknown {
  if (isWholeOperation(id)) {
    if (id === "safehouse") return { homes: readSlice(slices, "inventory").homes };
    const [owner, ...path] = WHOLE_MAPPINGS[id];
    let value: unknown = readSlice(slices, owner);
    for (const key of path) value = objectOf(value)[key];
    return value;
  }
  switch (id) {
    case "world": {
      const anchors = objectOf(readSlice(slices, "memory").anchors);
      const deadlines = Object.entries(anchors)
        .filter(([key]) => key.startsWith("deadline:"))
        .sort(([a], [b]) => Number(a.slice(9)) - Number(b.slice(9)))
        .map(([, raw]) => {
          const row = objectOf(raw);
          return { ...objectOf(row.value), due: row.dueAt };
        });
      return {
        ...readSlice(slices, "world"),
        ...objectOf(readSlice(slices, "body").drugs),
        deadlines,
      };
    }
    case "inventory": {
      const inventory = readSlice(slices, "inventory");
      const commerce = readSlice(slices, "commerce");
      return {
        ...objectOf(inventory.gear),
        ...inventoryAssetState(
          inventory.assets as AssetLedger,
          inventory.assetOrder as InventoryAssetOrder,
        ),
        merchants: partitionRows(commerce.merchants, "shop"),
        supplyOrders: partitionRows(commerce.orders, "shop"),
        nextSupply: commerce.nextShopSupply,
      };
    }
    case "cyberware": {
      const commerce = readSlice(slices, "commerce");
      const inventory = readSlice(slices, "inventory");
      return {
        ...readSlice(slices, "cyberware"),
        parts: cyberwareAssetState(
          inventory.assets as AssetLedger,
          inventory.partOrder as string[],
        ),
        settled: commerce.cyberwareSettled,
        debts: commerce.debts,
        clinics: partitionRows(commerce.merchants, "clinic"),
        services: commerce.surgeries,
        supplies: partitionRows(commerce.orders, "cyberware"),
      };
    }
    case "npc": {
      const society = readSlice(slices, "society");
      const people = objectOf(society.people);
      const npcs = Object.fromEntries(
        (society.peopleOrder as string[]).map((key) => [key, objectOf(people[`npc:${key}`]).card]),
      );
      return {
        npcs,
        ...(Object.hasOwn(society, "seedTags") ? { seedTags: society.seedTags } : {}),
      };
    }
    case "arcs": {
      const society = readSlice(slices, "society");
      const people = objectOf(society.people);
      return {
        arcs: Object.fromEntries(
          (society.personalArcOrder as string[]).map((key) => [
            key,
            objectOf(people[`npc:${key}`]).personalArc,
          ]),
        ),
      };
    }
    case "nemesis": {
      const society = readSlice(slices, "society");
      const people = objectOf(society.people);
      return {
        nemeses: (society.vendettaOrder as string[]).map(
          (key) => objectOf(people[`npc:${key}`]).vendetta,
        ),
        ended: society.vendettaArchive,
        recent: society.recentCombatants,
      };
    }
    case "stealth":
    case "tension": {
      const key = id === "stealth" ? "alert" : "situation";
      const tactical = readSlice(slices, "tactical");
      const sites = objectOf(tactical.sites);
      return {
        sites: Object.fromEntries(
          (tactical[id === "stealth" ? "alertOrder" : "situationOrder"] as string[]).map((site) => [
            site,
            objectOf(sites[`site:${site}`])[key],
          ]),
        ),
      };
    }
    case "combat":
      return {
        ...objectOf(readSlice(slices, "tactical").combat),
        rumors: orderedRows(readSlice(slices, "worldSim").rumors, "combat"),
      };
    case "city":
      return {
        ...omitKeys(readSlice(slices, "worldSim"), ["scheduler", "rumors"]),
        rumors: orderedRows(readSlice(slices, "worldSim").rumors, "street"),
      };
    case "commerce": {
      const commerce = readSlice(slices, "commerce");
      return { quotes: commerce.quotes, parties: commerce.parties, sessions: commerce.sessions };
    }
    case "phone":
      return readSlice(slices, "phone");
    case "memory": {
      const memory = readSlice(slices, "memory");
      const working = objectOf(memory.working);
      return {
        scenes: memory.scenes,
        edits: memory.edits,
        active: working.active,
        pending: working.pending,
        anchors: partitionRows(memory.anchors, "fact"),
        corrections: memory.corrections,
      };
    }
    case "notes":
      return { notes: orderedRows(readSlice(slices, "memory").anchors, "note") };
    default:
      throw new Error(`未知操作输入：${id}`);
  }
}

/** Validates internal event capabilities against immutable field ownership, never a global world. */
export function ownsOperationField(
  operation: string,
  owner: DomainId,
  path: readonly string[],
): boolean {
  if (isWholeOperation(operation)) {
    const [domain, ...prefix] = WHOLE_MAPPINGS[operation];
    return owner === domain && equalDomainValue(path, prefix);
  }
  const [a, b, c] = path;
  const exact = (...keys: string[]) => equalDomainValue(path, keys);
  const row = (table: string, kind: string) =>
    path.length === 2 && a === table && typeof b === "string" && b.startsWith(`${kind}:`);
  const shapeKeys = Object.keys(
    objectOf(
      (operationStateSchemas[operation as OperationStateId] as { shape?: unknown } | undefined)
        ?.shape ?? {},
    ),
  );
  switch (operation) {
    case "world":
      return (
        (owner === "world" &&
          path.length === 1 &&
          shapeKeys.includes(a as string) &&
          !WORLD_SPLIT_KEYS.has(a as string)) ||
        (owner === "body" &&
          a === "drugs" &&
          path.length === 2 &&
          (b === "blackLaceDoses" || b === "blackLaceActiveUntil")) ||
        (owner === "memory" && row("anchors", "deadline"))
      );
    case "inventory":
      return (
        (owner === "inventory" &&
          ((a === "gear" &&
            path.length === 2 &&
            shapeKeys.includes(b as string) &&
            !INVENTORY_NON_GEAR_KEYS.has(b as string)) ||
            ["item", "backpack", "worn", "quick", "placed"].some((kind) => row("assets", kind)) ||
            exact("assetOrder"))) ||
        (owner === "commerce" &&
          (row("merchants", "shop") || row("orders", "shop") || exact("nextShopSupply")))
      );
    case "cyberware":
      return (
        (owner === "cyberware" &&
          path.length === 1 &&
          ["installed", "behaviorChips", "boost"].includes(a as string)) ||
        (owner === "inventory" && (row("assets", "cyberware") || exact("partOrder"))) ||
        (owner === "commerce" &&
          (row("merchants", "clinic") ||
            row("orders", "cyberware") ||
            ["surgeries", "debts", "cyberwareSettled"].some((key) => exact(key))))
      );
    case "npc":
      return (
        owner === "society" &&
        ((a === "people" && path.length === 3 && b?.startsWith("npc:") === true && c === "card") ||
          exact("peopleOrder") ||
          exact("seedTags"))
      );
    case "arcs":
      return (
        owner === "society" &&
        ((a === "people" &&
          path.length === 3 &&
          b?.startsWith("npc:") === true &&
          c === "personalArc") ||
          exact("personalArcOrder"))
      );
    case "nemesis":
      return (
        owner === "society" &&
        ((a === "people" &&
          path.length === 3 &&
          b?.startsWith("npc:") === true &&
          c === "vendetta") ||
          ["vendettaOrder", "vendettaArchive", "recentCombatants"].some((key) => exact(key)))
      );
    case "stealth":
    case "tension":
      return (
        owner === "tactical" &&
        ((a === "sites" &&
          path.length === 3 &&
          b?.startsWith("site:") === true &&
          c === (operation === "stealth" ? "alert" : "situation")) ||
          exact(operation === "stealth" ? "alertOrder" : "situationOrder"))
      );
    case "combat":
      return (
        (owner === "tactical" &&
          a === "combat" &&
          path.length === 2 &&
          shapeKeys.includes(b as string) &&
          b !== "rumors") ||
        (owner === "worldSim" && row("rumors", "combat"))
      );
    case "city":
      return (
        owner === "worldSim" &&
        ((path.length === 1 && shapeKeys.includes(a as string) && a !== "rumors") ||
          row("rumors", "street"))
      );
    case "commerce":
    case "phone":
      return owner === operation && path.length === 1 && shapeKeys.includes(a as string);
    case "memory":
      return (
        owner === "memory" &&
        ((a === "working" && path.length === 2 && (b === "active" || b === "pending")) ||
          ["scenes", "edits", "corrections"].some((key) => exact(key)) ||
          row("anchors", "fact"))
      );
    case "notes":
      return owner === "memory" && row("anchors", "note");
    default:
      return false;
  }
}
