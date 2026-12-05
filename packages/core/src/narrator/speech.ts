/**
 * 说话标记：叙事模型在正文里显式标出「谁在说话、怎么说的」，界面据此把说话内容渲染成带人物头像的卡片。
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

/** 渠道没写或写了不认识的词，一律按现场处理 */
function toChannel(raw: string): SpeechChannel {
  return CHANNELS.find((c) => c === raw.trim()) ?? "现场";
}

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

  while (cursor < text.length) {
    const openAt = text.indexOf(SPEECH_OPEN, cursor);
    if (openAt < 0) {
      pushNarration(blocks, text.slice(cursor));
      break;
    }
    pushNarration(blocks, text.slice(cursor, openAt));

    const headMatch = OPEN_HEAD_RE.exec(text.slice(openAt));
    if (!headMatch) {
      // 半个开标记：流式还没写完，等后续 token
      break;
    }
    const [rawSpeaker = "", rawChannel = ""] = (headMatch[1] ?? "").split("|");
    const speaker = rawSpeaker.trim();
    const bodyStart = openAt + headMatch[0].length;
    if (speaker === "") {
      // 模型写了个空说话人：头部当没写，正文照常读（落单的闭标记由 pushNarration 去掉）
      cursor = bodyStart;
      continue;
    }

    // 说话内容到下一个闭标记为止；没闭合就看是不是又来了一个新标记，再没有就到文末
    const closeAt = text.indexOf(SPEECH_CLOSE, bodyStart);
    const nextOpenAt = text.indexOf(SPEECH_OPEN, bodyStart);
    const closed = closeAt >= 0 && (nextOpenAt < 0 || closeAt < nextOpenAt);
    const end = closed ? closeAt : nextOpenAt >= 0 ? nextOpenAt : text.length;

    const body = unwrapQuotes(text.slice(bodyStart, end));
    if (body !== "") {
      blocks.push({ kind: "speech", speaker, channel: toChannel(rawChannel), text: body });
    }
    cursor = closed ? end + SPEECH_CLOSE.length : end;
  }

  return blocks;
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
