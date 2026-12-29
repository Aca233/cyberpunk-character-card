import type { View } from "./view";

export type MentionKind = "npc" | "cyberware" | "item" | "job" | "place";

export interface MentionItem {
  readonly key: string;
  readonly kind: MentionKind;
  readonly kindLabel: string;
  readonly label: string;
  readonly insertText: string;
  readonly subtitle: string;
  readonly badge?: string | undefined;
  readonly priority: number;
  readonly searchHaystack: string;
}

export interface ActiveMention {
  /** `@` 符号在字符串中的下标 */
  readonly start: number;
  /** 当前光标位置 */
  readonly end: number;
  /** `@` 之后到光标前的过滤词 */
  readonly query: string;
}

const KIND_LABELS: Readonly<Record<MentionKind, string>> = {
  npc: "人物",
  cyberware: "义体",
  item: "物品",
  job: "委托",
  place: "地点",
};

/**
 * 从当前存档状态提取 `@` 快捷引用候选，按「在场人物 → 已装义体 → 随身武器/物品 → 进行中委托 → 已知人物 → 常用地点」排序，
 * 专为「全靠打字推剧情」设计，帮玩家快速精准引用角色、义体、道具、委托与地名。
 */
export function buildMentionItems(view: View): MentionItem[] {
  const out: MentionItem[] = [];
  const seen = new Set<string>();
  const push = (item: MentionItem) => {
    if (seen.has(item.key)) return;
    seen.add(item.key);
    out.push(item);
  };

  // 1. 人物（在场优先，其次已见面/仅听说）
  for (const npc of view.npcs) {
    if (!npc.known) continue;
    const parts = [npc.role, npc.faction, npc.lastPlace].filter(Boolean);
    const badge = !npc.alive
      ? "已故"
      : npc.following
        ? "同行"
        : npc.here
          ? "在场"
          : npc.met
            ? "已见"
            : "听闻";
    const priority = !npc.alive ? 55 : npc.here ? 100 : npc.following ? 98 : npc.met ? 72 : 58;
    push({
      key: `npc:${npc.id}`,
      kind: "npc",
      kindLabel: KIND_LABELS.npc,
      label: npc.name,
      insertText: npc.name,
      subtitle: parts.join(" · ") || "已知人物",
      badge,
      priority,
      searchHaystack: [npc.name, npc.alias ?? "", npc.role ?? "", npc.faction ?? "", badge, "人物"]
        .join(" ")
        .toLocaleLowerCase(),
    });
  }

  // 2. 已安装义体（按 BodyRig 实例精确区分左右侧，可用状态同步遥测）
  const BILATERAL_NODE_LABELS: Readonly<Record<string, string>> = {
    left_arm: "左上肢",
    right_arm: "右上肢",
    left_eye: "左眼",
    right_eye: "右眼",
    left_leg: "左下肢",
    right_leg: "右下肢",
    extra_arm_l: "左副臂",
    extra_arm_r: "右副臂",
  };
  const rigItems = Object.values(view.bodyRig.rig.items);
  if (rigItems.length > 0) {
    const cyberById = new Map(view.cyberware.map((c) => [c.id, c]));
    for (const inst of rigItems) {
      const cw = cyberById.get(inst.modelId);
      const name = cw?.name ?? inst.modelId;
      const sideLabel = BILATERAL_NODE_LABELS[inst.nodeId];
      const status = view.bodyRig.telemetry.availability[inst.instanceId];
      const statusLabel = status?.label ?? "可用";
      const label = sideLabel ? `${sideLabel} · ${name}` : name;
      const insertText = sideLabel ? `${sideLabel}的${name}` : name;
      const badge = statusLabel !== "可用" ? statusLabel : (sideLabel ?? cw?.slotLabel ?? "已装");
      push({
        key: `cw:${inst.instanceId}`,
        kind: "cyberware",
        kindLabel: KIND_LABELS.cyberware,
        label,
        insertText,
        subtitle:
          statusLabel !== "可用" && status?.reason
            ? status.reason
            : (cw?.ability ?? `${cw?.slotLabel ?? "义体"}`),
        badge,
        priority: status?.usable ? 88 : 62,
        searchHaystack: [
          name,
          sideLabel ?? "",
          cw?.slotLabel ?? "",
          cw?.ability ?? "",
          statusLabel,
          "义体",
        ]
          .join(" ")
          .toLocaleLowerCase(),
      });
    }
  } else {
    for (const cw of view.cyberware) {
      const badge = cw.broken ? "损毁" : cw.slotLabel;
      push({
        key: `cw:${cw.id}`,
        kind: "cyberware",
        kindLabel: KIND_LABELS.cyberware,
        label: cw.name,
        insertText: cw.name,
        subtitle: cw.ability ?? `${cw.slotLabel}义体`,
        badge,
        priority: cw.broken ? 62 : 88,
        searchHaystack: [cw.name, cw.slotLabel, cw.ability ?? "", "义体"]
          .join(" ")
          .toLocaleLowerCase(),
      });
    }
  }

  // 3. 随身物品（武器与关键物品优先）
  const heldSet = new Set(view.inventory.heldWeapons);
  for (const [itemId, count] of Object.entries(view.inventory.backpack)) {
    if (count <= 0) continue;
    const detail = view.inventory.details[itemId];
    const name = view.names.items[itemId] ?? itemId;
    const isHeld = heldSet.has(itemId);
    const isWeapon = detail?.kind === "weapon";
    const badge = isHeld ? "手持" : count > 1 ? `×${count}` : detail?.subLabel || "随身";
    push({
      key: `item:${itemId}`,
      kind: "item",
      kindLabel: KIND_LABELS.item,
      label: name,
      insertText: name,
      subtitle: detail?.ability || detail?.subLabel || "随身物品",
      badge,
      priority: isHeld ? 92 : isWeapon ? 84 : 70,
      searchHaystack: [name, detail?.subLabel ?? "", detail?.ability ?? "", "物品 武器 装备"]
        .join(" ")
        .toLocaleLowerCase(),
    });
  }

  // 4. 活跃与待接委托
  for (const job of view.jobs.list) {
    if (job.status !== "active" && job.status !== "offered") continue;
    const badge = job.status === "active" ? "进行中" : "待接";
    push({
      key: `job:${job.id}`,
      kind: "job",
      kindLabel: KIND_LABELS.job,
      label: job.title,
      insertText: job.title,
      subtitle: [job.fixer, job.location].filter(Boolean).join(" · ") || "委托",
      badge,
      priority: job.status === "active" ? 80 : 66,
      searchHaystack: [job.title, job.fixer ?? "", job.location ?? "", "委托 任务"]
        .join(" ")
        .toLocaleLowerCase(),
    });
  }

  // 5. 当前与常用/已访地点
  for (const dest of view.travel.destinations) {
    const visited = !dest.firstVisit;
    if (!dest.here && !visited && dest.layer !== "fixed") continue;
    const badge = dest.here ? "当前" : visited ? "已访" : dest.district;
    push({
      key: `place:${dest.id}`,
      kind: "place",
      kindLabel: KIND_LABELS.place,
      label: dest.name,
      insertText: dest.name,
      subtitle: [dest.district, dest.sub, dest.kind].filter(Boolean).join(" · "),
      badge,
      priority: dest.here ? 76 : visited ? 62 : 50,
      searchHaystack: [dest.name, dest.district, dest.sub ?? "", dest.kind ?? "", "地点 位置"]
        .join(" ")
        .toLocaleLowerCase(),
    });
  }

  out.sort((a, b) => b.priority - a.priority || a.label.localeCompare(b.label, "zh-Hans-CN"));
  return out;
}

/**
 * 检测光标处是否正处于 `@` 引用片段内：
 * - 允许 `@` 位于开头，或前面是空白/中文/常见标点（避免命中邮箱 `a@b.com`）；
 * - 过滤词里不含空白或换行，最长 24 字符。
 */
export function activeMentionAtCursor(text: string, caret: number): ActiveMention | null {
  if (caret <= 0 || caret > text.length) return null;
  const before = text.slice(0, caret);
  const atIndex = before.lastIndexOf("@");
  if (atIndex < 0) return null;
  if (atIndex > 0) {
    const prevChar = before.charAt(atIndex - 1);
    if (/[A-Za-z0-9._+-]/.test(prevChar)) return null;
  }
  const query = before.slice(atIndex + 1);
  if (query.length > 24 || /[\s\r\n@]/.test(query)) return null;
  return { start: atIndex, end: caret, query };
}

export function filterMentionItems(
  items: readonly MentionItem[],
  query: string,
  limit = 10,
): MentionItem[] {
  const q = query.trim().toLocaleLowerCase();
  if (!q) return items.slice(0, limit);
  const scored: { readonly item: MentionItem; readonly score: number }[] = [];
  for (const item of items) {
    const lowerLabel = item.label.toLocaleLowerCase();
    let score = -1;
    if (lowerLabel === q) score = 300;
    else if (lowerLabel.startsWith(q)) score = 200;
    else if (lowerLabel.includes(q)) score = 120;
    else if (item.searchHaystack.includes(q)) score = 60;
    if (score >= 0) {
      scored.push({ item, score: score + item.priority });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((s) => s.item);
}
