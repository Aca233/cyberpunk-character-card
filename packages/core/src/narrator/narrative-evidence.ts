import { playerPersonCandidate } from "../shared/entity-ref";
import { evidenceMatches, normalizeEvidenceText } from "../shared/evidence";
import { NarrativeChangeConflictError, type NarrativeDraft } from "./narrative-draft";
import { parseSpeechBlocks } from "./speech";

/** 只从旁白中找已发生的硬结果。台词、传闻、意图及假设不能证明成交或死亡。 */
export function resultClauses(text: string): string[] {
  const narration = parseSpeechBlocks(text)
    .filter((block) => block.kind === "narration")
    .map((block) => block.text)
    .join("\n")
    .normalize("NFKC")
    .replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"/gu, "\n")
    .replace(/(?<=\d),(?=\d{3}(?!\d))/g, "");
  return narration.split(/[。!;\n]+/u).flatMap((sentence) => {
    if (
      /\?|如果|假如|假设|要是|一旦|除非|万一|倘若|回忆|回想|忆起|想起|梦见|梦里|幻觉|模拟|录像|回放|听说|据说|谣言|传闻|声称|谎称|以为|误以为|想象|预言|昨[天晚]|那一年/u.test(
        sentence,
      )
    )
      return [];
    return sentence
      .split(/[,、]/u)
      .map((s) => s.trim())
      .filter(
        (clause) =>
          clause &&
          !/没(?:有|能|来得及)?|并未|尚未|未曾|未能|不曾|不能|不会|不是|不要|别让|差一点|差点|险些|几乎|打算|想要|需要|正要|准备|计划|尝试|试图|即将|可能|也许|本来|本该|将会|失败|拒绝|取消|(?:说|问|喊|告诉你|提示)[:：]/u.test(
            clause,
          ),
      );
  });
}

/** 核实原句，而非在模型截出的子串上判断肯否（“并没有死亡”也含“死亡”）。 */
function affirmsDeath(clause: string, name: string): boolean {
  if (
    !name ||
    /未|不|假死|装死|诈死|会死|怕死|要死|死了心|死了也|死亡的|死亡率|死亡线|死亡通知|死了似的|死了一样|死了吗|死了吧/u.test(
      clause,
    )
  )
    return false;
  const at = clause.indexOf(name);
  if (at < 0) return false;
  const before = clause.slice(0, at);
  const after = clause.slice(at + name.length).trimStart();
  return (
    /^(?:已(?:经)?|当场|最终|就此|就这样|被(?:当场)?(?:确认|宣告)|确认|中弹|中枪|因失血过多|失血过多|伤重|抢救无效|重伤|不治)*(?:死亡|身亡|死去|死了|毙命|丧命|断了气|咽下了?最后一口气|停止了?呼吸|被.{0,12}?(?:击毙|杀死|打死|射杀|处决))/u.test(
      after,
    ) ||
    (/(?:击毙|杀死|打死|射杀|处决)了?$/u.test(before) && !after.startsWith("的"))
  );
}

/** 同一对手可经战斗记录联动人物生死，必须在联动前以真实对象而非模型自拟的称呼核对。 */
export function requireDeathEvidence(
  d: NarrativeDraft,
  subject: { name?: string | null | undefined; alias?: string | null | undefined },
  evidence: readonly string[] | undefined,
  player = false,
) {
  const names = [subject.name, subject.alias, ...(player ? ["你", "玩家", "主角"] : [])];
  const narrative = d.narrative ?? "";
  const clauses = resultClauses(narrative);
  if (
    !evidence?.length ||
    evidence.some((quote) => !evidenceMatches(narrative, quote)) ||
    !clauses.some((clause) =>
      names.some(
        (name) =>
          name &&
          affirmsDeath(clause, name) &&
          evidence.some(
            (quote) =>
              evidenceMatches(quote, clause) ||
              (evidenceMatches(clause, quote) && affirmsDeath(quote, name)),
          ),
      ),
    )
  ) {
    throw new NarrativeChangeConflictError(
      `${player ? "玩家" : subject.name}死亡缺少定稿中明确、同一主体的死亡原句`,
    );
  }
}

export function verifyDeaths(d: NarrativeDraft) {
  for (const { target, set, evidence } of d.changes.updates) {
    if (
      !set ||
      !(("condition" in set && set.condition === "dead") || ("alive" in set && set.alive === false))
    )
      continue;
    if (target.kind === "health") {
      requireDeathEvidence(d, playerPersonCandidate(d.original("character")), evidence, true);
    } else if (target.kind === "npc") {
      requireDeathEvidence(d, d.person(target.id), evidence);
    }
  }
}

/** 引文必须来自指定来源；事实/核销另须与原句有实质重合，不能借一段无关真引文写入伪事实。 */
export function verifyFactEvidence(
  id: string,
  text: string,
  quote: string,
  source: string,
  confirmed: boolean,
) {
  if (!evidenceMatches(source, quote))
    throw new NarrativeChangeConflictError(`事实 ${id} 的引文不在本轮指定来源中`);
  if (!confirmed) return;
  const claim = normalizeEvidenceText(text);
  const cited = normalizeEvidenceText(quote);
  const overlap = Array.from({ length: cited.length - 1 }, (_, i) => cited.slice(i, i + 2)).some(
    (part) => claim.includes(part) && !/^[你我他她它已的了是这那在就们]+$/u.test(part),
  );
  if (
    !overlap ||
    !resultClauses(source).some(
      (clause) => evidenceMatches(clause, quote) || evidenceMatches(quote, clause),
    )
  ) {
    throw new NarrativeChangeConflictError(
      `事实 ${id} 缺少可核实的正文结果，转述或意图不能当作已发生事实`,
    );
  }
}
