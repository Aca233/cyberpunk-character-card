import type { z } from "zod";
import type { WorldState } from "../kernel/world";
import { validateInventoryAssets } from "./assets";
import { type OperationStateId, operationStateSchemas } from "./operation-state";
import { DOMAIN_IDS, type DomainId, domainSchemas } from "./schema";
import { equalDomainValue, isFrozenJson, type JsonObject, objectOf, omitKeys } from "./values";

const validatedNpcCards = new WeakSet<object>();
const validatedSocietyPeople = new WeakSet<object>();
const validatedSocietyState = new WeakSet<object>();
const validatedOperationInputs = new WeakSet<object>();
const validatedOperationByTag = new Map<string, WeakSet<object>>();

function opCacheFor(id: string): WeakSet<object> {
  let set = validatedOperationByTag.get(id);
  if (!set) {
    set = new WeakSet<object>();
    validatedOperationByTag.set(id, set);
  }
  return set;
}

function validateImmutableEntry<S extends z.ZodType>(
  schema: S,
  cache: WeakSet<object>,
  value: unknown,
):
  | { readonly ok: true; readonly data: z.output<S> }
  | { readonly ok: false; readonly message: string } {
  const immutable = typeof value === "object" && value !== null && isFrozenJson(value);
  if (immutable && cache.has(value)) return { ok: true, data: value as z.output<S> };
  const parsed = schema.safeParse(value);
  if (!parsed.success) return { ok: false, message: parsed.error.message };
  if (!equalDomainValue(value, parsed.data)) {
    return { ok: false, message: "含未知字段或缺少当前必填字段" };
  }
  if (immutable) {
    cache.add(value);
    return { ok: true, data: value as z.output<S> };
  }
  return { ok: true, data: parsed.data };
}

const npcCardBaseSchema = operationStateSchemas.npc.shape.npcs.valueType;
const societyPersonBaseSchema = domainSchemas.society.shape.people.valueType;
const seedTagsSchema = operationStateSchemas.npc.shape.seedTags;
const factionsStateSchema = domainSchemas.society.shape.factions;
const vendettaArchiveSchema = domainSchemas.society.shape.vendettaArchive;
const recentCombatantsSchema = domainSchemas.society.shape.recentCombatants;
const stringArraySchema = domainSchemas.society.shape.peopleOrder;

function parseNpcInputFast(value: unknown): JsonObject {
  const immutable = typeof value === "object" && value !== null && isFrozenJson(value);
  if (immutable && validatedOperationInputs.has(value)) return objectOf(value);
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("操作 npc 的当前输入结构损坏：应为对象");
  }
  const obj = value as JsonObject;
  for (const key of Object.keys(obj)) {
    if (key !== "npcs" && key !== "seedTags") {
      throw new Error("操作 npc 的输入含未知字段或缺少当前必填字段");
    }
  }
  if (!Object.hasOwn(obj, "npcs")) {
    throw new Error("操作 npc 的当前输入结构损坏：缺少 npcs");
  }
  const rawNpcs = obj.npcs;
  if (typeof rawNpcs !== "object" || rawNpcs === null || Array.isArray(rawNpcs)) {
    throw new Error("操作 npc 的当前输入结构损坏：npcs 应为对象");
  }
  const parsedNpcs: Record<string, unknown> = {};
  for (const [key, card] of Object.entries(rawNpcs)) {
    const res = validateImmutableEntry(npcCardBaseSchema, validatedNpcCards, card);
    if (!res.ok) throw new Error(`操作 npc 的当前输入结构损坏：${res.message}`);
    parsedNpcs[key] = res.data;
  }
  let parsedSeedTags: unknown;
  const hasSeedTags = Object.hasOwn(obj, "seedTags");
  if (hasSeedTags) {
    const st = seedTagsSchema.safeParse(obj.seedTags);
    if (!st.success) throw new Error(`操作 npc 的当前输入结构损坏：${st.error.message}`);
    if (!equalDomainValue(obj.seedTags, st.data)) {
      throw new Error("操作 npc 的输入含未知字段或缺少当前必填字段");
    }
    parsedSeedTags = st.data;
  }
  const result = hasSeedTags
    ? { npcs: parsedNpcs, seedTags: parsedSeedTags }
    : { npcs: parsedNpcs };
  if (!immutable) {
    if (!equalDomainValue(value, result)) {
      throw new Error("操作 npc 的输入含未知字段或缺少当前必填字段");
    }
    return result;
  }
  validatedOperationInputs.add(value);
  return obj;
}

export function parseOperationState(id: string, value: unknown): JsonObject {
  if (!Object.hasOwn(operationStateSchemas, id)) throw new Error(`未知操作输入：${id}`);
  if (id === "npc") return parseNpcInputFast(value);
  const immutable = typeof value === "object" && value !== null && isFrozenJson(value);
  if (immutable && opCacheFor(id).has(value)) return objectOf(value);
  const schema = operationStateSchemas[id as OperationStateId];
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new Error(`操作 ${id} 的当前输入结构损坏：${parsed.error.message}`);
  if (!equalDomainValue(value, parsed.data)) {
    throw new Error(`操作 ${id} 的输入含未知字段或缺少当前必填字段`);
  }
  if (immutable) {
    opCacheFor(id).add(value);
    return objectOf(value);
  }
  return objectOf(parsed.data);
}

function validateSocietyFast(value: unknown): void {
  const immutable = typeof value === "object" && value !== null && isFrozenJson(value);
  if (immutable && validatedSocietyState.has(value)) return;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("领域 society 状态损坏：应为对象");
  }
  const state = value as JsonObject;
  const allowed = new Set([
    "people",
    "peopleOrder",
    "personalArcOrder",
    "seedTags",
    "factions",
    "vendettaOrder",
    "vendettaArchive",
    "recentCombatants",
  ]);
  for (const key of Object.keys(state)) {
    if (!allowed.has(key)) throw new Error("领域 society 含未知字段或缺少当前必填字段");
  }
  for (const req of [
    "people",
    "peopleOrder",
    "personalArcOrder",
    "factions",
    "vendettaOrder",
    "vendettaArchive",
    "recentCombatants",
  ]) {
    if (!Object.hasOwn(state, req)) throw new Error(`领域 society 状态损坏：缺少 ${req}`);
  }
  const rawPeople = state.people;
  if (typeof rawPeople !== "object" || rawPeople === null || Array.isArray(rawPeople)) {
    throw new Error("领域 society 状态损坏：people 应为对象");
  }
  const people = rawPeople as JsonObject;
  const cardKeys = new Set<string>();
  const arcKeys = new Set<string>();
  const vendettaKeys = new Set<string>();
  for (const [key, raw] of Object.entries(people)) {
    if (!key.startsWith("npc:")) throw new Error("人物聚合身份无效");
    const npcId = key.slice(4);
    const personImmutable = typeof raw === "object" && raw !== null && isFrozenJson(raw);
    if (!personImmutable || !validatedSocietyPeople.has(raw)) {
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        throw new Error("领域 society 状态损坏：人物聚合应为对象");
      }
      const pObj = raw as JsonObject;
      const pKeys = Object.keys(pObj);
      if (pKeys.length === 0) throw new Error("领域 society 状态损坏：人物聚合不能为空");
      for (const pk of pKeys) {
        if (pk !== "card" && pk !== "personalArc" && pk !== "vendetta") {
          throw new Error("领域 society 含未知字段或缺少当前必填字段");
        }
      }
      if (Object.hasOwn(pObj, "card") && pObj.card !== undefined) {
        const res = validateImmutableEntry(npcCardBaseSchema, validatedNpcCards, pObj.card);
        if (!res.ok) throw new Error(`领域 society 状态损坏：${res.message}`);
      }
      if (Object.hasOwn(pObj, "personalArc") || Object.hasOwn(pObj, "vendetta")) {
        const full = societyPersonBaseSchema.safeParse(pObj);
        if (!full.success) throw new Error(`领域 society 状态损坏：${full.error.message}`);
        if (!equalDomainValue(pObj, full.data)) {
          throw new Error("领域 society 含未知字段或缺少当前必填字段");
        }
      }
      if (personImmutable) validatedSocietyPeople.add(raw);
    }
    const person = raw as JsonObject;
    if (Object.hasOwn(person, "card")) cardKeys.add(npcId);
    if (Object.hasOwn(person, "personalArc")) arcKeys.add(npcId);
    if (Object.hasOwn(person, "vendetta")) {
      vendettaKeys.add(npcId);
      if (person.vendetta !== undefined && objectOf(person.vendetta).npc !== npcId) {
        throw new Error("人物宿敌与所属人物身份不一致");
      }
    }
  }
  for (const [order, actualKeys] of [
    ["peopleOrder", cardKeys],
    ["personalArcOrder", arcKeys],
    ["vendettaOrder", vendettaKeys],
  ] as const) {
    const parsedOrder = stringArraySchema.safeParse(state[order]);
    if (!parsedOrder.success) {
      throw new Error(`领域 society 状态损坏：${parsedOrder.error.message}`);
    }
    const keys = parsedOrder.data;
    if (keys.length !== actualKeys.size) throw new Error(`人物聚合的 ${order} 索引不一致`);
    const seen = new Set<string>();
    for (const key of keys) {
      if (!actualKeys.has(key) || seen.has(key)) throw new Error(`人物聚合的 ${order} 索引不一致`);
      seen.add(key);
    }
  }
  if (Object.hasOwn(state, "seedTags")) {
    const st = seedTagsSchema.safeParse(state.seedTags);
    if (!st.success || !equalDomainValue(state.seedTags, st.data)) {
      throw new Error("领域 society 状态损坏：seedTags 无效");
    }
  }
  const f = factionsStateSchema.safeParse(state.factions);
  if (!f.success || !equalDomainValue(state.factions, f.data)) {
    throw new Error("领域 society 状态损坏：factions 无效");
  }
  const va = vendettaArchiveSchema.safeParse(state.vendettaArchive);
  if (!va.success || !equalDomainValue(state.vendettaArchive, va.data)) {
    throw new Error("领域 society 状态损坏：vendettaArchive 无效");
  }
  const rc = recentCombatantsSchema.safeParse(state.recentCombatants);
  if (!rc.success || !equalDomainValue(state.recentCombatants, rc.data)) {
    throw new Error("领域 society 状态损坏：recentCombatants 无效");
  }
  if (!immutable) {
    const second = domainSchemas.society.safeParse(value);
    if (!second.success || !equalDomainValue(value, second.data)) {
      throw new Error("领域 society 含未知字段或缺少当前必填字段");
    }
    return;
  }
  validatedSocietyState.add(value);
}

function checkPrefixedRows(
  domainId: DomainId,
  state: JsonObject,
  name: string,
  kinds: readonly string[],
  indexed = false,
): void {
  const table = objectOf(state[name]);
  for (const [key, raw] of Object.entries(table)) {
    const row = objectOf(raw);
    const kind = String(row.kind);
    if (
      !kinds.includes(kind) ||
      !key.startsWith(`${kind}:`) ||
      (indexed && !/^\d+$/.test(key.slice(kind.length + 1)))
    ) {
      throw new Error(`领域 ${domainId}.${name} 的身份索引不一致：${key}`);
    }
  }
  if (indexed) {
    for (const kind of kinds) {
      const indices = Object.keys(table)
        .filter((key) => key.startsWith(`${kind}:`))
        .map((key) => Number(key.slice(kind.length + 1)))
        .sort((a, b) => a - b);
      if (indices.some((val, index) => val !== index)) {
        throw new Error(`领域 ${domainId}.${name} 的 ${kind} 顺序索引不连续`);
      }
    }
  }
}

function orderedStreetRumors(raw: unknown): unknown[] {
  return Object.entries(objectOf(raw))
    .filter(([key]) => key.startsWith("street:"))
    .sort(([a], [b]) => Number(a.slice(7)) - Number(b.slice(7)))
    .map(([, row]) => objectOf(row).value);
}

export function validateDomainState(id: DomainId, value: unknown): void {
  if (id === "society") {
    validateSocietyFast(value);
    return;
  }
  const parsed = domainSchemas[id].safeParse(value);
  if (!parsed.success) throw new Error(`领域 ${id} 状态损坏：${parsed.error.message}`);
  if (!equalDomainValue(value, parsed.data)) {
    throw new Error(`领域 ${id} 含未知字段或缺少当前必填字段`);
  }
  const state = objectOf(value);
  if (id === "inventory") validateInventoryAssets(state.assets, state.assetOrder, state.partOrder);
  if (id === "commerce") {
    checkPrefixedRows(id, state, "merchants", ["shop", "clinic"]);
    checkPrefixedRows(id, state, "orders", ["shop", "cyberware"]);
  }
  if (id === "worldSim") {
    checkPrefixedRows(id, state, "rumors", ["street", "combat"], true);
    // Preserve the source fact-index refinement after changing the rumor container shape.
    const cityCheck = {
      ...omitKeys(state, ["scheduler", "rumors"]),
      rumors: orderedStreetRumors(state.rumors),
    };
    const cityParsed = operationStateSchemas.city.safeParse(cityCheck);
    if (!cityParsed.success) {
      throw new Error(`操作 city 的当前输入结构损坏：${cityParsed.error.message}`);
    }
    if (!equalDomainValue(cityCheck, cityParsed.data)) {
      throw new Error("操作 city 的输入含未知字段或缺少当前必填字段");
    }
  }
  if (id === "memory") {
    checkPrefixedRows(id, state, "anchors", ["fact", "note", "deadline"]);
    for (const kind of ["note", "deadline"]) {
      const indices = Object.keys(objectOf(state.anchors))
        .filter((key) => key.startsWith(`${kind}:`))
        .map((key) => key.slice(kind.length + 1))
        .sort((a, b) => Number(a) - Number(b));
      if (indices.some((val, index) => val !== String(index))) {
        throw new Error(`记忆领域的 ${kind} 顺序索引不连续`);
      }
    }
  }
  if (id === "tactical") {
    const sites = objectOf(state.sites);
    if (Object.keys(sites).some((key) => !key.startsWith("site:"))) {
      throw new Error("现场聚合身份无效");
    }
    for (const [order, property] of [
      ["alertOrder", "alert"],
      ["situationOrder", "situation"],
    ] as const) {
      const keys = state[order] as string[];
      const actual = Object.entries(sites)
        .filter(([, row]) => Object.hasOwn(objectOf(row), property))
        .map(([key]) => key.slice(5));
      const actualKeys = new Set(actual);
      if (
        new Set(keys).size !== keys.length ||
        keys.length !== actual.length ||
        keys.some((key) => !actualKeys.has(key))
      ) {
        throw new Error(`现场聚合的 ${order} 索引不一致`);
      }
    }
  }
}

export function validateDomainWorld(world: WorldState): void {
  if (!Number.isInteger(world.time)) throw new Error("游戏时间必须是整数分钟");
  const keys = Object.keys(world.slices);
  if (keys.length !== DOMAIN_IDS.length || keys.some((key) => !Object.hasOwn(domainSchemas, key))) {
    throw new Error("世界状态必须包含当前版本的14个领域");
  }
  for (const id of DOMAIN_IDS) validateDomainState(id, world.slices[id]);
}
