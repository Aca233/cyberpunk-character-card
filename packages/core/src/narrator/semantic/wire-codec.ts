import { z } from "zod";

export type JsonObject = Record<string, unknown>;

interface WireCodec {
  readonly schema: z.ZodType;
  decode(value: unknown): unknown;
  encode(value: unknown): unknown;
  normalize(value: unknown): unknown;
}

export function objectOf(value: unknown): JsonObject | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonObject)
    : undefined;
}

function isEmptyWireValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (Array.isArray(value)) return value.length === 0;
  const record = objectOf(value);
  return record !== undefined && Object.values(record).every(isEmptyWireValue);
}

export function jsonSchema(schema: z.ZodType): JsonObject {
  return z.toJSONSchema(schema, {
    io: "input",
    unrepresentable: "any",
    cycles: "throw",
    reused: "inline",
  }) as JsonObject;
}

function permitsNull(source: JsonObject): boolean {
  return (
    source.type === "null" ||
    (Array.isArray(source.type) && source.type.includes("null")) ||
    (Array.isArray(source.enum) && source.enum.includes(null)) ||
    [source.anyOf, source.oneOf].some(
      (union) => Array.isArray(union) && union.some((part) => permitsNull(part as JsonObject)),
    )
  );
}

/**
 * 递归封闭模型协议。动态键值表编码为 [{key,value}]，再确定性还原；
 * 不用 additionalProperties:true 或任意 JSON 字符串躲开原生约束。
 */
const wireCodecs = new Map<string, WireCodec>();

export function wireCodec(source: JsonObject): WireCodec {
  // 完全相同的业务子结构复用同一 schema 实例，原生 JSON Schema 可用 $defs 引用一次。
  // 描述、默认值、约束与字段顺序也参与键，绝不合并只有表面类型相同的不同语义字段。
  const key = JSON.stringify(source);
  const shared = key.length <= 40_000;
  const cached = shared ? wireCodecs.get(key) : undefined;
  if (cached) return cached;
  const codec = buildWireCodec(source);
  // 大型动态事实根由 contract 自身缓存；这里只保留有界的可复用子结构。
  if (shared) {
    if (wireCodecs.size >= 2048) wireCodecs.delete(wireCodecs.keys().next().value as string);
    wireCodecs.set(key, codec);
  }
  return codec;
}

function buildWireCodec(source: JsonObject): WireCodec {
  const unionKey = Array.isArray(source.anyOf)
    ? "anyOf"
    : Array.isArray(source.oneOf)
      ? "oneOf"
      : undefined;
  if (unionKey) {
    const options = (source[unionKey] as JsonObject[]).map(wireCodec);
    const schema = z.union(options.map((option) => option.schema) as [z.ZodType, ...z.ZodType[]]);
    return {
      schema: source.description ? schema.describe(String(source.description)) : schema,
      decode(value) {
        const option = options.find((candidate) => candidate.schema.safeParse(value).success);
        if (!option) throw new Error("正文变化集 联合字段未匹配任何已声明类型");
        return option.decode(value);
      },
      encode(value) {
        for (const option of options) {
          try {
            const encoded = option.encode(value);
            if (option.schema.safeParse(encoded).success) return encoded;
          } catch {
            // 原始值只匹配其中一个联合分支，继续核对其余已声明分支。
          }
        }
        throw new Error("正文变化集 夹具值未匹配任何已声明联合类型");
      },
      normalize(value) {
        if (schema.safeParse(value).success) return value;
        for (const option of options) {
          const candidate = option.normalize(value);
          if (option.schema.safeParse(candidate).success) return candidate;
        }
        return value;
      },
    };
  }
  const properties = objectOf(source.properties);
  const additional = objectOf(source.additionalProperties);
  if (source.type === "object" && additional && !properties) {
    const item = wireCodec(additional);
    const keySource = objectOf(source.propertyNames);
    if (
      Array.isArray(keySource?.enum) &&
      keySource.enum.every((key) => typeof key === "string") &&
      !permitsNull(additional)
    ) {
      const keys = keySource.enum as string[];
      const allowed = new Set(keys);
      return {
        schema: z
          .strictObject(Object.fromEntries(keys.map((key) => [key, item.schema.nullable()])))
          .describe(String(source.description ?? "固定键值表；未设置的键写 null")),
        decode(value) {
          const record = value as JsonObject;
          return Object.fromEntries(
            keys
              .filter((key) => record[key] !== null)
              .map((key) => [key, item.decode(record[key])]),
          );
        },
        encode(value) {
          const record = value as JsonObject;
          if (Object.keys(record).some((key) => !allowed.has(key)))
            throw new Error("正文变化集 固定键值表出现未声明的键");
          return Object.fromEntries(
            keys.map((key) => [key, Object.hasOwn(record, key) ? item.encode(record[key]) : null]),
          );
        },
        normalize(value) {
          const record = objectOf(value);
          if (!record) return value;
          const out: JsonObject = { ...record };
          for (const key of keys) {
            if (!Object.hasOwn(out, key) || out[key] === undefined) out[key] = null;
            else if (out[key] !== null) out[key] = item.normalize(out[key]);
          }
          return out;
        },
      };
    }
    const keySchema = keySource ? z.fromJSONSchema(keySource) : z.string();
    return {
      schema: z
        .array(z.strictObject({ key: keySchema, value: item.schema }))
        .describe(`${String(source.description ?? "键值表")}；用 key/value 条目列表，key 不得重复`),
      decode(value) {
        const output: JsonObject = Object.create(null) as JsonObject;
        for (const entry of value as { key: string; value: unknown }[]) {
          if (Object.hasOwn(output, entry.key))
            throw new Error(`正文变化集 键值表重复键：${entry.key}`);
          Object.defineProperty(output, entry.key, {
            value: item.decode(entry.value),
            enumerable: true,
            writable: true,
            configurable: true,
          });
        }
        return output;
      },
      encode: (value) =>
        Object.entries(value as JsonObject).map(([key, entry]) => ({
          key,
          value: item.encode(entry),
        })),
      normalize(value) {
        if (!Array.isArray(value)) return value;
        return value.map((entry) => {
          const rec = objectOf(entry);
          return rec && Object.hasOwn(rec, "value")
            ? { ...rec, value: item.normalize(rec.value) }
            : entry;
        });
      },
    };
  }
  if (source.type === "object" || properties) {
    if (source.additionalProperties === true || additional) {
      throw new Error("正文变化集 不支持混合固定字段与开放字段；请先定义明确的业务结构");
    }
    const required = new Set(Array.isArray(source.required) ? source.required : []);
    const hidden = new Set(
      Object.entries(properties ?? {})
        .filter(([, shape]) => objectOf(shape)?.hideFromModelDoc === true)
        .map(([key]) => key),
    );
    for (const key of hidden) {
      if (required.has(key)) throw new Error(`正文变化集 内部字段 ${key} 不能是必填模型输入`);
    }
    const fields = Object.entries(properties ?? {})
      .filter(([key]) => !hidden.has(key))
      .map(([key, shape]) => {
        const field = shape as JsonObject;
        return {
          key,
          codec: wireCodec(field),
          required: required.has(key),
          nullable: permitsNull(field),
          hasRequiredChildren: Array.isArray(field.required) && field.required.length > 0,
        };
      });
    const shape = Object.fromEntries(
      fields.map(({ key, codec, required: needed }) => [
        key,
        needed ? codec.schema : codec.schema.nullable(),
      ]),
    );
    const schema = z.strictObject(shape);
    return {
      schema: source.description ? schema.describe(String(source.description)) : schema,
      decode(value) {
        const record = value as JsonObject;
        return Object.fromEntries(
          fields
            .filter(
              ({ key, required: needed, nullable }) =>
                record[key] !== undefined && !(record[key] === null && !needed && !nullable),
            )
            .map(({ key, codec }) => [key, codec.decode(record[key])]),
        );
      },
      encode(value) {
        const record = value as JsonObject;
        for (const key of hidden) {
          if (Object.hasOwn(record, key) && record[key] !== undefined)
            throw new Error(
              `正文变化集 不接收内部快照或界面字段 ${key}；夹具应通过内容目录提供内部数据，不能混入模型事实`,
            );
        }
        return Object.fromEntries(
          fields.map(({ key, codec, required: needed, nullable }) => [
            key,
            record[key] === undefined && (!needed || nullable) ? null : codec.encode(record[key]),
          ]),
        );
      },
      normalize(value) {
        const record = objectOf(value);
        if (!record) return value;
        const out: JsonObject = { ...record };
        for (const { key, codec, required: needed, nullable, hasRequiredChildren } of fields) {
          if (!Object.hasOwn(out, key) || out[key] === undefined) {
            if (!needed || nullable) out[key] = null;
          } else if (out[key] !== null) {
            const normalized = codec.normalize(out[key]);
            // 只清除缺少必填字段的空占位。set / delta 中的 [] 代表显式清空，须保留到校验阶段。
            out[key] =
              (!needed || nullable) &&
              hasRequiredChildren &&
              objectOf(normalized) !== undefined &&
              isEmptyWireValue(normalized) &&
              !codec.schema.safeParse(normalized).success
                ? null
                : normalized;
          }
        }
        return out;
      },
    };
  }
  if (source.type === "array") {
    const item = objectOf(source.items);
    if (!item) throw new Error("正文变化集 数组必须声明元素类型");
    const codec = wireCodec(item);
    let schema = z.array(codec.schema);
    if (typeof source.minItems === "number") schema = schema.min(source.minItems);
    if (typeof source.maxItems === "number") schema = schema.max(source.maxItems);
    return {
      schema: source.description ? schema.describe(String(source.description)) : schema,
      decode: (value) => (value as unknown[]).map((entry) => codec.decode(entry)),
      encode: (value) => (value as unknown[]).map((entry) => codec.encode(entry)),
      normalize: (value) => {
        if (value === null || value === undefined) return [];
        // 弱模型常把单条操作对象直接写成 {...} 而忘包外层数组，无损包成单元素数组
        if (!Array.isArray(value)) return [codec.normalize(value)];
        return value.map((entry) => codec.normalize(entry));
      },
    };
  }
  if (source.type === undefined && source.const === undefined && source.enum === undefined) {
    throw new Error("正文变化集 不允许没有类型声明的开放值");
  }
  // 内核默认值只在解码后由原始业务 schema 应用；wire 层不能变成可省略字段。
  const primitive = { ...source };
  delete primitive.default;
  const schema = z.fromJSONSchema(primitive);
  return {
    schema,
    decode: (value) => value,
    encode: (value) => value,
    normalize: (value) => {
      if (primitive.type === "boolean" && typeof value === "string") {
        const lower = value.trim().toLowerCase();
        if (lower === "true") return true;
        if (lower === "false") return false;
      }
      if (
        (primitive.type === "integer" || primitive.type === "number") &&
        typeof value === "string" &&
        value.trim() !== ""
      ) {
        const n = Number(value.trim());
        if (Number.isFinite(n)) return n;
      }
      if (typeof value === "string" && Array.isArray(primitive.enum)) {
        const trimmed = value.trim();
        if (primitive.enum.includes(trimmed)) return trimmed;
      }
      return value;
    },
  };
}
