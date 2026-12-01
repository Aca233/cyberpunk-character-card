import type { PreparedCheckpointData } from "../checkpoint";
import type { JudgeShape } from "../stages";
import { runJudgeStage } from "./judge-stage";
import { prepareTurnFacts, validatePreparedActions } from "./prepare-actions";
import { expandPreparationMemories, retrievePreparationMemories } from "./prepare-memory";
import { buildPreparedNarration } from "./prepare-prompt";
import type { PrepareStageContext, PrepareStageResult } from "./prepare-types";

export { hasUndecidedOnStage, narrativeNeedsNpcEquipment } from "./prepare-equipment";
export { refreshPreparedBudget } from "./prepare-prompt";
export type { PrepareStageContext, PrepareStageResult } from "./prepare-types";

/** 判断、只读行动核验、记忆扩展与正文拼装分别拥有边界；断点格式不变。 */
export async function runPrepareStage(ctx: PrepareStageContext): Promise<PrepareStageResult> {
  const { deps, world, records, plan, extras, inFlashback, legacyOoc, b } = ctx;
  const search = await retrievePreparationMemories(ctx);
  const { memories } = search;
  let judge: JudgeShape = {};
  if (plan.kind === "action" && !legacyOoc) {
    const result = await runJudgeStage({
      deps,
      world,
      records,
      plan,
      extras,
      memories,
      allowFast: !inFlashback,
      b,
    });
    if (result.kind === "blocked") return result;
    judge = result.judge;
  }

  const ooc = legacyOoc || (plan.kind === "action" && judge.ooc === true);
  const actions = await validatePreparedActions(ctx, judge, ooc);
  const memory = expandPreparationMemories(ctx, search, judge, ooc, actions.read);
  const preparedFacts = prepareTurnFacts(ctx, judge, ooc, actions);
  const facts = preparedFacts.data;
  const narration = buildPreparedNarration(ctx, actions, facts, search, memory, ooc);
  const { live, read, counterHackSpec, sandevistanBoosted, actionPreflight, activeBoost } = actions;
  const {
    rulingSpec,
    ruling,
    trip,
    prepared,
    confirmation,
    decided,
    extractDecided,
    newNpcLikely,
    prepareStep,
  } = facts;
  const { recalled, retrieval } = memory;
  const {
    expanded,
    loreTrace,
    loreSection,
    budgetTrace,
    promptModules,
    narrateMessages,
    maxOutputTokens,
    sampling,
    preset,
  } = narration;
  const data: PreparedCheckpointData = {
    liveInput: live.input,
    ooc,
    read,
    rulingSpec,
    counterHackSpec,
    ruling,
    sandevistanBoosted,
    actionPreflight,
    activeBoost: activeBoost ? { id: activeBoost.id, name: activeBoost.name } : undefined,
    recalled,
    expanded,
    retrieval,
    trip,
    purchases: prepared.purchases,
    confirmation,
    spend: prepared.spend,
    decided,
    extractDecided,
    newNpcLikely,
    loreTrace,
    loreSection,
    budgetTrace,
    promptModules: promptModules,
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
  if (facts.needsConfirmSpend && confirmation) {
    b.finishStep(prepareStep, "complete", {
      result: `等待确认花费：${confirmation.label}（${confirmation.price} 欧元）`,
    });
    return { kind: "confirmSpend", ...confirmation, prepared: data };
  }
  b.finishStep(prepareStep, "complete", {
    result: JSON.stringify({ decided, modules: promptModules, budget: budgetTrace }, null, 2),
  });
  return { kind: "prepared", data };
}
