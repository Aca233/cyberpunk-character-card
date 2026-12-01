import type { Draft } from "immer";
import type { ApplyOutcome } from "../../kernel/system";
import { findCityEvent, listCityEvents } from "./query";
import {
  BULLETINS_KEPT,
  CITY_KEPT,
  type CityBulletinCommand,
  type CityEventCommand,
  type CityEventRelease,
  type CityRumorCommand,
  type CityState,
  RUMORS_KEPT,
  type RumorHeard,
} from "./schema";

/** 记一条传闻：同样的原话不重复记；说的动静要对得上 */
export function applyRumor(
  draft: Draft<CityState>,
  command: CityRumorCommand,
  now: number,
): ApplyOutcome {
  const { type: _type, ...rumor } = command;
  if (rumor.event !== undefined && !findCityEvent(draft, rumor.event)) {
    return { ok: false, reason: `没有 id 为 ${rumor.event} 的动静` };
  }
  if (draft.rumors.some((r) => r.text === rumor.text)) return { ok: true };
  draft.rumors.push({ ...rumor, id: draft.nextRumor, at: now, heard: false });
  draft.nextRumor += 1;
  if (draft.rumors.length > RUMORS_KEPT) draft.rumors.splice(0, draft.rumors.length - RUMORS_KEPT);
  return { ok: true };
}

/** 正文里有人把一条传闻说给玩家听了：标成听说，之后进玩家的街头频道 */
export function applyRumorHeard(draft: Draft<CityState>, command: RumorHeard): ApplyOutcome {
  const rumor = draft.rumors.find((r) => r.id === command.id && r.id > 0);
  if (!rumor) return { ok: false, reason: `没有编号为 ${command.id} 的街头传闻` };
  if (rumor.heard) return { ok: true, notes: [`传闻 #${command.id} 玩家已经听说过了`] };
  rumor.heard = true;
  return { ok: true };
}

/** 记一段新闻快讯或电台插段，编号递增；玩家在侧栏「新闻」里看 */
export function applyBulletin(
  draft: Draft<CityState>,
  command: CityBulletinCommand,
  now: number,
): ApplyOutcome {
  const { type: _type, ...bulletin } = command;
  draft.bulletins.push({ ...bulletin, id: draft.nextBulletin, at: now });
  draft.nextBulletin += 1;
  if (draft.bulletins.length > BULLETINS_KEPT) {
    draft.bulletins.splice(0, draft.bulletins.length - BULLETINS_KEPT);
  }
  // N54 快讯/电台已公开播报的内容同步标为玩家已知，避免「新闻刚播完但传闻仍显示玩家尚未听说」
  const broadcast = `${bulletin.title} ${bulletin.text}`;
  for (const r of draft.rumors) {
    if (r.heard) continue;
    const ev = r.event ? findCityEvent(draft, r.event) : undefined;
    if (r.reach === "city" || (ev && ev.title.length >= 2 && broadcast.includes(ev.title))) {
      r.heard = true;
    }
  }
  return { ok: true };
}

/** 最近索引与上层引用都已释放的事实才删除；city 无需反向读取任何调度系统。 */
function pruneEventFacts(draft: Draft<CityState>): void {
  const kept = new Set([...draft.events, ...draft.eventPins]);
  for (const key of Object.keys(draft.eventFacts)) {
    if (!kept.has(key)) delete draft.eventFacts[key];
  }
}

export function releaseCityEvents(
  draft: Draft<CityState>,
  command: CityEventRelease,
): ApplyOutcome {
  const released = new Set(command.keys);
  draft.eventPins = draft.eventPins.filter((key) => !released.has(key));
  pruneEventFacts(draft);
  return { ok: true };
}

/** 唯一事实写入：最近索引最多 CITY_KEPT 项，上层引用仅延长正文保留、不扩大公开索引。 */
export function applyCityEvent(
  draft: Draft<CityState>,
  command: CityEventCommand,
  now: number,
): ApplyOutcome {
  const { type: _type, key: explicitKey, retain, indexed = true, ...event } = command;
  const priorIndex = draft.events.findIndex((key) => draft.eventFacts[key]?.id === event.id);
  const priorKey = priorIndex >= 0 ? draft.events[priorIndex] : undefined;
  const priorIndexedFact = priorKey !== undefined ? draft.eventFacts[priorKey] : undefined;
  // 未指定身份的写入继续按当前城市动静 id 更新，不能生成同一保留条目的可写副本。
  let key = explicitKey ?? priorKey ?? `event:${event.id}`;
  // 收场正文是被引用业务实例的历史结局；后来同名动静另立事实，不能改写旧结局。
  if (
    explicitKey === undefined &&
    priorIndexedFact?.status === "over" &&
    priorKey !== undefined &&
    draft.eventPins.includes(priorKey)
  ) {
    const base = `event:${event.id}`;
    key = base;
    for (let suffix = 1; draft.eventPins.includes(key); suffix += 1) key = `${base}:${suffix}`;
  }
  const old = draft.eventFacts[key];
  if (old && old.id !== event.id) return { ok: false, reason: "城市事实身份与事件 id 不一致" };
  const wasIndexed = draft.events.includes(key);
  if (old) {
    Object.assign(old, event, { updatedAt: now });
    if (event.district === undefined) delete old.district;
    // 被最近索引淘汰后重新出现，仍按原城市动静规则重置该次收录的开始时间。
    if (indexed && !wasIndexed) old.startedAt = priorIndexedFact?.startedAt ?? now;
  } else {
    draft.eventFacts[key] = {
      ...event,
      startedAt: indexed ? (priorIndexedFact?.startedAt ?? now) : now,
      updatedAt: now,
    };
  }
  if (retain === true && !draft.eventPins.includes(key)) draft.eventPins.push(key);
  if (indexed && !wasIndexed) {
    // 同 id 重新开立是新调度实例；最近索引仍只有一项，旧关闭实例的事实由 pin 保留。
    if (priorIndex >= 0) draft.events[priorIndex] = key;
    else draft.events.push(key);
  }
  while (draft.events.length > CITY_KEPT) {
    const over = listCityEvents(draft).findIndex((event) => event.status === "over");
    draft.events.splice(Math.max(over, 0), 1);
  }
  pruneEventFacts(draft);
  return { ok: true };
}
