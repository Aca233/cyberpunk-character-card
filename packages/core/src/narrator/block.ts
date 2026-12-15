import { z } from "zod";
import { SceneMemoryUpdateSchema, SceneSummaryProposalSchema } from "../systems/memory/schema";
import { NarrativeChangeSetSchema } from "./narrative-schema";
import { type JsonObject, jsonSchema, objectOf, wireCodec } from "./semantic/wire-codec";
import { modelJsonBody } from "./thought";

/** 旧格式的指令块标签：写正文的模型偶尔仍附上，拆分器把它从正文里拿掉 */
export const STATE_OPEN = "<state>";
export const STATE_CLOSE = "</state>";

const ChoiceBaseSchema = z.object({
  text: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .describe("用玩家的口吻写行动或回应方向，不替角色写大段台词"),
  source: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .optional()
    .describe("专属选项的来源，例如 过往：荒坂前员工、义体：螳螂刀；只有这条路是角色独有的才写"),
});
/** 自由行动建议只记录内容与来源，不存骰点或属性门槛。 */
export const ChoiceSchema = ChoiceBaseSchema.strict();
export type Choice = z.infer<typeof ChoiceSchema>;

/** 模型提出的建议选项：零掷骰、零属性门槛，只给行动本身与特长/义体来源 */
export const ChoiceProposalSchema = ChoiceSchema;

const EMPTY_CHOICE_SOURCE = new Set(["", "无", "none", "null", "n/a"]);

/** 归一化单条建议选项：兼容纯字符串、空/null source 与多余字段，避免无害格式差异误杀选项。 */
export function normalizeChoiceProposal(raw: unknown): unknown {
  if (typeof raw === "string") {
    const text = raw.trim();
    return text === "" ? raw : { text: text.slice(0, 120) };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return raw;
  const record = raw as Record<string, unknown>;
  const trimmedText = typeof record.text === "string" ? record.text.trim() : record.text;
  const text =
    typeof trimmedText === "string" && trimmedText.length > 120
      ? trimmedText.slice(0, 120)
      : trimmedText;
  if (typeof record.source === "string") {
    const trimmedSource = record.source.trim();
    if (!EMPTY_CHOICE_SOURCE.has(trimmedSource.toLowerCase())) {
      return { text, source: trimmedSource.slice(0, 40) };
    }
  }
  return { text };
}

export const MAX_CHOICES = 5;

/** 提要与选项同次返回，长期事实只在变化集登记一次。 */
export const NarrativeExtractDocSchema = z.strictObject({
  narrativeChanges: NarrativeChangeSetSchema,
  choices: z.array(ChoiceSchema).max(MAX_CHOICES).optional(),
  sceneMemory: SceneMemoryUpdateSchema.pick({ text: true }).strict().optional(),
  summary: SceneSummaryProposalSchema.strict().optional(),
  sceneEnd: z.boolean().optional(),
  clutch: z.boolean().optional(),
  pin: z.boolean().optional(),
  dropped: z.array(z.string()).optional(),
});
export type ExtractShape = z.infer<typeof NarrativeExtractDocSchema>;
export const narrativeContract = wireCodec(jsonSchema(NarrativeExtractDocSchema));

export function emptyExtract(): ExtractShape {
  return {
    narrativeChanges: { updates: [], creates: [], removals: [], facts: [], unresolved: [] },
  };
}

/**
 * 流式拆分：<state> 之前的正文边收边放，之后的内容攒起来。
 * 末尾可能是 <state> 的前半截时先扣住，下一段到了再判断
 */
export class StateSplitter {
  private pending = "";
  private shown = "";
  private block: string | null = null;

  /** 收一段模型输出，返回现在可以显示的正文 */
  push(chunk: string): string {
    if (this.block !== null) {
      this.block += chunk;
      return "";
    }
    const text = this.pending + chunk;
    const at = text.indexOf(STATE_OPEN);
    if (at >= 0) {
      this.block = text.slice(at + STATE_OPEN.length);
      this.pending = "";
      return this.show(text.slice(0, at));
    }
    const keep = partialTagLength(text);
    this.pending = text.slice(text.length - keep);
    return this.show(text.slice(0, text.length - keep));
  }

  /** 收完以后：剩下的正文、去掉首尾空白的完整正文，以及指令块原文（没有指令块时为 null） */
  finish(): { readonly rest: string; readonly narrative: string; readonly block: string | null } {
    const rest = this.block === null ? this.show(this.pending) : "";
    this.pending = "";
    const block =
      this.block === null
        ? null
        : this.block.includes(STATE_CLOSE)
          ? this.block.slice(0, this.block.indexOf(STATE_CLOSE))
          : this.block;
    return { rest, narrative: this.shown.trim(), block };
  }

  private show(text: string): string {
    this.shown += text;
    return text;
  }
}

/** text 末尾有多少个字符可能是 <state> 的开头 */
function partialTagLength(text: string): number {
  for (let n = Math.min(STATE_OPEN.length - 1, text.length); n > 0; n -= 1) {
    if (STATE_OPEN.startsWith(text.slice(text.length - n))) return n;
  }
  return 0;
}

export type JsonResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: string };

/**
 * 去掉 JSON 文本里的纯语法瑕疵（不影响字段值语义）：
 * - 转义字符串字面量内的裸换行、回车和制表符
 * - 去掉 `}` / `]` 之前的尾随逗号
 */
function sanitizeJsonSyntax(raw: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw.charAt(i);
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
      } else if (ch === "\\") {
        out += ch;
        escaped = true;
      } else if (ch === '"') {
        out += ch;
        inString = false;
      } else if (ch === "\n") {
        out += "\\n";
      } else if (ch === "\r") {
        out += "\\r";
      } else if (ch === "\t") {
        out += "\\t";
      } else {
        out += ch;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === ",") {
      let j = i + 1;
      while (j < raw.length && /\s/.test(raw.charAt(j))) j += 1;
      if (raw[j] === "}" || raw[j] === "]") continue;
    }
    out += ch;
  }
  return out;
}

/** 扫描文本中所有顶层括号配对的 `{...}` / `[...]` 候选切片（跳过字符串字面量内部符号）。 */
function balancedJsonCandidates(text: string): string[] {
  const candidates: string[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const open = text[i];
    if (open !== "{" && open !== "[") continue;
    const stack: string[] = [open === "{" ? "}" : "]"];
    let inString = false;
    let escaped = false;
    for (let j = i + 1; j < text.length; j += 1) {
      const ch = text.charAt(j);
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === "{") {
        stack.push("}");
      } else if (ch === "[") {
        stack.push("]");
      } else if (ch === "}" || ch === "]") {
        if (stack[stack.length - 1] !== ch) break;
        stack.pop();
        if (stack.length === 0) {
          candidates.push(text.slice(i, j + 1));
          i = j;
          break;
        }
      }
    }
    // 外层残缺时不能重新从内部查找，否则可能把内层的五个列表当成整份回复。
    if (stack.length > 0) break;
  }
  return candidates;
}

function tryParseJson(candidate: string): JsonResult {
  const trimmed = candidate.trim();
  try {
    return { ok: true, value: JSON.parse(trimmed) };
  } catch (firstError) {
    const cleaned = sanitizeJsonSyntax(trimmed);
    if (cleaned !== trimmed) {
      try {
        return { ok: true, value: JSON.parse(cleaned) };
      } catch {
        // 仍不合法，沿用原始解析错误提示
      }
    }
    return {
      ok: false,
      error: firstError instanceof Error ? firstError.message : String(firstError),
    };
  }
}

/**
 * 解析模型写的 JSON（兼容强/弱模型常见包裹方式）：
 * 1. 先直解析整段文本或明确的代码块（优先带 ```json 的块）；
 * 2. 若前后夹杂解释文字、思考标签或多个花括号片段，按括号配对扫描顶层候选，
 *    优先取唯一合法 JSON 对象（或最后一个合法对象，避免把解释里提到的 `{ooc}` 当正文）；
 * 3. 兼容字符串内裸换行与尾随逗号等纯语法瑕疵，绝不臆造字段内容。
 */
export function parseModelJson(raw: string): JsonResult {
  const trimmed = modelJsonBody(raw);
  if (trimmed === "") return { ok: false, error: "找不到 JSON" };

  // 1. 直接就是合法 JSON（强模型零额外开销路径）
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    const direct = tryParseJson(trimmed);
    if (direct.ok) return direct;
  }

  // 2. 优先解析 markdown 代码块内的内容（若存在多个，倒序取最后一个合法块）
  const fenced: string[] = [];
  for (const match of trimmed.matchAll(/```(?:json)?\s*\n?([\s\S]*?)```/gi)) {
    if (match[1]?.trim()) fenced.push(match[1].trim());
  }
  for (let i = fenced.length - 1; i >= 0; i -= 1) {
    const block = fenced[i];
    if (!block) continue;
    const parsed = tryParseJson(block);
    if (parsed.ok) return parsed;
  }

  // 3. 去掉残留围栏标记，做括号配对扫描
  const stripped = trimmed.replace(/```(?:json)?/gi, "").trim();
  const candidates = balancedJsonCandidates(stripped);
  let lastError = "找不到 JSON";
  const valid: unknown[] = [];
  for (const candidate of candidates) {
    const parsed = tryParseJson(candidate);
    if (parsed.ok) valid.push(parsed.value);
    else lastError = parsed.error;
  }
  if (valid.length > 0) {
    // 优先取最后一个对象（弱模型常先在解释里举例再给最终 JSON）
    for (let i = valid.length - 1; i >= 0; i -= 1) {
      const item = valid[i];
      if (typeof item === "object" && item !== null && !Array.isArray(item)) {
        return { ok: true, value: item };
      }
    }
    return { ok: true, value: valid[valid.length - 1] };
  }

  // 4. 最后回退到首个 {/[ 到末尾 }/] 的宽切片，保留真实语法报错给定向修复用
  const start = stripped.search(/[{[]/);
  const end = Math.max(stripped.lastIndexOf("}"), stripped.lastIndexOf("]"));
  if (start < 0 || end < start) return { ok: false, error: lastError };
  return tryParseJson(stripped.slice(start, end + 1));
}

export type ShapeResult =
  | { readonly ok: true; readonly extract: ExtractShape }
  | {
      readonly ok: false;
      readonly error: string;
      readonly issues?: readonly z.ZodIssue[];
      readonly repairInput?: JsonObject;
    };

/** 抽取格式局部修复只允许提交字段路径补丁，不让修复模型重写整份账目。 */
export const ExtractPatchSchema = z
  .strictObject({
    patches: z
      .array(
        z
          .strictObject({
            path: z
              .array(z.union([z.string().min(1), z.number().int().min(0)]))
              .min(1)
              .max(12),
            value: z.unknown().optional(),
            remove: z.boolean().optional(),
          })
          .refine((patch) => patch.remove === true || Object.hasOwn(patch, "value"), {
            message: "补丁必须提供 value，或将 remove 设为 true",
          }),
      )
      .min(1)
      .max(32),
  })
  .describe("只修复校验报错的字段；path 使用 JSON 字段路径，remove 仅用于删除未知字段");
export type ExtractPatch = z.infer<typeof ExtractPatchSchema>;

const changeLists = Object.keys(NarrativeChangeSetSchema.shape);
const extractMetadata = Object.keys(NarrativeExtractDocSchema.shape).filter(
  (key) => key !== "narrativeChanges",
);

/** 只整理模型回复的外层结构。补丁也以这份对象为准，保证列表下标和报错路径一致。 */
function extractEnvelope(input: JsonObject): JsonObject {
  const raw = { ...input };
  if (
    !Object.hasOwn(raw, "narrativeChanges") &&
    changeLists.every((key) => Object.hasOwn(raw, key))
  ) {
    const changes: JsonObject = {};
    for (const key of changeLists) {
      changes[key] = raw[key];
      delete raw[key];
    }
    raw.narrativeChanges = changes;
  }
  const source = objectOf(raw.narrativeChanges);
  if (source) {
    const changes = { ...source };
    for (const key of extractMetadata) {
      if (!Object.hasOwn(changes, key) || Object.hasOwn(raw, key)) continue;
      raw[key] = changes[key];
      delete changes[key];
    }
    raw.narrativeChanges = changes;
  }
  if (typeof raw.sceneMemory === "string") {
    const trimmed = raw.sceneMemory.trim();
    if (trimmed) raw.sceneMemory = { text: trimmed };
    else delete raw.sceneMemory;
  } else {
    const mem = objectOf(raw.sceneMemory);
    if (
      mem &&
      typeof mem.text === "string" &&
      mem.text.trim() === "" &&
      Object.keys(mem).length === 1
    ) {
      delete raw.sceneMemory;
    }
  }
  if (Array.isArray(raw.choices)) {
    raw.choices = raw.choices
      .slice(0, MAX_CHOICES)
      .map(normalizeChoiceProposal)
      .filter((item) => ChoiceSchema.safeParse(item).success);
  }
  return raw;
}

/** 只去掉明确的千分位和货币单位，金额与正负号必须来自原始回复。 */
function cashAmount(text: string): number | undefined {
  const match = /^([+-]?(?:\d{1,3}(?:,\d{3})+|\d+))(?:\s*(?:eddies|欧元))?$/i.exec(text.trim());
  if (!match?.[1]) return undefined;
  const eddies = Number(match[1].replaceAll(",", ""));
  return Number.isSafeInteger(eddies) ? eddies : undefined;
}

function normalizeCash(value: unknown): unknown {
  const fields = objectOf(value);
  if (typeof fields?.eddies !== "string") return value;
  const eddies = cashAmount(fields.eddies);
  return eddies === undefined ? value : { ...fields, eddies };
}

/** 整包语法修复时，逐笔核对原文中的余额和增减。跳过证据字符串内的数字。 */
export function preservesCashEntries(raw: string, repaired: ExtractShape): boolean {
  const expected: string[] = [];
  // economy 的 set、delta 都只有 eddies 一个字段（允许同对象内携带 null 占位键）。无法还原归属或金额时不接受整包重写。
  const nullField = `"(?:[^"\\\\]|\\\\.)*"\\s*:\\s*null`;
  const fields = new RegExp(
    `"(set|delta)"\\s*:\\s*\\{(?:\\s*${nullField}\\s*,)*\\s*"eddies"\\s*:\\s*("[^"\\\\]*"|[^},\\s"]+)(?=\\s*(?:,\\s*${nullField}\\s*)*,?\\s*(?:\\}|$))|"eddies"\\s*:|"(?:[^"\\\\]|\\\\.)*"`,
    "g",
  );
  for (const [token, operation, value] of raw.matchAll(fields)) {
    if (!operation || !value) {
      if (token.endsWith(":")) return false;
      continue;
    }
    if (value === "null") continue;
    const amount = cashAmount(value.startsWith('"') ? value.slice(1, -1) : value);
    if (amount === undefined) return false;
    expected.push(`${operation}:${amount}`);
  }
  const actual: string[] = [];
  for (const row of repaired.narrativeChanges.updates) {
    if (row.target.kind !== "economy") continue;
    const set = objectOf(row.set);
    if (typeof set?.eddies === "number") actual.push(`set:${set.eddies}`);
    const delta = "delta" in row ? objectOf(row.delta) : undefined;
    if (typeof delta?.eddies === "number") actual.push(`delta:${delta.eddies}`);
  }
  return expected.length === actual.length && expected.every((entry, i) => entry === actual[i]);
}

function normalizeChangeRow(list: string, value: unknown): unknown {
  const row = objectOf(value);
  if (!row) return value;
  const next: JsonObject =
    list !== "facts" && typeof row.evidence === "string"
      ? { ...row, evidence: [row.evidence] }
      : { ...row };
  const target = objectOf(next.target);
  if (list === "updates" && target?.kind === "economy") {
    return {
      ...next,
      ...(Object.hasOwn(next, "set") ? { set: normalizeCash(next.set) } : {}),
      ...(Object.hasOwn(next, "delta") ? { delta: normalizeCash(next.delta) } : {}),
    };
  }
  const messageId = list === "updates" && target?.kind === "message" ? target.id : undefined;
  if (typeof messageId === "number" && Number.isSafeInteger(messageId) && messageId > 0) {
    return { ...next, target: { ...target, id: String(messageId) } };
  }
  return next;
}

/** 同步 wireCodec.normalize 产生的“标量→单元素数组”包装，保证 repairInput 与报错下标路径一致。 */
function syncNormalizedArrayParents(
  rawNode: unknown,
  normNode: unknown,
  detailPath: readonly PropertyKey[],
): unknown {
  if (detailPath.length < 2) return rawNode;
  const [head, next, ...rest] = detailPath;
  if (typeof head === "string") {
    const rawObj = objectOf(rawNode);
    const normObj = objectOf(normNode);
    if (!rawObj || !normObj || !Object.hasOwn(rawObj, head)) return rawNode;
    const rawChild = rawObj[head];
    const normChild = normObj[head];
    if (
      typeof next === "number" &&
      !Array.isArray(rawChild) &&
      Array.isArray(normChild) &&
      normChild.length === 1
    ) {
      return { ...rawObj, [head]: [rawChild] };
    }
    const updated = syncNormalizedArrayParents(rawChild, normChild, [next as PropertyKey, ...rest]);
    return updated === rawChild ? rawNode : { ...rawObj, [head]: updated };
  }
  if (typeof head === "number" && Array.isArray(rawNode) && Array.isArray(normNode)) {
    if (head < 0 || head >= rawNode.length) return rawNode;
    const updated = syncNormalizedArrayParents(rawNode[head], normNode[head], [
      next as PropertyKey,
      ...rest,
    ]);
    if (updated === rawNode[head]) return rawNode;
    const copy = [...rawNode];
    copy[head] = updated;
    return copy;
  }
  return rawNode;
}

/** 按模型声明的实体或动作定位分支，避免把其他实体的几十组校验错误交给修复模型。 */
function changeIssues(issue: z.ZodIssue, changes: JsonObject): z.ZodIssue[] {
  const [root, list, index] = issue.path;
  if (
    issue.code !== "invalid_union" ||
    root !== "narrativeChanges" ||
    issue.path.length !== 3 ||
    typeof list !== "string" ||
    typeof index !== "number"
  )
    return [issue];
  const rows = changes[list];
  const row = Array.isArray(rows) ? objectOf(rows[index]) : undefined;
  if (!row) return [{ code: "custom", path: issue.path, message: "列表中的每一项都应为对象" }];
  const { updates, creates, facts } = NarrativeChangeSetSchema.shape;
  const variant =
    list === "updates"
      ? updates.element.options.find(
          (option) => option.shape.target.shape.kind.value === objectOf(row.target)?.kind,
        )
      : list === "creates"
        ? creates.element.options.find((option) => option.shape.kind.value === row.kind)
        : facts.element.options.find((option) => option.shape.action.value === row.action);
  if (!variant) {
    const field = list === "updates" ? "target.kind" : list === "creates" ? "kind" : "action";
    return [{ code: "custom", path: issue.path, message: `缺少或无法识别 ${field}` }];
  }
  const codec = wireCodec(jsonSchema(variant));
  const normalized = codec.normalize(row);
  const parsed = codec.schema.safeParse(normalized);
  if (parsed.success) return [issue];
  let synced: unknown = row;
  for (const detail of parsed.error.issues) {
    synced = syncNormalizedArrayParents(synced, normalized, detail.path);
  }
  if (synced !== row && Array.isArray(rows)) {
    const updatedRows = [...rows];
    updatedRows[index] = synced;
    changes[list] = updatedRows;
  }
  return parsed.error.issues.map((detail) => ({
    ...detail,
    path: [...issue.path, ...detail.path],
  }));
}

/** 原生结构的可选字段为 null，普通 JSON 可直接省略。须显式交回完整变化集。 */
export function readExtractShape(value: unknown): ShapeResult {
  const input = objectOf(value);
  if (!input) return { ok: false, error: "抽取结果应为一个 JSON 对象" };
  const raw = extractEnvelope(input);
  const changes = objectOf(raw.narrativeChanges);
  if (!changes) return { ok: false, error: "缺少正文变化集对象 narrativeChanges" };
  const invalid: string[] = [];
  for (const key of changeLists) {
    const value = changes[key];
    const rows = objectOf(value) ? [value] : value;
    if (!Array.isArray(rows)) {
      invalid.push(key);
      continue;
    }
    changes[key] = rows.map((row) => normalizeChangeRow(key, row));
  }
  if (invalid.length)
    return {
      ok: false,
      error: `正文变化集缺少有效列表 ${invalid.join("、")}，无变化时须明确写 []`,
    };
  const native = narrativeContract.schema.safeParse(narrativeContract.normalize(raw));
  const parsed = NarrativeExtractDocSchema.safeParse(
    native.success ? narrativeContract.decode(native.data) : raw,
  );
  if (parsed.success) return { ok: true, extract: parsed.data };
  // 原生协议中 null 是合法占位。局部出错时沿用原生诊断，避免其余占位也被判为错误。
  const issues = native.success
    ? parsed.error.issues
    : native.error.issues.flatMap((issue) => changeIssues(issue, changes));
  return {
    ok: false,
    error: `正文变化集格式有误，${issueText({ issues })}`,
    issues,
    repairInput: raw,
  };
}

/** Zod 报错压成一行，给修复提示词和被丢弃的指令记录用 */
export function issueText(error: Pick<z.ZodError, "issues">): string {
  return error.issues
    .map((i) => `${i.path.length > 0 ? i.path.join(".") : "根对象"}：${i.message}`)
    .join("；");
}
