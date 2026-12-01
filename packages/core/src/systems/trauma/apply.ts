import type { Draft } from "immer";
import { districtLawFor } from "../../district-laws";
import type { ApplyOutcome, SystemContext, TimeSpan } from "../../kernel/system";
import type { CombatState } from "../combat";
import type { EconomyState } from "../economy";
import type { HealthState } from "../health";
import type { HeatState } from "../heat";
import { locationCatalog, type WorldClockState } from "../world";
import {
  TRAUMA_EXCLUDED_DISTRICTS,
  TRAUMA_MAX_PREPAID,
  TRAUMA_MAXTAC_STARS,
  TRAUMA_PERIOD,
  TRAUMA_PRICES,
  TRAUMA_TIER_LABELS,
  type TraumaCommand,
  type TraumaState,
  type TraumaTier,
} from "./schema";

export interface DispatchInput {
  readonly tier: TraumaTier;
  readonly active: boolean;
  readonly condition: HealthState["condition"];
  readonly inCombat: boolean;
  readonly district: string | null;
  readonly stars: number;
  /** 来自 DISTRICT_LAWS[district].traumaCoverage 的实时覆盖等级；缺省时退回默认排除表 */
  readonly traumaCoverage?: "full" | "platinumOnly" | "blocked" | undefined;
}

/** 实际救援资格；优先读取城区法制表的 traumaCoverage（blocked 全禁，platinumOnly 仅白金），健康时由投影假设倒地核对。 */
export function dispatchCheck(input: DispatchInput): {
  readonly ok: boolean;
  readonly why: string;
} {
  if (input.tier === "none" || !input.active) return { ok: false, why: "没有有效的会籍" };
  if (input.district === null) return { ok: false, why: "当前位置未确认，无法定位救援" };
  if (input.traumaCoverage === "blocked") {
    return { ok: false, why: `${input.district}空域与地面封锁，创伤小组无法降落` };
  }
  if (input.traumaCoverage === "platinumOnly" && input.tier !== "platinum") {
    return {
      ok: false,
      why: `${input.district}为高危法外/荒漠区，仅白金卡会员享受创伤小组武装外勤覆盖`,
    };
  }
  if (input.traumaCoverage === undefined && TRAUMA_EXCLUDED_DISTRICTS.includes(input.district)) {
    return { ok: false, why: `${input.district}创伤小组不进` };
  }
  if (input.stars >= TRAUMA_MAXTAC_STARS) return { ok: false, why: "暴恐机动队出动时创伤小组不来" };
  if (input.condition === "up") return { ok: false, why: "生命体征稳定，尚不需要紧急救援" };
  if (input.condition === "dead") return { ok: false, why: "已经死亡，无法通过会员救援复活" };
  if (input.tier === "silver") {
    if (input.condition === "dying") return { ok: false, why: "银卡只救倒下，救不了濒死" };
    if (input.inCombat) return { ok: false, why: "银卡要等交火结束才来" };
  }
  return { ok: true, why: "符合现场紧急救援条件" };
}

const fail = (reason: string): ApplyOutcome => ({ ok: false, reason });

export function isActive(state: Pick<TraumaState, "tier" | "paidUntil">, now: number): boolean {
  return state.tier !== "none" && state.paidUntil !== null && state.paidUntil > now;
}

type MembershipTier = Exclude<TraumaTier, "none">;
export type TraumaPurchase = "join" | "renew" | "upgrade";
export type TraumaQuote =
  | {
      readonly ok: true;
      readonly price: number;
      readonly label: string;
      readonly tier: MembershipTier;
      readonly paidUntil: number;
    }
  | { readonly ok: false; readonly reason: string };

/** 面板、叙事授权和实际扣费共用的纯报价；升级按剩余天数折算补差（百元取整、最低 1000 欧元），若有未结清出勤账单则一并计入。 */
export function quoteTraumaMembership(
  state: Pick<TraumaState, "tier" | "paidUntil" | "balanceDue">,
  action: TraumaPurchase,
  requestedTier: MembershipTier | undefined,
  now: number,
): TraumaQuote {
  const active = isActive(state, now);
  const tier = requestedTier ?? (state.tier === "none" ? undefined : state.tier);
  const arrears = state.balanceDue ?? 0;
  const arrearsSuffix = arrears > 0 ? `（含未结出勤账单 ${arrears} 欧元）` : "";
  if (!Number.isSafeInteger(now)) return { ok: false, reason: "当前游戏时间无效" };
  if (action === "join") {
    if (active)
      return {
        ok: false,
        reason:
          state.tier === tier
            ? "已有有效会籍，请选择续费"
            : "有效期内不能降级或重办，请选择升级或等待到期",
      };
    if (!tier) return { ok: false, reason: "请选择银卡或白金卡" };
    const paidUntil = now + TRAUMA_PERIOD;
    if (!Number.isSafeInteger(paidUntil)) return { ok: false, reason: "会籍到期时间超出范围" };
    return {
      ok: true,
      price: TRAUMA_PRICES[tier] + arrears,
      label: `开通${TRAUMA_TIER_LABELS[tier]} 30 天${arrearsSuffix}`,
      tier,
      paidUntil,
    };
  }
  if (!active || state.tier === "none" || state.paidUntil === null)
    return { ok: false, reason: "没有有效会籍，请重新开通" };
  if (action === "renew") {
    if (tier !== state.tier) return { ok: false, reason: "续费只能延长当前档位；升白金请选择升级" };
    const paidUntil = state.paidUntil + TRAUMA_PERIOD;
    if (!Number.isSafeInteger(paidUntil) || paidUntil - now > TRAUMA_MAX_PREPAID)
      return { ok: false, reason: "最多预付十二期，请在保障余期减少后续费" };
    return {
      ok: true,
      price: TRAUMA_PRICES[state.tier] + arrears,
      label: `${TRAUMA_TIER_LABELS[state.tier]}续费 30 天${arrearsSuffix}`,
      tier: state.tier,
      paidUntil,
    };
  }
  if (state.tier !== "silver" || (requestedTier !== undefined && requestedTier !== "platinum"))
    return { ok: false, reason: "只有有效银卡可以升级为白金卡" };
  const remaining = state.paidUntil - now;
  if (!Number.isSafeInteger(remaining) || remaining <= 0 || remaining > TRAUMA_MAX_PREPAID)
    return { ok: false, reason: "会籍余期超出可升级范围" };
  const rawDiff =
    Math.round(
      ((TRAUMA_PRICES.platinum - TRAUMA_PRICES.silver) * (remaining / TRAUMA_PERIOD)) / 100,
    ) * 100;
  const upgradeBase = Math.max(1_000, rawDiff);
  return {
    ok: true,
    price: upgradeBase + arrears,
    label: `银卡升级白金卡（按剩余约 ${Math.max(1, Math.ceil(remaining / 1440))} 天折算）${arrearsSuffix}`,
    tier: "platinum",
    paidUntil: state.paidUntil,
  };
}

/** 办理不能事后补买保单；伤势稳定且离开交火后才可开通、续费或升级。 */
export function membershipBlock(
  condition: HealthState["condition"],
  inCombat: boolean,
): string | null {
  if (condition !== "up") return "当前无法办理会籍：需要先稳定生命体征，不能倒下后补买救援";
  if (inCombat) return "交火中不能办理会籍，请先脱离战斗";
  return null;
}

export function applyTrauma(
  draft: Draft<TraumaState>,
  command: TraumaCommand,
  ctx: SystemContext,
): ApplyOutcome {
  const health = ctx.read<HealthState>("health");
  const inCombat = ctx.read<CombatState>("combat").active !== null;
  if (command.action === "join" || command.action === "renew" || command.action === "upgrade") {
    const blocked = membershipBlock(health.condition, inCombat);
    if (blocked) return fail(blocked);
    const quote = quoteTraumaMembership(draft, command.action, command.tier, ctx.now);
    if (!quote.ok) return fail(quote.reason);
    const eddies = ctx.read<EconomyState>("economy").eddies;
    if (eddies < quote.price)
      return fail(`${quote.label}需要 ${quote.price} 欧元，身上只有 ${eddies}`);
    draft.tier = quote.tier;
    draft.paidUntil = quote.paidUntil;
    draft.lapsedAt = null;
    draft.balanceDue = 0;
    return {
      ok: true,
      notes: [`${quote.label}，支付 ${quote.price} 欧元（${command.reason}）`],
      emit: [{ type: "money", delta: -quote.price, reason: `创伤小组${quote.label}` }],
    };
  }
  if (command.action === "cancel") {
    if (!isActive(draft, ctx.now)) return fail("没有有效的创伤小组会籍");
    if (health.condition !== "up" || inCombat) return fail("请在生命体征稳定且脱离战斗后退会");
    const label = TRAUMA_TIER_LABELS[draft.tier];
    draft.tier = "none";
    draft.paidUntil = null;
    draft.lapsedAt = null;
    return {
      ok: true,
      notes: [`退掉了创伤小组${label}（${command.reason}），保障立即结束，已付费用不退`],
    };
  }
  const location = ctx.read<WorldClockState>("world").location;
  const district =
    location === null ? null : (locationCatalog(ctx.data).get(location)?.district ?? null);
  const law = districtLawFor(ctx.data, district);
  const check = dispatchCheck({
    tier: draft.tier,
    active: isActive(draft, ctx.now),
    condition: health.condition,
    inCombat,
    district,
    stars: ctx.read<HeatState>("heat").stars,
    traumaCoverage: law?.traumaCoverage,
  });
  if (!check.ok) return fail(`创伤小组不会来：${check.why}`);
  if (draft.tier === "none") return fail("没有有效的会籍");
  const baseFee = draft.tier === "platinum" ? (inCombat ? 1_500 : 500) : 1_000;
  const hazardFee = law?.traumaCoverage === "platinumOnly" ? 2_000 : 0;
  const totalFee = baseFee + hazardFee;
  const eddies = ctx.read<EconomyState>("economy").eddies;
  const paid = Math.min(eddies, totalFee);
  const unpaid = totalFee - paid;
  draft.rescues += 1;
  draft.balanceDue = (draft.balanceDue ?? 0) + unpaid;
  draft.lastRescue = { at: ctx.now, location, tier: draft.tier };
  const billingNote =
    unpaid > 0
      ? `本次出勤弹药/耗材费 ${totalFee} 欧元（实扣 ${paid} 欧元，余欠 ${unpaid} 欧元已记入创伤小组账单，续费或升级时一并结清）`
      : `本次出勤弹药/耗材费 ${totalFee} 欧元已从账户扣除`;
  return {
    ok: true,
    notes: [
      `创伤小组武装浮空车约 20 分钟内完成火力掩护、现场急救并强行带你脱离交火（${command.reason}）；${billingNote}；具体创口仍需后续外科清创与休养`,
    ],
    advanceTo: ctx.now + 20,
    emit: [
      { type: "health.revive" },
      ...(paid > 0
        ? [{ type: "money" as const, delta: -paid, reason: "创伤小组出勤耗材与弹药账单" }]
        : []),
    ],
    signals: ["trauma.rescued"],
  };
}

/** 到期不自动扣费；准确记录到期时刻。 */
export function tickTrauma(draft: Draft<TraumaState>, span: TimeSpan): void {
  if (draft.tier !== "none" && draft.paidUntil !== null && draft.paidUntil <= span.to) {
    draft.lapsedAt = draft.paidUntil;
    draft.tier = "none";
    draft.paidUntil = null;
  }
}
