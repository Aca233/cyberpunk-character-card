import { stateOf } from "../../domains";
import type { WorldState } from "../../kernel/world";
import { type CityEvent, type CityState, CityStateSchema, findCityEventByKey } from "../city";
import { type ClosedThread, type Thread, type ThreadsState, ThreadsStateSchema } from "./schema";

interface ThreadFacts {
  readonly title: CityEvent["title"];
  readonly body: CityEvent["body"];
  readonly district: string | null;
  readonly weight: CityEvent["weight"];
  readonly status: CityEvent["status"];
  readonly factStartedAt: number;
  readonly factUpdatedAt: number;
}

export type ProjectedThread = Readonly<Thread> & ThreadFacts;
export type ProjectedClosedThread = Readonly<ClosedThread> & ThreadFacts & { readonly end: string };

export interface ProjectedThreads {
  readonly threads: readonly ProjectedThread[];
  readonly closed: readonly ProjectedClosedThread[];
}

function checkReferences(state: ThreadsState, city: CityState): void {
  const used = new Set<string>();
  for (const thread of [...state.threads, ...state.closed]) {
    const event = findCityEventByKey(city, thread.eventKey);
    if (!event) throw new Error(`局势 ${thread.id} 引用的城市事实 ${thread.eventKey} 不存在`);
    if (event.id !== thread.id)
      throw new Error(`局势 ${thread.id} 引用的城市事实编号不一致：${event.id}`);
    if (!city.eventPins.includes(thread.eventKey))
      throw new Error(`局势 ${thread.id} 缺少城市事实保留标记 ${thread.eventKey}`);
    if (used.has(thread.eventKey)) throw new Error(`多个局势重复引用城市事实 ${thread.eventKey}`);
    used.add(thread.eventKey);
  }
}

/** 存档与断点共同校验跨系统引用，不补事实、不改动知情与调度状态。 */
export function validateThreadCityReferences(world: WorldState): void {
  checkReferences(
    ThreadsStateSchema.parse(stateOf(world, "threads")),
    CityStateSchema.parse(stateOf(world, "city")),
  );
}

/** 合并只读事实与私有调度；不把幕后事实写成玩家已知，也不改变消息步骤。 */
export function projectedThreads(world: WorldState): ProjectedThreads {
  const state = ThreadsStateSchema.parse(stateOf(world, "threads") ?? {});
  const city = CityStateSchema.parse(stateOf(world, "city") ?? {});
  checkReferences(state, city);
  const project = <T extends Thread>(thread: T): Readonly<T> & ThreadFacts => {
    const event = findCityEventByKey(city, thread.eventKey);
    if (!event) {
      throw new Error(`局势 ${thread.id} 引用的城市事实 ${thread.eventKey} 不存在`);
    }
    if (event.id !== thread.id) {
      throw new Error(`局势 ${thread.id} 引用的城市事实编号不一致：${event.id}`);
    }
    return {
      ...thread,
      title: event.title,
      body: event.body,
      district: event.district ?? null,
      weight: event.weight,
      status: event.status,
      factStartedAt: event.startedAt,
      factUpdatedAt: event.updatedAt,
    };
  };
  return {
    threads: state.threads.map(project),
    closed: state.closed.map((thread) => {
      const projected = project(thread);
      return { ...projected, end: projected.body };
    }),
  };
}
