import { stateOf } from "../../domains";
import { defineOperationModule } from "../../kernel/system";

import {
  applyDeadline,
  applySavePlace,
  applyWorld,
  applyWorldDrug,
  applyWorldRest,
  endScene,
  tickWakefulness,
} from "../../systems/world/apply";

import { worldEvents } from "../../systems/world/events";

import { worldFeed } from "../../systems/world/feed";

import { merchantEntranceText } from "../../systems/world/merchant-context";

import { placeRules, placeSections, withPlaces } from "../../systems/world/places";

import {
  type DeadlineCommand,
  DeadlineCommandSchema,
  type EndScene,
  EndSceneSchema,
  type WorldClockState,
  WorldClockStateSchema,
  type WorldCommand,
  WorldCommandSchema,
  type WorldDrug,
  WorldDrugSchema,
  type WorldRest,
  WorldRestSchema,
  type WorldSavePlace,
  WorldSavePlaceSchema,
} from "../../systems/world/schema";

import { worldStatus } from "../../systems/world/status";

import { worldView } from "../../systems/world/view";

export const worldOperations = defineOperationModule<
  WorldClockState,
  WorldCommand | DeadlineCommand,
  EndScene | WorldRest | WorldDrug | WorldSavePlace
>({
  id: "world",
  commands: {
    world: WorldCommandSchema,
    deadline: DeadlineCommandSchema,
  },
  internal: {
    "world.endScene": EndSceneSchema,
    "world.rest": WorldRestSchema,
    "world.drug": WorldDrugSchema,
    "world.savePlace": WorldSavePlaceSchema,
  },
  apply(draft, command, ctx) {
    switch (command.type) {
      case "world":
        return applyWorld(draft, command, ctx.now, ctx.data, ctx.facts);
      case "deadline":
        return applyDeadline(draft, command, ctx.now);
      case "world.endScene":
        return endScene(draft, ctx.now);
      case "world.rest":
        return applyWorldRest(draft, command, ctx.now);
      case "world.drug":
        return applyWorldDrug(draft, command, ctx.now);
      case "world.savePlace":
        return applySavePlace(draft, command, ctx.now);
    }
  },
  tick: tickWakefulness,
  // 统一的地点表（用户定的，2026-11-01："统一为地点"）：存档里记下的地点并进地点表和周边锚点，别的系统照旧用 locationCatalog 查
  data: (state, data) => withPlaces(data, state.places),
  rules: [placeRules],
  sections: [
    ...placeSections,
    {
      order: 75.5,
      title: "相关经营入口",
      stages: ["narrate"],
      render: ({ world, data, input, stage }) =>
        merchantEntranceText(
          WorldClockStateSchema.parse(stateOf(world, "world")),
          data ?? {},
          input.text,
          stage,
        ),
    },
  ],
  view: { key: "clock", project: worldView },
  status: worldStatus,
  events: worldEvents,
  feed: worldFeed,
});
