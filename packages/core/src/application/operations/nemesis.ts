import { stateOf } from "../../domains";
import { defineOperationModule } from "../../kernel/system";

import type { CombatState } from "../../systems/combat";
import { applyNemesis, reapDeadNemeses } from "../../systems/nemesis/apply";
import { nemesisEvents } from "../../systems/nemesis/events";
import { nemesisRules, nemesisSection } from "../../systems/nemesis/prompt";
import {
  NEMESIS_RISE_HOURS,
  type NemesisCommand,
  NemesisCommandSchema,
  type NemesisState,
  NemesisStateSchema,
} from "../../systems/nemesis/schema";
import { nemesisThreats } from "../../systems/nemesis/threats";
import { nemesesEndedView, nemesisCardsView } from "../../systems/nemesis/view";
import type { NpcState } from "../../systems/npc";

/** 宿敌：记身份、败因、准备和了结；场外动作归统一单子（用户 2026-11-01 定的"全改"第 4 步） */
export const nemesisOperations = defineOperationModule<NemesisState, NemesisCommand>({
  id: "nemesis",
  queries: ["combat", "npc"],
  commands: { nemesis: NemesisCommandSchema },
  apply: applyNemesis,
  on: {
    /** 打完一仗：活着的有卡敌人在 24 小时内可以升级成宿敌 */
    "combat.end": (draft, ctx) => {
      const last = ctx.read<CombatState>("combat").last;
      const cards = ctx.read<NpcState>("npc").npcs;
      reapDeadNemeses(draft, cards, ctx.now);
      const foes = (last?.foes ?? []).filter((f) => cards[f.npc]?.alive).map((f) => f.npc);
      draft.recent = foes.length > 0 ? { foes, until: ctx.now + NEMESIS_RISE_HOURS * 60 } : null;
    },
    /** 宿敌死亡（含非战斗死亡或后台死亡）：自动从宿敌威胁表收口 */
    "npc.died": (draft, ctx) => {
      reapDeadNemeses(draft, ctx.read<NpcState>("npc").npcs, ctx.now);
    },
  },
  tick(draft, span) {
    if (draft.recent && span.to > draft.recent.until) draft.recent = null;
  },
  rules: [nemesisRules],
  sections: [
    {
      order: 120,
      title: "宿敌",
      render: ({ world }) =>
        nemesisSection(NemesisStateSchema.parse(stateOf(world, "nemesis") ?? {}), world.time) ||
        undefined,
    },
  ],
  view: { key: "nemesesEnded", project: nemesesEndedView },
  views: [{ key: "nemesisCards", project: nemesisCardsView }],
  threats: nemesisThreats,
  events: nemesisEvents,
});
