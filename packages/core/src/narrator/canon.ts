import { type CanonNode, CanonTimelineSchema } from "../schemas/lore";
import { calendarDayDiff } from "../systems/world/apply";

/** 过去了的节点还在提示词里留几天：后续的新闻和传言还在传 */
export const CANON_PAST_DAYS = 3;

/** 从开场算的第几个日历日，开场当天是 0（按 00:00 自然日切换，与时钟「第 X 天」同步） */
export function canonDay(start: number, now: number): number {
  return now < start ? -1 : calendarDayDiff(start, now);
}

/** 这一天要带的节点：正在发生、明天开始、结束不到 CANON_PAST_DAYS 天的 */
export function activeCanon<T extends Pick<CanonNode, "fromDay" | "toDay">>(
  nodes: readonly T[],
  day: number,
): T[] {
  return nodes.filter((n) => n.fromDay <= day + 1 && n.toDay >= day - CANON_PAST_DAYS);
}

const RULES = `背景大事件参考（自由沙盘不强塞主线；与本局冲突以本局为准；「公开」可借新闻/闲谈偶透，与城中动静合计每轮最多一件；「幕后」严守隔离，战斗/闪回不提）。`;

/** 给模型看的【2077 世界时间线】；只注入与当前城区/输入相关或当日核心节点（最多 2 条），避免每轮动态 user 膨胀 */
export function canonSection(
  data: Readonly<Record<string, unknown>> | undefined,
  start: number | undefined,
  now: number,
  contextHint?: string,
): string | undefined {
  if (data?.canon === undefined || start === undefined) return undefined;
  const day = canonDay(start, now);
  if (day < 0) return undefined;
  const live = activeCanon(CanonTimelineSchema.parse(data.canon), day);
  if (live.length === 0) return undefined;
  const hint = contextHint?.trim() ?? "";
  const ranked = [...live]
    .map((node) => {
      const whereTokens = node.where
        .split(/[、,，/／\s]+/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 2);
      const hit =
        hint !== "" &&
        (whereTokens.some((tok) => hint.includes(tok)) ||
          hint.includes(node.where) ||
          hint.includes(node.title) ||
          node.hooks.some((h) => h.length >= 4 && hint.includes(h.slice(0, 4))));
      const ongoing = day >= node.fromDay && day <= node.toDay;
      return { node, hit, score: (hit ? 4 : 0) + (ongoing ? 2 : 0) };
    })
    .sort((a, b) => b.score - a.score);
  const limit = ranked.some((entry) => entry.hit) ? 2 : 1;
  const scored = ranked.slice(0, limit).map((entry) => entry.node);
  const when = (n: { fromDay: number; toDay: number }) =>
    day < n.fromDay ? "明天起酝酿" : day > n.toDay ? `过去了 ${day - n.toDay} 天` : "正在发酵";
  const lines = scored.map((n) =>
    [`- ［${n.title}］（${when(n)}，${n.where}）公开：${n.public}`, `  幕后：${n.hidden}`].join(
      "\n",
    ),
  );
  return `${RULES}\n第 ${day + 1} 天：\n${lines.join("\n")}`;
}
