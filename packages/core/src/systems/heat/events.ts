import { stateOf } from "../../domains";
import type { EventContext, SystemEvent } from "../../kernel/system";
import { openWarrants, pursuitLevelOf } from "./apply";
import { HeatStateSchema, PURSUIT_LABELS, WARRANT_SEVERITY_LABELS } from "./schema";

/** 警方布控升级、新挂/销除在逃案底与悬赏变动；不读取赏金猎人的隐藏资料 */
export function heatEvents({ before, after }: EventContext): readonly SystemEvent[] {
  const prevState = HeatStateSchema.parse(stateOf(before.world, "heat"));
  const nextState = HeatStateSchema.parse(stateOf(after.world, "heat"));
  const was = prevState.bounties.filter((b) => b.resolvedAt === null);
  const now = nextState.bounties.filter((b) => b.resolvedAt === null);
  const result: SystemEvent[] = [];
  const prevPursuit = pursuitLevelOf(prevState);
  const nextPursuit = pursuitLevelOf(nextState);
  if (nextState.stars > prevState.stars && nextPursuit !== prevPursuit) {
    result.push({
      source: "heat",
      icon: "warning",
      text: `警方布控升级：${PURSUIT_LABELS[prevPursuit]} → ${PURSUIT_LABELS[nextPursuit]}`,
      tone: "bad",
    });
  }
  const prevWarrants = new Map(openWarrants(prevState).map((w) => [w.id, w] as const));
  const nextWarrants = new Map(openWarrants(nextState).map((w) => [w.id, w] as const));
  for (const w of nextWarrants.values()) {
    if (!prevWarrants.has(w.id)) {
      result.push({
        source: "heat",
        icon: "warning",
        text: `录入在逃通缉档案（${WARRANT_SEVERITY_LABELS[w.severity]}）：${w.reason}`,
        tone: "bad",
      });
    }
  }
  for (const w of prevWarrants.values()) {
    if (!nextWarrants.has(w.id)) {
      result.push({
        source: "heat",
        icon: "attention",
        text: `通缉档案已销案：${w.reason}`,
        tone: "good",
      });
    }
  }
  for (const b of now) {
    const old = was.find((p) => p.id === b.id);
    if (old && old.reward === b.reward) continue;
    result.push({
      source: "heat",
      icon: "warning",
      text: `${old ? "悬赏变为" : "你被挂了悬赏"}：${b.reward.toLocaleString("en-US")} 欧元`,
      tone: old && b.reward < old.reward ? "good" : "bad",
    });
  }
  for (const b of was) {
    if (!now.some((n) => n.id === b.id)) {
      result.push({
        source: "heat",
        icon: "attention",
        text: "悬赏了结了",
        tone: "good",
      });
    }
  }
  return result;
}
