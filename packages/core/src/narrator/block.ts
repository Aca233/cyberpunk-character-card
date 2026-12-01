import { z } from "zod";
import { SceneMemoryUpdateSchema, SceneSummaryProposalSchema } from "../systems/memory/schema";
import { ActionOutcomesSchema } from "./action-preflight";
import { CashSettlementSchema } from "./cash-settlement";
import { EventPlanSchema } from "./event-plan";
import { ObservationSchema } from "./observations";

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

/** ④ 抽取格式：直接按事件分组内嵌 changes / messages，消除手数下标错位，业务字段逐条校验、整组结算。 */
export const ExtractDocSchema = z.object({
  events: z
    .array(EventPlanSchema)
    .describe(
      "必填事件清单，按发生顺序；每组直接内嵌同成同撤的 changes（以及可选 messages），依赖事件排在前面。普通现实回合必须至少包含一条会成功结算的 world 事件；只有不结算当前现实且无其他待记事项的闪回才可写 []",
    ),
  cashSettlement: CashSettlementSchema,
  actionOutcomes: ActionOutcomesSchema.optional().describe(
    "有【动作预检索引】时必须逐项回执；没有预检时省略或 []，不产生额外动作",
  ),
  observations: z
    .array(ObservationSchema)
    .optional()
    .describe(
      "可选的辅助人物观察备注，不参与结算成功判定。encounter 为现场人物，remote 为远程交流，mentioned 为仅提及，background 为背景路人；name 可用上下文称呼，evidence.quote 摘录相关正文。实际出场记账以 events 中的 npc/meet 指令为准",
    ),
  choices: z
    .array(ChoiceProposalSchema)
    .describe(
      `玩家角色接下来可采取的 2–4 个不同方向的行动或回应，最多 ${MAX_CHOICES} 个；正常回合（含对话进行中）都应给出，仅在玩家死亡或故事结束时写 []`,
    ),
  clutch: z
    .boolean()
    .optional()
    .describe(
      "正文停在生死瞬间时写 true：标记千钧一发的危机瞬间；只在实际发生危机时标记，不限制次数",
    ),
  sceneEnd: z.boolean().optional().describe("一场戏收尾、换地点或跳过一段时间时写 true"),
  sceneMemory: SceneMemoryUpdateSchema.describe(
    "每轮更新本场提要与锚点增量，保留事实与未兑现事项；不改写正文",
  ),
  summary: SceneSummaryProposalSchema.optional().describe(
    "收场时给整场摘要，结合此前场景记忆和本轮正文；未收场不写",
  ),
  pin: z.boolean().optional().describe("这一轮很重要、以后要记住时写 true"),
  dropped: z
    .array(z.string())
    .describe("考虑过但没抽的，每条写上原因，例如“只是打算，没发生”；没有写 []"),
});

/** 展示、建议与记忆元数据独立于必须原子结算的事件账目请求。 */
export const ExtractMetadataBatchSchema = ExtractDocSchema.omit({
  events: true,
  cashSettlement: true,
  actionOutcomes: true,
  dropped: true,
  sceneEnd: true,
  pin: true,
  clutch: true,
  sceneMemory: true,
}).strict();
export type ExtractMetadataBatch = z.infer<typeof ExtractMetadataBatchSchema>;

/**
 * 给 OpenAI 兼容端点发送原生 `json_schema` 时的安全结构：
 * 顶层所有固定字段都受严格 schema 约束，事件内的 `changes` 允许任意带 `type` 字段的指令对象（`additionalProperties: true`）。
 * 注：Gemini 的 `responseSchema` 会把只声明 `{ type }` 的 OBJECT 裁成仅允许 `type` 键，因此 Gemini 对带开放 `additionalProperties` 的 schema 会跳过 `responseSchema` 仅保留 `responseMimeType: "application/json"`。
 */
export const ExtractWireSchema = ExtractDocSchema.extend({
  events: z.array(
    EventPlanSchema.extend({
      changes: z.array(z.looseObject({ type: z.string() })),
    }),
  ),
});

/** 顶层字段只看类型；choices 与 events 内的每条指令再单独校验 */
const ExtractShapeSchema = z.object({
  choices: z.array(z.unknown()).optional().catch(undefined),
  events: z.unknown().optional(),
  cashSettlement: z.unknown().optional(),
  actionOutcomes: z.unknown().optional(),
  observations: z.unknown().optional(),
  clutch: z.boolean().optional().catch(undefined),
  sceneEnd: z.boolean().optional().catch(undefined),
  sceneMemory: z.unknown().optional(),
  summary: z.unknown().optional(),
  pin: z.boolean().optional().catch(undefined),
  dropped: z.array(z.unknown()).optional().catch(undefined),
});
export type ExtractShape = z.infer<typeof ExtractShapeSchema>;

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
 * - 转义字符串字面量内的裸换行/回车（弱模型常在长字符串里直接回车）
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
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: false, error: "找不到 JSON" };

  // 1. 直接就是合法 JSON（强模型零额外开销路径）
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    const direct = tryParseJson(trimmed);
    if (direct.ok) return direct;
  }

  // 2. 优先解析 markdown 代码块内的内容（若存在多个，倒序取最后一个合法块）
  const fenced: string[] = [];
  for (const match of raw.matchAll(/```(?:json)?\s*\n?([\s\S]*?)```/gi)) {
    if (match[1]?.trim()) fenced.push(match[1].trim());
  }
  for (let i = fenced.length - 1; i >= 0; i -= 1) {
    const block = fenced[i];
    if (!block) continue;
    const parsed = tryParseJson(block);
    if (parsed.ok) return parsed;
  }

  // 3. 去掉残留围栏标记与前缀思考标签，做括号配对扫描
  const stripped = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/```(?:json)?/gi, "")
    .trim();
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
  | { readonly ok: false; readonly error: string; readonly issues?: readonly z.ZodIssue[] };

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

export function readExtractShape(value: unknown): ShapeResult {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { ok: false, error: "抽取结果要是一个 JSON 对象" };
  }
  // 弱模型偶尔把事件直接写在顶层 changes 数组中，确定性包成单事件外壳（不改任何字段语义）
  const record = value as Record<string, unknown>;
  const normalizedValue =
    !("events" in record) && Array.isArray(record.changes)
      ? {
          ...record,
          events:
            record.changes.length > 0 ||
            (Array.isArray(record.messages) && record.messages.length > 0)
              ? [
                  {
                    id: "turn",
                    requires: [],
                    changes: record.changes,
                    ...(Array.isArray(record.messages) && record.messages.length > 0
                      ? { messages: record.messages }
                      : {}),
                  },
                ]
              : [],
        }
      : value;
  if (
    typeof normalizedValue !== "object" ||
    normalizedValue === null ||
    !("events" in normalizedValue) ||
    !Array.isArray((normalizedValue as { events?: unknown }).events)
  ) {
    return {
      ok: false,
      error: "抽取必须明确给出 events 事件数组；普通现实回合至少记一条 world，闪回才可为空",
    };
  }
  const parsed = ExtractShapeSchema.safeParse(normalizedValue);
  return parsed.success
    ? { ok: true, extract: parsed.data }
    : {
        ok: false,
        error: `抽取字段格式不正确：${issueText(parsed.error)}`,
        issues: parsed.error.issues,
      };
}

/** Zod 报错压成一行，给修复提示词和被丢弃的指令记录用 */
export function issueText(error: z.ZodError): string {
  return error.issues
    .map((i) => `${i.path.length > 0 ? i.path.join(".") : "根对象"}：${i.message}`)
    .join("；");
}
