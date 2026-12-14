import { z } from "zod";
import { stateOf } from "../domains";
import type { WorldState } from "../kernel/world";
import {
  invalidQuote,
  type NarratedPurchase,
  type QuoteFailure,
  quoteTermsConflict,
  quoteTermsIssue,
  recoverableQuote,
} from "../systems/commerce/quotes";
import { CommerceStateSchema } from "../systems/commerce/schema";
import { quoteCyberware } from "../systems/cyberware/quote";
import { cyberwareSettlement, quoteCyberwareService } from "../systems/cyberware/service";
import {
  EconomyStateSchema,
  isBigSpend,
  MONEY_CAP,
  ServiceSchema,
} from "../systems/economy/schema";
import { HealthStateSchema } from "../systems/health/schema";
import { gunsmithSettlement, quoteGunsmith } from "../systems/inventory/gunsmith";
import { quoteTrade } from "../systems/inventory/trade";
import { membershipBlock, quoteTraumaMembership, TraumaStateSchema } from "../systems/trauma";
import { TravelStateSchema } from "../systems/travel/schema";
import { quoteVehicleSale, vehicleCatalog } from "../systems/travel/vehicles";
import { formatGameTime } from "../systems/world";

/** 从正文账目核对交易对象、价格和实际交付条件。 */
export const BuyProposalSchema = z
  .object({
    item: z
      .string()
      .min(1)
      .optional()
      .describe("买卖物品写物品表里的 id；买车写车型 id，卖车写名下具体车辆 id"),
    action: z.enum(["buy", "sell"]).optional().describe("物品或车辆买入、卖出；不写时为 buy"),
    cyberware: z
      .string()
      .min(1)
      .optional()
      .describe("安装、拆卸或修理的义体 id；不与 item/service 同写"),
    with: z
      .string()
      .min(1)
      .optional()
      .describe("实际交易对方的商店/人物 id；义体服务写医生 id。不能因为在店里就猜第一家"),
    destination: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe("仅玩家明确先前往某处再成交时写目标地点 id；不能为了交易擅自补出行"),
    offer: z
      .string()
      .min(1)
      .optional()
      .describe("沿用已谈妥报价写稳定 id；其已保存条款可补齐缺项，不能覆盖明确的新条件"),
    operation: z
      .enum(["buy", "install", "remove", "repair", "repay", "calibrate"])
      .optional()
      .describe(
        "义体操作；calibrate 为神经校准维护，指定 with 医生，可引用神经校准报价 offer，不填 cyberware、service 或换件条件",
      ),
    part: z
      .string()
      .min(1)
      .optional()
      .describe("已持有的未安装义体实物 ID，安装或维修自带件时填写"),
    disposition: z
      .enum(["keep", "sell", "scrap"])
      .optional()
      .describe("玩家授权的旧件去向：保留、出售、报废"),
    startAt: z
      .number()
      .int()
      .optional()
      .describe("本轮已确认的开始游戏分钟，由共同报价供给正文与抽取"),
    serviceOrder: z.string().min(1).optional().describe("义体服务订单 id；普通一次完成操作不填"),
    serviceAction: z.enum(["book", "start", "complete", "resume", "cancel"]).optional(),
    scheduledAt: z.number().int().optional().describe("预约开始游戏分钟，仅预约操作填写"),
    replace: z.string().min(1).optional().describe("玩家明确同意拆下的旧义体或枪匠同槽旧配件 id"),
    armSide: z
      .enum(["left", "right", "both"])
      .optional()
      .describe("玩家确认的手臂义体安装侧别：left 左臂、right 右臂、both 双臂同款"),
    tradeIn: z.boolean().optional().describe("玩家明确同意出售旧件时才为 true"),
    credit: z.boolean().optional().describe("玩家明确申请赊账时才为 true"),
    service: ServiceSchema.optional().describe(
      "买服务写：meal 吃一顿，drink 一杯酒，lodging 住一晚，cab 打车，info 买情报，medical 看伤，fine 罚款，favor 打点/破译/办事/定金或尾款，bd-session 店内超梦，adult-service 成年从业者服务",
    ),
    serviceTarget: z
      .string()
      .min(1)
      .max(80)
      .optional()
      .describe("具体服务身份，沿报价 target；自由业务与 service:favor/info 分开，固定服务可省略"),
    amount: z
      .number()
      .int()
      .min(1)
      .max(MONEY_CAP)
      .optional()
      .describe(
        "普通交易和服务按本轮正文实际成交金额填写。沿用已有 offer 时金额须与对应条款一致。",
      ),
    gunsmith: z
      .enum(["install", "detach", "convert"])
      .optional()
      .describe("枪匠工坊服务类型；不与 item/service/cyberware 同写"),
    trauma: z
      .enum(["join", "renew", "upgrade"])
      .optional()
      .describe(
        "创伤小组会籍：join 新办，renew 续期，upgrade 银卡升白金；询价、退会和救援不填 buy",
      ),
    tier: z.enum(["silver", "platinum"]).optional().describe("创伤小组会籍档位；新办时必填"),
    weapon: z.string().min(1).optional().describe("枪匠工坊改装的随身武器 id"),
    mod: z.string().min(1).optional().describe("枪匠工坊安装或拆除的改装件 id"),
    slot: z.enum(["muzzle", "scope", "plugin"]).optional().describe("枪匠工坊拆除或精工固锁的槽位"),
    source: z
      .enum(["shelf", "backpack"])
      .optional()
      .describe("枪匠安装改装件的来源：shelf 商店货架购买，backpack 玩家背包自带件"),
    lock: z.boolean().optional().describe("是否在安装时顺带由枪匠精工固锁该槽位"),
    conversion: z
      .enum(["smart-link", "precision-lock"])
      .optional()
      .describe("枪匠结构改造类型：smart-link 智能靶向联锁，precision-lock 槽位精工固锁"),
  })
  .refine(
    (b) =>
      (b.offer !== undefined &&
        [b.item, b.service, b.cyberware, b.gunsmith, b.trauma, b.operation, b.serviceAction].every(
          (v) => v === undefined,
        )) ||
      [b.item, b.service, b.cyberware, b.gunsmith, b.trauma].filter((v) => v !== undefined)
        .length ===
        (b.operation === "repay" ||
        b.operation === "calibrate" ||
        (b.serviceAction && b.serviceAction !== "book")
          ? 0
          : 1),
    {
      message:
        "item、service、cyberware、gunsmith、trauma 写一个；义体还款或神经校准只写 operation:repay/calibrate 与 with",
    },
  )
  .refine((b) => b.action !== "sell" || b.item !== undefined, {
    message: "action:sell 用于物品或名下车辆；义体拆卸写 operation:remove",
  })
  .refine(
    (b) =>
      b.operation === undefined ||
      b.operation === "repay" ||
      b.operation === "calibrate" ||
      b.cyberware !== undefined,
    { message: "buy、install、remove、repair 需要指定 cyberware" },
  )
  .refine((b) => b.gunsmith === undefined || b.weapon !== undefined || b.offer !== undefined, {
    message: "枪匠工坊服务需要指定随身武器 weapon 或引用已保存 weapon 的 offer",
  })
  .refine(
    (b) => b.serviceTarget === undefined || b.service !== undefined || b.offer !== undefined,
    {
      message: "serviceTarget 仅用于具体付费服务或引用服务报价",
    },
  )
  .refine((b) => (b.serviceAction !== undefined) === (b.serviceOrder !== undefined), {
    message: "服务订单操作必须同时给出 serviceOrder 与 serviceAction",
  })
  .refine((b) => b.trauma !== "join" || b.tier !== undefined, {
    message: "新办创伤小组会籍必须指定 tier（silver 或 platinum）",
  })
  .refine((b) => b.tier === undefined || b.trauma !== undefined, {
    message: "tier 仅用于创伤小组会籍",
  })
  .refine(
    (b) =>
      b.amount === undefined ||
      ((b.item !== undefined || b.service !== undefined || b.offer !== undefined) &&
        b.cyberware === undefined &&
        b.gunsmith === undefined &&
        b.trauma === undefined &&
        b.operation === undefined &&
        b.serviceAction === undefined &&
        b.serviceOrder === undefined),
    { path: ["amount"], message: "amount 仅用于普通物品买卖或服务消费，不用于其他专用交易" },
  )
  .refine((b) => b.armSide === undefined || b.cyberware !== undefined, {
    message: "armSide 仅用于指定型号的义体交易",
  })
  .refine(
    (b) =>
      !["repay", "calibrate"].includes(b.operation ?? "") ||
      (b.part === undefined &&
        b.replace === undefined &&
        b.tradeIn !== true &&
        b.credit !== true &&
        b.disposition === undefined &&
        b.serviceOrder === undefined &&
        b.scheduledAt === undefined &&
        (b.operation !== "repay" || b.offer === undefined)),
    {
      message:
        "还款和神经校准不填实物、换件、旧件处置、赊账或分阶段订单；校准可引用已确认的神经校准 offer，还款不引用 offer",
    },
  );
export type BuyProposal = z.infer<typeof BuyProposalSchema>;

export const MAX_RECALL = 3;

/** 要玩家先确认的大额花费 */
export interface BigSpend {
  readonly label: string;
  readonly price: number;
  /** 身上现有的欧元 */
  readonly eddies: number;
  /** 服务端绑定确认的具体交易与金额，不向界面新增字段。 */
  readonly quoteKey: string;
}

export type PurchaseQuote =
  | {
      readonly ok: true;
      readonly label: string;
      readonly price: number;
      readonly quoteKey: string;
      readonly detail: string;
      readonly income?: number;
      readonly settlement?: NarratedPurchase;
    }
  | QuoteFailure;

/** 与货架和成交共用报价；只读，不因查询价格而交付、扣款或消费报价。 */
export function purchaseQuote(
  world: WorldState,
  data: Readonly<Record<string, unknown>>,
  buy: BuyProposal,
  options: { narrated?: boolean } = {},
): PurchaseQuote {
  if (buy.action === "sell" && buy.item !== undefined) {
    const vehicle = TravelStateSchema.parse(stateOf(world, "travel")).vehicles.find(
      (owned) => owned.id === buy.item,
    );
    if (vehicle) {
      if (buy.amount !== undefined || buy.offer !== undefined)
        return invalidQuote("车辆出售按车况统一报价，不填写 amount 或普通物品 offer");
      const quote = quoteVehicleSale(vehicle, {
        data,
        read: <T>(id: string) => stateOf<T>(world, id),
      });
      if (!quote.ok) return quote;
      return {
        ok: true,
        label: quote.label,
        price: 0,
        income: quote.payout,
        quoteKey: JSON.stringify(["vehicle", "sell", vehicle.id, quote.payout, buy.destination]),
        detail: `${quote.label}（${vehicle.id}）：出售后玩家所得 ${quote.payout} 欧元；车辆由代码过户移出名下，不另列物品移除或现金收入`,
      };
    }
    if (vehicleCatalog(data).has(buy.item))
      return invalidQuote("卖车须指定名下具体车辆 id，不能使用车型 id");
  }
  let aliasedTrade: ReturnType<typeof quoteTrade> | undefined;
  if (buy.offer !== undefined) {
    const quote = CommerceStateSchema.parse(stateOf(world, "commerce") ?? {}).quotes[buy.offer];
    if (quote?.status === "offered" && (quote.expiresAt === null || quote.expiresAt > world.time)) {
      const kind =
        buy.item !== undefined
          ? "item"
          : buy.gunsmith !== undefined
            ? "gunsmith"
            : buy.cyberware !== undefined
              ? "cyberware"
              : buy.service !== undefined || buy.operation === "calibrate"
                ? "service"
                : quote.kind;
      const action =
        buy.gunsmith ??
        (buy.operation === "calibrate" || buy.operation === "repay" ? "service" : buy.operation) ??
        (buy.item !== undefined
          ? (buy.action ?? "buy")
          : kind === "service"
            ? "service"
            : quote.action);
      const target =
        buy.item ??
        buy.cyberware ??
        (buy.operation === "calibrate"
          ? "neural-calibration"
          : kind === "gunsmith"
            ? (((buy.gunsmith ?? quote.action) === "convert" ? buy.weapon : buy.mod) ??
              quote.target)
            : (buy.serviceTarget ?? quote.target));
      let seller = buy.with ?? quote.seller;
      if (
        seller !== quote.seller &&
        buy.with !== undefined &&
        (buy.item !== undefined || buy.service !== undefined) &&
        buy.cyberware === undefined &&
        buy.gunsmith === undefined &&
        buy.trauma === undefined &&
        buy.operation === undefined &&
        buy.serviceAction === undefined &&
        (buy.item === undefined || !vehicleCatalog(data).has(buy.item))
      ) {
        // 经营方与明确人员可能共用报价，卖方别名只能由实际交易规则确认。
        aliasedTrade = quoteTrade(world, data, {
          action: buy.service ? "service" : (buy.action ?? "buy"),
          item: buy.item,
          service: buy.service,
          serviceTarget: buy.serviceTarget,
          with: buy.with,
          offer: buy.offer,
          amount: buy.amount,
        });
        if (!aliasedTrade.ok) return aliasedTrade;
        seller = quote.seller;
      }
      if (
        quoteTermsConflict(quote, {
          seller,
          kind,
          action,
          target,
          service: buy.service,
          replace: buy.replace,
          tradeIn: buy.tradeIn,
          part: buy.part,
          disposition: buy.disposition,
          weapon: buy.weapon,
          source: buy.source,
          slot: buy.slot,
          lock: buy.lock,
          conversion: buy.conversion,
        }) ||
        (buy.amount !== undefined && buy.amount !== quote.price)
      )
        return invalidQuote("明确指定的交易对象、金额或条件与原报价不一致，需要重新确认新报价");
      const issue = quoteTermsIssue(quote);
      if (issue)
        return recoverableQuote(`原报价缺少可核验的交易条款，需要对方在现场重新确认：${issue}`);
    }
    if (
      [buy.item, buy.service, buy.cyberware, buy.gunsmith, buy.operation].every(
        (value) => value === undefined,
      )
    )
      return invalidQuote("引用的报价不存在、不能使用或不能唯一确定交易种类");
  }
  if (buy.trauma !== undefined) {
    const blocked = membershipBlock(
      HealthStateSchema.parse(stateOf(world, "health")).condition,
      (stateOf(world, "combat") as { active: unknown }).active !== null,
    );
    if (blocked) return { ok: false, reason: blocked };
    const state = TraumaStateSchema.parse(stateOf(world, "trauma") ?? {});
    const quote = quoteTraumaMembership(state, buy.trauma, buy.tier, world.time);
    if (!quote.ok) return quote;
    const eddies = EconomyStateSchema.parse(stateOf(world, "economy")).eddies;
    if (quote.price > MONEY_CAP) return invalidQuote("会籍报价超过单笔现金结算范围");
    if (quote.price > eddies)
      return { ok: false, reason: `${quote.label}需要 ${quote.price} 欧元，身上只有 ${eddies}` };
    return {
      ok: true,
      label: quote.label,
      price: quote.price,
      quoteKey: JSON.stringify(["trauma", buy.trauma, quote.tier, quote.price, buy.destination]),
      detail: `${quote.label}：应付 ${quote.price} 欧元；${buy.trauma === "upgrade" ? "按剩余保障期补差价，每 30 天 4,000 欧元，不足一期按一期，保留现有到期日" : buy.trauma === "renew" ? "从现有到期日顺延 30 天" : "成交后保障 30 天"}，预计到期 ${formatGameTime(quote.paidUntil)}；扣款和会籍由同一笔创伤小组指令结算，不另记 money 或 medical 服务`,
    };
  }
  if (buy.serviceAction && buy.serviceOrder) {
    const request =
      buy.serviceAction === "book" && buy.with
        ? {
            action: buy.operation ?? "install",
            doc: buy.with,
            id: buy.cyberware,
            part: buy.part,
            replace: buy.replace,
            armSide: buy.armSide,
            disposition: buy.disposition,
            tradeIn: buy.tradeIn,
            credit: buy.credit,
            offer: buy.offer,
          }
        : undefined;
    const result = quoteCyberwareService(world, data, {
      action: buy.serviceAction,
      id: buy.serviceOrder,
      request,
      scheduledAt: buy.scheduledAt,
      startAt: buy.startAt,
    });
    if (!result.ok) return result;
    return {
      ok: true,
      label: result.quote?.name ?? `义体服务 ${buy.serviceOrder}`,
      price: result.price,
      detail: result.detail,
      settlement: result.settlement,
      quoteKey: JSON.stringify(["cyberware.service", result.settlement, buy.destination]),
    };
  }
  if (buy.cyberware !== undefined || buy.operation === "repay" || buy.operation === "calibrate") {
    if (!buy.with) return invalidQuote("义体交易缺少医生 id");
    const result = quoteCyberware(world, data, {
      action: buy.operation ?? "install",
      doc: buy.with,
      id: buy.cyberware,
      replace: buy.replace,
      armSide: buy.armSide,
      tradeIn: buy.tradeIn,
      credit: buy.credit,
      offer: buy.offer,
      part: buy.part,
      disposition: buy.disposition,
      startAt: buy.startAt,
    });
    if (!result.ok) return result;
    const q = result.quote;
    if (q.blocked) return { ok: false, reason: q.blocked };
    if (q.startsAt > world.time && q.action !== "repay")
      return { ok: false, reason: "还没到服务开始时间；须实际等到约定时刻才能付款开始" };
    return {
      ok: true,
      label: q.name,
      price: q.cash,
      quoteKey: JSON.stringify([
        "cyberware",
        q.doc,
        q.action,
        q.id,
        q.price,
        q.tradeIn,
        q.total,
        q.cash,
        q.credit,
        q.receive,
        q.replaces?.id,
        buy.tradeIn === true,
        buy.credit === true,
        q.offer,
        buy.destination,
        q.part,
        q.disposition,
        q.providerId,
        q.startsAt,
        q.endsAt,
        q.stockRevision,
        q.debtDue,
        buy.armSide,
      ]),
      detail: `${q.docName} ${q.name}：${q.action === "remove" && q.disposition === "sell" ? `经玩家明确授权拆卸回收，玩家所得 ${q.receive} 欧元` : `应付 ${q.total} 欧元，本次现金 ${q.cash}${q.credit ? `、赊欠 ${q.credit}` : ""}`}${q.replaces ? `；已授权旧件 ${q.replaces.name} 去向 ${q.disposition}` : ""}${buy.armSide ? `；已授权安装侧别 ${buy.armSide}` : ""}${q.part ? `；自带实物 ${q.part}` : ""}${q.offer ? `；报价 ${q.offer}` : ""}；服务人员 ${q.provider}；起止 ${q.startsAt}—${q.endsAt}，正文使用此时刻，不能再次累加耗时${q.action === "calibrate" ? "；完成后统一扣款并续期 14 天神经维护，不另记 favor/medical/trade 或重复校准" : ""}`,
      settlement: cyberwareSettlement(q, {
        action: q.action,
        doc: q.doc,
        replace: buy.replace,
        armSide: buy.armSide,
        credit: buy.credit,
      }),
    };
  }
  if (buy.gunsmith !== undefined) {
    if (!buy.with) return invalidQuote("枪匠服务缺少商店 id");
    if (!buy.weapon) return invalidQuote("枪匠服务缺少随身武器 id");
    const result = quoteGunsmith(world, data, {
      shop: buy.with,
      action: buy.gunsmith,
      weapon: buy.weapon,
      mod: buy.mod,
      slot: buy.slot,
      source: buy.source,
      replace: buy.replace,
      lock: buy.lock,
      conversion: buy.conversion,
      offer: buy.offer,
    });
    if (!result.ok) return result;
    const q = result.quote;
    if (q.blocked) return { ok: false, reason: q.blocked };
    return {
      ok: true,
      label: q.label,
      price: q.total,
      quoteKey: JSON.stringify([
        "gunsmith",
        q.shop,
        q.action,
        q.weapon,
        q.mod,
        q.slot,
        q.source,
        q.replaces?.id,
        q.lock,
        q.conversion,
        q.total,
        q.offer,
        buy.destination,
      ]),
      detail: `${q.shopName} ${q.label}：应付 ${q.total} 欧元（配件费 ${q.partsFee}，工时费 ${q.serviceFee}）${q.replaces ? `；换下 ${q.replaces.name} 退回背包` : ""}${q.offer ? `；报价 ${q.offer}` : ""}`,
      settlement: gunsmithSettlement(q),
    };
  }
  if (buy.item !== undefined && vehicleCatalog(data).has(buy.item)) {
    if (buy.amount !== undefined) return invalidQuote("购车使用车型报价，不填写 amount");
    const car = vehicleCatalog(data).get(buy.item) as { name: string; price: number };
    const price = car.price;
    if (!Number.isSafeInteger(price) || price <= 0 || price > MONEY_CAP)
      return invalidQuote("车辆价格超出当前单笔现金结算范围");
    const eddies = EconomyStateSchema.parse(stateOf(world, "economy")).eddies;
    if (price > eddies)
      return { ok: false, reason: `欧元不够：${car.name}要 ${price} 欧元，身上只有 ${eddies}` };
    return {
      ok: true,
      label: car.name,
      price,
      quoteKey: JSON.stringify(["vehicle", "buy", buy.item, price, buy.destination]),
      detail: `${car.name}：${price} 欧元`,
    };
  }
  if (!buy.with) return invalidQuote("交易意图缺少对方 id，不能将字段缺项解释成人物拒售");
  const action = buy.service ? "service" : (buy.action ?? "buy");
  const q =
    aliasedTrade ??
    quoteTrade(
      world,
      data,
      {
        action,
        item: buy.item,
        service: buy.service,
        serviceTarget: buy.serviceTarget,
        with: buy.with,
        offer: buy.offer,
        amount: buy.amount,
      },
      options,
    );
  if (!q.ok) return q;
  return {
    ok: true,
    label: q.label,
    price: action === "sell" ? 0 : q.price,
    quoteKey: JSON.stringify([
      buy.service ? "service" : "item",
      action,
      q.counterparty,
      q.target,
      q.service,
      q.price,
      q.quote?.id,
      buy.destination,
    ]),
    detail: `${q.party.name} ${q.label}：${action === "sell" ? "卖出后玩家所得" : "最终对价"} ${q.price} 欧元${q.left !== undefined ? `；现货 ${q.left}` : ""}${q.quote ? `；报价 ${q.quote.id}` : ""}${buy.amount !== undefined ? `（核对金额 amount: ${buy.amount}）` : ""}`,
    settlement: {
      seller: q.counterparty,
      kind: buy.service ? "service" : "item",
      action,
      target: q.target,
      ...(q.service !== undefined ? { service: q.service } : {}),
      price: q.price,
    },
  };
}

/** 一次花掉超过存款一半且超过 1,000 欧元时返回；查不到价钱、不卖的东西不拦，交给结算 */
export function bigSpend(
  world: WorldState,
  data: Readonly<Record<string, unknown>>,
  buy: BuyProposal,
): BigSpend | undefined {
  const { eddies } = EconomyStateSchema.parse(stateOf(world, "economy"));
  const quote = purchaseQuote(world, data, buy);
  return quote.ok && isBigSpend(quote.price, eddies)
    ? { label: quote.label, price: quote.price, eddies, quoteKey: quote.quoteKey }
    : undefined;
}

/** 一条旧记忆：检索候选用稳定 id 召回，标题与正文给叙事；预算拟合后的扩展片段可仅保留标题与正文。 */
export interface Memory {
  readonly id?: string | undefined;
  readonly title: string;
  readonly text: string;
}
