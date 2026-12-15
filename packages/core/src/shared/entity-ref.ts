/** 实体别名只忽略 Unicode 标点、空格与大小写，不做子串或编辑距离猜测。 */
export function foldEntityAlias(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}]/gu, "");
}

export interface PersonRefCandidate {
  readonly id: string;
  readonly name?: string | null | undefined;
  readonly alias?: string | null | undefined;
  readonly extraAliases?: readonly (string | null | undefined)[] | undefined;
  /** 歧义诊断展示用标签；默认取正式姓名或 id */
  readonly label?: string | null | undefined;
}

export interface AmbiguousPersonCandidate {
  readonly id: string;
  readonly label: string;
}

export type PersonRefMatch =
  | { readonly ok: true; readonly id: string }
  | {
      readonly ok: false;
      readonly reason: "not_found" | "ambiguous";
      readonly candidates: readonly AmbiguousPersonCandidate[];
    };

interface MergedCandidate {
  readonly id: string;
  label: string;
  readonly exactTerms: Set<string>;
  readonly foldedTerms: Set<string>;
}

function addTerm(target: MergedCandidate, value: string | null | undefined) {
  const trimmed = value?.trim();
  if (!trimmed) return;
  target.exactTerms.add(trimmed);
  const folded = foldEntityAlias(trimmed);
  if (folded) target.foldedTerms.add(folded);
}

/**
 * 统一人物引用规范化：
 * 1. 先按 id 合并去重候选（避免 NPC 与 fixer 重复登记误判歧义）；
 * 2. 精确内部 id 命中直接返回；
 * 3. 再按精确正式姓名/别名匹配，唯一命中返回 id，多候选返回 ambiguous；
 * 4. 最后按 foldEntityAlias（仅忽略标点、空格与大小写）匹配，唯一命中返回 id，多候选返回 ambiguous。
 */
export function resolvePersonRef(
  ref: string,
  candidates: readonly PersonRefCandidate[],
): PersonRefMatch {
  const raw = ref.trim();
  if (!raw) return { ok: false, reason: "not_found", candidates: [] };

  const merged = new Map<string, MergedCandidate>();
  for (const row of candidates) {
    const id = row.id.trim();
    if (!id) continue;
    let entry = merged.get(id);
    const label = row.label?.trim() || row.name?.trim() || id;
    if (!entry) {
      entry = {
        id,
        label,
        exactTerms: new Set(),
        foldedTerms: new Set(),
      };
      const foldedId = foldEntityAlias(id);
      if (foldedId) entry.foldedTerms.add(foldedId);
      merged.set(id, entry);
    } else if (entry.label === id && label !== id) {
      entry.label = label;
    }
    addTerm(entry, row.name);
    addTerm(entry, row.alias);
    for (const extra of row.extraAliases ?? []) addTerm(entry, extra);
  }

  const direct = merged.get(raw);
  if (direct) return { ok: true, id: direct.id };

  const exactMatches: AmbiguousPersonCandidate[] = [];
  for (const entry of merged.values()) {
    if (entry.exactTerms.has(raw)) exactMatches.push({ id: entry.id, label: entry.label });
  }
  if (exactMatches.length === 1 && exactMatches[0]) return { ok: true, id: exactMatches[0].id };
  if (exactMatches.length > 1) return { ok: false, reason: "ambiguous", candidates: exactMatches };

  const folded = foldEntityAlias(raw);
  if (folded) {
    const foldedMatches: AmbiguousPersonCandidate[] = [];
    for (const entry of merged.values()) {
      if (entry.foldedTerms.has(folded)) foldedMatches.push({ id: entry.id, label: entry.label });
    }
    if (foldedMatches.length === 1 && foldedMatches[0])
      return { ok: true, id: foldedMatches[0].id };
    if (foldedMatches.length > 1)
      return { ok: false, reason: "ambiguous", candidates: foldedMatches };
  }

  return { ok: false, reason: "not_found", candidates: [] };
}

export function formatAmbiguousPersonError(
  label: string,
  ref: string,
  candidates: readonly AmbiguousPersonCandidate[],
): string {
  const list = candidates.map((c) => `${c.label}［${c.id}］`).join("、");
  return `${label}「${ref}」存在歧义（${list}），请改用明确 id`;
}

/** 构造玩家角色候选条目，供允许引用玩家的人物规范化场景复用 */
export function playerPersonCandidate(character: {
  readonly name: string | null;
  readonly visual?: { readonly alias: string } | undefined;
}): PersonRefCandidate {
  const name = character.name?.trim() || undefined;
  const alias = character.visual?.alias?.trim() || undefined;
  return {
    id: "player",
    name,
    alias,
    extraAliases: ["玩家", "主角"],
    label: name ? `${name}（玩家）` : "玩家",
  };
}
