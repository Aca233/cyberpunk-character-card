import type { Command } from "../../kernel/system";
import type { HealthInternal } from "../health/schema";
import type { SyncHumanity } from "../humanity/schema";

export function fbcRecoveryNote(name: string): string {
  return `刚完成全身义体（${name}）换壳手术，72 小时内处于神经排异适应期，剧烈对抗易发失调与幻视`;
}

export function fbcSymptom(name: string): SyncHumanity {
  return {
    type: "humanity.sync",
    id: "chrome-overload",
    action: "set",
    stage: "unstable",
    symptom: `全身义体（${name}）带来持续肢体异化与感官剥离，需休养与压制`,
    reason: `完成全身义体机架「${name}」改造`,
  };
}

/** 完成换壳后从手术结束时刻起算适应期，新机架同时补齐四肢。 */
export function fbcAftercare(name: string, endsAt: number): Command[] {
  return [
    { type: "health.recovery", until: endsAt + 72 * 60, note: fbcRecoveryNote(name) },
    fbcSymptom(name),
    { type: "health.limb", action: "fit", slot: "arms", armSide: "both", name },
    { type: "health.limb", action: "fit", slot: "legs", armSide: "both", name },
  ] satisfies (HealthInternal | SyncHumanity)[];
}
