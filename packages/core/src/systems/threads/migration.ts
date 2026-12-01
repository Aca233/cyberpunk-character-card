import { z } from "zod";
import type { WorldState } from "../../kernel/world";
import {
  type CityEvent,
  CityEventKeySchema,
  CityEventSchema,
  CityStateSchema,
  CityStatusSchema,
  CityWeightSchema,
} from "../city";
import { ClosedThreadSchema, ThreadSchema, ThreadStepSchema, ThreadsStateSchema } from "./schema";

/** 只供一次性全历史转换；正常结算和读档仅接受当前所有者结构。 */
const StrictThreadSchema = ThreadSchema.extend({
  steps: z.array(ThreadStepSchema.strict()),
}).strict();
const StrictClosedThreadSchema = ClosedThreadSchema.extend({
  steps: z.array(ThreadStepSchema.strict()),
}).strict();
const StrictThreadsSchema = ThreadsStateSchema.extend({
  threads: z.array(StrictThreadSchema),
  closed: z.array(StrictClosedThreadSchema),
}).strict();
const StrictCitySchema = CityStateSchema.safeExtend({
  eventFacts: z.record(CityEventKeySchema, CityEventSchema.strict()),
}).strict();
const {
  eventFacts: _eventFacts,
  eventPins: _eventPins,
  ...legacyCityShape
} = CityStateSchema.shape;
const LegacyCitySchema = z.strictObject({
  ...legacyCityShape,
  events: z.array(CityEventSchema.strict()),
});
const LegacyStepSchema = z.strictObject({
  ...ThreadStepSchema.shape,
  news: z.string().min(1).max(80),
});
const LegacyThreadSchema = StrictThreadSchema.omit({ eventKey: true })
  .extend({
    steps: z.array(LegacyStepSchema),
    title: z.string().min(1).max(24),
    district: z.string().trim().min(1).max(20).nullable().default(null),
    weight: CityWeightSchema.default("normal"),
    status: CityStatusSchema.default("brewing"),
  })
  .strict();
const LegacyClosedThreadSchema = LegacyThreadSchema.extend({
  closedAt: z.number().int(),
  end: z.string().min(1).max(160),
}).strict();
const LegacyThreadsSchema = z
  .object({
    threads: z.array(LegacyThreadSchema).default([]),
    closed: z.array(LegacyClosedThreadSchema).default([]),
  })
  .strict();
type LegacyThread = z.infer<typeof LegacyThreadSchema>;
type LegacyClosedThread = z.infer<typeof LegacyClosedThreadSchema>;
type LegacyEntry = LegacyThread | LegacyClosedThread;
type CurrentThread = z.infer<typeof ThreadSchema>;
type CurrentClosedThread = z.infer<typeof ClosedThreadSchema>;
type CurrentEntry = CurrentThread | CurrentClosedThread;

function object(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error(`${label} 不是有效对象，不能转换城市事件所有者`);
  return value as Record<string, unknown>;
}

/** Zod 普通对象会剥离嵌套未知字段；一次性转换必须明确拒绝，不能顺带丢弃旧数据。 */
function rejectDroppedFields(raw: unknown, parsed: unknown, path: string): void {
  if (typeof raw !== "object" || raw === null) return;
  if (Array.isArray(raw)) {
    if (!Array.isArray(parsed) || raw.length !== parsed.length)
      throw new Error(`${path} 转换时改变了记录数量`);
    for (const [index, value] of raw.entries())
      rejectDroppedFields(value, parsed[index], `${path}[${index}]`);
    return;
  }
  const target = object(parsed, path);
  for (const [key, value] of Object.entries(raw)) {
    if (!Object.hasOwn(target, key)) throw new Error(`${path}.${key} 不是已知字段，不能静默丢弃`);
    rejectDroppedFields(value, target[key], `${path}.${key}`);
  }
}

function sameInstance(a: LegacyEntry, b: CurrentEntry): boolean {
  return (
    a.id === b.id &&
    a.openedAt === b.openedAt &&
    a.kind === b.kind &&
    a.owner === b.owner &&
    a.seed === b.seed
  );
}

function sameFields(thread: LegacyEntry, event: CityEvent): boolean {
  return (
    thread.id === event.id &&
    thread.title === event.title &&
    (thread.district ?? undefined) === event.district &&
    thread.weight === event.weight &&
    thread.status === event.status &&
    (!("end" in thread) || thread.end === event.body)
  );
}

function fieldsOf(thread: LegacyEntry) {
  return {
    id: thread.id,
    title: thread.title,
    ...(thread.district !== null ? { district: thread.district } : {}),
    weight: thread.weight,
    status: thread.status,
  };
}

function bodyFromThread(thread: LegacyEntry): { body: string; at: number } | undefined {
  if ("end" in thread) return { body: thread.end, at: thread.closedAt };
  const lastMove = thread.steps.findLast((step) => step.kind === "move");
  if (lastMove) return { body: lastMove.text, at: lastMove.at };
  // 旧版自动生成的宿敌只有调度记录，尚未写城市事件；它的初始化正文就是固定阶段。
  if (
    thread.kind === "nemesis" &&
    thread.steps.length === 0 &&
    thread.owner !== null &&
    thread.id === `nemesis-${thread.owner}`.slice(0, 40) &&
    thread.seed === null &&
    thread.stage === "刚输给玩家，在舔伤口" &&
    thread.want.startsWith("找玩家算账：") &&
    thread.district === null &&
    thread.weight === "normal" &&
    thread.status === "brewing"
  )
    return { body: thread.stage, at: thread.openedAt };
  return undefined;
}

/**
 * 将旧 city.events / Thread 的可写镜像改为唯一城市事实和调度引用。
 * previous 必须是同一历史分支紧邻此前的已转换世界，用于保留已退出30项索引的完整正文。
 * 无法证明正文的孤立快照明确拒绝，调用方应从初态逐条转换完整日志。
 */
export function migrateCityThreadOwnership(world: WorldState, previous?: WorldState): WorldState {
  const rawCity = object(world.slices.city, "城市状态");
  const rawThreads = object(world.slices.threads, "局势状态");
  const hasFacts = Object.hasOwn(rawCity, "eventFacts");
  const hasPins = Object.hasOwn(rawCity, "eventPins");
  if (hasFacts || hasPins) {
    if (!hasFacts || !hasPins) throw new Error("城市事件所有者转换只完成了一部分，不能继续读档");
    const city = StrictCitySchema.parse(rawCity);
    const threads = StrictThreadsSchema.parse(rawThreads);
    rejectDroppedFields(rawCity, city, "city");
    rejectDroppedFields(rawThreads, threads, "threads");
    const indexedIds = new Set<string>();
    for (const key of [...city.events, ...city.eventPins]) {
      if (!city.eventFacts[key]) throw new Error(`城市事件索引缺少事实 ${key}`);
    }
    for (const key of city.events) {
      const id = city.eventFacts[key]?.id;
      if (id === undefined || indexedIds.has(id))
        throw new Error(`城市事件索引包含重复的事实 ${id}`);
      indexedIds.add(id);
    }
    if (new Set(city.eventPins).size !== city.eventPins.length)
      throw new Error("城市事件保留引用重复，不能继续读档");
    const retained = new Set([...city.events, ...city.eventPins]);
    for (const key of Object.keys(city.eventFacts)) {
      if (!retained.has(key)) throw new Error(`城市事实 ${key} 没有保留依据，不能继续读档`);
    }
    const threadKeys = new Set<string>();
    for (const entry of [...threads.closed, ...threads.threads]) {
      const fact = city.eventFacts[entry.eventKey];
      if (!fact || !city.eventPins.includes(entry.eventKey))
        throw new Error(`局势 ${entry.id} 缺少保留的城市事实 ${entry.eventKey}`);
      if (fact.id !== entry.id || threadKeys.has(entry.eventKey))
        throw new Error(`局势 ${entry.id} 的城市事实身份不一致或被多个实例共用`);
      threadKeys.add(entry.eventKey);
    }
    return world;
  }

  const legacyCity = LegacyCitySchema.parse(rawCity);
  const legacyEvents = legacyCity.events;
  const legacyThreads = LegacyThreadsSchema.parse(rawThreads);
  rejectDroppedFields(rawCity, legacyCity, "city");
  rejectDroppedFields(rawThreads, legacyThreads, "threads");
  const eventsById = new Map<string, CityEvent>();
  for (const event of legacyEvents) {
    if (eventsById.has(event.id)) throw new Error(`城市事件 ${event.id} 重复，不能无损转换`);
    eventsById.set(event.id, event);
  }
  const priorCity = previous ? CityStateSchema.parse(previous.slices.city) : undefined;
  const priorThreads = previous ? ThreadsStateSchema.parse(previous.slices.threads) : undefined;
  const priorEntries: CurrentEntry[] = priorThreads
    ? [...priorThreads.closed, ...priorThreads.threads]
    : [];
  const usedPriorKeys = new Set<string>();
  const allocatedKeys = new Set<string>(Object.keys(priorCity?.eventFacts ?? {}));
  const eventFacts: Record<string, CityEvent> = {};
  const eventPins: string[] = [];
  const entries: { legacy: LegacyEntry; current: CurrentEntry; closed: boolean }[] = [];

  const keyFor = (thread: LegacyEntry): string => {
    const candidates = priorEntries.filter(
      (prior) => !usedPriorKeys.has(prior.eventKey) && sameInstance(thread, prior),
    );
    const exactClosed =
      "end" in thread
        ? candidates.find(
            (prior) =>
              "closedAt" in prior &&
              prior.closedAt === thread.closedAt &&
              priorCity?.eventFacts[prior.eventKey]?.body === thread.end,
          )
        : undefined;
    const matching = exactClosed ?? candidates.find((prior) => !("closedAt" in prior));
    if (matching) {
      usedPriorKeys.add(matching.eventKey);
      return matching.eventKey;
    }
    const base = `thread:${thread.id}:${thread.openedAt}`;
    let key = base;
    for (let suffix = 1; allocatedKeys.has(key); suffix += 1) key = `${base}:${suffix}`;
    allocatedKeys.add(key);
    return key;
  };

  const convert = (thread: LegacyEntry, closed: boolean): CurrentEntry => {
    const {
      title: _title,
      district: _district,
      weight: _weight,
      status: _status,
      ...privateFields
    } = thread;
    const eventKey = keyFor(thread);
    const { end: _end, ...withoutEnd } = privateFields as typeof privateFields & { end?: string };
    const current = closed
      ? ClosedThreadSchema.parse({ ...withoutEnd, eventKey })
      : ThreadSchema.parse({ ...privateFields, eventKey });
    entries.push({ legacy: thread, current, closed });
    eventPins.push(eventKey);
    return current;
  };
  // 旧closed按入队顺序保留；相同id同刻重开时先匹配既有closed，再匹配活跃实例。
  const closed = legacyThreads.closed.map((thread) => convert(thread, true) as CurrentClosedThread);
  const threads = legacyThreads.threads.map((thread) => convert(thread, false) as CurrentThread);
  const sharedKeys = new Map<string, string>();
  for (const event of legacyEvents) {
    const matching = entries.filter(({ legacy }) => sameFields(legacy, event));
    matching.sort(
      (a, b) =>
        b.legacy.openedAt - a.legacy.openedAt ||
        Number(a.closed) - Number(b.closed) ||
        entries.indexOf(b) - entries.indexOf(a),
    );
    const key = matching[0]?.current.eventKey ?? `event:${event.id}`;
    sharedKeys.set(event.id, key);
    eventFacts[key] = event;
  }
  for (const { legacy, current } of entries) {
    if (eventFacts[current.eventKey]) continue;
    const prior = priorCity?.eventFacts[current.eventKey];
    const inferred = bodyFromThread(legacy);
    if (!prior && !inferred)
      throw new Error(
        `局势 ${legacy.id} 的完整初始正文已退出城市索引；必须从完整历史逐条转换，不能用阶段摘要替代`,
      );
    // 新move/close正文可以完整恢复；推迟/插手只改调度时间，不能覆盖城市事实时间。
    const replaceBody = inferred && (!prior || inferred.at >= prior.updatedAt);
    const source = replaceBody ? inferred : undefined;
    eventFacts[current.eventKey] = CityEventSchema.parse({
      ...fieldsOf(legacy),
      body: source?.body ?? prior?.body ?? inferred?.body,
      startedAt: prior?.startedAt ?? legacy.openedAt,
      updatedAt: source?.at ?? prior?.updatedAt ?? inferred?.at,
    });
  }
  const city = CityStateSchema.parse({
    ...legacyCity,
    events: legacyEvents.map((event) => sharedKeys.get(event.id)),
    eventFacts,
    eventPins,
  });
  return {
    ...world,
    slices: {
      ...world.slices,
      city,
      threads: ThreadsStateSchema.parse({ threads, closed }),
    },
  };
}
