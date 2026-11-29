import type { CityEvent, CityStatus } from "./schema";

/** 结算读取的城市事实索引；不包含媒体、玩家知情状态或场外推演游标。 */
export interface CityEventQueryState {
  readonly events: readonly Readonly<CityEvent>[];
}

/** 查询当前仍留存的完整事实，包括已结束的事件；不改变保留期限或玩家可见性。 */
export function findCityEvent(
  state: CityEventQueryState,
  id: string,
): Readonly<CityEvent> | undefined {
  return state.events.find((event) => event.id === id);
}

/** 按事实状态读取涉及的城区，保持事件顺序并去重；不推断缺省城区。 */
export function cityEventDistricts(
  state: CityEventQueryState,
  status: CityStatus,
): ReadonlySet<string> {
  const districts = new Set<string>();
  for (const event of state.events) {
    if (event.status === status && event.district !== undefined) districts.add(event.district);
  }
  return districts;
}
