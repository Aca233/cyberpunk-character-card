import { stateOf } from "../../domains";
import { defineOperationModule } from "../../kernel/system";

import { chronicleActions } from "../../systems/chronicle/actions";

import { applyChronicle, applyChronicleEnd } from "../../systems/chronicle/apply";

import { chronicleRules, chronicleSection } from "../../systems/chronicle/prompt";

import {
  type ChronicleCommand,
  ChronicleCommandSchema,
  ChronicleEndSchema,
  type ChronicleInternal,
  type ChronicleState,
  ChronicleStateSchema,
} from "../../systems/chronicle/schema";

import { chronicleView, endedView } from "../../systems/chronicle/view";

/**
 * 履历：叙事模型在一段剧情告一段落时写的总结与玩家结束故事的记录。
 * 委托、死亡这些由投影从各系统现有的状态里拼出来，不在这里重复记
 */
export const chronicleOperations = defineOperationModule<
  ChronicleState,
  ChronicleCommand,
  ChronicleInternal
>({
  id: "chronicle",
  commands: {
    chronicle: ChronicleCommandSchema,
  },
  internal: {
    "chronicle.end": ChronicleEndSchema,
  },
  apply(draft, command, ctx) {
    if (command.type === "chronicle.end") return applyChronicleEnd(draft, command, ctx.now);
    return applyChronicle(draft, command, ctx.now);
  },
  rules: [chronicleRules],
  actions: chronicleActions,
  sections: [
    {
      order: 40,
      title: "履历",
      stages: ["extract"],
      render: ({ world }) =>
        chronicleSection(ChronicleStateSchema.parse(stateOf(world, "chronicle") ?? {})) ||
        undefined,
    },
  ],
  view: { key: "ended", project: endedView },
  views: [{ key: "chronicle", project: chronicleView }],
});
