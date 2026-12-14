import { stateOf } from "../../domains";
import { defineOperationModule, type SystemContext } from "../../kernel/system";
import {
  canonicalQuoteTerms,
  priceMentioned,
  quoteTermsIssue,
  tradeEvidence,
} from "../../systems/commerce/quotes";
import {
  type AgreedQuote,
  type CommerceCommand,
  type CommerceInternal,
  type CommerceState,
  CommerceStateSchema,
  OfferCommandSchema,
  ServiceCommandSchema,
  UsedOfferSchema,
  WithdrawOfferSchema,
} from "../../systems/commerce/schema";
import { applyService, serviceSessionText } from "../../systems/commerce/services";
import { cyberwareCatalog, ripperdocList } from "../../systems/cyberware/apply";
import type { CyberwareState } from "../../systems/cyberware/schema";
import {
  defaultInstanceStateFromDef,
  itemCatalog,
  shopList,
  withWorldObjects,
} from "../../systems/inventory/apply";
import { isGunsmithShop } from "../../systems/inventory/gunsmith";
import { withMerchants } from "../../systems/inventory/merchants";
import {
  canAttachMod,
  type InventoryState,
  InventoryStateSchema,
} from "../../systems/inventory/schema";
import type { NpcState } from "../../systems/npc";
import { formatGameTime, merchantAt, type WorldClockState } from "../../systems/world";

type Offer = Extract<CommerceCommand, { type: "commerce.offer" }>;

/** 报价只承诺条件，不要求当前资金足够；实体及执行能力必须能被结算协议解析。 */
function offerReferenceIssue(offer: Offer, ctx: SystemContext): string | undefined {
  const termsIssue = quoteTermsIssue(offer);
  if (termsIssue) return termsIssue;
  const inventory = ctx.read<InventoryState>("inventory");
  const data = withMerchants(ctx.data, inventory.merchants);
  const catalog = itemCatalog(withWorldObjects(data, inventory.objects));
  const target = offer.definition ?? catalog.get(offer.target);
  if (offer.kind === "item" || (offer.kind === "gunsmith" && offer.action !== "convert")) {
    if (!target) return `未登记报价物件 ${offer.target}：首次展示待售实物需附 definition 与 origin`;
  }
  if (offer.kind === "gunsmith") {
    const shop = shopList(data).find((row) => row.id === offer.seller);
    if (!shop || !isGunsmithShop(shop, data)) return "枪匠报价需要实际提供工坊服务的商店身份";
    const weapon = catalog.get(offer.weapon ?? "");
    if (weapon?.kind !== "weapon") return `未登记枪匠武器 ${offer.weapon ?? ""}`;
    const state = inventory.objects[weapon.id]?.weaponState ?? defaultInstanceStateFromDef(weapon);
    if (offer.action === "install") {
      if (target?.kind !== "mod" || target.modSlot !== offer.slot)
        return "枪匠安装的 target 必须是对应槽位的真实改装件";
      const attach = canAttachMod(weapon, target, state, { ignoreLock: true });
      if (!attach.ok) return attach.reason;
      if (state?.mods[offer.slot ?? "muzzle"] !== offer.replace)
        return "枪匠报价的旧配件 replace 与实际槽位不一致，需按真实换装条件确认";
    } else if (offer.action === "detach" && state?.mods[offer.slot ?? "muzzle"] !== offer.target)
      return "枪匠拆卸报价的改装件与实际槽位不一致";
  }
  if (offer.kind === "cyberware" && !cyberwareCatalog(ctx.data).has(offer.target))
    return `未登记报价义体 ${offer.target}`;
  if (
    offer.kind === "cyberware" ||
    (offer.kind === "service" && offer.target === "neural-calibration")
  ) {
    if (
      !ripperdocList(ctx.data, ctx.read<CyberwareState>("cyberware")).some(
        (doc) => doc.id === offer.seller,
      )
    )
      return "义体与神经校准报价必须使用已登记的实际医生身份";
  }
  return undefined;
}

/** 仅补未知条件；已承诺的每一项、金额与有效期都不可借补登记改写。 */
function preservesExistingTerms(existing: AgreedQuote, offer: Offer): boolean {
  const before = canonicalQuoteTerms(existing);
  const after = canonicalQuoteTerms(offer);
  const fields = [
    "seller",
    "kind",
    "action",
    "target",
    "service",
    "weapon",
    "source",
    "slot",
    "lock",
    "conversion",
    "replace",
    "tradeIn",
    "part",
    "disposition",
  ] as const;
  return fields.every((field) => before[field] === undefined || before[field] === after[field]);
}

export const commerceOperations = defineOperationModule<
  CommerceState,
  CommerceCommand,
  CommerceInternal
>({
  id: "commerce",
  queries: ["world", "npc", "inventory", "cyberware"],
  commands: {
    "commerce.offer": OfferCommandSchema,
    "commerce.withdraw": WithdrawOfferSchema,
    "commerce.service": ServiceCommandSchema,
  },
  internal: {
    "commerce.used": UsedOfferSchema,
  },
  on: {
    "health.died": (draft) => {
      for (const session of Object.values(draft.sessions)) {
        if (session.status === "active" || session.status === "paused") {
          session.status = "exited";
          session.note = "玩家身亡，服务中断";
        }
      }
    },
    "combat.start": (draft) => {
      for (const session of Object.values(draft.sessions)) {
        if (session.status === "active" || session.status === "paused") {
          session.status = "exited";
          session.note = "现场爆发交火，服务被迫中止";
        }
      }
    },
    "world.arrived": (draft, ctx) => {
      const here = ctx.read<WorldClockState>("world").location;
      for (const session of Object.values(draft.sessions)) {
        if (session.status === "active" && here !== null && session.location !== here) {
          session.status = "paused";
          session.note = "已离开服务场所，会话暂挂";
        }
      }
    },
    "npc.died": (draft, ctx) => {
      const people = ctx.read<NpcState>("npc").npcs;
      for (const session of Object.values(draft.sessions)) {
        if (session.status !== "active" && session.status !== "paused") continue;
        const sellerDead = people[session.seller]?.alive === false;
        const subjectDead = session.subject !== null && people[session.subject]?.alive === false;
        if (sellerDead || subjectDead) {
          session.status = "exited";
          session.note = "服务方已身亡，会话终止";
        }
      }
    },
  },
  apply(draft, command, ctx) {
    if (command.type === "commerce.service") return applyService(draft, command, ctx);
    if (command.type !== "commerce.offer") {
      const quote = draft.quotes[command.id];
      if (quote?.status !== "offered") return { ok: false, reason: "报价不存在或已处理" };
      if (command.type === "commerce.used") {
        if (quote.expiresAt !== null && quote.expiresAt <= ctx.now)
          return { ok: false, reason: "报价已到期" };
        quote.status = "used";
      } else {
        if (!tradeEvidence(ctx.facts, command.evidence))
          return { ok: false, reason: "撤回报价缺少本轮正文证据" };
        quote.status = "withdrawn";
      }
      return { ok: true };
    }
    if (!tradeEvidence(ctx.facts, command.evidence))
      return { ok: false, reason: "报价缺少本轮正文中的对方承诺证据" };
    if (!priceMentioned(command.evidence, command.price))
      return { ok: false, reason: "报价金额与引用正文不符，不能凭空改价" };
    command = canonicalQuoteTerms(command);
    const referenceIssue = offerReferenceIssue(command, ctx);
    if (referenceIssue) return { ok: false, reason: referenceIssue };
    const person = ctx.read<NpcState>("npc").npcs[command.seller];
    if (person && !person.alive) return { ok: false, reason: "已死亡的人物不能提出新报价" };
    const existing = draft.quotes[command.id];
    if (existing) {
      const inventory = ctx.read<InventoryState>("inventory");
      const missingItem =
        (existing.kind === "item" ||
          (existing.kind === "gunsmith" && existing.action === "install")) &&
        !itemCatalog(withWorldObjects(ctx.data, inventory.objects)).has(existing.target);
      const incompleteTerms = quoteTermsIssue(existing) !== undefined;
      if (
        existing.status !== "offered" ||
        (existing.expiresAt !== null && existing.expiresAt <= ctx.now) ||
        !preservesExistingTerms(existing, command) ||
        existing.price !== command.price ||
        (command.expiresAt !== undefined && command.expiresAt !== existing.expiresAt) ||
        command.party !== undefined ||
        (!missingItem && !incompleteTerms) ||
        (missingItem && (command.definition === undefined || command.origin === undefined)) ||
        (!missingItem && command.definition !== undefined)
      )
        return {
          ok: false,
          reason: "报价 id 已存在，只能保持原价、有效期和已知条件补全缺失实物或必要条款",
        };
      const location = ctx.read<WorldClockState>("world").location;
      const data = withMerchants(ctx.data, inventory.merchants);
      const shop = shopList(data).find((row) => row.id === command.seller);
      const clinic = ripperdocList(data, ctx.read<CyberwareState>("cyberware")).find(
        (row) => row.id === command.seller,
      );
      const party = person ?? draft.parties[command.seller];
      if (
        location === null ||
        (shop || clinic
          ? !merchantAt(data, command.seller, (shop ?? clinic)?.location ?? "", location)
          : party?.location !== location)
      )
        return { ok: false, reason: "须在原交易对方现场重新展示并确认，才能补全原报价" };
      const {
        type: _type,
        party: _party,
        expiresAt: _expiry,
        definition,
        origin,
        ...terms
      } = command;
      draft.quotes[command.id] = { ...existing, ...terms };
      return {
        ok: true,
        notes: ["已按原价和既有条件补全报价；尚未付款或交付"],
        ...(definition && origin
          ? {
              emit: [
                {
                  type: "inventory.offerItem",
                  offer: command.id,
                  definition,
                  origin,
                },
              ],
            }
          : {}),
      };
    }
    if (command.expiresAt !== undefined && command.expiresAt <= ctx.now)
      return { ok: false, reason: "新报价已经到期" };
    const inventory = ctx.read<InventoryState>("inventory");
    const data = withMerchants(ctx.data, inventory.merchants);
    const known =
      shopList(data).some((shop) => shop.id === command.seller) ||
      ripperdocList(data, ctx.read<CyberwareState>("cyberware")).some(
        (doc) => doc.id === command.seller,
      );
    const location = ctx.read<WorldClockState>("world").location;
    if (!known && !person && !draft.parties[command.seller]) {
      if (!command.party || command.party.location !== location)
        return { ok: false, reason: "未知交易对方需要登记现场身份和地点" };
      draft.parties[command.seller] = { id: command.seller, ...command.party };
    } else if (command.party) return { ok: false, reason: "已有交易对方不重复登记或改写身份" };
    const { type: _type, party: _party, expiresAt, definition, origin, ...terms } = command;
    draft.quotes[command.id] = {
      ...terms,
      at: ctx.now,
      expiresAt: expiresAt ?? null,
      status: "offered",
    };
    return {
      ok: true,
      notes: ["已记录对方报价；报价本身不支付或交付"],
      ...(definition && origin
        ? { emit: [{ type: "inventory.offerItem", offer: command.id, definition, origin }] }
        : {}),
    };
  },
  rules: [
    {
      id: "commerce",
      title: "交易约定",
      commands: ["commerce.offer", "commerce.withdraw", "commerce.service"],
      when: (state, input) =>
        Object.values(state.quotes).some((q) => q.status === "offered") ||
        Object.values(state.sessions).some((s) => ["active", "paused"].includes(s.status)) ||
        /买|卖|价格|报价|砍价|讲价|赊|赠|免费|交换|安装|维修|拆卸|吃|喝|住|超梦|性偶|玩偶|云顶|扭扭街|丽姿|服务|付|转|汇|款|定金|尾款|现钞|扫码|破译|打点|酬金|小费|费用|收费|交钱|给钱/.test(
          input.text,
        ),
      judge:
        "- 询价、讨价还价和提出条件不等于购买。花钱意图须指明实际交易对方和物件；已谈妥条件引用报价 id，不另猜折扣。同一交易有多个有效报价时，按玩家选定的完整条件引用对应 offer，不能按报价顺序或金额猜选。若【交易报价】标明缺待售实物或必要条款，不能直接成交，应先让原卖方在现场重新展示并确认原价与缺失条件。枪匠必须沿用实际武器、来源、槽位、固锁和旧配件条件；具体服务身份 target 与执行类型 service 不混用。",
      narrate:
        "- 同一交易的报价、货源和拒售原因沿用给定事实；报价成立不代表玩家已接受，不替玩家完成购买、赊账或出售旧义体。会所点播超梦与街头/云顶服务按自然对话成交即可，不把夜之城消费写成法务表单。",
      text: "- 对方明确认可的新价格写 commerce.offer（evidence 引用本轮正文中的对方报价）；并列选项各存独立 id，证据保留各自完整价格和附带条件。新报价不自动替代旧报价，只有对方明确撤回才写 commerce.withdraw；报价顺序不表示玩家选择。仅保存报价不发 trade、gunsmith 或 cyberware。确实成交时由对应交易指令统一处理钱货，不另发 item gain 或 money。\n- 若已有未成交报价缺待售实物或必要条款，在原卖方于现场重新展示并重申原价与缺失条件后，沿用原报价 id、原价、原有效期和全部已有条件补发 commerce.offer；本笔只补全、不付款或交付。item/buy 与 gunsmith/install/source:shelf 的目录外实物必须附 definition 与 origin，枪匠只能登记 mod。不得删除定义来绕过校验。\n- 枪匠报价必须记 weapon；install 同时记 source/slot/lock 及实际 replace；detach 记实际 slot；convert 记 conversion，precision-lock 另记 slot。自由服务 target 保留具体业务 id、service 用 favor/info，后续成交带 serviceTarget 或引用同一 offer。神经校准固定 neural-calibration，走 cyberware calibrate，不写普通 service。\n- 店内超梦（bd-session）与成年服务（adult-service）直接按店价或谈妥的 commerce.offer 走 trade 结算；仅在实际开展会所/街头服务时可用 commerce.service（start/pause/resume/finish/exit）记录当前在场会话，时间由 world 正常推进。",
    },
  ],
  sections: [
    {
      order: 77,
      title: "交易报价",
      render: ({ world, input, data, onSource, referencedNpcs }) => {
        const state = CommerceStateSchema.parse(stateOf(world, "commerce") ?? {});
        const inventory = InventoryStateSchema.parse(stateOf(world, "inventory") ?? {});
        const catalog = itemCatalog(withWorldObjects(data ?? {}, inventory.objects));
        const here = (stateOf(world, "world") as WorldClockState).location;
        const parties = Object.values(state.parties).filter(
          (p) => p.location === here || input.text.includes(p.name) || input.text.includes(p.id),
        );
        const quotes = Object.values(state.quotes).filter(
          (q) => q.status === "offered" && (q.expiresAt === null || q.expiresAt > world.time),
        );
        const localSellers = new Set(parties.map((p) => p.id));
        for (const rows of [data?.shops, data?.ripperdocs]) {
          if (!Array.isArray(rows)) continue;
          for (const row of rows) {
            if (merchantAt(data ?? {}, row.id, row.location, here) || input.text.includes(row.name))
              localSellers.add(row.id);
          }
        }
        const people = (stateOf(world, "npc") as NpcState).npcs;
        for (const person of Object.values(people)) {
          if (
            person.location === here ||
            input.text.includes(person.name) ||
            referencedNpcs?.has(person.id)
          )
            localSellers.add(person.id);
        }
        const relevant = quotes.filter(
          (q) =>
            input.text.includes(q.id) ||
            input.text.includes(q.target) ||
            input.text.includes(q.seller) ||
            localSellers.has(q.seller),
        );
        const lines = [
          ...parties.map((p) => `交易对方 ${p.id}：${p.name}，地点 ${p.location}`),
          ...relevant.map((q) => {
            onSource?.(`quote:${q.id}`, "有效报价");
            const missingItem =
              ((q.kind === "item" && q.action === "buy") ||
                (q.kind === "gunsmith" && q.action === "install")) &&
              !catalog.has(q.target);
            const termsIssue = quoteTermsIssue(q);
            const expiry = q.expiresAt !== null ? `；有效期至 ${formatGameTime(q.expiresAt)}` : "";
            const missingHint =
              missingItem || termsIssue
                ? `；待现场补全：${[missingItem ? "缺待售实物记录，需完整 definition 与 origin" : undefined, termsIssue].filter(Boolean).join("；")}（未补全前不可成交；须原卖方现场重新展示并确认原价与缺失条件，沿原 id、金额、有效期和全部已知条件补发 commerce.offer）`
                : "";
            const gunTerms =
              q.kind === "gunsmith"
                ? `；枪匠条款 ${JSON.stringify({ weapon: q.weapon, source: q.source, slot: q.slot, lock: q.lock, conversion: q.conversion })}`
                : "";
            const service =
              q.kind === "service" && q.target !== "neural-calibration"
                ? `；执行类型 ${canonicalQuoteTerms(q).service ?? "待确认"}`
                : "";
            return `报价 ${q.id}：${q.seller} ${q.action} ${q.target}，最终对价 ${q.price} 欧元${gunTerms}${service}${q.replace ? `；拆下 ${q.replace}` : ""}${q.part ? `；自带实物 ${q.part}` : ""}${q.disposition ? `；旧件去向 ${q.disposition}` : q.tradeIn ? "；出售旧件" : ""}${expiry}；尚未成交${missingHint}；来源：${q.evidence}`;
          }),
          ...Object.values(state.sessions)
            .filter(
              (s) =>
                ["active", "paused"].includes(s.status) ||
                localSellers.has(s.seller) ||
                input.text.includes(s.id) ||
                (s.subject !== null && input.text.includes(s.subject)),
            )
            .sort((a, b) => b.startedAt - a.startedAt)
            .slice(0, 8)
            .map(serviceSessionText),
        ];
        return lines.length ? lines.join("\n") : undefined;
      },
    },
  ],
});
