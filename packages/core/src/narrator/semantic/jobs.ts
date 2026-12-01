import { z } from "zod";

/** 模型语义协议的显式定义；不导入领域指令或运行时注册表。 */
export const JobsSemantics = {
  "jobs.offers": z
    .strictObject({
      id: z.string().min(1),
      title: z.string().min(1),
      kind: z
        .enum([
          "escort",
          "assassinate",
          "abduct",
          "steal",
          "sabotage",
          "investigate",
          "negotiate",
          "deliver",
        ])
        .optional(),
      fixer: z.string().min(1).optional(),
      asker: z.string().min(1).optional(),
      client: z
        .string()
        .min(1)
        .describe("必填：真正的雇主；派单的人不肯说时写「身份不明」或「某某的客户（身份不明）」"),
      location: z
        .string()
        .min(1)
        .describe(
          "办事的地点：尽量写【地点】里已有的 id（例如 kabuki-market、place:3、poi:…），对得上的地图上会标出来；【地点】里没有的地方直接写中文名，不要自己编 place: 编号；说不清在哪就不写",
        )
        .optional(),
      risk: z.number().int().min(1).max(5),
      reward: z.number().int().min(0).max(100000),
      due: z.union([z.string(), z.number().int()]).meta({ modelDoc: "文本" }).optional(),
      conflict: z.string().min(1),
      twist: z.string().min(1).optional(),
    })
    .describe(
      "挂出委托：只要正文里人物明确提议了一单新活（即便玩家还没答应接），就立刻发这条入账为待接委托；同一中间人可同时挂出多单待接委托，必须使用不同 id，新单绝不覆盖旧单。kind 是委托类型（见【委托类型模板】）；fixer 是派单的中间人的人物卡 id，熟人求助不写；【委托】里没列的中间人也能写，只要他有人物卡（新的中间人同一轮先写 npc 建卡、role 写中间人，再写这条），代码会登记成中间人；conflict 写谁想要什么、谁会受害；twist 是只有你知道的转折，约三成委托不写",
    ),
  "jobs.accepted": z
    .strictObject({ id: z.string().min(1).describe("【委托】里已有的委托 id") })
    .describe("玩家角色在正文里答应接下这单"),
  "jobs.notes": z
    .strictObject({
      id: z.string().min(1).describe("【委托】里已有的委托 id"),
      note: z.string().min(1),
    })
    .describe("进展笔记：这单有了实质进展、玩家选了某条路、转折被揭开时写一句"),
  "jobs.crew": z
    .strictObject({
      action: z.enum(["join", "leave"]),
      id: z.string().min(1).describe("【委托】里已有的委托 id"),
      npc: z.string().min(1).describe("【人物】里已有的人物卡 id"),
      role: z.string().min(1).max(40).optional(),
      cutPercent: z.number().int().min(0).max(80).optional(),
    })
    .describe(
      "委托小队入伙或离队：和已结识人物谈妥一起干某单委托并约好分工和分成比例时发 join；搭档中途退出或阵亡离队时发 leave",
    ),
  "jobs.outcomes": z
    .strictObject({
      id: z.string().min(1).describe("【委托】里已有的委托 id"),
      outcome: z.enum(["clean", "flawed", "abandoned", "failed", "betrayed"]),
      paid: z.number().int().min(0).max(100000).optional(),
      paymentTotal: z
        .number()
        .int()
        .min(0)
        .max(100000)
        .describe(
          "结单后雇主最终应付总额，含已到款和待收尾款；完成时省略则按说好的报酬与实收较大者，放弃/失败/背叛时省略则按实收。明确少付、加价或免款时填写",
        )
        .optional(),
      crewPayouts: z
        .array(
          z.strictObject({ npc: z.string().min(1), paid: z.number().int().min(0).max(100000) }),
        )
        .max(6)
        .optional(),
      summary: z.string().min(1),
    })
    .describe(
      "委托结束，只写一次结果：clean 干净完成，flawed 带瑕疵完成，abandoned 提前告知放弃，failed 失败，betrayed 背叛雇主；paid 记结单当时实际到账总报酬，未收款写 0；paymentTotal 为最终应付总报酬，后续到账另写 jobPayment；有搭档时代码自动分账，故意少给才写 crewPayouts；summary 一句话总评",
    ),
  "jobs.payments": z
    .strictObject({
      id: z.string().min(1).describe("【委托】里已有的委托 id"),
      receipt: z
        .string()
        .min(1)
        .max(120)
        .describe(
          "这笔实际到账的唯一凭证 id；重提同一笔钱必须复用同一 id，不同分期用不同 id；completion 保留给结单到账",
        ),
      paid: z.number().int().min(1).max(100000).describe("本次新增到账总额，不是累计实收"),
      paymentTotal: z
        .number()
        .int()
        .min(0)
        .max(100000)
        .describe("仅雇主与玩家明确重新约定总报酬时填写，不低于累计实收")
        .optional(),
      crewPayouts: z
        .array(
          z.strictObject({ npc: z.string().min(1), paid: z.number().int().min(0).max(100000) }),
        )
        .max(6)
        .describe("仅故意克扣或另有明确分账时填写本次实付搭档数额；省略按本次新增应得分成自动分账")
        .optional(),
      summary: z.string().min(1).describe("本次到账的实际来源与缘由"),
    })
    .describe(
      "已结束委托的延迟付款、分期或尾款：只记录本次真实到账，按唯一 receipt 防重复；不改变原委托结局，不另写 money 或 loot",
    ),
  "sidegigs.sidegig": z
    .strictObject({
      action: z.enum(["enter", "win", "lose", "quit"]),
      id: z.string().min(1).describe("拳赛或赛车赛事 id"),
      vehicle: z.string().min(1).optional(),
      reason: z.string().min(1).max(80).optional(),
    })
    .describe(
      "拳赛和赛车：enter 报名（代码扣押金，要人在那里；赛车要有未报废车辆在场，多辆时明确 vehicle）；按现场实力、状态与临场条件裁决胜负，赢了写 win（代码付奖金、加声望），输了写 lose；中途不比写 quit，押金不退",
    ),
} as const;
