import { z } from "zod";
import { ArcsStateSchema } from "../systems/arcs/schema";
import { BraindanceStateSchema } from "../systems/braindance/schema";
import { CharacterStateSchema } from "../systems/character/schema";
import { ChronicleStateSchema } from "../systems/chronicle/schema";
import { RumorSchema as CityRumorSchema, CityStateSchema } from "../systems/city/schema";
import { RumorSchema as CombatRumorSchema, CombatStateSchema } from "../systems/combat/schema";
import { CommerceStateSchema } from "../systems/commerce/schema";
import { CyberwareStateSchema } from "../systems/cyberware/schema";
import { EconomyStateSchema } from "../systems/economy/schema";
import { FactionsStateSchema } from "../systems/factions/schema";
import { FalloutStateSchema } from "../systems/fallout/schema";
import { HackingStateSchema } from "../systems/hacking/schema";
import { HealthStateSchema } from "../systems/health/schema";
import { HeatStateSchema } from "../systems/heat/schema";
import { HumanityStateSchema } from "../systems/humanity/schema";
import {
  InventoryStateSchema,
  MerchantStateSchema,
  SupplyOrderSchema,
} from "../systems/inventory/schema";
import { JobsStateSchema } from "../systems/jobs/schema";
import { LogisticsStateSchema } from "../systems/logistics/schema";
import { MemoryAnchorSchema, MemoryStateSchema } from "../systems/memory/schema";
import { NcpdStateSchema } from "../systems/ncpd/schema";
import { NemesisSchema, NemesisStateSchema } from "../systems/nemesis/schema";
import { NoteSchema } from "../systems/notes/schema";
import { NpcSchema, NpcStateSchema } from "../systems/npc/schema";
import { PhoneStateSchema } from "../systems/phone/schema";
import { PsychosisStateSchema } from "../systems/psychosis/schema";
import { SafehouseStateSchema } from "../systems/safehouse/schema";
import { ShardsStateSchema } from "../systems/shards/schema";
import { SidegigsStateSchema } from "../systems/sidegigs/schema";
import { AlertSiteSchema } from "../systems/stealth/schema";
import { TensionSiteSchema } from "../systems/tension/schema";
import { ThreadsStateSchema } from "../systems/threads/schema";
import { TraumaStateSchema } from "../systems/trauma/schema";
import { TravelStateSchema } from "../systems/travel/schema";
import { DeadlineSchema, WorldClockStateSchema } from "../systems/world/schema";
import { AssetEntitySchema, InventoryAssetOrderSchema } from "./assets";

/** Operations and stock share an owner; their different reservation semantics remain typed. */
export const MerchantEntitySchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("shop"), value: MerchantStateSchema }),
  z.strictObject({
    kind: z.literal("clinic"),
    value: CyberwareStateSchema.shape.clinics.unwrap().valueType,
  }),
]);
export const SupplyEntitySchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("shop"), value: SupplyOrderSchema }),
  z.strictObject({
    kind: z.literal("cyberware"),
    value: CyberwareStateSchema.shape.supplies.unwrap().valueType,
  }),
]);
export const RumorEntitySchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("street"), value: CityRumorSchema }),
  z.strictObject({ kind: z.literal("combat"), value: CombatRumorSchema }),
]);
export const NarrativeAnchorSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("fact"),
    visibility: z.literal("player"),
    value: MemoryAnchorSchema,
  }),
  z.strictObject({ kind: z.literal("note"), visibility: z.literal("gm"), value: NoteSchema }),
  z.strictObject({
    kind: z.literal("deadline"),
    visibility: z.literal("player"),
    dueAt: DeadlineSchema.shape.due,
    value: DeadlineSchema.omit({ due: true }),
  }),
]);
const PersonEntitySchema = z
  .strictObject({
    card: NpcSchema.optional(),
    personalArc: ArcsStateSchema.shape.arcs.unwrap().valueType.optional(),
    vendetta: NemesisSchema.optional(),
  })
  .refine((person) => Object.keys(person).length > 0, "人物聚合不能为空");
const TacticalSiteSchema = z
  .strictObject({
    alert: AlertSiteSchema.optional(),
    situation: TensionSiteSchema.optional(),
  })
  .refine((site) => Object.keys(site).length > 0, "现场聚合不能为空");
const { rumors: _cityRumorArray, ...cityFactShape } = CityStateSchema.shape;

export const domainSchemas = {
  world: WorldClockStateSchema.omit({
    deadlines: true,
    blackLaceDoses: true,
    blackLaceActiveUntil: true,
  }).strict(),
  character: z.strictObject({ profile: CharacterStateSchema, wallet: EconomyStateSchema }),
  body: z.strictObject({
    health: HealthStateSchema,
    neural: HumanityStateSchema,
    psychosis: PsychosisStateSchema,
    trauma: TraumaStateSchema,
    drugs: WorldClockStateSchema.pick({
      blackLaceDoses: true,
      blackLaceActiveUntil: true,
    }).strict(),
  }),
  inventory: z.strictObject({
    gear: InventoryStateSchema.omit({
      objects: true,
      backpack: true,
      clothing: true,
      healing: true,
      grenade: true,
      placed: true,
      merchants: true,
      supplyOrders: true,
      nextSupply: true,
    }).strict(),
    assets: z.record(z.string(), AssetEntitySchema),
    assetOrder: InventoryAssetOrderSchema,
    partOrder: z.array(z.string()),
    homes: SafehouseStateSchema.shape.homes,
    mobility: TravelStateSchema,
  }),
  cyberware: CyberwareStateSchema.omit({
    settled: true,
    debts: true,
    clinics: true,
    parts: true,
    services: true,
    supplies: true,
  }).strict(),
  society: z.strictObject({
    people: z.record(z.string(), PersonEntitySchema),
    peopleOrder: z.array(z.string()),
    personalArcOrder: z.array(z.string()),
    seedTags: NpcStateSchema.shape.seedTags,
    factions: FactionsStateSchema,
    vendettaOrder: z.array(z.string()),
    vendettaArchive: NemesisStateSchema.shape.ended,
    recentCombatants: NemesisStateSchema.shape.recent,
  }),
  commerce: CommerceStateSchema.extend({
    merchants: z.record(z.string(), MerchantEntitySchema),
    orders: z.record(z.string(), SupplyEntitySchema),
    nextShopSupply: InventoryStateSchema.shape.nextSupply,
    logistics: LogisticsStateSchema,
    surgeries: CyberwareStateSchema.shape.services,
    debts: CyberwareStateSchema.shape.debts,
    cyberwareSettled: CyberwareStateSchema.shape.settled,
  }).strict(),
  jobs: z.strictObject({ contracts: JobsStateSchema, activities: SidegigsStateSchema }),
  tactical: z.strictObject({
    combat: CombatStateSchema.omit({ rumors: true }).strict(),
    sites: z.record(z.string(), TacticalSiteSchema),
    alertOrder: z.array(z.string()),
    situationOrder: z.array(z.string()),
  }),
  netspace: z.strictObject({
    hacking: HackingStateSchema,
    shards: ShardsStateSchema,
    braindance: BraindanceStateSchema,
  }),
  law: z.strictObject({ wanted: HeatStateSchema, incidents: NcpdStateSchema }),
  worldSim: z.strictObject({
    ...cityFactShape,
    rumors: z.record(z.string(), RumorEntitySchema),
    scheduler: ThreadsStateSchema,
  }),
  phone: PhoneStateSchema.strict(),
  memory: z.strictObject({
    working: z.strictObject({
      active: MemoryStateSchema.shape.active,
      pending: MemoryStateSchema.shape.pending,
      fallout: FalloutStateSchema,
    }),
    anchors: z.record(z.string(), NarrativeAnchorSchema),
    scenes: MemoryStateSchema.shape.scenes,
    edits: MemoryStateSchema.shape.edits,
    corrections: MemoryStateSchema.shape.corrections,
    chapters: ChronicleStateSchema,
  }),
} as const;

export type DomainId = keyof typeof domainSchemas;
export const DOMAIN_IDS = Object.freeze(Object.keys(domainSchemas) as DomainId[]);
