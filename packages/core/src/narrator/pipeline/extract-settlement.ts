import { stateOf } from "../../domains";
import { equalDomainValue } from "../../domains/values";
import { WorldClockStateSchema } from "../../systems/world";
import { type ExtractShape, emptyExtract } from "../block";
import { type ExtractedCheckpointData, turnNarrativeFingerprint } from "../checkpoint";
import { applyNarrativeChangeSet } from "../narrative-change-set";
import { sceneTitle } from "../scene";
import type { ExtractStageContext } from "./extract-context";
import { verifyChoices } from "./extract-validation";

/** 从原始回合基线一次生成绝对补丁。恢复时同样重新演算，绝不对已结算快照叠加差量。 */
export function settleNarrative(
  ctx: ExtractStageContext,
  shape: ExtractShape,
): ExtractedCheckpointData {
  const { deps, world, b, turnId, narrative, preparedData, plan } = ctx;
  const data = deps.data ?? {};
  if (preparedData.ooc && !equalDomainValue(shape, emptyExtract()))
    throw new Error("场外问答断点含有状态变化");
  const result = preparedData.ooc
    ? { world, patches: [], records: [], notes: [], localIds: {} }
    : applyNarrativeChangeSet(world, shape.narrativeChanges, {
        turnId,
        data,
        input: plan.input,
        sceneEnd: shape.sceneEnd,
      });
  const before = WorldClockStateSchema.parse(stateOf(world, "world"));
  const after = WorldClockStateSchema.parse(stateOf(result.world, "world"));
  const choices = verifyChoices(result.world, data, shape.choices ?? [], b.notes);
  const localIds: Readonly<Record<string, string>> = result.localIds;
  const summary = shape.summary
    ? {
        ...shape.summary,
        people: shape.summary.people.map((ref) =>
          ref.startsWith("new:") ? (localIds[ref.slice(4)] ?? ref) : ref,
        ),
      }
    : undefined;
  b.notes.push(...result.notes);
  return {
    shape: summary ? { ...shape, summary } : shape,
    narrativeFingerprint: turnNarrativeFingerprint(narrative),
    choices,
    accepted: result.records,
    considered: shape.dropped ?? [],
    settledWorld: result.world,
    settledPatches: result.patches,
    facts: { actionStartLocation: before.location, localIds: result.localIds },
    title: sceneTitle(before.scene === after.scene ? result.world : world, data),
    unsettled: undefined,
    auxUsage: b.auxUsage,
    repairs: b.repairs,
    repairUsage: b.repairUsage,
    notes: [...b.notes],
    dropped: [...b.dropped],
  };
}
