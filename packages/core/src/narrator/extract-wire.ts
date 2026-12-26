import { z } from "zod";
import { BodyPatchSchema } from "../schemas/body-rig";
import { DamageTierSchema } from "../shared/physical";
import { ConcernFateSchema } from "../systems/arcs/schema";
import { BdLayerSchema, BdModeSchema } from "../systems/braindance/schema";
import { ArchetypeSchema, FoeStateSchema, FoeTierSchema } from "../systems/combat/schema";
import { ArmSideSchema, BehaviorChipTermsSchema } from "../systems/cyberware/schema";
import { AttitudeSchema } from "../systems/factions/schema";
import { BreachGainSchema } from "../systems/hacking/schema";
import { BodyPartSchema, ConditionSchema, LimbSchema } from "../systems/health/schema";
import { BountyResolutionSchema, WarrantSeveritySchema } from "../systems/heat/schema";
import { NeuralSymptomSchema } from "../systems/humanity/schema";
import { ClothingSlotSchema, ItemDefSchema, ModSlotSchema } from "../systems/inventory/schema";
import { JobStatusSchema } from "../systems/jobs/schema";
import {
  MemoryAnchorFieldsSchema,
  MemoryAnchorResolutionSchema,
  MemoryEvidenceSchema,
  SceneMemoryUpdateSchema,
  SceneSummaryProposalSchema,
} from "../systems/memory/schema";
import { NemesisEndSchema, NemesisStyleSchema } from "../systems/nemesis/schema";
import { KnownSourceSchema, LedgerKindSchema, NpcCardSchema } from "../systems/npc/schema";
import { HomeTenureSchema } from "../systems/safehouse/schema";
import { ChipCategorySchema, ShardKindSchema } from "../systems/shards/schema";
import { TraumaTierSchema } from "../systems/trauma/schema";
import { TravelModeSchema, VehicleConditionSchema } from "../systems/travel/schema";
import { NewPlaceSchema } from "../systems/world/schema";
import { CashLinkSchema, type NarrativeChangeSet } from "./narrative-schema";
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
    .describe(
      "仅角色独有的专属选项填写，格式为 出身/过往/特长/负面经历/义体：具体名称（如 过往：荒坂前员工、义体：螳螂刀）；普通选项一律省略或填 null，不要填人物、事实或场景 ID",
    ),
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
    timeDelta: count.optional().describe("本轮实际经过的总分钟数，不填钟表时刻或绝对分钟"),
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
          alert: count.max(3).optional().describe("警戒度 0–3；仅更新增援或硬件损坏时可省略"),
          backupEtaMinutes: count.max(240).optional().describe("对方呼叫增援预计抵达分钟数"),
          backupCause: text.max(160).optional().describe("增援来源与响应者"),
          backupArrived: z.boolean().optional().describe("增援实际到场填 true"),
          cancelBackup: z.boolean().optional().describe("增援被阻止/取消填 true"),
          disableChrome: text.max(60).optional().describe("现场被瘫痪/烧毁的敌方义体或安保硬件"),
          repairChrome: text.max(60).optional().describe("现场已修好的硬件"),
          evidence,
        }),
      )
      .optional(),
  })
  .describe("时间、地点、新地点、期限与场地警戒；无变化省略");

const CashBucketSchema = z
  .strictObject({
    balance: count.optional().describe("定稿写明最终余额时填；同时有逐笔收支则只用于核对合计"),
    deltas: z
      .array(
        z.strictObject({
          id: localId.optional().describe("同额独立收支各用不同短名"),
          delta: amount.describe("实付写负数，实收写正数"),
          link: CashLinkSchema.optional().describe(
            "涉及登记商店实物买卖、委托收款、偿债、诊所手术、枪匠时必填",
          ),
          separate: z
            .boolean()
            .optional()
            .describe("仅有同额界面回执且定稿明确另有一笔新收支时为 true"),
          evidence,
        }),
      )
      .optional()
      .describe("本轮逐笔现金增减"),
    evidence,
  })
  .describe("玩家现金收支与余额；无变化省略");

function loadoutRefs(label: string, limit: number) {
  return z
    .array(id)
    .max(limit)
    .optional()
    .describe(
      `${label}：仅填目录或该人物已有的 id；磨损、旧化只写 look/outfit。仅定稿明确功能改装时写「模板id|定制名（定稿改装原文）」，模板须为已有目录型号，定制名与改装原文均须见于定稿。禁止无模板自编装备。不明或未发生变化时省略，确需同步但无法确认时报 unresolved(missing_context)；仅明确清空时写 []。`,
    );
}

const npcLoadout = {
  gear: loadoutRefs("随身武器、衣物和物品", 12),
  cyberware: loadoutRefs("已装义体", 14),
};

const PeopleBucketSchema = z
  .strictObject({
    presence: z
      .array(
        z.strictObject({
          id: person,
          met: met.optional(),
          location: location.optional(),
          lastKnownLocation: location.optional().describe("玩家最后确认看到此人的地点 id"),
          following: z.boolean().optional().describe("明确结伴同行/护送填 true，分开/留守填 false"),
          alive: z.boolean().optional().describe("确认死亡填 false"),
          condition: ConditionSchema.optional().describe("身体状态：up / down / dying / dead"),
          relation: text
            .max(120)
            .optional()
            .describe("与玩家关系的实质变化摘要（交情升温、翻脸、结盟、交易信任等）"),
          wearing: text.max(160).optional().describe("本轮明确换装或首次显露的新衣着"),
          doing: text.max(120).optional().describe("此人本轮最新去向、在忙的事或后续动向"),
          knownDoing: text.max(120).optional().describe("玩家实际获知的此人近况/去向"),
          contact: z
            .enum(["connected", "blocked"])
            .optional()
            .describe("互留联系方式写 connected，拉黑写 blocked"),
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
                nonCash: z.boolean().optional().describe("仅明确免除或非现金抵偿欠款时为 true"),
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
          role: role.optional().describe("具体鲜明的身份或行当"),
          look: text.max(260).optional().describe("2–3 个不易改变的外貌特征、疤痕、义眼或习惯动作"),
          voice: text.max(240).optional().describe("说话语速、腔调、口癖与语气特点"),
          samples: NpcCardSchema.shape.samples
            .removeDefault()
            .optional()
            .describe("1–3 句符合该人物口吻的示范台词（可摘录本轮原话）"),
          want: text.max(220).optional().describe("当下最迫切的诉求、利益或图谋"),
          limit: text.max(220).optional().describe("触及即翻脸的底线或逆鳞"),
          ...npcLoadout,
          evidence,
        }),
      )
      .optional()
      .describe(
        "未定型人物（「待补全」字段）首次照面一次补全定型，或已有非原作人物的装备/义体清单变动；无变化省略",
      ),
    creates: z
      .array(
        z.strictObject({
          localId,
          ...newNpcMeta.shape,
          name: text.max(20).describe("人物姓名或可区分称呼"),
          role: role
            .optional()
            .describe(
              "具体鲜明的身份或行当（如 沃森黑市枪匠、虎爪帮看场），当面出场时须据正文填实",
            ),
          look: text
            .max(260)
            .optional()
            .describe(
              "2–3 个不变体貌特征（相貌、疤痕、纹身、外露义体、体态），当面出场时须据正文填实",
            ),
          voice: text
            .max(240)
            .optional()
            .describe("说话语速、腔调、口癖与情绪特征，有对话或当面互动时尽量填实"),
          samples: NpcCardSchema.shape.samples
            .removeDefault()
            .optional()
            .describe("1–3 句示范台词（可直接摘录或提炼本轮正文原话）"),
          want: text
            .max(220)
            .optional()
            .describe("当下诉求或图谋（具体到人/钱/规矩），重要/有实质互动人物尽量补全"),
          limit: text
            .max(220)
            .optional()
            .describe("一碰就翻脸的底线或逆鳞，重要/有实质互动人物尽量补全"),
          ...npcLoadout,
          faction: id
            .optional()
            .describe("所属势力 id（对照【夜之城基础目录】势力表填写，独立无势力写 none）"),
          portraitId: id
            .optional()
            .describe(
              "成年真人对照【NPC 可用肖像目录】挑最贴合相貌的 portraitId；非真人/未成年省略",
            ),
          met: met.optional(),
          location: location.optional(),
          existingCard: id
            .optional()
            .describe("命中【内置人物名录】标有(街坊)的预置人物时填写其原 id，严禁另建新卡"),
          evidence,
        }),
      )
      .optional()
      .describe(
        "本轮新建人物。当面出场或有实质互动的新人物须立丰满：据正文尽量补齐 pronoun、role、faction、look、outfit、voice、samples、want、limit、portraitId 及贴合身份的 gear/cyberware，切勿只填名字生成空壳卡；仅听闻未照面时才省略外貌与穿着",
      ),
    ties: z
      .array(
        z.strictObject({
          localId,
          a: person,
          b: person,
          aToB: text.max(120).describe("a 对 b 的真实关系或态度"),
          bToA: text.max(120).describe("b 对 a 的真实关系或态度"),
          open: z.boolean().optional().describe("是否为公开关系（不等于玩家已自动知情）"),
          aPlayerKnown: z
            .boolean()
            .optional()
            .describe("本轮正文实际向玩家揭露了 a→b 关系时必写 true（并附正文原句 evidence）"),
          bPlayerKnown: z
            .boolean()
            .optional()
            .describe("本轮正文实际向玩家揭露了 b→a 关系时必写 true（并附正文原句 evidence）"),
          evidence,
        }),
      )
      .optional()
      .describe(
        "本轮新增或向玩家揭露的人物间关系；只要正文让玩家亲眼看到或听说了某方向关系，务必把对应 aPlayerKnown/bPlayerKnown 设为 true 并摘录原句",
      ),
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
          tier: DamageTierSchema.describe("按正文伤势选择擦伤、重伤或致命伤"),
          part: BodyPartSchema.optional().describe("按正文伤处填写受伤部位"),
          cause: text.max(240).describe("具体致伤原因与伤情描述"),
          treated: z.boolean().optional().describe("本轮已当场包扎/急救则写 true"),
          healsAt: amount.optional().describe("仅正文明确恢复时刻时填写绝对分钟"),
          evidence,
        }),
      )
      .optional()
      .describe("本轮新增伤势（玩家或 NPC 受伤时务必据正文填齐 tier、part 与 cause）"),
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
    bodyPatches: z
      .array(
        z.strictObject({
          patch: BodyPatchSchema.describe(
            "仅玩家的挂点工况增量。战损用 damagePart，按实例逐件写 instanceId 或唯一的 modelId + nodeId；仅解剖节点本身受损才单写 nodeId。主驱成功发动只写一次 boosted:true，由系统结算冷却和反噬，不重复写症状。",
          ),
          evidence: evidence
            .unwrap()
            .min(1)
            .describe("含受影响主体、对应部件及实际结果的定稿原句；左右侧不可混用"),
        }),
      )
      .optional()
      .describe("仅在定稿明确发生义体战损分级、局部过热/降温、断肢、暗伤暴露或战地强启时填写"),
    psychosis: z
      .strictObject({
        action: z
          .enum(["episode", "blackoutStart", "blackoutEnd", "suppressant", "lostControl"])
          .describe("神经发作/记忆断片起止/服用压制剂/短暂失控"),
        note: text.max(160).optional(),
        durationMinutes: count.min(30).max(1440).optional().describe("压制剂药效分钟数（默认360）"),
        evidence,
      })
      .optional(),
    rest: z
      .strictObject({
        rested: z.boolean().optional().describe("完成充分睡眠/休整写 true"),
        blackLace: z.boolean().optional().describe("本轮吸食/注射黑蕾丝写 true"),
        caffeine: z.boolean().optional().describe("本轮饮用咖啡/提神剂写 true"),
        evidence,
      })
      .optional(),
  })
  .describe("伤势、神经症状、赛博精神病、休整用药与玩家义体状态；无变化省略");

const newItemsDoc =
  "仅限定稿明确新增、有原名引文的独立 misc 剧情道具。量产物品沿用目录 id，已有实物转手用 itemUpdates.holder；未知装备或义体不得冒充道具，确需同步时报 unresolved(missing_context)。";
const PlotItemSchema = z.strictObject({
  localId,
  definition: z.strictObject({
    name: text.describe("定稿中的道具原名，逐字照录"),
    kind: z.literal("misc"),
    ability: text
      .optional()
      .describe("逐字摘录实物特征、用途或线索，并附对应 evidence；没有则省略"),
    art: id.optional().describe("对照【物品配图目录】选择图标 id，无合适图填 notify.inventory"),
    price: count.optional().describe("定稿明确的估值或成交价（欧元）"),
    charges: count.positive().optional().describe("定稿明确的可用次数"),
  }),
  origin: text.max(240).optional().describe("物品来历（从谁处获得、何处搜得或制作来源）"),
  holder,
  location: location.optional().describe("物件当前所在地点 id"),
  remaining: count.optional().describe("当前剩余次数/用量"),
  evidence: evidence.unwrap().min(1).describe("至少一条包含道具原名的定稿原句"),
});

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
          ability: text
            .optional()
            .describe("仅逐字摘录定稿明确改变的实物特征或用途，附对应 evidence"),
          evidence,
        }),
      )
      .optional(),
    newItems: z.array(PlotItemSchema).optional().describe(newItemsDoc),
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
    supplyUses: z
      .array(
        z.strictObject({
          slot: z.enum(["healing", "grenade"]),
          item: id.optional().describe("若从背包拆用指定治疗品或手雷而非当前快捷栏，填其 id"),
          uses: z.number().int().min(1).max(5).optional().describe("消耗次数，默认 1"),
          evidence,
        }),
      )
      .optional()
      .describe("按次消耗治疗品或手雷（自动拆封扣次，不另扣 holdings 整盒数量）"),
    consumptions: z
      .array(
        z.strictObject({
          item: id.describe("消耗品或现场急救品 id"),
          count: z.number().int().min(1).max(5).optional().describe("消耗份数，默认 1"),
          targetNpc: person.optional().describe("替在场同伴包扎急救时填对方 id"),
          evidence,
        }),
      )
      .optional()
      .describe("饮用/食用/注射常规消耗品或使用现场急救包（自动扣减并触发效果，不另扣 holdings）"),
    weaponMods: z
      .array(
        z.strictObject({
          action: z.enum(["attach", "detach"]),
          weapon: id.describe("随身武器 id"),
          mod: id.describe("常规改装件 id"),
          evidence,
        }),
      )
      .optional()
      .describe("随身自行装卸未锁定武器改装件（不另扣 holdings）"),
    gunsmith: z
      .array(
        z.strictObject({
          shop: id.describe("提供枪匠工坊服务的商店 id"),
          action: z.enum(["install", "detach", "convert"]),
          weapon: id.describe("随身武器 id"),
          mod: id.optional().describe("install/detach 改装件 id"),
          slot: ModSlotSchema.optional().describe("detach 或 precision-lock 指定的槽位"),
          source: z.enum(["shelf", "backpack"]).optional().describe("install 配件来源，默认 shelf"),
          replace: id.optional().describe("替换同槽位旧件 id"),
          lock: z.boolean().optional().describe("是否精工固锁"),
          conversion: z.enum(["smart-link", "precision-lock"]).optional(),
          evidence,
        }),
      )
      .optional()
      .describe("枪匠工坊定制改装服务（自动物化武器并扣货架，实付金额仍记在 cash.deltas）"),
    merchantOps: z
      .array(
        z.strictObject({
          kind: z.enum(["business", "order"]).describe("business 开关店/换人，order 玩家订货/取消"),
          shop: id.describe("商店 id"),
          action: z.enum(["open", "close", "staff", "place", "cancel"]),
          orderId: id.optional().describe("订货单 id（order 必填）"),
          item: id.optional().describe("订购商品 id（order place 必填）"),
          quantity: z.number().int().min(1).max(50).optional().describe("订购数量"),
          keeperNpc: person.optional().describe("接替店主的人物 id"),
          serviceNpcs: z.array(person).max(12).optional().describe("代班店员 id 列表"),
          reason: text.max(240).optional().describe("营业变更原因"),
          sourceEvent: id.optional().describe("关联的城市事件 id"),
          evidence,
        }),
      )
      .optional()
      .describe("商店停业/恢复、人员接替或店方同意的玩家订货/取消"),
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
          name: text.describe("对手名称或外号"),
          npc: person.optional().describe("若对手对应已有或本轮新建 NPC，务必填其 id 或 new:短名"),
          archetype: ArchetypeSchema.optional().describe(
            `战斗定位（${ArchetypeSchema.options.join(" / ")}），按正文表现填写`,
          ),
          tier: FoeTierSchema.optional().describe(
            `威胁档次（${FoeTierSchema.options.join(" / ")}），按正文实力填写`,
          ),
          state: FoeStateSchema.optional().describe("当前战态（up / down / dead / fled）"),
          evidence,
        }),
      )
      .optional()
      .describe("本轮新进入交火的对手（务必补全 npc 关联、archetype、tier 与当前 state）"),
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
          title: text.describe("简明有力的委托标题"),
          client: text.describe("雇主或发包方名称"),
          fixer: person.optional().describe("派单中间人 id（若有中间人牵线务必填写）"),
          asker: person.optional().describe("直接委托人人物 id（非中间人私活时填写）"),
          risk: count.min(1).max(5).optional().describe("风险等级 1–5（按任务危险度评估）"),
          conflict: text.optional().describe("核心难点、阻力或潜在隐患"),
          status: JobStatusSchema.optional().describe(
            "仅口头开价/派单写 offered，已答应接下写 active",
          ),
          reward: count.optional().describe("约定报酬金额（欧元）"),
          paid: count.optional().describe("已实收定金/预付款（欧元）"),
          paymentTotal: count.optional().describe("约定总价（含定金与尾款）"),
          due: amount.optional().describe("明确截止时间（绝对游戏分钟）"),
          location: location.optional().describe("任务目标地点 id 或 new:短名"),
          summary: text.optional().describe("委托目标、要求与条件摘要（务必据正文填实）"),
          note: text.optional().describe("补充备注或特殊约定"),
          evidence,
        }),
      )
      .optional()
      .describe(
        "本轮新派发或接下的委托（务必据正文填齐 status、fixer/asker、location、reward、risk、conflict 与 summary）",
      ),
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
          sender: z
            .enum(["npc", "player"])
            .optional()
            .describe("对方发来填 npc（默认），玩家主动发信填 player"),
          text: text.max(300).describe("消息正文内容"),
          job: id.optional().describe("若本条消息附带派单，填委托 id 或 new:短名"),
          evidence,
        }),
      )
      .optional(),
    factions: z
      .array(
        z.strictObject({
          id: id.describe("势力 id"),
          attitude: AttitudeSchema.optional().describe("更新后的势力态度"),
          reason: text.optional().describe("导致势力态度或成员状态改变的具体原因"),
          membershipAction: z
            .enum(["join", "rank", "leave", "strike", "clearStrike"])
            .optional()
            .describe("正式入帮/升迁头衔/退帮/记违纪/销违纪"),
          rank: text.max(40).optional().describe("入帮或变更后的头衔"),
          sponsor: person.optional().describe("引荐人或靠山人物 id"),
          betrayal: z.boolean().optional().describe("leave 时是否属背叛叛帮"),
          evidence,
        }),
      )
      .optional(),
    heat: z
      .strictObject({
        stars: z.number().min(0).max(5).multipleOf(0.5).optional(),
        newWarrant: z
          .strictObject({
            severity: WarrantSeveritySchema,
            reason: text.max(160),
            district: text.max(40).optional(),
            identified: z.boolean().optional(),
          })
          .optional()
          .describe("警方立案留下的新通缉案底"),
        clearWarrantId: id.optional().describe("销案的通缉令 id"),
        clearWarrantHow: text.max(80).optional(),
        newBounty: z
          .strictObject({
            reward: count,
            reason: text.max(160),
            hunter: person.optional(),
          })
          .optional()
          .describe("新增悬赏"),
        resolveBountyId: id.optional().describe("了结的悬赏 id"),
        resolveBountyHow: BountyResolutionSchema.optional(),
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
          model: id.describe("对照【夜之城基础目录】车型表填写车型 id（如 thorton-galena）"),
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
          cost: count.describe(
            "已完成行程的实际车费，按先后连续列全行程；world 写终点与总耗时，车费由 cash 独立扣款",
          ),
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
    sidegigs: z
      .array(
        z.strictObject({
          id: id.describe("拳赛或赛车赛事 id"),
          action: z.enum(["enter", "win", "lose", "quit"]),
          vehicle: id.optional().describe("赛车参赛车辆 id"),
          evidence,
        }),
      )
      .optional()
      .describe("拳赛/赛车报名与胜负（资金扣付仍走 cash）"),
    ncpd: z
      .array(
        z.strictObject({
          id: id.describe("警情 id"),
          action: z.enum(["clear", "drop"]),
          reason: text.max(120).optional(),
          evidence,
        }),
      )
      .optional()
      .describe("现场摆平或放弃的 NCPD 警情"),
    arcs: z
      .array(
        z.strictObject({
          npc: person.describe("原作人物 id"),
          concern: id.describe("心事 id"),
          action: z.enum(["start", "tell", "join", "decline", "note", "resolve", "hear"]),
          text: text.max(160).optional(),
          fate: ConcernFateSchema.optional(),
          evidence,
        }),
      )
      .optional()
      .describe("人物个人心事进展与结局"),
    nemeses: z
      .array(
        z.strictObject({
          npc: person.describe("宿敌人物 id"),
          action: z.enum(["rise", "prep", "reveal", "end"]),
          how: text.max(80).optional(),
          against: NemesisStyleSchema.optional(),
          prep: text.max(60).optional(),
          end: NemesisEndSchema.optional(),
          text: text.max(120).optional(),
          evidence,
        }),
      )
      .optional()
      .describe("宿敌结仇、反制准备、情报揭露与了结"),
    homes: z
      .array(
        z.strictObject({
          id: id.describe("住所 id（公寓目录 id 或新住所短名）"),
          action: z.enum(["acquire", "lose", "payRent"]),
          name: text.max(40).optional(),
          location: location.optional(),
          tenure: HomeTenureSchema.optional(),
          rentAmount: count.optional(),
          rentPaidUntil: amount.optional(),
          evidence,
        }),
      )
      .optional()
      .describe("正文购置/租住/退租安全屋或缴清房租"),
  })
  .describe(
    "委托、消息、势力、通缉悬赏、创伤、载具行程、闪回、赛事、NCPD、心事、宿敌与住处；无变化省略",
  );

const NetspaceBucketSchema = z
  .strictObject({
    hacking: z
      .strictObject({
        breaches: z
          .array(
            z.strictObject({
              network: text.max(40),
              via: text.max(40).optional(),
              gains: z.array(BreachGainSchema).min(1).max(5),
            }),
          )
          .optional()
          .describe("本轮入侵协议拿下的子网与权限"),
        footholds: z
          .array(
            z.strictObject({
              target: text.max(40),
              npc: person.optional(),
              via: text.max(40).optional(),
            }),
          )
          .optional()
          .describe("本轮捅穿个人黑冰建立立足点的目标"),
        effects: z
          .array(
            z.strictObject({
              program: text.max(40),
              label: text.max(40).optional(),
              target: text.max(40),
              npc: person.optional(),
              effect: text.max(140),
            }),
          )
          .optional()
          .describe("本轮生效的快速破解状态"),
        heatDelta: z
          .number()
          .int()
          .min(-6)
          .max(6)
          .optional()
          .describe("接入仓热负荷变化（0–6 刻度）"),
        dive: z
          .strictObject({
            action: z.enum(["start", "deeper", "surface"]),
            chair: text.max(40).optional(),
            guard: text.max(40).optional(),
            note: text.max(120).optional(),
          })
          .optional()
          .describe("潜网开始、深入或退出"),
        traceAlert: z
          .strictObject({
            active: z.boolean(),
            target: text.max(40).optional(),
            exposed: z.boolean().optional(),
          })
          .optional()
          .describe("敌方反追踪警报起止与暴露"),
        acquirePrograms: z.array(id).max(6).optional().describe("本轮新获得的快速破解程序 id"),
        evidence,
      })
      .optional()
      .describe("电子战骇入、入侵协议、潜网与热负荷"),
    shards: z
      .strictObject({
        reads: z
          .array(
            z.strictObject({
              contentId: id,
              partId: id,
              carrier: id.optional(),
              category: ChipCategorySchema.optional(),
              kind: ShardKindSchema.optional(),
              title: text.max(80),
              from: text.max(120).optional(),
              text: text.max(4000),
              related: z.array(id).max(10).optional(),
            }),
          )
          .optional()
          .describe("角色实际读到的芯片/邮件/日记/录音正文"),
        carriers: z
          .array(
            z.strictObject({
              carrier: id,
              action: z.enum(["inspect", "decrypt", "cleanse", "drain", "equip", "unequip"]),
              parts: z.array(id).max(20).optional(),
            }),
          )
          .optional()
          .describe("实体芯片查毒、破译、清毒、提空欧元或插拔神经槽"),
        evidence,
      })
      .optional()
      .describe("芯片资料阅读与神经槽/加密芯片操作"),
    braindance: z
      .strictObject({
        action: z.enum(["play", "progress", "scan", "pause", "exit", "finish", "record"]),
        work: id.optional(),
        title: text.max(80).optional(),
        mode: BdModeSchema.optional(),
        passage: id.optional(),
        passageText: text.max(4000).optional(),
        layer: BdLayerSchema.optional(),
        finding: text.max(600).optional().describe("编辑模式扫描发现的线索内容"),
        detail: id.optional(),
        venue: id.optional(),
        carrier: id.optional(),
        device: id.optional(),
        evidence,
      })
      .optional()
      .describe("超梦播放、推进、三层扫描线索、停退或录制"),
  })
  .describe("电子战骇入、芯片资料与超梦体验；无变化省略");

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

const buckets = z.strictObject({
  world: WorldBucketSchema.optional(),
  cash: CashBucketSchema.optional(),
  people: PeopleBucketSchema.optional(),
  body: BodyBucketSchema.optional(),
  items: ItemsBucketSchema.optional(),
  combat: CombatBucketSchema.optional(),
  society: SocietyBucketSchema.optional(),
  netspace: NetspaceBucketSchema.optional(),
  facts: FactsBucketSchema.optional(),
});

export const ExtractDomainSchema = buckets.keyof();
export type ExtractDomain = z.infer<typeof ExtractDomainSchema>;

/** 与写入操作分开：由抽取模型按定稿判断事实，只供核对，不直接改背包。 */
export const ItemFlowsSchema = z
  .array(
    z.strictObject({
      id: id.describe("与 items 同 id，新物件用 new:短名"),
      delta: amount.describe("净增正、净减负；仅复核撤回误报填 0"),
      evidence: evidence.unwrap().min(1).describe("转手旁白原句，指代时补引物名"),
      shop: id.optional().describe("登记商店实物买卖的商店 id，与 cash.link 对照"),
      lootFrom: id
        .optional()
        .describe("拾取战利品填 groundLoot.from 或倒地对手 id；同地同款另有来源填 other"),
      receipt: z.boolean().optional().describe("仅回显界面已得物品填 true，不再入账"),
    }),
  )
  .describe("玩家实物转手按 id 合并净量，界面回执另列；无则 []");
export type ItemFlow = z.infer<typeof ItemFlowsSchema>[number];

/** 交接单是主模型独立提供的查漏表，不是入账凭证。 */
export const LedgerReviewSchema = z.array(
  z.strictObject({
    line: count.min(1).describe("交接单行号，从 1 开始"),
    domain: z
      .enum([...ExtractDomainSchema.options, "skip"])
      .describe("实际记账域；无需写入、与正文不符或界面已结算选 skip"),
    targetId: id
      .optional()
      .describe("人物、物品等对应对象 id（新建用 new:短名），可唯一定位时复用其凭据"),
    sourceKey: text
      .max(24)
      .optional()
      .describe("仅复核时选只读原账的 key，直接引用该笔，无须重抄引文"),
    quote: text
      .max(600)
      .optional()
      .describe("现金、时钟等全局状态、无对象 id 或同一对象多笔时，复制对应账目的一条定稿引文"),
    reason: text.max(200).optional().describe("skip 必须具体说明原因"),
  }),
);
export const RevisionSchema = z.strictObject({
  replace: z.array(text.max(24)).max(8).describe("仅列本次要撤销或替换的原行键；只补漏填 []"),
  reason: text.max(300).describe("依据完整上下文说明错因或为何未发生"),
  evidence: evidence.unwrap().min(1).describe("判断依据的定稿逐字原句"),
});
const common = {
  ledgerReview: LedgerReviewSchema.optional(),
  revision: RevisionSchema.optional(),
  itemFlows: ItemFlowsSchema.optional(),
  uncovered: z
    .array(
      z.strictObject({
        domain: ExtractDomainSchema,
        evidence: evidence.unwrap().min(1).describe("定稿中的连续原句，补查时逐项核对"),
        reason: text.max(300).optional(),
      }),
    )
    .optional()
    .describe("已发生但当前协议缺字段的变化，按域逐项报告；不能以省略或 dropped 代替"),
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
};

// 仅本地解码放宽误报的目录物品，交给 bindExistingEquipment 按原型号转绑；
// 不把这些字段开放给 scopedExtractWire，也不在解码时丢失类别或伪装成 misc。
const ReportedItemSchema = PlotItemSchema.extend({
  definition: PlotItemSchema.shape.definition.extend({
    kind: itemDef.kind.optional().describe("新建剧情道具只填 misc"),
    clothingSlot: ClothingSlotSchema.optional(),
    healPercent: count.min(1).max(100).optional(),
    category: itemDef.category,
    weaponType: itemDef.weaponType,
  }),
  evidence,
});

/** 完整本地校验器。非约束端主动报告的意外变化同样须通过校验，不能按路由丢字段。 */
export const ExtractWireDocSchema = z.strictObject({
  ...buckets.shape,
  // 绝对时刻仅供本地核对非约束回复；完整和精简的发送协议都只开放经过分钟。
  world: WorldBucketSchema.extend({ time: amount.optional() }).optional(),
  items: ItemsBucketSchema.extend({
    newItems: z.array(ReportedItemSchema).optional().describe(newItemsDoc),
  }).optional(),
  ...common,
});
export type ExtractWireDoc = z.infer<typeof ExtractWireDocSchema>;

/** OpenAI strict 等需要全字段 required+nullable 端点的封闭 Wire 契约 */
export const extractWireContract = wireCodec(jsonSchema(ExtractWireDocSchema));

export type ExtractSelection = {
  [K in ExtractDomain]?: true | readonly (keyof NonNullable<z.infer<typeof buckets>[K]> & string)[];
};

interface ScopedWire {
  readonly sparseSchema: z.ZodType;
  readonly contract: typeof extractWireContract;
}

// 键仅由有限的协议字段组成，不含输入、实体或存档数据。复用严格/稀疏协议及其下游编译结果。
const scopedWires = new Map<string, ScopedWire>();

export function scopedExtractWire(
  selection: ExtractSelection,
  ledger = false,
  revision: boolean | "ledger" = false,
): ScopedWire {
  const key = JSON.stringify([selection, ledger, revision]);
  const cached = scopedWires.get(key);
  if (cached) return cached;
  const fields: Record<string, z.ZodType> = {};
  for (const name of ExtractDomainSchema.options) {
    const selected = selection[name];
    if (!selected) continue;
    const bucket = buckets.shape[name];
    if (selected === true) fields[name] = bucket;
    else if (selected.length) {
      const shape: Record<string, z.ZodType> = bucket.unwrap().shape;
      fields[name] = z
        .strictObject(
          Object.fromEntries(
            Object.entries(shape).filter(([field]) => selected.some((key) => key === field)),
          ),
        )
        .optional();
    }
  }
  // 在线请求总要模型明确核对（无则 []）；内部断点和局部修复不凭空补一份空清单。
  const { ledgerReview: _ledger, revision: _revision, ...metadata } = common;
  const sparseSchema = z.strictObject({
    ...fields,
    ...(revision === "ledger" ? { unresolved: metadata.unresolved } : metadata),
    itemFlows: ItemFlowsSchema,
    ...(ledger
      ? {
          ledgerReview:
            revision === "ledger"
              ? LedgerReviewSchema
              : z.array(LedgerReviewSchema.element.omit({ sourceKey: true })),
        }
      : {}),
    ...(revision ? { revision: RevisionSchema } : {}),
  });
  const wire = { sparseSchema, contract: wireCodec(jsonSchema(sparseSchema)) };
  if (scopedWires.size >= 32) scopedWires.delete(scopedWires.keys().next().value as string);
  scopedWires.set(key, wire);
  return wire;
}

/** 判断原始 JSON 是否采用按域分桶的新版 Wire 格式（而非旧版 narrativeChanges 包装） */
export function isBucketedExtractWire(input: JsonObject): boolean {
  // 真正空的稀疏对象与全 null 的严格协议等价，仍须进入定稿反查。空回复和未知键不是空账。
  if (!Object.keys(input).length) return true;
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
  // 稀疏端可只返回 pin、clutch 等元信息；与严格端的其余字段补 null 等价。
  return Object.keys(input).some((key) => Object.hasOwn(ExtractWireDocSchema.shape, key));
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
  itemFlows?: ItemFlow[];
  ledgerReview?: z.infer<typeof LedgerReviewSchema>;
  revision?: z.infer<typeof RevisionSchema>;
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
    cash?: { link?: z.infer<typeof CashLinkSchema> | undefined; separate?: boolean | undefined },
  ) => {
    const set = setObj ? nonEmpty(setObj) : undefined;
    const delta = deltaObj ? nonEmpty(deltaObj) : undefined;
    if (!set && !delta) return;
    updates.push({
      target: { kind, id: targetId },
      ...(set ? { set } : {}),
      ...(delta ? { delta } : {}),
      ...(rowId ? { id: rowId } : {}),
      ...(cash?.link ? { link: cash.link } : {}),
      ...(cash?.separate ? { separate: true } : {}),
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
      const { location: siteLoc, evidence: rowEv, ...rest } = row;
      pushUpdate("site", siteLoc, rest, undefined, rowEv);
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
        row,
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
    for (const row of doc.body.bodyPatches ?? []) {
      const p = row.patch;
      const targetId =
        ("instanceId" in p && p.instanceId) ||
        ("modelId" in p && p.modelId) ||
        ("nodeId" in p && p.nodeId) ||
        "bodyrig";
      pushUpdate("cyberware", targetId, { bodyPatch: p }, undefined, row.evidence);
    }
    if (doc.body.psychosis) {
      const { evidence: rowEv, ...rest } = doc.body.psychosis;
      pushUpdate("psychosis", "player", rest, undefined, rowEv);
    }
    if (doc.body.rest) {
      const { evidence: rowEv, ...rest } = doc.body.rest;
      pushUpdate("rest", "player", rest, undefined, rowEv);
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
    if (
      doc.items.equipment ||
      doc.items.supplyUses?.length ||
      doc.items.consumptions?.length ||
      doc.items.weaponMods?.length ||
      doc.items.gunsmith?.length ||
      doc.items.merchantOps?.length
    ) {
      const ev = [
        ...(doc.items.equipment?.evidence ?? []),
        ...(doc.items.supplyUses ?? []).flatMap((r) => r.evidence ?? []),
        ...(doc.items.consumptions ?? []).flatMap((r) => r.evidence ?? []),
        ...(doc.items.weaponMods ?? []).flatMap((r) => r.evidence ?? []),
        ...(doc.items.gunsmith ?? []).flatMap((r) => r.evidence ?? []),
        ...(doc.items.merchantOps ?? []).flatMap((r) => r.evidence ?? []),
      ];
      const { evidence: _eqEv, ...eqRest } = doc.items.equipment ?? {};
      const stripEv = <T extends { evidence?: string[] | undefined }>(rows?: readonly T[]) =>
        rows?.length ? rows.map(({ evidence: _e, ...rest }) => rest) : undefined;
      pushUpdate(
        "equipment",
        "player",
        {
          ...eqRest,
          supplyUses: stripEv(doc.items.supplyUses),
          consumptions: stripEv(doc.items.consumptions),
          weaponMods: stripEv(doc.items.weaponMods),
          gunsmith: stripEv(doc.items.gunsmith),
          merchantOps: stripEv(doc.items.merchantOps),
        },
        undefined,
        ev.length ? ev : undefined,
      );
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
    if (doc.society.heat) {
      const { evidence: rowEv, ...rest } = doc.society.heat;
      pushUpdate("heat", "player", rest, undefined, rowEv);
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
    for (const row of doc.society.sidegigs ?? []) {
      const { id: targetId, evidence: rowEv, ...rest } = row;
      pushUpdate("sidegig", targetId, rest, undefined, rowEv);
    }
    for (const row of doc.society.ncpd ?? []) {
      const { id: targetId, evidence: rowEv, ...rest } = row;
      pushUpdate("ncpd", targetId, rest, undefined, rowEv);
    }
    for (const row of doc.society.arcs ?? []) {
      const { npc: targetId, evidence: rowEv, ...rest } = row;
      pushUpdate("arc", targetId, rest, undefined, rowEv);
    }
    for (const row of doc.society.nemeses ?? []) {
      const { npc: targetId, evidence: rowEv, ...rest } = row;
      pushUpdate("nemesis", targetId, rest, undefined, rowEv);
    }
    for (const row of doc.society.homes ?? []) {
      const { id: targetId, evidence: rowEv, ...rest } = row;
      pushUpdate("home", targetId, rest, undefined, rowEv);
    }
  }

  // 7.5 netspace
  if (doc.netspace) {
    if (doc.netspace.hacking) {
      const { evidence: rowEv, ...rest } = doc.netspace.hacking;
      pushUpdate("hacking", "player", rest, undefined, rowEv);
    }
    if (doc.netspace.shards) {
      const { evidence: rowEv, ...rest } = doc.netspace.shards;
      pushUpdate("shards", "player", rest, undefined, rowEv);
    }
    if (doc.netspace.braindance) {
      const { evidence: rowEv, ...rest } = doc.netspace.braindance;
      pushUpdate("braindance", "player", rest, undefined, rowEv);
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

  // 用既有待补查项随断点保存，不给尚未覆盖的变化任何直接写入权限。
  for (const row of doc.uncovered ?? []) {
    unresolved.push({
      kind: "missing_context",
      target: { kind: "uncovered", id: row.domain },
      reason: row.reason ?? `缺少 ${row.domain} 域的变化字段`,
      evidence: row.evidence,
    });
  }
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
    ...(doc.ledgerReview ? { ledgerReview: doc.ledgerReview } : {}),
    ...(doc.revision ? { revision: doc.revision } : {}),
    ...(doc.itemFlows !== undefined ? { itemFlows: doc.itemFlows } : {}),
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
  if (next.itemFlows !== undefined) next.itemFlows = normArr(next.itemFlows);
  if (next.ledgerReview !== undefined) next.ledgerReview = normArr(next.ledgerReview, (row) => row);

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
      "vehicles",
      "newVehicles",
      "removeVehicles",
      "trips",
      "sidegigs",
      "ncpd",
      "arcs",
      "nemeses",
      "homes",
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
    if (b.psychosis) b.psychosis = normEv(b.psychosis);
    if (b.rest) b.rest = normEv(b.rest);
    for (const k of [
      "injuries",
      "newInjuries",
      "removeInjuries",
      "newSymptoms",
      "removeSymptoms",
      "cyberware",
      "bodyPatches",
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
      "supplyUses",
      "consumptions",
      "weaponMods",
      "gunsmith",
      "merchantOps",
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

  const netspace = objectOf(next.netspace);
  if (netspace) {
    const ns: JsonObject = { ...netspace };
    if (ns.hacking) {
      const h = objectOf(normEv(ns.hacking));
      if (h) {
        for (const k of ["breaches", "footholds", "effects"]) {
          if (h[k] !== undefined) h[k] = normArr(h[k], (x) => x);
        }
        ns.hacking = h;
      }
    }
    if (ns.shards) {
      const sh = objectOf(normEv(ns.shards));
      if (sh) {
        for (const k of ["reads", "carriers"]) {
          if (sh[k] !== undefined) sh[k] = normArr(sh[k], (x) => x);
        }
        ns.shards = sh;
      }
    }
    if (ns.braindance) ns.braindance = normEv(ns.braindance);
    next.netspace = ns;
  }

  if (next.uncovered !== undefined) next.uncovered = normArr(next.uncovered);
  if (next.unresolved !== undefined) {
    next.unresolved = normArr(next.unresolved);
  }

  return next;
}
