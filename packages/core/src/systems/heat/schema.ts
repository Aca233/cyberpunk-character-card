import { z } from "zod";

export const HEAT_MAX = 5;
/** 自然下降的间隔：从最后一次被人看见算起，每满一个游戏日降一档街面布控 */
export const HEAT_DECAY_MINUTES = 1440;
/** 贿赂疏通巡警的基础价钱（随当前布控态势与城区安保上浮） */
export const BRIBE_PER_STAR = 1000;
/** 最近事件留几条 */
export const RECENT_EVENTS = 10;

/** 街头实时执法响应态势（取代 GTA 星级制度） */
export const PURSUIT_LEVELS = [
  "none",
  "patrol",
  "dispatch",
  "lockdown",
  "maxtac",
  "netwatch",
] as const;
export const PursuitLevelSchema = z.enum(PURSUIT_LEVELS);
export type PursuitLevel = z.infer<typeof PursuitLevelSchema>;
export const PURSUIT_LABELS: Readonly<Record<PursuitLevel, string>> = {
  none: "无布控",
  patrol: "巡警协查",
  dispatch: "警车追捕",
  lockdown: "特警封锁",
  maxtac: "暴恐清剿",
  netwatch: "网监锁定",
};

/** 警务数据库通缉案底严重度（长期在逃记录，重罪不随时间自动洗白） */
export const WARRANT_SEVERITIES = ["misdemeanor", "felony", "capital"] as const;
export const WarrantSeveritySchema = z.enum(WARRANT_SEVERITIES);
export type WarrantSeverity = z.infer<typeof WarrantSeveritySchema>;
export const WARRANT_SEVERITY_LABELS: Readonly<Record<WarrantSeverity, string>> = {
  misdemeanor: "治安轻案",
  felony: "刑事重案",
  capital: "袭警/特大重罪",
};

export const WARRANTS_KEPT = 12;
/** 治安轻案躲过 7 个游戏日后自然转为冷案归档；刑事重案与特大重罪不随时间消失 */
export const MISDEMEANOR_EXPIRE_MINUTES = 7 * HEAT_DECAY_MINUTES;

export const WarrantSchema = z.object({
  id: z.string().min(1),
  at: z.number().int(),
  district: z.string().nullable(),
  severity: WarrantSeveritySchema,
  reason: z.string().min(1),
  /** 是否已拍到正脸或录入个人身份（蒙面且无监控/生物证物时为 false） */
  identified: z.boolean(),
  /** 治安轻案可缴罚金金额；重案/特大重罪为 null */
  fine: z.number().int().min(0).nullable(),
  clearedAt: z.number().int().nullable(),
  clearedHow: z.string().min(1).optional(),
});
export type Warrant = z.infer<typeof WarrantSchema>;

/** 事件类别：叙事模型只报告发生了什么，通缉热度由代码推导 */
export const EVENT_KINDS = [
  "kill",
  "publicViolence",
  "theft",
  "vandalism",
  "publicHack",
  "humiliate",
  "betray",
  "rescue",
  "help",
] as const;
export const EventKindSchema = z.enum(EVENT_KINDS);
export type EventKind = z.infer<typeof EventKindSchema>;

export const EVENT_LABELS: Readonly<Record<EventKind, string>> = {
  kill: "杀人",
  publicViolence: "公开动手",
  theft: "偷窃",
  vandalism: "破坏财产",
  publicHack: "骇入公共网络",
  humiliate: "羞辱",
  betray: "背叛",
  rescue: "救人",
  help: "帮忙",
};

export const HeatEventSchema = z.object({
  at: z.number().int(),
  kind: EventKindSchema,
  /** 这一条让热度涨了多少星，可以是 0 */
  delta: z.number(),
  reason: z.string(),
});
export type HeatEvent = z.infer<typeof HeatEventSchema>;

/** 4 星以上的暴力大案留下悬赏（原作依据 2.0 的通缉系统；金额本作改编） */
export const BOUNTY_MIN_STARS = 4;
/** 悬赏金额 = 这个数 × 当时的星级；再犯大案每次加一份 */
export const BOUNTY_PER_STAR = 2500;
/** 一份悬赏最多记几条案由 */
export const BOUNTY_REASONS = 5;

/** 了结悬赏的办法：摆平、顶罪、伪造死亡、离开城区避一阵（本作改编） */
export const BOUNTY_RESOLUTIONS = ["settled", "scapegoat", "fakeDeath", "leftTown"] as const;
export const BountyResolutionSchema = z.enum(BOUNTY_RESOLUTIONS);
export type BountyResolution = z.infer<typeof BountyResolutionSchema>;
export const BOUNTY_RESOLUTION_LABELS: Readonly<Record<BountyResolution, string>> = {
  settled: "摆平了",
  scapegoat: "有人顶了罪",
  fakeDeath: "伪造了死亡",
  leftTown: "离开城区避了一阵",
};

export const BountySchema = z.object({
  id: z.string().min(1),
  at: z.number().int(),
  reward: z.number().int().min(0),
  reasons: z.array(z.string()).max(BOUNTY_REASONS),
  /** 追你的赏金猎人（人物 id）；还没建卡时为 null */
  hunter: z.string().nullable(),
  resolvedAt: z.number().int().nullable(),
  resolution: BountyResolutionSchema.nullable(),
});
export type Bounty = z.infer<typeof BountySchema>;

export const HeatStateSchema = z.object({
  /** 警方热度 0–5 星；旧存档里可能有半星，界面和提示词显示整星 */
  stars: z.number().min(0).max(HEAT_MAX).multipleOf(0.5),
  /** 最后一次被人看见（目击、摄像头、盘查）的游戏时间；自然下降从这里起算 */
  lastSeenAt: z.number().int().nullable(),
  /** 自然下降已经算到的时间 */
  decayedAt: z.number().int().nullable(),
  /** 上次在哪个城区；换了城区当天多降一星 */
  district: z.string().nullable(),
  /** 上次因为换城区多降一星是第几个游戏日 */
  districtDay: z.number().int().nullable(),
  /** 上次因为躲在自己的安全屋多降一星是第几个游戏日；旧存档没有 */
  hideoutDay: z.number().int().nullable().default(null),
  /** 当前连续躲藏的起点；离开安全屋或暴露后重新累计。 */
  hideoutSince: z.number().int().nullable().default(null),
  recent: z.array(HeatEventSchema).max(RECENT_EVENTS),
  /** 警方播报用独立递增编号，旧记录滚出列表不改变剩余消息的 id */
  nextNotice: z.number().int().min(1).default(1),
  /** 只记实际显示星级的上升；事件的理论增量不代表封顶后仍然涨星 */
  notices: z
    .array(
      z
        .object({
          id: z.number().int().min(1),
          at: z.number().int(),
          before: z.number().int().min(0).max(HEAT_MAX),
          after: z.number().int().min(0).max(HEAT_MAX),
        })
        .refine((n) => n.after > n.before, {
          message: "警方播报必须对应实际显示星级的上升",
        }),
    )
    .max(RECENT_EVENTS)
    .default([]),
  /** 悬赏：不随时间消失，只能靠剧情了结 */
  bounties: z.array(BountySchema).default([]),
  /** 警务数据库通缉案底（可选持久化字段，兼容既有存档；重罪不随时间自动消失） */
  warrants: z.array(WarrantSchema).max(WARRANTS_KEPT).optional(),
});
export type HeatState = z.infer<typeof HeatStateSchema>;

export const EVENT_VICTIMS = ["gang", "civilian", "corp", "ncpd"] as const;
export const EventVictimSchema = z.enum(EVENT_VICTIMS);
export type EventVictim = z.infer<typeof EventVictimSchema>;

/** 模型使用：{"type": "event", "kind": "kill", "victim": "gang", "target": "sixth-street", "witnesses": 0, "public": false, "reason": "..."} */
export const EventCommandSchema = z
  .object({
    type: z.literal("event"),
    kind: EventKindSchema,
    /** 受害/对抗对象身份：gang 帮派混混/清道夫/乱刀会等武装匪徒；civilian 无辜平民/路人；corp 企业安保/权贵；ncpd 警察/暴恐/创伤小组 */
    victim: EventVictimSchema.optional(),
    /** 对谁做的：人物 id、势力或一句话 */
    target: z.string().min(1).optional(),
    witnesses: z.number().int().min(0).max(1000),
    public: z.boolean(),
    /** 有人报了警：没人看见也照样触发响应 */
    reportedTo: z.literal("ncpd").optional(),
    /** 使用消音武器或无声暗杀 */
    silenced: z.boolean().optional(),
    /** 使用炸药、手雷或重型爆炸火力 */
    explosive: z.boolean().optional(),
    reason: z.string().min(1),
  })
  .describe(
    "事件：只报告发生了什么，警方街头布控与通缉案底由代码按对象身份、是否遮面、声学动静与城区警力推导；同一场交火或清剿只写一条汇总 event，严禁按阵亡人数拆成多条 kill。victim 标明目标身份（帮派写 gang，平民写 civilian，企业安保写 corp，NCPD/暴恐写 ncpd），witnesses 仅计无辜旁观/可能报警者（不包含交火敌方成员），public 是闹市或公众场合，使用消音武器加 silenced:true，使用手雷炸药加 explosive:true，reportedTo 只在有人报了警时写",
  );
export type EventCommand = z.infer<typeof EventCommandSchema>;

/** 模型使用：{"type": "heat", "action": "bribe", "reason": "..."} */
export const HeatCommandSchema = z
  .object({
    type: z.literal("heat"),
    action: z.enum(["bribe", "seen", "clearWarrant"]),
    warrantId: z.string().min(1).optional(),
    how: z.enum(["fine", "fixer", "hack"]).optional(),
    reason: z.string().min(1),
  })
  .describe(
    "警方响应与案底：bribe 现场贿赂巡警缓和一层布控（特警封锁/暴恐清剿与杀警重案不可贿赂）；seen 被摄像头或盘查看见（若有露脸在逃案底且未遮面会自动重新拉响追捕）；clearWarrant 销除一条在逃通缉案底（how 写 fine 缴轻案罚金、fixer 走关系压案、hack 黑入警务库删档）",
  );
export type HeatCommand = z.infer<typeof HeatCommandSchema>;

/** 模型使用：{"type": "bounty", "action": "hunter", "npc": "...", "reason": "..."} */
export const BountyCommandSchema = z
  .object({
    type: z.literal("bounty"),
    action: z.enum(["hunter", "resolve"]),
    /** 悬赏 id；只有一份没了结的时可以不写 */
    id: z.string().min(1).optional(),
    /** hunter：赏金猎人的人物 id（先写 npc 建卡） */
    npc: z.string().min(1).optional(),
    /** resolve：怎么了结的 */
    how: BountyResolutionSchema.optional(),
    reason: z.string().trim().min(1).max(80),
  })
  .refine((c) => c.action !== "hunter" || c.npc !== undefined, {
    message: "hunter 要写 npc（赏金猎人的人物 id）",
    path: ["npc"],
  })
  .refine((c) => c.action !== "resolve" || c.how !== undefined, {
    message: "resolve 要写 how（settled、scapegoat、fakeDeath、leftTown）",
    path: ["how"],
  })
  .describe(
    "悬赏：悬赏由代码在大案后生成。hunter 是赏金猎人登场了，npc 写他的人物 id（先用 npc 建卡）；resolve 是靠剧情了结了，how 写 settled 摆平、scapegoat 有人顶罪、fakeDeath 伪造死亡、leftTown 离开城区避风头",
  );
export type BountyCommand = z.infer<typeof BountyCommandSchema>;

/** 只能由代码发出：帮 NCPD 办了事，热度降一星（悬赏不受影响） */
export const HeatReliefSchema = z.object({
  type: z.literal("heat.relief"),
  reason: z.string().min(1),
});
export type HeatRelief = z.infer<typeof HeatReliefSchema>;
