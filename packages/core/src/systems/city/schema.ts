import { z } from "zod";

/** 记下的动静最多留这么多条，先删已经结束的 */
export const CITY_KEPT = 30;
/** 收场时离上次场外推演隔了这么多场，或者游戏时间过了这么多小时，就再推演一次 */
export const OFFSCREEN_SCENES = 3;
export const OFFSCREEN_HOURS = 12;
/** 同一场景未收场时，连续有效行动达到这么多轮且经过这么多分钟，防世界冻结触发推演 */
export const OFFSCREEN_STALE_TURNS = 8;
export const OFFSCREEN_STALE_MINUTES = 120;
/** 失败退避的回合保底：即使游戏时间没动，经过这么多有效回合也解除退避 */
export const OFFSCREEN_RETRY_TURNS = 3;
/** 一次推演最多写几条动静/局势、其中最多几条头条 */
export const OFFSCREEN_EVENTS = 3;
export const OFFSCREEN_MAJOR = 1;
/** 传闻最多留这么多条，旧的先删；一次推演最多写几条 */
export const RUMORS_KEPT = 12;
export const OFFSCREEN_RUMORS = 3;
/** 新闻快讯和电台插段最多留这么多段，一段最长这么多字 */
export const BULLETINS_KEPT = 20;
export const BULLETIN_MAX = 200;
/** 一次推演最多让几个原作人物死在屏幕外 */
export const OFFSCREEN_DEATHS = 1;

export const CityStatusSchema = z.enum(["brewing", "heating", "cooling", "over"]);
export type CityStatus = z.infer<typeof CityStatusSchema>;
export const CITY_STATUS_LABELS: Readonly<Record<CityStatus, string>> = {
  brewing: "在酝酿",
  heating: "在升级",
  cooling: "在平息",
  over: "结束了",
};

/** minor 街角小事，normal 几个街区在传，major 上了 N54 头条、会找到玩家头上 */
export const CityWeightSchema = z.enum(["minor", "normal", "major"]);
export type CityWeight = z.infer<typeof CityWeightSchema>;

export const CityEventIdSchema = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9-]{0,39}$/, "id 用小写英文、数字和连字符，最长 40");

/** 模型写的一条动静；已有的 id 整条替换 */
export const CityEventFieldsSchema = z.object({
  id: CityEventIdSchema,
  title: z.string().trim().min(1).max(24),
  body: z.string().trim().min(1).max(160),
  district: z.string().trim().min(1).max(20).optional(),
  status: CityStatusSchema,
  weight: CityWeightSchema,
});

export const CityEventSchema = CityEventFieldsSchema.extend({
  startedAt: z.number().int(),
  updatedAt: z.number().int(),
});
export type CityEvent = z.infer<typeof CityEventSchema>;
export const CityEventKeySchema = z.string().min(1).max(160);

/** 传闻和真相差多少：属实、夸大、走样 */
export const RumorTruthSchema = z.enum(["true", "exaggerated", "garbled"]);
export type RumorTruth = z.infer<typeof RumorTruthSchema>;
export const RUMOR_TRUTH_LABELS: Readonly<Record<RumorTruth, string>> = {
  true: "属实",
  exaggerated: "夸大",
  garbled: "走样",
};
/** 传多远：一条街、一个城区、全城 */
export const RumorReachSchema = z.enum(["street", "district", "city"]);
export type RumorReach = z.infer<typeof RumorReachSchema>;
export const RUMOR_REACH_LABELS: Readonly<Record<RumorReach, string>> = {
  street: "一条街在传",
  district: "整个城区在传",
  city: "全城都在传",
};

/** 场外推演写的一条传闻（不带时间） */
export const RumorFieldsSchema = z.object({
  /** 说的是哪件动静；可省 */
  event: CityEventIdSchema.optional(),
  /** 街上传的原话 */
  text: z.string().trim().min(1).max(80),
  truth: RumorTruthSchema,
  reach: RumorReachSchema,
  /** 城区：reach 不是 city 时写在哪一带传 */
  district: z.string().trim().min(1).max(20).optional(),
  /** 说的是玩家角色 */
  player: z.boolean().default(false),
});
export const RumorSchema = RumorFieldsSchema.extend({
  /** 编号，递增；0 是没有编号的旧传闻，不能标听说 */
  id: z.number().int().min(0).default(0),
  at: z.number().int(),
  /** 正文里有人把这条说给玩家听了；只有听说了的才进玩家的街头频道 */
  heard: z.boolean().default(false),
});
export type Rumor = z.infer<typeof RumorSchema>;

/** 模型使用：{"type": "rumorHeard", "id": 3} */
export const RumorHeardSchema = z
  .object({
    type: z.literal("rumorHeard"),
    id: z.number().int().min(1),
  })
  .describe(
    "街头传闻传到玩家耳朵里了：这一轮正文里有人把【街头传闻】里的某一条（原话或差不多的意思）说给玩家听了才写，id 写传闻编号",
  );
export type RumorHeard = z.infer<typeof RumorHeardSchema>;

export const BulletinKindSchema = z.enum(["news", "radio"]);
export type BulletinKind = z.infer<typeof BulletinKindSchema>;
export const BULLETIN_KIND_LABELS: Readonly<Record<BulletinKind, string>> = {
  news: "N54 快讯",
  radio: "电台",
};
/** 场外推演写的一段新闻快讯或电台主持词：公司口径，引用的是传开的版本 */
export const BulletinFieldsSchema = z.object({
  kind: BulletinKindSchema,
  title: z.string().trim().min(1).max(24),
  text: z.string().trim().min(1).max(BULLETIN_MAX),
});
export const BulletinSchema = BulletinFieldsSchema.extend({
  id: z.number().int().min(1),
  at: z.number().int(),
});
export type Bulletin = z.infer<typeof BulletinSchema>;

export const OffscreenTrackSchema = z.enum(["macro", "social"]);
export type OffscreenTrack = z.infer<typeof OffscreenTrackSchema>;

export const OffscreenCursorSchema = z.object({
  lastScene: z.number().int().nullable().default(null),
  lastAt: z.number().int().nullable().default(null),
  processedThrough: z.number().int().min(-1).default(-1),
  backlog: z.boolean().default(false),
  lastAttemptAt: z.number().int().nullable().default(null),
  retryAt: z.number().int().nullable().default(null),
  retrySeq: z.number().int().nullable().default(null),
  failures: z.number().int().min(0).default(0),
});
export type OffscreenCursor = z.infer<typeof OffscreenCursorSchema>;

export function emptyOffscreenCursor(): OffscreenCursor {
  return {
    lastScene: null,
    lastAt: null,
    processedThrough: -1,
    backlog: false,
    lastAttemptAt: null,
    retryAt: null,
    retrySeq: null,
    failures: 0,
  };
}

/** 城里的动静：玩家没看着的地方在发生的事，只给模型看；新闻快讯玩家在侧栏看得到 */
export const CityStateSchema = z
  .object({
    /** 最近事实的有序索引；事实正文只在 eventFacts 保存一次。 */
    events: z.array(CityEventKeySchema).default([]),
    eventFacts: z.record(CityEventKeySchema, CityEventSchema).default({}),
    /** 被上层业务引用的事实，不受最近 CITY_KEPT 项索引淘汰影响。 */
    eventPins: z.array(CityEventKeySchema).default([]),
    /** 街头传闻，旧的在前，最多 RUMORS_KEPT 条；只给模型看 */
    rumors: z.array(RumorSchema).default([]),
    nextRumor: z.number().int().min(1).default(1),
    /** 新闻快讯和电台插段，旧的在前，最多 BULLETINS_KEPT 条 */
    bulletins: z.array(BulletinSchema).default([]),
    nextBulletin: z.number().int().min(1).default(1),
    /** 双路场外推演的独立游标：宏观局势（macro）与人物生活/社交（social）互不拖累 */
    macro: OffscreenCursorSchema.default(emptyOffscreenCursor),
    social: OffscreenCursorSchema.default(emptyOffscreenCursor),
    /** 汇总游标（与双路同步，便于诊断查看） */
    lastScene: z.number().int().nullable().default(null),
    lastAt: z.number().int().nullable().default(null),
    /** 已成功推演到的回合序号；-1 表示尚未处理任何回合。 */
    processedThrough: z.number().int().min(-1).default(-1),
    /** 只处理完部分历史；后续回合继续下一批，不视为已追上当前世界。 */
    backlog: z.boolean().default(false),
    /** 失败尝试独立记录，不覆盖最后成功的时刻。 */
    lastAttemptAt: z.number().int().nullable().default(null),
    retryAt: z.number().int().nullable().default(null),
    retrySeq: z.number().int().nullable().default(null),
    failures: z.number().int().min(0).default(0),
  })
  .superRefine((state, ctx) => {
    const referenced = new Set<string>();
    const ids = new Set<string>();
    for (const [index, key] of state.events.entries()) {
      const fact = state.eventFacts[key];
      if (!fact || referenced.has(key) || ids.has(fact.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["events", index],
          message: "城市动静索引缺失事实或重复",
        });
      }
      referenced.add(key);
      if (fact) ids.add(fact.id);
    }
    const pinned = new Set<string>();
    for (const [index, key] of state.eventPins.entries()) {
      if (!state.eventFacts[key] || pinned.has(key)) {
        ctx.addIssue({
          code: "custom",
          path: ["eventPins", index],
          message: "城市事实引用缺失或重复",
        });
      }
      pinned.add(key);
      referenced.add(key);
    }
    for (const key of Object.keys(state.eventFacts)) {
      if (!referenced.has(key)) {
        ctx.addIssue({
          code: "custom",
          path: ["eventFacts", key],
          message: "城市事实没有保留索引或业务引用",
        });
      }
    }
  });
export type CityState = z.infer<typeof CityStateSchema>;

/** 只能由代码发出：场外推演写的一条动静 */
export const CityEventCommandSchema = CityEventFieldsSchema.extend({
  type: z.literal("city.event"),
  /** 显式事实身份；同名局势重新开立时与旧的收场事实区分。 */
  key: CityEventKeySchema.optional(),
  retain: z.boolean().optional(),
  /** 仅创建调度事实而尚未进入城市动静时不放入最近索引。 */
  indexed: z.boolean().optional(),
});
export type CityEventCommand = z.infer<typeof CityEventCommandSchema>;

export const CityEventReleaseSchema = z.object({
  type: z.literal("city.event.release"),
  keys: z.array(CityEventKeySchema),
});
export type CityEventRelease = z.infer<typeof CityEventReleaseSchema>;

/** 只能由代码发出：场外推演写的一条传闻 */
export const CityRumorCommandSchema = RumorFieldsSchema.extend({
  type: z.literal("city.rumor"),
});
export type CityRumorCommand = z.infer<typeof CityRumorCommandSchema>;

/** 只能由代码发出：场外推演写的一段新闻快讯或电台主持词 */
export const CityBulletinCommandSchema = BulletinFieldsSchema.extend({
  type: z.literal("city.bulletin"),
});
export type CityBulletinCommand = z.infer<typeof CityBulletinCommandSchema>;

/** 只能由代码发出：记下这次场外推演的场次和时间 */
export const CityRanSchema = z.object({
  type: z.literal("city.ran"),
  track: OffscreenTrackSchema.optional(),
  through: z.number().int().min(-1),
  backlog: z.boolean(),
});

/** 解析、业务校验或上游拒答失败：保留待推演事项，按游戏时间或回合保底退避。 */
export const CityFailedSchema = z.object({
  type: z.literal("city.failed"),
  track: OffscreenTrackSchema.optional(),
  retrySeq: z.number().int().nullable().optional(),
});

export type CityInternal =
  | CityEventCommand
  | CityEventRelease
  | CityRumorCommand
  | CityBulletinCommand
  | z.infer<typeof CityFailedSchema>
  | z.infer<typeof CityRanSchema>;
