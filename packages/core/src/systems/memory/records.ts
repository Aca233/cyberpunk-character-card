import { stateOf } from "../../domains";
import { type LogRecord, storyTimeline } from "../../kernel/turnlog";
import type { WorldState } from "../../kernel/world";
import { MemoryStateSchema } from "./schema";

const memoryRecordsCache = new WeakMap<
  WorldState,
  WeakMap<readonly LogRecord[], { length: number; result: LogRecord[] }>
>();

/** 仅供提示词与检索；保留存档日志和撤回语义，排除被玩家纠错否定的旧原文。同快照引用弱缓存避免重复过滤。 */
export function memoryRecords(world: WorldState, records: readonly LogRecord[]): LogRecord[] {
  const byRecords = memoryRecordsCache.get(world);
  const hit = byRecords?.get(records);
  if (hit?.length === records.length) return hit.result;
  const corrections = MemoryStateSchema.parse(stateOf(world, "memory") ?? {}).corrections;
  const { voided, reality, flashback } = storyTimeline(records);
  const corrected = new Set<number>();
  const filtered = records.filter((record) => {
    if (voided.has(record.seq)) return false;
    // 后台记录永远晚于所属回合；按 sourceSeq 过滤，不误伤同场稍后的新记录。
    if (record.kind === "background" && record.sourceSeq !== undefined)
      return !corrected.has(record.sourceSeq);
    if (record.kind !== "turn") return true;
    if (!reality.has(record.seq) && !flashback.has(record.seq)) return false;
    const correction = record.scene === undefined ? undefined : corrections[String(record.scene)];
    if (!correction || record.seq > correction.through) return true;
    corrected.add(record.seq);
    return false;
  });
  let map = byRecords;
  if (!map) {
    map = new WeakMap();
    memoryRecordsCache.set(world, map);
  }
  map.set(records, { length: records.length, result: filtered });
  map.set(filtered, { length: filtered.length, result: filtered });
  return filtered;
}
