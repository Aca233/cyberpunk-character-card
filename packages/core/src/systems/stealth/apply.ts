import type { Draft } from "immer";
import type { ApplyOutcome, TimeSpan } from "../../kernel/system";
import { siteAt, siteKey } from "../../shared/site-state";
import {
  ALERT_LABELS,
  ALERT_MAX,
  type AlertCommand,
  type AlertSite,
  type StealthState,
} from "./schema";

type Stealth = Draft<StealthState>;

/** 无人继续惊动时，地点警戒每经过这么久（2 小时）自然回落 1 档，避免交战状态永久卡死 */
export const ALERT_DECAY_MINUTES = 120;

/** 只显示当前地点；离开的现场仍独立保留。 */
export function currentAlert(state: StealthState, location: string | null): AlertSite {
  return siteAt(state.sites, location, () => ({ level: 0, peak: 0 }));
}

export function applyAlert(
  draft: Stealth,
  command: AlertCommand,
  location: string | null,
  now?: number,
): ApplyOutcome {
  const key = siteKey(location);
  const site = draft.sites[key] ?? { level: 0, peak: 0 };
  const from = site.level;
  if (command.delta < 0) {
    if (from === 0) return { ok: false, reason: "警戒度已经是 0，没得降" };
    site.level = Math.max(0, from + command.delta);
  } else {
    if (from >= ALERT_MAX) return { ok: false, reason: "已经是交战档" };
    site.level = Math.min(ALERT_MAX, from + command.delta);
    site.peak = Math.max(site.peak, site.level);
  }
  if (now !== undefined) site.updatedAt = now;
  draft.sites[key] = site;
  const notes = [`警戒 ${from} → ${site.level}（${ALERT_LABELS[site.level]}）：${command.reason}`];
  return { ok: true, notes };
}

/** 随时间自然平息无人继续惊动的地点警戒，并推进现场增援倒计时（正在交火的当前地点警戒不衰减） */
export function tickStealth(
  draft: Stealth,
  span: TimeSpan,
  lockedLocation: string | null = null,
): void {
  const lockedKey = lockedLocation !== null ? siteKey(lockedLocation) : null;
  const elapsedMinutes = Math.max(0, span.to - span.from);
  for (const [key, site] of Object.entries(draft.sites)) {
    if (elapsedMinutes > 0 && site.backupEtaMinutes != null && !site.backupArrived) {
      site.backupEtaMinutes = Math.max(0, site.backupEtaMinutes - elapsedMinutes);
    }
    if (site.level <= 0) continue;
    if (lockedKey !== null && key === lockedKey) {
      site.updatedAt = span.to;
      continue;
    }
    const base = site.updatedAt ?? span.from;
    const elapsed = span.to - base;
    if (elapsed < ALERT_DECAY_MINUTES) {
      if (site.updatedAt === undefined) site.updatedAt = span.from;
      continue;
    }
    const drops = Math.floor(elapsed / ALERT_DECAY_MINUTES);
    site.level = Math.max(0, site.level - drops);
    site.updatedAt = site.level === 0 ? span.to : base + drops * ALERT_DECAY_MINUTES;
    if (site.level === 0 && site.backupArrived) {
      site.backupArrived = false;
      site.backupEtaMinutes = null;
      site.backupCause = null;
    }
  }
}
