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
import { containerHolderTag, parseContainerHolder } from "../shared/containers";
import {
  formatAmbiguousPersonError,
  type PersonRefCandidate,
  playerPersonCandidate,
  resolvePersonRef,
} from "../shared/entity-ref";
import { evidenceMatches, normalizeEvidenceText } from "../shared/evidence";
import { cyberwareCatalog } from "../systems/cyberware/apply";
import { factionCatalog } from "../systems/factions/apply";
import { itemCatalog, withWorldObjects } from "../systems/inventory/apply";
import { NO_FACTION, NO_FACTION_LABEL, NpcCardSchema } from "../systems/npc/schema";
import { createPlace, locationForTravel } from "../systems/world/places";
import { locationCatalog } from "../systems/world/schema";
import { turnNarrativeFingerprint } from "./checkpoint";
import { equipmentMatches } from "./equipment-names";
import { domainByKind } from "./extract-sources";
import type { ExtractDomain } from "./extract-wire";
import type { NarrativeChangeSet, NarrativeChangeTarget } from "./narrative-schema";

export class NarrativeChangeConflictError extends Error {
  override name = "NarrativeChangeConflictError";
  domains?: readonly ExtractDomain[];
  row?: unknown;
}

/** 时钟冲突只允许重新核对本轮时长，不能授权重写地点或期限。 */
export class WorldTimeConflict extends NarrativeChangeConflictError {
  override name = "WorldTimeConflict";
}

/** 只从本地执行位置确定复核范围。绝不解析模型或断点的诊断文案来授予写权限。 */
export function scoped<T>(domains: readonly ExtractDomain[], fn: () => T, row?: unknown): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof NarrativeChangeConflictError) {
      error.domains ??= domains;
      error.row ??= row;
    }
    throw error;
  }
}

export function requireState<T>(value: T | undefined | null, label: string): T {
  if (value == null)
    throw new NarrativeChangeConflictError(`${label} 无法在本轮基线或新增实体中定位`);
  return value;
}

type Update = NarrativeChangeSet["updates"][number];
type SourceRow = Update | NarrativeChangeSet["removals"][number];
const amountLabels: Record<string, string> = {
  quantity: "数量",
  remaining: "剩余用量",
  paid: "累计到账",
  balanceDue: "欠费",
  eddies: "现金余额",
  time: "时间",
};
// 工况与整机开关不是同一字段；同款左右实例也各有独立的最终值。
function bodyPatchKey(row: Update) {
  const patch = row.set && "bodyPatch" in row.set && row.set.bodyPatch;
  if (!patch) return undefined;
  return [
    patch.op,
    "instanceId" in patch ? patch.instanceId : undefined,
    "nodeId" in patch ? patch.nodeId : undefined,
    "condition" in patch ? patch.condition.id : undefined,
    "conditionId" in patch ? patch.conditionId : undefined,
    "defectId" in patch ? patch.defectId : undefined,
  ];
}
type Kind = NarrativeChangeTarget["kind"];
type Fields<K extends Kind> = NonNullable<Extract<Update, { target: { kind: K } }>["set"]>;
type Operation<K extends OperationStateId> = ReturnType<(typeof operationStateSchemas)[K]["parse"]>;
interface Group {
  target: NarrativeChangeTarget;
  set: Record<string, unknown>;
  // 终值与差量都出现时，保留终值的原行，矛盾只允许复核对应记录。
  totals: Map<string, SourceRow>;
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
  /** 同时声明伤口已处理和药品消耗时，只治疗同一处一次。 */
  readonly justTreated = new Set<object>();
  /** 已按战斗规则发放的原型数量和物化后的独立 ID，随身账只复核，不再二次发放。 */
  readonly lootQuantities = new Map<string, number>();
  readonly lootInstances = new Map<string, string>();
  readonly consumed = new Map<string, number>();
  readonly placementTransfers = new Map<string, number>();
  readonly smithFees: { shop: string; amount: number }[] = [];

  constructor(
    readonly base: WorldState,
    readonly changes: NarrativeChangeSet,
    readonly data: Readonly<Record<string, unknown>>,
    turnId: string,
    readonly narrative?: string | undefined,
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

  current<K extends OperationStateId>(key: K): Operation<K> {
    return (
      this.operations.has(key) ? this.operations.get(key) : stateOf(this.base, key)
    ) as Operation<K>;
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

  private personCandidates(options?: {
    readonly includePlayer?: boolean;
    readonly includeFixers?: boolean;
  }): PersonRefCandidate[] {
    const candidates: PersonRefCandidate[] = [];
    const { npcs } = this.current("npc");
    for (const npc of Object.values(npcs)) {
      candidates.push({ id: npc.id, name: npc.name, alias: npc.alias });
    }
    const hasExistingCard = this.changes.creates.some(
      (row) => row.kind === "npc" && row.value.existingCard,
    );
    const everyday = hasExistingCard
      ? NpcCardSchema.array().safeParse(this.data.everydayPeople)
      : undefined;
    const presetById = everyday?.success
      ? new Map(everyday.data.map((card) => [card.id, card] as const))
      : undefined;
    for (const { id, value } of this.creates("npc")) {
      if (Object.hasOwn(npcs, id)) continue;
      const preset = value.existingCard ? presetById?.get(value.existingCard) : undefined;
      candidates.push({
        id,
        name: preset?.name ?? value.name,
        alias: preset?.alias ?? value.alias,
      });
    }
    if (options?.includeFixers) {
      for (const fixer of Object.values(this.current("jobs").fixers)) {
        candidates.push({ id: fixer.id, name: fixer.name });
      }
    }
    if (options?.includePlayer) {
      candidates.push(playerPersonCandidate(this.current("character")));
    }
    return candidates;
  }

  get itemModels() {
    const data = this.data.items ? this.data : { ...this.data, items: [] };
    return itemCatalog(withWorldObjects(data, this.original("inventory").objects));
  }

  resolve(kind: string, ref: string): string {
    if (ref.startsWith("new:")) {
      const found = requireState(this.references.get(ref.slice(4)), ref);
      if (found.kind !== kind)
        throw new NarrativeChangeConflictError(`${ref} 是 ${found.kind}，不能用作 ${kind}`);
      return found.id;
    }
    if (kind === "npc") return this.resolvePersonId(ref, { label: "人物" });
    if (kind === "item" || kind === "cyberware") {
      const models = kind === "item" ? this.itemModels : cyberwareCatalog(this.data);
      const hits = equipmentMatches<{ id: string; name: string }>(kind, ref, models);
      if (hits.length > 1)
        throw new NarrativeChangeConflictError(`装备「${ref}」对应多个型号，需指定 id`);
      return hits[0]?.id ?? ref;
    }
    return ref;
  }

  resolvePersonId(
    ref: string,
    options?: {
      readonly includePlayer?: boolean;
      readonly includeFixers?: boolean;
      readonly label?: string;
    },
  ): string {
    if (ref.startsWith("new:")) return this.resolve("npc", ref);
    const label = options?.label ?? "人物";
    const match = resolvePersonRef(ref, this.personCandidates(options));
    if (match.ok) return match.id;
    if (match.reason === "ambiguous")
      throw new NarrativeChangeConflictError(
        formatAmbiguousPersonError(label, ref, match.candidates),
      );
    throw new NarrativeChangeConflictError(`${label} ${ref} 无法在本轮基线或新增实体中定位`);
  }

  /** 人物档案等非必需描述未采纳，只留诊断，不能把校验错误变成长期事实。 */
  degradeToFact(label: string, reason: string, _evidence?: readonly string[]): void {
    this.notes.push(`已跳过「${label}」：${reason}`);
  }

  /** 旧调用点会捕获跨域对象、局部计数器和新增实体。没有隔离写集，不能吞掉错误后继续提交。 */
  runSoft(label: string, _evidence: readonly string[] | undefined, fn: () => void): void {
    try {
      fn();
    } catch (error) {
      if (error instanceof NarrativeChangeConflictError)
        throw new NarrativeChangeConflictError(`${label}：${error.message}`);
      throw error;
    }
  }

  place(ref: string): string {
    const id = this.resolve("place", ref);
    const clock = this.current("world");
    if (
      id === clock.location ||
      clock.places.some((p) => p.id === id) ||
      locationForTravel(this.data, id)
    )
      return id;
    // 分三级优先归位游戏内置地点，避免同名主地标（如丽姿酒吧）与子服务点冲突：
    // 1) 存档已建地点 + 17 处固定主地标；2) 商店/义体诊所名；3) 原作 poi: 服务点与 ft: 地标
    const tier1: PersonRefCandidate[] = [
      ...clock.places.map((p) => ({ id: p.id, name: p.name })),
      ...[...locationCatalog(this.data).values()].map((loc) => ({ id: loc.id, name: loc.name })),
    ];
    const match1 = resolvePersonRef(id, tier1);
    if (match1.ok) return match1.id;
    if (match1.reason === "ambiguous")
      throw new NarrativeChangeConflictError(
        formatAmbiguousPersonError("地点", ref, match1.candidates),
      );

    const tier2: PersonRefCandidate[] = [];
    const seenTier2 = new Set<string>();
    for (const listKey of ["shops", "ripperdocs"] as const) {
      const raw = this.data[listKey];
      if (!Array.isArray(raw)) continue;
      for (const row of raw) {
        if (
          row &&
          typeof row === "object" &&
          typeof (row as { location?: unknown }).location === "string" &&
          typeof (row as { name?: unknown }).name === "string"
        ) {
          const locId = (row as { location: string }).location;
          const name = (row as { name: string }).name.trim();
          const key = `${locId}|${name}`;
          if (name && !seenTier2.has(key)) {
            seenTier2.add(key);
            tier2.push({ id: locId, name });
          }
        }
      }
    }
    const match2 = resolvePersonRef(id, tier2);
    if (match2.ok) return match2.id;

    const tier3: PersonRefCandidate[] = [];
    const seenTier3 = new Set<string>();
    const rawPois = this.data.servicePoints;
    if (Array.isArray(rawPois)) {
      for (const row of rawPois) {
        if (
          row &&
          typeof row === "object" &&
          typeof (row as { id?: unknown }).id === "string" &&
          typeof (row as { name?: unknown }).name === "string"
        ) {
          const rawId = (row as { id: string }).id;
          const poiId = rawId.startsWith("poi:") ? rawId : `poi:${rawId}`;
          const name = (row as { name: string }).name.trim();
          const key = `${poiId}|${name}`;
          if (name && !seenTier3.has(key)) {
            seenTier3.add(key);
            tier3.push({ id: poiId, name });
          }
        }
      }
    }
    const rawRadar = this.data.radar;
    if (Array.isArray(rawRadar)) {
      for (const row of rawRadar) {
        if (
          row &&
          typeof row === "object" &&
          typeof (row as { id?: unknown }).id === "string" &&
          (row as { id: string }).id.startsWith("ft:") &&
          typeof (row as { name?: unknown }).name === "string"
        ) {
          const ftId = (row as { id: string }).id;
          const name = (row as { name: string }).name.trim();
          const key = `${ftId}|${name}`;
          if (name && !seenTier3.has(key)) {
            seenTier3.add(key);
            tier3.push({ id: ftId, name });
          }
        }
      }
    }
    const match3 = resolvePersonRef(id, tier3);
    if (match3.ok) return match3.id;
    // 确定性自动纠偏：若正文出现尚未建档的新地点名，且当前地点所属城区明确，自动登记为轻量新地点
    const trimmed = id.trim();
    const currentDistrict =
      clock.location === null
        ? undefined
        : (clock.places.find((p) => p.id === clock.location)?.district ??
          locationCatalog(this.data).get(clock.location)?.district);
    if (
      !ref.startsWith("new:") &&
      trimmed.length >= 2 &&
      trimmed.length <= 36 &&
      this.narrative !== undefined &&
      evidenceMatches(this.narrative, trimmed) &&
      currentDistrict !== undefined
    ) {
      const editClock = this.edit("world");
      const prevLoc = editClock.location;
      const visits = new Map(editClock.places.map((p) => [p.id, p.visitedAt]));
      const created = createPlace(
        editClock,
        { name: trimmed, in: currentDistrict, note: "正文自动登记地点" },
        this.data,
        this.time,
      );
      const createdId = editClock.location;
      editClock.location = prevLoc;
      if (created.ok && createdId) {
        const place = editClock.places.find((p) => p.id === createdId);
        if (place) place.visitedAt = visits.get(createdId) ?? null;
        this.notes.push(`自动登记新地点：${trimmed}（${currentDistrict}）`);
        return createdId;
      }
    }
    throw new NarrativeChangeConflictError(`找不到地点 ${id}`);
  }

  resolveFactionId(ref: string, options?: { readonly allowNone?: boolean }): string {
    const trimmed = ref.trim();
    if (options?.allowNone && (trimmed === NO_FACTION || trimmed === NO_FACTION_LABEL))
      return NO_FACTION;
    const stances = this.current("factions").stances;
    const catalog = factionCatalog(this.data);
    if (Object.hasOwn(stances, trimmed) || catalog.has(trimmed)) return trimmed;
    const candidates: PersonRefCandidate[] = [
      ...Object.keys(stances).map((id) => {
        const def = catalog.get(id);
        return { id, name: def?.name, alias: def?.en };
      }),
      ...[...catalog.values()].map((f) => ({ id: f.id, name: f.name, alias: f.en })),
    ];
    const match = resolvePersonRef(trimmed, candidates);
    if (match.ok) return match.id;
    if (match.reason === "ambiguous")
      throw new NarrativeChangeConflictError(
        formatAmbiguousPersonError("势力", ref, match.candidates),
      );
    if (options?.allowNone) return trimmed;
    throw new NarrativeChangeConflictError(`势力 ${ref} 无法在本轮基线或新增实体中定位`);
  }

  person(ref: string) {
    const id = this.resolvePersonId(ref, { label: "人物" });
    const { npcs } = this.edit("npc");
    return requireState(Object.hasOwn(npcs, id) ? npcs[id] : undefined, `人物 ${id}`);
  }

  personOrPlayer(ref: string): string {
    return this.resolvePersonId(ref, { includePlayer: true, label: "人物" });
  }

  /** 中间人引用规范化：允许已登记 fixer、已有/新增 NPC 的 id、无歧义姓名或别名；未命中时返回原值交由 ensureJobFixer 统一报错 */
  resolveFixerId(ref: string): string {
    if (ref.startsWith("new:")) return this.resolve("npc", ref);
    const match = resolvePersonRef(ref, this.personCandidates({ includeFixers: true }));
    if (match.ok) return match.id;
    if (match.reason === "ambiguous")
      throw new NarrativeChangeConflictError(
        formatAmbiguousPersonError("中间人", ref, match.candidates),
      );
    return ref;
  }

  /** 通信对象规范化：优先定位 NPC / 中间人，兼容既有通讯录直连频道 */
  resolveMessagePartner(ref: string): { readonly id: string; readonly name: string } {
    if (ref.startsWith("new:")) {
      const id = this.resolve("npc", ref);
      const name = this.current("npc").npcs[id]?.name ?? this.current("jobs").fixers[id]?.name;
      return { id, name: requireState(name, `通信对象 ${id}`) };
    }
    const match = resolvePersonRef(ref, this.personCandidates({ includeFixers: true }));
    if (match.ok) {
      const id = match.id;
      const name = this.current("npc").npcs[id]?.name ?? this.current("jobs").fixers[id]?.name;
      return { id, name: requireState(name, `通信对象 ${id}`) };
    }
    if (match.reason === "ambiguous")
      throw new NarrativeChangeConflictError(
        formatAmbiguousPersonError("通信对象", ref, match.candidates),
      );
    const contacts = this.current("phone").contacts;
    if (Object.hasOwn(contacts, ref)) return { id: ref, name: ref };
    throw new NarrativeChangeConflictError(`通信对象 ${ref} 无法在本轮基线或新增实体中定位`);
  }

  *creates<K extends NarrativeChangeSet["creates"][number]["kind"]>(kind: K) {
    for (const row of this.changes.creates) {
      if (row.kind !== kind) continue;
      const id = this.resolve(kind, `new:${row.localId}`);
      yield { ...row, id } as Extract<typeof row, { kind: K }> & { id: string };
    }
  }

  groupUpdates() {
    const rows = this.changes.updates;
    // 逐笔收支与对账余额并存时，只应用差量；余额留给核销阶段比对。
    const hasPayments = rows.some(
      (row) =>
        row.target.kind === "economy" &&
        "delta" in row &&
        row.delta &&
        typeof row.delta === "object" &&
        "eddies" in row.delta,
    );
    for (const row of rows) {
      const { kind } = row.target;
      if (
        kind === "economy" &&
        hasPayments &&
        row.set &&
        "eddies" in row.set &&
        !("delta" in row && row.delta)
      )
        continue;
      scoped([domainByKind[kind]], () => this.groupRow(row), row);
    }
    for (const row of this.changes.removals) {
      if (row.target.kind !== "holding") continue;
      const end: Update = {
        target: { kind: "holding", id: row.target.id },
        set: { quantity: 0 },
        evidence: row.evidence,
      };
      scoped(["items"], () => this.groupRow(end, row), row);
    }
    this.checkRemovals();
  }

  private groupRow(row: Update, sourceRow: SourceRow = row) {
    const { kind } = row.target;
    const ref = kind === "holding" ? row.target.id.replace(/^holding:player:/, "") : row.target.id;
    if (!ref || Object.hasOwn(Object.prototype, ref))
      throw new NarrativeChangeConflictError(`无效的 ${kind} 标识 ${ref}`);
    const id =
      kind === "site"
        ? this.place(ref)
        : kind === "faction"
          ? this.resolveFactionId(ref)
          : this.resolve(kind === "holding" || kind === "placement" ? "item" : kind, ref);
    const target = { kind, id } as NarrativeChangeTarget;
    const set: Record<string, unknown> = { ...row.set };
    if (kind === "shopStock" && typeof set.item === "string")
      set.item = this.resolve("item", set.item);
    if (kind === "placement" && typeof set.holder === "string") {
      const container = parseContainerHolder(set.holder);
      if (container) {
        if (container.kind === "vehicle")
          set.holder = containerHolderTag("vehicle", this.resolve("vehicle", container.target));
        else if (container.kind === "place")
          set.holder = containerHolderTag("place", this.place(container.target));
      } else if (set.holder !== "player" && set.holder !== "world" && set.holder !== "consumed") {
        set.holder = this.resolve("npc", set.holder);
      }
    }
    if (kind === "injury" && typeof set.owner === "string") {
      set.owner = this.personOrPlayer(set.owner);
    }
    const delta = "delta" in row && row.delta ? Object.entries(row.delta) : [];
    if (!Object.keys(set).length && !delta.length)
      throw new NarrativeChangeConflictError(`${kind} ${id} 缺少变化字段`);
    const subkey =
      kind === "shopStock"
        ? set.item
        : kind === "placement"
          ? set.holder
          : kind === "injury" && typeof set.owner === "string"
            ? set.owner
            : undefined;
    const key = JSON.stringify([kind, id, kind === "cyberware" ? bodyPatchKey(row) : subkey]);
    const group: Group = this.groups.get(key) ?? {
      target,
      set: {},
      totals: new Map(),
      delta: new Map(),
      evidence: new Set(),
    };
    for (const e of row.evidence ?? []) group.evidence.add(e);
    // 先合并，再按真实基线核对终值与净增减，不依赖提交顺序。现金有独立的逐笔对账规则。
    const clock = (field: string) => kind === "world" && field === "time";
    for (const [field, value] of Object.entries(set)) {
      if (
        (kind === "economy" && group.delta.has(field)) ||
        (Object.hasOwn(group.set, field) && !equalDomainValue(group.set[field], value))
      ) {
        if (clock(field)) throw new WorldTimeConflict("本轮记录了不同的结束时刻");
        throw new NarrativeChangeConflictError(`${kind} ${id} 的 ${field} 出现互斥的最终值或差量`);
      }
      group.set[field] = value;
      if (typeof value === "number" && Object.hasOwn(amountLabels, field))
        group.totals.set(field, sourceRow);
    }
    for (const [field, amount] of delta) {
      if (typeof amount !== "number" || !Number.isSafeInteger(amount))
        throw new NarrativeChangeConflictError(
          `${id} 的${amountLabels[field] ?? field}增减量超出安全整数范围`,
        );
      if (kind === "economy" && Object.hasOwn(group.set, field))
        throw new NarrativeChangeConflictError("现金余额与收支须分笔登记");
      const entries = group.delta.get(field) ?? new Map<string, number>();
      const source = row.evidence?.map(normalizeEvidenceText).filter(Boolean).sort().join("\n");
      const identity = row.id
        ? `id:${row.id}`
        : source
          ? `source:${source}${kind === "economy" ? `:${amount}` : ""}`
          : "single";
      if (kind === "economy" && entries.has(identity))
        throw new NarrativeChangeConflictError(
          "同一笔现金收支重复登记，独立交易请分别提供 id 和凭据",
        );
      if (entries.has(identity) && (identity === "single" || entries.get(identity) !== amount)) {
        if (clock(field)) throw new WorldTimeConflict("本轮有无法区分或相互矛盾的用时记录");
        throw new NarrativeChangeConflictError(
          `${kind} ${id} 的 ${field} 存在无法区分或金额冲突的多笔变化`,
        );
      }
      entries.set(identity, amount);
      group.delta.set(field, entries);
    }
    this.groups.set(key, group);
  }

  private checkRemovals() {
    for (const row of this.changes.removals) {
      const { target } = row;
      if (target.kind === "holding") continue;
      const id = this.resolve(target.kind, target.id);
      const ownerKey =
        (target.kind === "injury" || target.kind === "symptom") && row.owner !== undefined
          ? this.personOrPlayer(row.owner)
          : null;
      for (const group of this.groups.values()) {
        if (group.target.kind !== target.kind || group.target.id !== id) continue;
        const groupOwner =
          target.kind === "injury" && typeof group.set.owner === "string" ? group.set.owner : null;
        if (ownerKey === null || groupOwner === null || ownerKey === groupOwner) {
          throw new NarrativeChangeConflictError(`${target.kind} ${id} 同时被修改和移除`);
        }
      }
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
        if (kind === "world" && field === "time") {
          if (!Number.isSafeInteger(value)) throw new WorldTimeConflict("本轮经过的分钟数超出范围");
          if (typeof fields.time === "number" && fields.time !== value)
            throw new WorldTimeConflict(
              `本轮时间不一致：按结束时刻推算经过 ${fields.time - start} 分钟，另记经过 ${value - start} 分钟`,
            );
        }
        if (!Number.isSafeInteger(value) || value < 0)
          throw new NarrativeChangeConflictError(
            `${id} 的${amountLabels[field] ?? field}结果超出范围（基线 ${start}，结果 ${total}）`,
          );
        if (Object.hasOwn(group.set, field) && group.set[field] !== value) {
          const conflict = new NarrativeChangeConflictError(
            `${id} 的${amountLabels[field] ?? field}记录不一致：原值 ${start}，按增减应为 ${value}，填报终值 ${group.set[field]}`,
          );
          conflict.domains = [domainByKind[kind]];
          conflict.row = group.totals.get(field);
          throw conflict;
        }
        fields[field] = value;
      }
      const evidence = [...group.evidence];
      const record = { type: "narrative.update", target: group.target, set: fields, evidence };
      this.records.push(record);
      // 可选更新仅可写入传入的单域副本。成功才发布；失败连同预登记的接受记录一起撤掉。
      const optional = <O extends OperationStateId>(
        key: O,
        label: string,
        apply: (candidate: Operation<O>) => void,
      ) => {
        const candidate = operationStateSchemas[key].parse(this.current(key)) as Operation<O>;
        try {
          apply(candidate);
          this.operations.set(key, candidate);
        } catch (error) {
          if (!(error instanceof NarrativeChangeConflictError)) throw error;
          this.records.splice(this.records.indexOf(record), 1);
          this.degradeToFact(label, error.message);
        }
      };
      yield { id, set: fields as Fields<K>, evidence, optional };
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
