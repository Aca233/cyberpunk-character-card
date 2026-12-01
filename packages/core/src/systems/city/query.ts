import type { CityEvent, CityStatus } from "./schema";

/** 结算读取的城市事实索引；不包含媒体、玩家知情状态或场外推演游标。 */
export interface CityEventQueryState {
  readonly events: readonly string[];
  readonly eventFacts: Readonly<Record<string, Readonly<CityEvent>>>;
}

/** 最近城市动静仍按原先顺序和保留规则读取，不额外公开上层保留的后台事实。 */
export function listCityEvents(state: CityEventQueryState): readonly Readonly<CityEvent>[] {
  return state.events.map((key) => {
    const event = state.eventFacts[key];
    if (!event) throw new Error(`城市事件索引引用了不存在的事实：${key}`);
    return event;
  });
}

/** 上层调度按稳定身份读取自身保留的事实，不受最近动静索引淘汰影响。 */
export function findCityEventByKey(
  state: Pick<CityEventQueryState, "eventFacts">,
  key: string,
): Readonly<CityEvent> | undefined {
  return state.eventFacts[key];
}

export function nextCityEventKey(
  state: Pick<CityEventQueryState, "eventFacts">,
  id: string,
  openedAt: number,
  reserved: Iterable<string> = [],
): string {
  const base = `thread:${id}:${openedAt}`;
  const unavailable = new Set(reserved);
  let key = base;
  for (let index = 1; state.eventFacts[key] !== undefined || unavailable.has(key); index += 1)
    key = `${base}:${index}`;
  return key;
}

/** 查询当前仍留存的完整事实，包括已结束的事件；不改变保留期限或玩家可见性。 */
export function findCityEvent(
  state: CityEventQueryState,
  id: string,
): Readonly<CityEvent> | undefined {
  return listCityEvents(state).find((event) => event.id === id);
}

/** 按事实状态读取涉及的城区，保持事件顺序并去重；不推断缺省城区。 */
export function cityEventDistricts(
  state: CityEventQueryState,
  status: CityStatus,
): ReadonlySet<string> {
  const districts = new Set<string>();
  for (const event of listCityEvents(state)) {
    if (event.status === status && event.district !== undefined) districts.add(event.district);
  }
  return districts;
}
