import { defineOperationModule } from "../../kernel/system";

import {
  applyHumanity,
  applySuppressHumanity,
  applySyncHumanity,
} from "../../systems/humanity/apply";

import { humanityEvents } from "../../systems/humanity/events";

import { psychosisRules } from "../../systems/humanity/prompt";

import {
  type HumanityCommand,
  HumanityCommandSchema,
  type HumanityState,
  type SuppressHumanity,
  SuppressHumanitySchema,
  type SyncHumanity,
  SyncHumanitySchema,
} from "../../systems/humanity/schema";

import { humanityStatus } from "../../systems/humanity/status";

import { humanityView } from "../../systems/humanity/view";

export const humanityOperations = defineOperationModule<
  HumanityState,
  HumanityCommand,
  SuppressHumanity | SyncHumanity
>({
  id: "humanity",
  commands: { humanity: HumanityCommandSchema },
  internal: {
    "humanity.suppress": SuppressHumanitySchema,
    "humanity.sync": SyncHumanitySchema,
  },
  apply(draft, command, ctx) {
    if (command.type === "humanity") return applyHumanity(draft, command, ctx.now);
    if (command.type === "humanity.sync") return applySyncHumanity(draft, command, ctx.now);
    return applySuppressHumanity(draft, command, ctx.now);
  },
  on: {
    rest: (draft, ctx) => {
      // 完整睡眠后，短时连开斯安威斯坦引发的急性神经炙烤得以缓和
      applySyncHumanity(
        draft,
        {
          type: "humanity.sync",
          id: "sandevistan-burn",
          action: "clear",
          reason: "充分睡眠后，高频使用加速义体带来的神经炙烤感退去",
        },
        ctx.now,
      );
    },
  },
  rules: [psychosisRules],
  view: { key: "humanity", project: humanityView },
  status: humanityStatus,
  events: humanityEvents,
});
