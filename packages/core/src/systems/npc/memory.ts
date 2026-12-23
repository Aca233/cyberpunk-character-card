import { resolvePersonRef } from "../../shared/entity-ref";
import { evidenceMatches } from "../../shared/evidence";
import { cyberwareCatalog } from "../cyberware";
import { type BondSource, KNOWN_KEPT, type KnownSource, MEMORY_KEPT, type Npc } from "./schema";

/** 卡片文字供人物演出、私聊和面板共用。不得按文本相似、名字、地点或时间猜测来源。 */
export function bondSources(npc: Npc): BondSource[][] {
  npc.memorySources ??= npc.memories.map(() => [{ kind: "card", at: null }]);
  return npc.memorySources;
}

export function rememberBond(npc: Npc, text: string, source: BondSource): void {
  const sources = bondSources(npc);
  const index = npc.memories.indexOf(text);
  const existing = sources[index];
  if (existing) {
    // 同一场次只登记一次；另一场、私聊或玩家手改都是独立根据，纠错时分别撤销。
    if (
      !existing.some((s) =>
        "scene" in s && "scene" in source ? s.scene === source.scene : s.kind === source.kind,
      )
    )
      existing.push(source);
    return;
  }
  npc.memories.push(text);
  sources.push([source]);
  const expired = npc.memories.length - MEMORY_KEPT;
  if (expired > 0) {
    npc.memories.splice(0, expired);
    sources.splice(0, expired);
  }
}

export function memoryBlocked(npc: Npc, data: Readonly<Record<string, unknown>>): boolean {
  return Object.entries(npc.behaviorChips ?? {}).some(([id, state]) => {
    if (state.mode !== "doll") return false;
    const profile = cyberwareCatalog(data).get(id)?.behaviorChip;
    return !profile || profile.awareness === "absent" || profile.recall === "none";
  });
}

/** 死讯只核对披露，不从传闻推导死亡。引文须指向同一人，拒绝摘掉否定/假设的片段。 */
export function confirmsDeathNews(
  npc: Npc,
  roster: Record<string, Npc>,
  narrative: string,
  quotes: readonly string[],
): boolean {
  const names = [npc.name, npc.alias, npc.id].filter((name): name is string => {
    if (!name || !narrative.includes(name)) return false;
    const match = resolvePersonRef(name, Object.values(roster));
    return match.ok && match.id === npc.id;
  });
  const reportsDeath = (text: string) =>
    names.some((name) => {
      const start = text.indexOf(name);
      if (start < 0) return false;
      const after = text.slice(start + name.length);
      return /^(?:已(?:经)?|确认|当场|被|遭|的|不幸|昨晚|因伤|中枪|宣布|宣告|抢救无效|[：:，,\s])*(?:死了|死亡|死去|死讯|死$|身亡|去世|遇害|丧命|遗体|尸体|遇难|击毙|杀死|毙命)/u.test(
        after,
      );
    });
  return narrative
    .split(/[。！!；;\n]/u)
    .some(
      (line) =>
        !/[？?]|没有|没死|并未|尚未|并非|不是|否认|假死|传闻|谣言|可能|如果|假如|要是|不知道|不知情|未告知/u.test(
          line,
        ) &&
        reportsDeath(line) &&
        quotes.some(
          (quote) =>
            reportsDeath(quote) && (evidenceMatches(line, quote) || evidenceMatches(quote, line)),
        ),
    );
}

/** 知情与实际生死分账。普通情报和传闻不公开离屏死亡；只有明确披露的证据可写 knownAt。 */
export function recordKnowledge(
  npc: Npc,
  entry: { text: string; source: KnownSource; death?: boolean | undefined },
  at: number,
  scene: number | null,
  deathConfirmed: boolean,
): string | undefined {
  const { source, text } = entry;
  if (entry.death) {
    if (!deathConfirmed || npc.alive || source === "rumor" || source === "self")
      return `没有可核实的${npc.name}死讯披露，不能写成玩家已知`;
    const death = npc.offscreenDeath;
    if (death) {
      death.disclosures ??= death.knownAt === null ? [] : [{ scene: null, at: death.knownAt }];
      if (!death.disclosures.some((d) => d.scene === scene)) death.disclosures.push({ scene, at });
      death.knownAt ??= at;
    }
  }
  const known = npc.known.find((k) => k.text === text);
  if (known) {
    known.disclosures ??= [{ scene: null, at: known.at, source: known.source }];
    if (!known.disclosures.some((d) => d.scene === scene))
      known.disclosures.push({ scene, at, source });
  } else {
    npc.known.push({ text, source, at, disclosures: [{ scene, at, source }] });
    if (npc.known.length > KNOWN_KEPT) npc.known.splice(0, npc.known.length - KNOWN_KEPT);
  }
  return undefined;
}

/** 场景纠错仅撤回该场的知情来源；其他来源仍成立时沿用最早的有效时间。 */
export function invalidateNpcScene(npc: Npc, scene: number): void {
  const sources = npc.memorySources;
  if (sources) {
    for (let i = sources.length - 1; i >= 0; i--) {
      const row = sources[i];
      if (!row) continue;
      const kept = row.filter((source) => !("scene" in source) || source.scene !== scene);
      if (kept.length === row.length) continue;
      if (kept.length) sources[i] = kept;
      else {
        sources.splice(i, 1);
        npc.memories.splice(i, 1);
      }
    }
  }
  for (let i = npc.known.length - 1; i >= 0; i--) {
    const entry = npc.known[i];
    if (!entry?.disclosures?.some((d) => d.scene === scene)) continue;
    const kept = entry.disclosures.filter((d) => d.scene !== scene);
    const first = kept[0];
    if (first) {
      entry.at = first.at;
      entry.source = first.source;
      entry.disclosures = kept;
    } else npc.known.splice(i, 1);
  }
  const death = npc.offscreenDeath;
  if (death?.disclosures?.some((d) => d.scene === scene)) {
    const kept = death.disclosures.filter((d) => d.scene !== scene);
    death.knownAt = kept[0]?.at ?? null;
    if (kept.length) death.disclosures = kept;
    else delete death.disclosures;
  }
}
