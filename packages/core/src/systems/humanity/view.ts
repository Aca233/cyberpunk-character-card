import { stateOf } from "../../domains";
import type { ViewContext } from "../../kernel/system";
import { PsychosisStateSchema, suppressantStatus } from "../psychosis";
import { neuralDisplay, neuralStage, STAGE_LABELS } from "./apply";
import { HUMANITY_MAX, HumanityStateSchema } from "./schema";

/** 投影保留面板的状态条形状；直接反映已确认症状严重度与压制剂统一药效窗口。 */
export function humanityView({ world }: ViewContext) {
  const state = HumanityStateSchema.parse(stateOf(world, "humanity"));
  const psychosis = PsychosisStateSchema.parse(stateOf(world, "psychosis"));
  const stage = neuralStage(state);
  const suppressed = suppressantStatus(psychosis.doses, world.time).until !== null;
  return {
    current: neuralDisplay(state),
    cap: HUMANITY_MAX,
    max: HUMANITY_MAX,
    stage,
    stageLabel: STAGE_LABELS[stage],
    suppressed,
    symptoms: state.symptoms,
    glitchZone: !suppressed && ["unstable", "edge", "crisis"].includes(stage),
  };
}
