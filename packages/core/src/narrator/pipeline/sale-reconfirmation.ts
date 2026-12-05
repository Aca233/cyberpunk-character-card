import { z } from "zod";
import { stateOf } from "../../domains";
import type { WorldState } from "../../kernel/world";
import { CharacterStateSchema } from "../../systems/character";
import { priceMentioned } from "../../systems/commerce/quotes";
import { CommerceStateSchema, OfferCommandSchema } from "../../systems/commerce/schema";
import { MONEY_CAP } from "../../systems/economy/schema";
import { registry } from "../../systems/registry";
import { TravelStateSchema } from "../../systems/travel/schema";
import { parseModelJson } from "../block";
import { CashSettlementSchema } from "../cash-settlement";
import {
  NarratorStageError,
  type PreparedCheckpointData,
  turnNarrativeFingerprint,
} from "../checkpoint";
import { responseJsonSchema, schemaDoc } from "../doc";
import { evidenceMatches } from "../evidence";
import { preparePurchases } from "../merchant-settlement";
import type { TurnBuilder } from "./builder";
import { addUsage, type NarratorDeps, noteOnce } from "./types";

const MAX_RECOVERED_SALES = 8;
const quote = z.string().trim().min(2).max(600);
const SaleSelectionSchema = z.strictObject({
  item: z.string().min(1).max(80).describe("仅选候选清单中的既有物品稳定 id"),
  with: z.string().min(1).max(80).describe("仅选同一候选中的既有交易对方稳定 id"),
  price: z
    .number()
    .int()
    .min(1)
    .max(MONEY_CAP)
    .describe("玩家明确选择、对方已接受的本次实际所得整数欧元"),
  inputEvidence: quote.describe("逐字引用玩家本轮明确选择出售及此金额的输入，保留条件与否定词"),
  acceptanceEvidence: quote
    .max(500)
    .describe(
      "逐字引用本轮定稿正文中对方接受本笔出售及附带条件的原话；本句省略金额时，receiptEvidence 须逐字包含同笔实际到账金额。保留原文汉字或数字，不改写",
    ),
  receiptEvidence: quote.describe(
    "逐字引用本轮定稿正文中本笔出售已经完成交付或收款的事实；接受语省略金额时，此处须含同笔实际到账金额且不超过500字。未来计划与承诺不算，不改写原文金额",
  ),
  reason: z
    .string()
    .trim()
    .min(1)
    .max(240)
    .describe("说明玩家选择的价格及附带条件，不推定未来承诺已经完成"),
});

export const SaleReconfirmationSchema = z
  .strictObject({
    failure: z.string().min(1),
    sales: z
      .array(SaleSelectionSchema.extend({ offerId: z.string().min(1).max(80) }))
      .min(1)
      .max(MAX_RECOVERED_SALES),
  })
  .superRefine(({ sales }, ctx) => {
    const keys = new Set<string>();
    const offers = new Set<string>();
    sales.forEach((sale, index) => {
      const key = saleKey(sale.item, sale.with);
      if (keys.has(key) || offers.has(sale.offerId))
        ctx.addIssue({
          code: "custom",
          path: ["sales", index],
          message: "同一笔出售或复核报价不能重复登记",
        });
      keys.add(key);
      offers.add(sale.offerId);
    });
  });
export type SaleReconfirmation = z.infer<typeof SaleReconfirmationSchema>;
type ReconfirmedSale = SaleReconfirmation["sales"][number];
type SaleEvidence = Pick<
  ReconfirmedSale,
  "price" | "inputEvidence" | "acceptanceEvidence" | "receiptEvidence"
>;

/** 接受语可指代已谈妥的价格；实际到账原文仍须为新报价提供同笔金额依据。 */
function reconfirmedSaleEvidence(sale: SaleEvidence): string {
  return priceMentioned(sale.acceptanceEvidence, sale.price)
    ? sale.acceptanceEvidence
    : sale.receiptEvidence;
}

/** 实时复核与断点恢复共用证据边界，不能将非原文引述或未出现的金额写入报价。 */
export function saleReconfirmationEvidenceIssue(
  sale: SaleEvidence,
  input: string,
  narrative: string,
): string | undefined {
  if (!evidenceMatches(input, sale.inputEvidence)) return "玩家授权引文未逐字匹配本轮输入";
  if (!priceMentioned(sale.inputEvidence, sale.price)) return "玩家授权引文没有所报金额";
  if (!evidenceMatches(narrative, sale.acceptanceEvidence))
    return "对方接受交易的引文未逐字匹配本轮正文，请保留原文金额写法";
  if (!evidenceMatches(narrative, sale.receiptEvidence))
    return "实际交付或收款引文未逐字匹配本轮正文";
  const evidence = reconfirmedSaleEvidence(sale);
  if (!priceMentioned(evidence, sale.price)) return "对方接受与实际收款引文均没有所报金额";
  if (!OfferCommandSchema.shape.evidence.safeParse(evidence).success)
    return "含成交金额的正文引文过长，无法完整登记复核报价";
  return undefined;
}

/** 新报价仍须进入正式事件链；此处只构造命令，不支付、不交货。 */
export function reconfirmedSaleOffer(sale: ReconfirmedSale): z.infer<typeof OfferCommandSchema> {
  return {
    type: "commerce.offer",
    id: sale.offerId,
    seller: sale.with,
    kind: "item",
    action: "sell",
    target: sale.item,
    price: sale.price,
    evidence: reconfirmedSaleEvidence(sale),
    tradeIn: false,
  };
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function saleKey(item: string, seller: string): string {
  return JSON.stringify([item, seller]);
}

function failed(reason: string): never {
  throw new NarratorStageError(
    "extract",
    `④ 出售授权复核未通过：${reason}；本轮账目未提交，已保留判断与正文`,
    true,
    "narrated",
  );
}

/** 只复核失败回合中有明确金额的物品出售，不重判因果、不扩大动作或支出授权。 */
export async function reconfirmFailedSales(ctx: {
  readonly deps: NarratorDeps;
  readonly world: WorldState;
  readonly prepared: PreparedCheckpointData;
  readonly narrative: string;
  readonly b: TurnBuilder;
}): Promise<PreparedCheckpointData | undefined> {
  const { deps, world, prepared, narrative, b } = ctx;
  const progress = deps.checkpoint?.narrated?.extractProgress;
  const failure = progress?.settlementFailure;
  if (
    !progress ||
    !failure ||
    prepared.ooc ||
    prepared.rulingSpec?.kind === "blocked" ||
    CharacterStateSchema.parse(stateOf(world, "character")).flashback !== null ||
    prepared.trip !== undefined ||
    prepared.purchases.some((purchase) => purchase.proposal.destination !== undefined)
  )
    return undefined;
  if (prepared.saleReconfirmation) return undefined;
  const cash = CashSettlementSchema.safeParse(progress.settlement.cashSettlement);
  if (!cash.success || cash.data === null || cash.data.delta <= 0) return undefined;

  const commerce = CommerceStateSchema.parse(stateOf(world, "commerce"));
  const vehicles = new Set(
    TravelStateSchema.parse(stateOf(world, "travel")).vehicles.map((vehicle) => vehicle.id),
  );
  const candidates = new Map<string, { item: string; with: string }>();
  const addCandidate = (raw: unknown): void => {
    const sale = record(raw);
    if (
      sale?.action !== "sell" ||
      typeof sale.item !== "string" ||
      typeof sale.with !== "string" ||
      !sale.item.trim() ||
      !sale.with.trim() ||
      vehicles.has(sale.item) ||
      (typeof sale.offer === "string" && commerce.quotes[sale.offer]?.status === "used")
    )
      return;
    candidates.set(saleKey(sale.item, sale.with), { item: sale.item, with: sale.with });
  };
  for (const purchase of prepared.purchases) addCandidate(purchase.proposal);
  for (const rawFact of progress.settlement.facts) {
    const transactions = record(record(rawFact)?.inventory)?.transactions;
    if (Array.isArray(transactions))
      for (const transaction of transactions) addCandidate(transaction);
  }
  if (candidates.size === 0) return undefined;
  if (candidates.size > MAX_RECOVERED_SALES)
    failed("出售候选过多，不能在有限复核中可靠对应每笔交付");

  const outputSchema = z.strictObject({
    sales: z.array(SaleSelectionSchema).min(1).max(candidates.size).nullable(),
  });
  deps.onStage?.({
    stage: "extract",
    label: "复核本轮出售授权",
    detail: "保留判断与正文，核对玩家选择、对方认价与实际交付",
  });
  const reply = await b.call(
    {
      purpose: "aux",
      temperature: 0,
      reasoningEffort: "minimal",
      responseFormat: responseJsonSchema("sale_reconfirmation", outputSchema, {
        descriptions: false,
      }),
      messages: [
        {
          role: "system",
          content:
            "你只复核一个未提交回合中已经完成的物品出售授权，不能修改原因果裁决、正文、物品身份、交易对象或其他行动。只从给定候选选择：玩家本轮输入必须明确选择同一整数金额，对方须在本轮定稿正文中接受该价格及附带条件，并有本轮已经完成交付或收款的原文证据。接受语可以明确指代本笔已谈妥条件，金额须出现在接受或同笔实际到账引文中；不能借用其他交易金额。所有证据逐字复制，不能把八百欧改写成800欧。报价先后不表示玩家选择；旧账目和现金核对结果只是待查材料，不能据此补钱。未来承诺保持未完成。不符合全部条件则 sales 写 null，不猜测或补写事实。只输出符合格式的 JSON。",
        },
        {
          role: "user",
          content: [
            `【输出格式】\n${schemaDoc(outputSchema)}`,
            `【本轮玩家输入】\n${prepared.liveInput.text}`,
            `【本轮定稿正文】\n${narrative}`,
            `【待核对出售候选】\n${JSON.stringify([...candidates.values()])}`,
            `【旧报价与条款原文，仅供辨别选择，不是本轮证据】\n${JSON.stringify(Object.values(commerce.quotes).filter((offer) => candidates.has(saleKey(offer.target, offer.seller))))}`,
            `【上次未提交原因】\n${failure}`,
          ].join("\n\n"),
        },
      ],
      ...(deps.saveId ? { cacheKey: `cp:${deps.saveId}:sale-reconfirmation` } : {}),
    },
    { stage: "extract", label: "复核本轮出售授权" },
  );
  if ("blocked" in reply) failed(`辅助模型拦截：${reply.blocked}`);
  b.auxUsage = addUsage(b.auxUsage, reply.usage);
  if (!reply.text.trim()) failed("辅助模型返回空回复，不能确认出售授权");
  const json = parseModelJson(reply.text);
  const parsed = json.ok ? outputSchema.safeParse(json.value) : undefined;
  if (!parsed?.success || parsed.data.sales === null)
    failed("没有得到完整且有本轮原文依据的出售确认");
  const seen = new Set<string>();
  const sales: ReconfirmedSale[] = [];
  for (const selection of parsed.data.sales) {
    const key = saleKey(selection.item, selection.with);
    if (!candidates.has(key) || seen.has(key)) failed("出售对象不在候选中或重复登记了同一笔出售");
    seen.add(key);
    const evidenceIssue = saleReconfirmationEvidenceIssue(
      selection,
      prepared.liveInput.text,
      narrative,
    );
    if (evidenceIssue) failed(evidenceIssue);
    const fingerprint = turnNarrativeFingerprint(
      JSON.stringify([
        deps.checkpoint?.baseVersion,
        prepared.liveInput,
        narrative,
        key,
        selection.price,
      ]),
    ).replaceAll(":", "-");
    const stem = `sale-reconfirmed-${fingerprint}`;
    let offerId = stem;
    let suffix = 1;
    while (commerce.quotes[offerId] || sales.some((sale) => sale.offerId === offerId)) {
      offerId = `${stem}-${suffix}`;
      suffix += 1;
    }
    sales.push({ ...selection, offerId });
  }

  const offers = sales.map(reconfirmedSaleOffer);
  const preview = registry.applyCommands(world, offers, {
    rng: { roll: () => 1 },
    data: deps.data ?? {},
    facts: { tradeNarrative: narrative },
  });
  const rejected = preview.results.find(({ result }) => !result.ok)?.result;
  if (rejected && !rejected.ok) failed(`本轮新报价不能成立：${rejected.reason}`);
  const renewed = preparePurchases(
    preview.world,
    deps.data ?? {},
    sales.map((sale) => ({
      action: "sell" as const,
      item: sale.item,
      with: sale.with,
      offer: sale.offerId,
    })),
  );
  const invalid = renewed.purchases.find(({ quote: offered }) => !offered.ok)?.quote;
  if (invalid && !invalid.ok) failed(`新报价无法执行实际出售：${invalid.reason}`);
  if (renewed.purchases.length !== sales.length) failed("未能逐笔核对全部已确认出售");

  const replacements = new Map(
    renewed.purchases.map((purchase) => [
      saleKey(purchase.proposal.item ?? "", purchase.proposal.with ?? ""),
      purchase,
    ]),
  );
  const purchases = prepared.purchases.flatMap((purchase) => {
    const proposal = purchase.proposal;
    if (proposal.action !== "sell" || !proposal.item || !proposal.with) return [purchase];
    const key = saleKey(proposal.item, proposal.with);
    const replacement = replacements.get(key);
    if (!replacement) return seen.has(key) ? [] : [purchase];
    replacements.delete(key);
    return [replacement];
  });
  purchases.push(...replacements.values());
  const replacedDetails = prepared.purchases.flatMap((purchase) =>
    purchase.proposal.action === "sell" &&
    purchase.proposal.item &&
    purchase.proposal.with &&
    seen.has(saleKey(purchase.proposal.item, purchase.proposal.with)) &&
    purchase.quote.ok
      ? [purchase.quote.detail]
      : [],
  );
  const updateDecided = (facts: readonly string[]): string[] => [
    ...facts.filter(
      (fact) =>
        !fact.startsWith("【本次交易报价】") ||
        !replacedDetails.some((detail) => fact.includes(detail)),
    ),
    ...renewed.purchases.map(
      (purchase) =>
        `【本次交易报价】${purchase.quote.ok ? purchase.quote.detail : ""}。已根据玩家本轮明确选择与定稿正文重新核对；须在同一回合先登记对应新报价，再按该 offer 完成真实钱货结算；未来承诺不提前兑现。`,
    ),
  ];
  noteOnce(b.notes, "已保留原因果判断与正文，按本轮明确认价及交付证据重新核对出售授权");
  b.stepResult(reply.generationStepId, JSON.stringify({ failure, sales }, null, 2));
  return {
    ...prepared,
    purchases,
    saleReconfirmation: { failure, sales },
    decided: updateDecided(prepared.decided),
    extractDecided: updateDecided(prepared.extractDecided ?? prepared.decided),
    auxUsage: b.auxUsage,
    notes: [...b.notes],
  };
}
