import type { Draft } from "immer";
import { districtLawFor, normalizeDistrictId } from "../../district-laws";
import type { ApplyOutcome, Command, TimeSpan } from "../../kernel/system";
import { factionCatalog } from "../factions";
import type { NpcState } from "../npc";
import {
  BOUNTY_MIN_STARS,
  BOUNTY_PER_STAR,
  BOUNTY_REASONS,
  BOUNTY_RESOLUTION_LABELS,
  type BountyCommand,
  BRIBE_PER_STAR,
  EVENT_LABELS,
  type EventCommand,
  type EventKind,
  type EventVictim,
  HEAT_DECAY_MINUTES,
  HEAT_MAX,
  type HeatCommand,
  type HeatRelief,
  type HeatState,
  MISDEMEANOR_EXPIRE_MINUTES,
  PURSUIT_LABELS,
  type PursuitLevel,
  RECENT_EVENTS,
  WARRANT_SEVERITY_LABELS,
  WARRANTS_KEPT,
  type Warrant,
  type WarrantSeverity,
} from "./schema";

/** 被人看见时各类事件的基础热度（全为 0.5 倍数）；羞辱、背叛、救人、帮忙不惊动警察 */
const BASE_HEAT: Readonly<Record<EventKind, number>> = {
  kill: 1,
  publicViolence: 0.5,
  theft: 0.5,
  vandalism: 0.5,
  publicHack: 0.5,
  humiliate: 0,
  betray: 0,
  rescue: 0,
  help: 0,
};

const VIOLENT: ReadonlySet<EventKind> = new Set(["kill", "publicViolence"]);

/** 同场冲突/同场景防连回合叠星的时间窗（游戏内分钟） */
const INCIDENT_WINDOW_MINUTES = 25;

/** 文本兜底识别受害/对抗对象身份（当模型未填 victim 时按 target 与 reason 判断） */
const NCPD_PATTERN = /ncpd|暴恐|maxtac|警察|警员|巡警|警车|警局|netwatch|网络监察|创伤小组|trauma/i;
const CORP_PATTERN =
  /荒坂|arasaka|军用科技|militech|康陶|kang[- ]?tao|生物技术|biotechnica|沛卓|petrochem|企业安保|公司安保|公司高管|公司特工|公司保安/i;
const GANG_PATTERN =
  /六街帮|sixth[- ]?street|漩涡帮|maelstrom|虎爪帮|tyger[- ]?claws|瓦伦蒂诺|valentinos|动物帮|animals|巫毒帮|voodoo[- ]?boys|莫克斯|mox|清道夫|scavengers?|夜游鬼|乱刀会|wraiths|幽冥犬|幽灵犬|barghest|帮派|混混|打手|暴徒|劫匪|掠夺者|毒贩|佣兵|雇佣兵|枪手|马仔|看门|保镖|赏金猎人|敌方|对手|黑客|义体疯子|赛博精神病|武装分子|杀手|强盗|头目/i;
const CIVILIAN_PATTERN = /平民|路人|市民|店主|店员|摊贩|医生|护士|无辜|居民|游客|服务员|司机/;

type ResolvedVictim = EventVictim | "unknown";

export interface HeatEventContext {
  readonly district?: string | null | undefined;
  readonly data?: Readonly<Record<string, unknown>> | undefined;
}

/** 底层内部整档值（供旧档兼容映射使用；对外不再展示星级） */
export function shownStars(stars: number): number {
  return Math.floor(stars);
}

/** 推导当前街头实时执法响应态势（取代 GTA 星级） */
export function pursuitLevelOf(state: Pick<HeatState, "stars" | "recent">): PursuitLevel {
  const level = shownStars(state.stars);
  if (level <= 0) return "none";
  if (level >= HEAT_MAX) return "maxtac";
  const netwatchActive =
    level >= 3 &&
    (state.recent ?? []).some(
      (e) =>
        e.delta > 0 &&
        (e.kind === "publicHack" || /网络监察|netwatch|黑墙|非法深潜/i.test(e.reason)),
    );
  if (netwatchActive) return "netwatch";
  if (level >= 4) return "lockdown";
  if (level >= 3) return "dispatch";
  return "patrol";
}

/** 尚未销除的在逃通缉案底 */
export function openWarrants(state: Pick<HeatState, "warrants">): readonly Warrant[] {
  return (state.warrants ?? []).filter((w) => w.clearedAt === null);
}

/** 是否有已录入正脸身份的刑事重案/特大重罪在逃档案 */
export function hasIdentifiedFelony(state: Pick<HeatState, "warrants">): boolean {
  return openWarrants(state).some((w) => w.identified && w.severity !== "misdemeanor");
}

const SEVERITY_RANK: Readonly<Record<WarrantSeverity, number>> = {
  misdemeanor: 1,
  felony: 2,
  capital: 3,
};

/** 写入或升级一条警务库通缉案底（同城区 25 分钟内同起案件合并升级，不重复刷条） */
export function recordWarrant(
  draft: Draft<HeatState>,
  input: {
    readonly at: number;
    readonly district: string | null;
    readonly severity: WarrantSeverity;
    readonly reason: string;
    readonly identified: boolean;
    readonly securityTier: number;
  },
): Warrant {
  if (!draft.warrants) draft.warrants = [];
  const existing = draft.warrants.find(
    (w) =>
      w.clearedAt === null &&
      w.district === input.district &&
      Math.abs(input.at - w.at) <= INCIDENT_WINDOW_MINUTES,
  );
  if (existing) {
    if (SEVERITY_RANK[input.severity] > SEVERITY_RANK[existing.severity]) {
      existing.severity = input.severity;
      existing.fine =
        input.severity === "misdemeanor" ? (input.securityTier >= 3 ? 1500 : 800) : null;
    }
    if (input.identified) existing.identified = true;
    if (!existing.reason.includes(input.reason) && existing.reason.length < 80) {
      existing.reason = `${existing.reason}；${input.reason}`.slice(0, 120);
    }
    return existing;
  }
  const nextId = `warrant-${draft.warrants.length + 1}`;
  const entry: Warrant = {
    id: nextId,
    at: input.at,
    district: input.district,
    severity: input.severity,
    reason: input.reason.slice(0, 120),
    identified: input.identified,
    fine: input.severity === "misdemeanor" ? (input.securityTier >= 3 ? 1500 : 800) : null,
    clearedAt: null,
  };
  draft.warrants.push(entry);
  while (draft.warrants.length > WARRANTS_KEPT) {
    const clearedIdx = draft.warrants.findIndex((w) => w.clearedAt !== null);
    draft.warrants.splice(Math.max(clearedIdx, 0), 1);
  }
  return entry;
}

/** 缴清轻罪罚金时同步销除所有未结治安轻案 */
export function clearMisdemeanorWarrants(draft: Draft<HeatState>, now: number, how: string): void {
  if (!draft.warrants) return;
  for (const w of draft.warrants) {
    if (w.clearedAt === null && w.severity === "misdemeanor") {
      w.clearedAt = now;
      w.clearedHow = how;
    }
  }
}

/** 推断事件的受害对象类别：显式 victim 优先，否则结合势力表与关键词兜底；无法判定时归 unknown，不再误判成无辜平民 */
function resolveEventVictim(
  event: EventCommand,
  data?: Readonly<Record<string, unknown>>,
): ResolvedVictim {
  if (event.victim) return event.victim;
  const hay = `${event.target ?? ""} ${event.reason}`;
  if (NCPD_PATTERN.test(hay)) return "ncpd";
  const rawFactions = data?.factions;
  if (Array.isArray(rawFactions)) {
    const lowerTarget = (event.target ?? "").trim().toLowerCase();
    for (const entry of rawFactions) {
      if (typeof entry !== "object" || entry === null) continue;
      const rec = entry as { id?: unknown; name?: unknown; kind?: unknown };
      if (typeof rec.id !== "string" || typeof rec.name !== "string") continue;
      if (
        (lowerTarget !== "" &&
          (lowerTarget === rec.id || lowerTarget.includes(rec.name.toLowerCase()))) ||
        hay.includes(rec.name) ||
        hay.toLowerCase().includes(rec.id)
      ) {
        if (rec.kind === "law" || rec.kind === "service") return "ncpd";
        if (rec.kind === "corp") return "corp";
        if (rec.kind === "gang") return "gang";
      }
    }
  }
  if (CORP_PATTERN.test(hay)) return "corp";
  if (GANG_PATTERN.test(hay)) return "gang";
  if (CIVILIAN_PATTERN.test(hay)) return "civilian";
  return "unknown";
}

export function inferEventVictim(
  event: EventCommand,
  data?: Readonly<Record<string, unknown>>,
): EventVictim {
  const resolved = resolveEventVictim(event, data);
  return resolved === "unknown" ? "gang" : resolved;
}

/** 同一场冲突（25 分钟时间窗内）最多允许累计的新增星数，防止多回合持续交火反复叠星瞬间飙到 5 星 */
function incidentCap(
  victim: ResolvedVictim,
  kind: EventKind,
  securityTier: number,
  reported: boolean,
): number {
  if (!VIOLENT.has(kind)) return reported || securityTier >= 3 ? 1 : 0.5;
  if (victim === "ncpd") return 2;
  if (victim === "gang") {
    if (securityTier <= 1) return reported ? 1 : 0.5;
    if (securityTier === 2) return 1;
    return 1.5;
  }
  if (victim === "unknown") return securityTier >= 3 ? 1.5 : 1;
  if (victim === "corp") return securityTier >= 3 ? 2 : 1.5;
  return securityTier >= 3 ? 2 : 1.5;
}

/**
 * 按事件对象身份、目击/报警情况与城区警力等级推导热度增量（星，均为 0.5 倍数）：
 * - 太平洲 / 恶土 / 狗镇无 NCPD 常规管辖，非针对 NCPD/暴恐不涨 NCPD 通缉星；
 * - 常规无线快速破解对路人不可见，仅在报警、波及公共/警用设施或高安区公开闹大时轻度涨星；
 * - 清剿帮派在低/中安区很少惊动 NCPD（未报警多为 0~0.5 星，闹大或报警最多 1 星）；
 * - 袭警、高安区公开动武或伤害无辜平民按 1~1.5 星稳步抬升，避免一两回合瞬间满星。
 */
export function heatDelta(
  event: EventCommand,
  ctx?: HeatEventContext,
): {
  readonly delta: number;
  readonly why: string;
  readonly victim: EventVictim;
  readonly resolvedVictim: ResolvedVictim;
  readonly securityTier: number;
} {
  const resolvedVictim = resolveEventVictim(event, ctx?.data);
  const victim: EventVictim = resolvedVictim === "unknown" ? "gang" : resolvedVictim;
  const districtId = normalizeDistrictId(ctx?.district);
  const law = districtLawFor(ctx?.data, districtId);
  const securityTier = law?.securityTier ?? 2;
  const base = BASE_HEAT[event.kind];
  if (base === 0)
    return { delta: 0, why: "这类事不惊动警察", victim, resolvedVictim, securityTier };

  const outsideNcpd = securityTier === 0 || districtId === "badlands" || districtId === "dogtown";
  if (outsideNcpd && resolvedVictim !== "ncpd") {
    const placeLabel =
      districtId === "pacifica"
        ? "太平洲"
        : districtId === "badlands"
          ? "恶土"
          : districtId === "dogtown"
            ? "狗镇"
            : "法外城区";
    return {
      delta: 0,
      why: `${placeLabel}不在 NCPD 常规出警管辖内`,
      victim,
      resolvedVictim,
      securityTier,
    };
  }

  if (event.explosive === true) {
    const blastDelta = securityTier >= 3 ? 1.5 : securityTier >= 2 ? 1 : 0.5;
    if (event.witnesses === 0 && !event.public && !event.reportedTo) {
      return {
        delta: blastDelta,
        why: "爆炸巨响与冲击波惊动周边街区及 NCPD",
        victim,
        resolvedVictim,
        securityTier,
      };
    }
  }

  if (event.witnesses === 0 && !event.public && !event.reportedTo) {
    return { delta: 0, why: "没人看见", victim, resolvedVictim, securityTier };
  }

  if (event.silenced === true && !event.reportedTo && !event.public && event.witnesses <= 1) {
    if (resolvedVictim === "gang" || resolvedVictim === "unknown") {
      return {
        delta: 0,
        why: "消音/无声解决且未引起骚动，未惊动 NCPD",
        victim,
        resolvedVictim,
        securityTier,
      };
    }
  }

  // 非暴力事件：publicHack / theft / vandalism
  if (!VIOLENT.has(event.kind)) {
    if (event.kind === "publicHack") {
      if (event.reportedTo === "ncpd" || resolvedVictim === "ncpd") {
        return {
          delta: securityTier >= 3 ? 1 : 0.5,
          why: "骇入行为触发警务/网络监察告警",
          victim,
          resolvedVictim,
          securityTier,
        };
      }
      if (resolvedVictim === "gang" || resolvedVictim === "unknown") {
        return {
          delta: securityTier >= 3 && event.public ? 0.5 : 0,
          why:
            securityTier >= 3 && event.public
              ? "高安区公开无线骇入引起安防留意"
              : "近距无线破解隐蔽性高，未惊动 NCPD",
          victim,
          resolvedVictim,
          securityTier,
        };
      }
      return {
        delta: event.public || securityTier >= 3 ? 0.5 : 0,
        why: event.public || securityTier >= 3 ? "公共网络异常接入被记录" : "动静较小，未惊动巡警",
        victim,
        resolvedVictim,
        securityTier,
      };
    }
    const pettyDelta =
      event.reportedTo === "ncpd" ||
      resolvedVictim === "ncpd" ||
      (securityTier >= 3 && event.public)
        ? 1
        : 0.5;
    return {
      delta: pettyDelta,
      why: event.reportedTo
        ? "有人报了警"
        : securityTier >= 3
          ? "高安区治安巡检较严"
          : "引起街区巡警留意",
      victim,
      resolvedVictim,
      securityTier,
    };
  }

  if (resolvedVictim === "gang") {
    if (event.reportedTo === "ncpd") {
      return {
        delta: securityTier >= 3 ? 1 : 0.5,
        why: "帮派冲突波及外界且有人报了警",
        victim,
        resolvedVictim,
        securityTier,
      };
    }
    if (securityTier <= 1) {
      if (event.public && event.witnesses >= 5) {
        return {
          delta: 0.5,
          why: "闹市帮派火并闹大，巡警迟缓响应",
          victim,
          resolvedVictim,
          securityTier,
        };
      }
      return {
        delta: 0,
        why: "低安区街头帮派火并，NCPD 懒得管",
        victim,
        resolvedVictim,
        securityTier,
      };
    }
    if (securityTier === 2) {
      if (event.public && event.witnesses >= 4) {
        return {
          delta: 0.5,
          why: "街头帮派火并引起巡警留意",
          victim,
          resolvedVictim,
          securityTier,
        };
      }
      return {
        delta: 0,
        why: "帮派内斗未波及市民，NCPD 暂未介入",
        victim,
        resolvedVictim,
        securityTier,
      };
    }
    const highZoneDelta = event.public && event.witnesses >= 5 ? 1 : 0.5;
    return {
      delta: highZoneDelta,
      why: "高安保区动武清剿帮派",
      victim,
      resolvedVictim,
      securityTier,
    };
  }

  if (resolvedVictim === "ncpd") {
    const severe =
      event.kind === "kill" || event.public || event.witnesses >= 5 || Boolean(event.reportedTo);
    return {
      delta: severe ? 1.5 : 1,
      why: "袭击执法力量",
      victim,
      resolvedVictim,
      securityTier,
    };
  }

  if (resolvedVictim === "corp") {
    const corpDelta =
      event.kind === "kill"
        ? securityTier >= 3 && (event.public || event.witnesses >= 5)
          ? 1.5
          : 1
        : securityTier >= 3
          ? 1
          : 0.5;
    return {
      delta: corpDelta,
      why: event.reportedTo ? "企业安保联动 NCPD 报警" : "触动企业安保与警务联动",
      victim,
      resolvedVictim,
      securityTier,
    };
  }

  if (resolvedVictim === "unknown") {
    if (securityTier <= 1 && !event.reportedTo && !event.public) {
      return {
        delta: 0,
        why: "低安区暗处冲突，NCPD 未介入",
        victim,
        resolvedVictim,
        securityTier,
      };
    }
    const unknownDelta =
      event.kind === "kill" && (event.public || event.witnesses >= 5 || Boolean(event.reportedTo))
        ? 1
        : 0.5;
    return {
      delta: unknownDelta,
      why: event.reportedTo ? "冲突有人报警" : "街头冲突引起巡警注意",
      victim,
      resolvedVictim,
      securityTier,
    };
  }

  // 确认伤害无辜平民（civilian）
  const loud = event.public || event.witnesses >= 5 || Boolean(event.reportedTo);
  const civilianDelta =
    event.kind === "kill" ? (securityTier >= 3 && loud ? 1.5 : 1) : loud ? 1 : 0.5;
  return {
    delta: civilianDelta,
    why: event.reportedTo ? "伤及平民且有人报了警" : "伤及无辜平民",
    victim,
    resolvedVictim,
    securityTier,
  };
}

function remember(draft: Draft<HeatState>, entry: HeatState["recent"][number]): void {
  draft.recent.push(entry);
  if (draft.recent.length > RECENT_EVENTS)
    draft.recent.splice(0, draft.recent.length - RECENT_EVENTS);
}

function seen(draft: Draft<HeatState>, now: number): void {
  draft.lastSeenAt = now;
  draft.decayedAt = now;
  draft.hideoutSince = null;
}

/** 显示的星级真的涨了才记一条警方播报；封顶或只攒了半星不记 */
export function noticeRise(
  draft: Draft<HeatState>,
  before: number,
  after: number,
  now: number,
): void {
  if (after <= before) return;
  if (!draft.notices) draft.notices = [];
  if (!draft.nextNotice) draft.nextNotice = 1;
  draft.notices.push({ id: draft.nextNotice, at: now, before, after });
  draft.nextNotice += 1;
  if (draft.notices.length > RECENT_EVENTS) {
    draft.notices.splice(0, draft.notices.length - RECENT_EVENTS);
  }
}

export function applyEvent(
  draft: Draft<HeatState>,
  event: EventCommand,
  district: string | null,
  now: number,
  data?: Readonly<Record<string, unknown>>,
  options?: { readonly faceConcealed?: boolean },
): ApplyOutcome {
  const computed = heatDelta(event, { district, data });
  // 同城区 25 分钟同场冲突窗口内防按人头拆条或多回合持续交火反复加压：按本类事件同场封顶裁剪增量
  const sameDistrict = district === null || draft.district === null || district === draft.district;
  const sameIncidentAccumulated = sameDistrict
    ? draft.recent
        .filter(
          (entry) =>
            entry.delta > 0 && now >= entry.at && now - entry.at <= INCIDENT_WINDOW_MINUTES,
        )
        .reduce((sum, entry) => sum + entry.delta, 0)
    : 0;
  const cap = incidentCap(
    computed.resolvedVictim,
    event.kind,
    computed.securityTier,
    event.reportedTo === "ncpd",
  );
  const remaining = Math.max(0, cap - sameIncidentAccumulated);
  const capped = computed.delta > remaining;
  const delta = Math.min(computed.delta, remaining);
  const why = capped && delta === 0 ? "同一场冲突的警方响应已结算，不重复叠加" : computed.why;

  const beforePursuit = pursuitLevelOf(draft);
  const before = shownStars(draft.stars);
  draft.stars = Math.min(HEAT_MAX, draft.stars + delta);
  if (delta > 0) seen(draft, now);
  if (district !== null) draft.district = district;
  remember(draft, { at: now, kind: event.kind, delta, reason: event.reason });
  const after = shownStars(draft.stars);
  const afterPursuit = pursuitLevelOf(draft);
  noticeRise(draft, before, after, now);
  const label = EVENT_LABELS[event.kind];
  const bounty = VIOLENT.has(event.kind) && delta > 0 ? postBounty(draft, event.reason, now) : null;

  // 双轨通缉档案：露脸作案或网监硬件溯源才录入个人在逃案底；蒙面且无监控证物仅拉起当下街头布控
  let warrantNote: string | null = null;
  if (delta > 0) {
    const identified = event.kind === "publicHack" ? delta >= 1 : options?.faceConcealed !== true;
    if (identified) {
      const severity: WarrantSeverity =
        (computed.resolvedVictim === "ncpd" && VIOLENT.has(event.kind)) ||
        after >= HEAT_MAX ||
        (event.kind === "kill" && computed.resolvedVictim === "corp")
          ? "capital"
          : event.kind === "kill" || after >= 3 || (event.kind === "publicHack" && delta >= 1)
            ? "felony"
            : "misdemeanor";
      const warrant = recordWarrant(draft, {
        at: now,
        district,
        severity,
        reason: event.reason,
        identified: true,
        securityTier: computed.securityTier,
      });
      warrantNote = `已录入${WARRANT_SEVERITY_LABELS[warrant.severity]}通缉档案（${warrant.id}）`;
    } else {
      warrantNote = "因面部遮蔽，警方暂未核实个人身份（仅触发街头实时布控，未挂个人案底）";
    }
  }

  const emit: Command[] = [];
  if (
    computed.resolvedVictim === "ncpd" &&
    VIOLENT.has(event.kind) &&
    delta > 0 &&
    data &&
    factionCatalog(data).has("ncpd")
  ) {
    emit.push({
      type: "faction",
      action: "stance",
      id: "ncpd",
      attitude: event.kind === "kill" ? "kos" : "hostile",
      reason: `暴力袭击执法人员：${event.reason}`,
    });
  }
  const withEmit = (notes: string[]): ApplyOutcome =>
    emit.length > 0 ? { ok: true, notes, emit } : { ok: true, notes };
  const extras = [warrantNote, bounty].filter((x): x is string => Boolean(x)).join("；");
  if (delta === 0) return withEmit([`${label}（${event.reason}）：警方未升级响应，${why}`]);
  const pursuitText =
    beforePursuit === afterPursuit
      ? `警方布控维持「${PURSUIT_LABELS[afterPursuit]}」`
      : `警方布控升级：「${PURSUIT_LABELS[beforePursuit]}」→「${PURSUIT_LABELS[afterPursuit]}」`;
  return withEmit([
    `${label}（${event.reason}）：${pursuitText}${why ? `（${why}）` : ""}${extras ? `；${extras}` : ""}`,
  ]);
}

/** 4 星以上的暴力大案：没有悬赏时挂一份，已有没了结的就加一份钱；返回提示，没挂时为 null */
function postBounty(draft: Draft<HeatState>, reason: string, now: number): string | null {
  if (shownStars(draft.stars) < BOUNTY_MIN_STARS) return null;
  if (!draft.bounties) draft.bounties = [];
  const open = draft.bounties.find((b) => b.resolvedAt === null);
  if (open) {
    open.reward += BOUNTY_PER_STAR;
    open.reasons.push(reason);
    if (open.reasons.length > BOUNTY_REASONS)
      open.reasons.splice(0, open.reasons.length - BOUNTY_REASONS);
    return `悬赏涨到 ${open.reward.toLocaleString("en-US")} 欧元`;
  }
  const reward = BOUNTY_PER_STAR * shownStars(draft.stars);
  draft.bounties.push({
    id: `bounty-${draft.bounties.length + 1}`,
    at: now,
    reward,
    reasons: [reason],
    hunter: null,
    resolvedAt: null,
    resolution: null,
  });
  return `大案留下了悬赏：${reward.toLocaleString("en-US")} 欧元，不会随时间消失，会有赏金猎人找上门`;
}

/** 赏金猎人登场或靠剧情了结悬赏（校验猎人真实存活；摆平须付真实中间人渠道费用） */
export function applyBounty(
  draft: Draft<HeatState>,
  command: BountyCommand,
  now: number,
  options?: {
    readonly npcs?: NpcState["npcs"];
    readonly eddies?: number;
  },
): ApplyOutcome {
  const open = (draft.bounties ?? []).filter((b) => b.resolvedAt === null);
  if (open.length === 0) return { ok: false, reason: "现在没有悬赏" };
  const target =
    command.id === undefined
      ? open.length === 1
        ? open[0]
        : undefined
      : open.find((b) => b.id === command.id);
  if (!target)
    return {
      ok: false,
      reason: `要写悬赏 id；没了结的有：${open.map((b) => b.id).join("、")}`,
    };
  if (command.action === "hunter") {
    const npcId = command.npc;
    if (!npcId) return { ok: false, reason: "hunter 要写赏金猎人的人物 id" };
    if (options?.npcs) {
      const card = options.npcs[npcId];
      if (!card) return { ok: false, reason: `没有已建卡的赏金猎人 ${npcId}，请先写 npc 建卡` };
      if (!card.alive) return { ok: false, reason: `${card.name} 已经死亡，不能担任赏金猎人` };
    }
    target.hunter = npcId;
    return { ok: true, notes: [`赏金猎人 ${npcId} 盯上了你（${command.reason}）`] };
  }
  const how = command.how ?? "settled";
  if (how === "settled") {
    const settleCost = Math.max(2_000, Math.round((target.reward * 0.5) / 100) * 100);
    if (options?.eddies !== undefined && options.eddies < settleCost) {
      return {
        ok: false,
        reason: `摆平这份 ${target.reward} 欧元的悬赏至少需要打点 ${settleCost} 欧元，身上只有 ${options.eddies} 欧元`,
      };
    }
    target.resolvedAt = now;
    target.resolution = how;
    return {
      ok: true,
      notes: [
        `悬赏了结：${BOUNTY_RESOLUTION_LABELS[how]}，支付渠道打点费 ${settleCost} 欧元（${command.reason}）`,
      ],
      emit: [
        {
          type: "money",
          delta: -settleCost,
          reason: `打点摆平悬赏 ${target.id}：${command.reason}`,
        },
      ],
    };
  }
  target.resolvedAt = now;
  target.resolution = how;
  return {
    ok: true,
    notes: [`悬赏了结：${BOUNTY_RESOLUTION_LABELS[how]}（${command.reason}）`],
  };
}

/** 帮 NCPD 办了事或缴轻罪罚金：缓和一层街头布控，不碰重罪悬赏 */
export function applyRelief(draft: Draft<HeatState>, command: HeatRelief): ApplyOutcome {
  if (draft.stars === 0) return { ok: true, notes: [`${command.reason}：当前无警方街头布控`] };
  const before = pursuitLevelOf(draft);
  draft.stars = Math.max(0, draft.stars - 1);
  const after = pursuitLevelOf(draft);
  return {
    ok: true,
    notes: [
      before === after
        ? `${command.reason}：街头布控维持「${PURSUIT_LABELS[after]}」`
        : `${command.reason}：街头布控缓和为「${PURSUIT_LABELS[after]}」（原「${PURSUIT_LABELS[before]}」）`,
    ],
  };
}

/** 现场贿赂疏通巡警的价钱（高安保城区如公司广场巡警胃口翻倍） */
export function bribeCost(stars: number, securityTier = 2): number {
  const base = BRIBE_PER_STAR * Math.max(1, Math.ceil(stars));
  return securityTier >= 3 ? base * 2 : base;
}

export function applyHeat(
  draft: Draft<HeatState>,
  command: HeatCommand,
  now: number,
  options?: {
    readonly district?: string | null;
    readonly data?: Readonly<Record<string, unknown>>;
    readonly eddies?: number;
    readonly faceConcealed?: boolean;
    readonly hasDeck?: boolean;
  },
): ApplyOutcome {
  if (command.action === "clearWarrant") {
    const active = (draft.warrants ?? []).filter((w) => w.clearedAt === null);
    if (active.length === 0) return { ok: false, reason: "警务库里目前没有未销除的通缉案底" };
    const target =
      command.warrantId === undefined
        ? active.length === 1
          ? active[0]
          : undefined
        : active.find((w) => w.id === command.warrantId);
    if (!target) {
      return {
        ok: false,
        reason: `有多条未销通缉案底，请指明 warrantId（现有：${active.map((w) => w.id).join("、")}）`,
      };
    }
    const how = command.how ?? (target.severity === "misdemeanor" ? "fine" : "fixer");
    if (how === "fine") {
      if (target.severity !== "misdemeanor") {
        return {
          ok: false,
          reason: `「${target.reason}」属于${WARRANT_SEVERITY_LABELS[target.severity]}，不能仅靠缴罚金销案（需关系压案或黑客删档）`,
        };
      }
      const cost = target.fine ?? 800;
      if (options?.eddies !== undefined && options.eddies < cost) {
        return {
          ok: false,
          reason: `缴清该条治安罚金需要 ${cost} 欧元，身上只有 ${options.eddies} 欧元`,
        };
      }
      target.clearedAt = now;
      target.clearedHow = `缴纳罚金 ${cost} 欧元：${command.reason}`;
      return {
        ok: true,
        notes: [`已缴清治安罚金 ${cost} 欧元并销除通缉档案 ${target.id}（${target.reason}）`],
        emit: [
          { type: "money", delta: -cost, reason: `缴纳通缉罚金 ${target.id}：${command.reason}` },
        ],
      };
    }
    if (how === "fixer") {
      if (target.severity === "capital") {
        return {
          ok: false,
          reason:
            "袭警或特大重罪案底已归入高压督办卷宗，普通关系无法压案，只能靠黑客删档或遮面潜逃",
        };
      }
      const cost = target.severity === "felony" ? 5_000 : 1_500;
      if (options?.eddies !== undefined && options.eddies < cost) {
        return {
          ok: false,
          reason: `走关系压下这份${WARRANT_SEVERITY_LABELS[target.severity]}卷宗需要 ${cost} 欧元，身上只有 ${options.eddies} 欧元`,
        };
      }
      target.clearedAt = now;
      target.clearedHow = `关系压案（${cost} 欧元）：${command.reason}`;
      return {
        ok: true,
        notes: [`已通过渠道花 ${cost} 欧元压下并销除通缉档案 ${target.id}（${target.reason}）`],
        emit: [{ type: "money", delta: -cost, reason: `关系压案 ${target.id}：${command.reason}` }],
      };
    }
    // hack 删档
    if (options?.hasDeck === false) {
      return { ok: false, reason: "身上没有完好的网络接入仓，无法直接入侵警务库抹除通缉档案" };
    }
    target.clearedAt = now;
    target.clearedHow = `黑入警务库删档：${command.reason}`;
    return {
      ok: true,
      notes: [`已从 NCPD 警务档案库抹除通缉记录 ${target.id}（${target.reason}）`],
    };
  }

  if (command.action === "seen") {
    const activeWarrants = openWarrants(draft).filter((w) => w.identified);
    if (draft.stars === 0) {
      if (activeWarrants.length === 0) {
        return { ok: true, notes: ["当前既无街头布控也无在逃案底，被盘查/拍到并无大碍"] };
      }
      if (options?.faceConcealed === true) {
        return {
          ok: true,
          notes: [`路过盘查/监控（${command.reason}）：因面部遮蔽，未触发在逃档案人脸比对`],
        };
      }
      const worst = activeWarrants.reduce((acc, w) =>
        SEVERITY_RANK[w.severity] > SEVERITY_RANK[acc.severity] ? w : acc,
      );
      const reigniteStars = worst.severity === "capital" ? 4 : worst.severity === "felony" ? 3 : 1;
      draft.stars = Math.max(draft.stars, reigniteStars);
      seen(draft, now);
      const nextPursuit = pursuitLevelOf(draft);
      noticeRise(draft, 0, shownStars(draft.stars), now);
      return {
        ok: true,
        notes: [
          `在逃身份暴露（${command.reason}）：监控/巡警比中未销的${WARRANT_SEVERITY_LABELS[worst.severity]}档案（${worst.id}），街头布控立即重燃为「${PURSUIT_LABELS[nextPursuit]}」`,
        ],
      };
    }
    seen(draft, now);
    return {
      ok: true,
      notes: [`被巡警或监控锁定行踪（${command.reason}）：街头布控警觉重置，撤警重新计时`],
    };
  }
  if (draft.stars === 0) return { ok: false, reason: "当前没有警方街头布控，不用现场贿赂" };
  if (shownStars(draft.stars) >= 4) {
    return {
      ok: false,
      reason: "特警封锁/暴恐清剿级别无法现场贿赂打发，必须脱离追捕、躲进安全屋或通过大渠道洗白",
    };
  }
  const seriousCutoff = now - 3 * HEAT_DECAY_MINUTES;
  const hasCapitalOffense =
    openWarrants(draft).some((w) => w.severity === "capital") ||
    draft.recent.some(
      (e) =>
        e.at >= seriousCutoff &&
        e.delta > 0 &&
        e.kind === "kill" &&
        (NCPD_PATTERN.test(e.reason) || CORP_PATTERN.test(e.reason)),
    );
  if (hasCapitalOffense) {
    return {
      ok: false,
      reason: "身背杀警或公司特大重案，现场巡警不敢私下收钱放人，无法直接贿赂脱身",
    };
  }
  const districtId = normalizeDistrictId(options?.district ?? draft.district);
  const securityTier = districtLawFor(options?.data, districtId)?.securityTier ?? 2;
  const cost = bribeCost(draft.stars, securityTier);
  if (options?.eddies !== undefined && options.eddies < cost) {
    return {
      ok: false,
      reason: `现场打点需要 ${cost} 欧元，身上只有 ${options.eddies} 欧元`,
    };
  }
  const before = pursuitLevelOf(draft);
  draft.stars = Math.max(0, draft.stars - 1);
  const after = pursuitLevelOf(draft);
  return {
    ok: true,
    notes: [
      `现场疏通（${command.reason}，支付 ${cost} 欧元）：街头布控由「${PURSUIT_LABELS[before]}」缓和为「${PURSUIT_LABELS[after]}」`,
    ],
    emit: [{ type: "money", delta: -cost, reason: `疏通巡警：${command.reason}` }],
  };
}

/** 在自己的安全屋里连续躲够这么久（分钟），街头布控降一档 */
export const HIDEOUT_MINUTES = 6 * 60;

/**
 * 时间推进：
 * 1) 街头实时布控按时间与安全屋连续躲藏自然降级撤警；
 * 2) 治安轻案超过 7 个游戏日转为冷案归档，但刑事重案与特大重罪案底不随时间消失。
 */
export function tickHeat(
  draft: Draft<HeatState>,
  span: TimeSpan,
  district: string | null,
  hideout?: boolean,
): void {
  if (hideout === false) draft.hideoutSince = null;
  else if (hideout === true || draft.hideoutSince !== null) {
    // 本段末才暴露时，不能把暴露前的时间抵扣到新热度上。
    draft.hideoutSince = Math.max(draft.hideoutSince ?? span.from, draft.lastSeenAt ?? -Infinity);
  }
  while (draft.stars > 0) {
    const naturalAt =
      draft.decayedAt === null ? Number.POSITIVE_INFINITY : draft.decayedAt + HEAT_DECAY_MINUTES;
    const hideoutAt =
      draft.hideoutSince === null
        ? Number.POSITIVE_INFINITY
        : Math.max(
            draft.hideoutSince + HIDEOUT_MINUTES,
            draft.hideoutDay === null
              ? Number.NEGATIVE_INFINITY
              : (draft.hideoutDay + 1) * HEAT_DECAY_MINUTES,
          );
    const next = Math.min(naturalAt, hideoutAt);
    if (next > span.to) break;
    draft.stars = Math.max(0, draft.stars - 1);
    if (naturalAt <= hideoutAt) {
      draft.decayedAt = naturalAt;
    } else {
      draft.hideoutDay = Math.floor(hideoutAt / HEAT_DECAY_MINUTES);
      draft.hideoutSince = hideoutAt;
    }
  }
  if (draft.warrants) {
    for (const w of draft.warrants) {
      if (
        w.clearedAt === null &&
        w.severity === "misdemeanor" &&
        span.to - w.at >= MISDEMEANOR_EXPIRE_MINUTES
      ) {
        w.clearedAt = w.at + MISDEMEANOR_EXPIRE_MINUTES;
        w.clearedHow = "超期转为冷案归档";
      }
    }
  }
  if (district !== null) draft.district = district;
}
