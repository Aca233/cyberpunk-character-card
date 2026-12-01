import { stateOf } from "../../domains";
import type { WorldState } from "../../kernel/world";
import { CombatStateSchema } from "./schema";

export interface CombatRumorPublicFact {
  readonly id: string;
  readonly text: string;
  readonly district: string;
  readonly at: number;
  readonly spreading: boolean;
}

/** 已传播的当地说法；停止传播不抹去当地既有传闻，也不补入真相或录像信息。 */
export function combatRumorPublicFacts(world: WorldState): readonly CombatRumorPublicFact[] {
  const combat = CombatStateSchema.parse(stateOf(world, "combat"));
  return combat.rumors.flatMap((rumor) => {
    return rumor.hops.map((hop, index) => {
      const drifts = new Set(hop.drifts);
      const claims = [
        `当地流传过一场冲突的说法，传言死了 ${hop.count} 人`,
        ...(drifts.has("motive") ? ["有人声称当事人是主动下黑手"] : []),
        ...(drifts.has("face") ? ["对当事人长相的说法不一，身份尚未确认"] : []),
        ...(drifts.has("method") ? ["有人声称当事人手段骇人，细节尚未确认"] : []),
      ];
      return {
        id: `combat-rumor:${rumor.id}:${index}`,
        text: `${hop.district}：${claims.join("；")}。`,
        district: hop.district,
        at: hop.at,
        spreading: rumor.stopped === null,
      };
    });
  });
}
