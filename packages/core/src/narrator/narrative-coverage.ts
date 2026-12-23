import type { ActionRecord } from "../kernel/turnlog";
import { evidenceMatches, normalizeEvidenceText } from "../shared/evidence";
import { itemCatalog } from "../systems/inventory/apply";
import type { InventoryState } from "../systems/inventory/schema";
import { equipmentAliases } from "./equipment-names";
import { NarrativeChangeConflictError, type NarrativeDraft } from "./narrative-draft";
import { resultClauses } from "./narrative-evidence";

/** 回执来自准备时冻结的有效操作，不能用“本轮有过 UI 操作”笼统豁免后续结算。 */
function receipts(actions: readonly ActionRecord[]) {
  const paid: number[] = [];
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

const digits = "零一二三四五六七八九";
const units: Record<string, number> = { 十: 10, 百: 100, 千: 1000, 万: 10000 };
function amountOf(raw: string): number {
  if (/^\d+$/.test(raw)) return Number(raw);
  let high = 0,
    subtotal = 0,
    digit = 0;
  for (const ch of raw.replaceAll("两", "二")) {
    const unit = units[ch];
    if (!unit) digit = digit * 10 + digits.indexOf(ch);
    else if (unit === 10000) {
      high = (subtotal + digit) * unit;
      subtotal = digit = 0;
    } else {
      subtotal += (digit || 1) * unit;
      digit = 0;
    }
  }
  return high + subtotal + digit;
}

const currency =
  /(?:€\$?|\$)\s*(\d+)|(\d+|[零一二两三四五六七八九十百千万]+)\s*(?:欧元|欧币|块钱?|欧|€\$?|Eddies)/iu;
const payment =
  /(?:你|玩家)(?:已经|当场|直接|随手|又|也|再|刚刚|刚|一共|总共|一口气|最终|随后|立刻|爽快地|实际){0,3}(?:(?:向|给).{1,10}?)?(?:付(?:了|出|清|给|款)?|支付|花(?:了|掉|费)|转(?:了|给|出|账)|刷(?:了|走)|交了|掏了|用.{1,16}买)|(?:你|玩家)(?:把|将).{1,24}?(?:转给|转了|付给|递给|交给|塞给|转到)|(?:你的?(?:账户|钱包|余额|现金)|账户|钱包|余额).{0,8}?(?:扣除|扣掉|扣了|扣款|划走|减少|少了)|^(?:扣款成功|付款成功|支付成功|实际支付|实付|已扣款)/u;
const income =
  /(?:你|玩家)(?:当场|已经|又|刚刚)?(?:收到了?|收下|获得|入账|拿到了?|赚了|进账)|(?:给你|向你)转(?:了|账)|转给了?你|(?:她|他|对方).{0,18}?(?:付给|转给|交给).{0,8}你|(?:你的?(?:账户|钱包|余额)|^)(?:里)?(?:到账|入账|多了|增加)/u;
const ledgerDebit =
  /(?:现金|欧元|余额|支出|支付|付款|扣款)\s*[:：]?\s*(?:减少|支出|扣除|花费|支付|[-−])?\s*(\d+|[零一二两三四五六七八九十百千万]+)/u;
const more = /又|再(?:次)?(?:付|花|转|买|收)|另(?:外)?(?:付|加|买)|第二笔/u;

function verifyCash(d: NarrativeDraft, clauses: string[], ledger: string[], ui: Receipts) {
  const amounts: number[] = [];
  let received = 0;
  let balance: number | undefined;
  for (const clause of clauses) {
    const match = currency.exec(clause);
    const raw = match?.[1] ?? match?.[2];
    if (!raw) continue;
    const amount = amountOf(raw);
    if (/余额(?:变为|变成|剩下|剩余|还剩|只剩|为|是|[:：])|你(?:的账户里|身上)?还剩/u.test(clause))
      balance = amount;
    else if (
      payment.test(clause) &&
      !/付给你|转给你|替你付|帮你付|你(?:的|身边的).+付了/u.test(clause)
    ) {
      const index = more.test(clause) ? -1 : ui.paid.indexOf(amount);
      if (index < 0) amounts.push(amount);
      else ui.paid.splice(index, 1);
    } else if (income.test(clause) && !/价值|标价|售价|报价|要价/u.test(clause)) {
      const index = more.test(clause) ? -1 : ui.credited.indexOf(amount);
      if (index < 0) received += amount;
      else ui.credited.splice(index, 1);
    }
  }
  const original = d.original("economy").eddies;
  const actual = d.current("economy").eddies;
  const spent = amounts.reduce((sum, value) => sum + value, 0);
  const hasCash = d.changes.updates.some((row) => row.target.kind === "economy");
  const statedDebit = ledger.some(
    (line) => /减少|支出|扣除|花费|支付|[-−]|付款|扣款/u.test(line) && ledgerDebit.test(line),
  );
  if (balance !== undefined && actual !== balance)
    throw new NarrativeChangeConflictError(`定稿余额为 ${balance} 欧元，候选余额 ${actual} 不符`);
  if (spent && (d.expenses ? d.expenses !== spent : original - actual !== spent - received))
    throw new NarrativeChangeConflictError(
      `定稿已付款 ${spent} 欧元，现金支出遗漏或金额不符，请核对 cash`,
    );
  if (
    statedDebit &&
    !hasCash &&
    !amounts.length &&
    !ui.paid.length &&
    !clauses.some((s) => payment.test(s) && currency.test(s))
  )
    throw new NarrativeChangeConflictError(
      "交接单列有现金支出，定稿和现金账未核实，不能仅据交接单扣款",
    );
  if (!hasCash && !received) return;
  for (const row of d.changes.updates) {
    if (row.target.kind !== "economy") continue;
    if (row.evidence?.some((q) => !evidenceMatches(d.narrative ?? "", q)))
      throw new NarrativeChangeConflictError("现金引文不在定稿中");
  }
  if ((balance === undefined || spent || received) && actual - original !== received - spent) {
    throw new NarrativeChangeConflictError(
      `定稿记载实际收支净额 ${received - spent}，但现金变化为 ${actual - original} 欧元`,
    );
  }
  if (d.expenses > spent && balance === undefined)
    throw new NarrativeChangeConflictError("现金结算包含定稿未能核实的额外支出，请逐笔对照 cash");
}

function carried(state: InventoryState) {
  const counts = new Map(Object.entries(state.backpack));
  for (const id of [...Object.values(state.clothing), state.healing?.id, state.grenade?.id]) {
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

const gain =
  /(?:你|玩家)(?:当场|顺手|随手|直接|已经|又|刚刚|终于|一把|也|从.{1,14}?)?(?:获得|收下|拿到|买下|买了|买到|接过|捡起|拾起|捡到|拾取|缴获|拿走|收起|收好|接住)|(?:你|玩家)(?:把|将).{1,32}?(?:揣进|装进|塞进|放进|收进|收入|放入|塞入|揣入|收入囊中|收了起来)|(?:塞进|塞入|放进|装进)你的(?:背包|口袋|内袋)|(?:塞给|交给|递给)了?你(?:一|两|三|那|这|了)|(?:他|她|对方)(?:把|将).{1,32}?(?:塞到|递到|放到)你手里/u;
const nonItem =
  /(?:收下|拿到|获得|买下|接过|接住|收起|收好)(?:了)?(?:消息|报酬|钱|定金|尾款|现金|欧元|情报|线索|地址|机会|许可|委托|任务|权限|答复|电话|话头|话茬|视线|笑容|目光|拳头|对方的手)|(?:放|塞|揣|收)回|(?:你把|你将)(?:手|双手|左手|右手|自己的|手机)|(?:吃掉|喝掉|喝光|喝干|喝下|用掉|还给|递还|当场使用)/u;
function verifyItems(d: NarrativeDraft, clauses: string[], ledger: string[], ui: Receipts) {
  const results = clauses.filter(
    (clause) =>
      gain.test(clause) && !nonItem.test(clause) && !(income.test(clause) && currency.test(clause)),
  );
  const hints = ledger.filter((line) =>
    /(?:物品|随身|背包|玩家|^)(?:[:：])?\s*(?:新增|增加|获得|得到|收下|入手|\+)/u.test(line),
  );
  // 除了查漏，也反向核对明确否定的交付；取完整句，避免抽取截掉「没拿走」。
  const denied = (d.narrative ?? "")
    .split(/[。！？；\n]/u)
    .filter((sentence) =>
      /(?:没(?:有|能)?|并未|未曾|拒绝)(?:拿走|带走|收下|接过|买下|拿到|领取|取走)/u.test(sentence),
    );
  if (!results.length && !hints.length && !ui.items.length && !denied.length) return;
  const before = carried(d.original("inventory"));
  const inventory = d.current("inventory");
  const added = [...carried(inventory)]
    .filter(([id, count]) => count > (before.get(id) ?? 0))
    .map(([id]) => id);
  const catalog = d.data.items ? itemCatalog(d.data) : undefined;
  const matches = (id: string, line: string) => {
    const name = inventory.objects[id]?.definition.name ?? catalog?.get(id)?.name;
    const text = normalizeEvidenceText(line);
    if (name?.endsWith("水") && /瓶水|瓶装水|矿泉水/u.test(line)) return true;
    const aliases = [id, ...(name ? equipmentAliases("item", { id, name }) : [])];
    return aliases.some(
      (value) =>
        value &&
        normalizeEvidenceText(value).length >= 2 &&
        text.includes(normalizeEvidenceText(value)),
    );
  };
  for (const id of added) {
    if (denied.some((line) => matches(id, line)) && !results.some((line) => matches(id, line)))
      throw new NarrativeChangeConflictError(`定稿否定取得物品 ${id}，不能仅凭提及增加库存`);
  }
  for (const id of ui.items) {
    if (added.includes(id) && !results.some((line) => more.test(line) && matches(id, line)))
      throw new NarrativeChangeConflictError(`物品 ${id} 已在界面结算，不能重复获得`);
  }
  for (const line of [...results, ...hints]) {
    const context = /(?:把|将)(?:它|东西|这东西)|(?:收下|接过)了?它/u.test(line)
      ? clauses.join(" ")
      : line;
    if (!more.test(line) && ui.items.some((id) => matches(id, context))) continue;
    if (added.some((id) => matches(id, context))) continue;
    throw new NarrativeChangeConflictError(
      `定稿或交接单有得物「${line.slice(0, 64)}」，缺少对应随身物品增加，请核对 items`,
    );
  }
}

const damage =
  /(?:你|玩家)(?:的?(?:左|右)?(?:手臂|胳膊|臂|肩膀?|腿|小腿|大腿|胸口|脸|腹部|肋骨|鼻梁|额头|手掌|手背|侧腹|腰部))?(?:当场|又|被.{0,12})?(?:中弹|中枪|挨了(?:一|两)(?:枪|刀)|受了?伤|被打伤|流血|出血|骨折|断了|撕裂|划伤|割伤|砍伤|擦伤|击穿|刺穿|贯穿|打穿)|(?:正中|击中|打中|擦伤|砍伤|划破|割破|刺穿|贯穿|击穿|打穿|咬伤|划伤|割伤)了?你的(?:左|右)?(?:脸|头|肩|胸|腹|鼻|腿|手|肋|臂|背|腰|小腿|大腿|胳膊)/u;
function verifyDamage(d: NarrativeDraft, clauses: string[], ledger: string[]) {
  const before = d.original("health");
  const after = d.current("health");
  const hurt =
    after.injuries.some((wound) => {
      const old = before.injuries.find((entry) => entry.id === wound.id);
      return !old || old.tier !== wound.tier || (old.treated && !wound.treated);
    }) ||
    after.lostLimbs.some((limb) => !before.lostLimbs.includes(limb)) ||
    (before.condition !== after.condition && after.condition !== "up");
  if (
    !hurt &&
    (clauses.some((line) => damage.test(line)) ||
      ledger.some((line) =>
        /(?:玩家|你)(?:新增伤势|受伤|中弹|中枪|新增伤口)|^(?:新增伤势|新伤|玩家伤势)[:：]/u.test(
          line,
        ),
      ))
  )
    throw new NarrativeChangeConflictError(
      "定稿或交接单明确玩家受伤，未结算对应伤势，请核对 body.newInjuries 及归属",
    );
}

/** 仅核销，不从关键词、交接单或玩家意图合成补丁。首轮、校正和恢复都比对同一基线。 */
export function verifySettlement(
  d: NarrativeDraft,
  ledgerText: string | undefined,
  actions: readonly ActionRecord[],
) {
  const clauses = resultClauses(d.narrative ?? "");
  const ledger = resultClauses(ledgerText ?? "").filter(
    (s) => !/无变化|无新增|已结算|不变|未变化/u.test(s),
  );
  const ui = receipts(actions);
  verifyCash(d, clauses, ledger, ui);
  verifyDamage(d, clauses, ledger);
  verifyItems(d, clauses, ledger, ui);
}
