import type { LlmMessage } from "../kernel/ports";
import { planPromptSlots } from "./prompt-slots";
import { hasSpeechMarks, stripSpeechMarks } from "./speech";
import { hasModelBody } from "./thought";

/**
 * 酒馆（SillyTavern）聊天补全预设的导入（用户定的）：
 * 提示词条目按 prompt_order 的顺序和开关叠在本作叙事提示词前面当写作风格，本作的规则、状态格式放在后面说了算；
 * 采样参数和正则脚本也带过来。只作用于叙事模型，辅助模型的抽取、核对、修复不套预设。
 * 酒馆的 marker 槽位（角色描述、世界书、聊天记录等）由本作自己的提示词填，不照搬；酒馆助手脚本不执行
 */

export interface PresetEntry {
  readonly id: string;
  readonly name: string;
  readonly role: LlmMessage["role"];
  readonly content: string;
  readonly enabled: boolean;
  /** null：放在最前面一段；数字：插进聊天记录，0 是紧挨着最新一条 */
  readonly depth: number | null;
}

export interface PresetRegex {
  readonly id: string;
  readonly name: string;
  readonly find: string;
  readonly flags: string;
  readonly replace: string;
  readonly enabled: boolean;
  /** 只改发给模型的历史，不改存下来的正文 */
  readonly promptOnly: boolean;
}

/** 带 undefined：后端用 zod 读存好的预设，可选字段读出来是 number | undefined */
export interface PresetSampling {
  readonly temperature?: number | undefined;
  readonly topP?: number | undefined;
  readonly topK?: number | undefined;
  readonly maxOutputTokens?: number | undefined;
}

export interface TavernPreset {
  readonly name: string;
  readonly entries: readonly PresetEntry[];
  readonly regex: readonly PresetRegex[];
  readonly sampling: PresetSampling;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const text = (v: unknown) => (typeof v === "string" ? v : "");
const ROLES = new Set(["system", "user", "assistant"]);

/** 酒馆的正则写成 /源码/标志；没有斜杠的当源码、不带标志 */
function splitRegex(raw: string): { find: string; flags: string } {
  const m = /^\/([\s\S]*)\/([dgimsuvy]*)$/.exec(raw);
  return m ? { find: m[1] ?? "", flags: m[2] ?? "" } : { find: raw, flags: "" };
}

/** 采样参数：只收有限的数；top_k、最大输出写 0 在酒馆里是不限，这里当没写 */
function readSampling(raw: Obj): PresetSampling {
  const temperature = num(raw.temperature);
  const topP = num(raw.top_p);
  const topK = num(raw.top_k);
  const maxOutputTokens = num(raw.openai_max_tokens);
  return {
    ...(temperature !== undefined ? { temperature } : {}),
    ...(topP !== undefined ? { topP } : {}),
    ...(topK !== undefined && topK > 0 ? { topK } : {}),
    ...(maxOutputTokens !== undefined && maxOutputTokens > 0
      ? { maxOutputTokens: Math.round(maxOutputTokens) }
      : {}),
  };
}

/** 酒馆界面美化/交互脚本类正则特征：本作只渲染纯文本正文，不执行 HTML/CSS/JS 模板 */
const HTML_UI_REGEX_RE =
  /<!doctype\s+html|<html\b|<head\b|<body\b|<script\b|<style\b|<iframe\b|<div\s+(?:class|id|style)=/i;

/** 判断一条预设正则的替换串是否属于酒馆前端 HTML/JS 界面美化脚本 */
export function isHtmlUiRegex(regex: Pick<PresetRegex, "replace">): boolean {
  return HTML_UI_REGEX_RE.test(regex.replace);
}

/** 预设常见的辅助元信息块（选项、摘要、注释、导演评论、IDE 追踪等），不应混入纯文本正文和记账抽取 */
const PRESET_META_BLOCKS: readonly RegExp[] = [
  // 流式尚未闭合的注释也先隐藏；后续 token 到达时会用完整文本重新清理。
  /<!--[\s\S]*?(?:-->|$)/g,
  /<!doctype\s+html[\s\S]*?<\/html>/gi,
  /<script(?:\s[^>]*)?>[\s\S]*?<\/script>/gi,
  /<style(?:\s[^>]*)?>[\s\S]*?<\/style>/gi,
  /<<<\|catgodml\|[\s\S]*?>>>/gi,
  /<(options|choices|summary|sumUp|pose|comment|talk|background|run_tool_replacement|ledger)(?:\s[^>]*)?>[\s\S]*?(?:<\/\1\s*>|$)/gi,
  /<\|(?:sep|merge)\|>/gi,
];

/** 预设常见的正文外层容器标签：保留内部正文，剥去壳标签 */
const PRESET_WRAPPER_TAG_RE = /<\/?(?:game|content|hidden|story|body)(?:\s[^>]*)?>/gi;

/** 模型照搬预设的通用正文标题时，不把 Markdown 标记显示为剧情；具体章节名原样保留。 */
const NARRATIVE_HEADING_RE =
  /^(?:[ \t]*#{1,6}[ \t]+(?:正文|故事正文|叙事正文|narrative|content)[ \t]*(?:#{1,6}[ \t]*)?(?:\r?\n|$))+/i;

export const OOC_PREFIX = "【场外回答】";

/**
 * 清理酒馆预设输出里残留的界面 HTML、脚本、AST 追踪、选项/总结元标签与外层壳标签，
 * 避免污染存档正文，也避免把几十 KB 冗余标签或脚本送入第 ④ 步抽取导致超时/断连。
 * 清理后只有元信息时返回空串，不把注释或界面模板重新当成剧情。
 */
export function sanitizePresetNarrative(input: string): string {
  let out = input;
  for (const re of PRESET_META_BLOCKS) {
    out = out.replace(re, "");
  }
  out = out.replace(PRESET_WRAPPER_TAG_RE, "");
  // 去掉因剥离块级标签产生的连续空行
  out = out.replace(/\n{3,}/g, "\n\n").trim();
  out = out.replace(NARRATIVE_HEADING_RE, "").trim();
  // 保留有效场外回答的协议前缀，但它本身不算回答（包括恢复旧断点时）。
  const body = out.startsWith(OOC_PREFIX) ? out.slice(OOC_PREFIX.length) : out;
  return hasModelBody(body) ? out : "";
}

/** 读预设：条目取 prompt_order 里条目最多的那一份（酒馆里 100001 是默认那份），
 * marker（角色描述、聊天记录等槽位）和空条目跳过；正则只收 AI 输出（placement 含 2）那一类
 */
export function readTavernPreset(
  raw: unknown,
  name: string,
):
  | { readonly ok: true; readonly preset: TavernPreset; readonly warnings: readonly string[] }
  | { readonly ok: false; readonly error: string } {
  if (!isObj(raw)) return { ok: false, error: "不是酒馆预设：内容不是 JSON 对象" };
  if (!Array.isArray(raw.prompts))
    return { ok: false, error: "不是酒馆聊天补全预设：没有 prompts 字段" };
  const warnings: string[] = [];
  const byId = new Map<string, Obj>();
  for (const p of raw.prompts)
    if (isObj(p) && typeof p.identifier === "string") byId.set(p.identifier, p);

  const orders = (Array.isArray(raw.prompt_order) ? raw.prompt_order : [])
    .filter(isObj)
    .map((o) => (Array.isArray(o.order) ? o.order.filter(isObj) : []));
  const order = orders.reduce<Obj[]>((a, b) => (b.length > a.length ? b : a), []);
  // 没有排序表的老预设：按 prompts 原顺序，开关看条目自己的 enabled
  const listed =
    order.length > 0
      ? order.map((o) => ({ p: byId.get(text(o.identifier)), on: o.enabled !== false }))
      : [...byId.values()].map((p) => ({ p, on: p.enabled !== false }));

  const entries: PresetEntry[] = [];
  let macros = false;
  for (const { p, on } of listed) {
    if (!p || p.marker === true) continue;
    const content = text(p.content);
    if (content.trim() === "") continue;
    if (/\{\{(?:setvar|getvar|roll|random)\b/.test(content)) macros = true;
    const role = ROLES.has(text(p.role)) ? (text(p.role) as LlmMessage["role"]) : "system";
    const atDepth = p.injection_position === 1;
    entries.push({
      id: text(p.identifier),
      name: text(p.name) || text(p.identifier),
      role,
      content,
      enabled: on,
      depth: atDepth ? Math.max(0, Math.round(num(p.injection_depth) ?? 0)) : null,
    });
  }
  if (entries.length === 0) return { ok: false, error: "预设里没有能用的提示词条目" };
  if (macros)
    warnings.push(
      "条目里有 setvar/getvar/roll/random 宏：random、roll 照酒馆的规则掷，变量只在这一轮里有效",
    );

  const ext = isObj(raw.extensions) ? raw.extensions : {};
  const regex: PresetRegex[] = [];
  let htmlUiRegexCount = 0;
  for (const r of Array.isArray(ext.regex_scripts) ? ext.regex_scripts : []) {
    if (!isObj(r)) continue;
    const placement = Array.isArray(r.placement) ? r.placement : [];
    if (!placement.includes(2)) continue;
    const { find, flags } = splitRegex(text(r.findRegex));
    if (find === "") continue;
    try {
      new RegExp(find, flags);
    } catch {
      warnings.push(`正则「${text(r.scriptName)}」本机认不出，跳过了`);
      continue;
    }
    const replace = text(r.replaceString);
    const htmlUi = isHtmlUiRegex({ replace });
    if (htmlUi) htmlUiRegexCount += 1;
    regex.push({
      id: text(r.id) || text(r.scriptName),
      name: text(r.scriptName) || "未命名正则",
      find,
      flags,
      replace,
      // 只改显示（markdownOnly 且不改提示词）或替换串是 HTML/JS 界面美化脚本的，本作不渲染它的 HTML，默认关掉；
      // minDepth 大于 0 的只改较早的楼层、碰不到最新一条回复，本作只改最新回复，也默认关掉
      enabled:
        r.disabled !== true &&
        !htmlUi &&
        !(r.markdownOnly === true && r.promptOnly !== true) &&
        (num(r.minDepth) ?? 0) <= 0,
      promptOnly: r.promptOnly === true,
    });
  }
  if (htmlUiRegexCount > 0) {
    warnings.push(
      `已自动停用 ${htmlUiRegexCount} 条酒馆 HTML/脚本界面美化正则（本作使用独立纯文本界面，不执行这类模板）`,
    );
  }
  if (isObj(ext.tavern_helper)) warnings.push("预设带的酒馆助手脚本不会执行");

  return {
    ok: true,
    preset: {
      name: name.replace(/\.json$/i, "").slice(0, 60) || "未命名预设",
      entries,
      regex,
      sampling: readSampling(raw),
    },
    warnings,
  };
}

export interface MacroContext {
  readonly user: string;
  readonly char: string;
  readonly lastUserMessage: string;
  /** 1 到 sides 的整数；用回合的骰子来源，测试能固定 */
  readonly roll: (sides: number) => number;
}

/** {{trim}} 先换成这个私用区字符占位，展开完再连同前后空白一起去掉；正文里不会出现 */
const TRIM_MARK = "";
const TRIM_EAT = new RegExp(`\\s*${TRIM_MARK}\\s*`, "gu");

/**
 * 展开酒馆常用的宏：{{user}} {{char}} {{lastUserMessage}} {{random::a::b}} {{random:a,b}}
 * {{roll:XdY}} {{setvar::名::值}} {{getvar::名}} {{trim}} {{// 注释}}。变量只在这一轮的这几条条目里有效；
 * 不认识的宏原样留着
 */
export function expandMacros(input: string, ctx: MacroContext, vars: Map<string, string>): string {
  const pick = (list: readonly string[]) => list[ctx.roll(list.length) - 1] ?? "";
  const evaluate = (body: string): string => {
    const [head = "", ...rest] = body.split("::");
    const key = head.trim();
    const lower = key.toLowerCase();
    if (lower === "user") return ctx.user;
    if (lower === "char") return ctx.char;
    if (lower === "lastusermessage") return ctx.lastUserMessage;
    if (lower === "trim") return TRIM_MARK;
    if (lower === "setvar") {
      vars.set((rest[0] ?? "").trim(), rest.slice(1).join("::"));
      return "";
    }
    if (lower === "getvar") return vars.get((rest[0] ?? "").trim()) ?? "";
    if (lower === "random") return pick(rest);
    if (lower.startsWith("random:")) return pick(key.slice(7).split(","));
    // {{roll:2d6+1}}、{{roll:d20}}，也认酒馆的 {{roll 20}} / {{roll:20}}（一颗 20 面）
    const dice = /^roll[: ]\s*(?:(\d*)d)?(\d+)\s*([+-]\s*\d+)?$/i.exec(key);
    if (dice) {
      const count = Math.min(100, Number(dice[1] || 1));
      const sides = Math.max(1, Number(dice[2]));
      let sum = Number((dice[3] ?? "0").replace(/\s/g, ""));
      for (let i = 0; i < count; i++) sum += ctx.roll(sides);
      return String(sum);
    }
    return `{{${body}}}`;
  };
  // 从左向右，遇到闭括号立即求值：嵌套赋值必须先于同条后面的 getvar 生效。
  // 只扫描预设源码，不把用户名、玩家输入等展开结果当成新的宏执行。
  const parents: string[] = [];
  let out = "";
  let cursor = 0;
  let depth = 0;
  let commentDepth = 0;
  for (const token of input.matchAll(/\{\{|\}\}/g)) {
    if (token[0] === "{{") {
      depth++;
      if (depth > 5 || commentDepth) continue;
      if (input.startsWith("//", token.index + 2)) commentDepth = depth;
      parents.push(out + input.slice(cursor, token.index));
      out = "";
    } else {
      if (depth === 0) continue;
      const closing = depth--;
      if (closing > 5 || (commentDepth && closing > commentDepth)) continue;
      out =
        (parents.pop() ?? "") +
        (commentDepth ? "" : evaluate(out + input.slice(cursor, token.index)));
      commentDepth = 0;
    }
    cursor = token.index + 2;
  }
  out += input.slice(cursor);
  while (parents.length) out = `${parents.pop()}{{${out}`;
  // {{trim}} 吃掉自己前后的空白
  return out.replace(TRIM_EAT, "");
}

export interface ExpandedPreset {
  readonly head: readonly LlmMessage[];
  readonly inChat: readonly { readonly depth: number; readonly message: LlmMessage }[];
}

/** 一轮里展开好的条目：前置段的放在本作提示词前面，带深度的插进聊天记录 */
export function presetMessages(
  preset: TavernPreset,
  ctx: MacroContext,
  origins?: Map<LlmMessage, PresetEntry>,
): ExpandedPreset {
  const vars = new Map<string, string>();
  const head: LlmMessage[] = [];
  const inChat: { depth: number; message: LlmMessage }[] = [];
  for (const e of preset.entries) {
    if (!e.enabled) continue;
    const content = expandMacros(e.content, ctx, vars).trim();
    if (content === "") continue;
    const message = { role: e.role, content };
    origins?.set(message, e);
    if (e.depth === null) head.push(message);
    else inChat.push({ depth: e.depth, message });
  }
  return { head, inChat };
}

/**
 * 叠加（用户定的）：预设条目在最前面当写作风格，后面接一句交代，再接本作原有的整份消息，本作规则说了算；
 * 带深度的条目从后往前数插进聊天记录（0 插在最后一条之前，不压过本作最后一条指令）
 */
export function applyPreset(
  messages: readonly LlmMessage[],
  preset: TavernPreset,
  ctx: MacroContext,
): LlmMessage[] {
  return applyExpandedPreset(messages, presetMessages(preset, ctx));
}

/** 只启用预设时也以原始对话为锚，不让超深条目越过系统规则和前情。 */
export function applyExpandedPreset(
  messages: readonly LlmMessage[],
  preset: ExpandedPreset,
): LlmMessage[] {
  return planPromptSlots(preset).render(messages).messages;
}

/** 宏可能随本轮输入、随机数或变量而变化；保留位置，只标记潜在缓存边界。 */
export function hasTurnMacros(content: string): boolean {
  return /\{\{\s*(?:lastusermessage|random|roll|getvar|setvar)\b/i.test(content);
}

/** promptOnly 只处理发回叙事模型的历史副本，定稿与状态抽取共用原始发言归属。 */
export function applyPresetRegex(
  input: string,
  preset: Pick<TavernPreset, "regex">,
  target: "narrative" | "history" = "narrative",
): string {
  let out = input;
  for (const r of preset.regex) {
    if (!r.enabled || r.promptOnly !== (target === "history") || isHtmlUiRegex(r)) continue;
    try {
      out = out.replace(new RegExp(r.find, r.flags), r.replace.replace(/\{\{match\}\}/gi, "$&"));
    } catch {
      // 读预设时已经试过一遍，这里兜底
    }
  }
  // 清洗只去掉了发言标记时，保留说话人和渠道。被删改的台词不能从原文补回。
  if (target === "narrative" && out !== input && hasSpeechMarks(input) && !hasSpeechMarks(out)) {
    const marked = sanitizePresetNarrative(input);
    if (
      hasSpeechMarks(marked) &&
      stripSpeechMarks(marked) === stripSpeechMarks(sanitizePresetNarrative(out))
    )
      return marked;
  }
  return out;
}

/** 预设的采样参数填进叙事请求；连接里另设了的，以预设为准 */
export function presetSampling(preset: TavernPreset | undefined): PresetSampling {
  return preset?.sampling ?? {};
}
