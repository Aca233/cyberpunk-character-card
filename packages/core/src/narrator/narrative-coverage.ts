import type { Rng } from "../kernel/ports";
import { querySnapshot } from "../kernel/query";
import type { ActionRecord } from "../kernel/turnlog";
import { evidenceMatches } from "../shared/evidence";
import { itemCatalog, shopList, withWorldObjects } from "../systems/inventory/apply";
import { InventoryStateSchema } from "../systems/inventory/schema";
import { applyTrade, quoteTrade } from "../systems/inventory/trade";
import type { ItemFlow } from "./extract-wire";
import { carried } from "./narrative-assets";
import { type CashEntry, verifyDependencies } from "./narrative-dependencies";
import { NarrativeChangeConflictError, type NarrativeDraft, scoped } from "./narrative-draft";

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
  const paid: number[] = [];
  const credited: number[] = [];
  const items = new Map<string, number>();
  const received = (id: string, count = 1) => items.set(id, (items.get(id) ?? 0) + count);
  for (const record of actions) {
    const action = record.action;
    if (!action || typeof action !== "object" || !("type" in action)) continue;
    const amounts = record.notes.flatMap((note) => {
      const credit = /^欧元\s*\+([\d,]+)/u.exec(note);
      if (credit?.[1]) credited.push(Number(credit[1].replaceAll(",", "")));
      const match = /^欧元\s*[-−]([\d,]+)/u.exec(note);
      return match?.[1] ? [Number(match[1].replaceAll(",", ""))] : [];
    });
    if (amounts.length) paid.push(amounts.reduce((sum, amount) => sum + amount, 0));
    else if (action.type === "buyItem") {
      const price = record.notes.join("\n").match(/([\d,]+)\s*欧元/u)?.[1];
      if (price) paid.push(Number(price.replaceAll(",", "")));
    }
    if (
      action.type === "buyItem" &&
      !("forNpc" in action) &&
      "id" in action &&
      typeof action.id === "string"
    )
      received(action.id);
    if (
      (action.type === "lootCombatItem" || ("action" in action && action.action === "take")) &&
      "item" in action &&
      typeof action.item === "string"
    )
      received(
        action.item,
        "count" in action && typeof action.count === "number" ? action.count : 1,
      );
    if (action.type === "lootCombatAll") {
      for (const cmd of record.commands) {
        if (
          cmd &&
          typeof cmd === "object" &&
          "type" in cmd &&
          cmd.type === "combat" &&
          "item" in cmd &&
          typeof cmd.item === "string"
        )
          received(cmd.item);
      }
    }
  }
  return { paid, credited, items };
}

type Receipts = ReturnType<typeof receipts>;

/** 只允许基线重演产生的缺项开启手动补账。调用方不从模型、用户或存档文本解析权限。 */
export class SettlementGap extends NarrativeChangeConflictError {
  constructor(
    message: string,
    readonly item: { missing: "change" | "review" | "mismatch"; flow: ItemFlow },
  ) {
    super(message);
  }
}

type TransferProof = { flow: ItemFlow; evidence: string[] };

/** 两边均有真实旁白且净量相符，只有引文不同。只可复核关联，不因此增删物品。 */
export class TransferProofGap extends SettlementGap {
  readonly proofs: readonly TransferProof[];

  constructor(first: TransferProof, rest: TransferProof[]) {
    super(`随身物品 ${first.flow.id} 的变更与核对清单引文不符`, {
      missing: "mismatch",
      flow: first.flow,
    });
    this.proofs = [first, ...rest];
  }
}

function covers(line: string, quote: string) {
  return evidenceMatches(quote, line) || evidenceMatches(line, quote);
}

/** 不从正文、交接单或场景位置猜收支。按提交的结构化逐笔账对照真实钱包和冻结回执。 */
function verifyCash(d: NarrativeDraft, ui: Receipts): CashEntry[] {
  const entries: CashEntry[] = [];
  const before = d.original("economy").eddies;
  const after = d.current("economy").eddies;
  let balance: number | undefined;
  let net = 0n;
  for (const row of d.changes.updates) {
    if (row.target.kind !== "economy") continue;
    scoped(
      ["cash"],
      () => {
        const link = "link" in row ? row.link : undefined;
        const delta =
          "delta" in row && row.delta && typeof row.delta === "object" && "eddies" in row.delta
            ? row.delta.eddies
            : undefined;
        if (row.set && "eddies" in row.set && row.set.eddies !== undefined) {
          if (balance !== undefined || delta !== undefined || link)
            throw new NarrativeChangeConflictError("余额只能核对一次，不能附带另一笔收支");
          balance = row.set.eddies;
          return;
        }
        if (typeof delta !== "number" || !delta || !Number.isSafeInteger(delta))
          throw new NarrativeChangeConflictError("现金变化必须为非零安全整数");
        const receipted = delta < 0 ? ui.paid.includes(-delta) : ui.credited.includes(delta);
        if (receipted && !("separate" in row && row.separate))
          throw new NarrativeChangeConflictError("同额现金已在界面结算，只有独立的新收支才能另记");
        if (
          link &&
          ((link.kind !== "shop" && (link.goods || link.negotiated)) ||
            (link.kind !== "clinic" && link.sellOld))
        )
          throw new NarrativeChangeConflictError("现金关联包含不适用的交易字段");
        entries.push({ delta, link });
        net += BigInt(delta);
      },
      row,
    );
  }
  if (balance !== undefined && balance !== after)
    throw new NarrativeChangeConflictError(`余额 ${balance} 与逐笔结算后余额 ${after} 不符`);
  if (entries.length && BigInt(before) + net !== BigInt(after))
    throw new NarrativeChangeConflictError("现金逐笔合计与余额不符");
  if (
    !entries.length &&
    balance !== undefined &&
    balance !== before &&
    (ui.paid.includes(before - balance) || ui.credited.includes(balance - before))
  )
    throw new NarrativeChangeConflictError("仅凭余额不能重复结算已执行的同额界面操作");
  return entries;
}

function itemChanges(d: NarrativeDraft) {
  const beforeInv = d.original("inventory");
  const before = carried(beforeInv);
  const inventory = d.current("inventory");
  const after = carried(inventory);
  // 消耗核销与留置转移不是对外交易。买入即用也要按交付数量核价、扣库存。
  for (const adjustments of [d.consumed, d.placementTransfers]) {
    for (const [id, n] of adjustments) after.set(id, (after.get(id) ?? 0) + n);
  }
  for (const [instance, base] of d.lootInstances) {
    const quantity = after.get(instance) ?? 0;
    after.delete(instance);
    after.set(base, (after.get(base) ?? 0) + quantity);
  }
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
    scoped(
      ["items"],
      () => {
        const id =
          flow.id.startsWith("new:") && !d.localIds[flow.id.slice(4)]
            ? flow.id
            : d.resolve("item", flow.id);
        checkEvidence(id, flow.evidence);
        if (!Number.isSafeInteger(flow.delta) || !flow.delta)
          throw new NarrativeChangeConflictError(`随身物品 ${id} 的净变化量无效`);
        const target = flow.receipt ? acknowledged : pending;
        if (target.has(id))
          throw new NarrativeChangeConflictError(`随身物品 ${id} 的净变化重复登记`);
        if (flow.receipt && (flow.delta < 0 || flow.delta !== ui.items.get(id)))
          throw new NarrativeChangeConflictError(`界面回执与定稿交付的 ${id} 数量不符`);
        target.set(id, flow);
      },
      flow,
    );
  }
  return {
    changes,
    structured,
    pending,
    acknowledged,
    checkEvidence,
    reviewed: flows !== undefined,
  };
}

function verifyItems(d: NarrativeDraft, ui: Receipts, claims: ReturnType<typeof itemClaims>) {
  if (d.narrative === undefined) return;
  const { changes, structured, pending, acknowledged, checkEvidence } = claims;
  const unmatched: TransferProof[] = [];
  for (const [id, delta] of changes) {
    const flow = pending.get(id);
    if (delta > 0 && !flow?.shop && !flow?.lootFrom) {
      const here = d.current("world").location;
      const combat = d.current("combat");
      if (
        combat.groundLoot.some((row) => row.location === here && row.items.includes(id)) ||
        (combat.active?.location === here &&
          combat.active.foes.some(
            (foe) => (foe.state === "down" || foe.state === "dead") && foe.carry.includes(id),
          ))
      )
        throw new NarrativeChangeConflictError(
          `现场有同款战利品 ${id}，请用 itemFlows.lootFrom 指明来源；另有来源写 other`,
        );
    }
    if (flow && flow.delta !== delta)
      throw new SettlementGap(`随身物品 ${id} 变化 ${delta} 与核对清单 ${flow.delta} 不符`, {
        missing: "mismatch",
        flow,
      });
    if (structured.has(id)) continue;
    const evidence = itemEvidence(d, id);
    if (delta > 0 && ui.items.has(id)) {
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
      throw new SettlementGap(`随身物品 ${ref} 变化未列入实物核对清单`, {
        missing: "review",
        flow: { id: ref, delta, evidence },
      });
    }
    if (flow && !flow.evidence.some((q) => evidence.some((quote) => covers(q, quote))))
      unmatched.push({ flow, evidence });
  }
  for (const [id, flow] of pending) {
    // 抽取同时列出随身扣减与等额留置时，可核对该内部移动，但不能据此认领货款。
    if (!changes.has(id) && d.placementTransfers.get(id) === -flow.delta && !flow.shop) continue;
    if (!changes.has(id))
      throw new SettlementGap(
        `实物核对清单列有 ${id} 净变化 ${flow.delta}「${flow.evidence[0]?.slice(0, 64)}」，随身账缺项，请复核 items`,
        { missing: "change", flow },
      );
  }
  const [first, ...rest] = unmatched;
  if (first) throw new TransferProofGap(first, rest);
}

/** 只核销明确关联的一笔货款。其他礼物、车费、委托款不参与比价或扣库存。 */
function verifyShop(d: NarrativeDraft, cash: CashEntry[], claims: ReturnType<typeof itemClaims>) {
  const linked = cash.filter((e) => e.link?.kind === "shop");
  const accounted = new Set<string>();
  const stocks = d.changes.updates.filter((row) => row.target.kind === "shopStock");
  const inCombat = !!d.original("combat").active;
  const preview = linked.length ? InventoryStateSchema.parse(d.original("inventory")) : undefined;
  if (preview) {
    const inv = d.edit("inventory");
    // 同轮枪匠、订货和独立补货已先处理。物品持有从交易前快照预演，不向背包写第二次。
    preview.merchants = inv.merchants;
    preview.supplyOrders = inv.supplyOrders;
    preview.nextSupply = inv.nextSupply;
    const world = querySnapshot(d.time, {
      inventory: preview,
      world: d.current("world"),
      npc: d.current("npc"),
      economy: d.original("economy"),
      character: d.current("character"),
      commerce: d.current("commerce"),
      factions: d.current("factions"),
      logistics: d.current("logistics"),
      combat: d.original("combat"),
      cyberware: d.original("cyberware"),
      hacking: d.original("hacking"),
      shards: d.original("shards"),
    });
    for (const { delta, link } of linked) {
      const shop =
        shopList(d.data).find((s) => s.id === link?.id) ??
        preview.merchants[link?.id ?? ""]?.definition;
      if (!shop || !link?.goods?.length)
        throw new NarrativeChangeConflictError("商店交易缺少已登记商店或对应商品 id");
      const action = delta < 0 ? "buy" : "sell";
      const units: { item: string; price: number }[] = [];
      let expected = 0;
      for (const ref of link.goods) {
        const item = d.resolve("item", ref);
        const flow = claims.pending.get(item);
        const qty = claims.changes.get(item) ?? 0;
        if (
          (flow?.lootFrom && flow.lootFrom !== "other") ||
          !qty ||
          Math.sign(qty) === Math.sign(delta) ||
          accounted.has(item) ||
          (flow?.shop && flow.shop !== shop.id) ||
          claims.structured.has(item)
        )
          throw new NarrativeChangeConflictError(
            `${shop.name} 的 ${item} 缺少同方向、未重复认领的实物变更`,
          );
        if (
          stocks.some(
            (row) =>
              row.target.id === shop.id &&
              row.set &&
              "item" in row.set &&
              row.set.item &&
              d.resolve("item", row.set.item) === item,
          )
        )
          throw new NarrativeChangeConflictError(`${item} 已按交易核销，不可重复写入 shopStock`);
        accounted.add(item);
        const quote = quoteTrade(
          world,
          d.data,
          { action, item, with: shop.id },
          { checkFunds: false, inCombat },
        );
        if (!quote.ok) throw new NarrativeChangeConflictError(quote.reason);
        if (
          Math.abs(qty) > 1000 ||
          (action === "buy" && quote.left !== undefined && qty > quote.left)
        )
          throw new NarrativeChangeConflictError(`${shop.name} ${item} 数量超过库存或单笔上限`);
        expected += Math.abs(qty) * quote.price;
        for (let i = 0; i < Math.abs(qty); i++) units.push({ item, price: quote.price });
      }
      const total = Math.abs(delta);
      if (
        total !== expected &&
        (!link.negotiated ||
          total < units.length ||
          (action === "buy" && total < Math.floor(expected * 0.5)))
      )
        throw new NarrativeChangeConflictError(
          `${shop.name} 标准总价 ${expected} 与实付/实收 ${total} 不符或议价过低`,
        );
      let remaining = total,
        weight = expected;
      for (const [i, { item, price }] of units.entries()) {
        const amount = Math.min(
          remaining - (units.length - i - 1),
          Math.max(1, Math.round((remaining * price) / weight)),
        );
        remaining -= amount;
        weight -= price;
        const result = applyTrade(
          preview,
          { type: "trade", action, item, with: shop.id, amount, reason: "定稿交易核销" },
          world,
          d.data,
          {
            inCombat,
            ...(total !== expected
              ? { tradeNarrative: d.narrative ?? "", tradeQuote: amount }
              : {}),
          },
        );
        if (!result.ok) throw new NarrativeChangeConflictError(result.reason);
        const obj = inv.objects[item];
        if (action === "sell" && obj) {
          obj.holder = `shop:${shop.id}`;
          obj.location = null;
        }
      }
    }
    inv.nextSupply = preview.nextSupply;
  }
  for (const [id, flow] of claims.pending)
    if (flow.shop && !accounted.has(id))
      throw new NarrativeChangeConflictError(`${id} 的商店交付缺少对应 cash.link 货款`);
}

export function verifySettlement(
  d: NarrativeDraft,
  actions: readonly ActionRecord[],
  rng: Rng,
  flows?: readonly ItemFlow[],
) {
  const ui = receipts(actions);
  const cash = scoped(["cash"], () => verifyCash(d, ui));
  const items = scoped(["items"], () => {
    const claims = itemClaims(d, ui, flows);
    verifyItems(d, ui, claims);
    return claims;
  });
  scoped(["cash", "items"], () => verifyShop(d, cash, items));
  verifyDependencies(d, cash, rng);
}
