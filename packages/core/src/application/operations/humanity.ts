import { defineOperationModule } from "../../kernel/system";

import { applyHumanity, applySuppressHumanity } from "../../systems/humanity/apply";

import { humanityEvents } from "../../systems/humanity/events";

import { psychosisRules } from "../../systems/humanity/prompt";

import {
  type HumanityCommand,
  HumanityCommandSchema,
  type HumanityState,
  type SuppressHumanity,
  SuppressHumanitySchema,
} from "../../systems/humanity/schema";

import { humanityStatus } from "../../systems/humanity/status";

import { humanityView } from "../../systems/humanity/view";

export const humanityOperations = defineOperationModule<
  HumanityState,
  HumanityCommand,
  SuppressHumanity
>({
  id: "humanity",
  commands: { humanity: HumanityCommandSchema },
  internal: {
    "humanity.suppress": SuppressHumanitySchema,
  },
  apply(draft, command, ctx) {
    if (command.type === "humanity") return applyHumanity(draft, command, ctx.now);
    return applySuppressHumanity(draft, command, ctx.now);
  },
  rules: [psychosisRules],
  view: { key: "humanity", project: humanityView },
  status: humanityStatus,
  events: humanityEvents,
});
