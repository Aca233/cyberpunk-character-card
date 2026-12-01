// Operation DTO contracts. These values are not persistent slices or registered owners.
import { ArcsStateSchema } from "../systems/arcs/schema";
import { BraindanceStateSchema } from "../systems/braindance/schema";
import { CharacterStateSchema } from "../systems/character/schema";
import { ChronicleStateSchema } from "../systems/chronicle/schema";
import { CityStateSchema, emptyOffscreenCursor } from "../systems/city/schema";
import { CombatStateSchema } from "../systems/combat/schema";
import { CommerceStateSchema } from "../systems/commerce/schema";
import { CyberwareStateSchema } from "../systems/cyberware/schema";
import { EconomyStateSchema } from "../systems/economy/schema";
import { FactionsStateSchema } from "../systems/factions/schema";
import { FalloutStateSchema } from "../systems/fallout/schema";
import { HackingStateSchema } from "../systems/hacking/schema";
import { HealthStateSchema } from "../systems/health/schema";
import { HeatStateSchema } from "../systems/heat/schema";
import { HumanityStateSchema } from "../systems/humanity/schema";
import { InventoryStateSchema } from "../systems/inventory/schema";
import { JobsStateSchema } from "../systems/jobs/schema";
import { LogisticsStateSchema } from "../systems/logistics/schema";
import { MemoryStateSchema } from "../systems/memory/schema";
import { NcpdStateSchema } from "../systems/ncpd/schema";
import { NemesisStateSchema } from "../systems/nemesis/schema";
import { NotesStateSchema } from "../systems/notes/schema";
import { NpcStateSchema } from "../systems/npc/schema";
import { PhoneStateSchema } from "../systems/phone/schema";
import { PsychosisStateSchema } from "../systems/psychosis/schema";
import { SafehouseStateSchema } from "../systems/safehouse/schema";
import { ShardsStateSchema } from "../systems/shards/schema";
import { SidegigsStateSchema } from "../systems/sidegigs/schema";
import { StealthStateSchema } from "../systems/stealth/schema";
import { TensionStateSchema } from "../systems/tension/schema";
import { ThreadsStateSchema } from "../systems/threads/schema";
import { TraumaStateSchema } from "../systems/trauma/schema";
import { TravelStateSchema } from "../systems/travel/schema";
import { WorldClockStateSchema } from "../systems/world/schema";

export const operationStateSchemas = {
  arcs: ArcsStateSchema,
  braindance: BraindanceStateSchema,
  character: CharacterStateSchema,
  chronicle: ChronicleStateSchema,
  city: CityStateSchema,
  combat: CombatStateSchema,
  commerce: CommerceStateSchema,
  cyberware: CyberwareStateSchema,
  economy: EconomyStateSchema,
  factions: FactionsStateSchema,
  fallout: FalloutStateSchema,
  hacking: HackingStateSchema,
  health: HealthStateSchema,
  heat: HeatStateSchema,
  humanity: HumanityStateSchema,
  inventory: InventoryStateSchema,
  jobs: JobsStateSchema,
  logistics: LogisticsStateSchema,
  memory: MemoryStateSchema,
  ncpd: NcpdStateSchema,
  nemesis: NemesisStateSchema,
  notes: NotesStateSchema,
  npc: NpcStateSchema,
  phone: PhoneStateSchema,
  psychosis: PsychosisStateSchema,
  safehouse: SafehouseStateSchema,
  shards: ShardsStateSchema,
  sidegigs: SidegigsStateSchema,
  stealth: StealthStateSchema,
  tension: TensionStateSchema,
  threads: ThreadsStateSchema,
  trauma: TraumaStateSchema,
  travel: TravelStateSchema,
  world: WorldClockStateSchema,
} as const;

export type OperationStateId = keyof typeof operationStateSchemas;

/** Current operation input defaults; canonical domain definitions own persistence. */
export function initialOperationStates(): Record<OperationStateId, unknown> {
  return {
    arcs: (() => ({ arcs: {} }))(),
    braindance: (() => BraindanceStateSchema.parse({}))(),
    character: (() => ({
      name: null,
      brief: "",
      deeds: [],
      traits: [],
      habits: [],
      habitOffers: [],
      flashbackUsed: [],
      flashback: null,
      pastFacts: [],
    }))(),
    chronicle: (() => ({ arcs: [], ended: null }))(),
    city: (() => ({
      events: [],
      eventFacts: {},
      eventPins: [],
      rumors: [],
      nextRumor: 1,
      bulletins: [],
      nextBulletin: 1,
      macro: emptyOffscreenCursor(),
      social: emptyOffscreenCursor(),
      lastScene: null,
      lastAt: null,
      processedThrough: -1,
      backlog: false,
      lastAttemptAt: null,
      retryAt: null,
      retrySeq: null,
      failures: 0,
    }))(),
    combat: (() => CombatStateSchema.parse({ active: null, last: null }))(),
    commerce: (() => ({ quotes: {}, parties: {}, sessions: {} }))(),
    cyberware: (() => ({
      installed: [],
      settled: [],
      debts: [],
      clinics: {},
      parts: {},
      services: {},
      supplies: {},
      boost: null,
      recoveryUntil: null,
      recoveryNote: null,
    }))(),
    economy: (() => ({
      eddies: 0,
      settled: [],
      chromeCarePaidUntil: null,
      chromeCareDueAt: null,
    }))(),
    factions: (() => ({ stances: {}, turf: [], membership: null, wings: {}, contested: {} }))(),
    fallout: (() => ({ recent: [], owed: null }))(),
    hacking: (() => ({
      deck: null,
      programs: [],
      ownedPrograms: [],
      starterSeeded: false,
      thermal: { heat: 0, updatedAt: 0, overloadCount: 0 },
      breachedTargets: [],
      activeEffects: [],
      traceAlert: null,
      breachedNetworks: [],
      dive: null,
      resolvedNpcHacks: [],
    }))(),
    health: (() => ({
      condition: "up",
      nextInjuryId: 1,
      painSuppressed: false,
      painSuppressedUntil: null,
      stabilizedBy: null,
      injuries: [],
      scars: [],
      lostLimbs: [],
      brokenChrome: [],
    }))(),
    heat: (() => ({
      stars: 0,
      lastSeenAt: null,
      decayedAt: null,
      district: null,
      districtDay: null,
      hideoutDay: null,
      hideoutSince: null,
      recent: [],
      nextNotice: 1,
      notices: [],
      bounties: [],
    }))(),
    humanity: (() => ({ symptoms: [], settled: [] }))(),
    inventory: (() => ({
      objects: {},
      placed: [],
      healing: null,
      grenade: null,
      backpack: {},
      heldWeapons: null,
      clothing: {},
      outfits: [],
      parts: 0,
      claimedQuickhacks: [],
      merchants: {},
      supplyOrders: {},
      nextSupply: 1,
      nextWeaponSeq: 1,
      nextSupplyInstanceSeq: 1,
    }))(),
    jobs: (() => ({ fixers: {}, jobs: [] }))(),
    logistics: (() => ({ routes: {} }))(),
    memory: (() => ({
      scenes: [],
      edits: [],
      active: null,
      pending: {},
      anchors: {},
      corrections: {},
    }))(),
    ncpd: (() => ({ alerts: [], lastPostedAt: null, nextId: 1, cleared: 0 }))(),
    nemesis: (() => ({ nemeses: [], ended: [], recent: null }))(),
    notes: (() => ({ notes: [] }))(),
    npc: (() => ({ npcs: {}, seedTags: {} }))(),
    phone: (() => ({
      messages: [],
      nextId: 1,
      calls: [],
      nextCall: 1,
      feedRead: [],
      chatBudget: {},
      contacts: {},
      blockedChannels: [],
    }))(),
    psychosis: (() => ({
      doses: [],
      episodeScene: null,
      events: [],
      blackouts: [],
      lostControl: 0,
    }))(),
    safehouse: (() => ({ homes: [] }))(),
    shards: (() => ({
      shards: [],
      nextShard: 1,
      contents: {},
      unlocked: {},
      inspected: [],
      cleansed: [],
      drained: [],
      slots: [],
    }))(),
    sidegigs: (() => ({ active: null, record: {} }))(),
    stealth: (() => ({ sites: {} }))(),
    tension: (() => TensionStateSchema.parse({}))(),
    threads: (() => ({ threads: [], closed: [] }))(),
    trauma: (() => ({
      tier: "none",
      paidUntil: null,
      lapsedAt: null,
      rescues: 0,
      balanceDue: 0,
      lastRescue: null,
    }))(),
    travel: (() => ({
      trips: [],
      encounterScene: null,
      encounter: null,
      vehicles: [],
      nextVehicleId: 1,
    }))(),
    world: (() => ({
      location: null,
      deadlines: [],
      scene: 0,
      sceneStartedAt: 0,
      places: [],
      phasesAwake: 0,
      awakeMinutes: 0,
      restMinutes: 0,
      restUntil: null,
      blackLaceDoses: [],
      blackLaceActiveUntil: null,
      caffeineDoses: [],
      caffeineUntil: null,
    }))(),
  };
}
