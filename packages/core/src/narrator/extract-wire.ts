import { z } from "zod";
import { DamageTierSchema } from "../shared/physical";
import { ArchetypeSchema, FoeStateSchema, FoeTierSchema } from "../systems/combat/schema";
import { ArmSideSchema, BehaviorChipTermsSchema } from "../systems/cyberware/schema";
import { AttitudeSchema } from "../systems/factions/schema";
import { BodyPartSchema, ConditionSchema, LimbSchema } from "../systems/health/schema";
import { NeuralSymptomSchema } from "../systems/humanity/schema";
import { ClothingSlotSchema, ItemDefSchema } from "../systems/inventory/schema";
import { JobStatusSchema } from "../systems/jobs/schema";
import {
  MemoryAnchorFieldsSchema,
  MemoryAnchorResolutionSchema,
  MemoryEvidenceSchema,
  SceneMemoryUpdateSchema,
  SceneSummaryProposalSchema,
} from "../systems/memory/schema";
import { KnownSourceSchema, LedgerKindSchema, NpcCardSchema } from "../systems/npc/schema";
import { TraumaTierSchema } from "../systems/trauma/schema";
import { TravelModeSchema, VehicleConditionSchema } from "../systems/travel/schema";
import { NewPlaceSchema } from "../systems/world/schema";
import type { NarrativeChangeSet } from "./narrative-schema";
import { type JsonObject, jsonSchema, objectOf, wireCodec } from "./semantic/wire-codec";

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
  .describe("本轮短名（小写字母/数字/连字符），其他字段用 new:短名 引用");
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
const holder = id.describe("player、world、consumed、人物 id 或 home:/vehicle:/place: 加实体 id");
const role = text.max(64);

const newNpcMeta = NpcCardSchema.pick({
  alias: true,
  pronoun: true,
  age: true,
  adult: true,
  entity: true,
  outfit: true,
  bio: true,
  secret: true,
}).partial();

const itemDef = ItemDefSchema.shape;

const WireChoiceSchema = z.strictObject({
  text: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .describe("用玩家的口吻写行动或回应方向，不替角色写大段台词"),
  source: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .optional()
    .describe("专属选项来源，如 过往：荒坂前员工、义体：螳螂刀；仅角色独有时写"),
});

const StrictMemoryEvidenceSchema = MemoryEvidenceSchema.strict();

const factValue = MemoryAnchorFieldsSchema.omit({ id: true, settlement: true, evidence: true })
  .extend({ evidence: StrictMemoryEvidenceSchema.optional() })
  .strict()
  .partial({ people: true, keywords: true });

const factResolutionValue = MemoryAnchorResolutionSchema.omit({
  id: true,
  settlement: true,
  evidence: true,
})
  .extend({ evidence: StrictMemoryEvidenceSchema.optional() })
  .strict();

const WorldBucketSchema = z
  .strictObject({
    time: amount.optional().describe("绝对游戏分钟（与 timeDelta 二选一）"),
    timeDelta: count.optional().describe("实际经过分钟（与 time 二选一）"),
    location: location.optional().describe("玩家明确抵达的新地点 id 或 new:短名"),
    evidence,
    newPlaces: z
      .array(
        z.strictObject({
          localId,
          ...NewPlaceSchema.shape,
          evidence,
        }),
      )
      .optional(),
    deadlines: z
      .array(
        z.strictObject({
          id,
          due: amount.optional(),
          handled: z.boolean().optional(),
          evidence,
        }),
      )
      .optional(),
    newDeadlines: z
      .array(
        z.strictObject({
          localId,
          label: text,
          due: amount,
          evidence,
        }),
      )
      .optional(),
    siteAlerts: z
      .array(
        z.strictObject({
          location,
          alert: count.max(3),
          evidence,
        }),
      )
      .optional(),
  })
  .describe("时间、地点、新地点、期限与场地警戒；无变化省略");

const CashBucketSchema = z
  .strictObject({
    balance: count.optional().describe("正文明确写出玩家最终余额时填写（与 deltas 二选一）"),
    deltas: z
      .array(
        z.strictObject({
          id: localId.optional().describe("同额独立收支各用不同短名"),
          delta: amount.describe("实付写负数，实收写正数"),
          evidence,
        }),
      )
      .optional()
      .describe("本轮逐笔现金增减"),
    evidence,
  })
  .describe("玩家现金收支与余额；无变化省略");

const PeopleBucketSchema = z
  .strictObject({
    presence: z
      .array(
        z.strictObject({
          id: person,
          met: met.optional(),
          location: location.optional(),
          lastKnownLocation: location.optional(),
          following: z.boolean().optional(),
          alive: z.boolean().optional(),
          condition: ConditionSchema.optional(),
          relation: text.max(120).optional(),
          wearing: text.max(160).optional(),
          doing: text.max(120).optional(),
          knownDoing: text.max(120).optional(),
          contact: z.enum(["connected", "blocked"]).optional(),
          scanned: z.boolean().optional().describe("本轮玩家用光学义眼扫描该人物时写 true"),
          evidence,
        }),
      )
      .optional()
      .describe("已有或新建人物的出场、位置、生死、关系、穿着、近况、扫描与联络"),
    records: z
      .array(
        z.strictObject({
          id: person,
          memories: z.array(text).optional().describe("仅本轮新增共同记忆"),
          known: z
            .array(
              z.strictObject({
                text: text.max(120),
                source: KnownSourceSchema,
                death: z.boolean().optional().describe("本条明确得知此人已死亡时写 true"),
              }),
            )
            .optional()
            .describe("仅本轮新增的玩家认知"),
          ledgerAdd: z
            .array(
              z.strictObject({
                kind: LedgerKindSchema,
                text: text.max(120),
                amount: z.number().int().min(1).max(300_000).optional(),
              }),
            )
            .max(4)
            .optional()
            .describe("仅本轮新增人情、欠款或仇怨"),
          ledgerSettle: z
            .array(
              z.strictObject({
                entry: z.number().int().min(1).describe("快照中的 1 起原序号"),
                how: text.max(120),
              }),
            )
            .max(4)
            .optional()
            .describe("本轮了结的人情或仇怨"),
          behavior: z
            .array(BehaviorChipTermsSchema.strict())
            .max(4)
            .optional()
            .describe("已装行为芯片人物的四态切换、日志或查阅步骤"),
          evidence,
        }),
      )
      .optional()
      .describe("人物记忆、知情、人情债与行为芯片记录；无变化省略"),
    profiles: z
      .array(
        z.strictObject({
          id: person,
          role: role.optional(),
          look: text.max(260).optional(),
          voice: text.max(240).optional(),
          samples: NpcCardSchema.shape.samples.removeDefault().optional(),
          want: text.max(220).optional(),
          limit: text.max(220).optional(),
          gear: z.array(id).max(12).optional(),
          cyberware: z.array(id).max(14).optional(),
          evidence,
        }),
      )
      .optional()
      .describe("未定型人物定型或人物随身装备/义体清单变动；无变化省略"),
    creates: z
      .array(
        z.strictObject({
          localId,
          ...newNpcMeta.shape,
          name: text.max(20),
          role: role.optional(),
          look: text.max(260).optional(),
          voice: text.max(240).optional(),
          samples: NpcCardSchema.shape.samples.removeDefault().optional(),
          want: text.max(220).optional(),
          limit: text.max(220).optional(),
          gear: z.array(id).max(12).optional(),
          cyberware: z.array(id).max(14).optional(),
          faction: id.optional(),
          portraitId: id.optional(),
          met: met.optional(),
          location: location.optional(),
          existingCard: id.optional().describe("仅用来引入街坊目录中的预置卡"),
          evidence,
        }),
      )
      .optional()
      .describe("本轮新建人物"),
    ties: z
      .array(
        z.strictObject({
          localId,
          a: person,
          b: person,
          aToB: text.max(120),
          bToA: text.max(120),
          open: z.boolean().optional(),
          aPlayerKnown: z.boolean().optional(),
          bPlayerKnown: z.boolean().optional(),
          evidence,
        }),
      )
      .optional()
      .describe("本轮新增或公开的人物间关系（标玩家已知时 evidence 须摘录正文原句）"),
  })
  .describe("人物出场、建卡、档案、记忆、人情账与人物间关系；无变化省略");

const BodyBucketSchema = z
  .strictObject({
    health: z
      .strictObject({
        condition: ConditionSchema.optional(),
        painSuppressed: z.boolean().optional(),
        painSuppressedUntil: amount.optional(),
        lostLimbs: z.array(LimbSchema).optional(),
        brokenChrome: z.array(id).optional(),
        evidence,
      })
      .optional()
      .describe("玩家总体健康、痛觉阻断、断肢与损坏义体"),
    injuries: z
      .array(
        z.strictObject({
          id,
          owner: id.optional().describe("多人存在同名伤口时消歧，写 player 或人物 id"),
          tier: DamageTierSchema.optional(),
          part: BodyPartSchema.optional(),
          cause: text.max(240).optional(),
          treated: z.boolean().optional(),
          healsAt: amount.optional().describe("仅正文明确恢复时刻时填写绝对分钟"),
          evidence,
        }),
      )
      .optional(),
    newInjuries: z
      .array(
        z.strictObject({
          localId,
          owner: id.optional().describe("省略为玩家，人物受伤写人物 id"),
          tier: DamageTierSchema.optional(),
          part: BodyPartSchema.optional(),
          cause: text.max(240),
          treated: z.boolean().optional(),
          healsAt: amount.optional().describe("仅正文明确恢复时刻时填写绝对分钟"),
          evidence,
        }),
      )
      .optional(),
    removeInjuries: z
      .array(
        z.strictObject({
          id,
          owner: id.optional().describe("多人存在同名伤口时填 player 或人物 id"),
          evidence,
        }),
      )
      .optional(),
    newSymptoms: z
      .array(
        z.strictObject({
          localId,
          owner: id.optional().describe("省略为玩家，人物神经症状写人物 id"),
          ...NeuralSymptomSchema.omit({ id: true, at: true }).shape,
          evidence,
        }),
      )
      .optional(),
    removeSymptoms: z
      .array(
        z.strictObject({
          id,
          owner: id.optional().describe("多人存在同名症状时填 player 或人物 id"),
          evidence,
        }),
      )
      .optional(),
    cyberware: z
      .array(
        z.strictObject({
          id: id.describe("玩家义体型号 id"),
          installed: z.boolean().optional(),
          armSide: ArmSideSchema.optional(),
          broken: z.boolean().optional(),
          boosted: z.boolean().optional(),
          evidence,
        }),
      )
      .optional(),
  })
  .describe("伤势、神经症状与玩家义体状态；无变化省略");

const ItemsBucketSchema = z
  .strictObject({
    holdings: z
      .array(
        z.strictObject({
          id: id.describe("物品 id，指玩家随身总件数（含穿戴和快捷栏）"),
          quantity: count.optional(),
          quantityDelta: amount.optional(),
          idTag: localId.optional().describe("同额独立增减用不同短名区分"),
          evidence,
        }),
      )
      .optional(),
    removeHoldings: z.array(z.strictObject({ id, evidence })).optional(),
    equipment: z
      .strictObject({
        heldWeapons: z.array(id).max(2).optional(),
        clothing: z.array(z.strictObject({ slot: ClothingSlotSchema, item: id })).optional(),
        removeClothing: z.array(ClothingSlotSchema).optional(),
        healing: id.optional(),
        grenade: id.optional(),
        clearQuick: z.array(z.enum(["healing", "grenade"])).optional(),
        parts: count.optional(),
        partsDelta: amount.optional(),
        evidence,
      })
      .optional(),
    itemUpdates: z
      .array(
        z.strictObject({
          id: id.describe("独立物品 id，用 holder 变更保管者"),
          holder: holder.optional(),
          location: location.optional(),
          remaining: count.optional(),
          remainingDelta: amount.optional(),
          ability: text.optional(),
          evidence,
        }),
      )
      .optional(),
    newItems: z
      .array(
        z.strictObject({
          localId,
          definition: z.strictObject({
            name: text,
            kind: itemDef.kind.optional(),
            ability: text.optional(),
            art: id.optional(),
            price: count.optional(),
            clothingSlot: ClothingSlotSchema.optional(),
            charges: count.positive().optional(),
            healPercent: count.min(1).max(100).optional(),
            category: itemDef.category,
            weaponType: itemDef.weaponType,
          }),
          origin: text.max(240).optional(),
          holder,
          location: location.optional(),
          remaining: count.optional(),
          evidence,
        }),
      )
      .optional(),
    placements: z
      .array(
        z.strictObject({
          id: id.describe("目录物品 id（独立物件只用 itemUpdates.holder）"),
          holder: holder.optional(),
          quantity: count.optional(),
          quantityDelta: amount.optional(),
          note: text.max(120).optional(),
          evidence,
        }),
      )
      .optional(),
    shopStock: z
      .array(
        z.strictObject({
          shop: id.describe("已登记商店 id"),
          item: id,
          quantity: count.optional(),
          quantityDelta: amount.optional(),
          evidence,
        }),
      )
      .optional(),
    parts: z
      .array(
        z.strictObject({
          id,
          holder: holder.optional(),
          location: location.optional(),
          condition: z.enum(["intact", "damaged", "scrapped"]).optional(),
          evidence,
        }),
      )
      .optional(),
    newParts: z
      .array(
        z.strictObject({
          localId,
          model: id,
          holder,
          location: location.optional(),
          condition: z.enum(["intact", "damaged", "scrapped"]).optional(),
          evidence,
        }),
      )
      .optional(),
    removeParts: z.array(z.strictObject({ id, evidence })).optional(),
  })
  .describe("物品持有、装备栏、独立物件、留置、商铺库存与义体零件；无变化省略");

const CombatBucketSchema = z
  .strictObject({
    active: z.boolean().optional().describe("进入冲突写 true，冲突结束写 false"),
    evidence,
    foes: z
      .array(
        z.strictObject({
          id,
          state: FoeStateSchema,
          evidence,
        }),
      )
      .optional(),
    newFoes: z
      .array(
        z.strictObject({
          localId,
          name: text,
          npc: person.optional(),
          archetype: ArchetypeSchema.optional(),
          tier: FoeTierSchema.optional(),
          state: FoeStateSchema.optional(),
          evidence,
        }),
      )
      .optional(),
  })
  .describe("冲突起止与场上敌人状态；无变化省略");

const SocietyBucketSchema = z
  .strictObject({
    jobs: z
      .array(
        z.strictObject({
          id,
          status: JobStatusSchema.optional(),
          reward: count.optional(),
          paid: count.optional(),
          paidDelta: amount.optional(),
          paymentTotal: count.optional(),
          due: amount.optional(),
          location: location.optional(),
          summary: text.optional(),
          note: text.optional(),
          evidence,
        }),
      )
      .optional(),
    newJobs: z
      .array(
        z.strictObject({
          localId,
          title: text,
          client: text,
          fixer: person.optional(),
          asker: person.optional(),
          risk: count.min(1).max(5).optional(),
          conflict: text.optional(),
          status: JobStatusSchema.optional(),
          reward: count.optional(),
          paid: count.optional(),
          paymentTotal: count.optional(),
          due: amount.optional(),
          location: location.optional(),
          summary: text.optional(),
          note: text.optional(),
          evidence,
        }),
      )
      .optional(),
    messages: z
      .array(
        z.strictObject({
          id: id.describe("已有来信数字编号，转成字符串"),
          reply: text.max(300).describe("正文已实际发出的回复原文"),
          evidence,
        }),
      )
      .optional(),
    newMessages: z
      .array(
        z.strictObject({
          localId,
          from: person.describe("通信对方 id"),
          sender: z.enum(["npc", "player"]).optional(),
          text: text.max(300),
          job: id.optional(),
          evidence,
        }),
      )
      .optional(),
    factions: z
      .array(
        z.strictObject({
          id,
          attitude: AttitudeSchema.optional(),
          reason: text.optional(),
          evidence,
        }),
      )
      .optional(),
    quotes: z
      .array(
        z.strictObject({
          id,
          status: z.enum(["used", "withdrawn"]),
          evidence,
        }),
      )
      .optional(),
    heat: z
      .strictObject({
        stars: z.number().min(0).max(5).multipleOf(0.5),
        evidence,
      })
      .optional(),
    trauma: z
      .strictObject({
        tier: TraumaTierSchema.optional(),
        paidUntil: amount.optional(),
        balanceDue: count.optional(),
        balanceDueDelta: amount.optional(),
        evidence,
      })
      .optional(),
    vehicles: z
      .array(
        z.strictObject({
          id,
          location: location.optional(),
          condition: VehicleConditionSchema.optional(),
          abandoned: z.boolean().optional(),
          evidence,
        }),
      )
      .optional(),
    newVehicles: z
      .array(
        z.strictObject({
          localId,
          model: id,
          stolen: z.boolean().optional(),
          location: location.optional(),
          condition: VehicleConditionSchema.optional(),
          abandoned: z.boolean().optional(),
          evidence,
        }),
      )
      .optional(),
    removeVehicles: z.array(z.strictObject({ id, evidence })).optional(),
    trips: z
      .array(
        z.strictObject({
          localId,
          from: location,
          to: location,
          mode: TravelModeSchema,
          vehicle: id.optional(),
          minutes: count.positive(),
          cost: count.describe("行程历史费用，现金扣款仍由 cash 写入"),
          evidence,
        }),
      )
      .optional(),
    character: z
      .strictObject({
        flashback: text.optional().describe("进入过往写已有过往名称，回到现在写 end"),
        pastFact: text.max(200).optional(),
        evidence,
      })
      .optional(),
  })
  .describe("委托、手机消息、势力、报价、热度、创伤小组、载具行程与闪回；无变化省略");

const FactsBucketSchema = z
  .strictObject({
    creates: z.array(z.strictObject({ localId, value: factValue })).optional(),
    updates: z.array(z.strictObject({ id, value: factValue.omit({ kind: true }) })).optional(),
    resolves: z
      .array(
        z.strictObject({
          id,
          value: factResolutionValue,
        }),
      )
      .optional(),
  })
  .describe("长期事实、承诺、计划、报价记录的新增、更新或核销；无变化省略");

const WireUnresolvedSchema = z.strictObject({
  kind: z.enum(["hard_conflict", "missing_context", "unmodeled_detail"]),
  targetKind: text.optional(),
  targetId: id.optional(),
  reason: text.max(300),
  evidence,
});

/**
 * 面向模型的按域分桶稀疏协议：
 * - 消除 24+13 巨型 anyOf 联合体，每个变化域独立成桶，无变化直接省略/置 null；
 * - 确定性无损展开回内部 NarrativeChangeSet，保持事务结算、日志与断点 100% 一致。
 */
export const ExtractWireDocSchema = z.strictObject({
  world: WorldBucketSchema.optional(),
  cash: CashBucketSchema.optional(),
  people: PeopleBucketSchema.optional(),
  body: BodyBucketSchema.optional(),
  items: ItemsBucketSchema.optional(),
  combat: CombatBucketSchema.optional(),
  society: SocietyBucketSchema.optional(),
  facts: FactsBucketSchema.optional(),
  unresolved: z.array(WireUnresolvedSchema).optional(),
  choices: z
    .array(WireChoiceSchema)
    .max(5)
    .optional()
    .describe("给出 2–4 个玩家下一步可选方向，故事结束时留空"),
  sceneMemory: SceneMemoryUpdateSchema.pick({ text: true })
    .strict()
    .optional()
    .describe("简要更新本场经过"),
  summary: SceneSummaryProposalSchema.strict()
    .optional()
    .describe("仅在 sceneEnd=true 收场时填写本场归档摘要"),
  sceneEnd: z.boolean().optional().describe("仅本场明确告一段落或转场收尾时写 true"),
  clutch: z.boolean().optional().describe("本轮属高风险生死关头或重大转折时写 true，其余省略"),
  pin: z
    .boolean()
    .optional()
    .describe("含需长期置顶的关键誓言、重大伏笔或不可逆转折时写 true，其余省略"),
  dropped: z
    .array(z.string())
    .optional()
    .describe("正文提及但因未发生或仅提议而未记账的事项简短说明，可省略"),
});

export type ExtractWireDoc = z.infer<typeof ExtractWireDocSchema>;

/** OpenAI strict 等需要全字段 required+nullable 端点的封闭 Wire 契约 */
export const extractWireContract = wireCodec(jsonSchema(ExtractWireDocSchema));

const WIRE_BUCKET_KEYS = new Set([
  "world",
  "cash",
  "people",
  "body",
  "items",
  "combat",
  "society",
  "facts",
  "unresolved",
]);

/** 判断原始 JSON 是否采用按域分桶的新版 Wire 格式（而非旧版 narrativeChanges 包装） */
export function isBucketedExtractWire(input: JsonObject): boolean {
  if (Object.hasOwn(input, "narrativeChanges")) return false;
  if (
    Object.hasOwn(input, "updates") &&
    Object.hasOwn(input, "creates") &&
    Object.hasOwn(input, "removals") &&
    Object.hasOwn(input, "facts") &&
    Object.hasOwn(input, "unresolved") &&
    Array.isArray(input.updates)
  ) {
    return false;
  }
  return Object.keys(input).some(
    (key) =>
      WIRE_BUCKET_KEYS.has(key) || key === "choices" || key === "sceneMemory" || key === "sceneEnd",
  );
}

function definedEntries(obj: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));
}

function nonEmpty(obj: Record<string, unknown>): Record<string, unknown> | undefined {
  const clean = definedEntries(obj);
  return Object.keys(clean).length > 0 ? clean : undefined;
}

/** 将按域分桶的 ExtractWireDoc 确定性无损展开为内部 NarrativeChangeSet + 顶层元数据 */
export function wireDocToNarrativeExtract(doc: ExtractWireDoc): {
  narrativeChanges: NarrativeChangeSet;
  choices?: ExtractWireDoc["choices"];
  sceneMemory?: ExtractWireDoc["sceneMemory"];
  summary?: ExtractWireDoc["summary"];
  sceneEnd?: boolean;
  clutch?: boolean;
  pin?: boolean;
  dropped?: string[];
} {
  const updates: Record<string, unknown>[] = [];
  const creates: Record<string, unknown>[] = [];
  const removals: Record<string, unknown>[] = [];
  const facts: Record<string, unknown>[] = [];
  const unresolved: Record<string, unknown>[] = [];

  const pushUpdate = (
    kind: string,
    targetId: string,
    setObj?: Record<string, unknown>,
    deltaObj?: Record<string, unknown>,
    ev?: string[],
    rowId?: string,
  ) => {
    const set = setObj ? nonEmpty(setObj) : undefined;
    const delta = deltaObj ? nonEmpty(deltaObj) : undefined;
    if (!set && !delta) return;
    updates.push({
      target: { kind, id: targetId },
      ...(set ? { set } : {}),
      ...(delta ? { delta } : {}),
      ...(rowId ? { id: rowId } : {}),
      ...(ev ? { evidence: ev } : {}),
    });
  };

  const pushCreate = (
    kind: string,
    rowLocalId: string,
    valueObj: Record<string, unknown>,
    ev?: string[],
  ) => {
    creates.push({
      kind,
      localId: rowLocalId,
      value: definedEntries(valueObj),
      ...(ev ? { evidence: ev } : {}),
    });
  };

  const pushRemoval = (
    kind: "holding" | "injury" | "symptom" | "vehicle" | "part",
    targetId: string,
    ev?: string[],
    owner?: string,
  ) => {
    removals.push({
      target: { kind, id: targetId },
      ...(owner !== undefined ? { owner } : {}),
      ...(ev ? { evidence: ev } : {}),
    });
  };

  // 1. world
  if (doc.world) {
    const {
      time,
      timeDelta,
      location: loc,
      evidence: ev,
      newPlaces,
      deadlines,
      newDeadlines,
      siteAlerts,
    } = doc.world;
    pushUpdate("world", "world", { time, location: loc }, { time: timeDelta }, ev);
    for (const row of newPlaces ?? []) {
      const { localId: lid, evidence: rowEv, ...rest } = row;
      pushCreate("place", lid, rest, rowEv);
    }
    for (const row of deadlines ?? []) {
      const { id: targetId, evidence: rowEv, ...rest } = row;
      pushUpdate("deadline", targetId, rest, undefined, rowEv);
    }
    for (const row of newDeadlines ?? []) {
      const { localId: lid, evidence: rowEv, ...rest } = row;
      pushCreate("deadline", lid, rest, rowEv);
    }
    for (const row of siteAlerts ?? []) {
      pushUpdate("site", row.location, { alert: row.alert }, undefined, row.evidence);
    }
  }

  // 2. cash
  if (doc.cash) {
    if (doc.cash.balance !== undefined) {
      pushUpdate("economy", "player", { eddies: doc.cash.balance }, undefined, doc.cash.evidence);
    }
    for (const row of doc.cash.deltas ?? []) {
      pushUpdate(
        "economy",
        "player",
        undefined,
        { eddies: row.delta },
        row.evidence ?? doc.cash.evidence,
        row.id,
      );
    }
  }

  // 3. people
  if (doc.people) {
    for (const row of doc.people.presence ?? []) {
      const { id: targetId, evidence: rowEv, ...rest } = row;
      pushUpdate("npc", targetId, rest, undefined, rowEv);
    }
    for (const row of doc.people.records ?? []) {
      const { id: targetId, evidence: rowEv, ...rest } = row;
      pushUpdate("npc", targetId, rest, undefined, rowEv);
    }
    for (const row of doc.people.profiles ?? []) {
      const { id: targetId, evidence: rowEv, ...rest } = row;
      pushUpdate("npc", targetId, rest, undefined, rowEv);
    }
    for (const row of doc.people.creates ?? []) {
      const { localId: lid, evidence: rowEv, ...rest } = row;
      pushCreate("npc", lid, rest, rowEv);
    }
    for (const row of doc.people.ties ?? []) {
      const { localId: lid, evidence: rowEv, ...rest } = row;
      pushCreate("tie", lid, rest, rowEv);
    }
  }

  // 4. body
  if (doc.body) {
    if (doc.body.health) {
      const { evidence: rowEv, ...rest } = doc.body.health;
      pushUpdate("health", "player", rest, undefined, rowEv);
    }
    for (const row of doc.body.injuries ?? []) {
      const { id: targetId, evidence: rowEv, ...rest } = row;
      pushUpdate("injury", targetId, rest, undefined, rowEv);
    }
    for (const row of doc.body.newInjuries ?? []) {
      const { localId: lid, evidence: rowEv, ...rest } = row;
      pushCreate("injury", lid, rest, rowEv);
    }
    for (const row of doc.body.removeInjuries ?? []) {
      pushRemoval("injury", row.id, row.evidence, row.owner);
    }
    for (const row of doc.body.newSymptoms ?? []) {
      const { localId: lid, evidence: rowEv, ...rest } = row;
      pushCreate("symptom", lid, rest, rowEv);
    }
    for (const row of doc.body.removeSymptoms ?? []) {
      pushRemoval("symptom", row.id, row.evidence, row.owner);
    }
    for (const row of doc.body.cyberware ?? []) {
      const { id: targetId, evidence: rowEv, ...rest } = row;
      pushUpdate("cyberware", targetId, rest, undefined, rowEv);
    }
  }

  // 5. items
  if (doc.items) {
    for (const row of doc.items.holdings ?? []) {
      pushUpdate(
        "holding",
        row.id,
        { quantity: row.quantity },
        { quantity: row.quantityDelta },
        row.evidence,
        row.idTag,
      );
    }
    for (const row of doc.items.removeHoldings ?? []) {
      pushRemoval("holding", row.id, row.evidence);
    }
    if (doc.items.equipment) {
      const { partsDelta, evidence: rowEv, ...rest } = doc.items.equipment;
      pushUpdate("equipment", "player", rest, { parts: partsDelta }, rowEv);
    }
    for (const row of doc.items.itemUpdates ?? []) {
      const { id: targetId, remainingDelta, evidence: rowEv, ...rest } = row;
      pushUpdate("item", targetId, rest, { remaining: remainingDelta }, rowEv);
    }
    for (const row of doc.items.newItems ?? []) {
      const { localId: lid, evidence: rowEv, ...rest } = row;
      pushCreate("item", lid, rest, rowEv);
    }
    for (const row of doc.items.placements ?? []) {
      const { id: targetId, quantityDelta, evidence: rowEv, ...rest } = row;
      pushUpdate("placement", targetId, rest, { quantity: quantityDelta }, rowEv);
    }
    for (const row of doc.items.shopStock ?? []) {
      pushUpdate(
        "shopStock",
        row.shop,
        { item: row.item, quantity: row.quantity },
        { quantity: row.quantityDelta },
        row.evidence,
      );
    }
    for (const row of doc.items.parts ?? []) {
      const { id: targetId, evidence: rowEv, ...rest } = row;
      pushUpdate("part", targetId, rest, undefined, rowEv);
    }
    for (const row of doc.items.newParts ?? []) {
      const { localId: lid, evidence: rowEv, ...rest } = row;
      pushCreate("part", lid, rest, rowEv);
    }
    for (const row of doc.items.removeParts ?? []) {
      pushRemoval("part", row.id, row.evidence);
    }
  }

  // 6. combat
  if (doc.combat) {
    if (doc.combat.active !== undefined) {
      pushUpdate("combat", "scene", { active: doc.combat.active }, undefined, doc.combat.evidence);
    }
    for (const row of doc.combat.foes ?? []) {
      pushUpdate("foe", row.id, { state: row.state }, undefined, row.evidence);
    }
    for (const row of doc.combat.newFoes ?? []) {
      const { localId: lid, evidence: rowEv, ...rest } = row;
      pushCreate("foe", lid, rest, rowEv);
    }
  }

  // 7. society
  if (doc.society) {
    for (const row of doc.society.jobs ?? []) {
      const { id: targetId, paidDelta, evidence: rowEv, ...rest } = row;
      pushUpdate("job", targetId, rest, { paid: paidDelta }, rowEv);
    }
    for (const row of doc.society.newJobs ?? []) {
      const { localId: lid, evidence: rowEv, ...rest } = row;
      pushCreate("job", lid, rest, rowEv);
    }
    for (const row of doc.society.messages ?? []) {
      pushUpdate("message", row.id, { reply: row.reply }, undefined, row.evidence);
    }
    for (const row of doc.society.newMessages ?? []) {
      const { localId: lid, evidence: rowEv, ...rest } = row;
      pushCreate("message", lid, rest, rowEv);
    }
    for (const row of doc.society.factions ?? []) {
      const { id: targetId, evidence: rowEv, ...rest } = row;
      pushUpdate("faction", targetId, rest, undefined, rowEv);
    }
    for (const row of doc.society.quotes ?? []) {
      pushUpdate("quote", row.id, { status: row.status }, undefined, row.evidence);
    }
    if (doc.society.heat) {
      pushUpdate(
        "heat",
        "player",
        { stars: doc.society.heat.stars },
        undefined,
        doc.society.heat.evidence,
      );
    }
    if (doc.society.trauma) {
      const { balanceDueDelta, evidence: rowEv, ...rest } = doc.society.trauma;
      pushUpdate("trauma", "player", rest, { balanceDue: balanceDueDelta }, rowEv);
    }
    for (const row of doc.society.vehicles ?? []) {
      const { id: targetId, evidence: rowEv, ...rest } = row;
      pushUpdate("vehicle", targetId, rest, undefined, rowEv);
    }
    for (const row of doc.society.newVehicles ?? []) {
      const { localId: lid, evidence: rowEv, ...rest } = row;
      pushCreate("vehicle", lid, rest, rowEv);
    }
    for (const row of doc.society.removeVehicles ?? []) {
      pushRemoval("vehicle", row.id, row.evidence);
    }
    for (const row of doc.society.trips ?? []) {
      const { localId: lid, evidence: rowEv, ...rest } = row;
      pushCreate("trip", lid, rest, rowEv);
    }
    if (doc.society.character) {
      const { evidence: rowEv, ...rest } = doc.society.character;
      pushUpdate("character", "player", rest, undefined, rowEv);
    }
  }

  // 8. facts
  if (doc.facts) {
    for (const row of doc.facts.creates ?? []) {
      facts.push({ action: "create", localId: row.localId, value: row.value });
    }
    for (const row of doc.facts.updates ?? []) {
      facts.push({ action: "update", id: row.id, value: row.value });
    }
    for (const row of doc.facts.resolves ?? []) {
      facts.push({ action: "resolve", id: row.id, value: row.value });
    }
  }

  // 9. unresolved
  for (const row of doc.unresolved ?? []) {
    unresolved.push({
      kind: row.kind,
      ...(row.targetKind && row.targetId
        ? { target: { kind: row.targetKind, id: row.targetId } }
        : {}),
      reason: row.reason,
      ...(row.evidence ? { evidence: row.evidence } : {}),
    });
  }

  return {
    narrativeChanges: {
      updates,
      creates,
      removals,
      facts,
      unresolved,
    } as unknown as NarrativeChangeSet,
    ...(doc.choices !== undefined ? { choices: doc.choices } : {}),
    ...(doc.sceneMemory !== undefined ? { sceneMemory: doc.sceneMemory } : {}),
    ...(doc.summary !== undefined ? { summary: doc.summary } : {}),
    ...(doc.sceneEnd !== undefined ? { sceneEnd: doc.sceneEnd } : {}),
    ...(doc.clutch !== undefined ? { clutch: doc.clutch } : {}),
    ...(doc.pin !== undefined ? { pin: doc.pin } : {}),
    ...(doc.dropped !== undefined ? { dropped: doc.dropped } : {}),
  };
}

/** 规范化新分桶 Wire 对象中的弱模型常见写法（单条 evidence 字符串、数字消息 id、现金字符串等） */
export function normalizeBucketedWireInput(
  raw: JsonObject,
  cashAmountFn: (text: string) => number | undefined,
): JsonObject {
  const normEv = (row: unknown): unknown => {
    const obj = objectOf(row);
    if (!obj) return row;
    if (typeof obj.evidence === "string") return { ...obj, evidence: [obj.evidence] };
    return obj;
  };
  const normArr = (arr: unknown, mapItem: (item: unknown) => unknown = normEv): unknown => {
    if (arr === undefined || arr === null) return arr;
    const list = objectOf(arr) ? [arr] : Array.isArray(arr) ? arr : undefined;
    return list ? list.map(mapItem) : arr;
  };
  const next: JsonObject = { ...raw };

  const cash = objectOf(next.cash);
  if (cash) {
    const c: JsonObject = { ...(normEv(cash) as JsonObject) };
    if (typeof c.balance === "string") {
      const n = cashAmountFn(c.balance);
      if (n !== undefined) c.balance = n;
    }
    if (c.deltas !== undefined) {
      c.deltas = normArr(c.deltas, (entry) => {
        const e = objectOf(normEv(entry));
        if (!e) return entry;
        if (typeof e.delta === "string") {
          const n = cashAmountFn(e.delta);
          if (n !== undefined) return { ...e, delta: n };
        }
        return e;
      });
    }
    next.cash = c;
  }

  const society = objectOf(next.society);
  if (society) {
    const s: JsonObject = { ...society };
    if (s.messages !== undefined) {
      s.messages = normArr(s.messages, (entry) => {
        const e = objectOf(normEv(entry));
        if (!e) return entry;
        if (typeof e.id === "number" && Number.isSafeInteger(e.id) && e.id > 0) {
          return { ...e, id: String(e.id) };
        }
        return e;
      });
    }
    for (const k of [
      "jobs",
      "newJobs",
      "newMessages",
      "factions",
      "quotes",
      "vehicles",
      "newVehicles",
      "removeVehicles",
      "trips",
    ]) {
      if (s[k] !== undefined) s[k] = normArr(s[k]);
    }
    if (s.heat) s.heat = normEv(s.heat);
    if (s.trauma) s.trauma = normEv(s.trauma);
    if (s.character) s.character = normEv(s.character);
    next.society = s;
  }

  const world = objectOf(next.world);
  if (world) {
    const w: JsonObject = { ...(normEv(world) as JsonObject) };
    for (const k of ["newPlaces", "deadlines", "newDeadlines", "siteAlerts"]) {
      if (w[k] !== undefined) w[k] = normArr(w[k]);
    }
    next.world = w;
  }

  const people = objectOf(next.people);
  if (people) {
    const p: JsonObject = { ...people };
    for (const k of ["presence", "records", "profiles", "creates", "ties"]) {
      if (p[k] !== undefined) p[k] = normArr(p[k]);
    }
    next.people = p;
  }

  const body = objectOf(next.body);
  if (body) {
    const b: JsonObject = { ...body };
    if (b.health) b.health = normEv(b.health);
    for (const k of [
      "injuries",
      "newInjuries",
      "removeInjuries",
      "newSymptoms",
      "removeSymptoms",
      "cyberware",
    ]) {
      if (b[k] !== undefined) b[k] = normArr(b[k]);
    }
    next.body = b;
  }

  const items = objectOf(next.items);
  if (items) {
    const it: JsonObject = { ...items };
    if (it.equipment) it.equipment = normEv(it.equipment);
    for (const k of [
      "holdings",
      "removeHoldings",
      "itemUpdates",
      "newItems",
      "placements",
      "shopStock",
      "parts",
      "newParts",
      "removeParts",
    ]) {
      if (it[k] !== undefined) it[k] = normArr(it[k]);
    }
    next.items = it;
  }

  const combat = objectOf(next.combat);
  if (combat) {
    const cb: JsonObject = { ...(normEv(combat) as JsonObject) };
    for (const k of ["foes", "newFoes"]) {
      if (cb[k] !== undefined) cb[k] = normArr(cb[k]);
    }
    next.combat = cb;
  }

  if (next.unresolved !== undefined) {
    next.unresolved = normArr(next.unresolved);
  }

  return next;
}
