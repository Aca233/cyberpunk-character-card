/** Provider grammar support is narrower than local JSON Schema validation. */
type JsonSchema = Record<string, unknown>;

const SCHEMA_CHILDREN = ["items", "additionalProperties", "not", "if", "then", "else"] as const;
const SCHEMA_ARRAYS = ["anyOf", "oneOf", "allOf", "prefixItems"] as const;
const SCHEMA_MAPS = ["properties", "$defs", "definitions", "patternProperties"] as const;

function objectOf(value: unknown): JsonSchema | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonSchema)
    : undefined;
}

interface SchemaSupport {
  readonly closed: boolean;
  readonly allRequired: boolean;
  readonly optional: number;
  readonly unions: number;
  readonly properties: number;
  readonly enumValues: number;
  readonly nameCharacters: number;
  readonly depth: number;
  readonly openAiCompatible: boolean;
}

/** Count schema nodes, not arbitrary annotation objects; never truncate a nested contract. */
export function jsonSchemaSupport(schema: JsonSchema): SchemaSupport {
  let closed = true;
  let allRequired = true;
  let optional = 0;
  let unions = 0;
  let properties = 0;
  let enumValues = 0;
  let nameCharacters = 0;
  let maxDepth = 0;
  let openAiCompatible = true;
  const ancestors = new Set<object>();
  const visit = (node: JsonSchema, depth: number, nesting = 0): void => {
    if (depth > 64 || ancestors.has(node)) {
      closed = false;
      return;
    }
    ancestors.add(node);
    const types = Array.isArray(node.type) ? node.type : [node.type];
    const nextNesting = nesting + (types.includes("object") || types.includes("array") ? 1 : 0);
    maxDepth = Math.max(maxDepth, nextNesting);
    const props = objectOf(node.properties);
    if (types.includes("object") || props) {
      if (node.additionalProperties !== false || !props) closed = false;
      const required = new Set(Array.isArray(node.required) ? node.required : []);
      properties += Object.keys(props ?? {}).length;
      nameCharacters += Object.keys(props ?? {}).reduce((total, key) => total + key.length, 0);
      for (const key of Object.keys(props ?? {})) {
        if (!required.has(key)) {
          allRequired = false;
          optional += 1;
        }
      }
    }
    if (Array.isArray(node.type) || Array.isArray(node.anyOf) || Array.isArray(node.oneOf)) {
      unions += 1;
    }
    if (
      [
        "allOf",
        "not",
        "dependentRequired",
        "dependentSchemas",
        "if",
        "then",
        "else",
        "patternProperties",
      ].some((key) => Object.hasOwn(node, key))
    ) {
      openAiCompatible = false;
    }
    if (Array.isArray(node.enum)) {
      enumValues += node.enum.length;
      const characters = node.enum.reduce<number>(
        (total, value) => total + (typeof value === "string" ? value.length : 0),
        0,
      );
      nameCharacters += characters;
      if (node.enum.length > 250 && characters > 15_000) openAiCompatible = false;
    }
    if (typeof node.const === "string") nameCharacters += node.const.length;
    const declared =
      typeof node.type === "string" ||
      Array.isArray(node.type) ||
      typeof node.$ref === "string" ||
      node.const !== undefined ||
      Array.isArray(node.enum) ||
      SCHEMA_ARRAYS.some((key) => Array.isArray(node[key]));
    if (!declared) closed = false;
    for (const key of SCHEMA_CHILDREN) {
      const child = objectOf(node[key]);
      if (child) visit(child, depth + 1, nextNesting);
    }
    for (const key of SCHEMA_ARRAYS) {
      if (!Array.isArray(node[key])) continue;
      for (const child of node[key]) {
        const shape = objectOf(child);
        if (shape) visit(shape, depth + 1, nextNesting);
      }
    }
    for (const key of SCHEMA_MAPS) {
      if (key === "$defs" || key === "definitions") {
        nameCharacters += Object.keys(objectOf(node[key]) ?? {}).reduce(
          (total, name) => total + name.length,
          0,
        );
      }
      for (const child of Object.values(objectOf(node[key]) ?? {})) {
        const shape = objectOf(child);
        if (shape) visit(shape, depth + 1, nextNesting);
      }
    }
    ancestors.delete(node);
  };
  visit(schema, 0);
  return {
    closed,
    allRequired,
    optional,
    unions,
    properties,
    enumValues,
    nameCharacters,
    depth: maxDepth,
    openAiCompatible,
  };
}

/** Optional/null semantics belong to the wire codec; the provider must not invent them. */
export function supportsOpenAiStrictSchema(schema: JsonSchema): boolean {
  const support = jsonSchemaSupport(schema);
  return (
    schema.type === "object" &&
    !Array.isArray(schema.anyOf) &&
    !Array.isArray(schema.oneOf) &&
    support.closed &&
    support.allRequired &&
    support.openAiCompatible &&
    support.depth <= 10 &&
    support.properties <= 5_000 &&
    support.enumValues <= 1_000 &&
    support.nameCharacters <= 120_000
  );
}

const ANTHROPIC_LOCAL_CONSTRAINTS = new Set([
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "maxItems",
  "uniqueItems",
  "minProperties",
  "maxProperties",
]);

/**
 * Anthropic's documented output_config.format grammar permits at most 24 optional
 * and 16 union parameters. Larger contracts retain prompt/local validation.
 * Unsupported bounds stay in field descriptions and are still checked locally.
 */
export function anthropicJsonSchema(schema: JsonSchema): JsonSchema | undefined {
  const support = jsonSchemaSupport(schema);
  if (!support.closed || support.optional > 24 || support.unions > 16) return undefined;
  let supported = true;
  const transform = (node: JsonSchema): JsonSchema => {
    const out: JsonSchema = {};
    const constraints: string[] = [];
    for (const [key, value] of Object.entries(node)) {
      if (["$schema", "modelDoc", "hideFromModelDoc"].includes(key)) continue;
      if (
        ANTHROPIC_LOCAL_CONSTRAINTS.has(key) ||
        (key === "minItems" && value !== 0 && value !== 1)
      ) {
        constraints.push(`${key}: ${JSON.stringify(value)}`);
        continue;
      }
      if (key === "pattern" && typeof value === "string" && /\\[1-9bB]|\(\?[=!<]/.test(value)) {
        constraints.push(`pattern: ${value}`);
        continue;
      }
      if (
        [
          "not",
          "if",
          "then",
          "else",
          "dependentSchemas",
          "patternProperties",
          "prefixItems",
        ].includes(key)
      ) {
        supported = false;
      }
      if ((SCHEMA_CHILDREN as readonly string[]).includes(key)) {
        const child = objectOf(value);
        out[key] = child ? transform(child) : value;
      } else if ((SCHEMA_ARRAYS as readonly string[]).includes(key) && Array.isArray(value)) {
        out[key] = value.map((child) => transform(child as JsonSchema));
      } else if ((SCHEMA_MAPS as readonly string[]).includes(key)) {
        out[key] = Object.fromEntries(
          Object.entries(objectOf(value) ?? {}).map(([name, child]) => [
            name,
            transform(child as JsonSchema),
          ]),
        );
      } else {
        out[key] = value;
      }
    }
    if (constraints.length > 0) {
      out.description = [node.description, `本地校验约束：${constraints.join("；")}`]
        .filter(Boolean)
        .join("；");
    }
    return out;
  };
  const output = transform(schema);
  return supported ? output : undefined;
}
