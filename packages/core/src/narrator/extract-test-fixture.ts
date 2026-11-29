import { encodeTurnDeltaFixture } from "./pipeline/compile-delta";
import { buildTurnDeltaContract } from "./turn-delta";

/** 将离线模拟用的内核指令夹具编码为当前 TurnDelta 协议；生产入口不接受该夹具格式。 */
export function withIndependentEvents(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return value;
  const shape = value as Record<string, unknown>;
  const contract = buildTurnDeltaContract();
  if (Array.isArray(shape.events)) return encodeTurnDeltaFixture(shape, contract);
  if (!Array.isArray(shape.changes)) return value;
  const { changes, messages, ...rest } = shape;
  const events: { id: string; requires: string[]; changes: unknown[]; messages?: unknown[] }[] = [];
  for (const item of changes) {
    events.push({
      id: `fixture-event-${events.length + 1}`,
      requires: [],
      changes: [item],
    });
  }
  if (Array.isArray(messages)) {
    for (const msg of messages) {
      events.push({
        id: `fixture-event-${events.length + 1}`,
        requires: [],
        changes: [],
        messages: [msg],
      });
    }
  }
  return encodeTurnDeltaFixture({ ...rest, events }, contract);
}
