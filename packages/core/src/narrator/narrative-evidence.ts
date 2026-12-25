import { evidenceMatches, normalizeEvidenceText } from "../shared/evidence";
import { domainByKind } from "./extract-sources";
import { NarrativeChangeConflictError, type NarrativeDraft, scoped } from "./narrative-draft";
import { parseSpeechBlocks } from "./speech";

/** 本地只核出处。事件的肯否、主语、时态、部位和语义都由通读全文的模型判断。 */
export function requireNarration(
  d: NarrativeDraft,
  quotes: readonly string[] | undefined,
  label: string,
) {
  if (d.narrative === undefined) return;
  const text = d.narrative;
  if (
    !quotes?.length ||
    quotes.some((q) => !evidenceMatches(text, q)) ||
    !parseSpeechBlocks(text).some(
      (b) => b.kind === "narration" && quotes.some((q) => evidenceMatches(b.text, q)),
    )
  )
    throw new NarrativeChangeConflictError(`${label}缺少定稿中的旁白引文`);
}

export function verifyEvidence(d: NarrativeDraft) {
  const narrative = d.narrative;
  if (narrative === undefined) return;
  const injuries = new Set<string>();
  for (const row of [...d.changes.updates, ...d.changes.creates, ...d.changes.removals]) {
    const kind = "target" in row ? row.target.kind : row.kind;
    const set = "set" in row ? row.set : undefined;
    const quotes = row.evidence;
    scoped(
      [domainByKind[kind]],
      () => {
        if (
          kind === "economy" ||
          kind === "health" ||
          kind === "injury" ||
          kind === "cyberware" ||
          kind === "shopStock" ||
          kind === "foe" ||
          kind === "equipment" ||
          (kind === "world" && set && "location" in set && set.location) ||
          (kind === "npc" && set && ("alive" in set || "condition" in set))
        ) {
          requireNarration(d, quotes, kind);
        } else if (
          kind === "job" ||
          (kind === "npc" && set && ("ledgerAdd" in set || "ledgerSettle" in set))
        ) {
          if (!quotes?.length || quotes.some((q) => !evidenceMatches(narrative, q)))
            throw new NarrativeChangeConflictError(`${kind} 缺少当前定稿引文`);
        }
        if ("kind" in row && row.kind === "injury") {
          const key = JSON.stringify([
            d.personOrPlayer(row.value.owner ?? "player"),
            row.value.part,
            quotes?.map(normalizeEvidenceText).sort(),
          ]);
          if (injuries.has(key))
            throw new NarrativeChangeConflictError("同一主体、部位与凭据的伤势重复登记");
          injuries.add(key);
        }
      },
      row,
    );
  }
}

/** 事实须来自定稿；输入意图、报告、待办的来源权限另由调用方校验。允许模型忠实转述而非强制字面重合。 */
export function verifyFactEvidence(id: string, quote: string, source: string, confirmed: boolean) {
  if (!evidenceMatches(source, quote))
    throw new NarrativeChangeConflictError(`事实 ${id} 的引文不在本轮指定来源中`);
  if (
    confirmed &&
    !parseSpeechBlocks(source).some((b) => b.kind === "narration" && evidenceMatches(b.text, quote))
  )
    throw new NarrativeChangeConflictError(`事实 ${id} 缺少定稿旁白凭据，人物说法请按报告登记`);
}
