import type { DamageTier } from "../../shared/physical";
import type { HealthState, Injury } from "./schema";

const DAY = 1440;

/** 创口处理后需要的恢复时间；玩家与 NPC 共用同一组生理规则。 */
export const INJURY_HEAL_MINUTES: Readonly<Record<DamageTier, number>> = {
  graze: DAY,
  heavy: 4 * DAY,
  lethal: 7 * DAY,
};

export function injuryOf(health: Pick<HealthState, "injuries">, id: string): Injury | undefined {
  return health.injuries.find((injury) => injury.id === id);
}

/** 治疗标记本身不代表愈合；必须已有明确恢复时刻且已经到期。 */
export function injuryRecovered(injury: Pick<Injury, "healsAt">, now: number): boolean {
  return injury.healsAt !== null && injury.healsAt <= now;
}
