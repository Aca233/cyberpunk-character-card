import type { z } from "zod";
import { issueText } from "./block";
import { jsonSchemaOf, schemaDoc } from "./doc";
import { estimateTokens } from "./prompts/layers";
import { alignRepairContainerValue, type RepairPath } from "./repair-preservation";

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
只允许修列出的条目中明确报错的字段，每个 key 最多一次；修不了的省略。可以返回完整条目或只含报错字段的局部对象，其余字段由代码保留原值；删除已报错的可选字段时省略该字段。不得通过改写身份、动作、金额或删除原有账目修复其他错误。`;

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
  return second;
}

function atRepairPath(value: unknown, path: RepairPath): unknown {
  let current = value;
  for (const part of path) {
    if (typeof current !== "object" || current === null || !Object.hasOwn(current, part))
      return undefined;
    current = Reflect.get(current, part);
  }
  return current;
}

function repairPath(parts: readonly PropertyKey[]): RepairPath | undefined {
  if (
    parts.some(
      (part) =>
        (typeof part !== "string" && typeof part !== "number") ||
        part === "__proto__" ||
        part === "constructor" ||
        part === "prototype",
    )
  )
    return undefined;
  return parts as RepairPath;
}

/** Union branch errors are relative; never grant an entire existing object as a repair leaf. */
function formatRepairPaths(
  original: unknown,
  issues: readonly z.ZodIssue[],
  prefix: RepairPath = [],
): readonly RepairPath[] | undefined {
  const paths: RepairPath[] = [];
  for (const issue of issues) {
    const path = repairPath([...prefix, ...issue.path]);
    if (!path) return undefined;
    const before = atRepairPath(original, path);
    if (issue.code === "invalid_union") {
      if (issue.errors.length === 0) {
        if (typeof before === "object" && before !== null) return undefined;
        paths.push(path);
        continue;
      }
      const candidates = issue.errors
        .map((errors) => formatRepairPaths(original, errors, path))
        .filter((candidate) => candidate !== undefined);
      if (candidates.length === 0) return undefined;
      // An incompatible scalar branch cannot open a valid object's sibling fields.
      const precise = candidates.filter((candidate) =>
        candidate.every((leaf) => leaf.length > path.length),
      );
      const selected = precise.length > 0 ? precise : candidates;
      const first = selected[0];
      if (!first) return undefined;
      if (
        !selected.every(
          (candidate) =>
            candidate.length === first.length &&
            candidate.every(
              (leaf, index) =>
                leaf.length === first[index]?.length &&
                leaf.every((part, offset) => part === first[index]?.[offset]),
            ),
        )
      )
        return undefined;
      paths.push(...first);
      continue;
    }
    if (issue.code === "unrecognized_keys") {
      for (const key of issue.keys) {
        const value = atRepairPath(original, [...path, key]);
        if (
          value !== null &&
          value !== undefined &&
          !(Array.isArray(value) && value.length === 0) &&
          !(typeof value === "object" && Object.keys(value).length === 0)
        )
          return undefined;
        const removable = repairPath([...path, key]);
        if (!removable) return undefined;
        paths.push(removable);
      }
      continue;
    }
    if (typeof before === "object" && before !== null) {
      // Wrong container types have no valid child fields. Size/refinement errors do.
      if (issue.code !== "invalid_type") return undefined;
      const actual = Array.isArray(before) ? "array" : "object";
      if (issue.expected === actual) return undefined;
    }
    paths.push(path);
  }
  return paths;
}

function copyRepairValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(copyRepairValue);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [key, copyRepairValue(child)]),
  );
}

/** A repaired leaf must stay with its original row when a model returns a reordered array. */
function reordersRepairRows(
  original: unknown,
  repaired: unknown,
  paths: readonly RepairPath[],
): boolean {
  const anchors = ["id", "type", "target", "with", "doc", "shop", "offer", "receipt"];
  for (const path of paths) {
    for (let offset = 0; offset < path.length; offset += 1) {
      const index = path[offset];
      if (typeof index !== "number") continue;
      const parent = path.slice(0, offset);
      const before = atRepairPath(original, parent);
      if (!Array.isArray(before) || before.length < 2) continue;
      for (const anchor of anchors) {
        const anchorPath = [...parent, index, anchor];
        if (
          paths.some(
            (allowed) =>
              allowed.length <= anchorPath.length &&
              allowed.every((part, i) => part === anchorPath[i]),
          )
        )
          continue;
        const previous = atRepairPath(original, anchorPath);
        const next = atRepairPath(repaired, anchorPath);
        if (
          typeof previous === "string" &&
          typeof next === "string" &&
          next !== previous &&
          before.some(
            (_, other) =>
              other !== index && atRepairPath(original, [...parent, other, anchor]) === next,
          )
        )
          return true;
      }
    }
  }
  return false;
}

/** Apply only diagnosed fixes to the original; unrelated model rewrites never enter the ledger. */
function repairedFormatValue(
  entry: ValidationEntry,
  rawRepair: unknown,
): { readonly value: unknown } | undefined {
  const original = coerceByJsonSchema(
    entry.raw,
    jsonSchemaOf(entry.schema) as Record<string, unknown>,
  );
  const invalid = entry.schema.safeParse(original);
  if (invalid.success) return { value: invalid.data };
  const paths = formatRepairPaths(original, invalid.error.issues);
  if (!paths || reordersRepairRows(original, rawRepair, paths)) return undefined;
  if (
    paths.every((path) => path.length > 0) &&
    (typeof rawRepair !== "object" ||
      rawRepair === null ||
      Array.isArray(rawRepair) !== Array.isArray(original))
  )
    return undefined;
  let patched = copyRepairValue(original);
  for (const path of paths) {
    const previous = atRepairPath(original, path);
    let replacement = atRepairPath(rawRepair, path);
    if (typeof previous === "object" && previous !== null) {
      const aligned = alignRepairContainerValue(previous, atRepairPath(rawRepair, path));
      if (!aligned) return undefined;
      replacement = aligned.value;
    }
    if (path.length === 0) {
      patched = copyRepairValue(replacement);
      continue;
    }
    const parent = atRepairPath(patched, path.slice(0, -1));
    const key = path.at(-1);
    if (typeof parent !== "object" || parent === null || key === undefined) return undefined;
    if (replacement === undefined) Reflect.deleteProperty(parent, key);
    else Reflect.set(parent, key, copyRepairValue(replacement));
  }
  const expected = trySafeParse(entry.schema, patched);
  return expected.success ? { value: expected.data } : undefined;
}

/** 报价修复只能补缺和规整标量，不能靠删除实体登记或改变已给条款取得合法格式。 */
function preservesOfferMeaning(before: unknown, after: unknown, schema: z.ZodType): boolean {
  if (typeof before !== "object" || before === null || !("type" in before)) return true;
  if (before.type !== "commerce.offer") return true;
  if (typeof after !== "object" || after === null) return false;
  const original = coerceByJsonSchema(before, jsonSchemaOf(schema) as Record<string, unknown>);
  if (typeof original !== "object" || original === null) return false;
  const same = (a: unknown, b: unknown): boolean => {
    if (typeof a === "string" && typeof b === "string") return a.trim() === b.trim();
    if (Object.is(a, b)) return true;
    if (Array.isArray(a))
      return Array.isArray(b) && a.length === b.length && a.every((entry, i) => same(entry, b[i]));
    if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) return false;
    return Object.entries(a).every(([key, value]) =>
      value === undefined ? true : Object.hasOwn(b, key) && same(value, Reflect.get(b, key)),
    );
  };
  const shape = "shape" in schema ? (schema.shape as Record<string, z.ZodType>) : undefined;
  const fields = [
    "type",
    "id",
    "seller",
    "kind",
    "action",
    "target",
    "price",
    "expiresAt",
    "replace",
    "part",
    "disposition",
    "tradeIn",
    "service",
    "weapon",
    "source",
    "slot",
    "lock",
    "conversion",
    "definition",
    "origin",
    "party",
  ];
  return fields.every((field) => {
    const value = Reflect.get(original, field);
    if (value === undefined) return true;
    const canonical = shape?.[field]?.safeParse(value);
    return (
      Object.hasOwn(after, field) &&
      same(canonical?.success ? canonical.data : value, Reflect.get(after, field))
    );
  });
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
  const rejected = new Map<string, string>();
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
        const candidate = repairedFormatValue(entry, fix.value);
        if (!candidate) {
          rejected.set(entry.key, "报错字段修正后仍不符合格式，原有账目已保留");
          continue;
        }
        if (!preservesOfferMeaning(entry.raw, candidate.value, entry.schema)) {
          rejected.set(entry.key, "格式修复删除或改写了原报价条款或实物登记，不能采用");
          continue;
        }
        values.set(entry.key, candidate.value);
        repaired.push(entry.key);
      }
    }
  }
  return {
    values,
    repaired,
    failures: invalid
      .filter(({ entry }) => !values.has(entry.key))
      .map((failure) => ({
        ...failure,
        reason: rejected.get(failure.entry.key) ?? failure.reason,
      })),
  };
}
