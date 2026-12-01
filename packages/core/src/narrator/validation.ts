import type { z } from "zod";
import { issueText } from "./block";
import { jsonSchemaOf, schemaDoc } from "./doc";
import { estimateTokens } from "./prompts/layers";

export type RepairStage =
  | "judge"
  | "extract"
  | "extract-rules"
  | "offscreen-macro"
  | "offscreen-social";
export const REPAIR_INPUT_TOKENS = 8_000;
export const REPAIR_OUTPUT_TOKENS = 2_048;

/** 每阶段允许最多 2 次修复（避免一次顶层 JSON 修补直接耗尽后续条目/规则校验预算）。 */
export const MAX_STAGE_REPAIRS = 2;

export class RepairBudget {
  private readonly counts = new Map<RepairStage, number>();

  claim(stage: RepairStage, input: string, inputLimit = REPAIR_INPUT_TOKENS): string | undefined {
    const used = this.counts.get(stage) ?? 0;
    if (used >= MAX_STAGE_REPAIRS) return "本阶段的修复额度已用完";
    if (estimateTokens(input) > inputLimit) return "修复内容超出输入预算";
    this.counts.set(stage, used + 1);
    return undefined;
  }
}

export interface ValidationEntry {
  readonly key: string;
  readonly raw: unknown;
  readonly schema: z.ZodType;
  /** 关键账目优先，避免可选内容先耗尽修复上下文。 */
  readonly priority?: number;
}

export interface ValidationFailure {
  readonly entry: ValidationEntry;
  readonly reason: string;
}

const BATCH_TASK = `下面是同一阶段中格式不合法的条目。只修字段格式，不改原意、不补充事实；文本字段超出字数上限时，保留原意精简到上限以内。
只返回 {"fixes":[{"key":"原样的条目键","value":修好的条目}]}。
只允许修列出的条目，每个 key 最多一次；修不了的省略。不得返回或改动其他条目。`;

/**
 * 按条目对应的 JSON Schema 做无歧义、零语义漂移的标量类型规整：
 * - schema 期望 integer/number，模型写了纯数字字符串（如 "15"）时转为数字；
 * - schema 期望 boolean，模型写了 "true"/"false" 时转为布尔值；
 * - 其余情况原样保留，由 Zod 严格校验或进入批量格式修复。
 * 强模型直接通过首轮 safeParse，不会触发此函数（零额外开销、零副作用）。
 */
function coerceByJsonSchema(raw: unknown, schema: Record<string, unknown>): unknown {
  if (raw === null || raw === undefined) return raw;
  const types = Array.isArray(schema.type)
    ? (schema.type as unknown[])
    : schema.type !== undefined
      ? [schema.type]
      : [];
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (types.includes("boolean") && !types.includes("string")) {
      if (trimmed === "true") return true;
      if (trimmed === "false") return false;
    }
    if ((types.includes("integer") || types.includes("number")) && !types.includes("string")) {
      if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
        const num = Number(trimmed);
        if (Number.isFinite(num)) {
          if (types.includes("integer") && !types.includes("number")) {
            if (Number.isInteger(num)) return num;
          } else {
            return num;
          }
        }
      }
    }
    return raw;
  }
  if (Array.isArray(raw)) {
    const itemSchema = schema.items;
    if (itemSchema && typeof itemSchema === "object" && !Array.isArray(itemSchema)) {
      return raw.map((item) => coerceByJsonSchema(item, itemSchema as Record<string, unknown>));
    }
    return raw;
  }
  if (typeof raw === "object") {
    const props = schema.properties;
    if (props && typeof props === "object" && !Array.isArray(props)) {
      const propMap = props as Record<string, unknown>;
      let changed = false;
      const out: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
        const propSchema = propMap[key];
        if (propSchema && typeof propSchema === "object" && !Array.isArray(propSchema)) {
          const next = coerceByJsonSchema(value, propSchema as Record<string, unknown>);
          if (next !== value) changed = true;
          out[key] = next;
        } else {
          out[key] = value;
        }
      }
      return changed ? out : raw;
    }
  }
  return raw;
}

function trySafeParse(schema: z.ZodType, raw: unknown) {
  const first = schema.safeParse(raw);
  if (first.success) return first;
  const coerced = coerceByJsonSchema(raw, jsonSchemaOf(schema) as Record<string, unknown>);
  if (coerced === raw) return first;
  const second = schema.safeParse(coerced);
  return second.success ? second : first;
}

/** 已合法的条目保持不变；全部错误只发一个批次，超额或修复失败继续保留错误供结算拦截。 */
export async function validateEntries(
  entries: readonly ValidationEntry[],
  repair: (task: string, raw: string) => Promise<unknown>,
): Promise<{
  readonly values: ReadonlyMap<string, unknown>;
  readonly failures: readonly ValidationFailure[];
  readonly repaired: readonly string[];
}> {
  const values = new Map<string, unknown>();
  const invalid: ValidationFailure[] = [];
  for (const entry of entries) {
    const result = trySafeParse(entry.schema, entry.raw);
    if (result.success) values.set(entry.key, result.data);
    else invalid.push({ entry, reason: issueText(result.error) });
  }
  const selected = new Map<string, ValidationEntry>();
  const batch: { key: string; raw: unknown; error: string; format: string }[] = [];
  for (const { entry, reason } of [...invalid].sort(
    (a, b) => (b.entry.priority ?? 0) - (a.entry.priority ?? 0),
  )) {
    const candidate = {
      key: entry.key,
      raw: entry.raw,
      error: reason,
      format: schemaDoc(entry.schema),
    };
    // 预留系统说明和任务外壳，实际发出前仍由 RepairBudget 检查完整内容。
    if (
      estimateTokens(`${BATCH_TASK}\n${JSON.stringify([...batch, candidate])}`) >
      REPAIR_INPUT_TOKENS - 300
    )
      continue;
    batch.push(candidate);
    selected.set(entry.key, entry);
  }
  const repaired: string[] = [];
  if (batch.length > 0) {
    const result = await repair(BATCH_TASK, JSON.stringify(batch));
    const fixes =
      typeof result === "object" && result !== null && "fixes" in result ? result.fixes : undefined;
    if (Array.isArray(fixes)) {
      // 重复 key 含糊不清，整项拒绝；模型不能改动未提交的合法条目。
      const keys = fixes.map((fix: unknown) =>
        typeof fix === "object" && fix !== null && "key" in fix ? fix.key : undefined,
      );
      for (const fix of fixes) {
        if (typeof fix !== "object" || fix === null || typeof fix.key !== "string") continue;
        const entry = selected.get(fix.key);
        if (!entry || keys.filter((key) => key === fix.key).length !== 1) continue;
        const parsed = trySafeParse(entry.schema, fix.value);
        if (parsed.success) {
          values.set(entry.key, parsed.data);
          repaired.push(entry.key);
        }
      }
    }
  }
  return {
    values,
    repaired,
    failures: invalid.filter(({ entry }) => !values.has(entry.key)),
  };
}
