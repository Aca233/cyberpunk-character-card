import { defineOperationModule } from "../../kernel/system";

import { characterActions } from "../../systems/character/actions";

import { recordDeed, setCharacter } from "../../systems/character/apply";

import { characterEvents } from "../../systems/character/events";

import { applyFlashback, tickFlashback } from "../../systems/character/flashback";

import { changeHabit, offerHabit } from "../../systems/character/habits";

import { flashbackRules, habitRules, reputationRules } from "../../systems/character/prompt";

import {
  type CharacterInternal,
  type CharacterState,
  type FlashbackCommand,
  FlashbackCommandSchema,
  FlashbackTickSchema,
  HabitChangeSchema,
  type HabitCommand,
  HabitCommandSchema,
  RecordDeedSchema,
  type ReputationCommand,
  ReputationCommandSchema,
  SetCharacterSchema,
} from "../../systems/character/schema";

import { characterStatus } from "../../systems/character/status";

import { characterView } from "../../systems/character/view";

/** 角色：名字、简介、外界知道的事迹、主板模块、习惯与闪回 */
export const characterOperations = defineOperationModule<
  CharacterState,
  ReputationCommand | HabitCommand | FlashbackCommand,
  CharacterInternal
>({
  id: "character",
  commands: {
    reputation: ReputationCommandSchema,
    habit: HabitCommandSchema,
    flashback: FlashbackCommandSchema,
  },
  internal: {
    "character.set": SetCharacterSchema,
    "character.deed": RecordDeedSchema,
    "character.habit": HabitChangeSchema,
    "character.flashbackTick": FlashbackTickSchema,
  },
  apply(draft, command, ctx) {
    switch (command.type) {
      case "character.set":
        return setCharacter(draft, command);
      case "character.deed":
      case "reputation":
        return recordDeed(draft, command, ctx.now);
      case "habit":
        return offerHabit(draft, command.text);
      case "character.habit":
        return changeHabit(draft, command);
      case "flashback":
        return applyFlashback(draft, command, ctx.now);
      case "character.flashbackTick":
        return tickFlashback(draft);
    }
  },
  rules: [reputationRules, habitRules, flashbackRules],
  view: { key: "character", project: characterView },
  status: characterStatus,
  actions: characterActions,
  events: characterEvents,
});
