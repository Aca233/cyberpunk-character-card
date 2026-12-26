import { z } from "zod";
import { BodyRigSchema, ChassisTypeSchema, NetworkModeSchema } from "../../schemas/body-rig";
import { NpcPortraitIdSchema } from "../../shared/npc-portraits";
import { DamageTierSchema } from "../../shared/physical";
import {
  BehaviorChipStateSchema,
  BehaviorChipTermsSchema,
  CyberwareDefSchema,
} from "../cyberware/schema";
import { BodyPartSchema, ConditionSchema, InjurySchema } from "../health/schema";
import { NeuralSymptomSchema } from "../humanity/schema";
import { ItemDefSchema } from "../inventory/schema";

/** 人物卡上「不属于任何势力」的写法，档案里显示「无」（用户 2026-10-31："没有就填无"） */
export const NO_FACTION = "none";
export const NO_FACTION_LABEL = "无";

/** 夜之城世界角色 7 大圈层分类：贯穿人物库、捏人旧识选择器与局内「人物」页 */
export const NPC_CIRCLES = [
  "fixers",
  "merc",
  "gang",
  "nomad",
  "corpo",
  "service",
  "celeb",
] as const;
export const NpcCircleSchema = z.enum(NPC_CIRCLES);
export type NpcCircle = z.infer<typeof NpcCircleSchema>;

export const NPC_CIRCLE_LABELS: Readonly<Record<NpcCircle, string>> = {
  fixers: "城区中间人",
  merc: "来生与佣兵",
  gang: "帮派与地下场子",
  nomad: "恶土流浪者",
  corpo: "巨企、政要与情报",
  service: "义体医生与店主",
  celeb: "名流与都市传奇",
};

const GANG_FACTIONS = new Set([
  "maelstrom",
  "tyger-claws",
  "valentinos",
  "sixth-street",
  "animals",
  "voodoo-boys",
  "mox",
  "scavengers",
  "wraiths",
]);

const CORPO_FACTIONS = new Set([
  "arasaka",
  "militech",
  "kang-tao",
  "biotechnica",
  "netwatch",
  "trauma-team",
  "ncpd",
  "maxtac",
  "barghest",
  "nusa",
]);

/** 未显式标注 circle 的动态人物或旧存档人物，按势力与身份关键字给出稳定圈层归类 */
export function inferNpcCircle(npc: {
  readonly circle?: NpcCircle | undefined;
  readonly faction?: string | undefined;
  readonly role?: string | undefined;
}): NpcCircle {
  if (npc.circle) return npc.circle;
  const role = npc.role ?? "";
  const faction = npc.faction ?? NO_FACTION;
  if (/中间人/.test(role)) return "fixers";
  if (faction === "aldecaldos" || /流浪者|恶土/.test(role)) return "nomad";
  if (
    CORPO_FACTIONS.has(faction) ||
    /荒坂|军用科技|联情局|网监|总统|议员|市长|警探|暴恐/.test(role)
  )
    return "corpo";
  if (GANG_FACTIONS.has(faction) || /云顶|玩偶|性偶|黑超梦|帮/.test(role)) return "gang";
  if (/义体医生|店主|老板|摊主|调酒师|通灵|出租车/.test(role)) return "service";
  if (/巨星|歌星|主唱|偶像|乐队|记者/.test(role)) return "celeb";
  return "merc";
}

/** 每个人物保留最近这么多条共同记忆 */
export const MEMORY_KEPT = 12;
/** 人物经历时间线最多留这么多条；到了 TIMELINE_SQUASH 条场外推演就该压成摘要，超过上限时代码直接删最早的 */
export const TIMELINE_KEPT = 8;
export const TIMELINE_SQUASH = 6;
/** 压成摘要以后经历只留最近这么多条 */
export const TIMELINE_TAIL = 3;
/** 经历摘要最长这么多字 */
export const PAST_MAX = 160;
/** 主板/自定义旧识尚未出场定型前的占位前缀（prompt 与 view 共用识别） */
export const NPC_UNDECIDED_PREFIX = "还没定：";
/** 人物卡基础文本字段长度与样本上限 */
export const NAME_CHARS = 20;
export const ROLE_CHARS = 64;
export const LOOK_CHARS = 260;
/** 穿着一句的长度上限 */
export const OUTFIT_CHARS = 160;
export const VOICE_CHARS = 240;
export const SAMPLE_CHARS = 150;
export const NPC_SAMPLES_MAX = 5;
export const WANT_CHARS = 220;
export const LIMIT_CHARS = 220;
export const SECRET_CHARS = 240;
export const BIO_CHARS = 320;
export const INITIAL_DOING_CHARS = 120;
export const HANGOUTS_MAX = 4;

const NpcIdSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]*$/, "人物 id 用小写英文、数字和连字符，例如 judy")
  .describe("人物稳定 id（小写英文、数字和连字符，如 judy）");

const ExistingNpcIdSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]*$/, "人物 id 用小写英文、数字和连字符，例如 judy")
  .describe("已有卡人物 id");

/** 装备与植入物记录上限。 */
export const NPC_GEAR_MAX = 12;
export const NPC_CHROME_MAX = 18;
const NpcCyberwareMountSchema = z.strictObject({
  id: z.string().trim().min(1),
  nodeId: z.string().trim().min(1).max(64),
  mountId: z.string().trim().min(1).max(64).optional(),
});
export type NpcCyberwareMount = z.infer<typeof NpcCyberwareMountSchema>;

/** 具体装备、义体与已确认的初始症状，不含阶层、HP 或人性点数。 */
export const NpcBodyCardSchema = z
  .object({
    gear: z
      .array(z.string().min(1))
      .max(NPC_GEAR_MAX)
      .default([])
      .describe(
        "实际穿着的衣物（外套、内搭、裤鞋、头面饰件）、随身武器与日常/功能物品的稳定 id；按用途、财力和已定事实选型，来自已登记物品定义",
      ),
    cyberware: z
      .array(z.string().min(1))
      .max(NPC_CHROME_MAX)
      .default([])
      .describe(
        "按夜之城常态及人物身份、生计与财力推演的义体表 id：大多数新人物常配 1–3 件贴合身份的基础或常见义体并按用途错开部位；只有正文明确无植入、排斥义体或极端拮据者才留空",
      ),
    /** 精确装配按实例记录；同型号可占左右两侧，只有未指定位置的型号才按目录默认装配。 */
    cyberwareMounts: z
      .array(NpcCyberwareMountSchema)
      .max(NPC_CHROME_MAX * 2)
      .optional()
      .meta({ hideFromModelDoc: true }),
    symptoms: z.array(NeuralSymptomSchema.omit({ at: true })).optional(),
    /**
     * gear 里指向的自建武器/物品定义快照：改写过装备的人物卡自包含，
     * 脱离本地缓存与官方目录也能进新档、重放与分享；只放 gear 实际引用的定义
     */
    itemDefs: z.array(ItemDefSchema).max(NPC_GEAR_MAX).optional().meta({ hideFromModelDoc: true }),
    /** cyberware 里指向的自建义体定义快照：同上，只放 cyberware 实际引用的定义 */
    cyberwareDefs: z
      .array(CyberwareDefSchema)
      .max(NPC_CHROME_MAX)
      .optional()
      .meta({ hideFromModelDoc: true }),
  })
  .superRefine((b, ctx) => {
    if (new Set(b.gear).size !== b.gear.length)
      ctx.addIssue({ code: "custom", message: "装备栏里有重复物品" });
    const ids = new Set(b.cyberware);
    const seen = new Set<string>();
    for (const [index, mount] of (b.cyberwareMounts ?? []).entries()) {
      const key = JSON.stringify([mount.id, mount.nodeId]);
      if (!ids.has(mount.id) || seen.has(key)) {
        ctx.addIssue({
          code: "custom",
          path: ["cyberwareMounts", index],
          message: !ids.has(mount.id)
            ? `挂点引用了未装备的义体「${mount.id}」`
            : `「${mount.id}」在同一节点重复装配`,
        });
      }
      seen.add(key);
    }
    if (ids.size !== b.cyberware.length)
      ctx.addIssue({ code: "custom", message: "义体里有重复项" });
  });
export type NpcBodyCard = z.infer<typeof NpcBodyCardSchema>;

/** 人物卡里写定以后不改的部分；canon 是原作人物，预先写在 content 包里 */
export const NpcCardSchema = z.object({
  id: NpcIdSchema,
  portraitId: NpcPortraitIdSchema.optional(),
  age: z.number().int().min(0).max(200).optional().describe("已经确立的年龄，不明时不猜"),
  adult: z.boolean().optional().describe("已经确认成年与否；成人服务前必须确立，不由职业推断"),
  entity: z
    .enum(["human", "synthetic", "robot"])
    .optional()
    .describe("真实身份；真人、合成人与机器人不因同叫性偶而混同"),
  name: z.string().trim().min(1).max(NAME_CHARS),
  alias: z
    .string()
    .trim()
    .min(1)
    .max(NAME_CHARS)
    .optional()
    .describe("外号或简称（如老维、蝎子、小刀）；没有或还不知道可不写"),
  /** 他、她、TA */
  pronoun: z.string().trim().min(1).max(4).describe("代词：他、她、TA"),
  /** 身份，例如中间人、义体医生、漩涡帮打手 */
  role: z
    .string()
    .trim()
    .min(1)
    .max(ROLE_CHARS)
    .describe("具体身份或行当，例如「漩涡帮改枪匠」「虎爪帮外围收账人」「独立情报掮客」"),
  /**
   * 所属势力（用户 2026-10-31："感觉好没存在感 npc加个所属势力 没有就填无"）：势力表里的 id，
   * 不属于任何势力写 none，档案里显示「无」；旧存档和没写的按 none。id 在不在势力表里由结算校验
   */
  faction: z
    .string()
    .trim()
    .min(1)
    .default(NO_FACTION)
    .describe(
      "所属势力：势力 id（和 faction 指令一致，如 maelstrom、tyger-claws、arasaka）；无势力写 none",
    ),
  /** 夜之城圈层分类（中间人/佣兵/帮派/流浪者/公司政要/医生店主/名流），未写时按势力与身份自动推算 */
  circle: NpcCircleSchema.optional(),
  /**
   * 长相：不会随换衣服变的部分（身材、发型、脸、纹身、义体、伤疤）。
   * 用户定的（2026-11-02，"长相 + 当前穿着"）：衣着拆到 outfit；旧卡没拆时 look 里还带着衣着，照旧能用
   */
  look: z
    .string()
    .trim()
    .min(1)
    .max(LOOK_CHARS)
    .describe(
      "不会随换衣变的体貌：身形骨架、年龄质感、发型疤痕、纹身、外露义体或小习惯动作，至少 2–3 个具体记忆点",
    ),
  /** 开局穿着：衣服、随身带的显眼东西；换装后以存档里的 wearing 为准。旧卡没有 */
  outfit: z
    .string()
    .trim()
    .min(1)
    .max(OUTFIT_CHARS)
    .optional()
    .describe("现在穿什么：上衣、裤鞋、徽章饰物、明面挎着的枪或工具包；别混进 look"),
  /** 说话方式：口癖、语气、爱用的词 */
  voice: z
    .string()
    .trim()
    .min(1)
    .max(VOICE_CHARS)
    .describe("说话方式：语速停顿、音色腔调、口癖黑话、社交面具与被踩痛处时的语气变化"),
  /** 几句说话样本，只给模型参考口吻，不照搬 */
  samples: z
    .array(z.string().trim().min(1).max(SAMPLE_CHARS))
    .max(NPC_SAMPLES_MAX)
    .default([])
    .describe("1–3 句符合身份的示范台词，只定口吻不照搬（正文说过原话优先收录，不足按性格补齐）"),
  /** 诉求：这个人想要什么 */
  want: z
    .string()
    .trim()
    .min(1)
    .max(WANT_CHARS)
    .describe(
      "具体诉求或当下图谋（写明想从谁手里拿什么、要保谁或脱身什么，别只写「赚钱」「活下去」）",
    ),
  /** 底线：这个人绝不会做、也不能容忍的事 */
  limit: z
    .string()
    .trim()
    .min(1)
    .max(LIMIT_CHARS)
    .describe("绝不跨越的底线或逆鳞（具体到人、规矩或一碰就翻脸的事）"),
  /** 生平背景与性格底色：过往履历、习惯反差、待人分寸；只给模型演人物用，不等于玩家已知 */
  bio: z
    .string()
    .trim()
    .min(1)
    .max(BIO_CHARS)
    .optional()
    .describe("过往经历、性格底色与待人习惯（幕后人物资料，不直接透给玩家）"),
  /** 秘密：真实动机、隐藏身份或计划；只有模型看得到 */
  secret: z
    .string()
    .trim()
    .min(1)
    .max(SECRET_CHARS)
    .optional()
    .describe(
      "暗中瞒着的事、私下交易或致命软肋（只给叙事模型在幕后把握，不直接透给玩家；关键/常驻人物尽量写一条）",
    ),
  /** 常在的地点 id */
  home: z
    .string()
    .min(1)
    .optional()
    .describe(
      "常驻地点 id（有固定店面/据点/常混的街区地标时填表内地点 id 或当前 location；流动作战可不写）",
    ),
  /** 除常驻地点外的常出没地点 id，用于同城区老面孔检索 */
  hangouts: z
    .array(z.string().min(1))
    .max(HANGOUTS_MAX)
    .optional()
    .describe("除常驻地点外的常出没地点 id（如常去的酒吧、街区、诊所）"),
  /** 预制人物开局正在忙的事（只用于 seedNpc 初始化 doing，不自动算作玩家已知） */
  initialDoing: z
    .string()
    .trim()
    .min(1)
    .max(INITIAL_DOING_CHARS)
    .optional()
    .describe("开局时此人正在忙的事（幕后初始近况，不代表玩家已知）"),
  canon: z.boolean().default(false),
  /** 身体：随身衣物、武器、物品与义体；不写按空身补 */
  body: NpcBodyCardSchema.optional().describe(
    "随身衣物、武装、物品与义体：gear（物品表 id，含服装、武器与药剂/工具/日常小物）、cyberware（义体表 id）；不写属性点或档位",
  ),
});
export type NpcCard = z.infer<typeof NpcCardSchema>;

/** 每个人物人情和仇的软上限，优先清已结记录，未清的现金往来（含委托分成）不淘汰 */
export const LEDGER_KEPT = 12;
/** 关系笔记一句的长度上限 */
export const RELATION_CHARS = 120;
/** 人情/仇、传闻、近况、死亡/伤愈原因等单句说明长度上限 */
export const NPC_NOTE_CHARS = 120;

/** owesYou 对方欠你人情，youOwe 你欠对方人情，grudge 对方记你的仇 */
export const LedgerKindSchema = z.enum(["owesYou", "youOwe", "grudge"]);
export type LedgerKind = z.infer<typeof LedgerKindSchema>;
export const LEDGER_KIND_LABELS: Readonly<Record<LedgerKind, string>> = {
  owesYou: "欠你人情",
  youOwe: "你欠人情",
  grudge: "记你的仇",
};

export const LedgerEntrySchema = z.object({
  /** 系统分成欠款按委托稳定 id 对账，不通过委托标题推断。 */
  crewJob: z.string().min(1).optional(),
  kind: LedgerKindSchema,
  text: z.string().min(1).max(NPC_NOTE_CHARS),
  /** 若涉及明确现金欠款（youOwe/owesYou），记下欧数，清账时自动原子转账 */
  amount: z.number().int().min(1).max(300_000).optional(),
  /** 记下的游戏时间 */
  at: z.number().int(),
  /** 了结（还了、报了、放下了）的游戏时间；没了结是 null */
  settledAt: z.number().int().nullable(),
  /** 怎么了结的 */
  how: z.string().min(1).max(NPC_NOTE_CHARS).optional(),
});
export type LedgerEntry = z.infer<typeof LedgerEntrySchema>;

/** 每个人物最多记这么多条玩家角色知道的事，满了先删最早的 */
export const KNOWN_KEPT = 12;

/** 玩家角色怎么知道的：seen 亲眼看到，self 本人说的，told 别人说的，rumor 传闻，scan 扫描 */
export const KnownSourceSchema = z.enum(["seen", "self", "told", "rumor", "scan"]);
export type KnownSource = z.infer<typeof KnownSourceSchema>;
export const KNOWN_SOURCE_LABELS: Readonly<Record<KnownSource, string>> = {
  seen: "亲眼见",
  self: "本人说",
  told: "别人说",
  rumor: "传闻",
  scan: "扫描",
};

const DisclosureSchema = z.strictObject({
  scene: z.number().int().min(0).nullable(),
  at: z.number().int(),
});

export const KnownFactSchema = z.object({
  text: z.string().min(1).max(NPC_NOTE_CHARS),
  source: KnownSourceSchema,
  at: z.number().int(),
  disclosures: z
    .array(DisclosureSchema.extend({ source: KnownSourceSchema }))
    .min(1)
    .optional(),
});
export type KnownFact = z.infer<typeof KnownFactSchema>;

/** 每个人最多记这么多个认识的人，满了先删最早的 */
export const TIES_KEPT = 12;
/** 认识的人的关系一句的长度上限 */
export const TIE_CHARS = 120;

/** 关系事实、公开性与玩家知情分别记账；认识双方不代表已经知道这段关系。 */
export const NpcTieSchema = z.object({
  id: z.string().min(1),
  text: z.string().min(1).max(TIE_CHARS),
  open: z.boolean().default(true),
  playerKnown: z.boolean(),
  at: z.number().int(),
});
export type NpcTie = z.infer<typeof NpcTieSchema>;

/** 路人轻量种子（SeedTag）：二次交集或主动深交时升格为正式 NPC 卡 */
export const SeedTagSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  role: z.string().min(1),
  location: z.string().min(1).nullable().default(null),
  encounters: z.number().int().min(1).default(1),
  note: z.string().min(1),
});
export type SeedTag = z.infer<typeof SeedTagSchema>;

/** 来源由写入路径决定，不接受模型指定场次。私聊、规则结算、玩家手改与场景相互独立。 */
const BondSourceSchema = z.union([
  z.strictObject({
    kind: z.enum(["onsite", "message"]),
    scene: z.number().int().min(0),
    at: z.number().int(),
  }),
  z.strictObject({
    kind: z.enum(["phone", "experienced", "told", "log", "player"]),
    at: z.number().int(),
  }),
  z.strictObject({ kind: z.literal("card"), at: z.null() }),
]);
export type BondSource = z.infer<typeof BondSourceSchema>;

/** 义眼扫描时固化的 BodyRig 工况摘要（不暴露完整底层树，仅给玩家展示关键战术状态） */
export const NpcRigSummarySchema = z.object({
  chassisType: ChassisTypeSchema,
  chassisLabel: z.string(),
  networkMode: NetworkModeSchema,
  networkLabel: z.string(),
  usableCount: z.number().int().min(0),
  itemCount: z.number().int().min(0),
  damagedCount: z.number().int().min(0),
  hazardCount: z.number().int().min(0),
  hazards: z.array(z.string()).default([]),
});
export type NpcRigSummary = z.infer<typeof NpcRigSummarySchema>;

const BaseNpcSchema = NpcCardSchema.extend({
  behaviorChips: z.record(z.string(), BehaviorChipStateSchema).optional(),
  /** 兼容 v1.2.1 既有存档中的遗留可选字段（新卡不再写入） */
  vectors: z
    .object({
      trust: z.number().int(),
      leverage: z.number().int(),
      respect: z.number().int(),
    })
    .optional(),
  goalProgress: z.number().int().min(0).max(4).optional(),
  /** 当前面临的危机（供场外脉搏推演读取） */
  crisis: z.string().min(1).nullable().optional(),
  alive: z.boolean(),
  /** 玩家角色见过没有；原作人物开局就有卡，但还没见过 */
  met: z.boolean(),
  /** 世界中的实际地点；场外移动也会更新，不能直接作为玩家已知位置。 */
  location: z.string().min(1).nullable(),
  /** 玩家最后确认的地点；只有正式见面或公开近况提供地点时更新。 */
  lastKnownLocation: z.string().min(1).nullable().default(null),
  /** 最后一次出场的游戏时间（分钟） */
  lastSeenAt: z.number().int().nullable(),
  /** 和玩家角色的共同记忆，旧的在前 */
  memories: z.array(z.string()),
  /** 与 memories 同下标；一句话可以在不同场合获知。无场景来源的人物卡原文不推断归属。 */
  memorySources: z.array(z.array(BondSourceSchema).min(1)).optional(),
  /** 最近在做什么（只给模型看）：一句话和记下的游戏时间；旧存档没有 */
  doing: z
    .object({ text: z.string().min(1), at: z.number().int() })
    .nullable()
    .default(null),
  /** 正文或消息中已经透露给玩家的近况，独立于幕后行动。 */
  knownDoing: z
    .object({ text: z.string().min(1), at: z.number().int() })
    .nullable()
    .default(null),
  /** 经历时间线（只给模型看）：每次近况变了记一条，旧的在前，最多 TIMELINE_KEPT 条；旧存档没有 */
  timeline: z.array(z.object({ text: z.string().min(1), at: z.number().int() })).default([]),
  /** 更早的经历压成的摘要（只给模型看）；还没压过是 null */
  past: z
    .object({ text: z.string().min(1).max(PAST_MAX), at: z.number().int() })
    .nullable()
    .default(null),
  /** 在玩家没看着的地方死的（场外推演写的）：死因和时间；玩家听说以前人物档案照旧显示活着 */
  offscreenDeath: z
    .object({
      cause: z.string().min(1),
      at: z.number().int(),
      /** 明确听说死讯的时间；不能从同一分钟内的普通情报推断知情 */
      knownAt: z.number().int().nullable().default(null),
      /** 知情可有多个独立来源，不随 known 列表滚动而丢失。 */
      disclosures: z.array(DisclosureSchema).min(1).optional(),
    })
    .nullable()
    .default(null),
  /** 换过装以后现在穿的（npcOutfit 写的）和换装的游戏时间；没换过是 null，按卡上的 outfit。旧存档没有 */
  wearing: z
    .object({ text: z.string().min(1).max(OUTFIT_CHARS), at: z.number().int() })
    .nullable()
    .default(null),
  /** 关系笔记：叙事模型写的一句关系状态，显示在人物档案里；旧存档没有 */
  relation: z
    .object({ text: z.string().min(1), at: z.number().int() })
    .nullable()
    .default(null),
  /** 人情和仇，旧的在前；了结的留着，标了结时间 */
  ledger: z.array(LedgerEntrySchema).default([]),
  /** 玩家角色知道的这个人的事，旧的在前；人物档案只显示这些；旧存档没有 */
  known: z.array(KnownFactSchema).default([]),
  /**
   * 认识的人（用户 2026-10-31："npc也有自己的生活，也有认识的npc"）：和别的有卡的人的关系，两边各记一份；
   * 旧的在前，最多 TIES_KEPT 条；open 是外人看得出来的关系，暗地里的（私通、卧底、暗中勾结）是 false，只给模型看
   */
  ties: z.array(NpcTieSchema).default([]),
  /** 是否正与玩家同行（随行搭档）：随玩家转场、计入载具座位数、不在屏幕外擅自活动或暴毙 */
  following: z.boolean().default(false),
  /** 挂点制动态解剖树（与玩家共用同一套 BodyRig；未显式持久化时按 body.cyberware 惰性构建） */
  rig: BodyRigSchema.optional(),
  /** 已经发生的身体与神经事实；可惰性计算已治疗创口的恢复。 */
  vitals: z
    .object({
      condition: ConditionSchema,
      nextInjuryId: z.number().int().min(1).default(1),
      hurtAt: z.number().int().nullable(),
      scannedAt: z.number().int().nullable(),
      /** 义眼扫描瞬间固化的快照；对方后续在别处换装/改造不会自动透视更新，需再次亲眼重扫 */
      scannedSnapshot: z
        .object({
          cyberware: z.array(z.string()).default([]),
          gear: z.array(z.string()).default([]),
          humanityStage: z.string(),
          threat: z.enum(["low", "even", "high"]),
          threatLabel: z.string(),
          netStatus: z.enum(["unchromed", "open", "selfIce", "netrunner"]),
          netLabel: z.string(),
          tips: z.array(z.string()).default([]),
          rigSummary: NpcRigSummarySchema.optional(),
        })
        .nullable()
        .optional(),
      injuries: z.array(InjurySchema.omit({ source: true, combatSource: true })).default([]),
      symptoms: z.array(NeuralSymptomSchema).default([]),
    })
    .nullable()
    .default(null),
});
export const NpcSchema = BaseNpcSchema.refine(
  (npc) => npc.memorySources === undefined || npc.memorySources.length === npc.memories.length,
  { message: "人物共同记忆与来源数量不符，无法可靠重放", path: ["memorySources"] },
);
export type Npc = z.infer<typeof NpcSchema>;
export type NpcVitals = NonNullable<Npc["vitals"]>;
export type NpcInjury = NpcVitals["injuries"][number];

export const NpcStateSchema = z.object({
  npcs: z.record(z.string(), NpcSchema),
  /** 街头偶遇的轻量路人种子（二次重逢时升格为正式 NPC 卡） */
  seedTags: z.record(z.string(), SeedTagSchema).optional(),
});
export type NpcState = z.infer<typeof NpcStateSchema>;

/** 几处可重复到访的生活场景，不是任务、排班或新的经营系统。 */
export const EverydayLifeSchema = z.array(
  z.object({
    id: z.string().min(1),
    location: z.string().min(1),
    people: z.array(z.string().min(1)),
    note: z.string().min(1),
    services: z
      .array(
        z.object({
          seller: z.string().min(1),
          subject: z.string().min(1),
          service: z.enum(["adult-service", "bd-session"]),
          scope: z.string().min(1),
          price: z.number().int().min(0),
        }),
      )
      .default([]),
  }),
);

const LocationSchema = z.string().min(1).describe("地点 id，和 world 指令用的一致");

/** 模型使用：剧情里新认识、有实质互动或推动剧情的人，当场建卡；没名字先用称呼（用户定的 2026-10-30：在场块一直只有朱迪） */
export const NewNpcSchema = NpcCardSchema.omit({ canon: true, initialDoing: true })
  .extend({
    type: z.literal("npc"),
    location: LocationSchema.optional(),
  })
  .describe(
    "新人物建卡：和玩家角色有实质互动（交谈、交易、冲突、人情）或推动剧情（递货、接头、对暗号、开条件）就建；被玩家定向观察、扫描、跟踪或偷听且已成为具体行动目标或线索来源的现场人物也须建卡，不要求先搭话、知道姓名或保证再次出场。name 沿用正文里可区分的称呼（例如「高个子年轻人」）；仅一笔带过的背景路人不建。look、outfit、voice、samples、want、limit、secret 与 body 要趁这一笔立完整，别建成空壳「普通人」",
  );
export type NewNpc = z.infer<typeof NewNpcSchema>;

/** 模型使用：补全或定型非原作人物卡（如主板/自定义旧识首次正式出场时替掉「还没定」，或补充瘦弱新卡细节） */
export const NpcUpdateSchema = z
  .object({
    type: z.literal("npcUpdate"),
    id: ExistingNpcIdSchema,
    portraitId: NpcCardSchema.shape.portraitId,
    pronoun: NpcCardSchema.shape.pronoun.optional(),
    age: NpcCardSchema.shape.age,
    adult: NpcCardSchema.shape.adult,
    entity: NpcCardSchema.shape.entity,
    alias: NpcCardSchema.shape.alias,
    role: NpcCardSchema.shape.role.optional(),
    faction: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe("所属势力：势力 id；不属于任何势力写 none"),
    look: NpcCardSchema.shape.look.optional(),
    outfit: NpcCardSchema.shape.outfit,
    voice: NpcCardSchema.shape.voice.optional(),
    samples: z
      .array(z.string().trim().min(1).max(SAMPLE_CHARS))
      .max(NPC_SAMPLES_MAX)
      .optional()
      .describe("补入的示范台词 1–3 句，只用来定口吻"),
    want: NpcCardSchema.shape.want.optional(),
    limit: NpcCardSchema.shape.limit.optional(),
    bio: NpcCardSchema.shape.bio,
    secret: NpcCardSchema.shape.secret,
    home: NpcCardSchema.shape.home,
    body: NpcBodyCardSchema.optional().describe(
      "旧识首次定型时建议补上与身份相称的衣着、随身物和常见义体；纯肉身或确实无力负担等明确例外可留空，已定型后不借此改配",
    ),
  })
  .describe(
    "补全或定型非原作人物卡：用于「还没定」的旧识首次正式出场，或给先前建得简略的非原作人物补写人物资料；body 只用于首次定型。定型后有真实装备变化才用 npcGear / npcChrome。原作人物不用这条",
  );
export type NpcUpdate = z.infer<typeof NpcUpdateSchema>;

/** 模型使用：已有人物出场或换了地点 */
export const MeetSchema = z
  .object({
    type: z.literal("meet"),
    id: ExistingNpcIdSchema,
    location: LocationSchema.optional(),
  })
  .describe(
    "已有卡人物本轮明确来到/留在当前现场，或与玩家、同场人物当面互动时记录出场，即使地点未变也要刷新，不要求实质互动；第一次见面或换地点同样用这条。电话、短信、视频、照片、回忆和第三人提及不算现场出场。id 必须是【人物】里有卡的；没卡且符合新人物建卡条件时用 npc 建卡",
  );
export type Meet = z.infer<typeof MeetSchema>;

export const MemorySchema = z
  .object({
    type: z.literal("memory"),
    id: ExistingNpcIdSchema,
    text: z.string().trim().min(1).max(NPC_NOTE_CHARS),
    source: z
      .enum(["experienced", "told", "log", "phone"])
      .optional()
      .describe(
        "亲历、后来被告知、本人查过的设备日志，或手机私聊记录；行为芯片断片期间不能冒充亲历",
      ),
    device: z.string().min(1).optional(),
    log: z.string().min(1).optional().describe("source:log 引用本人已查阅的稳定日志 id"),
  })
  .describe(
    "记下这个人和玩家角色之间值得记住的事：承诺、人情、冲突、秘密被说破；一句话。id 必须填【人物】里的目标人物 id（如 yoko-tsuru、ozob），不要给记忆条目自造 slug",
  );
export type Memory = z.infer<typeof MemorySchema>;

export const NpcDeathSchema = z
  .object({
    type: z.literal("npcDeath"),
    id: ExistingNpcIdSchema,
    reason: z.string().trim().min(1).max(NPC_NOTE_CHARS),
  })
  .describe(
    "人物实际死亡；死了的人不会再出场。同行者需本轮独立目标裁决 npcDeaths 包含此人物 id，不能用玩家角色的 harm 代替",
  );
export type NpcDeath = z.infer<typeof NpcDeathSchema>;

export const DoingSchema = z
  .object({
    type: z.literal("doing"),
    id: ExistingNpcIdSchema,
    text: z.string().trim().min(1).max(NPC_NOTE_CHARS),
    /**
     * NPC 会移动（用户 2026-11-02："npc是能移动的"）：这段时间他去了别处，写现在在的地点 id；
     * 没挪地方不写。场外推演由代码核对地点 id 必须存在
     */
    location: LocationSchema.optional().describe(
      "可省：他这段时间去了别处时写现在在的地点 id；没挪地方不写",
    ),
  })
  .describe(
    "这个人最近在做什么（换了活、搬去哪、在忙什么、和谁走得近）；一句话，只写正文里透出来的（本人说的、新闻、传闻、消息），会替换掉旧的；人换了地方时写 location",
  );
export type Doing = z.infer<typeof DoingSchema>;

/** 场外推演的真实行动：只更新世界状态，不向玩家公开位置或近况。 */
export const NpcOffscreenDoingSchema = DoingSchema.extend({
  type: z.literal("npc.offscreenDoing"),
});
export type NpcOffscreenDoing = z.infer<typeof NpcOffscreenDoingSchema>;

export const RelationSchema = z
  .object({
    type: z.literal("relation"),
    id: ExistingNpcIdSchema,
    text: z.string().trim().min(1).max(RELATION_CHARS),
  })
  .describe(
    "关系笔记：一句话写这个人和玩家角色现在的关系（例如「信得过，但还没说过真心话」）；一起扛过事、说过真心话、背叛、被拆穿大谎这类关系真的变了才写，会替换掉旧的",
  );
export type Relation = z.infer<typeof RelationSchema>;

/** 模型使用：有卡的人换了衣服（用户定的，2026-11-02："长相 + 当前穿着"） */
export const NpcOutfitSchema = z
  .object({
    type: z.literal("npcOutfit"),
    id: ExistingNpcIdSchema,
    text: z.string().trim().min(1).max(OUTFIT_CHARS),
  })
  .describe(
    "有卡的人换了穿着（换上潜水服、穿了正装赴宴、衣服被打烂换了一件）：一句话写现在穿什么，会替换卡上的「现在穿」；长相不变，不写进来",
  );
export type NpcOutfit = z.infer<typeof NpcOutfitSchema>;

/** 预制人物之间的初始双向关系（建档时由 newGameWorld 写入双方 ties） */
export const InitialNpcTieSchema = z.object({
  a: NpcIdSchema,
  b: NpcIdSchema,
  aToB: z.string().trim().min(1).max(TIE_CHARS),
  bToA: z.string().trim().min(1).max(TIE_CHARS),
  open: z.boolean().default(true),
});
export type InitialNpcTie = z.infer<typeof InitialNpcTieSchema>;

/** 模型使用：两个有卡的人之间的关系（用户 2026-10-31："npc也有自己的生活，也有认识的npc"） */
export const TieSchema = z
  .object({
    type: z.literal("tie"),
    a: ExistingNpcIdSchema,
    b: ExistingNpcIdSchema,
    aToB: z
      .string()
      .trim()
      .min(1)
      .max(TIE_CHARS)
      .describe("从 a 的角度写 b 是谁，例如「老搭档，欠他一条命」「前夫」「上家，供货给他」"),
    bToA: z.string().trim().min(1).max(TIE_CHARS).describe("从 b 的角度写 a 是谁"),
    open: z
      .boolean()
      .default(true)
      .describe("外人看得出来的关系写 true；暗中勾结、私情、卧底这类见不得光的写 false"),
    aPlayerKnown: z
      .boolean()
      .default(false)
      .describe(
        "本轮正文中玩家亲眼确认或明确得知 aToB 这段关系时为 true；公开关系、双方见过面或模型读到幕后资料不算获知",
      ),
    bPlayerKnown: z
      .boolean()
      .default(false)
      .describe(
        "本轮正文中玩家明确得知 bToA 这段关系时为 true；得知 a 的态度不代表得知 b 的想法，场外新关系为 false",
      ),
    evidence: z.string().trim().min(1).optional().meta({ hideFromModelDoc: true }),
  })
  .describe(
    "两个有卡的人之间的关系：认识、搭档、亲人、旧情、上下家、结仇；发生变化或玩家新获知时写，会替换对应方向的旧关系。公开性 open 与玩家知情分开；未知真相或未证实传闻不能标玩家已知，传闻另写 learn；和玩家角色的关系写 relation",
  );
export type Tie = z.infer<typeof TieSchema>;

export const LedgerSchema = z
  .object({
    type: z.literal("ledger"),
    id: ExistingNpcIdSchema,
    kind: LedgerKindSchema.describe(
      "owesYou 对方欠玩家角色人情或钱，youOwe 玩家角色欠对方人情或钱，grudge 对方记玩家角色的仇",
    ),
    text: z.string().trim().min(1).max(NPC_NOTE_CHARS),
    amount: z
      .number()
      .int()
      .min(1)
      .max(300_000)
      .optional()
      .describe("涉及明确欧元欠款时填精确金额；纯人情或仇怨不写"),
  })
  .describe("记一笔人情、欠款或仇：帮了大忙、欠钱、替人扛事、结下梁子；一句话写清是什么事");
export type Ledger = z.infer<typeof LedgerSchema>;

export const LedgerSettleSchema = z
  .object({
    type: z.literal("ledgerSettle"),
    id: ExistingNpcIdSchema,
    entry: z.number().int().min(1).describe("【人物】里这个人的人情和仇的第几条"),
    how: z.string().trim().min(1).max(NPC_NOTE_CHARS),
  })
  .describe("了结一笔人情或仇：还了、报了、放下了；how 一句话写怎么了结的");
export type LedgerSettle = z.infer<typeof LedgerSettleSchema>;

export const LearnSchema = z
  .object({
    type: z.literal("learn"),
    id: ExistingNpcIdSchema,
    text: z.string().trim().min(1).max(NPC_NOTE_CHARS),
    source: KnownSourceSchema.describe(
      "seen 玩家角色亲眼看到，self 本人说的，told 别人说的，rumor 传闻、新闻，scan 扫描",
    ),
    death: z.boolean().optional().describe("本条明确得知此人已经死亡时写 true；普通情报不写"),
    evidence: z
      .string()
      .trim()
      .min(1)
      .max(600)
      .optional()
      .describe("确认死讯时摘录本轮正文中玩家获知的原句"),
  })
  .describe(
    "玩家角色得知了有卡的人的一件事（身份、来历、去向、和谁有来往）：正文里真的透出来才写，一句话，写玩家角色以为的样子；对方骗人的话照骗的写，传闻照传的写。id 必须填【人物】里的目标人物 id（如 royce），不要给情报条目自造 slug",
  );
export type Learn = z.infer<typeof LearnSchema>;

export const NpcHurtSchema = z
  .object({
    type: z.literal("npcHurt"),
    id: ExistingNpcIdSchema,
    part: BodyPartSchema.optional().describe(
      "受伤部位（head、face、chest、belly、left-arm、right-arm、left-leg、right-leg 之一），打中哪就写哪",
    ),
    tier: DamageTierSchema.describe("graze 擦伤，heavy 重伤，lethal 致命；和玩家的伤害档一样"),
    reason: z.string().trim().min(1).max(NPC_NOTE_CHARS).describe("具体怎么伤的、用了什么家伙"),
  })
  .describe(
    "有卡的人受了伤（打斗里中枪挨刀、出事故）：写明 part 部位、tier 档位和 reason 致伤经过；记入具体伤势明细；伤势已经综合装备防护与实际击中位置，不再重复减伤。致命伤需急救，死亡另写 npcDeath",
  );
export type NpcHurt = z.infer<typeof NpcHurtSchema>;

export const NpcHealSchema = z
  .object({
    type: z.literal("npcHeal"),
    id: ExistingNpcIdSchema,
    how: z
      .enum(["rest", "maxdoc", "ripperdoc"])
      .describe("rest 休整了一阵，maxdoc 用了治疗品，ripperdoc 找义体医生治好了"),
    reason: z.string().trim().min(1).max(NPC_NOTE_CHARS).optional(),
  })
  .describe(
    "有卡的人得到真实治疗：rest 仅休整不清空创口；maxdoc 缓解不适；ripperdoc 稳定伤势并开始恢复，重伤不会随切场自动好",
  );
export type NpcHeal = z.infer<typeof NpcHealSchema>;

export const NpcGearSchema = z
  .object({
    type: z.literal("npcGear"),
    id: ExistingNpcIdSchema,
    action: z.enum(["add", "remove"]),
    item: z.string().min(1).describe("物品表里的 id"),
  })
  .describe(
    `有卡的人的装备与随身物品发生变化：拿到新武器、换穿/脱下衣服、收下或递出药剂工具等物品、丢了东西；最多 ${NPC_GEAR_MAX} 件。玩家角色给他买的，同时写 money 扣钱`,
  );
export type NpcGear = z.infer<typeof NpcGearSchema>;

export const NpcChromeSchema = z
  .object({
    type: z.literal("npcChrome"),
    id: ExistingNpcIdSchema,
    action: z.enum(["install", "remove"]),
    cyberware: z.string().min(1).describe("义体表里的 id"),
    nodeId: NpcCyberwareMountSchema.shape.nodeId
      .optional()
      .describe("仅装拆指定解剖节点的实例，如 left_eye；未指定时按型号处理"),
    mountId: NpcCyberwareMountSchema.shape.mountId.describe("精确挂点，必须与型号匹配"),
  })
  .describe(
    `有卡的人装上或拆掉一件义体；最多 ${NPC_CHROME_MAX} 件，按 BodyRig 挂点、物理互斥组与解剖空间校验（与玩家同套规则）；触发物理互斥时会换下同组冲突件；安装本身不自动生成神经症状。玩家角色出钱装的，同时写 money 扣钱`,
  );
export type NpcChrome = z.infer<typeof NpcChromeSchema>;

export const NpcHumanitySchema = z
  .object({
    type: z.literal("npcHumanity"),
    id: ExistingNpcIdSchema,
    action: z.enum(["affect", "recover"]),
    symptomId: z.string().min(1),
    stage: z.enum(["detached", "unstable", "edge", "crisis"]).optional(),
    symptom: z.string().min(1).optional(),
    reason: z.string().trim().min(1).max(160),
  })
  .superRefine((c, ctx) => {
    if (c.action === "affect" && (!c.stage || !c.symptom))
      ctx.addIssue({ code: "custom", message: "affect 要写实际 symptom 和 stage" });
  })
  .describe(
    "记录有卡人物实际的神经症状与诱因，或恢复已有症状；symptomId 稳定不变，不能按义体数量或道德行为扣分",
  );
export type NpcHumanity = z.infer<typeof NpcHumanitySchema>;

export const NpcScanSchema = z
  .object({
    type: z.literal("npcScan"),
    id: ExistingNpcIdSchema,
  })
  .describe(
    "玩家角色用义眼扫描了有卡的人（打斗里扫描有卡敌人也写这条）：之后人物档案能看到他的身体状况、装备、显眼的义体和人性阶段",
  );
export type NpcScan = z.infer<typeof NpcScanSchema>;

export const NpcBehaviorSchema = BehaviorChipTermsSchema.extend({
  type: z.literal("npcBehavior"),
  id: ExistingNpcIdSchema,
}).describe(
  "已装行为芯片人物的四态切换（off/doll/protocol/glitch）、设备摘要（log）或本人查阅（review）。扭扭街等未装行为芯片的普通从业者不可启用；清醒意愿、玩偶托管反应、改装协议与本人亲历分别处理。",
);
export type NpcBehavior = z.infer<typeof NpcBehaviorSchema>;

export const NpcCompanionSchema = z
  .object({
    type: z.literal("npcCompanion"),
    id: ExistingNpcIdSchema,
    following: z.boolean().describe("true 开始与玩家同行；false 分开、留守或各自行动"),
    reason: z.string().trim().min(1).max(NPC_NOTE_CHARS).optional().describe("同行或分开的原因"),
  })
  .describe(
    "标记有卡人物是否正与玩家结伴同行：仅在明确一起转场、同车出行或护送时设 following:true（同一地点短暂碰面/交易/交谈不设）；只要分开、告别、留守、任务交接完或玩家独自离开，务必设 following:false",
  );
export type NpcCompanion = z.infer<typeof NpcCompanionSchema>;

export type NpcCommand =
  | NpcBehavior
  | NpcCompanion
  | NpcHurt
  | NpcHeal
  | NpcGear
  | NpcChrome
  | NpcHumanity
  | NpcScan
  | Learn
  | NewNpc
  | NpcUpdate
  | Meet
  | Memory
  | NpcDeath
  | Doing
  | Relation
  | NpcOutfit
  | Tie
  | Ledger
  | LedgerSettle;

function normalizeTextField(
  obj: Record<string, unknown>,
  key: string,
  maxLen: number,
  optional: boolean,
): boolean {
  const val = obj[key];
  if (val === undefined) return false;
  if (typeof val !== "string") return false;
  const trimmed = val.trim();
  if (trimmed === "" && optional) {
    delete obj[key];
    return true;
  }
  const sliced = trimmed.slice(0, maxLen).trimEnd();
  if (sliced !== val) {
    obj[key] = sliced;
    return true;
  }
  return false;
}

/** 运行期对当前 npc / npcUpdate 提议做文本、稳定 id 与重复项规整。 */
export function normalizeNpcProposal(
  raw: Readonly<Record<string, unknown>>,
): { readonly value: Record<string, unknown>; readonly note: string } | undefined {
  const out: Record<string, unknown> = { ...raw };
  let changed = false;

  if (typeof out.id === "string") {
    const cleanId = out.id
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "");
    if (cleanId !== "" && cleanId !== out.id) {
      out.id = cleanId;
      changed = true;
    }
  }
  if (raw.type === "npc" && (typeof out.pronoun !== "string" || out.pronoun.trim() === "")) {
    out.pronoun = "TA";
    changed = true;
  }

  for (const [key, max, opt] of [
    ["name", NAME_CHARS, false],
    ["alias", NAME_CHARS, true],
    ["pronoun", 4, false],
    ["role", ROLE_CHARS, false],
    ["look", LOOK_CHARS, false],
    ["outfit", OUTFIT_CHARS, true],
    ["voice", VOICE_CHARS, false],
    ["want", WANT_CHARS, false],
    ["limit", LIMIT_CHARS, false],
    ["bio", BIO_CHARS, true],
    ["secret", SECRET_CHARS, true],
    ["initialDoing", INITIAL_DOING_CHARS, true],
  ] as const) {
    if (normalizeTextField(out, key, max, opt)) changed = true;
  }

  if (out.samples !== undefined) {
    const listRaw = typeof out.samples === "string" ? [out.samples] : out.samples;
    if (Array.isArray(listRaw)) {
      const cleaned = [
        ...new Set(
          listRaw
            .filter((s): s is string => typeof s === "string")
            .map((s) => s.trim().slice(0, SAMPLE_CHARS).trimEnd())
            .filter((s) => s !== ""),
        ),
      ].slice(0, NPC_SAMPLES_MAX);
      if (
        typeof out.samples === "string" ||
        cleaned.length !== listRaw.length ||
        cleaned.some((s, i) => s !== listRaw[i])
      ) {
        out.samples = cleaned;
        changed = true;
      }
    }
  }

  if (typeof out.body === "object" && out.body !== null && !Array.isArray(out.body)) {
    const body = { ...(out.body as Record<string, unknown>) };
    let bodyChanged = false;
    for (const [k, cap] of [
      ["gear", NPC_GEAR_MAX],
      ["cyberware", NPC_CHROME_MAX],
    ] as const) {
      const arr = body[k];
      if (Array.isArray(arr)) {
        const list = [
          ...new Set(
            arr
              .filter((x): x is string => typeof x === "string")
              .map((x) => x.trim())
              .filter((x) => x !== ""),
          ),
        ].slice(0, cap);
        if (list.length !== arr.length || list.some((x, i) => x !== arr[i])) {
          body[k] = list;
          bodyChanged = true;
        }
      }
    }
    if (bodyChanged) {
      out.body = body;
      changed = true;
    }
  }

  return changed ? { value: out, note: "人物卡字段已按长度与去重规则微调" } : undefined;
}

const NPC_TEXT_FIELDS: Readonly<
  Record<string, readonly (readonly [key: string, maxLen: number, optional: boolean])[]>
> = {
  tie: [
    ["aToB", TIE_CHARS, false],
    ["bToA", TIE_CHARS, false],
  ],
  relation: [["text", RELATION_CHARS, false]],
  doing: [["text", NPC_NOTE_CHARS, false]],
  memory: [["text", NPC_NOTE_CHARS, false]],
  learn: [["text", NPC_NOTE_CHARS, false]],
  ledger: [["text", NPC_NOTE_CHARS, false]],
  ledgerSettle: [["how", NPC_NOTE_CHARS, false]],
  npcOutfit: [["text", OUTFIT_CHARS, false]],
  npcDeath: [["reason", NPC_NOTE_CHARS, false]],
  npcHurt: [["reason", NPC_NOTE_CHARS, false]],
  npcHeal: [["reason", NPC_NOTE_CHARS, true]],
  npcHumanity: [["reason", 160, false]],
  npcCompanion: [["reason", NPC_NOTE_CHARS, true]],
};

/** 对人物指令里的描述性文本字段做温和去空白与长度截断，不改动任何 id 字段 */
export function normalizeNpcTextProposal(
  raw: Readonly<Record<string, unknown>>,
): { readonly value: Record<string, unknown>; readonly note: string } | undefined {
  const type = typeof raw.type === "string" ? raw.type : undefined;
  const rules = type ? NPC_TEXT_FIELDS[type] : undefined;
  if (!rules) return undefined;
  const out: Record<string, unknown> = { ...raw };
  let changed = false;
  for (const [key, maxLen, optional] of rules) {
    if (normalizeTextField(out, key, maxLen, optional)) changed = true;
  }
  return changed ? { value: out, note: `${type} 描述文本已按长度上限微调` } : undefined;
}

/** 只能由代码发出：新存档放进原作人物卡和主板模块带出的旧识 */
export const SeedNpcSchema = NpcCardSchema.extend({
  type: z.literal("npc.seed"),
  /** 主板带出的人物是角色过去就认识的 */
  met: z.boolean().default(false),
  /**
   * 捏人第 3 步选的旧识关系写成的开局关系笔记（老朋友、前任）；原作人物和旧存档没有。
   * 用户定的（2026-10-30）：旧识"无数个"，关系表里老朋友、前任附带关系笔记
   */
  relation: z.string().trim().min(1).max(RELATION_CHARS).optional(),
  /** 旧识关系附带的开局人情或仇（他欠你人情、你欠他人情、旧仇）；同上，用户定的关系表 */
  ledger: z
    .array(z.object({ kind: LedgerKindSchema, text: z.string().trim().min(1).max(NPC_NOTE_CHARS) }))
    .max(2)
    .default([]),
});
export type SeedNpc = z.infer<typeof SeedNpcSchema>;

/**
 * 只能由代码发出：玩家在记忆面板改写或删掉一条共同记忆。
 * index 是 memories 里的下标，before 是玩家看到的原文，对不上（期间又写了新的）就不改
 */
export const NpcMemoryEditSchema = z.union([
  z.strictObject({
    type: z.literal("npc.memoryEdit"),
    id: NpcIdSchema,
    index: z.number().int().min(0),
    before: z.string().min(1),
    action: z.enum(["edit", "remove"]),
    at: z.number().int(),
    text: z.string().trim().min(1).max(NPC_NOTE_CHARS).optional(),
  }),
  z.strictObject({
    type: z.literal("npc.memoryEdit"),
    action: z.literal("invalidateScene"),
    scene: z.number().int().min(0),
  }),
]);
export type NpcMemoryEdit = z.infer<typeof NpcMemoryEditSchema>;

/** 只能由场外推演产生：把这个人较早的经历压成一段摘要，替换掉旧的摘要，经历只留最近 TIMELINE_TAIL 条 */
export const NpcPastSchema = z.object({
  type: z.literal("npc.past"),
  id: NpcIdSchema,
  text: z.string().trim().min(1).max(PAST_MAX),
});
export type NpcPast = z.infer<typeof NpcPastSchema>;

/** 只能由场外推演产生：原作人物在玩家没看着的地方死了；玩家听说之前人物档案照旧显示活着 */
export const NpcOffscreenDeathSchema = z.object({
  type: z.literal("npc.offscreenDeath"),
  id: NpcIdSchema,
  cause: z.string().trim().min(1).max(NPC_NOTE_CHARS),
});
export type NpcOffscreenDeath = z.infer<typeof NpcOffscreenDeathSchema>;

export const SeedNpcBatchSchema = z.strictObject({
  type: z.literal("npc.seedBatch"),
  people: z.array(SeedNpcSchema.omit({ type: true })),
  ties: z.array(TieSchema.omit({ type: true })).default([]),
});
export type SeedNpcBatch = z.infer<typeof SeedNpcBatchSchema>;

export const NpcConditionSchema = z.object({
  type: z.literal("npc.condition"),
  id: NpcIdSchema,
  condition: z.enum(["up", "down"]),
  reason: z.string().min(1),
});
export type NpcCondition = z.infer<typeof NpcConditionSchema>;
/** 由现场急救动作按实物能力选中的实际创口，不能按物品名称猜测治疗档位。 */
export const NpcFieldAidSchema = z.strictObject({
  type: z.literal("npc.fieldAid"),
  id: NpcIdSchema,
  injury: z.string().min(1),
  tier: z.enum(["graze", "heavy"]),
});
export type NpcFieldAid = z.infer<typeof NpcFieldAidSchema>;
export const NpcCrewBalanceSchema = z.strictObject({
  type: z.literal("npc.crewBalance"),
  id: NpcIdSchema,
  job: z.string().min(1),
  title: z.string().min(1),
  amount: z.number().int().min(0).max(300_000),
});
export type NpcCrewBalance = z.infer<typeof NpcCrewBalanceSchema>;
export type NpcInternal =
  | NpcCrewBalance
  | NpcFieldAid
  | SeedNpc
  | SeedNpcBatch
  | NpcMemoryEdit
  | NpcPast
  | NpcOffscreenDeath
  | NpcOffscreenDoing
  | NpcCondition;
