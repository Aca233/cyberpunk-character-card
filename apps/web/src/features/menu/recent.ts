import type { QueryClient } from "@tanstack/react-query";
import type { SaveSummary } from "../../api/client";

// 只记录成功进入剧情的浏览器顺序，不复制正文、配置或存档内容。删除、导入后以实际摘要为准。
const KEY = "cp.menu.recent";
let memory: string[] = [];
function readRecent(): string[] {
  try {
    const rows: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    if (Array.isArray(rows))
      return rows.filter((id): id is string => typeof id === "string").slice(0, 32);
  } catch {
    /* 存储不可用时沿用当前页面记录。 */
  }
  return memory;
}

/** 只认剧情页本次实际读取成功的状态；预取、写入缓存和失败的路由不改变“继续”。 */
export function trackPlayedSaves(client: QueryClient) {
  return client.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "success" || event.action.manual) return;
    const [kind, id] = event.query.queryKey;
    if (
      kind !== "state" ||
      typeof id !== "string" ||
      !event.query.isActive() ||
      window.location.hash.split("?")[0] !== `#/play/${id}`
    )
      return;
    const previous = readRecent();
    if (previous[0] === id) return;
    memory = [id, ...previous.filter((entry) => entry !== id)].slice(0, 32);
    try {
      localStorage.setItem(KEY, JSON.stringify(memory));
    } catch {
      /* 不阻塞游玩。 */
    }
  });
}

export function recentSaves(saves: readonly SaveSummary[]) {
  const rank = new Map(readRecent().map((id, i) => [id, i]));
  const order = (id: string) => rank.get(id) ?? rank.size;
  return [...saves].sort(
    (a, b) => order(a.id) - order(b.id) || b.createdAt.localeCompare(a.createdAt),
  );
}
