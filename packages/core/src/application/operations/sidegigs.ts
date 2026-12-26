import { stateOf } from "../../domains";
import { defineOperationModule } from "../../kernel/system";
import { applySidegig, sidegigsView } from "../../systems/sidegigs/apply";
import { sidegigsObjectives } from "../../systems/sidegigs/objectives";
import { sidegigRules } from "../../systems/sidegigs/prompt";
import {
  type SidegigCommand,
  SidegigCommandSchema,
  type SidegigsState,
} from "../../systems/sidegigs/schema";
import { sidegigsStatus } from "../../systems/sidegigs/status";
import type { TravelState } from "../../systems/travel/schema";
import { WorldClockStateSchema } from "../../systems/world";

/** 拳赛和赛车：与势力看场、地盘火拼与押金特权联动；赢了拿奖金、留名并在中/高阶赛场赢得势力尊重 */
export const sidegigsOperations = defineOperationModule<SidegigsState, SidegigCommand>({
  id: "sidegigs",
  queries: ["economy", "character", "world", "travel", "factions", "health", "combat", "cyberware"],
  commands: { sidegig: SidegigCommandSchema },
  apply: (draft, command, ctx) => applySidegig(draft, command, ctx),
  on: {
    "vehicle.sold": (draft, ctx) => {
      const id = draft.active?.vehicle;
      if (id && !ctx.read<TravelState>("travel").vehicles.some((v) => v.id === id))
        draft.active = null;
    },
  },
  rules: [sidegigRules],
  objectives: sidegigsObjectives,
  view: {
    key: "sidegigs",
    project: ({ world, data }) =>
      sidegigsView(
        stateOf(world, "sidegigs"),
        data,
        WorldClockStateSchema.parse(stateOf(world, "world")).location,
        world.time,
        stateOf(world, "factions"),
      ),
  },
  status: sidegigsStatus,
});
