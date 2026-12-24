import type { Draft } from "immer";
import type { ApplyOutcome, TimeSpan } from "../../kernel/system";
import { createPlace, markVisit, resolveLocation } from "./places";
import {
  type Deadline,
  type DeadlineCommand,
  locationCatalog,
  PHASE_LABELS,
  type PhaseClock,
  type PhaseIndex,
  type WorldClockState,
  type WorldCommand,
  type WorldDrug,
  type WorldRest,
  type WorldSavePlace,
} from "./schema";

const MINUTES_PER_DAY = 1440;
/** 1 个相位标准时长：6 小时 = 360 分钟 */
export const MINUTES_PER_PHASE = 360;
/** 连续多少个相位不睡觉时提示疲劳；不扣属性点。 */
export const FATIGUE_PHASE_THRESHOLD = 4;
/** 连续休息六小时算充分睡眠；同一睡眠窗口内的短暂打断（回短信/起身看一眼）不清空此前累计睡眠。 */
export const FULL_REST_MINUTES = MINUTES_PER_PHASE;
/** 同一次睡眠窗口内允许的最长短暂打断间隔（90 分钟） */
export const REST_INTERRUPTION_GRACE = 90;

export type RestEnvironment = "home" | "vehicle" | "street";

const SHELTER_PLACE_PATTERN = /旅馆|酒店|汽车旅馆|宾馆|房间|公寓|安全屋|拖车|宿舍|客房|病房/;

export type Period = "dawn" | "day" | "dusk" | "night";

export const PERIOD_LABELS: Readonly<Record<Period, string>> = {
  dawn: "清晨",
  day: "白天",
  dusk: "傍晚",
  night: "深夜",
};

const PERIOD_STARTS: readonly (readonly [number, Period])[] = [
  [5, "dawn"],
  [9, "day"],
  [17, "dusk"],
  [21, "night"],
];

function minuteOfDay(minutes: number): number {
  return ((minutes % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
}

export function formatGameTime(minutes: number): string {
  return new Date(minutes * 60000).toISOString().slice(0, 16).replace("T", " ");
}

export function periodOf(minutes: number): Period {
  const hour = Math.floor(minuteOfDay(minutes) / 60);
  let period: Period = "night";
  for (const [start, p] of PERIOD_STARTS) if (hour >= start) period = p;
  return period;
}

/**
 * 3.0 四段相位换算：
 * - 0 ☀️昼 (day)
 * - 1 🌆昏 (dusk)
 * - 2 🌙夜 (night)
 * - 3 🌫️晓 (dawn)
 */
export function phaseIndexOf(minutes: number): PhaseIndex {
  const p = periodOf(minutes);
  if (p === "day") return 0;
  if (p === "dusk") return 1;
  if (p === "night") return 2;
  return 3;
}

/** 按游戏日历日（UTC 00:00 切日，与 formatGameTime 一致）计算经过的自然日数；开场当天为 0 */
export function calendarDayDiff(startTime: number, minutes: number): number {
  const startDay = Math.floor(startTime / MINUTES_PER_DAY);
  const currentDay = Math.floor(minutes / MINUTES_PER_DAY);
  return Math.max(0, currentDay - startDay);
}

/** 格式化时长（分钟），超过 60 分钟自动转为「X 小时 Y 分钟」 */
export function formatDuration(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return `${m} 分钟`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem > 0 ? `${h} 小时 ${rem} 分钟` : `${h} 小时`;
}

export function phaseClockOf(
  minutes: number,
  startTime = 0,
): PhaseClock & { readonly label: string } {
  const elapsedDays = calendarDayDiff(startTime, minutes);
  const phase = phaseIndexOf(minutes);
  return {
    day: elapsedDays + 1,
    phase,
    label: `第 ${elapsedDays + 1} 天 · ${PHASE_LABELS[phase]}`,
  };
}

/** 是否连续多个时段未睡，供叙事描述实际身体疲劳。 */
export function isFatigued(state: Pick<WorldClockState, "phasesAwake">): boolean {
  return (state.phasesAwake ?? 0) >= FATIGUE_PHASE_THRESHOLD;
}

const CAFFEINE_WINDOW_MINUTES = 12 * 60;
const CAFFEINE_EFFECT_MINUTES = 180;
const CAFFEINE_OVERDOSE_DOSES = 3;
const ADRENALINE_EFFECT_MINUTES = 120;
const ADRENALINE_OVERDOSE_DOSES = 2;

function isDoseActive(until: number | null | undefined, now: number): boolean {
  return typeof until === "number" && until > now;
}

function isDoseOverdose(
  doses: readonly number[] | undefined,
  now: number,
  windowMinutes: number,
  threshold: number,
): boolean {
  const cutoff = now - windowMinutes;
  return (doses ?? []).filter((t) => t >= cutoff).length >= threshold;
}

/** 咖啡因是否正在暂时提神（压住部分困意，不能替代睡眠） */
export function isCaffeineActive(
  state: Pick<WorldClockState, "caffeineUntil">,
  now: number,
): boolean {
  return isDoseActive(state.caffeineUntil, now);
}

/** 12 小时内摄入过多咖啡因引发心悸、胃紧等过量不适 */
export function isCaffeineOverdose(
  state: Pick<WorldClockState, "caffeineDoses">,
  now: number,
): boolean {
  return isDoseOverdose(state.caffeineDoses, now, CAFFEINE_WINDOW_MINUTES, CAFFEINE_OVERDOSE_DOSES);
}

/** 肾上腺素注射液是否仍在药效窗口内 */
export function isAdrenalineActive(
  state: Pick<WorldClockState, "adrenalineUntil">,
  now: number,
): boolean {
  return isDoseActive(state.adrenalineUntil, now);
}

/** 12 小时内连续注射多针肾上腺素引发严重心悸与血管负荷告警 */
export function isAdrenalineOverdose(
  state: Pick<WorldClockState, "adrenalineDoses">,
  now: number,
): boolean {
  return isDoseOverdose(
    state.adrenalineDoses,
    now,
    CAFFEINE_WINDOW_MINUTES,
    ADRENALINE_OVERDOSE_DOSES,
  );
}

/** 黑蕾丝是否处于药效窗口内（短时亢奋与麻痹痛觉） */
export function isBlackLaceActive(
  state: Pick<WorldClockState, "blackLaceActiveUntil">,
  now: number,
): boolean {
  return isDoseActive(state.blackLaceActiveUntil, now);
}

/** 是否频繁使用黑蕾丝后处于停药戒断期；供叙事描述症状，不扣属性点。 */
export function isBlackLaceWithdrawal(
  state: Pick<WorldClockState, "blackLaceDoses" | "blackLaceActiveUntil">,
  now: number,
): boolean {
  const windowStart = now - 7 * MINUTES_PER_DAY;
  const recent = (state.blackLaceDoses ?? []).filter((t) => t >= windowStart);
  if (recent.length < 3) return false;
  return state.blackLaceActiveUntil === null || state.blackLaceActiveUntil <= now;
}

/** 已经到期、还没回应的事件；一次跳过好几天时全部列出 */
export function dueDeadlines(state: WorldClockState, now: number): readonly Deadline[] {
  return state.deadlines
    .filter((d) => d.handledAt === null && d.due <= now)
    .sort((a, b) => a.due - b.due);
}

const fail = (reason: string): ApplyOutcome => ({ ok: false, reason });

function dueNotes(draft: Draft<WorldClockState>, from: number, to: number): string[] {
  return draft.deadlines
    .filter((d) => d.handledAt === null && d.due > from && d.due <= to)
    .map((d) => `到期：${d.label}（${formatGameTime(d.due)}）`);
}

function inferRestEnvironment(
  locationId: string | null,
  data: Readonly<Record<string, unknown>>,
  facts: Readonly<Record<string, unknown>>,
): RestEnvironment {
  if (
    facts.restEnvironment === "home" ||
    facts.restEnvironment === "vehicle" ||
    facts.restEnvironment === "street"
  ) {
    return facts.restEnvironment;
  }
  if (facts.hideout === true) return "home";
  if (locationId !== null) {
    const place = locationCatalog(data).get(locationId);
    if (
      place &&
      (place.kind === "motel" ||
        place.kind === "apartment" ||
        SHELTER_PLACE_PATTERN.test(place.name))
    ) {
      return "home";
    }
  }
  return "street";
}

/** 统一在时钟推进时累计，正文、私聊、手术和 world 指令都只经过一次。 */
export function tickWakefulness(draft: Draft<WorldClockState>, span: TimeSpan): void {
  if (draft.restUntil === span.to) return;
  if (draft.restUntil !== null && span.to - draft.restUntil > REST_INTERRUPTION_GRACE) {
    draft.restMinutes = 0;
    draft.restUntil = null;
  }
  const total = draft.awakeMinutes + (span.to - span.from);
  draft.phasesAwake += Math.floor(total / MINUTES_PER_PHASE);
  draft.awakeMinutes = total % MINUTES_PER_PHASE;
}

export function applyWorld(
  draft: Draft<WorldClockState>,
  command: WorldCommand,
  now: number,
  data: Readonly<Record<string, unknown>> = {},
  facts: Readonly<Record<string, unknown>> = {},
): ApplyOutcome {
  const beforeLocation = draft.location;
  const notes: string[] = [];
  let target = now;
  if (command.time !== undefined) {
    if (command.time >= now) target = command.time;
    else
      notes.push(
        `时间不能倒退：${formatGameTime(command.time)} 早于现在 ${formatGameTime(now)}，时间没动`,
      );
  } else if (command.phases !== undefined && command.phases > 0) {
    target = now + command.phases * MINUTES_PER_PHASE;
  }
  if (command.location !== undefined && typeof command.location === "object") {
    const made = createPlace(draft, command.location, data, target);
    if (!made.ok) return made;
    notes.push(...(made.notes ?? []));
  } else if (command.location !== undefined) {
    const resolved = resolveLocation(draft, command.location, data, target);
    if (!resolved.ok) return fail(resolved.reason);
    if (resolved.note) notes.push(resolved.note);
    if (resolved.id !== draft.location) {
      draft.location = resolved.id;
      markVisit(draft, resolved.id, target);
      notes.push(`来到 ${resolved.id}`);
    }
  }

  // 3.0 相位与疲劳推进：按实际清醒耗时累计（每满 1 相位 = 6 小时计 1 步）；睡眠支持同一窗口累计并区分休息环境质量
  const deltaMinutes = Math.max(0, target - now);
  let rested = false;
  const sameLocation = draft.location === beforeLocation;
  const withinRestWindow =
    sameLocation && draft.restUntil !== null && now - draft.restUntil <= REST_INTERRUPTION_GRACE;
  if (command.activity === "rest") {
    const previousRest = withinRestWindow ? (draft.restMinutes ?? 0) : 0;
    const env = inferRestEnvironment(draft.location, data, facts);
    if (deltaMinutes > 0) {
      if (env === "home") {
        draft.restMinutes = Math.min(FULL_REST_MINUTES, previousRest + deltaMinutes);
        draft.restUntil = target;
        if (draft.restMinutes >= FULL_REST_MINUTES) {
          draft.phasesAwake = 0;
          draft.awakeMinutes = 0;
          draft.caffeineUntil = null;
          rested = true;
        }
      } else if (env === "vehicle") {
        // 取整后的端点之差可以拼接，避免切成多段后重复向上取整。
        const effective = Math.round(target / 2) - Math.round(now / 2);
        draft.restMinutes = Math.min(FULL_REST_MINUTES, previousRest + effective);
        draft.restUntil = target;
        if (deltaMinutes >= 60) {
          notes.push("在车内凑合打盹：缓过一阵困劲，但蜷着身子腰酸发僵，无法像床铺那样彻底恢复");
        }
        if (draft.restMinutes >= 180 && (draft.phasesAwake ?? 0) > 2) {
          draft.phasesAwake = 2;
          draft.awakeMinutes = 0;
        }
      } else {
        const effective = Math.round(target / 4) - Math.round(now / 4);
        draft.restMinutes = Math.min(FULL_REST_MINUTES, previousRest + effective);
        draft.restUntil = target;
        if (deltaMinutes >= 60) {
          notes.push(
            "露宿街头或门外凑合：睡得极浅且时刻提防巡警盘查与混混摸包，几乎无法消除熬夜疲惫",
          );
        }
        if (draft.restMinutes >= 180 && (draft.phasesAwake ?? 0) > 3) {
          draft.phasesAwake = 3;
          draft.awakeMinutes = 0;
        }
      }
    } else if (!withinRestWindow) {
      draft.restMinutes = 0;
      draft.restUntil = null;
    }
  } else if (deltaMinutes > 0) {
    const briefInterruption =
      sameLocation &&
      draft.restUntil !== null &&
      target - draft.restUntil <= REST_INTERRUPTION_GRACE &&
      command.activity !== "combat" &&
      command.activity !== "travel";
    if (!briefInterruption) {
      draft.restMinutes = 0;
      draft.restUntil = null;
    }
    const untilFatigue =
      (FATIGUE_PHASE_THRESHOLD - draft.phasesAwake) * MINUTES_PER_PHASE - draft.awakeMinutes;
    if (untilFatigue > 0 && deltaMinutes >= untilFatigue) {
      notes.push("连续多个时段未睡眠，身体疲劳：眼皮发沉、发力与反应发滞");
    }
  } else {
    const keepWindow =
      sameLocation &&
      draft.restUntil !== null &&
      now - draft.restUntil <= REST_INTERRUPTION_GRACE &&
      command.activity !== "combat" &&
      command.activity !== "travel";
    if (!keepWindow) {
      draft.restMinutes = 0;
      draft.restUntil = null;
    }
  }

  if (target > now) {
    const phase = phaseIndexOf(target);
    notes.push(
      `${formatGameTime(target)}（${PERIOD_LABELS[periodOf(target)]} · ${PHASE_LABELS[phase]}）`,
    );
  }
  notes.push(...dueNotes(draft, now, target));
  const signals = rested ? ["rest"] : [];
  if (draft.location !== beforeLocation) {
    // 玩家换到新地点时开启新场起点，避免前一个地点的非同行人物在模型未标 sceneEnd 时滞留在场
    draft.sceneStartedAt = target;
    signals.push("world.arrived");
  }
  return target > now
    ? { ok: true, notes, advanceTo: target, signals }
    : { ok: true, notes, signals };
}

export function applyDeadline(
  draft: Draft<WorldClockState>,
  command: DeadlineCommand,
  now: number,
): ApplyOutcome {
  const existing = draft.deadlines.find((d) => d.id === command.id);
  if (command.action === "add") {
    const { label, due } = command;
    if (label === undefined || due === undefined) return fail("添加期限要写 label 和 due");
    if (existing) return fail(`期限 ${command.id} 已经存在`);
    if (due <= now) return fail(`期限必须晚于现在（${formatGameTime(now)}）`);
    draft.deadlines.push({ id: command.id, label, due, handledAt: null });
    return { ok: true, notes: [`新期限：${label}，${formatGameTime(due)} 前`] };
  }
  if (!existing) return fail(`没有期限 ${command.id}`);
  if (existing.handledAt !== null) return fail(`期限 ${command.id} 已经回应过`);
  existing.handledAt = now;
  const early = existing.due > now;
  return { ok: true, notes: [`${early ? "提前办完" : "已回应"}：${existing.label}`] };
}

export function endScene(draft: Draft<WorldClockState>, now: number): ApplyOutcome {
  draft.scene += 1;
  draft.sceneStartedAt = now;
  return { ok: true, notes: ["场景结束"], signals: ["scene.end"] };
}

export function applyWorldRest(
  draft: Draft<WorldClockState>,
  command: WorldRest,
  now: number,
): ApplyOutcome {
  const notes: string[] = [];
  if (command.mode === "reset") {
    const previousRest = draft.restUntil === now ? draft.restMinutes : 0;
    draft.restMinutes = Math.min(FULL_REST_MINUTES, previousRest + command.minutes);
    draft.restUntil = now + command.minutes;
    if (command.minutes > 0 && draft.restMinutes >= FULL_REST_MINUTES) {
      draft.phasesAwake = 0;
      draft.awakeMinutes = 0;
      draft.caffeineUntil = null;
      notes.push(`${command.reason}：睡了一觉，熬夜疲劳散去`);
    }
  } else if (command.mode === "stim") {
    const cutoff = now - CAFFEINE_WINDOW_MINUTES;
    draft.caffeineDoses = [...(draft.caffeineDoses ?? []).filter((t) => t >= cutoff), now];
    draft.caffeineUntil = Math.max(draft.caffeineUntil ?? now, now + CAFFEINE_EFFECT_MINUTES);
    if (draft.caffeineDoses.length >= CAFFEINE_OVERDOSE_DOSES) {
      notes.push(
        `${command.reason}：短时间内咖啡因摄入过量，心跳发快、胃部发紧；硬撑替代不了真正睡眠`,
      );
    } else {
      notes.push(`${command.reason}：暂时提神顶住困意（约 3 小时），但替代不了真正睡眠`);
    }
  } else if (command.mode === "relief") {
    draft.restMinutes = 0;
    draft.restUntil = null;
    notes.push(`${command.reason}：稍微垫了肚子歇了口气，但熬夜缺觉仍需真正睡眠补足`);
  } else {
    draft.restMinutes = 0;
    draft.restUntil = null;
  }
  const target = now + command.minutes;
  const signals =
    command.mode === "reset" && command.minutes > 0 && draft.restMinutes >= FULL_REST_MINUTES
      ? ["rest"]
      : [];
  if (target > now) {
    return { ok: true, notes, advanceTo: target, signals };
  }
  return { ok: true, notes, signals };
}

export function applyWorldDrug(
  draft: Draft<WorldClockState>,
  command: WorldDrug,
  now: number,
): ApplyOutcome {
  if (command.drug === "black-lace") {
    const windowStart = now - 7 * MINUTES_PER_DAY;
    const recent = [...(draft.blackLaceDoses ?? []).filter((t) => t >= windowStart), now];
    draft.blackLaceDoses = recent;
    draft.blackLaceActiveUntil = Math.max(draft.blackLaceActiveUntil ?? now, now + 180);
    const notes = ["黑蕾丝药效直冲脑门（约 3 小时）：痛觉大幅麻痹、爆发力亢奋，情绪趋于冷硬暴躁"];
    if (recent.length >= 3) {
      notes.push("近一周频繁摄入黑蕾丝：药效退去后将触发剧烈停药戒断与手抖焦躁");
    }
    return { ok: true, notes };
  }
  if (command.drug === "adrenaline-shot") {
    const cutoff = now - CAFFEINE_WINDOW_MINUTES;
    const recent = [...(draft.adrenalineDoses ?? []).filter((t) => t >= cutoff), now];
    draft.adrenalineDoses = recent;
    draft.adrenalineUntil = Math.max(draft.adrenalineUntil ?? now, now + ADRENALINE_EFFECT_MINUTES);
    const notes = [
      "肾上腺素推入静脉（约 2 小时）：心跳骤升、强行顶住剧痛与困意，药效过后会加倍乏力",
    ];
    if (recent.length >= ADRENALINE_OVERDOSE_DOSES) {
      notes.push("12 小时内重复推注肾上腺素：心律剧烈紊乱、胸口发紧且伴视野发黑风险");
    }
    return { ok: true, notes };
  }
  if (command.drug === "health-booster") {
    return {
      ok: true,
      notes: ["健康增强剂起效：短时间内体能耐力与抗休克底气有所提升"],
    };
  }
  return {
    ok: true,
    notes: ["吸食闪耀：感官色彩与听觉短暂放大，思维飘忽、警惕性下降"],
  };
}

/** 登记已解析好的地点条目（自动出行落盘新地点/首访原作地点时使用，保持与路程核算完全一致的坐标与城区） */
export function applySavePlace(
  draft: Draft<WorldClockState>,
  command: WorldSavePlace,
  now: number,
): ApplyOutcome {
  if (!Array.isArray(draft.places)) draft.places = [];
  const existing = draft.places.find((p) => p.id === command.place.id);
  if (existing) {
    existing.visitedAt = now;
    if (command.place.note !== undefined && existing.note === undefined) {
      existing.note = command.place.note;
    }
    return { ok: true, notes: [] };
  }
  draft.places.push({ ...command.place, firstSeenAt: now, visitedAt: now });
  return { ok: true, notes: [] };
}
