import { stateOf } from "../../domains";
import { defineOperationModule } from "../../kernel/system";

import { recordFallout } from "../../systems/fallout/apply";

import { falloutSection } from "../../systems/fallout/prompt";

import {
  type FalloutRecord,
  FalloutRecordSchema,
  type FalloutState,
  FalloutStateSchema,
} from "../../systems/fallout/schema";

/** 近期后果：回合流程每轮把生效的指令归类后记下来，提醒叙事模型别重复、别让失败落空 */
export const falloutOperations = defineOperationModule<FalloutState, never, FalloutRecord>({
  id: "fallout",
  commands: {},
  internal: { "fallout.record": FalloutRecordSchema },
  apply: (draft, command, ctx) => recordFallout(draft, command, ctx),
  sections: [
    {
      order: 60,
      title: "近期后果",
      stages: ["judge", "narrate"],
      render: ({ world }) =>
        falloutSection(FalloutStateSchema.parse(stateOf(world, "fallout") ?? {})) || undefined,
    },
  ],
});
