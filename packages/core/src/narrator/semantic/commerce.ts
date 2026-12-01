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
          "这一件商品、义体或服务的 id；一份报价对应一次单件交付。神经校准固定为 neural-calibration，kind:service、action:service，成交仍用 cyberware calibrate",
        ),
      replace: z
        .string()
        .min(1)
        .describe("安装义体需要替换时，双方明确约定拆下的旧义体 id")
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
          "新报价的稳定 id；仅未成交报价缺失实物时，可在现场重新展示后沿用原 id、原价和原条件，附 definition 与 origin 补全；不能复用已用过或撤回的 id",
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
          "逐字引用本轮正文中对方报出或接受价格与交易条件的原话；不能只引用玩家出价、意向、假设或未获回应的要求",
        ),
      expiresAt: z
        .union([z.string(), z.number().int()])
        .describe("仅对方明确说了报价有效期时填写，不自行设截止时间")
        .meta({ modelDoc: "文本" })
        .optional(),
      definition: NpcCreateBodyItemDefsItemSchema.optional().describe(
        "目录外且正文明确展示的待售实物首次登记定义；仅 item/buy，与 origin 同填，id 必须等于 target，不覆盖已有定义",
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
        if (offer.kind !== "item" || offer.action !== "buy")
          ctx.addIssue({
            code: "custom",
            path: ["definition"],
            message: "只有物品买入报价（kind=item、action=buy）可以登记卖方待售实物",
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
