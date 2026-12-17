import { current, enablePatches, isDraft, type Patch, produce, produceWithPatches } from "immer";
import type { z } from "zod";
import type { WorldState } from "../kernel/world";
import {
  type AssetLedger,
  assertInventoryCapacity,
  type InventoryCapacityState,
  physicalContainerUsage,
} from "./assets";
import { isWholeOperation, operationFields, ownsOperationField, WHOLE_MAPPINGS } from "./mapping";
import { initialDomainWorld } from "./query";
import { DOMAIN_IDS, type DomainId, domainSchemas } from "./schema";
import { parseOperationState, validateDomainState, validateDomainWorld } from "./validate";
import { copyDomainValue, equalDomainValue, objectOf } from "./values";

enablePatches();

const eventAuthority = Symbol("application-domain-event");
interface DomainFieldChange {
  readonly path: readonly string[];
  readonly existed: boolean;
  readonly before: unknown;
  readonly remove: boolean;
  readonly value: unknown;
}

/** Internal, application-produced event. Model output and storage imports cannot forge it. */
export interface DomainPatchEvent {
  readonly owner: DomainId;
  readonly operation: string;
  readonly changes: readonly DomainFieldChange[];
  readonly [eventAuthority]: true;
}

export interface DomainDefinition {
  readonly id: DomainId;
  readonly layer: 0 | 1 | 2 | 3;
  readonly dependsOn: readonly DomainId[];
  readonly state: z.ZodType;
  initial(): unknown;
  /** Only the addressed owner's draft is ever supplied to a reducer. */
  reduce(state: unknown, event: DomainPatchEvent): unknown;
}

function fieldKey(owner: DomainId, path: readonly string[]): string {
  if (path.length === 1) return `${owner}\0${path[0]}`;
  if (path.length === 2) return `${owner}\0${path[0]}\0${path[1]}`;
  if (path.length === 3) return `${owner}\0${path[0]}\0${path[1]}\0${path[2]}`;
  return JSON.stringify([owner, ...path]);
}

function eventFields(operation: string, raw: unknown) {
  const fields = new Map<string, ReturnType<typeof operationFields>[number]>();
  for (const field of operationFields(operation, raw)) {
    const key = fieldKey(field.owner, field.path);
    if (fields.has(key)) throw new Error(`操作 ${operation} 产生重复的领域事实身份：${key}`);
    fields.set(key, field);
  }
  return fields;
}

/** Converts one staged operation result to explicitly scoped writes; no persistent state is mutated. */
export function eventsForOperation(
  operation: string,
  before: unknown,
  after: unknown,
): readonly DomainPatchEvent[] {
  if (isWholeOperation(operation)) {
    const oldVal = parseOperationState(operation, before);
    const nextVal = parseOperationState(operation, after);
    const beforeSlice = operation === "safehouse" ? oldVal.homes : oldVal;
    const afterSlice = operation === "safehouse" ? nextVal.homes : nextVal;
    if (equalDomainValue(beforeSlice, afterSlice)) return [];
    const [owner, ...path] = WHOLE_MAPPINGS[operation];
    return [
      {
        owner,
        operation,
        changes: [
          {
            path,
            existed: true,
            before: copyDomainValue(beforeSlice),
            remove: false,
            value: copyDomainValue(afterSlice),
          },
        ],
        [eventAuthority]: true as const,
      },
    ];
  }
  if (operation === "npc") {
    const oldNpc = parseOperationState("npc", before);
    const nextNpc = parseOperationState("npc", after);
    const oldNpcs = objectOf(oldNpc.npcs);
    const nextNpcs = objectOf(nextNpc.npcs);
    const changes: DomainFieldChange[] = [];
    const oldKeys = Object.keys(oldNpcs);
    const nextKeys = Object.keys(nextNpcs);
    let orderChanged = oldKeys.length !== nextKeys.length;
    if (!orderChanged) {
      for (let i = 0; i < oldKeys.length; i++) {
        if (oldKeys[i] !== nextKeys[i]) {
          orderChanged = true;
          break;
        }
      }
    }
    for (const key of oldKeys) {
      const oldVal = oldNpcs[key];
      if (!Object.hasOwn(nextNpcs, key)) {
        changes.push({
          path: ["people", `npc:${key}`, "card"],
          existed: true,
          before: copyDomainValue(oldVal),
          remove: true,
          value: undefined,
        });
      } else {
        const nextVal = nextNpcs[key];
        if (!equalDomainValue(oldVal, nextVal)) {
          changes.push({
            path: ["people", `npc:${key}`, "card"],
            existed: true,
            before: copyDomainValue(oldVal),
            remove: false,
            value: copyDomainValue(nextVal),
          });
        }
      }
    }
    for (const key of nextKeys) {
      if (!Object.hasOwn(oldNpcs, key)) {
        changes.push({
          path: ["people", `npc:${key}`, "card"],
          existed: false,
          before: undefined,
          remove: false,
          value: copyDomainValue(nextNpcs[key]),
        });
      }
    }
    if (orderChanged) {
      changes.push({
        path: ["peopleOrder"],
        existed: true,
        before: oldKeys,
        remove: false,
        value: nextKeys,
      });
    }
    const hadSeed = Object.hasOwn(oldNpc, "seedTags");
    const hasSeed = Object.hasOwn(nextNpc, "seedTags");
    if (hadSeed !== hasSeed || (hadSeed && !equalDomainValue(oldNpc.seedTags, nextNpc.seedTags))) {
      changes.push({
        path: ["seedTags"],
        existed: hadSeed,
        before: copyDomainValue(oldNpc.seedTags),
        remove: !hasSeed,
        value: copyDomainValue(nextNpc.seedTags),
      });
    }
    return changes.length === 0
      ? []
      : [{ owner: "society", operation, changes, [eventAuthority]: true as const }];
  }
  const prior = eventFields(operation, before);
  const next = eventFields(operation, after);
  const grouped = new Map<DomainId, DomainFieldChange[]>();
  for (const [key, old] of prior) {
    const entry = next.get(key);
    if (entry !== undefined && equalDomainValue(old.value, entry.value)) continue;
    const field = entry ?? old;
    if (!ownsOperationField(operation, field.owner, field.path))
      throw new Error(`操作 ${operation} 无权写入领域 ${field.owner}.${field.path.join(".")}`);
    const changes = grouped.get(field.owner) ?? [];
    changes.push({
      path: [...field.path],
      existed: true,
      before: copyDomainValue(old.value),
      remove: entry === undefined,
      value: copyDomainValue(entry?.value),
    });
    grouped.set(field.owner, changes);
  }
  for (const [key, entry] of next) {
    if (prior.has(key)) continue;
    if (!ownsOperationField(operation, entry.owner, entry.path))
      throw new Error(`操作 ${operation} 无权写入领域 ${entry.owner}.${entry.path.join(".")}`);
    const changes = grouped.get(entry.owner) ?? [];
    changes.push({
      path: [...entry.path],
      existed: false,
      before: undefined,
      remove: false,
      value: copyDomainValue(entry.value),
    });
    grouped.set(entry.owner, changes);
  }
  return [...grouped].map(([owner, changes]) => ({
    owner,
    operation,
    changes,
    [eventAuthority]: true as const,
  }));
}

function forbidden(path: readonly string[]): boolean {
  return (
    path.length === 0 ||
    path.some((key) => key === "__proto__" || key === "prototype" || key === "constructor")
  );
}

function applyEventInto(id: DomainId, raw: unknown, event: DomainPatchEvent): void {
  if (event[eventAuthority] !== true || event.owner !== id || !Array.isArray(event.changes))
    throw new Error(`领域 ${id} 拒绝未授权事件`);
  const state = objectOf(raw);
  for (const change of event.changes) {
    if (forbidden(change.path) || !ownsOperationField(event.operation, id, change.path))
      throw new Error(`领域 ${id} 拒绝越界写入`);
    let parent = state;
    for (const key of change.path.slice(0, -1)) {
      if (!Object.hasOwn(parent, key)) {
        if (change.existed || change.remove) throw new Error(`领域 ${id} 的事件父路径不存在`);
        parent[key] = {};
      }
      parent = objectOf(parent[key]);
    }
    const key = change.path[change.path.length - 1];
    if (key === undefined) throw new Error("领域事件路径不能为空");
    const exists = Object.hasOwn(parent, key);
    const value = exists ? parent[key] : undefined;
    const snapshot = isDraft(value) ? current(value) : value;
    if (exists !== change.existed || (exists && !equalDomainValue(snapshot, change.before)))
      throw new Error(`领域 ${id} 的操作输入已过期，拒绝覆盖新事实`);
    if (change.remove) delete parent[key];
    else parent[key] = copyDomainValue(change.value);
  }
  // Removing one aspect never erases another aspect on the same person/site.
  const collection = id === "society" ? "people" : id === "tactical" ? "sites" : undefined;
  if (collection) {
    const rows = objectOf(state[collection]);
    const touched = new Set(
      event.changes
        .filter((change) => change.path[0] === collection)
        .map((change) => change.path[1]),
    );
    for (const key of touched)
      if (
        key !== undefined &&
        Object.hasOwn(rows, key) &&
        Object.keys(objectOf(rows[key])).length === 0
      )
        delete rows[key];
  }
}

function reduceInto(id: DomainId, raw: unknown, event: DomainPatchEvent): void {
  const state = objectOf(raw);
  const inventoryBefore =
    id === "inventory" && Object.hasOwn(state, "assets")
      ? physicalContainerUsage(state.assets as AssetLedger)
      : undefined;
  applyEventInto(id, state, event);
  validateDomainState(id, isDraft(state) ? current(state) : state);
  if (inventoryBefore)
    assertInventoryCapacity(inventoryBefore, state as unknown as InventoryCapacityState);
}

const layers: Record<DomainId, 0 | 1 | 2 | 3> = {
  world: 0,
  character: 0,
  body: 0,
  inventory: 1,
  cyberware: 1,
  society: 1,
  commerce: 2,
  jobs: 2,
  tactical: 2,
  netspace: 2,
  law: 2,
  worldSim: 3,
  phone: 3,
  memory: 3,
};

/** Fourteen state/event owners. Cross-domain collaboration is exclusively application orchestration. */
export const domainDefinitions: readonly DomainDefinition[] = DOMAIN_IDS.map((id) => ({
  id,
  layer: layers[id],
  dependsOn: [],
  state: domainSchemas[id],
  initial: () => initialDomainWorld(0).slices[id],
  reduce(state, event) {
    if (isDraft(state)) {
      reduceInto(id, state, event);
      return state;
    }
    return produce(state, (draft: unknown) => {
      reduceInto(id, draft, event);
    });
  },
}));
const definitions = new Map(domainDefinitions.map((domain) => [domain.id, domain]));

/** Fine-grained Immer patches retain replay efficiency and the existing atomic transaction contract. */
export function applyDomainEvents(
  world: WorldState,
  events: readonly DomainPatchEvent[],
): { readonly world: WorldState; readonly patches: readonly Patch[] } {
  const inventoryBeforeByOwner = new Map<DomainId, ReturnType<typeof physicalContainerUsage>>();
  const [next, patches] = produceWithPatches(world, (draft) => {
    for (const event of events) {
      const domain = definitions.get(event.owner);
      if (!domain || !Object.hasOwn(draft.slices, event.owner))
        throw new Error(`事件目标领域不存在：${event.owner}`);
      if (
        event.owner === "inventory" &&
        !inventoryBeforeByOwner.has("inventory") &&
        Object.hasOwn(objectOf(world.slices.inventory), "assets")
      ) {
        inventoryBeforeByOwner.set(
          "inventory",
          physicalContainerUsage(objectOf(world.slices.inventory).assets as AssetLedger),
        );
      }
      applyEventInto(event.owner, draft.slices[event.owner], event);
    }
  });
  const touched = new Set(events.map((event) => event.owner));
  for (const owner of touched) {
    validateDomainState(owner, next.slices[owner]);
    const before = inventoryBeforeByOwner.get(owner);
    if (before) assertInventoryCapacity(before, next.slices[owner] as InventoryCapacityState);
  }
  return { world: next, patches };
}

/** 玩家手动修复世界变量：按领域切片生成标准 Immer Patch 并执行全量结构校验，校验失败不改动原状态。 */
export function applyManualWorldPatch(
  world: WorldState,
  input: {
    readonly time?: number | undefined;
    readonly slices?: Readonly<Partial<Record<DomainId, unknown>>> | undefined;
  },
): {
  readonly world: WorldState;
  readonly patches: readonly Patch[];
  readonly changedDomains: readonly DomainId[];
} {
  if (input.time !== undefined && (!Number.isInteger(input.time) || !Number.isFinite(input.time))) {
    throw new Error("游戏时间必须是有效的整数分钟");
  }
  const entries = Object.entries(input.slices ?? {});
  for (const [key] of entries) {
    if (!definitions.has(key as DomainId)) {
      throw new Error(`未知的世界领域：${key}`);
    }
  }
  const changedDomains: DomainId[] = [];
  const [next, patches] = produceWithPatches(world, (draft) => {
    if (input.time !== undefined && draft.time !== input.time) {
      draft.time = input.time;
    }
    for (const [key, value] of entries) {
      const id = key as DomainId;
      if (equalDomainValue(world.slices[id], value)) continue;
      draft.slices[id] = copyDomainValue(value);
      changedDomains.push(id);
    }
  });
  for (const id of changedDomains) {
    validateDomainState(id, next.slices[id]);
  }
  validateDomainWorld(next);
  return { world: next, patches, changedDomains };
}

export {
  initialOperationStates,
  type OperationStateId,
  operationStateSchemas,
} from "./operation-state";
export {
  consolidateDomainWorld,
  expandDomainWorld,
  initialDomainWorld,
  stateOf,
} from "./query";
export { DOMAIN_IDS, type DomainId } from "./schema";
export { validateDomainWorld } from "./validate";
