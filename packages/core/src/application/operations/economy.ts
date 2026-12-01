import { defineOperationModule } from "../../kernel/system";

import {
  applyChromeCare,
  applyChromeCareDue,
  applyLoot,
  applyMoney,
} from "../../systems/economy/apply";

import { economyRules } from "../../systems/economy/prompt";

import {
  type ChromeCareCommand,
  ChromeCareCommandSchema,
  type ChromeCareDueCommand,
  ChromeCareDueCommandSchema,
  type EconomyState,
  type LootCommand,
  LootCommandSchema,
  type MoneyCommand,
  MoneyCommandSchema,
} from "../../systems/economy/schema";

import { economyStatus } from "../../systems/economy/status";

import { moneyView } from "../../systems/economy/view";

/** 欧元：身上的钱、生活体面与重度义体神经校准账单 */
export const economyOperations = defineOperationModule<
  EconomyState,
  LootCommand,
  MoneyCommand | ChromeCareCommand | ChromeCareDueCommand
>({
  id: "economy",
  commands: { loot: LootCommandSchema },
  internal: {
    money: MoneyCommandSchema,
    "economy.payChromeCare": ChromeCareCommandSchema,
    "economy.setChromeCareDue": ChromeCareDueCommandSchema,
  },
  apply: (draft, command, ctx) =>
    command.type === "money"
      ? applyMoney(draft, command)
      : command.type === "economy.payChromeCare"
        ? applyChromeCare(draft, command)
        : command.type === "economy.setChromeCareDue"
          ? applyChromeCareDue(draft, command)
          : applyLoot(draft, command, ctx.facts),
  rules: [economyRules],
  view: { key: "money", project: moneyView },
  status: economyStatus,
});
