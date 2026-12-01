import { defineOperationModule } from "../../kernel/system";

import { applyArc, applyArcOffscreen, applyArcStart, unlockArcs } from "../../systems/arcs/apply";

import { arcsEvents } from "../../systems/arcs/events";

import { arcsFeed } from "../../systems/arcs/feed";

import { arcsObjectives } from "../../systems/arcs/objectives";

import { arcRules } from "../../systems/arcs/prompt";

import {
  type ArcCommand,
  ArcCommandSchema,
  ArcOffscreenCommandSchema,
  ArcStartCommandSchema,
  type ArcsInternal,
  type ArcsState,
} from "../../systems/arcs/schema";

import { arcsSections } from "../../systems/arcs/sections";

import { arcCardsView } from "../../systems/arcs/view";

/** 心事（原作人物的个人线）：熟到一定程度他会自己提起，玩家管不管都行，没人管的由场外推演往前推 */
export const arcsOperations = defineOperationModule<ArcsState, ArcCommand, ArcsInternal>({
  id: "arcs",
  queries: ["npc"],
  commands: { arc: ArcCommandSchema },
  internal: { "arc.offscreen": ArcOffscreenCommandSchema, "arc.start": ArcStartCommandSchema },
  apply(draft, command, ctx) {
    switch (command.type) {
      case "arc":
        return applyArc(draft, command, ctx);
      case "arc.offscreen":
        return applyArcOffscreen(draft, command, ctx);
      case "arc.start":
        return applyArcStart(draft, command, ctx);
    }
  },
  tick(draft, span, ctx) {
    unlockArcs(draft, span.to, ctx);
  },
  rules: [arcRules],
  sections: arcsSections,
  objectives: arcsObjectives,
  events: arcsEvents,
  feed: arcsFeed,
  view: { key: "arcCards", project: arcCardsView },
});
