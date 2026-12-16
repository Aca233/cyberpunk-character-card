import { useEffect, useRef, useState } from "react";
import { Asset } from "../../ui/Asset";
import styles from "./scene-transition.module.css";
import { districtIcon, locationLabel, type View } from "./view";

interface TransitionNotice {
  readonly id: number;
  readonly kind: "location" | "time";
  readonly kicker: string;
  readonly title: string;
  readonly meta: string;
  readonly iconLocation: string | null;
  readonly alert: boolean;
}

const TIME_JUMP_THRESHOLD = 60;
const DISPLAY_MS = 2850;

function formatElapsed(minutes: number): string {
  const hrs = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (hrs > 0 && mins > 0) return `+${hrs}小时${mins}分`;
  if (hrs > 0) return `+${hrs}小时`;
  return `+${minutes}分钟`;
}

/**
 * 电影级转场字幕条：
 * - 仅在当前存档内发生真实地点切换或时间推进 ≥ 60 分钟时弹出（首次载入或切存档不误触发）；
 * - 纯展示非阻塞（pointer-events: none），2.8 秒后自动淡出，不打断阅读与输入。
 */
export function SceneTransitionBanner({
  saveId,
  view,
}: {
  readonly saveId: string;
  readonly view: View;
}) {
  const prevRef = useRef<{
    saveId: string;
    location: string | null;
    minutes: number;
  } | null>(null);
  const seqRef = useRef(0);
  const [notice, setNotice] = useState<TransitionNotice | null>(null);

  useEffect(() => {
    const prev = prevRef.current;
    const curLocation = view.location;
    const curMinutes = view.time.minutes;

    if (!prev || prev.saveId !== saveId) {
      prevRef.current = { saveId, location: curLocation, minutes: curMinutes };
      setNotice(null);
      return;
    }

    const moved = curLocation !== prev.location && curLocation !== null;
    const elapsed = curMinutes - prev.minutes;
    const jumped = !moved && elapsed >= TIME_JUMP_THRESHOLD;

    prevRef.current = { saveId, location: curLocation, minutes: curMinutes };
    if (!moved && !jumped) return;

    const placeName = view.names.location ?? locationLabel(curLocation);
    const dest = view.travel.destinations.find((d) => d.id === curLocation);
    const sector = [dest?.district, dest?.sub].filter(Boolean).join(" · ");
    const heatTag = view.heat.stars > 0 ? `通缉 ★×${view.heat.stars}` : null;
    const weatherTag = view.weather?.label ?? null;
    const meta = [sector, `${view.time.text} ${view.time.periodLabel}`, weatherTag, heatTag]
      .filter(Boolean)
      .join(" · ");

    seqRef.current += 1;
    setNotice({
      id: seqRef.current,
      kind: moved ? "location" : "time",
      kicker: moved
        ? "SECTOR ARRIVAL // 抵达地点"
        : `TIME ELAPSED // 时间推移 ${formatElapsed(elapsed)}`,
      title: placeName,
      meta,
      iconLocation: curLocation,
      alert: view.heat.stars >= 2 || Boolean(view.combat.active),
    });
  }, [
    saveId,
    view.location,
    view.time.minutes,
    view.time.text,
    view.time.periodLabel,
    view.names.location,
    view.travel.destinations,
    view.weather,
    view.heat.stars,
    view.combat.active,
  ]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => {
      setNotice((cur) => (cur?.id === notice.id ? null : cur));
    }, DISPLAY_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);

  if (!notice) return null;

  return (
    <div className={styles.wrap} aria-live="polite" aria-atomic="true">
      <div
        key={notice.id}
        className={styles.banner}
        data-kind={notice.kind}
        data-alert={notice.alert || undefined}
      >
        <span className={styles.scanBar} aria-hidden="true" />
        <div className={styles.icon} aria-hidden="true">
          <Asset
            id={districtIcon(notice.iconLocation)}
            height={22}
            tint={notice.kind === "time" ? "var(--cp-cyan)" : "var(--cp-yellow)"}
          />
        </div>
        <div className={styles.body}>
          <span className={styles.kicker}>{notice.kicker}</span>
          <strong className={styles.title}>{notice.title}</strong>
          {notice.meta && <span className={styles.meta}>{notice.meta}</span>}
        </div>
      </div>
    </div>
  );
}
