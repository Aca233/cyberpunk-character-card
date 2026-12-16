import { z } from "zod";
import { stateOf } from "../../domains";
import type { WorldReadModel } from "../../kernel/query";
import { agreedQuote, invalidQuote, merchantProvider, type QuoteFailure } from "../commerce";
import { chromeCareStatus, EconomyStateSchema, MONEY_CAP } from "../economy";
import { HealthStateSchema } from "../health";
import { type ShopMood, shopMood } from "../inventory";
import { merchantAt, WorldClockStateSchema } from "../world";
import { cyberwareCatalog, repairCost, ripperdocList, tradeInValue } from "./apply";
import {
  CyberwareStateSchema,
  type CyberwareTerms,
  checkCyberwareInstall,
  cyberwareExclusiveGroup,
  type Ripperdoc,
} from "./schema";
import { actualStock, clinicState, initialClinicStaff } from "./stock";

export const DoctorRosterSchema = z.object({
  npcs: z
    .record(
      z.string(),
      z.object({
        name: z.string(),
        alive: z.boolean(),
        location: z.string().nullable().optional(),
        met: z.boolean().default(false),
        offscreenDeath: z.object({ knownAt: z.number().nullable() }).nullable().optional(),
      }),
    )
    .default({}),
});

/** 玩家视角的诊所停业原因：若医生离屏死亡且玩家尚不知情，不泄底「已身亡」 */
export function visibleClinicClosureReason(
  doc: Ripperdoc,
  clinic: {
    readonly open: boolean;
    readonly reason: string | null;
    readonly staff: readonly string[];
  },
  roster: z.infer<typeof DoctorRosterSchema>["npcs"],
): string | null {
  if (clinic.open) return null;
  const reason = clinic.reason;
  if (!reason) return null;
  if (reason.includes("身亡")) {
    const staffIds = [
      ...(doc.keeperNpc ? [doc.keeperNpc] : []),
      ...doc.serviceNpcs,
      ...clinic.staff,
    ];
    const anyDeathKnown = staffIds.some((id) => {
      const card = roster[id];
      return (
        card !== undefined &&
        !card.alive &&
        (card.offscreenDeath == null || card.offscreenDeath.knownAt !== null)
      );
    });
    if (staffIds.length > 0 && !anyDeathKnown) {
      return "坐诊义体医生暂未出诊，诊所暂停营业";
    }
  }
  return reason;
}

/** 未登记位置不等于离场；其他已登记服务医生可以接诊。 */
export function clinicProvider(
  doc: Ripperdoc,
  roster: z.infer<typeof DoctorRosterSchema>["npcs"],
  ids: readonly string[] = initialClinicStaff(doc),
  data: Readonly<Record<string, unknown>> = {},
  options: { readonly medicalLocation?: string } = {},
):
  | { readonly ok: true; readonly id: string; readonly name: string }
  | { readonly ok: false; readonly reason: string } {
  if (ids.length === 0) return { ok: false, reason: "诊所当前没有已登记服务人员" };
  // 普通看伤可在医生实际在场的房间办理；不把该房间当成诊所货架或手术场所。
  const medicalLocation = options.medicalLocation;
  const presentDoctor =
    medicalLocation === undefined
      ? undefined
      : ids.find((id) => roster[id]?.alive && roster[id]?.location === medicalLocation);
  const provider =
    medicalLocation === undefined
      ? merchantProvider(doc, roster, ids, data)
      : presentDoctor === undefined
        ? undefined
        : { id: presentDoctor, person: roster[presentDoctor] };
  if (provider)
    return {
      ok: true,
      id: provider.id,
      name:
        provider.person?.name ??
        (provider.id === doc.keeperNpc || provider.id === doc.id ? doc.name : provider.id),
    };
  return { ok: false, reason: `${doc.name}的诊所当前没有已登记的在场医生可以提供服务` };
}

export type CyberwareQuoteRequest = CyberwareTerms;

export interface CyberwareQuote {
  readonly action: CyberwareQuoteRequest["action"];
  readonly doc: string;
  readonly docName: string;
  readonly provider: string;
  readonly providerId: string;
  readonly part: string | null;
  readonly disposition: "keep" | "sell" | "scrap" | null;
  readonly startsAt: number;
  readonly endsAt: number;
  readonly stockRevision: number;
  readonly debtDue: number | null;
  readonly id?: string | undefined;
  readonly name: string;
  /** 面板展示的折抵前金额；减去 tradeIn 等于本次实际应付 total。 */
  readonly price: number;
  readonly tradeIn: number;
  /** 本次应付净价；拆卸回收时为 0，回收所得见 receive。 */
  readonly total: number;
  readonly cash: number;
  readonly credit: number;
  readonly receive: number;
  readonly replaces: { readonly id: string; readonly name: string } | null;
  readonly offer: string | null;
  /** 报价可以展示，但余额或赊账条件不满足时不可成交。 */
  readonly blocked: string | null;
}

export type CyberwareQuoteResult =
  | { readonly ok: true; readonly quote: CyberwareQuote }
  | QuoteFailure;

/** 见面就打的势力所属义体诊所拒诊 */
export function clinicMoodLock(mood: ShopMood | undefined): string | null {
  if (!mood || mood.factor !== null) return null;
  return `医生是${mood.name}的人，${mood.name}要你的命，拒绝接诊`;
}

/** 给诊所界面展示的势力/火拼调价说明 */
export function clinicMoodLabel(mood: ShopMood): string {
  if (mood.factor === null) return `${mood.name} · 见面就打（拒诊）`;
  const pct = Math.round((mood.factor - 1) * 100);
  const delta = pct === 0 ? "原价" : pct < 0 ? `${pct}%` : `+${pct}%`;
  if (mood.faction === "contested") return `${mood.name} · 货源紧缺 ${delta}`;
  const base = mood.member ? `${mood.name}本帮价` : `${mood.name}关系价`;
  return mood.contested ? `${base}（火拼加价 ${delta}）` : `${base} ${delta}`;
}

/** 只读报价：面板、按钮、判断与实际成交共用，不扣款、不借款、不消费报价。 */
export function quoteCyberware(
  world: WorldReadModel,
  data: Readonly<Record<string, unknown>>,
  request: CyberwareQuoteRequest,
  options: { service?: string; checkFunds?: boolean } = {},
): CyberwareQuoteResult {
  const state = CyberwareStateSchema.parse(stateOf(world, "cyberware"));
  const doc = ripperdocList(data, state).find((d) => d.id === request.doc);
  if (!doc) return invalidQuote(`没有登记义体医生 ${request.doc}，请核对医生 id`);
  const location = WorldClockStateSchema.parse(stateOf(world, "world")).location;
  if (!merchantAt(data, doc.id, doc.location, location))
    return { ok: false, reason: `不在${doc.name}的诊所，先去那里` };
  if ((stateOf(world, "combat") as { active?: unknown } | undefined)?.active)
    return { ok: false, reason: `${doc.name}诊所附近正在交火，医生已锁门避险，请先脱离战斗` };
  const clinic = clinicState(state, doc, world.time);
  const roster = DoctorRosterSchema.parse(stateOf(world, "npc") ?? {}).npcs;
  if (!clinic.open) {
    return {
      ok: false,
      reason: `诊所暂停服务：${visibleClinicClosureReason(doc, clinic, roster) ?? "暂未开诊"}`,
    };
  }
  const provider = clinicProvider(doc, roster, clinic.staff, data);
  if (!provider.ok) return provider;
  const startsAt = request.startAt ?? world.time;
  const targetModel =
    request.part && state.parts[request.part] ? state.parts[request.part]?.model : request.id;
  const targetDef = targetModel ? cyberwareCatalog(data).get(targetModel) : undefined;
  const targetGroup = targetDef ? cyberwareExclusiveGroup(targetDef) : null;
  const duration =
    request.action === "buy" || request.action === "repay"
      ? 0
      : request.action === "calibrate"
        ? 30
        : request.action === "install"
          ? targetGroup === "fullBorg"
            ? 480
            : targetGroup === "spineDrive" ||
                targetGroup === "armMount" ||
                targetGroup === "capacityCore" ||
                targetDef?.slot === "legs"
              ? 180
              : doc.serviceMinutes.install
          : doc.serviceMinutes[request.action];
  const endsAt = startsAt + duration;
  const needsChair = duration > 0 || request.action === "calibrate";
  if (needsChair && !clinic.equipment.includes("surgery"))
    return { ok: false, reason: "诊所缺少可用手术设备" };
  if (
    needsChair &&
    Object.values(state.services).some(
      (service) =>
        service.id !== options.service &&
        ["booked", "active"].includes(service.status) &&
        service.provider === provider.id &&
        (duration ? service.scheduledAt < endsAt : service.scheduledAt <= startsAt) &&
        service.endsAt > startsAt,
    )
  )
    return { ok: false, reason: `${provider.name}在这个时段已有服务预约` };
  const common = {
    providerId: provider.id,
    part: request.part ?? null,
    disposition: null,
    startsAt,
    endsAt,
    stockRevision: clinic.revision,
    debtDue: request.credit && doc.creditDays !== null ? startsAt + doc.creditDays * 1440 : null,
  } as const;
  const eddies = EconomyStateSchema.parse(stateOf(world, "economy")).eddies;
  const docDebts = state.debts.filter((d) => d.doc === doc.id);
  const debtAmount = docDebts.reduce((sum, d) => sum + d.amount, 0);
  const hasOverdueDebt = docDebts.some((d) => d.due !== null && d.due <= world.time);
  if (request.action === "repay") {
    if (
      request.offer ||
      request.id ||
      request.part ||
      request.replace ||
      request.tradeIn ||
      request.credit ||
      request.disposition
    ) {
      return invalidQuote("还清义体欠款只需指定医生，不接受商品、换件或改价条件");
    }
    if (!debtAmount) return { ok: false, reason: `不欠${doc.name}的钱` };
    return {
      ok: true,
      quote: {
        ...common,
        action: "repay",
        doc: doc.id,
        docName: doc.name,
        provider: provider.name,
        name: "还清义体欠款",
        price: debtAmount,
        tradeIn: 0,
        total: debtAmount,
        cash: debtAmount,
        credit: 0,
        receive: 0,
        replaces: null,
        offer: null,
        blocked:
          debtAmount > eddies || debtAmount > MONEY_CAP
            ? `无法一次还清：欠${doc.name} ${debtAmount}，余额或单笔现金额度不足`
            : null,
      },
    };
  }
  const mood = shopMood(world, data, doc);
  const moodLockReason = clinicMoodLock(mood);
  if (moodLockReason) return { ok: false, reason: moodLockReason };
  const moodFactor = mood?.factor ?? 1;
  if (request.action === "calibrate") {
    if ((stateOf(world, "combat") as { active?: unknown } | undefined)?.active)
      return { ok: false, reason: "交火中没法做义体神经校准，先脱战" };
    if (
      request.id ||
      request.part ||
      request.replace ||
      request.tradeIn ||
      request.credit ||
      request.disposition
    )
      return invalidQuote("神经校准维护不涉及商品、换件、旧件处置或赊账");
    const care = chromeCareStatus(world, data);
    if (!care) return { ok: false, reason: "当前神经承载未达重度门槛，暂不需要定期神经校准" };
    const agreement = agreedQuote(world, {
      seller: doc.id,
      kind: "service",
      action: "service",
      target: "neural-calibration",
      offer: request.offer,
    });
    if (!agreement.ok) return agreement;
    const cost =
      agreement.quote?.price ??
      Math.max(500, Math.round((care.cost * doc.priceFactor * moodFactor) / 100) * 100);
    return {
      ok: true,
      quote: {
        ...common,
        action: "calibrate",
        doc: doc.id,
        docName: doc.name,
        provider: provider.name,
        name: care.label,
        price: cost,
        tradeIn: 0,
        total: cost,
        cash: cost,
        credit: 0,
        receive: 0,
        replaces: null,
        offer: agreement.quote?.id ?? null,
        blocked:
          care.calibrated && !care.dueSoon
            ? `本期已完成神经校准，维护有效期还剩 ${care.daysLeft} 天，无需重复付费`
            : cost > MONEY_CAP
              ? `本次校准报价超过单笔 ${MONEY_CAP} 欧元的结算范围`
              : eddies < cost
                ? `欧元不够：在${doc.name}做${care.label}需要 ${cost.toLocaleString("en-US")} 欧元`
                : null,
      },
    };
  }
  const catalog = cyberwareCatalog(data);
  const owned = request.part ? state.parts[request.part] : undefined;
  const def = catalog.get(request.id ?? owned?.model ?? "");
  if (!def) return invalidQuote(`未登记义体 ${request.id ?? "指定义体"}，请核对型号或自带实物 id`);
  if (
    request.part &&
    (!owned ||
      owned.model !== def.id ||
      owned.holder !== "player" ||
      owned.condition === "scrapped" ||
      (owned.location !== null &&
        owned.location !== location &&
        !merchantAt(data, doc.id, doc.location, owned.location)))
  )
    return { ok: false, reason: "指定自带义体不在玩家实际持有的可用实物中" };
  const disposition = request.disposition ?? (request.tradeIn === true ? "sell" : undefined);
  if (request.tradeIn === true && disposition !== "sell")
    return invalidQuote("旧件出售授权与处置方式冲突");
  const installed = state.installed.some((c) => c.id === def.id);
  let price = 0;
  let tradeIn = 0;
  let receive = 0;
  let replaces: CyberwareQuote["replaces"] = null;
  const fullPrice = Math.round((def.price * doc.priceFactor * moodFactor) / 100) * 100;
  const servicePrice = Math.round((fullPrice * doc.serviceRate) / 100) * 100;
  if (request.action === "install" || request.action === "buy") {
    if (request.action === "buy" && (request.part || request.replace || disposition))
      return invalidQuote("只买下义体不拆旧、不安装自带件");
    if (!request.part && actualStock(state, doc, def.id, world.time, data) < 1)
      return { ok: false, reason: `${doc.name}没有${def.name}的实际现货，须等待有来源的供货` };
    if (installed && request.action === "install")
      return { ok: false, reason: `${def.name}已经装着了` };
    if (owned?.condition === "damaged")
      return { ok: false, reason: "自带件已损坏，需先维修再安装" };
    const installedProbes = state.installed.flatMap((c) => {
      const d = catalog.get(c.id);
      return d ? [c.armSide ? { ...d, armSide: c.armSide } : d] : [];
    });
    const targetGroup = cyberwareExclusiveGroup(def);
    const candidate =
      request.armSide && targetGroup === "armMount" ? { ...def, armSide: request.armSide } : def;
    if (request.replace) {
      const old = installedProbes.find((d) => {
        if (d.id !== request.replace) return false;
        const prevGroup = cyberwareExclusiveGroup(d);
        return (
          d.slot === def.slot ||
          (targetGroup !== null && prevGroup === targetGroup) ||
          (targetGroup === "capacityCore" &&
            (prevGroup === "cyberdeck" || prevGroup === "spineDrive")) ||
          ((targetGroup === "cyberdeck" || targetGroup === "spineDrive") &&
            prevGroup === "capacityCore")
        );
      });
      if (!old) return { ok: false, reason: "指定换下的义体没有装在对应部位或互斥组，不能替换" };
      if (!disposition) return invalidQuote(`尚未填写玩家授权的${old.name}保留、出售或报废去向`);
      const after = checkCyberwareInstall(candidate, installedProbes, { ignoreIds: [old.id] });
      if (!after.ok) {
        return { ok: false, reason: `换下${old.name}后仍无法安装：${after.reason}` };
      }
      replaces = { id: old.id, name: old.name };
      tradeIn = disposition === "sell" ? tradeInValue(old) : 0;
    } else if (request.action === "install") {
      const check = checkCyberwareInstall(candidate, installedProbes);
      if (!check.ok) {
        return { ok: false, reason: check.reason };
      }
      if (disposition) {
        return invalidQuote("折抵旧件需要指定实际换下的义体");
      }
    } else if (disposition) {
      return invalidQuote("折抵旧件需要指定实际换下的义体");
    }
    price =
      request.action === "buy" ? fullPrice - servicePrice : request.part ? servicePrice : fullPrice;
    tradeIn = Math.min(price, tradeIn);
  } else {
    if (!installed && !request.part) return { ok: false, reason: `没有装着${def.name}` };
    if (request.replace || request.credit) return invalidQuote("拆卸和维修不接受替换目标或新赊账");
    if (request.action === "remove") {
      if (request.part) return { ok: false, reason: "未安装实物不能再次拆卸" };
      if (!disposition) return invalidQuote(`尚未填写玩家授权的${def.name}保留、出售或报废去向`);
      if (disposition === "sell") receive = tradeInValue(def);
      else price = Math.round(servicePrice / 200) * 100;
    } else {
      if (disposition) return invalidQuote("维修不会处置义体");
      if (
        request.part
          ? owned?.condition !== "damaged"
          : !HealthStateSchema.parse(stateOf(world, "health")).brokenChrome.includes(def.id)
      ) {
        return { ok: false, reason: `${def.name}没坏` };
      }
      price = Math.max(100, Math.round((repairCost(def) * moodFactor) / 100) * 100);
    }
  }
  const agreement = agreedQuote(world, {
    seller: doc.id,
    kind: "cyberware",
    action: request.action,
    target: def.id,
    offer: request.offer,
    replace: request.replace,
    tradeIn: disposition === "sell",
    part: request.part,
    disposition,
  });
  if (!agreement.ok) return agreement;
  let total = price - tradeIn;
  if (agreement.quote) {
    if (request.action === "remove" && disposition === "sell") receive = agreement.quote.price;
    else {
      // 约定金额已经是净价；只为原面板还原折抵前金额，不能再从 total 减一次。
      total = agreement.quote.price;
      price = total + tradeIn;
    }
  }
  let cash = total;
  let credit = 0;
  let blocked: string | null = null;
  if (total > eddies && options.checkFunds !== false) {
    if (!["install", "buy"].includes(request.action) || !request.credit)
      blocked = `欧元不够：${def.name}要 ${total}，身上只有 ${eddies}`;
    else if (doc.credit === 0) blocked = `${doc.name}不赊账`;
    else if (hasOverdueDebt) blocked = `在${doc.name}有逾期未还欠款，须先还清才能继续赊账`;
    else if (total - eddies + debtAmount > doc.credit)
      blocked = `${doc.name}剩余可赊额度 ${Math.max(0, doc.credit - debtAmount)} 欧元，还差 ${total - eddies}`;
    else {
      cash = eddies;
      credit = total - eddies;
    }
  }
  if (cash > MONEY_CAP || receive > MONEY_CAP) {
    blocked = `本次现金对价超过单笔 ${MONEY_CAP} 欧元的结算范围，需要重新约定交易条件`;
  }
  return {
    ok: true,
    quote: {
      ...common,
      disposition: disposition ?? null,
      action: request.action,
      doc: doc.id,
      docName: doc.name,
      provider: provider.name,
      id: def.id,
      name: def.name,
      price,
      tradeIn,
      total,
      cash,
      credit,
      receive,
      replaces,
      offer: agreement.quote?.id ?? null,
      blocked,
    },
  };
}
