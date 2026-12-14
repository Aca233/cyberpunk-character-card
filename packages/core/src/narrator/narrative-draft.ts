import type { Patch } from "immer";
import {
  applyDomainEvents,
  eventsForOperation,
  type OperationStateId,
  operationStateSchemas,
  stateOf,
} from "../domains";
import { equalDomainValue } from "../domains/values";
import type { Command } from "../kernel/system";
import type { WorldState } from "../kernel/world";
import { normalizeEvidenceText } from "../shared/evidence";
import { locationForTravel } from "../systems/world/places";
import { turnNarrativeFingerprint } from "./checkpoint";
import type { NarrativeChangeSet, NarrativeChangeTarget } from "./narrative-schema";

export class NarrativeChangeConflictError extends Error {
  override name = "NarrativeChangeConflictError";
}

export function requireState<T>(value: T | undefined | null, label: string): T {
  if (value == null)
    throw new NarrativeChangeConflictError(`${label} 无法在本轮基线或新增实体中定位`);
  return value;
}

type Update = NarrativeChangeSet["updates"][number];
type Kind = NarrativeChangeTarget["kind"];
type Fields<K extends Kind> = NonNullable<Extract<Update, { target: { kind: K } }>["set"]>;
type Operation<K extends OperationStateId> = ReturnType<(typeof operationStateSchemas)[K]["parse"]>;
interface Group {
  target: NarrativeChangeTarget;
  set: Record<string, unknown>;
  delta: Map<string, Map<string, number>>;
  evidence: Set<string>;
}

/** 先收集同一目标的所有字段，再读取基线求值。每个字段只有一个最终写入者。 */
export class NarrativeDraft {
  private readonly operations = new Map<OperationStateId, unknown>();
  private readonly groups = new Map<string, Group>();
  private readonly references = new Map<string, { kind: string; id: string }>();
  private readonly handled = new Set<Group>();
  readonly records: Command[] = [];
  readonly notes: string[] = [];
  readonly localIds: Record<string, string> = Object.create(null);
  time: number;
  expenses = 0;

  constructor(
    readonly base: WorldState,
    readonly changes: NarrativeChangeSet,
    readonly data: Readonly<Record<string, unknown>>,
    turnId: string,
  ) {
    this.time = base.time;
    const prefix = turnNarrativeFingerprint(turnId).replaceAll(":", "-");
    for (const row of [...changes.creates, ...changes.facts]) {
      if (!("localId" in row)) continue;
      const { localId } = row;
      if (this.references.has(localId))
        throw new NarrativeChangeConflictError(`重复创建本轮实体 ${localId}`);
      const kind = "kind" in row ? row.kind : "fact";
      const stable = `n-${prefix}-${localId}`;
      this.bind(kind, localId, stable);
    }
  }

  // 查询层会复用冻结的值，按需解析出各自独立的可写副本。
  original<K extends OperationStateId>(key: K): Operation<K> {
    return stateOf(this.base, key);
  }

  edit<K extends OperationStateId>(key: K): Operation<K> {
    if (!this.operations.has(key))
      this.operations.set(key, operationStateSchemas[key].parse(stateOf(this.base, key)));
    return this.operations.get(key) as Operation<K>;
  }

  bind(kind: string, localId: string, id: string) {
    this.references.set(localId, { kind, id });
    this.localIds[localId] = id;
  }

  resolve(kind: string, ref: string): string {
    if (!ref.startsWith("new:")) return ref;
    const found = requireState(this.references.get(ref.slice(4)), ref);
    if (found.kind !== kind)
      throw new NarrativeChangeConflictError(`${ref} 是 ${found.kind}，不能用作 ${kind}`);
    return found.id;
  }

  place(ref: string): string {
    const id = this.resolve("place", ref);
    const clock = this.edit("world");
    if (
      id !== clock.location &&
      !clock.places.some((p) => p.id === id) &&
      !locationForTravel(this.data, id)
    )
      throw new NarrativeChangeConflictError(`找不到地点 ${id}`);
    return id;
  }

  person(ref: string) {
    const id = this.resolve("npc", ref);
    const { npcs } = this.edit("npc");
    return requireState(Object.hasOwn(npcs, id) ? npcs[id] : undefined, `人物 ${id}`);
  }

  *creates<K extends NarrativeChangeSet["creates"][number]["kind"]>(kind: K) {
    for (const row of this.changes.creates) {
      if (row.kind !== kind) continue;
      const id = this.resolve(kind, `new:${row.localId}`);
      yield { ...row, id } as Extract<typeof row, { kind: K }> & { id: string };
    }
  }

  groupUpdates() {
    const rows: Update[] = [...this.changes.updates];
    for (const { target, evidence } of this.changes.removals) {
      if (target.kind === "holding")
        rows.push({ target: { kind: "holding", id: target.id }, set: { quantity: 0 }, evidence });
    }
    for (const row of rows) {
      const { kind } = row.target;
      const ref =
        kind === "holding" ? row.target.id.replace(/^holding:player:/, "") : row.target.id;
      if (!ref || Object.hasOwn(Object.prototype, ref))
        throw new NarrativeChangeConflictError(`无效的 ${kind} 标识 ${ref}`);
      const id = this.resolve(
        kind === "holding" || kind === "placement" ? "item" : kind === "site" ? "place" : kind,
        ref,
      );
      const target = { kind, id } as NarrativeChangeTarget;
      const set: Record<string, unknown> = { ...row.set };
      if (kind === "shopStock" && typeof set.item === "string")
        set.item = this.resolve("item", set.item);
      if (kind === "placement" && typeof set.holder === "string" && set.holder.startsWith("new:"))
        set.holder = this.resolve("npc", set.holder);
      const delta = "delta" in row && row.delta ? Object.entries(row.delta) : [];
      if (!Object.keys(set).length && !delta.length)
        throw new NarrativeChangeConflictError(`${kind} ${id} 缺少变化字段`);
      const subkey =
        kind === "shopStock" ? set.item : kind === "placement" ? set.holder : undefined;
      const key = JSON.stringify([kind, id, subkey]);
      const group: Group = this.groups.get(key) ?? {
        target,
        set: {},
        delta: new Map(),
        evidence: new Set(),
      };
      for (const e of row.evidence ?? []) group.evidence.add(e);
      for (const [field, value] of Object.entries(set)) {
        if (
          group.delta.has(field) ||
          (Object.hasOwn(group.set, field) && !equalDomainValue(group.set[field], value))
        )
          throw new NarrativeChangeConflictError(
            `${kind} ${id} 的 ${field} 出现互斥的最终值或差量`,
          );
        group.set[field] = value;
      }
      for (const [field, amount] of delta) {
        if (typeof amount !== "number" || Object.hasOwn(group.set, field))
          throw new NarrativeChangeConflictError(
            `${kind} ${id} 的 ${field} 同时给出了最终值和差量`,
          );
        const entries = group.delta.get(field) ?? new Map<string, number>();
        const source = row.evidence?.map(normalizeEvidenceText).filter(Boolean).sort().join("\n");
        const identity = row.id ? `id:${row.id}` : source ? `source:${source}` : "single";
        if (entries.has(identity) && (identity === "single" || entries.get(identity) !== amount))
          throw new NarrativeChangeConflictError(
            `${kind} ${id} 的 ${field} 存在无法区分或金额冲突的多笔变化`,
          );
        entries.set(identity, amount);
        group.delta.set(field, entries);
      }
      this.groups.set(key, group);
    }
    for (const { target } of this.changes.removals) {
      if (target.kind === "holding") continue;
      const id = this.resolve(target.kind, target.id);
      if (this.groups.has(JSON.stringify([target.kind, id, null])))
        throw new NarrativeChangeConflictError(`${target.kind} ${id} 同时被修改和移除`);
    }
  }

  *updates<K extends Kind>(
    kind: K,
    baseline?: (id: string, field: string, set: Fields<K>) => number | undefined,
  ) {
    for (const group of this.groups.values()) {
      if (group.target.kind !== kind) continue;
      this.handled.add(group);
      const { id } = group.target;
      const fields = { ...group.set };
      for (const [field, entries] of group.delta) {
        const start = requireState(
          baseline?.(id, field, group.set as Fields<K>),
          `${kind} ${id} 的 ${field} 基线`,
        );
        let total = BigInt(start);
        for (const amount of entries.values()) {
          total += BigInt(amount);
          if (kind === "economy" && amount < 0) this.expenses -= amount;
        }
        const value = Number(total);
        if (!Number.isSafeInteger(value) || value < 0)
          throw new NarrativeChangeConflictError(
            `${kind} ${id} 的 ${field} 结果超出范围（基线 ${start}，结果 ${total}）`,
          );
        fields[field] = value;
      }
      const evidence = [...group.evidence];
      this.records.push({ type: "narrative.update", target: group.target, set: fields, evidence });
      yield { id, set: fields as Fields<K>, evidence };
    }
  }

  commit(): { world: WorldState; patches: Patch[] } {
    for (const group of this.groups.values())
      if (!this.handled.has(group))
        throw new NarrativeChangeConflictError(
          `未处理的变化 ${group.target.kind} ${group.target.id}`,
        );
    const events = [...this.operations].flatMap(([kind, after]) =>
      eventsForOperation(kind, stateOf(this.base, kind), after),
    );
    const applied = applyDomainEvents(this.base, events);
    const patches = [...applied.patches];
    // 时钟仅记录正文经过的时间，禁止通过 tick 重新推演伤势、收支等结果。
    if (this.time !== this.base.time)
      patches.push({ op: "replace", path: ["time"], value: this.time });
    return { world: { ...applied.world, time: this.time }, patches };
  }
}
