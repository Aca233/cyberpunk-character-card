import { playerPersonCandidate } from "../shared/entity-ref";
import { evidenceMatches, normalizeEvidenceText } from "../shared/evidence";
import { NarrativeChangeConflictError, type NarrativeDraft } from "./narrative-draft";
import { parseSpeechBlocks } from "./speech";

const SENTENCE_UNREAL_FRAME =
  /\?|如果|假如|假设|要是|一旦|除非|万一|倘若|回忆|回想|梦见|梦里|幻觉|听说|据说|谣言|传闻|转述|声称|谎称|据称|宣称|听人说|听闻|称你|说你|据报道|据传|预言/u;
const CLAUSE_UNREAL_CONTEXT =
  /模拟|录像|回放|想起|忆起|以为|误以为|想象|诊断(?:为|书|显示)|昨[天晚]|那一年/u;

/** 提取旁白中不含台词的原始句段；保留句界供结果核验与地点抵达核验按需过滤。 */
function narrationRawSentences(text: string): string[] {
  const narration = parseSpeechBlocks(text)
    .filter((block) => block.kind === "narration")
    .map((block) => block.text)
    .join("\n")
    .normalize("NFKC")
    .replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"/gu, "\n")
    .replace(/(?<=\d),(?=\d{3}(?!\d))/g, "");
  return narration.split(/[。!;\n]+/u);
}

/** 提取旁白中不含台词、疑问、假设、回忆与转述的句子。 */
function narrationSentences(text: string): string[][] {
  return narrationRawSentences(text).flatMap((sentence) => {
    if (SENTENCE_UNREAL_FRAME.test(sentence) || CLAUSE_UNREAL_CONTEXT.test(sentence)) return [];
    const clauses = sentence
      .split(/[,、]/u)
      .map((s) => s.trim())
      .filter(Boolean);
    return clauses.length ? [clauses] : [];
  });
}

/** 只从旁白中找已发生的硬结果。台词、传闻、意图及假设不能证明成交或死亡。 */
export function resultClauses(text: string): string[] {
  return narrationSentences(text).flatMap((clauses) =>
    clauses.filter(
      (clause) =>
        !/没(?:有|能|来得及)?|并未|尚未|未曾|未能|不曾|不能|不会|不是|本想|将要|还要|应该|只要|才会|本可以|想买|若你|(?:你|玩家)(?:得|要|想|会|能|可以|愿意|决定)(?:先|再|去)?(?:付|转|交|花|收|买|拿|接|把|将|到|走)|不要|别让|差一点|差点|险些|几乎|打算|想要|需要|正要|准备|计划|尝试|试图|即将|可能|也许|本来|本该|将会|失败|拒绝|取消|(?:说|问|喊|告诉你|提示)[:：]/u.test(
          clause,
        ),
    ),
  );
}

/** 仅用于地点抵达核验：保留修饰名词的“没锁/没有客人/没什么”及同句后续背景描写（如屏幕上的拳赛录像），仍严格剔除动作否定与未发生意图。 */
export function travelSentences(text: string): string[][] {
  const negatedOrPending =
    /没(?:真的?|再|再一次|再也|怎么|实际)?(?:有(?:真的?|再|实际)?(?:去|到|走|进|回|抵|赶|来|跨|迈|踏|下|推|拐|绕|折|跑|冲|溜|潜|摸|闪|闯|钻|驶|坐|停|搬|落|站|上(?:到|了|楼|去|来|车|台|船|岸|山)|穿|步|躺|在)|能|来得及|敢|法|必要|找|看|去|到|走|进|回|抵|赶|来|跨|迈|踏|下|推|拐|绕|折|跑|冲|溜|潜|摸|闪|闯|钻|驶|坐|停|搬|落|站|上(?:到|了|楼|去|来|车|台|船|岸|山)|穿|步|躺)|并未|尚未|未曾|未能|不曾|不能|不会|不是|不想|不愿|不打算|本想|将要|还要|应该|只要|才会|本可以|若你|(?:你|玩家)(?:得|要|想|会|能|可以|愿意|决定)(?:先|再|去)?(?:付|转|交|花|收|买|拿|接|把|将|到|走|去|进|回)|不要|别让|差一点|差点|险些|几乎|打算|想要|需要|正要|准备|计划|尝试|试图|即将|可能|也许|本来|本该|将会|失败|拒绝|取消|(?:说|问|喊|告诉你|提示)[:：]/u;
  return narrationRawSentences(text).flatMap((sentence) => {
    if (SENTENCE_UNREAL_FRAME.test(sentence)) return [];
    const clauses = sentence
      .split(/[,、]/u)
      .map((s) => s.trim())
      .filter(
        (clause) =>
          Boolean(clause) && !CLAUSE_UNREAL_CONTEXT.test(clause) && !negatedOrPending.test(clause),
      );
    return clauses.length ? [clauses] : [];
  });
}

/** 核实原句，而非在模型截出的子串上判断肯否（“并没有死亡”也含“死亡”）。 */
function affirmsDeath(clause: string, name: string): boolean {
  if (
    !name ||
    /未|不(?!治)|假死|装死|诈死|会死|怕死|要死|死了心|死了也|死亡的|死亡率|死亡线|死亡通知|死了似的|死了一样|死了吗|死了吧/u.test(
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
      if (d.original("health").condition === "dead") continue;
      requireDeathEvidence(d, playerPersonCandidate(d.original("character")), evidence, true);
    } else if (target.kind === "npc") {
      const npc = d.person(target.id);
      if (d.original("npc").npcs[npc.id]?.alive === false) continue;
      requireDeathEvidence(d, npc, evidence);
    }
  }
}

/** 战斗联动已经完成，再反查明确的死亡结果；不凭代词猜人，也不把旧死亡再记一次。 */
export function verifyDeathCoverage(d: NarrativeDraft, clauses: string[]) {
  if (
    !clauses.some((line) => /死|身亡|毙|丧命|断了气|最后一口气|停止了?呼吸|射杀|处决/u.test(line))
  )
    return;
  const player = playerPersonCandidate(d.original("character"));
  if (
    d.current("health").condition !== "dead" &&
    clauses.some((line) =>
      ["你", "玩家", "主角", player.name, player.alias].some(
        (name) => name && affirmsDeath(line, name),
      ),
    )
  )
    throw new NarrativeChangeConflictError("定稿明确玩家死亡，未同步对应生死状态");
  for (const person of Object.values(d.current("npc").npcs)) {
    if (!person.alive) continue;
    if (
      clauses.some((line) =>
        [person.name, person.alias].some((name) => name && affirmsDeath(line, name)),
      )
    )
      throw new NarrativeChangeConflictError(`定稿明确${person.name}死亡，未同步对应人物生死状态`);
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

const digits = "零一二三四五六七八九";
const units: Record<string, number> = { 十: 10, 百: 100, 千: 1000, 万: 10000 };
export function amountOf(raw: string): number {
  if (/^\d+$/.test(raw)) return Number(raw);
  let high = 0,
    subtotal = 0,
    digit = 0;
  for (const ch of raw.replaceAll("两", "二")) {
    const unit = units[ch];
    if (!unit) digit = digit * 10 + digits.indexOf(ch);
    else if (unit === 10000) {
      high = (subtotal + digit) * unit;
      subtotal = digit = 0;
    } else {
      subtotal += (digit || 1) * unit;
      digit = 0;
    }
  }
  return high + subtotal + digit;
}

export const currency =
  /(?:€\$?|\$)\s*(\d+)|(\d+|[零一二两三四五六七八九十百千万]+)\s*(?:欧元|欧币|块钱?|欧|€\$?|Eddies)/iu;
