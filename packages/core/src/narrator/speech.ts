import { type PersonRefCandidate, resolvePersonRef } from "../shared/entity-ref";

/** 说话标记：叙事模型在正文里显式标出「谁在说话、怎么说的」，界面据此把说话内容渲染成带人物头像的卡片。
 *
 * 语法是成对的，写作 `⟦说话人|渠道⟧说的话⟧`：
 *   - 说话人：NPC 填人物 id，玩家填 `player`；没有人物卡的说话人（广播、扩音器、路人）直接写称呼。
 *   - 渠道：`现场`（默认）｜`电话`｜`消息`。
 *   - 闭合：说话内容结束处写 `⟧`（与开头共用一个生僻字符）。
 *
 * 为什么用 U+27E6/U+27E7 而不是尖括号或书名号：
 *   - `sanitizePresetNarrative`（preset.ts）会剥掉 `<!--`、`<talk>`、`<content>` 等标签；
 *   - `StateSplitter`（block.ts）会扣掉 `<state>` 之后的正文；
 *   - `ThoughtStreamSplitter`（thought.ts）会吃掉 `<think>` 系列；
 *   - `evidenceMatches`（shared/evidence.ts）归一化时去掉全部标点与符号，引文核验不受标记影响。
 * 标记留在存档的 `text` 里，不进 schema，因此旧存档天然没有标记、照常显示。
 */

/** 开标记：⟦说话人|渠道⟧ */
export const SPEECH_OPEN = "⟦";
/** 闭标记：⟧（开标记的头部结束与整段说话的结束共用） */
export const SPEECH_CLOSE = "⟧";

/** 玩家角色在标记里的固定 id；与 image-context.ts 里写入的 `id: "player"` 一致 */
export const PLAYER_SPEAKER_ID = "player";

/** 说话渠道：现场当面说、全息电话里说、消息里写 */
export type SpeechChannel = "现场" | "电话" | "消息";

const CHANNELS: readonly SpeechChannel[] = ["现场", "电话", "消息"];

/** 一张说话卡片 */
export interface SpeechBlock {
  readonly kind: "speech";
  /** 标记里写的原始说话人标识；可能是人物 id、player，或没有人物卡的称呼 */
  readonly speaker: string;
  readonly channel: SpeechChannel;
  /** 说话内容原文；引号等原有标点照常保留 */
  readonly text: string;
}

/** 一段旁白 */
export interface NarrationBlock {
  readonly kind: "narration";
  readonly text: string;
}

export type StoryBlock = NarrationBlock | SpeechBlock;

/** 完整的开标记头部：⟦说话人|渠道⟧ */
const OPEN_HEAD_RE = /⟦([^⟦⟧\n]*)⟧/;

function pushNarration(blocks: StoryBlock[], raw: string) {
  // 落单的闭标记（模型漏了开标记、或头部无效）不属于正文
  const text = raw.replaceAll(SPEECH_CLOSE, "").trim();
  if (text !== "") blocks.push({ kind: "narration", text });
}

/** 成对引号；卡片已经表明这是谁说的，内容首尾这一对就不再需要 */
const WRAPPING_QUOTES: readonly (readonly [string, string])[] = [
  ["“", "”"],
  ["「", "」"],
  ["『", "』"],
  ['"', '"'],
];

function unwrapQuotes(body: string): string {
  const text = body.trim();
  for (const [open, close] of WRAPPING_QUOTES) {
    if (text.length > 1 && text.startsWith(open) && text.endsWith(close)) {
      return text.slice(open.length, text.length - close.length).trim();
    }
  }
  return text;
}

/**
 * 把正文切成旁白与说话两类块。
 *
 * 容错优先——模型漏写闭标记、流式输出到一半、标记被预设正则改坏，都不能让正文丢内容：
 *   - `⟦…⟧` 之后到下一个 `⟧` 是一段说话；没有下一个 `⟧` 时到段末为止。
 *   - 说话中途又来了一个 `⟦`（上一段漏了闭标记）→ 上一段到新标记之前截止，不吞后文。
 *   - 流式输出里只到了半个开标记（`⟦vik`）时整段先不渲染，等后续 token，不把标记字符显示出来。
 *   - 头部里说话人为空 → 整个标记对当没写，正文照常读，不留孤立字符。
 */
export function parseSpeechBlocks(text: string): StoryBlock[] {
  const blocks: StoryBlock[] = [];
  let cursor = 0;
  for (const segment of speechSegments(text)) {
    pushNarration(blocks, text.slice(cursor, segment.open));
    const body = unwrapQuotes(segment.body);
    if (!segment.speaker) pushNarration(blocks, segment.body);
    else if (body)
      blocks.push({
        kind: "speech",
        speaker: segment.speaker,
        channel: segment.channel ?? "现场",
        text: body,
      });
    cursor = segment.after;
  }
  const tail = text.slice(cursor);
  pushNarration(blocks, tail.split(SPEECH_OPEN)[0] ?? "");
  return blocks;
}

/** 流式显示与抽取共用分段边界。原始渠道缺失时仅界面补默认值。 */
function* speechSegments(text: string) {
  for (const match of text.matchAll(new RegExp(OPEN_HEAD_RE.source, "g"))) {
    const [rawSpeaker, rawChannel, extra] = (match[1] ?? "").split("|");
    const start = match.index + match[0].length;
    const close = text.indexOf(SPEECH_CLOSE, start);
    const next = text.indexOf(SPEECH_OPEN, start);
    const closed = close >= 0 && (next < 0 || close < next);
    const end = closed ? close : next < 0 ? text.length : next;
    yield {
      open: match.index,
      after: closed ? end + 1 : end,
      speaker: rawSpeaker?.trim() ?? "",
      channel: CHANNELS.find((value) => value === rawChannel?.trim()),
      body: text.slice(start, end),
      valid: closed && extra === undefined,
    };
  }
}

/**
 * 去掉说话标记、保留说话内容原文。
 * 给不该出现标记的地方用：抽取阶段的正文、生成生图提示词的场景文本、开场与重复修辞分析。
 */
export function stripSpeechMarks(text: string): string {
  return (
    text
      .replace(new RegExp(OPEN_HEAD_RE.source, "g"), "")
      .replaceAll(SPEECH_CLOSE, "")
      // 末尾没写完的半个开标记（流式）也不该出现在正文里
      .replaceAll(SPEECH_OPEN, "")
      .trim()
  );
}

/** 正文里有没有说话标记（判断这一轮能不能上卡片） */
export function hasSpeechMarks(text: string): boolean {
  return OPEN_HEAD_RE.test(text);
}

/** 保留核验用的原句。段号区分相同台词，缺损标记不能采用界面的默认渠道。 */
export function extractSpeech(text: string, roster: Readonly<Record<string, unknown>>) {
  const rows: string[] = [];
  const speakers = new Set<string>();
  const lines: { speaker: string; channel: SpeechChannel; quote: string }[] = [];
  let newSpeaker = false;
  const candidates: PersonRefCandidate[] = Object.entries(roster).map(([id, entry]) => {
    const rec =
      typeof entry === "object" && entry !== null ? (entry as Record<string, unknown>) : undefined;
    return {
      id,
      name: typeof rec?.name === "string" ? rec.name : undefined,
      alias: typeof rec?.alias === "string" ? rec.alias : undefined,
    };
  });
  for (const segment of speechSegments(text)) {
    const { speaker, channel } = segment;
    const body = segment.body.trim();
    const valid = segment.valid && !!channel && !!speaker && !!unwrapQuotes(body);
    let resolvedId: string | undefined;
    if (speaker && speaker !== PLAYER_SPEAKER_ID) {
      if (Object.hasOwn(roster, speaker)) {
        resolvedId = speaker;
      } else {
        const match = resolvePersonRef(speaker, candidates);
        if (match.ok) resolvedId = match.id;
      }
    }
    if (valid && resolvedId) speakers.add(resolvedId);
    if (valid && speaker !== PLAYER_SPEAKER_ID && !/^(广播|扩音器|路人|系统)$/.test(speaker)) {
      if (!resolvedId) newSpeaker = true;
      lines.push({ speaker: resolvedId ?? speaker, channel, quote: body.slice(0, 600) });
    }
    const who =
      speaker === PLAYER_SPEAKER_ID
        ? speaker
        : resolvedId
          ? resolvedId === speaker
            ? resolvedId
            : `${speaker}［${resolvedId}］`
          : `称呼 ${speaker || "未知"}（身份待核对）`;
    rows.push(
      `${rows.length + 1}. ${who} · ${channel ?? "渠道未知"}${valid ? "" : "（标记待核对）"} ${body.slice(0, 40)}${body.length > 40 ? "…" : ""}`,
    );
  }
  const incomplete = text.split(SPEECH_OPEN).length - 1 > rows.length;
  if (incomplete) rows.push("存在残缺的发言标记，归属待核对。");
  return {
    narrative: stripSpeechMarks(text),
    speakers,
    lines,
    newSpeaker,
    attribution: rows.length
      ? `【发言归属，按正文顺序】\n仅用于核对身份与渠道，消息或电话不代表在场。证据逐字摘自定稿正文。\n${rows.join("\n")}`
      : undefined,
  };
}
