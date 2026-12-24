import { stateOf } from "../../domains";
import { defineOperationModule } from "../../kernel/system";

import { type HumanityState, neuralStage } from "../../systems/humanity";

import { psychosisActions } from "../../systems/psychosis/actions";

import {
  applyEpisode,
  applyLostControl,
  closeBlackouts,
  psychosisView,
  takeSuppressant,
} from "../../systems/psychosis/apply";

import { psychosisEvents } from "../../systems/psychosis/events";

import { suppressantRules } from "../../systems/psychosis/prompt";

import {
  type EpisodeCommand,
  EpisodeCommandSchema,
  type LostControlCommand,
  LostControlCommandSchema,
  type PsychosisState,
  type SuppressantCommand,
  SuppressantCommandSchema,
} from "../../systems/psychosis/schema";

import { psychosisStatus } from "../../systems/psychosis/status";

/** 赛博精神病：压制剂、发作、失控与记忆空白；人性本身在 humanity 系统 */
export const psychosisOperations = defineOperationModule<
  PsychosisState,
  SuppressantCommand | EpisodeCommand | LostControlCommand
>({
  id: "psychosis",
  queries: ["humanity", "inventory", "world"],
  commands: {
    suppressant: SuppressantCommandSchema,
    episode: EpisodeCommandSchema,
    lostControl: LostControlCommandSchema,
  },
  apply(draft, command, ctx) {
    switch (command.type) {
      case "suppressant":
        return takeSuppressant(draft, command, ctx);
      case "episode":
        return applyEpisode(draft, command, ctx);
      case "lostControl":
        return applyLostControl(draft, command);
    }
  },
  on: {
    "humanity.changed": (draft, ctx) => {
      if (["stable", "detached"].includes(neuralStage(ctx.read<HumanityState>("humanity")))) {
        closeBlackouts(draft, ctx.now);
        draft.episodeScene = null;
      }
    },
    "scene.end": (draft, ctx) => {
      if (draft.episodeScene !== null) {
        closeBlackouts(draft, ctx.now);
        draft.episodeScene = null;
      }
    },
  },
  tick(draft, span) {
    // 严重发作/黑屏超过 4 小时未手动收尾时自动平复，避免永久锁死状态
    let elapsed = false;
    for (const blackout of draft.blackouts) {
      if (blackout.to !== null || span.to < blackout.from + 240) continue;
      blackout.to = blackout.from + 240;
      elapsed = true;
    }
    if (elapsed && !draft.blackouts.some((b) => b.to === null)) draft.episodeScene = null;
  },
  rules: [suppressantRules],
  actions: psychosisActions,
  events: psychosisEvents,
  view: {
    key: "psychosis",
    project: ({ world }) => psychosisView(stateOf(world, "psychosis"), world.time),
  },
  status: psychosisStatus,
});
