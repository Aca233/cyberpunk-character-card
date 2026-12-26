import { stateOf } from "../domains";
import { effectiveTurns, type LogRecord } from "../kernel/turnlog";
import type { WorldState } from "../kernel/world";
import { CityStateSchema, listCityEvents } from "../systems/city";
import {
  EditMemoryActionSchema,
  type Importance,
  MemoryEditCommandSchema,
  MemoryStateSchema,
  memoryRecords,
  recapScenes,
} from "../systems/memory";
import { type Npc, NpcStateSchema, npcNamesOf, onStage } from "../systems/npc";
import { bondPerspectives } from "../systems/npc/memory";
import type { BondSource } from "../systems/npc/schema";
import { withSavedPlaces } from "../systems/world/places";
import { locationCatalog, WorldClockStateSchema } from "../systems/world/schema";
import { turnNarrativeFingerprint } from "./checkpoint";
import { memoryPeople } from "./memory-people";
import { presentNpcs } from "./offscreen";
import {
  anchorSourceLabel,
  memoryAnchorText,
  recentAnchorFirst,
  unresolvedMemoryAnchor,
} from "./scene-memory";
import type { Memory } from "./stages";

interface ReferenceHit {
  readonly term: string;
  readonly index: number;
}

/** 每个被点名的词至少留一处原文。按完整字符分摊上下文，重叠窗口只写一次。 */
function clipReferences(text: string, hits: readonly ReferenceHit[], max: number): string {
  const all = [...text];
  if (all.length <= max) return text;
  const unique = new Map<string, number>();
  for (const hit of hits) if (!unique.has(hit.term)) unique.set(hit.term, hit.index);
  const ordered = [...unique].sort((a, b) => a[1] - b[1]);
  // 相邻引用能放进一个窗口时不拆分，避免把原本可见的连续上下文挤掉。
  const first = ordered[0];
  if (!first) return oneLine(text, max);
  const last = ordered.reduce((end, [term, index]) => Math.max(end, index + term.length), 0);
  const left = [...text.slice(0, first[1])].length;
  const right = left + [...text.slice(first[1], last)].length;
  const span = max - 2;
  if (right - left <= span) {
    const start = Math.max(0, right - span, Math.min(left - 40, all.length - span));
    const end = start + span;
    return `${start > 0 ? "…" : ""}${all.slice(start, end).join("")}${end < all.length ? "…" : ""}`;
  }
  // 先预留完整引文及省略号；极端情况下交给整轮预算检查，不能把引文截成另一个代号。
  const reserved = ordered.reduce((n, [term]) => n + [...term].length + 1, 1);
  const context = Math.max(0, Math.floor((max - reserved) / ordered.length));
  const before = Math.min(40, Math.floor(context / 2));
  let offset = 0;
  let at = 0;
  let end = 0;
  let excerpt = "";
  for (const [term, index] of ordered) {
    // match.index 为 UTF-16 偏移，按源文顺序转换，避免在表情符号中间切开。
    at += [...text.slice(offset, index)].length;
    offset = index;
    const width = [...term].length + context;
    const start = Math.max(0, Math.min(at - before, all.length - width));
    const next = Math.min(all.length, start + width);
    if (next <= end) continue;
    if (start > end) excerpt += "…";
    excerpt += all.slice(Math.max(start, end), next).join("");
    end = next;
  }
  return end < all.length ? `${excerpt}…` : excerpt;
}

/**
 * 扩展层：热层以外的旧记忆，覆盖不够时按分数补几条。
 * 来源包括旧轮次、未在前情中展示的摘要、人物共同记忆、城里旧闻、锚点与待整理提要。
 */
export type MemoryKind = "turn" | "scene" | "bond" | "city" | "anchor" | "pending";

export interface MemoryEntry extends Memory {
  /** 稳定 id：turn:12、scene:3、bond:judy:<来源和文本指纹>、city:<事件 id> */
  readonly id: string;
  readonly kind: MemoryKind;
  /** 牵涉的有卡人物 id */
  readonly people: readonly string[];
  readonly place: string | null;
  /** 游戏时间（分钟）；旧轮次没记游戏时间，为 null */
  readonly at: number | null;
  readonly importance: Importance;
  readonly keywords: readonly string[];
  /** 旧轮次这一轮主要做了什么（world 指令的 activity） */
  readonly activity?: string | undefined;
  /** people 是主题；只有披露来源可标记知情者。 */
  readonly knownBy?: readonly string[];
  readonly sources?: readonly BondSource[];
}

/** 相关度检索的原文上限。精确引用可越过此界线。 */
export const MAX_TURN_POOL = 240;
const MEMORY_CHARS = 400;

const WORD = /[a-z0-9][a-z0-9_-]+/gi;

/** 普通金额、日期、英文虚词仍参与相关度计算，只保护完整代号和明确引用的短语。 */
function referenceMatcher(input: string) {
  const terms = new Set(
    [...input.matchAll(WORD)]
      .map((match) => match[0])
      .filter((term) => /[a-z]/i.test(term) && (/[0-9_-]/.test(term) || /^[A-Z]{3,}$/.test(term)))
      .map((term) => term.toLowerCase()),
  );
  const phrases = [...input.matchAll(/[「“《]([^」”》\n]{2,80})[」”》]/gu)]
    .map((match) => match[1] ?? "")
    .filter((phrase) => /[㐀-鿿\s]/u.test(phrase));
  if (/^[㐀-鿿]{3,24}$/u.test(input)) phrases.push(input);
  return (text: string) => {
    const hits: ReferenceHit[] = [];
    if (terms.size)
      for (const match of text.matchAll(WORD)) {
        const term = match[0].toLowerCase();
        if (terms.has(term)) hits.push({ term, index: match.index });
      }
    for (const term of phrases) {
      const index = text.indexOf(term);
      if (index >= 0) hits.push({ term, index });
    }
    return hits;
  };
}

export function memoryDocument(entry: MemoryEntry): string {
  return `${entry.title}\n${entry.text}`.slice(0, 600);
}

function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return [...flat].length > max ? `${[...flat].slice(0, max).join("")}…` : flat;
}

/** 一个人在正文里可能被叫的名字：全名、名字的每一段（朱迪·阿尔瓦雷兹 → 朱迪、阿尔瓦雷兹）、外号 */
export function namesOf(n: Npc): string[] {
  return npcNamesOf(n);
}

/** 正文里提到了哪些有卡人物 */
export function mentioned(text: string, npcs: readonly Npc[]): string[] {
  return [...memoryPeople(npcs)(text).named];
}

/** 只有原文完整落在窗口内的场次才算覆盖。 */
export function hotScenes(records: readonly LogRecord[], hot: number): Set<number> {
  const turns = effectiveTurns(records);
  const shown = new Set(
    (hot > 0 ? turns.slice(-hot) : [])
      .map((t) => t.scene)
      .filter((s): s is number => s !== undefined),
  );
  for (const turn of turns.slice(0, Math.max(0, turns.length - hot))) {
    if (turn.scene !== undefined) shown.delete(turn.scene);
  }
  return shown;
}

function worldMetaOf(commands: readonly unknown[]): {
  readonly activity?: string | undefined;
  readonly place: string | null;
  readonly at: number | null;
} {
  let activity: string | undefined;
  let place: string | null = null;
  let at: number | null = null;
  for (const c of commands) {
    if (typeof c !== "object" || c === null) continue;
    const command = c as {
      type?: unknown;
      target?: { kind?: unknown };
      set?: unknown;
    };
    // 直接世界指令与正文结算都是当前日志来源；后者的 set.time 已是绝对分钟。
    const fields =
      command.type === "world"
        ? c
        : command.type === "narrative.update" && command.target?.kind === "world"
          ? command.set
          : undefined;
    if (!fields || typeof fields !== "object") continue;
    const rec = fields as { activity?: unknown; location?: unknown; time?: unknown };
    if (typeof rec.activity === "string") activity = rec.activity;
    if (typeof rec.location === "string") place = rec.location;
    else if (
      typeof rec.location === "object" &&
      rec.location !== null &&
      typeof (rec.location as { name?: unknown }).name === "string"
    ) {
      place = (rec.location as { name: string }).name;
    }
    if (typeof rec.time === "number" && Number.isFinite(rec.time)) at = rec.time;
  }
  return { activity, place, at };
}

const BOND_CHANNEL = {
  onsite: "现场",
  message: "通信",
  phone: "私聊",
  experienced: "亲历",
  told: "转述，未核实",
  log: "记录",
  player: "玩家更正",
  card: "人物卡",
} as const;

const CITY_IMPORTANCE = { minor: "minor", normal: "normal", major: "key" } as const;

/** 只读过滤后的有效日志。规划补查允许定位长文深处的代号，不扩大常规外发池。 */
function turnCandidates(
  records: readonly LogRecord[],
  hot: number,
  input: string,
  peopleIn: ReturnType<typeof memoryPeople>,
  onlyMatches = false,
) {
  const out: MemoryEntry[] = [];
  const allTurns = effectiveTurns(records);
  const matches = referenceMatcher(input);
  const turns = allTurns.slice(0, Math.max(0, allTurns.length - hot));
  for (const [index, t] of turns.entries()) {
    const recent = index >= turns.length - MAX_TURN_POOL;
    const said =
      typeof t.input === "object" &&
      t.input &&
      "text" in t.input &&
      typeof t.input.text === "string"
        ? t.input.text
        : "";
    const inputHits = matches(said);
    const bodyHits = matches(t.text);
    if ((onlyMatches || !recent) && !inputHits.length && !bodyHits.length) continue;
    const meta = worldMetaOf(t.commands);
    const body = bodyHits.length
      ? clipReferences(t.text, bodyHits, MEMORY_CHARS)
      : oneLine(t.text, MEMORY_CHARS);
    const excerpt = inputHits.length ? clipReferences(said, inputHits, 180) : oneLine(said, 120);
    out.push({
      id: `turn:${t.seq}`,
      kind: "turn",
      title: `第 ${t.seq} 轮${t.title ? ` ${t.title}` : ""}：${oneLine(t.read ?? t.text, 24)}`,
      text: excerpt ? `玩家原话（意图或自述）：${excerpt}\n定稿：${body}` : body,
      people: [...peopleIn(t.text).named],
      place: meta.place,
      at: meta.at,
      importance: "normal",
      keywords: [...new Set([...inputHits, ...bodyHits].map((hit) => hit.term))],
      activity: meta.activity,
    });
  }

  return out;
}

export function plannerTurnMatches(
  world: WorldState,
  records: readonly LogRecord[],
  hot: number,
  input: string,
) {
  const npcs = Object.values(NpcStateSchema.parse(stateOf(world, "npc")).npcs);
  return turnCandidates(memoryRecords(world, records), hot, input, memoryPeople(npcs), true);
}

/** 扩展层的候选池：热层（最近 hot 轮原文、【前情】、在场人物卡、进行中的城里的动静）已经有的不算 */
export function memoryPool(
  world: WorldState,
  records: readonly LogRecord[],
  hot: number,
  recapTokens?: number,
  input = "",
  covered: ReadonlySet<string> = new Set(),
  reportMissing?: (scene: number) => void,
  bondAudience?: ReadonlySet<string>,
): MemoryEntry[] {
  records = memoryRecords(world, records);
  const npcs = Object.values(NpcStateSchema.parse(stateOf(world, "npc")).npcs);
  const shown = hotScenes(records, hot);
  const out: MemoryEntry[] = [];
  const peopleIn = memoryPeople(npcs);

  out.push(...turnCandidates(records, hot, input, peopleIn));

  // 【前情】没带的场景摘要
  const memory = MemoryStateSchema.parse(stateOf(world, "memory") ?? {});
  const clock = WorldClockStateSchema.parse(stateOf(world, "world"));
  const pending = new Map(Object.values(memory.pending).map((entry) => [entry.scene, entry]));
  if (memory.active && memory.active.scene !== clock.scene)
    pending.set(memory.active.scene, memory.active);
  for (const entry of pending.values()) {
    if (covered.has(`pending:${entry.scene}`)) continue;
    out.push({
      id: `pending:${entry.scene}`,
      kind: "pending",
      title: `第 ${entry.scene + 1} 场待整理提要（非完整摘要）`,
      text: entry.text,
      people: [...peopleIn(entry.text).named],
      place: entry.place,
      at: entry.at,
      importance: "key",
      keywords: [],
    });
  }
  // 锚点不随滚动提要覆盖或收场消失；未兑现事项保留状态后独立参与检索。
  for (const anchor of Object.values(memory.anchors).sort(recentAnchorFirst)) {
    if (covered.has(`anchor:${anchor.id}`)) continue;
    out.push({
      id: `anchor:${anchor.id}`,
      kind: "anchor",
      title: `记忆锚点 ${anchor.id}：${anchorSourceLabel(anchor)}`,
      text: memoryAnchorText(anchor),
      people: anchor.people,
      place: anchor.place,
      at: anchor.resolution?.at ?? anchor.at,
      importance: unresolvedMemoryAnchor(anchor) ? "key" : "normal",
      keywords: anchor.keywords,
    });
  }
  const recapped = new Set(recapScenes(memory, shown, recapTokens, covered).map((s) => s.scene));
  for (const s of memory.scenes) {
    const corrected = memory.corrections[String(s.scene)]?.action === "edit";
    if (
      covered.has(`scene:${s.scene}`) ||
      (!corrected && shown.has(s.scene)) ||
      recapped.has(s.scene)
    )
      continue;
    out.push({
      id: `scene:${s.scene}`,
      kind: "scene",
      title: corrected
        ? `玩家已纠正第 ${s.scene + 1} 场`
        : `第 ${s.scene + 1} 场「${s.title}」${s.edited ? "（玩家修订）" : ""}`,
      text: s.text,
      people: corrected ? [...peopleIn(s.text).named] : s.people,
      place: s.place,
      at: s.at,
      importance: s.importance,
      keywords: corrected ? s.keywords.filter((word) => s.text.includes(word)) : s.keywords,
    });
  }

  // 已被旧版滚动窗口淘汰的更正，从对应有效操作恢复。删除和被撤回的编辑永不复活。
  const available = new Set(memory.scenes.map((scene) => scene.scene));
  const missing = new Set(
    Object.entries(memory.corrections)
      .filter(([id, c]) => c.action === "edit" && !available.has(Number(id)))
      .map(([id]) => Number(id)),
  );
  if (missing.size) {
    for (let i = records.length - 1; i >= 0 && missing.size; i--) {
      const action = records[i];
      if (action?.kind !== "action") continue;
      const raw = EditMemoryActionSchema.safeParse(action.action);
      const fallback =
        raw.success && raw.data.what === "scene" ? [{ ...raw.data, type: "memory.edit" }] : [];
      for (const cmd of [...action.commands, ...fallback]) {
        const edit = MemoryEditCommandSchema.safeParse(cmd);
        if (!edit.success || !missing.has(edit.data.scene)) continue;
        const { scene, text, before } = edit.data;
        const correction = memory.corrections[String(scene)];
        if (
          !correction ||
          action.seq !== correction.through + 1 ||
          edit.data.action !== "edit" ||
          !text ||
          text === before
        )
          continue;
        out.push({
          id: `scene:${scene}`,
          kind: "scene",
          title: `玩家已纠正第 ${scene + 1} 场`,
          text,
          people: [...peopleIn(text).named],
          place: null,
          at: correction.at,
          importance: "key",
          keywords: [],
        });
        missing.delete(scene);
      }
    }
    for (const scene of missing) reportMissing?.(scene);
  }

  // 与人物提示词使用同一在场判定；完整在场卡已包含全部共同记忆。
  const stage = { location: clock.location, sceneStartedAt: clock.sceneStartedAt };
  const { named, ambiguous } = peopleIn(input);
  const audience = bondAudience ?? (ambiguous || named.size ? named : undefined);
  const explicit = referenceMatcher(input);
  for (const n of npcs) {
    if (onStage(n, stage)) continue;
    for (const { text, sources, knownBy, at } of bondPerspectives(
      n,
      world.time,
      memory.corrections,
      audience,
    )) {
      // 无明确交谈对象时，只有玩家自己引用的私信才可作为检索文档；规划词不能代为授权。
      if (
        !audience &&
        sources.every((s) => s.kind === "phone" || s.kind === "message") &&
        !explicit(text).length
      )
        continue;
      const channels = [...new Set(sources.map((s) => BOND_CHANNEL[s.kind]))].join("、");
      out.push({
        id: `bond:${n.id}:${turnNarrativeFingerprint(JSON.stringify([sources, text]))}`,
        kind: "bond",
        title: `玩家与${n.name}（${n.id}）的共同记忆〔${channels}；不推定旁人知情〕：${oneLine(text, 20)}`,
        text: oneLine(text, MEMORY_CHARS),
        people: [n.id],
        sources,
        knownBy,
        place: null,
        at,
        importance: "normal",
        keywords: [],
      });
    }
  }

  // 已经结束的城里的动静；进行中的在热层
  for (const e of listCityEvents(CityStateSchema.parse(stateOf(world, "city") ?? {}))) {
    if (e.status !== "over") continue;
    out.push({
      id: `city:${e.id}`,
      kind: "city",
      title: `城里：${e.title}`,
      text: `${e.district ? `${e.district}：` : ""}${e.body}（已经过去了）`,
      people: [...peopleIn(e.body).named],
      place: null,
      at: e.updatedAt,
      importance: CITY_IMPORTANCE[e.weight],
      keywords: [e.title, ...(e.district ? [e.district] : [])],
    });
  }
  return out;
}

/** 这一轮拿来检索的文字：input 是玩家输入加判断的理解，context 是最近两轮正文 */
export interface MemoryQuery {
  readonly input: string;
  readonly context: string;
  /** 可选向量余弦相似度（按记忆条 id 索引，范围 0–1）；未配 embedding 时为空 */
  readonly vectorScores?: ReadonlyMap<string, number> | undefined;
  /** 可选语义重排相关度（按记忆条 id 索引，范围 0–1）；未配 reranker 时为空 */
  readonly rerankScores?: ReadonlyMap<string, number> | undefined;
}

type Intent = "ask" | "trade" | "fight";
const INTENTS: readonly (readonly [Intent, RegExp])[] = [
  ["ask", /打听|问问|听说|消息|传闻|知道.{0,8}吗|怎么样了/],
  ["trade", /买|卖|价钱|多少钱|欧元|交易|讲价/],
  ["fight", /开枪|开火|动手|揍|杀|干掉|打起来|拔枪/],
];
const DAY_WORDS: readonly (readonly [RegExp, number])[] = [
  [/前天/, 2],
  [/昨天|昨晚|昨夜/, 1],
  [/今天|今晚|刚才/, 0],
];

/** 各路的分值；向量相似度与语义重排仅在对应模型配置并成功计算时计入 */
const WEIGHT = {
  rerank: 0.6,
  vector: 0.45,
  input: 0.4,
  context: 0.2,
  time: 0.3,
  keyword: 0.5,
  intent: 0.15,
} as const;

/** 计算两个向量的余弦相似度，归一化到 [0, 1] */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  if (denom <= 0) return 0;
  return Math.max(0, Math.min(1, dot / denom));
}
export const IMPORTANCE_WEIGHT: Readonly<Record<Importance, number>> = {
  minor: 0.6,
  normal: 1,
  key: 1.5,
};
/** 输入里直接点了这个人的名字或 id */
export const EXACT_BONUS = 0.35;

const HAN = /[㐀-鿿]/;
const COMMON = new Set([
  ..."的了是在你我他她它们这那一不有和就也都着把被给说到上下来去个么什没吗呢吧啊又还很要想",
]);

/** 汉字两字组 + 英文/数字专有名词（如 Arasaka / NCPD / MaxTac / ICE / BD） */
function grams(text: string): Set<string> {
  const chars = [...text];
  const out = new Set<string>();
  for (let i = 0; i + 2 <= chars.length; i += 1) {
    const a = chars[i] as string;
    const b = chars[i + 1] as string;
    if (!HAN.test(a) || !HAN.test(b) || (COMMON.has(a) && COMMON.has(b))) continue;
    out.add(a + b);
  }
  for (const match of text.matchAll(/[a-z0-9][a-z0-9_-]{1,}/gi)) {
    out.add(match[0].toLowerCase());
  }
  return out;
}

/** 小型本地同义词表只参与软排序。不是人物别名、引文、状态判断或结算依据。 */
const CONCEPTS = [
  /医务室|诊所|医务站|医疗站/u,
  /储物柜|寄存柜|存包柜/u,
  /订金|定金|预付款/u,
  /接头|碰头|会合/u,
  /作废|取消|撤销/u,
  /交货|交付|交接/u,
  /失踪|失联|下落不明/u,
  /同伴|搭档|队友/u,
  /尾款|余款|剩款/u,
  /结清|付清|还清/u,
  /暗号|口令|通行码/u,
  /租金|房租/u,
  /回款|报酬|酬金/u,
  /丧命|身亡|遇害|死讯|死亡/u,
  /欠款|欠债|欠账/u,
  /门卡|门禁卡|通行卡/u,
  /保证金|押金/u,
  /窃听|监听/u,
];

function overlap(query: ReadonlySet<string>, text: string): number {
  if (query.size === 0) return 0;
  const lower = text.toLowerCase();
  let hits = 0;
  const terms = new Set(lower.match(WORD) ?? []);
  for (const g of query) if (HAN.test(g) ? lower.includes(g) : terms.has(g)) hits += 1;
  return hits / query.size;
}

function intentMatches(intent: Intent, e: MemoryEntry): boolean {
  if (intent === "ask") return e.kind !== "turn";
  if (intent === "trade") return /欧元|买|卖|价/.test(e.text);
  return e.activity === "combat" || /枪|子弹|血|刀/.test(e.text);
}

export interface ScoredMemory {
  readonly entry: MemoryEntry;
  readonly score: number;
  /** 各路得分，给上下文查看器看 */
  readonly parts: string;
  readonly exact: boolean;
  readonly references: readonly string[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** 五路相加再乘重要度，输入里点名的再加 EXACT_BONUS；分数从高到低 */
export function scoreMemories(
  pool: readonly MemoryEntry[],
  world: WorldState,
  query: MemoryQuery,
): ScoredMemory[] {
  const npcs = Object.values(NpcStateSchema.parse(stateOf(world, "npc")).npcs);
  const identify = memoryPeople(npcs);
  const { named } = identify(query.input);
  const around = new Set([...identify(query.context).named, ...presentNpcs(world, world).keys()]);
  const intent = INTENTS.find(([, re]) => re.test(query.input))?.[0];
  const back = DAY_WORDS.find(([re]) => re.test(query.input))?.[1];
  const day = back === undefined ? undefined : Math.floor(world.time / 1440) - back;
  const q = grams(query.input);
  const terms = new Set(query.input.toLowerCase().match(WORD) ?? []);
  const matches = referenceMatcher(query.input);
  const concepts = CONCEPTS.filter((term) => term.test(query.input));
  return pool
    .map((entry) => {
      const sim = query.vectorScores?.get(entry.id) ?? 0;
      const vector = WEIGHT.vector * Math.max(0, Math.min(1, sim));
      const rel = query.rerankScores?.get(entry.id) ?? 0;
      const rerank = WEIGHT.rerank * Math.max(0, Math.min(1, rel));
      const person = entry.people.some((p) => named.has(p))
        ? WEIGHT.input
        : entry.people.some((p) => around.has(p))
          ? WEIGHT.context
          : 0;
      const time =
        day !== undefined && entry.at !== null && Math.floor(entry.at / 1440) === day
          ? WEIGHT.time
          : 0;
      const references = [
        ...new Set(matches(`${entry.title}\n${entry.text}`).map((hit) => hit.term)),
      ];
      const reference = references.length > 0;
      const kw =
        entry.keywords.length > 0
          ? entry.keywords.filter((k) =>
              /^[a-z0-9_-]+$/i.test(k) ? terms.has(k.toLowerCase()) : query.input.includes(k),
            ).length / entry.keywords.length
          : 0;
      const document = `${entry.title}\n${entry.text}`;
      const related = concepts.length
        ? concepts.filter((term) => term.test(document)).length / concepts.length
        : 0;
      const keyword = WEIGHT.keyword * Math.max(kw, overlap(q, document), 0.72 * related);
      const bias = intent !== undefined && intentMatches(intent, entry) ? WEIGHT.intent : 0;
      const exact = entry.people.some((p) => named.has(p)) ? EXACT_BONUS : 0;
      const times = IMPORTANCE_WEIGHT[entry.importance];
      const score =
        (rerank + vector + person + time + keyword + bias) * times + exact + (reference ? 1 : 0);
      const parts = `${rerank > 0 ? `重排 ${r2(rerank)}、` : ""}${vector > 0 ? `向量 ${r2(vector)}、` : ""}人物 ${r2(person)}、时间 ${r2(time)}、关键词 ${r2(keyword)}${related ? `（同义组 ${r2(related)}）` : ""}、意图 ${r2(bias)}，×${times}${exact > 0 ? `，点名 +${EXACT_BONUS}` : ""}`;
      return {
        entry,
        score: r2(score),
        parts: reference ? `精确引用、${parts}` : parts,
        exact: reference,
        references,
      };
    })
    .sort((a, b) => Number(b.exact) - Number(a.exact) || b.score - a.score);
}

/** 扩展层每轮按分数补几条、够多少分才补、热层里相关的不到几条算覆盖不够；查看器列前几名 */
export const EXPAND_TOP = 3;
export const MIN_SCORE = 0.35;
export const COVERAGE_MIN = 5;
const TOP_SHOWN = 8;

export interface Expansion {
  /** 为什么要补（覆盖不够的原因）；为空时没检索 */
  readonly triggers: readonly string[];
  /** 补进来的条目，不含直接召回的 */
  readonly picked: readonly MemoryEntry[];
  /** 分数前几名，给上下文查看器看 */
  readonly top: readonly {
    readonly id: string;
    readonly title: string;
    readonly score: number;
    readonly parts: string;
  }[];
  /** 检索落空时每次退回的原因 */
  readonly fallback: readonly string[];
}

/**
 * 扩展层：覆盖不够时（已有直接召回结果、输入提到热层里没有的人或地点、热层里相关的不到 COVERAGE_MIN 条）
 * 按分数补前 EXPAND_TOP 条；已召回的不重复；什么都没够分时依次退回同地点的场景摘要、同城区的城里的动静、只用热层
 */
export function expandMemories(
  pool: readonly MemoryEntry[],
  world: WorldState,
  records: readonly LogRecord[],
  hot: number,
  query: MemoryQuery,
  recalled: readonly Memory[],
  data: Readonly<Record<string, unknown>>,
  scored: readonly ScoredMemory[] = scoreMemories(pool, world, query),
): Expansion {
  const npcs = Object.values(NpcStateSchema.parse(stateOf(world, "npc")).npcs);
  const present = presentNpcs(world, world);
  const clock = WorldClockStateSchema.parse(stateOf(world, "world"));
  // 存档记下的地点并进地点表，输入提到这些地方也算"别的地点"
  const places = locationCatalog(withSavedPlaces(data, world));
  const triggers: string[] = [];
  if (recalled.length > 0) triggers.push(`召回 ${recalled.length} 条相关记忆`);
  const named = mentioned(query.input, npcs);
  const absent = npcs.filter((n) => named.includes(n.id) && !present.has(n.id));
  if (absent.length > 0)
    triggers.push(`输入提到不在场的人：${absent.map((n) => n.name).join("、")}`);
  const elsewhere = [...places.values()].filter(
    (p) => p.id !== clock.location && query.input.includes(p.name),
  );
  if (elsewhere.length > 0) {
    triggers.push(`输入提到别的地点：${elsewhere.map((p) => p.name).join("、")}`);
  }
  const q = grams(query.input);
  const window = hot > 0 ? effectiveTurns(records).slice(-hot) : [];
  const relevant =
    window.filter((t) => overlap(q, t.text) >= 0.2).length +
    named.filter((id) => present.has(id)).length;
  if (relevant < COVERAGE_MIN) triggers.push(`热层里相关的只有 ${relevant} 条`);
  if (triggers.length === 0) return { triggers, picked: [], top: [], fallback: [] };

  const taken = new Set(recalled.map((m) => m.id ?? m.title));
  const picked = scored
    .filter((s) => s.score >= MIN_SCORE && !taken.has(s.entry.id) && !taken.has(s.entry.title))
    .slice(0, EXPAND_TOP)
    .map((s) => s.entry);
  const fallback: string[] = [];
  if (picked.length === 0 && recalled.length === 0) {
    fallback.push(`检索没有到 ${MIN_SCORE} 分的条目`);
    const here = clock.location;
    const same = pool.filter((e) => e.kind === "scene" && here !== null && e.place === here).at(-1);
    const district = here === null ? undefined : places.get(here)?.district;
    const near =
      district === undefined
        ? undefined
        : pool.filter((e) => e.kind === "city" && e.keywords.includes(district)).at(-1);
    if (same) {
      picked.push(same);
      fallback.push("退回同地点的场景摘要");
    } else if (near) {
      fallback.push("没有同地点的场景摘要");
      picked.push(near);
      fallback.push("退回同城区的城里的动静");
    } else {
      fallback.push("没有同地点的场景摘要，也没有同城区的城里的动静，只用热层");
    }
  }
  return {
    triggers,
    picked,
    top: scored
      .slice(0, TOP_SHOWN)
      .map((s) => ({ id: s.entry.id, title: s.entry.title, score: s.score, parts: s.parts })),
    fallback,
  };
}
