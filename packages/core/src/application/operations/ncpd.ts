import { defineOperationModule } from "../../kernel/system";

import { applyNcpd, tickAlerts } from "../../systems/ncpd/apply";

import { ncpdEvents } from "../../systems/ncpd/events";

import { ncpdObjectives } from "../../systems/ncpd/objectives";

import { ncpdRules } from "../../systems/ncpd/prompt";

import { type NcpdCommand, NcpdCommandSchema, type NcpdState } from "../../systems/ncpd/schema";

import { ncpdStatus } from "../../systems/ncpd/status";

import { ncpdView } from "../../systems/ncpd/view";

/** NCPD 警情：每隔一段在 NCPD 管得到的地点挂一条街头案子，并与势力地盘、帮规污点、通缉热度联动 */
export const ncpdOperations = defineOperationModule<NcpdState, NcpdCommand>({
  id: "ncpd",
  queries: ["world", "economy", "heat", "city", "factions"],
  commands: { ncpd: NcpdCommandSchema },
  apply: (draft, command, ctx) => applyNcpd(draft, command, ctx),
  tick: (draft, span, ctx) => tickAlerts(draft, span, ctx),
  rules: [ncpdRules],
  view: { key: "ncpd", project: ncpdView },
  status: ncpdStatus,
  objectives: ncpdObjectives,
  events: ncpdEvents,
});
