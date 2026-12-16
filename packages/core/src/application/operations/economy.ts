import { defineOperationModule } from "../../kernel/system";

import { applyLoot, applyMoney } from "../../systems/economy/apply";

import { economyRules } from "../../systems/economy/prompt";

import {
  type EconomyState,
  type LootCommand,
  LootCommandSchema,
  type MoneyCommand,
  MoneyCommandSchema,
} from "../../systems/economy/schema";

import { economyStatus } from "../../systems/economy/status";

import { moneyView } from "../../systems/economy/view";

/** 欧元：身上的钱与生活体面 */
export const economyOperations = defineOperationModule<EconomyState, LootCommand, MoneyCommand>({
  id: "economy",
  commands: { loot: LootCommandSchema },
  internal: {
    money: MoneyCommandSchema,
  },
  apply: (draft, command, ctx) =>
    command.type === "money" ? applyMoney(draft, command) : applyLoot(draft, command, ctx.facts),
  rules: [economyRules],
  view: { key: "money", project: moneyView },
  status: economyStatus,
});
