import { stateOf } from "../../domains";
import type { ViewContext } from "../../kernel/system";
import {
  brokenChromeIds,
  CyberwareStateSchema,
  cyberwareCatalog,
  DECK_TRAIT_LABELS,
  ensureBodyRig,
  isItemEffective,
} from "../cyberware";
import {
  InventoryStateSchema,
  itemCatalog,
  summarizeGearEffects,
  withWorldObjects,
} from "../inventory";
import { formatGameTime, WorldClockStateSchema } from "../world";
import {
  deckOf,
  deckPrograms,
  effectiveHeatAt,
  quickhackCatalog,
  thermalConditions,
  thermalLevelOf,
} from "./apply";
import {
  BREACH_GAIN_LABELS,
  CATEGORY_LABELS,
  DIVE_LAYERS,
  DIVE_MAX,
  HACK_LOAD_LABELS,
  HackingStateSchema,
  THERMAL_LABELS,
  THERMAL_MAX_HEAT,
} from "./schema";

/** 接入仓的硬件状态、已插装程序芯片、热负荷、破冰立足点、活跃破解效果、潜网连接与当前地点已攻破内网 */
export function hackingView({ world, data }: ViewContext) {
  const { location } = WorldClockStateSchema.parse(stateOf(world, "world"));
  const cyberware = CyberwareStateSchema.parse(stateOf(world, "cyberware") ?? {});
  const found = deckOf(cyberware.installed, data, brokenChromeIds(cyberware));
  if (!found?.deck) return null;
  const chromeCatalog = cyberwareCatalog(data);
  const rig = ensureBodyRig(cyberware, chromeCatalog);
  const deckInstances = Object.values(rig.items).filter((i) => i.modelId === found.deck);
  const deckOnline =
    deckInstances.length === 0 || deckInstances.some((i) => isItemEffective(rig, i));
  const airGapped = rig.networkMode === "air_gapped";
  const deckUnavailableReason = !deckOnline
    ? deckInstances.some((i) => !i.online)
      ? "供电休眠(offline)"
      : "热保护降频或中枢干线瘫痪"
    : airGapped
      ? "已开启物理断网(air_gapped)"
      : null;
  const state = HackingStateSchema.parse(stateOf(world, "hacking") ?? {});
  const catalog = quickhackCatalog(data);
  const blackwallCapable = found.traits.includes("blackwall");
  const { ownedPrograms: ownedIds, programs: loadedIds } = deckPrograms(state, found.slots, data);
  const spareIds = ownedIds.filter((id) => !loadedIds.includes(id));

  const formatProg = (id: string) => {
    const def = catalog.get(id);
    return {
      id,
      name: def?.name ?? id,
      category: def?.category ?? null,
      categoryLabel: def ? CATEGORY_LABELS[def.category] : null,
      load: def?.load ?? null,
      loadLabel: def ? HACK_LOAD_LABELS[def.load] : null,
      requiresFoothold: def?.requiresFoothold ?? false,
      targetRequirement: def?.targetRequirement ?? null,
      effect: def?.effect ?? null,
    };
  };

  let thermalRelief = 0;
  if (data.items !== undefined && stateOf(world, "inventory") !== undefined) {
    const inv = InventoryStateSchema.parse(stateOf(world, "inventory"));
    const catalogItems = itemCatalog(withWorldObjects(data, inv.objects));
    thermalRelief = summarizeGearEffects(inv, catalogItems).netThermalRelief;
  }

  const heat = effectiveHeatAt(
    state.thermal,
    world.time,
    thermalConditions(found, state.dive !== null, thermalRelief),
  );
  const thermalLevel = thermalLevelOf(heat);

  const activeEffects = state.activeEffects
    .filter((e) => e.location === null || e.location === location)
    .map((e) => ({
      program: e.program,
      label: e.label,
      categoryLabel: e.category ? CATEGORY_LABELS[e.category] : null,
      target: e.target,
      effect: e.effect,
      at: formatGameTime(e.at),
    }));

  const breachedTargets = state.breachedTargets
    .filter((b) => b.location === null || b.location === location)
    .map((b) => ({
      target: b.target,
      npc: b.npc ?? null,
      via: b.via ?? null,
      at: formatGameTime(b.at),
    }));

  return {
    deck: found.deck,
    deckName: found.deckName ?? found.deck,
    deckOnline,
    airGapped,
    deckUnavailableReason,
    profile: found.profile,
    slots: found.slots,
    traits: found.traits,
    traitLabels: found.traits.map((t) => DECK_TRAIT_LABELS[t]),
    selfIce: found.selfIce,
    blackwallCapable,
    programs: loadedIds.map(formatProg),
    sparePrograms: spareIds.map(formatProg),
    thermal: {
      heat,
      maxHeat: THERMAL_MAX_HEAT,
      level: thermalLevel,
      label: THERMAL_LABELS[thermalLevel],
      overloadCount: state.thermal.overloadCount,
    },
    breachedTargets,
    activeEffects,
    traceAlert:
      state.traceAlert &&
      (state.traceAlert.location === null || state.traceAlert.location === location)
        ? {
            target: state.traceAlert.target,
            at: formatGameTime(state.traceAlert.at),
            exposed: state.traceAlert.exposed ?? false,
          }
        : null,
    /** 正在潜网：本次目标内的接入深入档位、已确认进展与肉身看护；没在潜是 null。 */
    dive: state.dive && {
      layer: state.dive.layer,
      layers: DIVE_MAX,
      /** 当前目标内部接入深入程度的五档显示，不代表全网物理层。 */
      layerLabels: DIVE_LAYERS,
      label: DIVE_LAYERS[state.dive.layer - 1] ?? "",
      chair: state.dive.chair,
      guard: state.dive.guard,
      notes: state.dive.notes,
      blackwallVisible: blackwallCapable,
    },
    /** 这个地点入侵过的网络，最近的在前 */
    breaches: state.breachedNetworks
      .filter((n) => n.location === location)
      .reverse()
      .map((n) => ({
        name: n.name,
        at: formatGameTime(n.at),
        gains: n.gains.map((g) => BREACH_GAIN_LABELS[g]),
      })),
  };
}
