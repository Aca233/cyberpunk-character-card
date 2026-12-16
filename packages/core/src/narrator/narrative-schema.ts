import { z } from "zod";
import { DamageTierSchema } from "../shared/physical";
import { ArchetypeSchema, FoeStateSchema, FoeTierSchema } from "../systems/combat/schema";
import { ArmSideSchema, BehaviorChipTermsSchema } from "../systems/cyberware/schema";
import { AttitudeSchema } from "../systems/factions/schema";
import { BodyPartSchema, ConditionSchema, LimbSchema } from "../systems/health/schema";
import { NeuralSymptomSchema } from "../systems/humanity/schema";
import { ClothingSlotSchema, ItemDefSchema } from "../systems/inventory/schema";
import { JobStatusSchema } from "../systems/jobs/schema";
import { MemoryAnchorFieldsSchema, MemoryAnchorResolutionSchema } from "../systems/memory/schema";
import { KnownSourceSchema, LedgerKindSchema, NpcCardSchema } from "../systems/npc/schema";
import { TraumaTierSchema } from "../systems/trauma/schema";
import { TravelModeSchema, VehicleConditionSchema } from "../systems/travel/schema";
import { NewPlaceSchema } from "../systems/world/schema";

const text = z.string().trim().min(1);
const id = text
  .max(160)
  .refine(
    (v) => !Object.hasOwn(Object.prototype, v) && v !== "prototype" && !v.includes("\0"),
    "实体标识无效",
  );
const localId = text
  .max(48)
  .regex(/^[a-z0-9][a-z0-9-]*$/)
  .describe("本轮短名，其他字段用 new:短名 引用");
const evidence = z
  .array(text.max(600))
  .max(8)
  .optional()
  .describe("对应正文片段，同一事项的多处提及放在一起");
const count = z.number().int().nonnegative();
const amount = z.number().int();
const person = id.describe("已有角色 id 或新人物的 new:短名");
const met = z.boolean().describe("本轮当面见到时写 true，熟人重逢也要刷新；仅远程联系时省略");
const location = id.describe("已到达地点 id 或 new:短名");
const player = z.literal("player");
const holder = id.describe("player、world、consumed、人物 id 或 home:/vehicle:/place: 加实体 id");
const role = text.max(64);
const npcProfile = {
  role,
  look: text.max(260),
  voice: text.max(240),
  samples: NpcCardSchema.shape.samples.removeDefault(),
  want: text.max(220),
  limit: text.max(220),
  gear: z.array(id).max(12),
  cyberware: z.array(id).max(14),
};
const injury = {
  owner: id.optional().describe("可选：多个角色存在同名旧伤口时用于消歧，写 player 或人物 id"),
  tier: DamageTierSchema,
  part: BodyPartSchema,
  cause: text.max(240),
  treated: z.boolean(),
  healsAt: amount.describe("仅正文明确恢复时刻时填写绝对分钟"),
};
const job = {
  status: JobStatusSchema,
  reward: count,
  paid: count,
  paymentTotal: count,
  due: amount,
  location,
  summary: text,
  note: text,
};
const vehicle = { location, condition: VehicleConditionSchema, abandoned: z.boolean() };

/** 每个分支只暴露一种实体的可写字段。可加减字段逐项声明，省略与清空分开表达。 */
function entity<
  K extends string,
  I extends z.ZodType<string>,
  S extends z.ZodRawShape,
  D extends z.ZodRawShape,
>(kind: K, identity: I, fields: S, additive: D) {
  const shape = {
    target: z.strictObject({ kind: z.literal(kind), id: identity }),
    set: z.strictObject(fields).partial().optional(),
    id: localId.optional().describe("可选的本轮事项标识。同一笔沿用，同额独立事项各用不同标识"),
    evidence,
  };
  const delta = z.strictObject(additive).partial().optional();
  const schema = z.strictObject({ ...shape, delta });
  return Object.keys(additive).length ? schema : schema.omit({ delta: true });
}

const update = z.union([
  entity("economy", player, { eddies: count }, { eddies: amount }),
  entity(
    "world",
    z.literal("world"),
    { time: amount.describe("绝对游戏分钟"), location },
    { time: count.describe("实际经过分钟") },
  ),
  entity(
    "holding",
    id.describe("物品 id，指玩家随身总件数，含已穿戴或快捷栏"),
    { quantity: count },
    { quantity: amount },
  ),
  entity(
    "item",
    id.describe("独立物品 id，用 holder 变更保管者，随身数量自动同步"),
    { holder, location, remaining: count, ability: text },
    { remaining: amount },
  ),
  entity(
    "equipment",
    player,
    {
      heldWeapons: z.array(id).max(2),
      clothing: z.array(z.strictObject({ slot: ClothingSlotSchema, item: id })),
      removeClothing: z.array(ClothingSlotSchema),
      healing: id,
      grenade: id,
      clearQuick: z.array(z.enum(["healing", "grenade"])),
      parts: count,
    },
    { parts: amount },
  ),
  entity(
    "health",
    player,
    {
      condition: ConditionSchema,
      painSuppressed: z.boolean(),
      painSuppressedUntil: amount,
      lostLimbs: z.array(LimbSchema),
      brokenChrome: z.array(id),
    },
    {},
  ),
  entity("injury", id, injury, {}),
  entity(
    "npc",
    person,
    {
      ...npcProfile,
      met,
      location,
      lastKnownLocation: location,
      alive: z.boolean(),
      condition: ConditionSchema,
      following: z.boolean(),
      relation: text.max(120),
      wearing: text.max(160),
      doing: text.max(120),
      knownDoing: text.max(120),
      memories: z.array(text).describe("仅本轮新增共同记忆"),
      known: z
        .array(
          z.strictObject({
            text: text.max(120),
            source: KnownSourceSchema,
            death: z.boolean().optional().describe("本条明确得知此人已死亡时写 true"),
          }),
        )
        .describe("仅本轮新增的玩家认知"),
      contact: z.enum(["connected", "blocked"]),
      scanned: z.boolean().describe("本轮玩家用义眼扫描该人物时写 true"),
      ledgerAdd: z
        .array(
          z.strictObject({
            kind: LedgerKindSchema,
            text: text.max(120),
            amount: z.number().int().min(1).max(300_000).optional(),
          }),
        )
        .max(4)
        .describe("仅本轮新增的人情、欠款或仇怨"),
      ledgerSettle: z
        .array(
          z.strictObject({
            entry: z.number().int().min(1),
            how: text.max(120),
          }),
        )
        .max(4)
        .describe("本轮了结的人情或仇怨（entry 填原序号）"),
      behavior: z
        .array(BehaviorChipTermsSchema)
        .max(4)
        .describe("已装行为芯片人物的四态切换、日志或查阅步骤"),
    },
    {},
  ),
  entity(
    "cyberware",
    id.describe("义体型号 id"),
    { installed: z.boolean(), armSide: ArmSideSchema, broken: z.boolean(), boosted: z.boolean() },
    {},
  ),
  entity(
    "part",
    id,
    { holder, location, condition: z.enum(["intact", "damaged", "scrapped"]) },
    {},
  ),
  entity("vehicle", id, vehicle, {}),
  entity("job", id, job, { paid: amount }),
  entity("deadline", id, { due: amount, handled: z.boolean() }, {}),
  entity("quote", id, { status: z.enum(["used", "withdrawn"]) }, {}),
  entity("heat", player, { stars: z.number().min(0).max(5).multipleOf(0.5) }, {}),
  entity(
    "trauma",
    player,
    { tier: TraumaTierSchema, paidUntil: amount, balanceDue: count },
    { balanceDue: amount },
  ),
  entity("faction", id, { attitude: AttitudeSchema, reason: text }, {}),
  entity("site", location, { alert: count.max(3) }, {}),
  entity("combat", z.literal("scene"), { active: z.boolean() }, {}),
  entity("foe", id, { state: FoeStateSchema }, {}),
  entity(
    "message",
    id.describe("已有来信的数字编号，转成字符串"),
    { reply: text.max(300).describe("正文已实际发出的回复原文") },
    {},
  ),
  entity(
    "character",
    player,
    { flashback: text.describe("进入过往写已有过往名称，回到现在写 end"), pastFact: text.max(200) },
    {},
  ),
  entity(
    "shopStock",
    id.describe("已登记商店 id"),
    { item: id, quantity: count },
    { quantity: amount },
  ),
  entity(
    "placement",
    id.describe("目录物品 id，另记随身总量。独立物件仅使用 holder"),
    { holder, quantity: count, note: text.max(120) },
    { quantity: amount },
  ),
]);

function creation<K extends string, S extends z.ZodRawShape>(kind: K, fields: S) {
  return z.strictObject({
    kind: z.literal(kind),
    localId,
    value: z.strictObject(fields),
    evidence,
  });
}
const newNpc = NpcCardSchema.pick({
  name: true,
  alias: true,
  pronoun: true,
  age: true,
  adult: true,
  entity: true,
  outfit: true,
  bio: true,
  secret: true,
  faction: true,
}).partial();
const itemDefinition = ItemDefSchema.shape;
const create = z.discriminatedUnion("kind", [
  creation("npc", {
    ...newNpc.shape,
    ...z.strictObject(npcProfile).partial().shape,
    name: text.max(20),
    faction: id.optional(),
    portraitId: id.optional(),
    met: met.optional(),
    location: location.optional(),
    existingCard: id.optional().describe("仅用来引入街坊目录中的预置卡"),
  }),
  creation("item", {
    definition: z.strictObject({
      name: text,
      kind: itemDefinition.kind.optional(),
      ability: text.optional(),
      art: id.optional(),
      price: count.optional(),
      clothingSlot: ClothingSlotSchema.optional(),
      charges: count.positive().optional(),
      healPercent: count.min(1).max(100).optional(),
      category: itemDefinition.category,
      weaponType: itemDefinition.weaponType,
    }),
    origin: text.max(240).optional(),
    holder,
    location: location.optional(),
    remaining: count.optional(),
  }),
  creation("place", NewPlaceSchema.shape),
  creation("injury", {
    ...z.strictObject(injury).partial().shape,
    cause: injury.cause,
    owner: id.optional().describe("省略为玩家，人物受伤写人物 id"),
  }),
  creation("symptom", {
    ...NeuralSymptomSchema.omit({ id: true, at: true }).shape,
    owner: id.optional().describe("省略为玩家，人物神经症状写人物 id"),
  }),
  creation("tie", {
    a: person,
    b: person,
    aToB: text.max(120),
    bToA: text.max(120),
    open: z.boolean().optional(),
    aPlayerKnown: z.boolean().optional(),
    bPlayerKnown: z.boolean().optional(),
  }),
  creation("message", {
    from: person.describe("通信对方 id"),
    sender: z.enum(["npc", "player"]).optional(),
    text: text.max(300),
    job: id.optional(),
  }),
  creation("trip", {
    from: location,
    to: location,
    mode: TravelModeSchema,
    vehicle: id.optional(),
    minutes: count.positive(),
    cost: count.describe("实际行程历史，收支及时间仅由 economy 和 world 写入"),
  }),
  creation("part", {
    model: id,
    holder,
    location: location.optional(),
    condition: z.enum(["intact", "damaged", "scrapped"]).optional(),
  }),
  creation("vehicle", {
    model: id,
    stolen: z.boolean().optional(),
    ...z.strictObject(vehicle).partial().shape,
  }),
  creation("deadline", { label: text, due: amount }),
  creation("job", {
    title: text,
    client: text,
    fixer: person.optional(),
    asker: person.optional(),
    risk: count.min(1).max(5).optional(),
    conflict: text.optional(),
    ...z.strictObject(job).partial().shape,
  }),
  creation("foe", {
    name: text,
    npc: person.optional(),
    archetype: ArchetypeSchema.optional(),
    tier: FoeTierSchema.optional(),
    state: FoeStateSchema.optional(),
  }),
]);
const factValue = MemoryAnchorFieldsSchema.omit({ id: true, settlement: true })
  .strict()
  .partial({ people: true, keywords: true, evidence: true });
const fact = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("create"), localId, value: factValue }),
  z.strictObject({ action: z.literal("update"), id, value: factValue.omit({ kind: true }) }),
  z.strictObject({
    action: z.literal("resolve"),
    id,
    value: MemoryAnchorResolutionSchema.omit({ id: true, settlement: true })
      .strict()
      .partial({ evidence: true }),
  }),
]);
const removal = z.strictObject({
  target: z.strictObject({ kind: z.enum(["holding", "injury", "symptom", "vehicle", "part"]), id }),
  owner: id
    .optional()
    .describe("移除 injury 或 symptom 且多人存在同名编号时填归属人物 id 或 player"),
  evidence,
});
const unresolved = z.strictObject({
  kind: z.enum(["hard_conflict", "missing_context", "unmodeled_detail"]),
  target: z.strictObject({ kind: text, id }).optional(),
  reason: text.max(300),
  evidence,
});
export const NarrativeChangeSetSchema = z.strictObject({
  updates: z.array(update),
  creates: z.array(create),
  removals: z.array(removal),
  facts: z.array(fact),
  unresolved: z.array(unresolved),
});
export type NarrativeChangeSet = z.infer<typeof NarrativeChangeSetSchema>;
export type NarrativeChangeTarget = NarrativeChangeSet["updates"][number]["target"];
