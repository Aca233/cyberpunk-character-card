import { z } from "zod";
import { SceneMemoryUpdateSchema, SceneSummaryProposalSchema } from "../systems/memory/schema";
import {
  ExtractWireDocSchema,
  extractWireContract,
  ItemFlowsSchema,
  isBucketedExtractWire,
  normalizeBucketedWireInput,
  wireDocToNarrativeExtract,
} from "./extract-wire";
import { NarrativeChangeSetSchema } from "./narrative-schema";
import { type JsonObject, jsonSchema, objectOf, wireCodec } from "./semantic/wire-codec";
import { modelJsonBody } from "./thought";

export { ExtractWireDocSchema, extractWireContract } from "./extract-wire";

/** 旧格式的指令块标签与隐藏白话交接单标签：拆分器边流式收正文边将其从正文里隐藏剥离 */
export const STATE_OPEN = "<state>";
export const STATE_CLOSE = "</state>";
export const LEDGER_OPEN = "<ledger>";
export const LEDGER_CLOSE = "</ledger>";
const LEDGER_MAX_CHARS = 1500;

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
    .describe(
      "仅角色独有的专属选项填写，格式为 出身/过往/特长/负面经历/义体：具体名称（如 过往：荒坂前员工、义体：螳螂刀）；普通选项一律省略或填 null，不要填人物、事实或场景 ID",
    ),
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
  itemFlows: ItemFlowsSchema.optional(),
  choices: z
    .array(ChoiceSchema)
    .max(MAX_CHOICES)
    .optional()
    .describe("给出 2–4 个玩家下一步可选方向，故事结束时留空"),
  sceneMemory: SceneMemoryUpdateSchema.pick({ text: true })
    .strict()
    .optional()
    .describe("简要更新本场经过"),
  summary: SceneSummaryProposalSchema.strict()
    .optional()
    .describe("仅在 sceneEnd=true 收场时填写本场归档摘要"),
  sceneEnd: z.boolean().optional().describe("仅本场明确告一段落或转场收尾时写 true"),
  clutch: z.boolean().optional().describe("本轮属高风险生死关头或重大转折时写 true，其余省略"),
  pin: z
    .boolean()
    .optional()
    .describe("含需长期置顶的关键誓言、重大伏笔或不可逆转折时写 true，其余省略"),
  dropped: z
    .array(z.string())
    .optional()
    .describe("正文提及但因未发生或仅提议而未记账的事项简短说明，可省略"),
});
export type ExtractShape = z.infer<typeof NarrativeExtractDocSchema>;
export const narrativeContract = wireCodec(jsonSchema(NarrativeExtractDocSchema));

export function emptyExtract(): ExtractShape {
  return {
    narrativeChanges: { updates: [], creates: [], removals: [], facts: [], unresolved: [] },
  };
}

/**
 * 流式拆分：<ledger> / <state> 之前的正文边收边放，之后的内容隐藏攒起来。
 * 末尾可能是开标签前半截时先扣住，下一段到了再判断。
 */
export class StateSplitter {
  private pending = "";
  private shown = "";
  private mode: "state" | "ledger" | null = null;
  private captured = "";

  /** 收一段模型输出，返回现在可以显示的正文 */
  push(chunk: string): string {
    if (this.mode !== null) {
      this.captured += chunk;
      return "";
    }
    const text = this.pending + chunk;
    const stateAt = text.indexOf(STATE_OPEN);
    const ledgerAt = text.indexOf(LEDGER_OPEN);
    const hitLedger = ledgerAt >= 0 && (stateAt < 0 || ledgerAt < stateAt);
    const hitState = stateAt >= 0 && !hitLedger;
    if (hitLedger) {
      this.mode = "ledger";
      this.captured = text.slice(ledgerAt + LEDGER_OPEN.length);
      this.pending = "";
      return this.show(text.slice(0, ledgerAt));
    }
    if (hitState) {
      this.mode = "state";
      this.captured = text.slice(stateAt + STATE_OPEN.length);
      this.pending = "";
      return this.show(text.slice(0, stateAt));
    }
    const keep = partialTagLength(text);
    this.pending = text.slice(text.length - keep);
    return this.show(text.slice(0, text.length - keep));
  }

  /** 收完以后：剩下的正文、去掉首尾空白的完整正文，以及隐藏交接单/旧指令块原文 */
  finish(): {
    readonly rest: string;
    readonly narrative: string;
    readonly block: string | null;
    readonly ledger: string | null;
  } {
    const rest = this.mode === null ? this.show(this.pending) : "";
    this.pending = "";
    if (this.mode === "ledger") {
      const inner = this.captured.includes(LEDGER_CLOSE)
        ? this.captured.slice(0, this.captured.indexOf(LEDGER_CLOSE))
        : this.captured;
      const trimmed = inner.trim().slice(0, LEDGER_MAX_CHARS);
      return { rest, narrative: this.shown.trim(), block: null, ledger: trimmed || null };
    }
    if (this.mode === "state") {
      const block = this.captured.includes(STATE_CLOSE)
        ? this.captured.slice(0, this.captured.indexOf(STATE_CLOSE))
        : this.captured;
      return { rest, narrative: this.shown.trim(), block, ledger: null };
    }
    return { rest, narrative: this.shown.trim(), block: null, ledger: null };
  }

  private show(text: string): string {
    this.shown += text;
    return text;
  }
}

/** text 末尾有多少个字符可能是 <state> 或 <ledger> 的开头 */
function partialTagLength(text: string): number {
  let maxKeep = 0;
  for (const tag of [STATE_OPEN, LEDGER_OPEN]) {
    for (let n = Math.min(tag.length - 1, text.length); n > maxKeep; n -= 1) {
      if (tag.startsWith(text.slice(text.length - n))) {
        maxKeep = n;
        break;
      }
    }
  }
  return maxKeep;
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

/** 整包语法修复时，逐笔核对原文中的余额和增减（兼容按域分桶 cash 与旧版 eddies）。跳过证据字符串内的数字。 */
export function preservesCashEntries(raw: string, repaired: ExtractShape): boolean {
  const actual: string[] = [];
  for (const row of repaired.narrativeChanges.updates) {
    if (row.target.kind !== "economy") continue;
    const set = objectOf(row.set);
    if (typeof set?.eddies === "number") actual.push(`set:${set.eddies}`);
    const delta = "delta" in row ? objectOf(row.delta) : undefined;
    if (typeof delta?.eddies === "number") actual.push(`delta:${delta.eddies}`);
  }
  // 新版分桶格式："cash": { "balance": ..., "deltas": [{ "delta": ... }] }
  if (/"cash"\s*:/.test(raw) && !/"eddies"\s*:/.test(raw)) {
    const expected: string[] = [];
    const tokens = /"(balance|delta)"\s*:\s*("[^"\\]*"|[^},\s"]+)|"(?:[^"\\]|\\.)*"/g;
    for (const [, key, value] of raw.matchAll(tokens)) {
      if (!key || !value || value === "null") continue;
      const amount = cashAmount(value.startsWith('"') ? value.slice(1, -1) : value);
      if (amount === undefined) return false;
      expected.push(`${key === "balance" ? "set" : "delta"}:${amount}`);
    }
    return expected.length === actual.length && expected.every((entry, i) => entry === actual[i]);
  }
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

/** 原生结构的可选字段为 null，稀疏/普通 JSON 可直接省略。兼容按域分桶新版协议与旧版 narrativeChanges。 */
export function readExtractShape(value: unknown): ShapeResult {
  const input = objectOf(value);
  if (!input) return { ok: false, error: "抽取结果应为一个 JSON 对象" };
  const raw = extractEnvelope(input);
  if (isBucketedExtractWire(raw)) {
    const normalizedInput = normalizeBucketedWireInput(raw, cashAmount);
    const wireNormalized = extractWireContract.normalize(normalizedInput);
    const native = extractWireContract.schema.safeParse(wireNormalized);
    const decoded = native.success
      ? ExtractWireDocSchema.safeParse(extractWireContract.decode(native.data))
      : ExtractWireDocSchema.safeParse(normalizedInput);
    if (decoded.success) {
      const converted = wireDocToNarrativeExtract(decoded.data);
      const finalParsed = NarrativeExtractDocSchema.safeParse(converted);
      if (finalParsed.success) return { ok: true, extract: finalParsed.data };
      return {
        ok: false,
        error: `正文变化集格式有误，${issueText(finalParsed.error)}`,
        issues: finalParsed.error.issues,
        repairInput: normalizedInput,
      };
    }
    let repairInput: unknown = normalizedInput;
    const issues = native.success ? decoded.error.issues : native.error.issues;
    if (!native.success) {
      for (const detail of issues) {
        repairInput = syncNormalizedArrayParents(repairInput, wireNormalized, detail.path);
      }
    }
    return {
      ok: false,
      error: `正文变化集格式有误，${issueText({ issues })}`,
      issues,
      repairInput: objectOf(repairInput) ?? normalizedInput,
    };
  }
  const changes = objectOf(raw.narrativeChanges);
  if (!changes) return { ok: false, error: "缺少变化分桶或 narrativeChanges 对象" };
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
