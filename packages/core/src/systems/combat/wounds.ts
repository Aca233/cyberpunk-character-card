import { type HealthState, injuryOf } from "../health";
import type { Wound } from "./schema";

/** 健康记录负责生理状态；来源档案只在旧记录缺失时提供保守展示。 */
export function woundPhysiology(wound: Wound, health: Pick<HealthState, "injuries"> | undefined) {
  const injury = health === undefined ? undefined : injuryOf(health, wound.id);
  return {
    part: injury?.part ?? wound.part,
    tier: injury?.tier ?? wound.tier,
    at: injury?.at ?? wound.at,
    treated: injury?.treated ?? wound.treated,
    healsAt: injury === undefined ? wound.healsAt : injury.healsAt,
  };
}

/** 现有磁盘字段暂作来源档案的恢复快照，不反向决定健康状态或治疗计费。 */
export function syncWoundCare(wounds: Wound[], health: Pick<HealthState, "injuries">): void {
  for (const wound of wounds) {
    const injury = injuryOf(health, wound.id);
    if (!injury) continue;
    wound.healsAt = injury.healsAt;
    wound.treated = injury.treated;
  }
}
