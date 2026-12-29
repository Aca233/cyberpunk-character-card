import { stateOf } from "../../domains";
import type { ViewContext } from "../../kernel/system";
import { RARITY_LABELS } from "../economy";
import { HumanityStateSchema, neuralStage, STAGE_LABELS } from "../humanity";
import { ACTIVE_DRIVE_LABELS, CYBERWARE_GRADE_LABELS } from "./anatomy/schema";
import {
  ensureBodyRig,
  resolveAllowedNodes,
  resolveArchetypeId,
  resolveCyberwareGrade,
  resolveMountId,
} from "./anatomy/sync";
import { cyberwareCatalog } from "./apply";
import { archetypeOf } from "./catalog/archetypes";
import { compileBodyBriefing } from "./projector";
import { activeDriveSummary } from "./sandevistan";
import {
  ARM_SIDE_LABELS,
  BEHAVIOR_CHIP_MODE_LABELS,
  type BehaviorChipMode,
  CYBERWARE_CATEGORY_LABELS,
  type CyberwareDef,
  CyberwareStateSchema,
  cyberwareCategoryOf,
  cyberwareExclusiveGroup,
  cyberwareExtensionZone,
  DECK_TRAIT_LABELS,
  EXCLUSIVE_GROUP_LABELS,
  SLOT_LABELS,
} from "./schema";
import {
  boostWarning,
  driveKindOf,
  type ModelLookup,
  opticalScanners,
  rigTelemetrySummary,
} from "./telemetry";

export function cyberwareModelLookup(
  catalog: ReadonlyMap<string, CyberwareDef>,
): ReadonlyMap<string, ModelLookup> {
  const out = new Map<string, ModelLookup>();
  for (const def of catalog.values()) {
    const archId = resolveArchetypeId(def);
    out.set(def.id, {
      id: def.id,
      name: def.name,
      ability: def.ability,
      grade: resolveCyberwareGrade(def),
      archetypeId: archId,
      activeDrive: def.activeDrive,
      accelerator: def.accelerator,
      armor: def.armor,
      visibility: def.visibility ?? archetypeOf(archId)?.visibility,
    });
  }
  return out;
}

/** 挂点制解剖树、当前可用性与叙事简报 */
export function bodyRigView({ world, data }: ViewContext) {
  const state = CyberwareStateSchema.parse(stateOf(world, "cyberware") ?? {});
  const catalog = cyberwareCatalog(data);
  const rig = ensureBodyRig(state, catalog);
  const models = cyberwareModelLookup(catalog);
  const humanityRaw = stateOf(world, "humanity");
  const humanityStageLabel = humanityRaw
    ? STAGE_LABELS[neuralStage(HumanityStateSchema.parse(humanityRaw))]
    : undefined;
  const telemetry = rigTelemetrySummary(rig, models, world.time);
  const driveWarning = boostWarning(state.boostHistory, world.time);
  const activeDrive = activeDriveSummary(world, data);
  const briefing = compileBodyBriefing(rig, {
    models,
    humanityStageLabel,
    driveWarning,
    now: world.time,
  });
  return { rig, telemetry, briefing, driveWarning, activeDrive };
}

export function cyberwarePartsView({ world, data }: ViewContext) {
  const state = CyberwareStateSchema.parse(stateOf(world, "cyberware") ?? {});
  const catalog = cyberwareCatalog(data);
  return Object.values(state.parts)
    .filter((part) => part.holder === "player")
    .map((part) => {
      const def = catalog.get(part.model);
      const archId = def ? resolveArchetypeId(def) : null;
      const arch = archId ? archetypeOf(archId) : undefined;
      const grade = def ? resolveCyberwareGrade(def) : null;
      return {
        id: part.id,
        model: part.model,
        name: def?.name ?? part.model,
        condition: part.condition,
        source: part.source,
        location: part.location,
        price: def?.price ?? 0,
        rarity: def?.rarity ?? null,
        grade,
        gradeLabel: grade ? CYBERWARE_GRADE_LABELS[grade] : null,
        archetypeId: archId,
        allowedNodes: def ? resolveAllowedNodes(def) : [],
        mountId: def ? resolveMountId(def) : null,
        volumeCost: def?.volumeCost ?? arch?.defaultVolume ?? 1,
        ability: def?.ability ?? null,
        art: def?.art ?? null,
        customImage: def?.customImage ?? null,
      };
    });
}

/** 义体的特殊机制效果，例如护甲或斯安威斯坦/狂暴动作格；没有时是空字符串 */
export function bonusText(def: CyberwareDef): string {
  const drive = driveKindOf(resolveArchetypeId(def), def);
  return [
    ...(def.armor ? ["保护范围与承受能力按现场伤害判断"] : []),
    ...(drive === "sandevistan" ? ["神经加速爆发，受设备与现实空间条件约束"] : []),
    ...(drive === "berserk" ? ["近战狂化与痛觉阻断，期间无法精细举枪"] : []),
  ].join("、");
}

/** 装着的义体，按装上的先后；打坏的标出来 */
export function cyberwareView({ world, data }: ViewContext) {
  const state = CyberwareStateSchema.parse(stateOf(world, "cyberware") ?? {});
  const parts = cyberwareCatalog(data);
  const { installed, behaviorChips } = state;
  const scanners = opticalScanners(ensureBodyRig(state, parts));
  return installed.map((c) => {
    const def = parts.get(c.id);
    const chipState = def?.behaviorChip ? behaviorChips?.[c.id] : undefined;
    const chipMode: BehaviorChipMode | null = def?.behaviorChip ? (chipState?.mode ?? "off") : null;
    const probe = def ?? { id: c.id, name: c.id, slot: c.slot };
    const category = cyberwareCategoryOf(probe);
    const extensionZone = cyberwareExtensionZone(probe);
    const archId = def ? resolveArchetypeId(def) : "cosmetic_aux";
    const arch = archetypeOf(archId);
    const grade = def ? resolveCyberwareGrade(def) : "civilian";
    const activeDrive = driveKindOf(archId, def);
    const armSide = c.armSide ?? null;
    return {
      id: c.id,
      name: def?.name ?? c.id,
      slot: c.slot,
      slotLabel: SLOT_LABELS[c.slot],
      scanner: scanners.get(c.id) ?? null,
      category,
      categoryLabel: CYBERWARE_CATEGORY_LABELS[category],
      extensionZone,
      archetypeId: archId,
      grade,
      gradeLabel: CYBERWARE_GRADE_LABELS[grade],
      volumeCost: def?.volumeCost ?? arch?.defaultVolume ?? 1,
      armSide,
      armSideLabel: armSide ? ARM_SIDE_LABELS[armSide] : null,
      defaultArmSide: def?.defaultArmSide,
      rarityLabel: def ? RARITY_LABELS[def.rarity] : null,
      rarity: def?.rarity ?? null,
      iconic: def?.iconic ?? false,
      humanityCost: def?.humanityCost ?? 0,
      smartLink: def?.smartLink ?? false,
      carryBonus: def?.carryBonus,
      defenses: def?.defenses,
      exclusiveGroup: def ? cyberwareExclusiveGroup(def) : null,
      exclusiveGroupLabel: def
        ? (() => {
            const g = cyberwareExclusiveGroup(def);
            return g ? EXCLUSIVE_GROUP_LABELS[g] : null;
          })()
        : null,
      ability: def?.ability ?? null,
      bonusText: def ? bonusText(def) : "",
      armor: def?.armor ?? false,
      accelerator: activeDrive === "sandevistan",
      activeDrive,
      activeDriveLabel: activeDrive ? ACTIVE_DRIVE_LABELS[activeDrive] : null,
      deckProfile: def?.deckProfile,
      deckTraits: def?.deckTraits?.map((t) => DECK_TRAIT_LABELS[t]),
      behaviorChip:
        chipMode !== null
          ? {
              mode: chipMode,
              label: BEHAVIOR_CHIP_MODE_LABELS[chipMode],
              protocol: chipState?.protocol ?? null,
              memoryGap: chipState?.memoryGap ?? false,
              safeword: def?.behaviorChip?.safeword ?? null,
              totalLogs: chipState?.logs.length ?? 0,
              unreviewedLogs: (chipState?.logs ?? []).filter((l) => l.reviewedAt === null).length,
            }
          : null,
      broken: c.broken === true,
      art: def?.art ?? null,
      customImage: def?.customImage ?? null,
    };
  });
}
