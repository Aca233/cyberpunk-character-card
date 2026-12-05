/**
 * 阅读位置记忆：记住上次读到哪一楼，下次打开这份存档回到那里，而不是一律落到底部。
 *
 * 存的是「楼层 + 楼内比例」而不是像素：字号、行距和 `--story-width` 都能改，
 * 像素会失效，比例不会。
 */

const READING_KEY_PREFIX = "cp.storyReading:";

/** 记录一次阅读位置 */
export interface ReadingSpot {
  /** 读到的那一楼的回合 seq */
  readonly seq: number;
  /** 这一楼顶部相对滚动容器顶部的偏移，占楼高的比例（0–1） */
  readonly ratio: number;
}

export function loadReadingSpot(saveId: string | null): ReadingSpot | null {
  if (!saveId || typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(`${READING_KEY_PREFIX}${saveId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ReadingSpot>;
    if (typeof parsed.seq !== "number" || !Number.isInteger(parsed.seq) || parsed.seq < 0) {
      return null;
    }
    const ratio =
      typeof parsed.ratio === "number" && Number.isFinite(parsed.ratio) ? parsed.ratio : 0;
    return { seq: parsed.seq, ratio: Math.min(1, Math.max(0, ratio)) };
  } catch {
    return null;
  }
}

export function persistReadingSpot(saveId: string | null, spot: ReadingSpot | null): void {
  if (!saveId || typeof localStorage === "undefined") return;
  const key = `${READING_KEY_PREFIX}${saveId}`;
  try {
    if (!spot) {
      localStorage.removeItem(key);
      return;
    }
    localStorage.setItem(key, JSON.stringify(spot));
  } catch {
    // 隐私模式或存储配额不足时只在这次打开里有效
  }
}
