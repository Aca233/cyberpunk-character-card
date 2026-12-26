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

// 只对具体结果的高影响记忆做保守的出处检查，不从关键词推导或执行任何领域变化。
const deathResult =
  /死讯|死亡(?!率|风险)|死了(?!心)|已死|身亡|去世|遇害|丧命|遗体|尸体|遇难|毙命|杀死|击毙/u;
const outcomeKinds = [
  deathResult,
  /骨折|骨裂|断裂|断肢|重伤|受伤|伤口|负伤|中弹|流血|骨头.{0,6}断/u,
  /支付|付款|付了|付清|扣款|转账|转给|到账|收款|扣除|结账|划走/u,
  /拿到|获得|收到|收下|接过|拿走|得到|递给|交给|揣进|捡起|交付|到手|塞进/u,
];

/** 核验引文所在句，避免只截取“如果 X”里的 X。无关句不影响另一个有独立凭据的事件。 */
function resultSentences(source: string, quote: string) {
  const split = /[。！？!?；;\n]+/u;
  const parts = quote.split(split).filter((line) => normalizeEvidenceText(line).length >= 2);
  // 多句引文也需逐句找到结果，不能把附带的真句当作条件句的证明。
  const sentences = source.split(split);
  const matches = parts.map((part) =>
    sentences.filter(
      (sentence) =>
        evidenceMatches(sentence, part) &&
        !/(?:如果|假如|假设|要是|倘若|据说|听说|传闻|谣传|声称|猜测|尚未证实|未获证实)/u.test(
          sentence,
        ),
    ),
  );
  return matches.some((group) => !group.length) ? [] : matches.flat();
}

export function hasDeathDisclosure(
  source: string,
  quotes: readonly string[],
  npc: { name: string; alias?: string | undefined },
) {
  return quotes.some((quote) =>
    resultSentences(source, quote).some((sentence) => {
      const names = [npc.name, npc.alias].filter((s): s is string => !!s);
      return (
        names.some((name) => sentence.includes(name)) &&
        deathResult.test(quote) &&
        deathResult.test(sentence) &&
        !/(?:隐瞒|封锁消息|没有告诉|并不知|未被告知|并未|并没有|没死|否认)/u.test(sentence)
      );
    }),
  );
}

/** 已确认的结果须在当前旁白有相应凭据；报告与计划不升级为事实。 */
export function verifyFactEvidence(
  id: string,
  quote: string,
  source: string,
  confirmed: boolean,
  claim: string,
  resolving = false,
) {
  if (!evidenceMatches(source, quote))
    throw new NarrativeChangeConflictError(`事实 ${id} 的引文不在本轮指定来源中`);
  if (!confirmed) return;
  const blocks = parseSpeechBlocks(source).filter(
    (b) => b.kind === "narration" && evidenceMatches(b.text, quote),
  );
  if (!blocks.length)
    throw new NarrativeChangeConflictError(`事实 ${id} 缺少定稿旁白凭据，人物说法请按报告登记`);
  const kinds = outcomeKinds.filter((kind) => kind.test(claim));
  if (!resolving && !kinds.length) return;
  const passages = blocks.flatMap((block) => resultSentences(block.text, quote));
  if (!passages.length || (!resolving && kinds.some((kind) => !kind.test(quote))))
    throw new NarrativeChangeConflictError(
      `事实 ${id} 缺少对应的明确正文结果，请给出完整原句，传闻或假设按报告登记`,
    );
}
