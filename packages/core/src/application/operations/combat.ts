import { type Command, defineOperationModule } from "../../kernel/system";

import { combatActions } from "../../systems/combat/actions";

import { applyCombat, setFoe, tickCombat } from "../../systems/combat/apply";

import { combatRules } from "../../systems/combat/prompt";

import {
  type CombatCommand,
  CombatCommandSchema,
  type CombatState,
} from "../../systems/combat/schema";

import { combatStatus } from "../../systems/combat/status";

import { combatView } from "../../systems/combat/view";
import type { NpcState } from "../../systems/npc";

/**
 * 战斗（用户 2026-11-03 定的"重新构建战斗体系"）：打斗过程全交给叙事，代码只记后果。
 * 每一架留下案底：死者有名有姓、伤口带着来历、流言会走样、录像在别人手里；战利品照旧
 */
export const combatOperations = defineOperationModule<CombatState, CombatCommand, never>({
  id: "combat",
  queries: ["economy", "factions", "health", "inventory", "npc", "stealth", "world"],
  commands: { combat: CombatCommandSchema },
  internal: {},
  apply: (draft, command, ctx) => applyCombat(draft, command, ctx),
  tick: (draft, span, ctx) => tickCombat(draft, span, ctx),
  on: {
    "health.died": (draft) => {
      draft.active = null;
    },
    "trauma.rescued": (draft) => {
      draft.active = null;
    },
    "npc.died": (draft, ctx) => {
      if (!draft.active) return;
      const npcs = ctx.read<NpcState>("npc").npcs;
      // 先登记人物死亡时也走同一条案底、家属和势力追责链。setFoe 不会再次杀死已死亡的人物。
      const emit: Command[] = [];
      for (const foe of draft.active.foes) {
        if (foe.npc === null || foe.state === "dead" || npcs[foe.npc]?.alive !== false) continue;
        const result = setFoe(
          draft,
          { type: "combat", action: "foe", target: foe.id, state: "dead" },
          ctx,
        );
        if (result.ok) emit.push(...(result.emit ?? []));
      }
      return emit;
    },
  },
  rules: [combatRules],
  actions: combatActions,
  view: { key: "combat", project: combatView },
  status: combatStatus,
});
