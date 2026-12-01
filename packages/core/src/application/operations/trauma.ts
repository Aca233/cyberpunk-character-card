import { defineOperationModule } from "../../kernel/system";

import { traumaActions } from "../../systems/trauma/actions";

import { applyTrauma, tickTrauma } from "../../systems/trauma/apply";

import { traumaEvents } from "../../systems/trauma/events";

import { traumaRules } from "../../systems/trauma/prompt";

import {
  type TraumaCommand,
  TraumaCommandSchema,
  type TraumaState,
} from "../../systems/trauma/schema";

import { traumaStatus } from "../../systems/trauma/status";

import { traumaView } from "../../systems/trauma/view";

/** 创伤小组会籍：买一期管 30 天，倒下或濒死时按档位、地点、交火和热度判断来不来 */
export const traumaOperations = defineOperationModule<TraumaState, TraumaCommand>({
  id: "trauma",
  queries: ["world", "economy", "health", "combat", "heat"],
  commands: { trauma: TraumaCommandSchema },
  apply: (draft, command, ctx) => applyTrauma(draft, command, ctx),
  tick: (draft, span) => tickTrauma(draft, span),
  rules: [traumaRules],
  view: { key: "trauma", project: traumaView },
  status: traumaStatus,
  events: traumaEvents,
  actions: traumaActions,
});
