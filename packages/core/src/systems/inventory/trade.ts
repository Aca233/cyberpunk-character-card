import type { Draft } from "immer";
import { stateOf } from "../../domains";
import type { WorldReadModel } from "../../kernel/query";
import type { ApplyOutcome, Command } from "../../kernel/system";
import type { CharacterState } from "../character/schema";
import {
  agreedQuote,
  type CommerceState,
  CommerceStateSchema,
  checkNarratedPurchase,
  invalidQuote,
  type QuoteFailure,
  recoverableQuote,
  registeredParty,
} from "../commerce";
import {
  CyberwareStateSchema,
  clinicIdentityIds,
  clinicProvider,
  clinicState,
  type Ripperdoc,
  ripperdocList,
  visibleClinicClosureReason,
} from "../cyberware";
import { type EconomyState, MONEY_CAP, type Rarity, SERVICES, type Service } from "../economy";
import { LogisticsStateSchema } from "../logistics";
// NPC 入口经 perceived 反向初始化 inventory，读取独立 schema 避免循环。
import { NPC_GEAR_MAX, NPC_NOTE_CHARS, type NpcState } from "../npc/schema";
import { merchantAt, merchantServices, merchantSites, type WorldClockState } from "../world";
import {
  applyItem,
  defaultInstanceStateFromDef,
  itemCatalog,
  shopList,
  syncWeaponModCustody,
  validateWeaponState,
  withWorldObjects,
} from "./apply";
import {
  ensureMerchant,
  merchantState,
  shopUnavailable,
  visibleShopClosureReason,
  withMerchants,
} from "./merchants";
import { moodLock, moodPrice, shopMood } from "./mood";
import {
  carriedItemCounts,
  type InventoryInternal,
  type InventoryState,
  InventoryStateSchema,
  type ItemDef,
  SELL_RATE,
  type Shop,
  type TradeCommand,
  type WeaponInstanceState,
} from "./schema";
import { collectOrderedItem, replenishAfterSale } from "./supply";

export const RARITY_ORDER: readonly Rarity[] = ["common", "uncommon", "rare", "epic", "legendary"];

export const SMART_LINK_CONVERT_PARTS = 1600;
export const SMART_LINK_CONVERT_VALUE = 2000;

export function weaponModValue(
  weaponState: WeaponInstanceState | undefined,
  catalog: ReadonlyMap<string, ItemDef>,
): number {
  if (!weaponState) return 0;
  let sum = 0;
  for (const modId of Object.values(weaponState.mods)) {
    if (!modId) continue;
    const mod = catalog.get(modId);
    if (mod?.price !== undefined) sum += mod.price;
  }
  return sum;
}

export function itemReferencePrice(
  item: Pick<ItemDef, "price" | "rarity" | "grantsSmartLink">,
  weaponState: WeaponInstanceState | undefined,
  catalog: ReadonlyMap<string, ItemDef>,
): number | undefined {
  const baseDef = weaponState ? catalog.get(weaponState.baseId) : undefined;
  const hasIntrinsicSmartLink = baseDef?.grantsSmartLink ?? item.grantsSmartLink;
  const extra =
    weaponModValue(weaponState, catalog) +
    (weaponState?.smartLink && !hasIntrinsicSmartLink ? SMART_LINK_CONVERT_VALUE : 0);
  if (item.price !== undefined) return item.price + extra;
  return extra > 0 ? extra : undefined;
}

export type TradeRequest = Pick<
  TradeCommand,
  "action" | "item" | "service" | "serviceTarget" | "with" | "offer" | "amount"
>;

/** 自由剧情服务（打点/破译/定金/尾款、买情报）：任何在场存活的 NPC、店铺或诊所都可承接，且支持按本轮约定 amount 结算。 */
const UNIVERSAL_STORY_SERVICES: ReadonlySet<string> = new Set(["favor", "info"]);
type SavedQuote = Extract<ReturnType<typeof agreedQuote>, { ok: true }>["quote"];
type Counterparty = {
  id: string;
  name: string;
  location: string | null;
  shop?: Shop;
  clinic?: Ripperdoc;
  npc?: NpcState["npcs"][string];
};
export type TradeQuote =
  | {
      ok: true;
      price: number;
      label: string;
      counterparty: string;
      target: string;
      service?: Service | undefined;
      party: Counterparty;
      shop?: Shop;
      item?: ItemDef;
      left?: number;
      quote: SavedQuote;
    }
  | (QuoteFailure & { price?: number });

type BuybackKind =
  | "gun"
  | "melee"
  | "clothes"
  | "meds"
  | "food"
  | "bar"
  | "junk"
  | "ripperdoc"
  | "netrunner"
  | "mixed";

function inferShopBuybackKind(
  shop: Shop,
  catalog: ReadonlyMap<string, ItemDef>,
  data: Readonly<Record<string, unknown>>,
): BuybackKind {
  const siteKind = merchantSites(data).get(shop.id)?.kind;
  if (siteKind) return siteKind;
  if (shop.blackMarket) return "mixed";
  if (shop.gunsmith) return "gun";
  const kinds = new Set<ItemDef["kind"]>();
  for (const id of shop.shelf) {
    const def = catalog.get(id);
    if (def) kinds.add(def.kind);
  }
  if (kinds.size === 0) return "mixed";
  if (kinds.has("weapon") || kinds.has("mod") || kinds.has("grenade")) return "gun";
  if (kinds.size === 1 && kinds.has("clothing")) return "clothes";
  if (kinds.has("healing") && !kinds.has("clothing")) return "meds";
  if (kinds.size === 1 && kinds.has("consumable")) return "food";
  return "mixed";
}

function shopBuybackBlockReason(
  shop: Shop,
  item: ItemDef,
  price: number,
  catalog: ReadonlyMap<string, ItemDef>,
  data: Readonly<Record<string, unknown>>,
): string | null {
  if (shop.blackMarket) {
    if (price > 40_000) {
      return `${shop.name}手头现金有限（单笔收货上限 40,000 欧元），吃不下这件天价货，请另寻大买家`;
    }
    return null;
  }
  const kind = inferShopBuybackKind(shop, catalog, data);
  const accepts =
    kind === "mixed" || kind === "junk"
      ? true
      : kind === "food" || kind === "bar"
        ? item.kind === "consumable"
        : kind === "clothes"
          ? item.kind === "clothing" || item.kind === "misc"
          : kind === "meds" || kind === "ripperdoc"
            ? item.kind === "healing" || item.kind === "consumable" || item.kind === "misc"
            : kind === "netrunner"
              ? item.kind === "misc" || item.kind === "mod" || item.kind === "consumable"
              : /* gun / melee */
                item.kind === "weapon" ||
                item.kind === "mod" ||
                item.kind === "grenade" ||
                item.kind === "clothing" ||
                item.kind === "misc";
  if (!accepts) {
    const hint =
      kind === "food" || kind === "bar"
        ? "只做餐饮酒水生意，不收武器或装备；请去武器店、当铺或黑市出手"
        : kind === "clothes"
          ? "只收服饰与配饰，不收武器或军用耗材"
          : kind === "meds" || kind === "ripperdoc"
            ? "只收医疗补给与相关器械，不收枪械或服饰"
            : kind === "netrunner"
              ? "只收芯片、网络模组与电子件，不收枪械或服饰"
              : "不收这类不相干的货品";
    return `${shop.name}${hint}`;
  }
  const maxCash =
    kind === "food" || kind === "bar"
      ? 500
      : kind === "clothes" || kind === "meds"
        ? 5_000
        : kind === "junk" || kind === "netrunner" || kind === "mixed"
          ? 15_000
          : 40_000;
  if (price > maxCash) {
    return `${shop.name}手头现金有限（单笔收货上限 ${maxCash.toLocaleString("en-US")} 欧元），吃不下这件高价货；请找黑市、大军火商或另谈买家`;
  }
  return null;
}

/** 稳定 ID 优先；名字只接受唯一匹配，绝不从玩家所在店铺猜交易对象。 */
function shopForKeeper(
  shops: readonly Shop[],
  data: Readonly<Record<string, unknown>>,
  npcId: string,
  location: string | null,
): Shop | undefined {
  const owned = shops.filter((s) => s.keeperNpc === npcId || s.serviceNpcs.includes(npcId));
  if (owned.length === 0) return undefined;
  if (location !== null) {
    const here = owned.filter((s) => merchantAt(data, s.id, s.location, location));
    if (here.length === 1) return here[0];
  }
  return owned.length === 1 ? owned[0] : undefined;
}

function counterparty(
  world: WorldReadModel,
  data: Readonly<Record<string, unknown>>,
  id: string,
  service?: Service,
): Counterparty | string {
  const shops = shopList(data);
  const cyberware = CyberwareStateSchema.parse(
    (service ? stateOf(world, "cyberware") : null) ?? {},
  );
  const clinics = service ? ripperdocList(data, cyberware) : [];
  const staffIds = (doc: Ripperdoc) => clinicIdentityIds(doc, cyberware);
  const npcs = Object.values((stateOf(world, "npc") as NpcState).npcs);
  const location = (stateOf(world, "world") as WorldClockState).location;
  const npc = npcs.find((n) => n.id === id);
  const shop =
    shops.find((s) => s.id === id) ??
    (!service && npc ? shopForKeeper(shops, data, npc.id, location) : undefined);
  let clinic = clinics.find((doc) => doc.id === id);
  if (!shop && !clinic && service === "medical") {
    const owned = clinics.filter((doc) => staffIds(doc).includes(id));
    const here = owned.filter((doc) => merchantAt(data, doc.id, doc.location, location));
    clinic = owned.length === 1 ? owned[0] : here.length === 1 ? here[0] : undefined;
    if (owned.length > 0 && !clinic) return `医生 ${id} 关联多个诊所，请使用明确的诊所 id`;
  }
  if (shop && clinic) return `交易对象 ${id} 的身份不唯一`;
  const clinicStaff = clinic ? staffIds(clinic) : [];
  const personalService = UNIVERSAL_STORY_SERVICES.has(service ?? "");
  const personalNpc =
    personalService &&
    npc &&
    (shop?.keeperNpc === npc.id ||
      shop?.serviceNpcs.includes(npc.id) ||
      clinicStaff.includes(npc.id));
  const party = registeredParty(world, id);
  const exact: Counterparty[] = [
    ...(shop && !personalNpc
      ? [{ id: shop.id, name: shop.name, location: shop.location, shop }]
      : []),
    ...(clinic && !personalNpc
      ? [{ id: clinic.id, name: clinic.name, location: clinic.location, clinic }]
      : []),
    ...(npc &&
    (personalNpc ||
      (shop?.keeperNpc !== npc.id &&
        !shop?.serviceNpcs.includes(npc.id) &&
        !clinicStaff.includes(npc.id)))
      ? [{ id: npc.id, name: npc.name, location: npc.location, npc }]
      : []),
    ...(party && !shop && !npc && !clinic ? [party] : []),
  ];
  if (exact.length === 1) return exact[0] as Counterparty;
  if (exact.length > 1) return `交易对象 ${id} 的身份不唯一`;
  const namedNpcs = npcs.filter((n) => n.name === id || n.alias === id);
  const personalIds = new Set(personalService ? namedNpcs.map((n) => n.id) : []);
  const namedShops = shops.filter((s) => s.name === id || s.keeper === id);
  const namedClinics = clinics.filter(
    (doc) =>
      doc.name === id ||
      (service === "medical" && namedNpcs.some((n) => staffIds(doc).includes(n.id))),
  );
  if (namedShops.some((s) => namedClinics.some((doc) => doc.id === s.id)))
    return `交易对象 ${id} 的身份不唯一`;
  const shopMatches = namedShops.filter(
    (s) =>
      ![...(s.keeperNpc ? [s.keeperNpc] : []), ...s.serviceNpcs].some((npcId) =>
        personalIds.has(npcId),
      ),
  );
  const clinicMatches = namedClinics.filter(
    (doc) => !staffIds(doc).some((npcId) => personalIds.has(npcId)),
  );
  const matchedKeeperIds = new Set<string>([
    ...shopMatches.flatMap((s) => [...(s.keeperNpc ? [s.keeperNpc] : []), ...s.serviceNpcs]),
    ...clinicMatches.flatMap(staffIds),
  ]);
  const matches: Counterparty[] = [
    ...shopMatches.map((s) => ({ id: s.id, name: s.name, location: s.location, shop: s })),
    ...clinicMatches.map((doc) => ({
      id: doc.id,
      name: doc.name,
      location: doc.location,
      clinic: doc,
    })),
    ...namedNpcs
      .filter((n) => !matchedKeeperIds.has(n.id))
      .map((n) => ({ id: n.id, name: n.name, location: n.location, npc: n })),
  ];
  return matches.length === 1
    ? (matches[0] as Counterparty)
    : matches.length > 1
      ? `交易对象 ${id} 不明确，请使用店铺或人物 id`
      : `没有登记交易对象 ${id}，需先确认真实身份与所在地点`;
}

/** 报价与真实货源同成同撤；先登记卖方持有，成交仍由 trade 原子交付。 */
export function registerOfferedItem(
  draft: Draft<InventoryState>,
  command: Extract<InventoryInternal, { type: "inventory.offerItem" }>,
  world: WorldReadModel,
  data: Readonly<Record<string, unknown>>,
  facts: Readonly<Record<string, unknown>> = {},
): ApplyOutcome {
  const offer = (stateOf(world, "commerce") as CommerceState).quotes[command.offer];
  const def = command.definition;
  if (
    offer?.status !== "offered" ||
    !(
      (offer.kind === "item" && offer.action === "buy") ||
      (offer.kind === "gunsmith" &&
        offer.action === "install" &&
        offer.source === "shelf" &&
        def.kind === "mod")
    ) ||
    offer.target !== def.id
  )
    return invalidQuote("待售实物必须对应同一件有效购入或货架直装报价");
  data = withMerchants(data, draft.merchants);
  const catalog = itemCatalog(withWorldObjects(data, draft.objects));
  if (catalog.has(def.id)) return invalidQuote("已有物件不可重新定义，报价直接引用原 id");
  if (
    def.rarity === "legendary" ||
    def.iconic === true ||
    def.grantsSmartLink === true ||
    (def.price ?? 0) > 25_000
  ) {
    return invalidQuote(
      "目录外自定义待售实物不能凭空设为传说、不朽、自带智能联锁或超过 25,000 欧元的高阶装备；名贵装备请使用目录内已有物件",
    );
  }
  const party = counterparty(world, data, offer.seller);
  if (typeof party === "string") return invalidQuote(party);
  const location = (stateOf(world, "world") as WorldClockState).location;
  if (
    location === null ||
    (party.shop
      ? !merchantAt(data, party.id, party.location as string, location)
      : party.location !== location)
  )
    return { ok: false, reason: "未在交易现场，不能登记卖方展示的实物" };
  if (party.npc?.alive === false) return { ok: false, reason: "已死亡的人物不能展示待售实物" };
  const initialWs = defaultInstanceStateFromDef(def);
  if (initialWs) {
    const issue = validateWeaponState(def, initialWs, catalog);
    if (issue) return invalidQuote(issue);
  }
  if (party.shop) {
    const unavailable = shopUnavailable(world, party.shop, data, Boolean(facts.inCombat));
    if (unavailable) return { ok: false, reason: unavailable };
    const merchant = ensureMerchant(draft, party.shop, catalog, world.time);
    if (!merchant.open) return { ok: false, reason: merchant.closureReason ?? "商店当前停业" };
    merchant.stock[def.id] = 1;
  }
  draft.objects[def.id] = {
    kind: "story",
    definition: def,
    origin: command.origin,
    holder: party.shop ? `shop:${party.id}` : party.id,
    location: party.shop ? null : location,
    changedAt: world.time,
    lastChange: "卖方展示实物并报价，尚未向玩家交付",
    remaining: def.charges ?? null,
    ...(initialWs ? { weaponState: initialWs } : {}),
  };
  return {
    ok: true,
    notes: [`已登记${party.name}持有的${def.name}；尚未付款或交付`],
    ...(party.npc
      ? { emit: [{ type: "npcGear", id: party.npc.id, action: "add", item: def.id }] }
      : {}),
  };
}

/** 货架、正文和执行入口共用报价；checkFunds:false 用于展示仍可询价但暂时买不起的货。 */
function quickhackAlreadyOwned(
  world: WorldReadModel,
  inventory: InventoryState,
  quickhackId: string,
): boolean {
  if (inventory.claimedQuickhacks.includes(quickhackId)) return true;
  const rawHacking = stateOf(world, "hacking");
  if (typeof rawHacking === "object" && rawHacking !== null) {
    const h = rawHacking as {
      readonly programs?: readonly string[];
      readonly ownedPrograms?: readonly string[];
    };
    if (h.programs?.includes(quickhackId) || h.ownedPrograms?.includes(quickhackId)) {
      return true;
    }
  }
  return false;
}

export function quoteTrade(
  world: WorldReadModel,
  data: Readonly<Record<string, unknown>>,
  request: TradeRequest,
  options: { checkFunds?: boolean; inCombat?: boolean; narrated?: boolean; forNpc?: boolean } = {},
): TradeQuote {
  if (
    request.action === "service"
      ? request.service === undefined || request.item !== undefined
      : request.item === undefined || request.service !== undefined
  )
    return invalidQuote("普通买卖只指定物件，服务消费只指定服务类型");
  if (request.serviceTarget !== undefined && request.action !== "service")
    return invalidQuote("具体服务身份不能用于普通物品买卖");
  if (
    request.amount !== undefined &&
    (!Number.isSafeInteger(request.amount) || request.amount < 1 || request.amount > MONEY_CAP)
  )
    return invalidQuote("amount 必须是单笔结算额度内的有效正整数金额");
  const inventory = InventoryStateSchema.parse(stateOf(world, "inventory"));
  const referencedOffer = request.offer
    ? CommerceStateSchema.parse(stateOf(world, "commerce") ?? {}).quotes[request.offer]
    : undefined;
  const serviceTarget =
    request.serviceTarget ??
    (referencedOffer?.kind === "service" ? referencedOffer.target : request.service);
  if (request.action === "service" && serviceTarget === "neural-calibration")
    return invalidQuote("神经校准须使用义体 calibrate 操作，不能以通用服务代付或重复结算");
  data = withMerchants(data, inventory.merchants);
  const party = counterparty(
    world,
    data,
    request.with,
    request.action === "service" ? request.service : undefined,
  );
  if (typeof party === "string") return invalidQuote(party);
  const catalog = itemCatalog(withWorldObjects(data, inventory.objects));
  const item =
    request.action === "service" || request.item === undefined
      ? undefined
      : catalog.get(request.item);
  const service = request.service === undefined ? undefined : SERVICES[request.service];
  if (request.action === "service" ? !service : !item) {
    if (request.action === "service") return invalidQuote("服务不存在");
    const quotes = CommerceStateSchema.parse(stateOf(world, "commerce") ?? {}).quotes;
    const sellerAliases = new Set([
      party.id,
      ...(party.shop?.keeperNpc ? [party.shop.keeperNpc] : []),
      ...(party.shop?.serviceNpcs ?? []),
    ]);
    const danglingOffer =
      request.action === "buy" && request.item !== undefined
        ? Object.values(quotes).find(
            (q) =>
              q.status === "offered" &&
              (q.expiresAt === null || q.expiresAt > world.time) &&
              q.kind === "item" &&
              q.action === "buy" &&
              q.target === request.item &&
              (request.offer === undefined || q.id === request.offer) &&
              sellerAliases.has(q.seller),
          )
        : undefined;
    const reason = `未登记物件 ${request.item ?? ""}${danglingOffer ? `：已有报价 ${danglingOffer.id} 但缺待售实物记录，请先让卖方在现场重新展示并确认原报价，补全待售实物记录后再付款` : ""}`;
    return danglingOffer ? recoverableQuote(reason) : invalidQuote(reason);
  }
  const location = (stateOf(world, "world") as WorldClockState).location;
  const atMerchant =
    (party.shop || party.clinic) && merchantAt(data, party.id, party.location as string, location);
  const medicalProvider =
    party.clinic &&
    request.action === "service" &&
    request.service === "medical" &&
    location !== null &&
    !atMerchant
      ? clinicProvider(
          party.clinic,
          (stateOf(world, "npc") as NpcState).npcs,
          clinicState(
            CyberwareStateSchema.parse(stateOf(world, "cyberware")),
            party.clinic,
            world.time,
          ).staff,
          data,
          { medicalLocation: location },
        )
      : undefined;
  if (
    location === null ||
    (party.shop || party.clinic ? !atMerchant && !medicalProvider?.ok : party.location !== location)
  )
    return { ok: false, reason: `不在${party.name}的交易地点，不能隔空交付` };
  if (party.npc?.alive === false) return { ok: false, reason: `${party.name}已经死亡，无法交易` };
  const shop = party.shop;
  const services = merchantServices(data, party.id);
  const universalService =
    request.action === "service" && UNIVERSAL_STORY_SERVICES.has(request.service ?? "");
  if (
    party.clinic &&
    !universalService &&
    (request.action !== "service" || request.service !== "medical")
  )
    return invalidQuote("诊所的普通服务只处理看伤；义体购买、安装和维修需走义体交易");
  if (
    request.action === "service" &&
    !universalService &&
    services !== undefined &&
    !services.includes(request.service ?? "")
  )
    return { ok: false, reason: `${party.name}没有已登记的这项服务` };
  const quoteSelector = {
    kind: request.action === "service" ? ("service" as const) : ("item" as const),
    action: request.action,
    target: request.action === "service" ? (serviceTarget as string) : (item?.id as string),
    ...(request.action === "service" ? { service: request.service } : {}),
    ...(request.offer ? { offer: request.offer } : {}),
  };
  // 明确经营人员与店铺/诊所共用报价，不能用另一身份绕过歧义或失效检查。
  const aliasSellers = [
    ...new Set([
      ...(shop?.keeperNpc ? [shop.keeperNpc] : []),
      ...(shop?.serviceNpcs ?? []),
      ...(party.clinic && request.service === "medical"
        ? clinicIdentityIds(
            party.clinic,
            CyberwareStateSchema.parse(stateOf(world, "cyberware") ?? {}),
          )
        : []),
    ]),
  ].filter((id) => id !== party.id);
  const seller =
    referencedOffer && aliasSellers.includes(referencedOffer.seller)
      ? referencedOffer.seller
      : party.id;
  let match = agreedQuote(world, { seller, ...quoteSelector });
  if (!request.offer && match.ok) {
    for (const seller of aliasSellers) {
      const candidate = agreedQuote(world, { seller, ...quoteSelector });
      if (!candidate.ok) return candidate;
      if (candidate.quote !== null) {
        if (match.quote !== null)
          return invalidQuote(
            `经营方与服务人员名下有多个有效报价（${match.quote.id}、${candidate.quote.id}），须按玩家选择明确引用 offer，不能自动选价`,
          );
        match = candidate;
      }
    }
  }
  const customAmount = universalService || options.narrated ? request.amount : undefined;
  if (!match.ok) return match;
  const matchedOffer = match.quote;
  if (request.action === "service" && serviceTarget !== request.service && !matchedOffer)
    return invalidQuote("具体服务必须先有同对象、同类型的有效报价，不能按通用服务默认价结算");
  if (request.offer && request.amount !== undefined && matchedOffer?.price !== request.amount)
    return invalidQuote("指定金额与已引用报价不一致，不能以 amount 改写报价条件");
  if (request.action === "service" && request.service === "adult-service" && party.npc) {
    const subject = party.npc;
    if (
      (subject.age !== undefined && subject.age < 18) ||
      !(subject.adult === true || (subject.age !== undefined && subject.age >= 18))
    )
      return { ok: false, reason: "只有已明确确认成年的服务者才能接受成人服务" };
  }
  const mood = shop ? shopMood(world, data, shop) : undefined;
  const itemObject = item ? inventory.objects[item.id] : undefined;
  const refPrice = item ? itemReferencePrice(item, itemObject?.weaponState, catalog) : undefined;
  const base =
    request.action === "service"
      ? service?.price
      : request.action === "sell"
        ? refPrice === undefined
          ? undefined
          : Math.floor((refPrice * SELL_RATE) / 10) * 10
        : refPrice === undefined
          ? undefined
          : shop
            ? moodPrice(Math.max(10, Math.round((refPrice * shop.priceFactor) / 10) * 10), mood)
            : refPrice;
  const price = customAmount ?? matchedOffer?.price ?? base;
  const matchedQuote =
    customAmount !== undefined
      ? matchedOffer?.price === customAmount
        ? matchedOffer
        : null
      : matchedOffer;
  if (
    price === undefined ||
    price < 0 ||
    (price === 0 && !matchedQuote) ||
    !Number.isSafeInteger(price)
  )
    return invalidQuote("这笔交易没有有效现金报价；赠与使用实际物件转交");
  const fail = (reason: string): TradeQuote => ({ ok: false, reason, price });
  const invalid = (reason: string): TradeQuote => ({ ...invalidQuote(reason), price });
  if (!universalService && request.amount !== undefined && request.amount !== price)
    return invalid(`指定金额 ${request.amount} 与最终报价 ${price} 不一致，不能以 amount 改价`);
  if (price > MONEY_CAP) return invalid("这笔报价超过当前单笔现金结算额度，尚不能交付");
  if (party.clinic && !universalService) {
    const state = CyberwareStateSchema.parse(stateOf(world, "cyberware"));
    const clinic = clinicState(state, party.clinic, world.time);
    const roster = (stateOf(world, "npc") as NpcState).npcs;
    if (!clinic.open) {
      return fail(
        `诊所暂停服务：${visibleClinicClosureReason(party.clinic, clinic, roster) ?? "暂未开诊"}`,
      );
    }
    const provider = medicalProvider ?? clinicProvider(party.clinic, roster, clinic.staff, data);
    if (!provider.ok) return fail(provider.reason);
    if (
      Object.values(state.services).some(
        (service) =>
          service.provider === provider.id &&
          ["booked", "active"].includes(service.status) &&
          service.scheduledAt <= world.time &&
          service.endsAt > world.time,
      )
    )
      return fail(`${provider.name}正在履行已确认的手术服务，尚不能同时接诊`);
  }
  if (shop) {
    const merchant = merchantState(inventory, shop, catalog, world.time);
    if (!merchant.open) {
      const people = (stateOf(world, "npc") as NpcState).npcs;
      return fail(visibleShopClosureReason(shop, merchant, people) ?? `${shop.name}目前暂停营业`);
    }
    const unavailable = shopUnavailable(world, shop, data, options.inCombat === true);
    if (unavailable) return fail(unavailable);
    const locked = moodLock(mood);
    if (locked) return fail(`${shop.name}拒绝交易：${locked}`);
  }
  let left: number | undefined;
  if (item) {
    const object = inventory.objects[item.id];
    if (request.action === "buy") {
      if (
        !options.forNpc &&
        item.quickhackId &&
        quickhackAlreadyOwned(world, inventory, item.quickhackId)
      ) {
        return fail(`随身芯片盒里已经有「${item.name}」，不用重复购买`);
      }
      if (shop?.blackMarket && (item.rarity === "legendary" || item.iconic)) {
        const character = (
          "kind" in world ? world.inputs.character : stateOf(world, "character")
        ) as CharacterState | undefined;
        const deeds = character?.deeds ?? [];
        const hasStreetName = deeds.length >= 2 || deeds.some((d) => d.reach === "city");
        const trustedByShop =
          mood?.member === true ||
          (mood?.factor !== null && mood?.factor !== undefined && mood.factor < 1);
        if (!hasStreetName && !trustedByShop && !matchedQuote) {
          return fail(
            `${shop.name}的尖货「${item.name}」只出给圈内熟客或街上叫得响名字的雇佣兵（需先与该势力混熟，或在街上闯出名号/由熟人报价引荐）`,
          );
        }
      }
      const shopHolderTag = shop ? `shop:${shop.id}` : undefined;
      const heldByShop = Boolean(
        shop && object && (object.holder === shop.id || object.holder === shopHolderTag),
      );
      if (
        object &&
        !heldByShop &&
        object.holder !== party.id &&
        (!shop?.keeperNpc || object.holder !== shop.keeperNpc)
      )
        return fail(`${item.name}不属于${party.name}，不能从别人的持有记录取得`);
      // 店铺在库商品挂在店铺库存里，不要求同名店主随身携带；只有个人 NPC 持有的物件才检查其 gear
      const holder =
        object && !heldByShop ? (stateOf(world, "npc") as NpcState).npcs[object.holder] : undefined;
      if (holder && !holder.body?.gear.includes(item.id))
        return invalid(`${holder.name}的装备与实物归属记录不一致，不能确认${item.name}的交付来源`);
      const objectLocation = object ? (holder?.location ?? object.location) : null;
      if (
        objectLocation !== null &&
        !(party.shop
          ? merchantAt(data, party.id, objectLocation, location)
          : objectLocation === location)
      )
        return fail(`${item.name}仍在别处，不能隔空取得`);
      if (shop) {
        const merchant = merchantState(inventory, shop, catalog, world.time);
        left = merchant.stock[item.id] ?? 0;
        if (left < 1) return fail(`${shop.name}的${item.name}现货售罄，需要等待真实供货`);
      } else if (party.npc) {
        if (!party.npc.body?.gear.includes(item.id))
          return fail(`${party.name}并未持有${item.name}`);
        left = 1;
      } else if (!object) return invalid(`${party.name}没有这件实物的持有记录，不能凭目录出货`);
    } else if (request.action === "sell") {
      if (item.untradable === true) {
        return fail(`${item.name}属于非流通物件，不能直接出售`);
      }
      const carried = carriedItemCounts(inventory).get(item.id) ?? 0;
      if (carried < 1 || (object && object.holder !== "player"))
        return fail(`背包里没有${item.name}；穿着的衣服或快捷栏里的药/雷先脱下`);
      if (shop && !matchedQuote) {
        const buybackBlock = shopBuybackBlockReason(shop, item, price, catalog, data);
        if (buybackBlock) return fail(buybackBlock);
      }
      if (party.npc?.body?.gear.includes(item.id))
        return invalid(`${party.name}已有同款装备，目前无法将另一件合并到其持有记录`);
      if (party.npc && (party.npc.body?.gear.length ?? 0) >= NPC_GEAR_MAX)
        return fail(`${party.name}当前无法再接收装备，交易尚不能交付`);
      if (!shop && !party.npc && !object)
        return invalid("无人物装备记录的交易对象只能接收已经登记的独立物件");
    }
  }
  const eddies = (stateOf(world, "economy") as EconomyState).eddies;
  if (request.action !== "sell" && options.checkFunds !== false && price > eddies)
    return fail(`欧元不够：${item?.name ?? service?.label}要 ${price}，身上只有 ${eddies}`);
  return {
    ok: true,
    price,
    label: item?.name ?? (service?.label as string),
    counterparty: party.id,
    target: item?.id ?? (serviceTarget as string),
    ...(request.action === "service" ? { service: request.service } : {}),
    party,
    ...(shop ? { shop } : {}),
    ...(item ? { item } : {}),
    ...(left === undefined ? {} : { left }),
    quote: matchedQuote,
  };
}

/** 一条 trade 连同人物装备、钱和报价消耗，在 registry 的同一事务内生效。 */
export function applyTrade(
  draft: Draft<InventoryState>,
  command: TradeCommand,
  world: WorldReadModel,
  data: Readonly<Record<string, unknown>>,
  facts: Readonly<Record<string, unknown>> = {},
  options: { readonly recipient?: string } = {},
): ApplyOutcome {
  const quoted = quoteTrade(world, data, command, {
    inCombat: Boolean(facts.inCombat),
    narrated: typeof facts.tradeNarrative === "string" && facts.tradeQuote !== undefined,
    ...(options.recipient ? { forNpc: true } : {}),
  });
  if (!quoted.ok) return quoted;
  const recipient = options.recipient
    ? (stateOf(world, "npc") as NpcState).npcs[options.recipient]
    : undefined;
  if (options.recipient) {
    if (command.action !== "buy" || !quoted.item) return invalidQuote("只能为同行同伴购买实物装备");
    if (!recipient) return invalidQuote("同伴装备交付引用了未登记的人物");
    if (!recipient.met || !recipient.alive) return { ok: false, reason: "找不到这位在场的同伴" };
    if (!recipient.following)
      return { ok: false, reason: `${recipient.name}当前没有与你同行，先结伴同行再为其配装` };
    if (recipient.location !== (stateOf(world, "world") as WorldClockState).location)
      return { ok: false, reason: `${recipient.name}不在现场，无法交付装备` };
    if (recipient.body?.gear.includes(quoted.item.id))
      return { ok: false, reason: `${recipient.name}身上已经有这件装备了` };
    if ((recipient.body?.gear.length ?? 0) >= NPC_GEAR_MAX)
      return { ok: false, reason: `${recipient.name}的随身装备栏已满（最多 ${NPC_GEAR_MAX} 件）` };
  }
  const changed = checkNarratedPurchase(facts, {
    seller: quoted.counterparty,
    kind: command.action === "service" ? "service" : "item",
    action: command.action,
    target: quoted.target,
    ...(quoted.service ? { service: quoted.service } : {}),
    price: quoted.price,
  });
  if (changed) return invalidQuote(changed);
  const emitted: Command[] = [];
  const signals: string[] = [...(command.action === "sell" ? ["inventory.changed"] : [])];
  const serviceNotes: string[] = [];
  const item = quoted.item;
  if (item) {
    const npcs = (stateOf(world, "npc") as NpcState).npcs;
    const location = (stateOf(world, "world") as WorldClockState).location;
    const object = draft.objects[item.id];
    if (command.action === "buy" && item.quickhackId && !recipient) {
      const sourceNpc = object ? npcs[object.holder] : quoted.party.npc;
      if (!draft.claimedQuickhacks.includes(item.quickhackId)) {
        draft.claimedQuickhacks.push(item.quickhackId);
      }
      signals.push("inventory.quickhack");
      serviceNotes.push("已收录进接入仓芯片库（有空槽时自动插装，满槽或暂未装仓则存进随身芯片盒）");
      if (object) {
        object.holder = "player";
        object.location = null;
        object.changedAt = world.time;
        object.lastChange = `购入并收录至接入仓芯片库：${command.reason}`;
      }
      if (sourceNpc?.body?.gear.includes(item.id)) {
        emitted.push({
          type: "npcGear",
          id: sourceNpc.id,
          action: "remove",
          item: item.id,
        });
      }
    } else {
      const shopHolderTag = quoted.shop ? `shop:${quoted.shop.id}` : undefined;
      const previousHolder = object?.holder;
      const heldByShop = Boolean(
        quoted.shop &&
          object &&
          (object.holder === quoted.shop.id || object.holder === shopHolderTag),
      );
      if (
        command.action === "buy" &&
        quoted.shop &&
        object &&
        heldByShop &&
        object.location !== null &&
        merchantAt(data, quoted.shop.id, object.location, location)
      ) {
        object.location = null;
      }
      const backpackBefore = recipient ? { ...draft.backpack } : undefined;
      const result = applyItem(
        draft,
        {
          type: "item",
          action: command.action === "buy" ? "gain" : "lose",
          id: item.id,
          ...(command.action === "sell" ? { recipient: shopHolderTag ?? quoted.counterparty } : {}),
          reason: command.reason,
        },
        itemCatalog(withWorldObjects(data, draft.objects)),
        world.time,
        location,
        npcs,
        { shopTransfer: Boolean(quoted.shop), autoQuick: !recipient },
      );
      if (!result.ok) return result;
      if (recipient && backpackBefore) {
        const receivedId = Object.keys(draft.backpack).find(
          (id) => (draft.backpack[id] ?? 0) > (backpackBefore[id] ?? 0),
        );
        if (!receivedId) return invalidQuote("成交未产生可向同伴交付的实物");
        const transferred = applyItem(
          draft,
          {
            type: "item",
            action: "lose",
            id: receivedId,
            recipient: recipient.id,
            reason: `为同行同伴${recipient.name}购入：${command.reason}`,
          },
          itemCatalog(withWorldObjects(data, draft.objects)),
          world.time,
          location,
          npcs,
        );
        if (!transferred.ok) return transferred;
        emitted.push(...(transferred.emit ?? []));
        serviceNotes.push(`已交给同行同伴${recipient.name}`);
      }
      if (command.action === "sell" && quoted.shop) {
        const soldObj = draft.objects[item.id];
        if (soldObj) {
          soldObj.holder = shopHolderTag as string;
          soldObj.location = null;
          syncWeaponModCustody(draft, item.id, world.time, command.reason);
        }
      }
      emitted.push(...(result.emit ?? []));
      // 兼容旧存档里曾错放进同名店主随身 gear 的店铺物件：买回后同步从店主随身栏移出
      const legacyKeeperHolder =
        command.action === "buy" &&
        quoted.shop?.keeperNpc &&
        previousHolder !== undefined &&
        (previousHolder === quoted.shop.keeperNpc || previousHolder === quoted.shop.id) &&
        npcs[quoted.shop.keeperNpc]?.body?.gear.includes(item.id)
          ? quoted.shop.keeperNpc
          : undefined;
      if (legacyKeeperHolder) {
        emitted.push({
          type: "npcGear",
          id: legacyKeeperHolder,
          action: "remove",
          item: item.id,
        });
      }
      if (!object && quoted.party.npc && command.action === "buy")
        emitted.push({
          type: "npcGear",
          id: quoted.party.npc.id,
          action: "remove",
          item: item.id,
        });
    }
    if (quoted.shop) {
      const merchant = ensureMerchant(
        draft,
        quoted.shop,
        itemCatalog(withWorldObjects(data, draft.objects)),
        world.time,
      );
      merchant.stock[item.id] =
        (merchant.stock[item.id] ?? 0) + (command.action === "buy" ? -1 : 1);
      if (command.action === "buy") {
        collectOrderedItem(draft, quoted.shop.id, item.id);
        replenishAfterSale(
          draft,
          merchant.definition,
          item,
          world.time,
          LogisticsStateSchema.parse(stateOf(world, "logistics") ?? {}),
        );
      }
    }
  }
  if (quoted.price > 0)
    emitted.push({
      type: "money",
      delta: command.action === "sell" ? quoted.price : -quoted.price,
      reason: `${quoted.party.name}：${quoted.label}，${command.reason}`,
    });
  if (command.action === "service" && command.service) {
    switch (command.service) {
      case "meal":
        emitted.push({
          type: "world.rest",
          mode: "relief",
          minutes: 20,
          reason: `在${quoted.party.name}吃了一顿`,
        });
        break;
      case "drink":
        emitted.push({
          type: "world.rest",
          mode: "relief",
          minutes: 15,
          reason: `在${quoted.party.name}喝了一杯`,
        });
        break;
      case "lodging":
        emitted.push({
          type: "world.rest",
          mode: "reset",
          minutes: 360,
          reason: `在${quoted.party.name}住了一晚`,
        });
        break;
      case "medical":
        signals.push("trade.medical");
        serviceNotes.push("医生完成清创和稳定处理，伤口进入恢复期；断肢和损坏义体仍需专门处理");
        break;
      case "fine":
        signals.push("trade.fine");
        serviceNotes.push("已缴纳罚款；若有通缉热度则下降 1 星");
        break;
      case "favor":
        if (quoted.party.npc?.met) {
          emitted.push({
            type: "memory",
            id: quoted.party.npc.id,
            text: `玩家支付服务费用：${command.reason.trim()}`.slice(0, NPC_NOTE_CHARS),
          });
        }
        break;
      case "cab":
        serviceNotes.push("已付车资；实际到达地点由出行或地点指令落盘");
        break;
      case "info":
        serviceNotes.push(`已向${quoted.party.name}付清情报费`);
        break;
      case "bd-session":
      case "adult-service":
        break;
    }
  }
  if (quoted.quote) emitted.push({ type: "commerce.used", id: quoted.quote.id });
  return {
    ok: true,
    notes: [
      `${command.action === "sell" ? "卖出" : command.action === "buy" ? "取得" : "支付"}${quoted.label}，${quoted.price} 欧元（${quoted.party.name}）`,
      ...serviceNotes,
    ],
    emit: emitted,
    ...(signals.length > 0 ? { signals } : {}),
  };
}
