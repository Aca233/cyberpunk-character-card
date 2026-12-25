import { sandevistanOf } from "../../systems/cyberware";
import { type PlannedTrip, tripText } from "../../systems/travel";
import type { PreparedCheckpointData } from "../checkpoint";
import { runPlannerStage } from "./planner-stage";
import { preflightTravel } from "./preflight-stage";
import {
  expandPreparationMemories,
  retrievePreparationMemories,
  withPlannerQueries,
} from "./prepare-memory";
import { buildPreparedNarration } from "./prepare-prompt";
import type { PrepareStageContext } from "./prepare-types";
import { addUsage } from "./types";

export { hasUndecidedOnStage, narrativeNeedsNpcEquipment } from "./prepare-equipment";
export { refreshPreparedBudget } from "./prepare-prompt";
export type { PrepareStageContext } from "./prepare-types";

/** 只组装存档事实、检索结果和玩家选定的操作。行动结果由正文首次给出。 */
export async function runPrepareStage(ctx: PrepareStageContext): Promise<PreparedCheckpointData> {
  const { deps, world, plan, inFlashback, legacyOoc: ooc, b } = ctx;
  const label = "准备上下文";
  deps.onStage?.({ stage: "prepare", label, detail: "整理当前局面、人物与记忆" });
  const prepareStep = b.beginStep("prepare", label);
  const initial = await retrievePreparationMemories(ctx);
  const planned = ooc ? undefined : await runPlannerStage(ctx, initial);
  b.auxUsage = addUsage(b.auxUsage, planned?.usage);
  const plannerContext = planned?.plannerContext;
  const newNpcLikely = planned?.newNpcLikely ?? false;
  const search = withPlannerQueries(ctx, initial, planned?.memoryQueries ?? []);
  const memory = expandPreparationMemories(ctx, search);
  const decided: string[] = [];
  let trip: PlannedTrip | undefined;
  const activeBoost =
    !ooc && !inFlashback && plan.input.sandevistan
      ? sandevistanOf(world, deps.data ?? {})
      : undefined;
  if (ooc) decided.push("场外提问，直接回答玩家，不推进剧情。");
  if (!ooc && !inFlashback) {
    if (plan.input.sandevistan && !activeBoost)
      decided.push("主动主驱不可用，按躯体简报说明原因，不结算本次启动。");
    if (plan.input.travel) {
      const route = preflightTravel(world, deps.data ?? {}, plan.input.travel, {
        rng: deps.rng,
        factor: deps.encounters ?? 1,
      });
      if (route.ok) {
        trip = route.trip;
        decided.push(tripText(trip));
      } else {
        decided.push(`【所选路线的限制】${route.reason}`);
      }
    }
  }

  const narration = buildPreparedNarration(
    ctx,
    { trip, decided, newNpcLikely, plannerContext },
    search,
    memory,
  );
  const {
    recalled,
    retrieval,
    expanded,
    budgetTrace,
    promptModules,
    narrateMessages,
    maxOutputTokens,
    sampling,
    preset,
  } = narration;
  const data: PreparedCheckpointData = {
    references: search.context.references([...recalled, ...expanded]),
    liveInput: plan.input,
    ooc,
    activeBoost: activeBoost ? { id: activeBoost.id, name: activeBoost.name } : undefined,
    recalled,
    expanded,
    retrieval,
    trip,
    decided,
    newNpcLikely,
    plannerContext,
    budgetTrace,
    promptModules,
    narrateMessages,
    maxOutputTokens,
    sampling: {
      ...(sampling.temperature !== undefined ? { temperature: sampling.temperature } : {}),
      ...(sampling.topP !== undefined ? { topP: sampling.topP } : {}),
      ...(sampling.topK !== undefined ? { topK: sampling.topK } : {}),
    },
    presetName: preset?.name,
    narrationPreset: preset
      ? {
          regex: preset.regex.map((regex) => ({ ...regex })),
          ...(sampling.maxOutputTokens !== undefined
            ? { maxOutputTokens: sampling.maxOutputTokens }
            : {}),
        }
      : null,
    auxUsage: b.auxUsage,
    repairs: b.repairs,
    repairUsage: b.repairUsage,
    notes: [...b.notes],
    dropped: [...b.dropped],
    flags: [...b.flags],
  };
  b.finishStep(prepareStep, "complete", {
    result: JSON.stringify(
      { decided, modules: promptModules, references: data.references, budget: budgetTrace },
      null,
      2,
    ),
  });
  return data;
}
