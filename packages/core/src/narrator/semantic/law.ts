import { z } from "zod";

/** 模型语义协议的显式定义；不导入领域指令或运行时注册表。 */
export const LawSemantics = {
  "heat.event": z
    .strictObject({
      kind: z.enum([
        "kill",
        "publicViolence",
        "theft",
        "vandalism",
        "publicHack",
        "humiliate",
        "betray",
        "rescue",
        "help",
      ]),
      victim: z.enum(["gang", "civilian", "corp", "ncpd"]).optional(),
      target: z.string().min(1).optional(),
      witnesses: z.number().int().min(0).max(1000),
      public: z.boolean(),
      reportedTo: z.literal("ncpd").optional(),
      silenced: z.boolean().describe("使用消音武器或无声暗杀时填 true").optional(),
      explosive: z.boolean().describe("使用炸药、手雷或重型爆炸火力时填 true").optional(),
      reason: z.string().min(1),
    })
    .describe(
      "事件：只报告发生了什么，警方街头布控与通缉案底由代码按对象身份、是否遮面、声学动静与城区警力推导；同一场交火或清剿只写一条汇总 event，严禁按阵亡人数拆成多条 kill。victim 标明目标身份（帮派写 gang，平民写 civilian，企业安保写 corp，NCPD/暴恐写 ncpd），witnesses 仅计无辜旁观/可能报警者（不包含交火敌方成员），public 是闹市或公众场合，reportedTo 只在有人报了警时写",
    ),
  "heat.heat": z
    .strictObject({
      action: z.enum(["bribe", "seen", "clearWarrant"]),
      warrantId: z
        .string()
        .min(1)
        .optional()
        .describe("clearWarrant 时指定案底 id（只有一条时可省）"),
      how: z
        .enum(["fine", "fixer", "hack"])
        .optional()
        .describe("clearWarrant 销案方式：fine 缴轻案罚金，fixer 走关系压案，hack 黑入警务库删档"),
      reason: z.string().min(1),
    })
    .describe(
      "警方响应与案底：bribe 现场贿赂巡警缓和一层布控（特警封锁/暴恐清剿与杀警重案不可贿赂）；seen 被摄像头或盘查看见（若有露脸在逃案底且未遮面会重新拉响追捕）；clearWarrant 销除一条在逃通缉案底（fine 缴轻案罚金、fixer 高价关系压案、hack 黑客删档）",
    ),
  "heat.bounty": z
    .strictObject({
      action: z.enum(["hunter", "resolve"]),
      id: z.string().min(1).optional(),
      npc: z.string().min(1).optional(),
      how: z.enum(["settled", "scapegoat", "fakeDeath", "leftTown"]).optional(),
      reason: z.string().min(1).max(80),
    })
    .describe(
      "悬赏：悬赏由代码在大案后生成。hunter 是赏金猎人登场了，npc 写他的人物 id（先用 npc 建卡）；resolve 是靠剧情了结了，how 写 settled 摆平、scapegoat 有人顶罪、fakeDeath 伪造死亡、leftTown 离开城区避风头",
    ),
  "ncpd.ncpd": z
    .strictObject({
      action: z.enum(["clear", "drop"]),
      id: z.string().min(1).describe("【警情】里已有的警情 id"),
      reason: z.string().min(1).max(80),
    })
    .describe(
      "NCPD 警情：clear 是在现场把事彻底摆平（交火解围或控场妥善解决），代码发赏金、警方追查压力随之缓和；drop 是搞砸了或者放弃了，警情撤掉、不给钱",
    ),
} as const;
