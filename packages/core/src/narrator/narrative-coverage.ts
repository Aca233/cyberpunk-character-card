import type { Rng } from "../kernel/ports";
import type { ActionRecord } from "../kernel/turnlog";
import { evidenceMatches } from "../shared/evidence";
import { itemCatalog, shopList, withWorldObjects } from "../systems/inventory/apply";
import { InventoryStateSchema } from "../systems/inventory/schema";
import { applyTrade, quoteTrade } from "../systems/inventory/trade";
import type { ItemFlow } from "./extract-wire";
import { carried } from "./narrative-assets";
import { verifyDependencies } from "./narrative-dependencies";
import { NarrativeChangeConflictError, type NarrativeDraft } from "./narrative-draft";
import { amountOf, currency, resultClauses, verifyDeathCoverage } from "./narrative-evidence";
import type { NarrativeChangeSet } from "./narrative-schema";
import { parseSpeechBlocks } from "./speech";

type EquipmentUpdate = Extract<
  NarrativeChangeSet["updates"][number],
  { target: { kind: "equipment" } }
>;

function equipmentUpdateOf(d: NarrativeDraft): EquipmentUpdate["set"] | undefined {
  const row = d.changes.updates.find(
    (entry): entry is EquipmentUpdate => entry.target.kind === "equipment",
  );
  return row?.set;
}

/** 回执来自准备时冻结的有效操作，不能用“本轮有过 UI 操作”笼统豁免后续结算。 */
function receipts(actions: readonly ActionRecord[]) {
  const paid: { amount: number; item?: string | undefined }[] = [];
  const credited: number[] = [];
  const items: string[] = [];
  for (const record of actions) {
    const action = record.action;
    if (!action || typeof action !== "object" || !("type" in action)) continue;
    const amounts = record.notes.flatMap((note) => {
      const credit = /^欧元\s*\+([\d,]+)/u.exec(note);
      if (credit?.[1]) credited.push(Number(credit[1].replaceAll(",", "")));
      const match = /^欧元\s*[-−]([\d,]+)/u.exec(note);
      return match?.[1] ? [Number(match[1].replaceAll(",", ""))] : [];
    });
    const item =
      action.type === "buyItem" && "id" in action && typeof action.id === "string"
        ? action.id
        : undefined;
    if (amounts.length)
      paid.push({ amount: amounts.reduce((sum, amount) => sum + amount, 0), item });
    else if (action.type === "buyItem") {
      const price = record.notes.join("\n").match(/([\d,]+)\s*欧元/u)?.[1];
      if (price) paid.push({ amount: Number(price.replaceAll(",", "")), item });
    }
    if (
      action.type === "buyItem" &&
      !("forNpc" in action) &&
      "id" in action &&
      typeof action.id === "string"
    )
      items.push(action.id);
    if (
      (action.type === "lootCombatItem" || ("action" in action && action.action === "take")) &&
      "item" in action &&
      typeof action.item === "string"
    )
      items.push(action.item);
    if (action.type === "lootCombatAll") {
      for (const cmd of record.commands) {
        if (cmd && typeof cmd === "object" && "item" in cmd && typeof cmd.item === "string")
          items.push(cmd.item);
      }
    }
  }
  return { paid, credited, items };
}

type Receipts = ReturnType<typeof receipts>;

const payment =
  /(?:你|玩家)(?:已经|当场|直接|随手|又|也|再|刚刚|刚|一共|总共|一口气|最终|随后|立刻|爽快地|实际|扫码|抬手|顺手){0,3}(?:(?:向|给|在|往|对准|朝).{1,14}?)?(?:付(?:了|出|清|给|款)?|支付|花(?:了|掉|费)?|转(?:了|给|出|账|过去|入)|划(?:了|出|给|走|过去|账|转|入)|刷(?:了|走|出|过)|结(?:了|清|账)|交了|掏了|还给|偿还|还清|用.{1,16}买)|^(?:当场|直接|随手|顺手|随后|立刻|爽快地|扫码|抬手|伸手|干脆)(?:[^，,。]{0,16})?(?:付(?:了|出|清|给|款)?|支付|花(?:了|掉|费)?|转(?:了|给|出|账|过去|入)|划(?:了|出|给|走|过去|账|转|入)|刷(?:了|走|出|过)|结(?:了|清|账)|交了|掏了)|(?:你|玩家)(?:把|将).{1,24}?(?:转给|转了|划给|划转|划入|付给|递给|交给|塞给|转到|划到|递到)|(?:你的?(?:账户|账上|钱包|余额|现金|终端)|账户|账上|钱包|余额).{0,10}?(?:扣除|扣掉|扣了|扣款|划走|划出|转走|转出|减少|少了)|从你(?:的)?(?:账户|账上|钱包|名下).{0,12}?(?:划|转|扣)|(?:划转|划入|转入|打入|汇入|转进|划进).{0,12}(?:对方|店主|商贩|老板|诊所|维克多|威尔逊|\S{1,8}的)(?:账户|账上|钱包|终端)|^(?:扣款成功|付款成功|支付成功|转账成功|实际支付|实付|已扣款)|(?:你|玩家).{0,16}?(?:买下|买了|购入|买到).{0,16}?(?:实付|花了|付了|支付|划了|转了)/u;
const income =
  /(?:委托|报酬|尾款|定金|赏金|奖金|退款|酬金).{0,8}?(?:已到账|到账|汇入你|转入你)|(?:你|玩家)(?:当场|已经|又|刚刚)?(?:收到了?|收下|获得|入账|拿到了?|赚了|进账)|(?:给你|向你)转(?:了|账)|转给了?你|还给了?你|(?:她|他|对方).{0,18}?(?:付给|转给|交给).{0,8}你|(?:你的?(?:账户|钱包|余额)|^)(?:里)?(?:到账|入账|多了|增加)/u;
const ledgerDebit =
  /(?:现金|欧元|余额|支出|支付|付款|扣款)\s*[:：]?\s*(?:减少|支出|扣除|花费|支付|[-−])?\s*(\d+|[零一二两三四五六七八九十百千万]+)/u;
const more =
  /又|再(?:次)?(?:付|花|转|买|收|接过|拿到|拿走)|另(?:外)?(?:付|加|买|一瓶|一把|一支)|第二笔/u;

/** 只允许基线重演产生的缺项开启手动补账。调用方不从模型、用户或存档文本解析权限。 */
export class SettlementGap extends NarrativeChangeConflictError {
  constructor(
    readonly scope: "cash" | "items" | "trade" | "body",
    message: string,
    readonly item?: { missing: "change" | "review"; flow: ItemFlow },
  ) {
    super(message);
  }
}

type Entry = { line: string; delta: number };
function covers(line: string, quote: string) {
  return evidenceMatches(quote, line) || evidenceMatches(line, quote);
}

function cashResults(
  clauses: string[],
  ui: Receipts,
  receiptItems: ReadonlyMap<string, ItemFlow>,
  hasDelivery: boolean,
) {
  const entries: Entry[] = [];
  const describedDebits = new Set<number>();
  const acknowledged: number[] = [];
  let balance: number | undefined;
  for (const [i, line] of clauses.entries()) {
    const previous = clauses[i - 1] ?? "";
    const linkedPayment =
      /^(?:你|玩家)/u.test(previous) &&
      /^(?:随后|并|又|再|当场|直接)?(?:付了|支付了?|付给|刷了|转了|转给|交了|花了)/u.test(line);
    const match = currency.exec(line);
    const raw = match?.[1] ?? match?.[2];
    if (!raw) continue;
    const amount = amountOf(raw);
    if (/余额(?:变为|变成|剩下|剩余|还剩|只剩|为|是|[:：])|你(?:的账户里|身上)?还剩/u.test(line))
      balance = amount;
    else if (
      (payment.test(line) || linkedPayment) &&
      !/付给你|转给你|替你付|帮你付|你(?:的|身边的).+付了|(?:报价|标价|售价|要价|面值|价值|预算|上限)|(?:还需|得先|只需|须|要求|让|请)你|你付得起/u.test(
        line,
      )
    ) {
      // “你付十元，账户扣十元”是同一笔的回显，不给第二条扣款授权。
      if (
        !more.test(line) &&
        describedDebits.has(amount) &&
        /^(?:你的?)?(?:账户|余额|钱包|扣款成功|实付|支付成功)/u.test(line)
      )
        continue;
      describedDebits.add(amount);
      const index = more.test(line)
        ? -1
        : ui.paid.findIndex(
            (row) =>
              row.amount === amount &&
              (!row.item ||
                receiptItems.has(row.item) ||
                (!hasDelivery && !/转给|递给|付给|交给|塞给/u.test(line))),
          );
      if (index < 0) entries.push({ line, delta: -amount });
      else {
        ui.paid.splice(index, 1);
        acknowledged.push(amount);
      }
    } else if (
      income.test(line) &&
      !/价值|标价|售价|报价|要价|向你收|收到.{0,8}账单|你还给/u.test(line)
    ) {
      const index = more.test(line) ? -1 : ui.credited.indexOf(amount);
      if (index < 0) entries.push({ line, delta: amount });
      else ui.credited.splice(index, 1);
    }
  }
  return { entries, balance, acknowledged };
}

function verifyCash(
  d: NarrativeDraft,
  results: ReturnType<typeof cashResults>,
  ledger: string[],
  ui: Receipts,
) {
  const { entries, balance } = results;
  const original = d.original("economy").eddies;
  const actual = d.current("economy").eddies;
  const spent = entries.reduce((sum, row) => sum + Math.max(0, -row.delta), 0);
  const net = entries.reduce((sum, row) => sum + row.delta, 0);
  const rows = d.changes.updates.filter((row) => row.target.kind === "economy");
  if (balance !== undefined && balance !== actual)
    throw new SettlementGap("cash", `定稿余额为 ${balance} 欧元，候选余额 ${actual} 不符`);
  if (spent && (d.expenses ? d.expenses !== spent : actual - original !== net))
    throw new SettlementGap(
      "cash",
      `定稿已付款 ${spent} 欧元，现金支出遗漏或金额不符，请核对 cash`,
    );
  if ((balance === undefined || entries.length) && actual - original !== net)
    throw new SettlementGap(
      "cash",
      `定稿记载实际收支净额 ${net}，但现金变化为 ${actual - original} 欧元`,
    );
  const remaining = [...entries];
  for (const row of rows) {
    if (row.evidence?.some((q) => !evidenceMatches(d.narrative ?? "", q)))
      throw new NarrativeChangeConflictError("现金引文不在定稿中");
    if (row.set && "eddies" in row.set && row.set.eddies !== undefined) {
      if (
        row.evidence?.length &&
        !row.evidence.some(
          (q) =>
            entries.some((entry) => covers(entry.line, q)) ||
            (balance !== undefined && /余额|还剩/u.test(q)),
        )
      )
        throw new NarrativeChangeConflictError("余额引文不对应定稿中的现金变化");
      if (entries.length > 1 && entries.some((row) => row.delta > 0) && spent)
        throw new NarrativeChangeConflictError("收支并存，不能以未经定稿确认的净余额代替逐笔收支");
      continue;
    }
    if (
      !("delta" in row) ||
      !row.delta ||
      typeof row.delta !== "object" ||
      !("eddies" in row.delta)
    )
      continue;
    const delta = row.delta.eddies;
    const index = remaining.findIndex(
      (r) =>
        r.delta === delta && (!row.evidence?.length || row.evidence.some((q) => covers(r.line, q))),
    );
    if (index < 0)
      throw new NarrativeChangeConflictError(
        "现金结算包含定稿未能逐笔核实的额外支出、收入或重复引文",
      );
    remaining.splice(index, 1);
  }
  if (remaining.length && !rows.some((row) => row.set && "eddies" in row.set))
    throw new SettlementGap("cash", "定稿有未逐笔核实的现金收支，请核对 cash");
  for (const line of ledger) {
    if (!/减少|支出|扣除|花费|支付|[-−]|付款|扣款/u.test(line)) continue;
    const raw = ledgerDebit.exec(line)?.[1];
    if (
      raw &&
      amountOf(raw) !== spent &&
      !entries.some((e) => -e.delta === amountOf(raw)) &&
      !ui.paid.some((row) => row.amount === amountOf(raw)) &&
      !results.acknowledged.includes(amountOf(raw)) &&
      balance === undefined
    )
      throw new NarrativeChangeConflictError(
        "交接单列有现金支出，定稿和现金账未核实，不能仅据交接单扣款",
      );
  }
}

function itemChanges(d: NarrativeDraft) {
  const beforeInv = d.original("inventory");
  const before = carried(beforeInv);
  const inventory = d.current("inventory");
  const after = carried(inventory);
  const changes = new Map<string, number>();
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const delta = (after.get(id) ?? 0) - (before.get(id) ?? 0);
    if (delta) changes.set(id, delta);
  }
  // 本轮通过快速破解芯片自动收录进芯片库的物品，计入已核销新增，避免因未留在普通背包触发 SettlementGap
  const newQuickhacks = inventory.claimedQuickhacks.filter(
    (qh) => !beforeInv.claimedQuickhacks.includes(qh),
  );
  if (newQuickhacks.length) {
    const catalog = itemCatalog(withWorldObjects(d.data, inventory.objects));
    for (const qhId of newQuickhacks) {
      const chipItem = [...catalog.values()].find((def) => def.quickhackId === qhId);
      if (chipItem && !changes.has(chipItem.id)) {
        changes.set(chipItem.id, 1);
      }
    }
  }
  return changes;
}

/** 由装备操作自身核销的派生变化，不再要求模型把拆封、装卸等逐件记为转手。 */
function structuredItemIds(d: NarrativeDraft) {
  const equipSet = equipmentUpdateOf(d);
  const structuredActionIds = new Set<string>();
  const currentInv = d.current("inventory");
  for (const op of equipSet?.consumptions ?? []) {
    structuredActionIds.add(d.resolve("item", op.item));
  }
  for (const op of equipSet?.supplyUses ?? []) {
    if (op.item) structuredActionIds.add(d.resolve("item", op.item));
    const slotId = currentInv[op.slot]?.id ?? d.original("inventory")[op.slot]?.id;
    if (slotId) {
      structuredActionIds.add(slotId);
      const baseId =
        currentInv.objects[slotId]?.baseId ?? d.original("inventory").objects[slotId]?.baseId;
      if (baseId) structuredActionIds.add(baseId);
    }
  }
  for (const op of equipSet?.weaponMods ?? []) {
    structuredActionIds.add(d.resolve("item", op.weapon));
    structuredActionIds.add(d.resolve("item", op.mod));
  }
  for (const op of equipSet?.gunsmith ?? []) {
    structuredActionIds.add(d.resolve("item", op.weapon));
    if (op.mod) structuredActionIds.add(d.resolve("item", op.mod));
    if (op.replace) structuredActionIds.add(d.resolve("item", op.replace));
  }
  for (const [objId, obj] of Object.entries(currentInv.objects)) {
    if (
      obj.kind === "customized" &&
      obj.weaponState &&
      structuredActionIds.has(obj.weaponState.baseId)
    ) {
      structuredActionIds.add(objId);
    }
    if (obj.kind === "supply" && obj.baseId && structuredActionIds.has(obj.baseId)) {
      structuredActionIds.add(objId);
    }
  }
  return structuredActionIds;
}

function itemEvidence(d: NarrativeDraft, id: string) {
  const evidence = [...d.changes.updates, ...d.changes.removals]
    .filter(({ target }) => {
      if (target.kind !== "holding" && target.kind !== "item") return false;
      const prefix = "holding:player:";
      const ref = target.id.startsWith(prefix) ? target.id.slice(prefix.length) : target.id;
      return d.resolve("item", ref) === id;
    })
    .flatMap((row) => row.evidence ?? []);
  for (const row of d.creates("item")) if (row.id === id) evidence.push(...(row.evidence ?? []));
  return evidence;
}

/** 模型根据完整语境判定实物转手；本地只核对引文、唯一身份、回执与实际增减，不从正文或交接单猜物品。 */
function itemClaims(d: NarrativeDraft, ui: Receipts, flows: readonly ItemFlow[] | undefined) {
  const changes = itemChanges(d);
  const structured = structuredItemIds(d);
  const pending = new Map<string, ItemFlow>();
  const acknowledged = new Map<string, ItemFlow>();
  const narration = parseSpeechBlocks(d.narrative ?? "").filter(
    (block) => block.kind === "narration",
  );
  const checkEvidence = (id: string, quotes: readonly string[]) => {
    if (
      !quotes.length ||
      quotes.some((q) => !evidenceMatches(d.narrative ?? "", q)) ||
      !quotes.some((q) => narration.some((block) => evidenceMatches(block.text, q)))
    )
      throw new NarrativeChangeConflictError(`随身物品 ${id} 缺少定稿中的实际转手旁白引文`);
  };
  for (const flow of flows ?? []) {
    const id =
      flow.id.startsWith("new:") && !d.localIds[flow.id.slice(4)]
        ? flow.id
        : d.resolve("item", flow.id);
    checkEvidence(id, flow.evidence);
    if (!Number.isSafeInteger(flow.delta) || !flow.delta)
      throw new NarrativeChangeConflictError(`随身物品 ${id} 的净变化量无效`);
    const target = flow.receipt ? acknowledged : pending;
    if (target.has(id)) throw new NarrativeChangeConflictError(`随身物品 ${id} 的净变化重复登记`);
    if (
      flow.receipt &&
      (flow.delta < 0 || flow.delta > ui.items.filter((item) => item === id).length)
    )
      throw new NarrativeChangeConflictError(`界面回执与定稿交付的 ${id} 数量不符`);
    target.set(id, flow);
  }
  const purchase =
    [...changes].some(([id, delta]) => delta > 0 && !structured.has(id)) ||
    [...pending.values()].some((flow) => flow.delta > 0);
  return {
    changes,
    structured,
    pending,
    acknowledged,
    purchase,
    checkEvidence,
    reviewed: flows !== undefined,
  };
}

function verifyItems(d: NarrativeDraft, ui: Receipts, claims: ReturnType<typeof itemClaims>) {
  if (d.narrative === undefined) return;
  const { changes, structured, pending, acknowledged, checkEvidence } = claims;
  for (const [id, delta] of changes) {
    const flow = pending.get(id);
    if (flow && flow.delta !== delta)
      throw new NarrativeChangeConflictError(
        `随身物品 ${id} 变化 ${delta} 与核对清单 ${flow.delta} 不符`,
      );
    if (structured.has(id)) continue;
    const evidence = itemEvidence(d, id);
    if (delta > 0 && ui.items.includes(id)) {
      const receipt = acknowledged.get(id);
      if (
        !receipt ||
        !flow ||
        receipt.evidence.some((q) => flow.evidence.some((quote) => covers(q, quote)))
      )
        throw new NarrativeChangeConflictError(`物品 ${id} 已在界面结算，不能重复获得`);
    }
    checkEvidence(id, evidence);
    if (claims.reviewed && !flow) {
      const created = [...d.creates("item")].find((row) => row.id === id);
      const ref = created ? `new:${created.localId}` : id;
      throw new SettlementGap("items", `随身物品 ${ref} 变化未列入实物核对清单`, {
        missing: "review",
        flow: { id: ref, delta, evidence },
      });
    }
    if (flow && !flow.evidence.some((q) => evidence.some((quote) => covers(q, quote))))
      throw new NarrativeChangeConflictError(`随身物品 ${id} 的变更与核对清单引文不符`);
  }
  for (const [id, flow] of pending) {
    if (!changes.has(id))
      throw new SettlementGap(
        "items",
        `实物核对清单列有 ${id} 净变化 ${flow.delta}「${flow.evidence[0]?.slice(0, 64)}」，随身账缺项，请复核 items`,
        { missing: "change", flow },
      );
  }
}

/** 在正文明确指向登记商店的买入/卖出时，按按钮的同一规则核销报价、商店库存与补货单。
 * 支持同店多件/多品买入、卖货回收与合理议价；现金与随身物品由独立候选核过，不重复扣款。 */
function verifyShop(
  d: NarrativeDraft,
  clauses: string[],
  entries: Entry[],
  claims: ReturnType<typeof itemClaims>,
) {
  const { purchase } = claims;
  const stocks = d.changes.updates.filter((row) => row.target.kind === "shopStock");
  const boughtItems = [...claims.changes.entries()].filter(([, delta]) => delta > 0);
  const soldItems = [...claims.changes.entries()].filter(([, delta]) => delta < 0);
  const paid = entries.filter((e) => e.delta < 0);
  const received = entries.filter((e) => e.delta > 0);

  if (d.narrative !== undefined && stocks.length && !purchase && !soldItems.length) {
    for (const row of stocks) {
      if (
        !row.evidence?.some(
          (q) =>
            evidenceMatches(d.narrative ?? "", q) &&
            clauses.some(
              (line) =>
                covers(line, q) &&
                /售出|补货|进货|库存(?:减少|增加|剩下|剩余)|卖给|收购/u.test(line),
            ),
        )
      )
        throw new NarrativeChangeConflictError(
          `商店 ${row.target.id} 缺少实际库存变化依据，不能复记回执`,
        );
    }
  }
  if (
    purchase &&
    !paid.length &&
    clauses.some((line) => /(?:付款成功|扣款成功|已付款|已经付清|结清了?货款)/u.test(line))
  )
    throw new NarrativeChangeConflictError("已交付物品但未核实本次实付金额，不能仅入货");
  if (purchase && stocks.length && !paid.length)
    throw new NarrativeChangeConflictError("登记商店出货缺少本轮付款依据");
  if ((!boughtItems.length || !paid.length) && (!soldItems.length || !received.length)) return;
  if (!Array.isArray(d.data.shops)) return;

  const hereLocation = d.current("world").location;
  const sellers = shopList(d.data).filter((shop) => {
    const byName = clauses.some(
      (line) =>
        line.includes(shop.name) &&
        /你(?:在|从|向)|玩家(?:在|从|向)|买下|买到|购入|卖给|卖掉|收购|支付|付款|到账|收款|划过去|转给/u.test(
          line,
        ),
    );
    if (byName) return true;
    if (shop.location !== hereLocation) return false;
    return clauses.some(
      (line) =>
        (line.includes(shop.name) || (!!shop.keeper && line.includes(shop.keeper))) &&
        /到账|收款|确认|取出|拿出|递给|推给|搁到|放到|柜台|买下|买到|购入|卖给|卖掉|收购|支付|付款|划过去|转给/u.test(
          line,
        ),
    );
  });
  const [shop] = sellers;
  if (stocks.some((row) => row.target.id !== shop?.id))
    throw new NarrativeChangeConflictError("商店库存变更缺少同一卖方及交易的定稿依据");
  if (!shop || sellers.length !== 1) return;

  // 若本轮存在 gunsmith 定制，枪匠已自行处理货架库存与金额，避免重复按普通商品核销
  const equipSet = equipmentUpdateOf(d);
  if (equipSet?.gunsmith && equipSet.gunsmith.length > 0) {
    return;
  }

  const haggled = clauses.some((line) =>
    /打折|便宜|抹零|优惠|少算|友情价|打包|算你|让价|小费|折价|砍价|还价|成交价|折合/u.test(line),
  );
  const preview = InventoryStateSchema.parse(d.original("inventory"));
  const inCombat = !!d.original("combat").active;

  // 1) 核销买入（支持同店单轮多件/多品）
  if (boughtItems.length > 0 && paid.length > 0) {
    const totalPaid = paid.reduce((sum, e) => sum + -e.delta, 0);
    let expectedTotal = 0;
    const buyUnits: { item: string; unitQuote: number }[] = [];
    for (const [item, qty] of boughtItems) {
      const q = quoteTrade(
        d.base,
        d.data,
        { action: "buy", item, with: shop.id },
        { checkFunds: false, inCombat },
      );
      if (!q.ok) throw new NarrativeChangeConflictError(q.reason);
      expectedTotal += q.price * qty;
      for (let i = 0; i < qty; i += 1) buyUnits.push({ item, unitQuote: q.price });
    }
    if (totalPaid !== expectedTotal) {
      if (!haggled) {
        throw new NarrativeChangeConflictError(
          `${shop.name}本轮标准总价为 ${expectedTotal} 欧元，与实付 ${totalPaid} 欧元不符（若存在议价折扣请在定稿写明）`,
        );
      }
      if (totalPaid < Math.floor(expectedTotal * 0.5)) {
        throw new NarrativeChangeConflictError(
          `${shop.name}实付 ${totalPaid} 欧元过低（低于标准总价 ${expectedTotal} 欧元的五折），请核对议价依据`,
        );
      }
    }
    const perUnitPrices = buyUnits.map((u, idx) =>
      totalPaid === expectedTotal
        ? u.unitQuote
        : idx === buyUnits.length - 1
          ? Math.max(
              1,
              totalPaid -
                buyUnits
                  .slice(0, -1)
                  .reduce(
                    (s, row) =>
                      s + Math.max(1, Math.round((row.unitQuote * totalPaid) / expectedTotal)),
                    0,
                  ),
            )
          : Math.max(1, Math.round((u.unitQuote * totalPaid) / expectedTotal)),
    );
    for (let i = 0; i < buyUnits.length; i += 1) {
      const unit = buyUnits[i];
      const unitAmount = perUnitPrices[i];
      if (!unit || unitAmount === undefined) continue;
      const result = applyTrade(
        preview,
        {
          type: "trade",
          action: "buy",
          item: unit.item,
          with: shop.id,
          amount: unitAmount,
          reason: "定稿交易核销",
        },
        d.base,
        d.data,
        {
          inCombat,
          ...(totalPaid !== expectedTotal
            ? { tradeNarrative: d.narrative ?? "", tradeQuote: unitAmount }
            : {}),
        },
      );
      if (!result.ok) throw new NarrativeChangeConflictError(result.reason);
    }
  }

  // 2) 核销向商店卖出（支持单轮卖出多件/多品，同步货架库存与独立物件 holder）
  if (soldItems.length > 0 && received.length > 0) {
    const totalReceived = received.reduce((sum, e) => sum + e.delta, 0);
    let expectedSell = 0;
    const sellUnits: { item: string; unitQuote: number }[] = [];
    for (const [item, negQty] of soldItems) {
      const qty = -negQty;
      const q = quoteTrade(
        d.base,
        d.data,
        { action: "sell", item, with: shop.id },
        { checkFunds: false, inCombat },
      );
      if (!q.ok) throw new NarrativeChangeConflictError(q.reason);
      expectedSell += q.price * qty;
      for (let i = 0; i < qty; i += 1) sellUnits.push({ item, unitQuote: q.price });
    }
    if (totalReceived !== expectedSell && !haggled) {
      throw new NarrativeChangeConflictError(
        `${shop.name}回收总价应为 ${expectedSell} 欧元，与实收 ${totalReceived} 欧元不符`,
      );
    }
    for (let i = 0; i < sellUnits.length; i += 1) {
      const unit = sellUnits[i];
      if (!unit) continue;
      const unitAmount =
        totalReceived === expectedSell
          ? unit.unitQuote
          : Math.max(1, Math.round((unit.unitQuote * totalReceived) / Math.max(1, expectedSell)));
      const result = applyTrade(
        preview,
        {
          type: "trade",
          action: "sell",
          item: unit.item,
          with: shop.id,
          amount: unitAmount,
          reason: "定稿回收核销",
        },
        d.base,
        d.data,
        {
          inCombat,
          ...(totalReceived !== expectedSell
            ? { tradeNarrative: d.narrative ?? "", tradeQuote: unitAmount }
            : {}),
        },
      );
      if (!result.ok) throw new NarrativeChangeConflictError(result.reason);
    }
  }

  const merchant = preview.merchants[shop.id];
  if (!merchant) return;
  const inventory = d.edit("inventory");
  inventory.merchants[shop.id] = merchant;
  inventory.supplyOrders = preview.supplyOrders;
  inventory.nextSupply = preview.nextSupply;
  for (const qh of preview.claimedQuickhacks) {
    if (!inventory.claimedQuickhacks.includes(qh)) {
      inventory.claimedQuickhacks.push(qh);
    }
  }
  for (const [id, soldObj] of Object.entries(preview.objects)) {
    if (soldObj.holder === `shop:${shop.id}` && inventory.objects[id]) {
      inventory.objects[id].holder = soldObj.holder;
      inventory.objects[id].location = null;
    }
  }
}

const damage =
  /(?:你|玩家)(?:的?(?:左|右)?(?:手臂|胳膊|臂|肩膀?|肩窝|腿|小腿|大腿|胸口|心口|脸|下唇|嘴唇|嘴角|下巴|腹部|肋骨|肋侧|鼻梁|额头|手掌|手背|侧腹|腰部|背部|后背))?(?:当场|又|狠狠|重重|被.{0,14})?(?:中弹|中枪|挨了(?:一|两|几)?(?:枪|刀|棍|棒|拳|脚|击|记|下|砸|踹|踢|抽|甩)|受了?伤|被打伤|砸伤|撞伤|击伤|烧伤|电击|流血|出血|骨折|骨裂|断了|脱臼|扭伤|挫伤|淤青|青紫|肿痛|撕裂|撕开|划伤|割伤|砍伤|擦伤|击穿|刺穿|贯穿|打穿)|(?:正中|击中|打中|砸中|砸进|砸在|踹中|踹在|踢中|踢在|撞中|撞进|撞在|抽在|甩在|磕上|磕在|捣在|撞上|擦伤|砍伤|划破|割破|刺穿|贯穿|击穿|打穿|咬伤|划伤|割伤)了?你的?(?:左|右)?(?:脸|头|肩|肩窝|胸|心口|下唇|嘴唇|嘴角|下巴|腹|鼻|腿|手|肋|臂|背|腰|小腿|大腿|胳膊)/u;
function verifyDamage(d: NarrativeDraft, clauses: string[], ledger: string[]) {
  const before = d.original("health");
  const after = d.current("health");
  const hits = clauses.filter((line) => damage.test(line));
  const credited = new Set<string>();
  const injured = new Set<string>();
  const windows = clauses.map((_, i) => clauses.slice(Math.max(0, i - 2), i + 1).join(" "));
  for (const { value, evidence } of d.creates("injury")) {
    if (d.narrative === undefined || !value.tier) continue;
    const owner = d.personOrPlayer(value.owner ?? "player");
    const npc = owner === "player" ? undefined : d.current("npc").npcs[owner];
    const names = npc ? [npc.name, npc.alias] : ["你", "玩家"];
    const matchesInjury = (line: string) =>
      names.some((name) => {
        if (!name || !line.includes(name)) return false;
        const subject = (npc ? line.replaceAll(/你|玩家/gu, "旁人") : line).replaceAll(name, "你");
        return (
          damage.test(subject) ||
          /你的?(?:左|右)?(?:手|臂|肩|肩窝|腿|胳膊|胸|心口|腹|脸|下唇|嘴唇|嘴角|下巴|头|背|肋|腰|鼻梁|膝|脚|肘|腕).{0,18}(?:伤|流血|出血|血痕|红线|血口|口子|裂开|撕裂|撕开|划破|割破|击穿|骨折|骨裂|打断|贯穿|刺穿|擦破|蹭破|磕破|烧焦|血流|鲜血|被击中|砸中|撞中|踹中|淤青|青紫|挫伤|肿痛|钝痛|剧痛|生疼|作痛|刺痛|火辣辣|肿胀|扭伤|脱臼|发青|发紫)|(?:砸在|砸进|砸中|抡在|顶在|顶进|磕上|磕在|捣在|踹在|踹中|踢在|踢中|撞在|撞进|撞中|撞上|抽在|甩在|掼在|击中|打中|划伤|割伤|擦伤|蹭破|擦破|肘击).{0,10}你|你.{0,24}(?:摔在|撞翻|仰倒|磕破|磕在|撕开|擦破|蹭破|淤青|青紫|挫伤|钝痛|剧痛|红肿|肿痛|脱臼|骨裂|扭伤)/u.test(
            subject,
          )
        );
      });
    const candidates = clauses.filter(matchesInjury);
    const windowIdx = windows.findIndex(
      (window, i) =>
        matchesInjury(window) &&
        (!evidence?.length ||
          evidence.some((q) => covers(window, q) || covers(clauses[i] ?? "", q))),
    );
    const quoteHasPlayerInjury =
      owner === "player" &&
      !!evidence?.length &&
      evidence.some(
        (q) =>
          evidenceMatches(d.narrative ?? "", q) &&
          matchesInjury(q) &&
          clauses.some((line) => covers(line, q)),
      );
    const hit =
      candidates.find((line) => !evidence?.length || evidence.some((q) => covers(line, q))) ??
      (windowIdx >= 0 ? windows[windowIdx] : undefined) ??
      (quoteHasPlayerInjury ? evidence?.find((q) => matchesInjury(q)) : undefined);
    if (!hit || evidence?.some((q) => !evidenceMatches(d.narrative ?? "", q)))
      throw new NarrativeChangeConflictError(`伤势缺少同一主体的实际受伤依据：${owner}`);
    const part = /左(?:手|臂|胳膊|肩)/u.test(hit)
      ? "left-arm"
      : /右(?:手|臂|胳膊|肩)/u.test(hit)
        ? "right-arm"
        : /左(?:大腿|小腿|腿)/u.test(hit)
          ? "left-leg"
          : /右(?:大腿|小腿|腿)/u.test(hit)
            ? "right-leg"
            : undefined;
    if (part && value.part && part !== value.part)
      throw new NarrativeChangeConflictError(`伤势部位与定稿不符：${value.part}`);
    const key = JSON.stringify([owner, part ?? value.part, hit]);
    if (injured.has(key)) throw new NarrativeChangeConflictError(`同一伤势重复登记：${owner}`);
    injured.add(key);
    if (owner === "player") credited.add(hit);
  }
  if (
    after.lostLimbs.some((limb) => !before.lostLimbs.includes(limb)) &&
    !clauses.some(
      (line) =>
        /你|玩家/u.test(line) &&
        /截肢|截断|切断|斩断|炸断|断肢|砍断|失去.{0,4}(?:臂|腿|手)/u.test(line),
    )
  )
    throw new NarrativeChangeConflictError("断肢缺少定稿中明确的玩家肢体损失依据");
  const hurt =
    after.injuries.some((wound) => {
      const old = before.injuries.find((entry) => entry.id === wound.id);
      return !old || old.tier !== wound.tier || (old.treated && !wound.treated);
    }) ||
    after.lostLimbs.some((limb) => !before.lostLimbs.includes(limb)) ||
    (before.condition !== after.condition && after.condition !== "up");
  if (
    (hits.length > 1 && hits.some((line) => !credited.has(line))) ||
    (!hurt &&
      (hits.length ||
        ledger.some((line) =>
          /(?:玩家|你)(?:新增伤势|受伤|中弹|中枪|新增伤口)|^(?:新增伤势|新伤|玩家伤势)[:：]/u.test(
            line,
          ),
        )))
  )
    throw new SettlementGap(
      "body",
      "定稿或交接单明确玩家受伤，未结算对应伤势，请核对 body.newInjuries 及归属",
    );
}

/** 仅核销，不从关键词、交接单或玩家意图合成补丁。首轮、校正和恢复都比对同一基线。 */
export function verifySettlement(
  d: NarrativeDraft,
  ledgerText: string | undefined,
  actions: readonly ActionRecord[],
  rng: Rng,
  flows?: readonly ItemFlow[],
) {
  const clauses = resultClauses(d.narrative ?? "");
  const ledger = resultClauses(ledgerText ?? "").filter(
    (s) => !/无变化|无新增|已结算|不变|未变化/u.test(s),
  );
  const ui = receipts(actions);
  const items = itemClaims(d, ui, flows);
  const cash = cashResults(
    clauses,
    ui,
    items.acknowledged,
    items.purchase || !!items.acknowledged.size,
  );
  let gap: SettlementGap | undefined;
  try {
    verifyCash(d, cash, ledger, ui);
  } catch (error) {
    if (!(error instanceof SettlementGap)) throw error;
    gap = error;
  }
  try {
    verifyItems(d, ui, items);
  } catch (error) {
    if (!(error instanceof SettlementGap) || !gap) throw error;
    throw new SettlementGap("trade", `${gap.message}；${error.message}`, error.item);
  }
  if (gap) throw gap;
  verifyShop(d, clauses, cash.entries, items);
  verifyDependencies(d, clauses, ledger, cash.entries, rng);
  verifyDeathCoverage(d, clauses);
  verifyDamage(d, clauses, ledger);
}
