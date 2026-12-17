import { stateOf } from "../../domains";
import type { ViewContext } from "../../kernel/system";
import { CONDITION_LABELS, healthDisplay, woundSlotOf, woundTag } from "./apply";
import {
  BODY_PART_LABELS,
  HealthStateSchema,
  INJURY_TIER_LABELS,
  LIMB_LABELS,
  WOUND_SLOT_LABELS,
} from "./schema";

const MINUTES_PER_DAY = 1440;

/** 玩家可见的生理状态：含具体伤势档案、痛觉阻断与断肢情况，健康条仅为状态读出 */
export function healthView({ world }: ViewContext) {
  const health = HealthStateSchema.parse(stateOf(world, "health"));
  const wounds = woundSlotOf(health);
  return {
    ...healthDisplay(health),
    wounds,
    woundLabel:
      health.condition === "up" ? WOUND_SLOT_LABELS[wounds] : CONDITION_LABELS[health.condition],
    painSuppressed: health.painSuppressed ?? false,
    condition: health.condition,
    conditionLabel: CONDITION_LABELS[health.condition],
    wound: woundTag(health),
    /** 不含战斗来源的伤势在健康面板展示；带来源的由战斗投影读取同一档案。 */
    injuries: health.injuries
      .filter((inj) => inj.combatSource === undefined)
      .map((inj) => ({
        ...inj,
        partLabel: inj.part ? BODY_PART_LABELS[inj.part] : null,
        tierLabel: INJURY_TIER_LABELS[inj.tier],
        daysLeft:
          inj.healsAt === null
            ? 0
            : Math.max(0, Math.ceil((inj.healsAt - world.time) / MINUTES_PER_DAY)),
      })),
    /** 断了还没装义肢的部位 */
    lostLimbs: health.lostLimbs.map((l) => ({ id: l, label: LIMB_LABELS[l] })),
    /** 术后适应恢复期 */
    recovery:
      health.recoveryUntil != null && health.recoveryUntil > world.time && health.recoveryNote
        ? {
            until: health.recoveryUntil,
            hoursLeft: Math.max(1, Math.ceil((health.recoveryUntil - world.time) / 60)),
            note: health.recoveryNote,
          }
        : null,
  };
}
