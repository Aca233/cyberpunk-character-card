import { stateOf } from "../../domains";
import { defineOperationModule } from "../../kernel/system";

import { applyBraindance, withBraindanceData } from "../../systems/braindance/apply";

import { braindanceEvents } from "../../systems/braindance/events";

import { braindanceRules, braindanceSection } from "../../systems/braindance/prompt";

import {
  type BraindanceCommand,
  BraindanceCommandSchema,
  type BraindanceState,
  BraindanceStateSchema,
} from "../../systems/braindance/schema";

import { braindanceView } from "../../systems/braindance/view";

/** 超梦系统：四级分类、沉浸/编辑双模式、三层扫描与现场录制 */
export const braindanceOperations = defineOperationModule<BraindanceState, BraindanceCommand>({
  id: "braindance",
  queries: [
    "commerce",
    "inventory",
    "safehouse",
    "world",
    "shards",
    "cyberware",
    "health",
    "humanity",
    "psychosis",
  ],
  commands: { braindance: BraindanceCommandSchema },
  apply: applyBraindance,
  data: withBraindanceData,
  rules: [braindanceRules],
  sections: [
    {
      order: 140,
      title: "超梦",
      render: ({ world, data, input, stage }) =>
        braindanceSection(
          BraindanceStateSchema.parse(stateOf(world, "braindance") ?? {}),
          data ?? {},
          input,
          world,
          stage,
        ) || undefined,
    },
  ],
  view: {
    key: "braindance",
    project: ({ world }) =>
      braindanceView(BraindanceStateSchema.parse(stateOf(world, "braindance") ?? {})),
  },
  events: braindanceEvents,
});
