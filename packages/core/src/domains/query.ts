import type { WorldReadModel } from "../kernel/query";
import type { WorldState } from "../kernel/world";
import { operationFields, readOperation, SINGLE_OWNER_OF } from "./mapping";
import {
  initialOperationStates,
  type OperationStateId,
  operationStateSchemas,
} from "./operation-state";
import { DOMAIN_IDS, domainSchemas } from "./schema";
import { parseOperationState, validateDomainWorld } from "./validate";
import { copyDomainValue, freezeValue, isFrozenJson, type JsonObject, objectOf } from "./values";

function setField(target: JsonObject, path: readonly string[], value: unknown): void {
  const last = path[path.length - 1];
  if (last === undefined) throw new Error("领域写入路径不能为空");
  let parent = target;
  for (const key of path.slice(0, -1)) {
    if (!Object.hasOwn(parent, key)) parent[key] = {};
    parent = objectOf(parent[key]);
  }
  parent[last] = copyDomainValue(value);
}

/** One-time persistence conversion; rejects missing or unknown source facts instead of filling them. */
export function consolidateDomainWorld(flatWorld: WorldState): WorldState {
  const ids = Object.keys(operationStateSchemas);
  const keys = Object.keys(flatWorld.slices);
  if (
    keys.length !== ids.length ||
    keys.some((key) => !Object.hasOwn(operationStateSchemas, key))
  ) {
    throw new Error("旧世界必须完整包含34项当前事实，不能静默补初值");
  }
  const slices: Record<string, unknown> = {
    world: {},
    character: {},
    body: { drugs: {} },
    inventory: { gear: {}, assets: {} },
    cyberware: {},
    society: { people: {} },
    commerce: { merchants: {}, orders: {} },
    jobs: {},
    tactical: { combat: {}, sites: {} },
    netspace: {},
    law: {},
    worldSim: { rumors: {} },
    phone: {},
    memory: { working: {}, anchors: {} },
  };
  const seen = new Set<string>();
  for (const id of ids) {
    for (const field of operationFields(id, flatWorld.slices[id])) {
      const key = JSON.stringify([field.owner, ...field.path]);
      if (seen.has(key)) throw new Error(`旧事实的唯一身份重复：${key}`);
      seen.add(key);
      setField(objectOf(slices[field.owner]), field.path, field.value);
    }
  }
  const world = { time: flatWorld.time, slices };
  validateDomainWorld(world);
  return world;
}

/** Migration-only inverse, used to replay historical patch paths before converting every prefix. */
export function expandDomainWorld(world: WorldState): WorldState {
  validateDomainWorld(world);
  return {
    time: world.time,
    slices: Object.fromEntries(
      Object.keys(operationStateSchemas).map((id) => [
        id,
        copyDomainValue(parseOperationState(id, readOperation(world.slices, id))),
      ]),
    ),
  };
}

const queryCache = new WeakMap<Readonly<Record<string, unknown>>, Map<string, unknown>>();
const singleOwnerCache = new WeakMap<object, Map<string, unknown>>();

/** Current readonly application query; an operation never receives the canonical world. */
export function stateOf<T = unknown>(world: WorldReadModel, id: string): T {
  if (!Object.hasOwn(operationStateSchemas, id)) throw new Error(`未知操作输入：${id}`);
  if ("kind" in world) {
    if (
      world.kind !== "query-snapshot" ||
      typeof world.inputs !== "object" ||
      world.inputs === null ||
      Array.isArray(world.inputs)
    ) {
      throw new Error("当前用例查询必须提供显式 QuerySnapshot 输入");
    }
    if (!Object.hasOwn(world.inputs, id)) throw new Error(`当前用例未提供 ${id} 查询输入`);
    return world.inputs[id as OperationStateId] as T;
  }
  if (!("slices" in world)) throw new Error("当前查询必须提供14域世界或显式 QuerySnapshot 输入");
  const cacheable = isFrozenJson(world.slices);
  let cache = cacheable ? queryCache.get(world.slices) : undefined;
  if (!cache) {
    const owners = Object.keys(world.slices);
    if (
      owners.length !== DOMAIN_IDS.length ||
      owners.some((owner) => !Object.hasOwn(domainSchemas, owner))
    ) {
      throw new Error("当前查询只接受14域世界，旧状态须先显式迁移");
    }
    cache = new Map();
    if (cacheable) queryCache.set(world.slices, cache);
  }
  if (cache.has(id)) return cache.get(id) as T;
  const owner = SINGLE_OWNER_OF[id as OperationStateId];
  const ownerSlice = owner ? world.slices[owner] : undefined;
  if (owner && typeof ownerSlice === "object" && ownerSlice !== null && isFrozenJson(ownerSlice)) {
    let sliceCache = singleOwnerCache.get(ownerSlice);
    if (sliceCache?.has(id)) {
      const hit = sliceCache.get(id);
      cache.set(id, hit);
      return hit as T;
    }
    const built = freezeValue(copyDomainValue(readOperation(world.slices, id)));
    if (!sliceCache) {
      sliceCache = new Map();
      singleOwnerCache.set(ownerSlice, sliceCache);
    }
    sliceCache.set(id, built);
    cache.set(id, built);
    return built as T;
  }
  const built = freezeValue(copyDomainValue(readOperation(world.slices, id)));
  cache.set(id, built);
  return built as T;
}

let initial: WorldState | undefined;
export function initialDomainWorld(time: number): WorldState {
  initial ??= consolidateDomainWorld({ time: 0, slices: initialOperationStates() });
  return { time, slices: copyDomainValue(initial.slices) };
}
