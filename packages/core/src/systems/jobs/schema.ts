import { z } from "zod";
import { GameTimeSchema } from "../world/schema";

export const FixerSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
});
export type Fixer = z.infer<typeof FixerSchema>;

/** 委托类型：护送、刺杀、绑人或救人、偷东西、破坏、调查、谈判、运货 */
export const JobKindSchema = z.enum([
  "escort",
  "assassinate",
  "abduct",
  "steal",
  "sabotage",
  "investigate",
  "negotiate",
  "deliver",
]);
export type JobKind = z.infer<typeof JobKindSchema>;
export const JOB_KIND_LABELS: Readonly<Record<JobKind, string>> = {
  escort: "护送",
  assassinate: "刺杀",
  abduct: "绑人或救人",
  steal: "偷东西",
  sabotage: "破坏",
  investigate: "调查",
  negotiate: "谈判",
  deliver: "运货",
};

/** 委托类型模板：叙事模型取素材用，不强制套用。数据在 content 包的 jobs.ts */
export const JobTemplateSchema = z.object({
  kind: JobKindSchema,
  /** 常见的分段结构 */
  moments: z.string().min(1),
  /** 潜入放在哪里、怎么用 */
  stealth: z.string().min(1),
  /** 对峙放在哪里 */
  standoff: z.string().min(1),
  /** 典型的败局 */
  defeat: z.string().min(1),
  /** 适合的转折和两难素材 id */
  twists: z.array(z.string().min(1)).default([]),
});
export type JobTemplate = z.infer<typeof JobTemplateSchema>;
export const JobTemplateCatalogSchema = z
  .array(JobTemplateSchema)
  .refine(
    (list) => new Set(list.map((t) => t.kind)).size === list.length,
    "同一类委托只写一个模板",
  );

export const JobOutcomeSchema = z.enum(["clean", "flawed", "abandoned", "failed", "betrayed"]);
export type JobOutcome = z.infer<typeof JobOutcomeSchema>;

export const JobStatusSchema = z.enum([
  "offered",
  "active",
  "expired",
  "clean",
  "flawed",
  "abandoned",
  "failed",
  "betrayed",
]);
export type JobStatus = z.infer<typeof JobStatusSchema>;

/** 委托小队成员状态：已入伙 / 已足额分账 / 被克扣拖欠 / 已离队 */
export const JobCrewStatusSchema = z.enum(["joined", "paid", "shorted", "left"]);
export type JobCrewStatus = z.infer<typeof JobCrewStatusSchema>;

/** 合伙接单的小队搭档与分成协议 */
export const JobCrewMemberSchema = z.object({
  npc: z.string().min(1),
  name: z.string().min(1),
  role: z.string().trim().min(1).max(40).default("搭档"),
  /** 约定分成百分比（0–80；0 表示纯义气帮忙不分账） */
  cutPercent: z.number().int().min(0).max(80).default(0),
  /** 累计实际分给该搭档的欧元；尚未收款分账为 null */
  paid: z.number().int().min(0).nullable().default(null),
  status: JobCrewStatusSchema.default("joined"),
});
export type JobCrewMember = z.infer<typeof JobCrewMemberSchema>;

/** 结束时记下的结算，给结算卡看；报酬见 paid */
export const JobSettlementSchema = z.object({
  /** 从接单到结束的人性变化；接单时还没记人性的旧委托为 null */
  humanity: z.number().int().nullable(),
  /** 扣除搭档分成后玩家实际净到手的欧元；另掏腰包补款时可能为负。 */
  playerNet: z.number().int().nullable().optional(),
});
export type JobSettlement = z.infer<typeof JobSettlementSchema>;

/** 从人物账本单独偿还分成，不能再从到账款中扣一次。 */
export const CrewRepaidSchema = z.strictObject({
  type: z.literal("jobs.crewRepaid"),
  job: z.string().min(1),
  npc: z.string().min(1),
  amount: z.number().int().positive(),
});
export type CrewRepaid = z.infer<typeof CrewRepaidSchema>;

export const JobReceiptSchema = z.object({
  receipt: z.string().min(1),
  at: z.number().int(),
  paid: z.number().int().min(0),
  crewPayouts: z.array(z.object({ npc: z.string().min(1), paid: z.number().int().min(0) })),
  summary: z.string().min(1),
});

export const JobSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  /** 委托类型；旧存档和没写的是 null */
  kind: JobKindSchema.nullable().default(null),
  /** 派单的中间人 id；熟人求助、过往钩子这类没有中间人 */
  fixer: z.string().min(1).nullable(),
  /**
   * 熟人托事的托事人人物卡 id（用户 2026-10-31 选的「托事影响好感」：答应熟人的事办成加好感，拖着不办或办砸扣好感）；
   * 中间人派的单、旧存档是 null
   */
  asker: z.string().min(1).nullable().default(null),
  /** 真正的雇主 */
  client: z.string().min(1),
  location: z.string().min(1).nullable(),
  /** 风险星级 1–5 */
  risk: z.number().int().min(1).max(5),
  /** 接单时说好的报酬 */
  reward: z.number().int().min(0),
  due: z.number().int().nullable(),
  /** 利益冲突：谁想要什么、谁会因此受害 */
  conflict: z.string().min(1),
  /** 隐藏信息，只有模型知道；约三成委托没有 */
  twist: z.string().min(1).nullable(),
  /** 进展笔记：已经发生了什么、玩家选了哪条路 */
  notes: z.array(z.string().min(1)),
  status: JobStatusSchema,
  offeredAt: z.number().int(),
  acceptedAt: z.number().int().nullable(),
  closedAt: z.number().int().nullable(),
  /** 接下后超期了：只做标记，由叙事模型在正文里回应 */
  overdue: z.boolean(),
  /** 超期这件事叙事模型已经在正文里回应过（写了 jobNote） */
  dueHandled: z.boolean().default(false),
  /** 委托累计实际到账总报酬，尚未结单为 null；玩家净收入见 settlement */
  paid: z.number().int().min(0).nullable(),
  /** 结单后约定应付的总报酬；与累计实收的差额为待收尾款 */
  paymentTotal: z.number().int().min(0).nullable().default(null),
  /** 分期期间因整数分成暂留、尚未进入任何一方钱包的余额；尾款结清时归入玩家净收入 */
  paymentHeld: z.number().int().min(0).default(0),
  /** 每笔到账的幂等凭证，completion 为结单当时的到账 */
  receipts: z.array(JobReceiptSchema).default([]),
  summary: z.string().nullable(),
  /** 兼容 v1.2.1 既有委托记录的可选字段（新委托不再写入） */
  humanityAtAccept: z.number().int().nullable().optional(),
  /** 合伙参与这单委托的小队搭档与分成约定 */
  crew: z.array(JobCrewMemberSchema).max(6).default([]),
  settlement: JobSettlementSchema.nullable().default(null),
});
export type Job = z.infer<typeof JobSchema>;

export const JobsStateSchema = z.object({
  fixers: z.record(z.string(), FixerSchema),
  /** 按挂出的先后排 */
  jobs: z.array(JobSchema),
});
export type JobsState = z.infer<typeof JobsStateSchema>;

/** 模型使用：挂出一单委托 */
export const JobOfferSchema = z
  .object({
    type: z.literal("jobOffer"),
    id: z.string().min(1),
    title: z.string().min(1),
    kind: JobKindSchema.optional(),
    fixer: z.string().min(1).optional(),
    /** 熟人托事的托事人：只由代码在场外推演里按发消息的人填（用户 2026-10-31 选的「托事影响好感」），模型写的会被覆盖 */
    asker: z.string().min(1).optional(),
    client: z
      .string()
      .min(1)
      .describe("必填：真正的雇主；派单的人不肯说时写「身份不明」或「某某的客户（身份不明）」"),
    location: z
      .string()
      .min(1)
      .optional()
      .describe(
        "办事的地点：尽量写【地点】里已有的 id（例如 kabuki-market、place:3、poi:…），对得上的地图上会标出来；【地点】里没有的地方直接写中文名，不要自己编 place: 编号；说不清在哪就不写",
      ),
    risk: z.number().int().min(1).max(5),
    reward: z.number().int().min(0).max(100_000),
    due: GameTimeSchema.optional(),
    conflict: z.string().min(1),
    twist: z.string().min(1).optional(),
  })
  .describe(
    "挂出委托：只要正文里人物明确提议了一单新活（即便玩家还没答应接），就立刻发这条入账为待接委托；同一中间人可同时挂出多单待接委托，必须使用不同 id，新单绝不覆盖旧单。kind 是委托类型（见【委托类型模板】）；fixer 是派单的中间人的人物卡 id，熟人求助不写；【委托】里没列的中间人也能写，只要他有人物卡（新的中间人同一轮先写 npc 建卡、role 写中间人，再写这条），代码会登记成中间人；conflict 写谁想要什么、谁会受害；twist 是只有你知道的转折，约三成委托不写",
  );
export type JobOffer = z.infer<typeof JobOfferSchema>;

const ExistingJobIdSchema = z.string().min(1).describe("【委托】里已有的委托 id");

export const JobAcceptSchema = z
  .object({ type: z.literal("jobAccept"), id: ExistingJobIdSchema })
  .describe("玩家角色在正文里答应接下这单");
export type JobAccept = z.infer<typeof JobAcceptSchema>;

export const JobNoteSchema = z
  .object({ type: z.literal("jobNote"), id: ExistingJobIdSchema, note: z.string().min(1) })
  .describe("进展笔记：这单有了实质进展、玩家选了某条路、转折被揭开时写一句");
export type JobNote = z.infer<typeof JobNoteSchema>;

export const JobCrewSchema = z
  .object({
    type: z.literal("jobCrew"),
    action: z.enum(["join", "leave"]),
    /** 委托 id */
    id: ExistingJobIdSchema,
    /** 搭档的人物卡 id */
    npc: z.string().min(1).describe("【人物】里已有的人物卡 id"),
    /** 分工定位，如「正面火力」「黑客破冰」「接应车手」 */
    role: z.string().trim().min(1).max(40).optional(),
    /** 约定分成百分比（0–80 整数；0 为义气帮忙不分账） */
    cutPercent: z.number().int().min(0).max(80).optional(),
  })
  .describe(
    "委托小队入伙或离队：和已结识人物谈妥一起干某单委托并约好分工和分成比例时发 join；搭档中途退出或阵亡离队时发 leave",
  );
export type JobCrew = z.infer<typeof JobCrewSchema>;

export const JobCrewPayoutSchema = z.object({
  npc: z.string().min(1),
  paid: z.number().int().min(0).max(100_000),
});
export type JobCrewPayout = z.infer<typeof JobCrewPayoutSchema>;

export const JobEndSchema = z
  .object({
    type: z.literal("jobEnd"),
    id: ExistingJobIdSchema,
    outcome: JobOutcomeSchema,
    /** 实际已经收到的总欧元；未到账写 0，不因完成任务自动付款；若有入伙搭档，代码自动按约定分成扣减后将净额入玩家钱包 */
    paid: z.number().int().min(0).max(100_000).default(0),
    paymentTotal: z
      .number()
      .int()
      .min(0)
      .max(100_000)
      .optional()
      .describe(
        "结单后雇主最终应付总额，含已到款和待收尾款；完成时省略则按说好的报酬与实收较大者，放弃/失败/背叛时省略则按实收。明确少付、加价或免款时填写",
      ),
    /** 可选：仅当正文里玩家故意克扣、改账或另行约定实付给搭档的数额时填写；省略则自动按约定分成比例足额分账 */
    crewPayouts: z.array(JobCrewPayoutSchema).max(6).optional(),
    summary: z.string().min(1),
  })
  .describe(
    "委托结束，只写一次结果：clean 干净完成，flawed 带瑕疵完成，abandoned 提前告知放弃，failed 失败，betrayed 背叛雇主；paid 记结单当时实际到账总报酬，未收款写 0；paymentTotal 为最终应付总报酬，后续到账另写 jobPayment；有搭档时代码自动分账，故意少给才写 crewPayouts；summary 一句话总评",
  );
export type JobEnd = z.infer<typeof JobEndSchema>;

export const JobPaymentSchema = z
  .object({
    type: z.literal("jobPayment"),
    id: ExistingJobIdSchema,
    receipt: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .describe(
        "这笔实际到账的唯一凭证 id；重提同一笔钱必须复用同一 id，不同分期用不同 id；completion 保留给结单到账",
      ),
    paid: z.number().int().min(1).max(100_000).describe("本次新增到账总额，不是累计实收"),
    paymentTotal: z
      .number()
      .int()
      .min(0)
      .max(100_000)
      .optional()
      .describe("仅雇主与玩家明确重新约定总报酬时填写，不低于累计实收"),
    crewPayouts: z
      .array(JobCrewPayoutSchema)
      .max(6)
      .optional()
      .describe("仅故意克扣或另有明确分账时填写本次实付搭档数额；省略按本次新增应得分成自动分账"),
    summary: z.string().min(1).describe("本次到账的实际来源与缘由"),
  })
  .describe(
    "已结束委托的延迟付款、分期或尾款：只记录本次真实到账，按唯一 receipt 防重复；不改变原委托结局，不另写 money 或 loot",
  );
export type JobPayment = z.infer<typeof JobPaymentSchema>;

export type JobCommand = JobOffer | JobAccept | JobNote | JobCrew | JobEnd | JobPayment;

/** 只能由代码发出：开档时写入中间人 */
export const SeedFixerSchema = z.object({
  type: z.literal("jobs.seedFixer"),
  id: z.string().min(1),
  name: z.string().min(1),
});
export type SeedFixer = z.infer<typeof SeedFixerSchema>;
