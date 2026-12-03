import { z } from "zod";
import { type Service, ServiceSchema } from "../economy/schema";
import { ItemDefSchema, type ModSlot, ModSlotSchema } from "../inventory/schema";
import { GameTimeSchema } from "../world/schema";

/** 轻量在场服务会话：记录场所、服务者/作品与进行状态，不强制五元组报价表单。 */
export const ServiceSessionSchema = z.object({
  id: z.string().min(1),
  seller: z.string().min(1),
  service: z.enum(["bd-session", "adult-service"]),
  subject: z.string().min(1).nullable().default(null),
  location: z.string().min(1),
  startedAt: z.number().int(),
  status: z.enum(["active", "paused", "finished", "exited"]),
  note: z.string().max(240).optional(),
});
export type ServiceSession = z.infer<typeof ServiceSessionSchema>;

export const QuoteTermsSchema = z.object({
  seller: z.string().trim().min(1).max(80).describe("交易对方的商店、医生或人物稳定 id，不写玩家"),
  kind: z.enum(["item", "service", "cyberware", "gunsmith"]),
  action: z.enum(["buy", "sell", "service", "install", "remove", "repair", "detach", "convert"]),
  target: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .describe(
      "具体商品、义体或服务身份；枪匠 install/detach 写改装件 id，convert 写实际武器 id。固定服务通常与 service 同名，自由服务可用独立业务 id。神经校准固定 neural-calibration、不填 service，成交走 cyberware calibrate",
    ),
  service: ServiceSchema.optional().describe(
    "普通服务的执行类型；自由剧情服务用 favor/info，target 保留具体业务身份。神经校准不填",
  ),
  weapon: z.string().min(1).max(64).optional().describe("枪匠报价对应的实际随身武器 id"),
  source: z.enum(["shelf", "backpack"]).optional().describe("枪匠 install 配件来源，必须明确"),
  slot: ModSlotSchema.optional().describe("枪匠 install/detach 或精工固锁的实际槽位"),
  lock: z.boolean().optional().describe("枪匠 install 是否顺带固锁，必须明确 true/false"),
  conversion: z
    .enum(["smart-link", "precision-lock"])
    .optional()
    .describe("枪匠 convert 的明确结构改造类型"),
  replace: z
    .string()
    .min(1)
    .optional()
    .describe("双方约定拆下的旧义体或枪匠 install 同槽旧配件 id；枪匠旧配件返还背包"),
  part: z.string().min(1).optional().describe("自带义体实物 id；该报价不含另一件义体的购入"),
  disposition: z.enum(["keep", "sell", "scrap"]).optional().describe("旧件明确去向"),
  tradeIn: z
    .boolean()
    .default(false)
    .describe("是否已明确约定出售旧义体；仅报价不等于玩家已授权拆卸"),
});

export const AgreedQuoteSchema = QuoteTermsSchema.extend({
  id: z.string().min(1).max(80),
  price: z.number().int().min(0).max(200_000),
  evidence: z.string().trim().min(2).max(500),
  at: z.number().int(),
  expiresAt: z.number().int().nullable(),
  status: z.enum(["offered", "used", "withdrawn"]),
});
export type AgreedQuote = z.infer<typeof AgreedQuoteSchema>;

/** 保存报价与执行选择器共用的条款；旧记录缺项仅可重新确认，不能猜条件成交。 */
export interface QuoteTermsInput {
  readonly seller: string;
  readonly kind: AgreedQuote["kind"];
  readonly action: AgreedQuote["action"];
  readonly target: string;
  readonly service?: Service | undefined;
  readonly replace?: string | undefined;
  readonly tradeIn?: boolean | undefined;
  readonly part?: string | undefined;
  readonly disposition?: "keep" | "sell" | "scrap" | undefined;
  readonly weapon?: string | undefined;
  readonly source?: "shelf" | "backpack" | undefined;
  readonly slot?: ModSlot | undefined;
  readonly lock?: boolean | undefined;
  readonly conversion?: "smart-link" | "precision-lock" | undefined;
}

/** 固定服务的执行类型可由同名身份无歧义推出；不补未知服务或历史枪匠条件。 */
export function canonicalQuoteTerms<T extends Pick<QuoteTermsInput, "kind" | "target" | "service">>(
  terms: T,
): T & { readonly service?: Service | undefined } {
  if (terms.kind !== "service" || terms.target === "neural-calibration") return terms;
  const known = ServiceSchema.safeParse(terms.target);
  return terms.service === undefined && known.success ? { ...terms, service: known.data } : terms;
}

/** 缺项允许重确认；双方已有条款的冲突不能伪装成登记缺项恢复。 */
export function quoteTermsConflict(a: QuoteTermsInput, b: QuoteTermsInput): boolean {
  a = canonicalQuoteTerms(a);
  b = canonicalQuoteTerms(b);
  if (a.seller !== b.seller || a.kind !== b.kind || a.action !== b.action || a.target !== b.target)
    return true;
  const optional = [
    "service",
    "replace",
    "tradeIn",
    "part",
    "disposition",
    "weapon",
    "source",
    "slot",
    "lock",
    "conversion",
  ] as const;
  return optional.some((key) => a[key] !== undefined && b[key] !== undefined && a[key] !== b[key]);
}

/** 新报价必须可执行；持久化 schema 仍容许旧缺项，以便明确报错并在现场补确认。 */
export function quoteTermsIssue(raw: QuoteTermsInput): string | undefined {
  const terms = canonicalQuoteTerms(raw);
  const valid =
    terms.kind === "item"
      ? ["buy", "sell"]
      : terms.kind === "service"
        ? ["service"]
        : terms.kind === "gunsmith"
          ? ["install", "detach", "convert"]
          : ["buy", "install", "remove", "repair"];
  if (!valid.includes(terms.action)) return "报价种类与交易动作不一致";
  if (terms.kind !== "service" && terms.service !== undefined)
    return "只有普通服务报价填写 service 执行类型";
  if (terms.kind === "service") {
    if (terms.target === "neural-calibration") {
      if (terms.service !== undefined) return "神经校准报价不填写普通服务 service";
    } else {
      if (terms.service === undefined) return "服务报价缺少可执行的 service 类型，需现场重新确认";
      if (!["favor", "info"].includes(terms.service) && terms.target !== terms.service)
        return "只有 favor/info 自由服务可使用独立业务 target";
    }
  }
  if (
    terms.kind !== "cyberware" &&
    (terms.tradeIn || terms.part !== undefined || terms.disposition !== undefined)
  )
    return "只有义体报价可以约定实物、旧件去向或折抵";
  if (terms.kind !== "cyberware" && terms.kind !== "gunsmith" && terms.replace !== undefined)
    return "只有义体或枪匠安装报价可以约定 replace";
  const hasGunTerms = [terms.weapon, terms.source, terms.slot, terms.lock, terms.conversion].some(
    (value) => value !== undefined,
  );
  if (terms.kind !== "gunsmith")
    return hasGunTerms ? "只有枪匠报价填写武器、来源、槽位、固锁与结构改造条件" : undefined;
  if (terms.weapon === undefined) return "枪匠报价缺少实际武器 weapon，需现场重新确认";
  if (terms.action === "install") {
    if (terms.source === undefined || terms.slot === undefined || terms.lock === undefined)
      return "枪匠安装报价缺少 source/slot/lock 完整条件，需现场重新确认";
    if (terms.conversion !== undefined) return "枪匠安装不填写 conversion";
  } else if (terms.action === "detach") {
    if (terms.slot === undefined) return "枪匠拆卸报价缺少实际 slot，需现场重新确认";
    if (
      terms.source !== undefined ||
      terms.lock !== undefined ||
      terms.conversion !== undefined ||
      terms.replace !== undefined
    )
      return "枪匠拆卸不填写来源、替换、固锁或结构改造条件";
  } else {
    if (terms.target !== terms.weapon) return "枪匠结构改造 target 必须是实际武器 weapon";
    if (terms.conversion === undefined) return "枪匠改造报价缺少 conversion，需现场重新确认";
    if (terms.source !== undefined || terms.lock !== undefined || terms.replace !== undefined)
      return "枪匠结构改造不填写来源、替换或安装固锁条件";
    if (terms.conversion === "precision-lock" && terms.slot === undefined)
      return "精工固锁报价缺少实际 slot，需现场重新确认";
    if (terms.conversion === "smart-link" && terms.slot !== undefined)
      return "智能靶向联锁不使用常规改装槽位";
  }
  return undefined;
}

export const PartySchema = z.object({
  id: z.string().min(1).max(80),
  name: z.string().trim().min(1).max(40),
  location: z.string().min(1),
});

export const CommerceStateSchema = z.object({
  quotes: z.record(z.string(), AgreedQuoteSchema).default({}),
  parties: z.record(z.string(), PartySchema).default({}),
  sessions: z.record(z.string(), ServiceSessionSchema).default({}),
});
export type CommerceState = z.infer<typeof CommerceStateSchema>;

export const OfferCommandSchema = QuoteTermsSchema.extend({
  type: z.literal("commerce.offer"),
  id: z
    .string()
    .min(1)
    .max(80)
    .describe(
      "新报价的稳定 id；并列选项各用独立 id，后报不表示撤回前报。未成交报价缺实物或必要条款时可在现场重展确认后沿原 id、原价、原有条件补全；不能复用已用过或撤回的 id",
    ),
  price: z
    .number()
    .int()
    .min(0)
    .max(200_000)
    .describe(
      "卖方明确认可的本次最终现金对价；安装已包含约定旧件折抵，不再重复减价；卖出/拆卸为玩家所得。免费必须确有赠与。",
    ),
  evidence: z
    .string()
    .trim()
    .min(2)
    .max(500)
    .describe(
      "逐字引用本轮正文中对方报出或接受价格与完整附带条件的原话，并列选项逐项保留各自条件；不能只引用玩家出价、意向、假设或未获回应的要求",
    ),
  expiresAt: GameTimeSchema.optional().describe("仅对方明确说了报价有效期时填写，不自行设截止时间"),
  definition: ItemDefSchema.optional().describe(
    "目录外且正文明确展示的待售实物定义；item/buy 或 gunsmith/install/source:shelf，与 origin 同填、id=target；枪匠必须为 mod，不覆盖已有定义",
  ),
  origin: z
    .string()
    .trim()
    .min(1)
    .max(240)
    .optional()
    .describe("该待售实物的真实来源及卖方持有依据；与 definition 同填，仅登记对方持有，不给予玩家"),
  party: z
    .object({ name: z.string().trim().min(1).max(40), location: z.string().min(1) })
    .optional()
    .describe(
      "尚无人物卡的现场服务者，首次报价时登记姓名和当前地点；已有商店/医生/人物不用重复登记",
    ),
})
  .superRefine((offer, ctx) => {
    const termsIssue = quoteTermsIssue(offer);
    if (termsIssue) ctx.addIssue({ code: "custom", message: termsIssue });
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
      if (registersMod && offer.definition !== undefined && offer.definition.kind !== "mod")
        ctx.addIssue({
          code: "custom",
          path: ["definition", "kind"],
          message: "枪匠直装报价只能登记真实改装件 mod",
        });
    }
  })
  .describe(
    "保存对方已认可的报价，不扣款、不交货、不代表玩家接受。后续成交引用 offer id；未成交的报价会持续保留。",
  );

export const WithdrawOfferSchema = z.object({
  type: z.literal("commerce.withdraw"),
  id: z.string().min(1),
  evidence: z.string().trim().min(2).max(500).describe("本轮正文中对方明确撤回报价的原文"),
});

export const UsedOfferSchema = z.object({
  type: z.literal("commerce.used"),
  id: z.string().min(1),
});

export const ServiceCommandSchema = z
  .object({
    type: z.literal("commerce.service"),
    id: z.string().min(1).max(80).describe("本次在场服务的稳定会话 id"),
    action: z.enum(["start", "pause", "resume", "finish", "exit"]),
    seller: z.string().min(1).max(80).optional().describe("start 时填场所或提供者 id"),
    service: z
      .enum(["bd-session", "adult-service"])
      .optional()
      .describe("start 时填服务类型：bd-session 店内超梦，adult-service 成年从业者服务"),
    subject: z
      .string()
      .min(1)
      .max(80)
      .optional()
      .describe("可选：具体服务者人物 id（如云顶玩偶/扭扭街性偶）或作品 id"),
    note: z.string().trim().min(1).max(240).optional().describe("可选：简短现场备注或结束方式"),
  })
  .describe(
    "轻量记录正在进行的会所/街头服务会话（开始、暂停、恢复、结束或中止）；不另扣款，时间随 world 正常推进。",
  );
export type ServiceCommand = z.infer<typeof ServiceCommandSchema>;

export type CommerceCommand =
  | z.infer<typeof OfferCommandSchema>
  | z.infer<typeof WithdrawOfferSchema>
  | ServiceCommand;
export type CommerceInternal = z.infer<typeof UsedOfferSchema>;
