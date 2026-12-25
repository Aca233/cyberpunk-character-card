import { stateOf } from "../../domains";
import { equalDomainValue } from "../../domains/values";
import {
  type PersonRefCandidate,
  playerPersonCandidate,
  resolvePersonRef,
} from "../../shared/entity-ref";
import type { CharacterState } from "../../systems/character/schema";
import type { NpcState } from "../../systems/npc/schema";
import {
  locationForTravel,
  type WorldClockState,
  WorldClockStateSchema,
  withSavedPlaces,
} from "../../systems/world";
import { type ExtractShape, emptyExtract } from "../block";
import { type ExtractedCheckpointData, turnNarrativeFingerprint } from "../checkpoint";
import { applyNarrativeChangeSet } from "../narrative-change-set";
import { sceneTitle } from "../scene";
import type { extractSpeech } from "../speech";
import type { ExtractStageContext } from "./extract-context";
import { verifyChoices } from "./extract-validation";

/** 现场台词可以补漏。只补可唯一定位的卡，通过正常变化集一起校验和记账。 */
export function withOnsiteMeetings(
  ctx: ExtractStageContext,
  shape: ExtractShape,
  npcs: NpcState["npcs"],
  lines: ReturnType<typeof extractSpeech>["lines"],
): ExtractShape {
  if (!lines.some((line) => line.channel === "现场")) return shape;
  const changes = shape.narrativeChanges;
  const clock = stateOf<WorldClockState>(ctx.world, "world");
  const start = clock.location;
  const dataWithPlaces = withSavedPlaces(ctx.deps.data ?? {}, ctx.world);
  const normalizePlace = (ref: string | null | undefined): string | null => {
    if (!ref) return null;
    return locationForTravel(dataWithPlaces, ref)?.id ?? ref;
  };
  let destination = start;
  const skip = new Set<string>();
  const places = new Map<string, string>();
  const candidates: PersonRefCandidate[] = [];
  function recordPlace(id: string, place?: string) {
    const normalized = normalizePlace(place);
    if (!normalized) return;
    if (places.has(id) && places.get(id) !== normalized) skip.add(id);
    places.set(id, normalized);
  }
  for (const npc of Object.values(npcs)) {
    candidates.push({ id: npc.id, name: npc.name, alias: npc.alias });
    if (!npc.alive) skip.add(npc.id);
  }
  for (const row of changes.creates) {
    if (row.kind !== "npc") continue;
    const id = `new:${row.localId}`;
    candidates.push({
      id,
      name: row.value.name,
      alias: row.value.alias,
      extraAliases: row.value.existingCard ? [row.value.existingCard] : undefined,
    });
    if (row.value.met !== undefined) skip.add(id);
    recordPlace(id, row.value.location);
  }
  const resolveNpcRef = (ref: string): string | undefined => {
    const match = resolvePersonRef(ref, candidates);
    return match.ok ? match.id : undefined;
  };
  for (const { target, set } of changes.updates) {
    if (!set) continue;
    if (target.kind === "character" && "flashback" in set) return shape;
    if (target.kind === "world" && "location" in set && set.location) {
      destination = normalizePlace(set.location);
    }
    if (target.kind !== "npc") continue;
    const targetId = resolveNpcRef(target.id) ?? target.id;
    if (
      "met" in set ||
      ("alive" in set && !set.alive) ||
      ("condition" in set && set.condition === "dead")
    )
      skip.add(targetId);
    if ("location" in set) recordPlace(targetId, set.location);
  }
  // 先统一身份再按顺序看渠道，同一人物最后改由电话或消息发言时交给抽取判断。
  const onsite = new Map<string, string>();
  for (const { speaker, channel, quote } of lines) {
    const id = resolveNpcRef(speaker);
    if (!id || skip.has(id)) continue;
    // 未转场时除非变化集明确移往别处，否则现场发言视为在当前地点；
    // 发生转场时，仅补记明确位于终点（变化集写入或基线本就在终点）的人物，避免把起点对话带到终点。
    const npcPlace =
      places.get(id) ?? (start === destination ? destination : normalizePlace(npcs[id]?.location));
    if (npcPlace !== destination) continue;
    if (channel === "现场") onsite.set(id, quote);
    else onsite.delete(id);
  }
  if (!onsite.size) return shape;
  const updates = [...changes.updates];
  for (const [id, quote] of onsite) {
    updates.push({ target: { kind: "npc", id }, set: { met: true }, evidence: [quote] });
    ctx.b.notes.push(`按现场发言补记见面：${npcs[id]?.name ?? id}`);
  }
  return { ...shape, narrativeChanges: { ...changes, updates } };
}

/** 从原始回合基线一次生成绝对补丁。恢复时同样重新演算，绝不对已结算快照叠加差量。 */
export function settleNarrative(
  ctx: ExtractStageContext,
  shape: ExtractShape,
): ExtractedCheckpointData {
  const { deps, world, b, turnId, narrative, preparedData, plan } = ctx;
  const data = deps.data ?? {};
  if (preparedData.ooc && !equalDomainValue(shape, emptyExtract()))
    throw new Error("场外问答断点含有状态变化");
  const actionIds = new Set(preparedData.references?.actions ?? []);
  const result = preparedData.ooc
    ? { world, patches: [], records: [], notes: [], localIds: {} }
    : applyNarrativeChangeSet(world, shape.narrativeChanges, {
        turnId,
        data,
        input: plan.input,
        sceneEnd: shape.sceneEnd,
        narrative,
        ledger: ctx.ledger,
        itemFlows: shape.itemFlows,
        uiActions: actionIds.size
          ? ctx.records.flatMap((row) =>
              row.kind === "action" && actionIds.has(row.seq) ? [row] : [],
            )
          : [],
      });
  const before = WorldClockStateSchema.parse(stateOf(world, "world"));
  const after = WorldClockStateSchema.parse(stateOf(result.world, "world"));
  const choices = verifyChoices(result.world, data, shape.choices ?? [], b.notes);
  const localIds: Readonly<Record<string, string>> = result.localIds;
  const afterCharacter = stateOf<CharacterState>(result.world, "character");
  const afterNpcs = stateOf<NpcState>(result.world, "npc").npcs;
  const summaryCandidates: PersonRefCandidate[] = [
    ...Object.values(afterNpcs).map((npc) => ({ id: npc.id, name: npc.name, alias: npc.alias })),
    playerPersonCandidate(afterCharacter),
  ];
  const summary = shape.summary
    ? {
        ...shape.summary,
        people: [
          ...new Set(
            shape.summary.people.map((ref) => {
              const id = ref.startsWith("new:") ? (localIds[ref.slice(4)] ?? ref) : ref;
              const match = resolvePersonRef(id, summaryCandidates);
              return match.ok ? match.id : id;
            }),
          ),
        ],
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
