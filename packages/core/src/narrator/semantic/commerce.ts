import { z } from "zod";
import { NpcCreateBodyItemDefsItemSchema } from "./shared";

/** 模型语义协议的显式定义；不导入领域指令或运行时注册表。 */
export const CommerceSemantics = {
  "commerce.offer": z
    .strictObject({
      seller: z.string().min(1).max(80).describe("交易对方的商店、医生或人物稳定 id，不写玩家"),
      kind: z.enum(["item", "service", "cyberware", "gunsmith"]),
      action: z.enum([
        "buy",
        "sell",
        "service",
        "install",
        "remove",
        "repair",
        "detach",
        "convert",
      ]),
      target: z
        .string()
        .min(1)
        .max(80)
        .describe(
          "具体商品、义体或服务身份；枪匠 install/detach 写配件 id，convert 写实际武器 id；固定服务通常与 service 同名，自由服务保留具体业务 id。神经校准为 neural-calibration，成交走 cyberware calibrate",
        ),
      service: z
        .enum([
          "meal",
          "drink",
          "lodging",
          "cab",
          "info",
          "medical",
          "fine",
          "favor",
          "bd-session",
          "adult-service",
        ])
        .describe("普通服务执行类型；自由业务用 favor/info，target 保留具体业务身份。神经校准不填")
        .optional(),
      weapon: z.string().min(1).max(64).describe("枪匠报价绑定的实际随身武器 id").optional(),
      source: z.enum(["shelf", "backpack"]).describe("枪匠 install 配件来源").optional(),
      slot: z
        .enum(["muzzle", "scope", "plugin"])
        .describe("枪匠 install/detach 或精工固锁的槽位")
        .optional(),
      lock: z.boolean().describe("枪匠 install 是否顺带固锁该槽位").optional(),
      conversion: z
        .enum(["smart-link", "precision-lock"])
        .describe("枪匠 convert 的结构改造类型")
        .optional(),
      replace: z
        .string()
        .min(1)
        .describe("双方约定拆下的旧义体，或枪匠 install 同槽位旧配件 id；枪匠旧件返还背包")
        .optional(),
      part: z.string().min(1).describe("自带义体实物 id；该报价不含另一件义体的购入").optional(),
      disposition: z.enum(["keep", "sell", "scrap"]).describe("旧件明确去向").optional(),
      tradeIn: z
        .boolean()
        .describe("是否已明确约定出售旧义体；仅报价不等于玩家已授权拆卸")
        .optional(),
      id: z
        .string()
        .min(1)
        .max(80)
        .describe(
          "新报价稳定 id；并列选项各用独立 id，后报不表示撤回前报。未成交报价缺实物或必要条款时，可在现场重展确认后沿原 id、原价、原有条件补全；不能复用已使用或撤回的 id",
        ),
      price: z
        .number()
        .int()
        .min(0)
        .max(200000)
        .describe(
          "卖方明确认可的本次最终现金对价；安装已包含约定旧件折抵，不再重复减价；卖出/拆卸为玩家所得。免费必须确有赠与。",
        ),
      evidence: z
        .string()
        .min(2)
        .max(500)
        .describe(
          "独立逐字引用本轮正文中卖方报出或接受价格与完整附带条件的原话，并列选项逐项保留各自条件；可与外层 fact.evidence 复用同一句；不转述，不只引玩家出价、意向、假设或未获回应的要求",
        ),
      expiresAt: z
        .union([z.string(), z.number().int()])
        .describe("仅对方明确说了报价有效期时填写，不自行设截止时间")
        .meta({ modelDoc: "文本" })
        .optional(),
      definition: NpcCreateBodyItemDefsItemSchema.optional().describe(
        "目录外正文已展示的待售实物；item/buy 或 gunsmith/install/source:shelf，与 origin 同填、id=target；枪匠必须为 mod，不覆盖已有定义",
      ),
      origin: z
        .string()
        .trim()
        .min(1)
        .max(240)
        .optional()
        .describe(
          "该待售实物的真实来源及卖方持有依据；与 definition 同填，仅登记对方持有，不给予玩家",
        ),
      party: z
        .strictObject({ name: z.string().min(1).max(40), location: z.string().min(1) })
        .describe(
          "尚无人物卡的现场服务者，首次报价时登记姓名和当前地点；已有商店/医生/人物不用重复登记",
        )
        .optional(),
    })
    .superRefine((offer, ctx) => {
      if (offer.definition !== undefined || offer.origin !== undefined) {
        const registersItem = offer.kind === "item" && offer.action === "buy";
        const registersMod =
          offer.kind === "gunsmith" && offer.action === "install" && offer.source === "shelf";
        if (!registersItem && !registersMod)
          ctx.addIssue({
            code: "custom",
            path: ["definition"],
            message: "待售实物仅用于 item/buy 或 gunsmith/install/source:shelf 报价",
          });
        if (registersMod && offer.definition !== undefined && offer.definition.kind !== "mod")
          ctx.addIssue({
            code: "custom",
            path: ["definition", "kind"],
            message: "枪匠直装报价只能登记真实改装件 mod",
          });
        if (offer.definition === undefined || offer.origin === undefined)
          ctx.addIssue({
            code: "custom",
            path: [offer.definition === undefined ? "definition" : "origin"],
            message: "登记卖方待售实物必须同时填写 definition 与 origin",
          });
        if (offer.definition !== undefined && offer.definition.id !== offer.target)
          ctx.addIssue({
            code: "custom",
            path: ["definition", "id"],
            message: "待售实物 definition.id 必须与报价 target 一致",
          });
      }
    })
    .describe(
      "保存对方已认可的报价，不扣款、不交货、不代表玩家接受。后续成交引用 offer id；未成交的报价会持续保留。",
    ),
  "commerce.withdraw": z.strictObject({
    id: z.string().min(1),
    evidence: z.string().min(2).max(500).describe("本轮正文中对方明确撤回报价的原文"),
  }),
  "commerce.service": z
    .strictObject({
      id: z.string().min(1).max(80).describe("本次在场服务的稳定会话 id"),
      action: z.enum(["start", "pause", "resume", "finish", "exit"]),
      seller: z.string().min(1).max(80).describe("start 时填场所或提供者 id").optional(),
      service: z
        .enum(["bd-session", "adult-service"])
        .describe("start 时填服务类型：bd-session 店内超梦，adult-service 成年从业者服务")
        .optional(),
      subject: z
        .string()
        .min(1)
        .max(80)
        .describe("可选：具体服务者人物 id（如云顶玩偶/扭扭街性偶）或作品 id")
        .optional(),
      note: z.string().min(1).max(240).describe("可选：简短现场备注或结束方式").optional(),
    })
    .describe(
      "轻量记录正在进行的会所/街头服务会话（开始、暂停、恢复、结束或中止）；不另扣款，时间随 world 正常推进。",
    ),
  "logistics.route": z.strictObject({
    location: z
      .string()
      .min(1)
      .describe("受到封锁或已经恢复通行的具体已知地点/道路 id，只影响途经它的供货"),
    blocked: z.boolean(),
    reason: z.string().min(1).max(240),
    evidence: z
      .string()
      .min(2)
      .max(500)
      .describe("逐字引用本轮正文或已记录城市事件里实际封锁/恢复通行的证据"),
    sourceEvent: z
      .string()
      .min(1)
      .describe("依据已有城市事件时填该事件 id；不能把无关新闻推成全城封锁")
      .optional(),
  }),
} as const;
