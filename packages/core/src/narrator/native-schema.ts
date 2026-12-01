type JsonSchema = Record<string, unknown>;

const MAPS = new Set(["properties", "$defs", "definitions", "patternProperties"]);
const CHILDREN = new Set([
  "items",
  "additionalProperties",
  "contains",
  "not",
  "if",
  "then",
  "else",
  "propertyNames",
]);
const ARRAYS = new Set(["anyOf", "oneOf", "allOf", "prefixItems"]);
const COMPOSITES = ["$ref", "anyOf", "oneOf", "allOf", "not", "if", "then", "else"];

function objectOf(value: unknown): JsonSchema | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonSchema)
    : undefined;
}

/** Visit schema nodes, never enum values, defaults or business property names. */
function mapNodes(node: JsonSchema, transform: (node: JsonSchema) => JsonSchema): JsonSchema {
  const output: JsonSchema = {};
  for (const [key, value] of Object.entries(node)) {
    const object = objectOf(value);
    if (MAPS.has(key) && object) {
      output[key] = Object.fromEntries(
        Object.entries(object).map(([name, child]) => [
          name,
          objectOf(child) ? mapNodes(child as JsonSchema, transform) : child,
        ]),
      );
    } else if (CHILDREN.has(key) && object) {
      output[key] = mapNodes(object, transform);
    } else if (ARRAYS.has(key) && Array.isArray(value)) {
      output[key] = value.map((child) =>
        objectOf(child) ? mapNodes(child as JsonSchema, transform) : child,
      );
    } else output[key] = value;
  }
  return transform(output);
}

/** Keep primitive types explicit for providers' structured-output subsets. */
function mergeNullable(node: JsonSchema): JsonSchema {
  const union = Array.isArray(node.anyOf) ? node.anyOf : undefined;
  if (union?.length === 2) {
    const nullIndex = union.findIndex(
      (entry) => objectOf(entry)?.type === "null" && Object.keys(entry).length === 1,
    );
    const other = nullIndex < 0 ? undefined : objectOf(union[1 - nullIndex]);
    const { anyOf: _union, ...rest } = node;
    if (
      other &&
      typeof other.type === "string" &&
      other.type !== "null" &&
      !COMPOSITES.some((key) => Object.hasOwn(other, key)) &&
      !(
        Object.hasOwn(other, "const") &&
        (Object.hasOwn(rest, "enum") || Object.hasOwn(other, "enum"))
      ) &&
      !Object.keys(other).some((key) => Object.hasOwn(rest, key))
    ) {
      node = { ...rest, ...other, type: [other.type, "null"] };
      if (Object.hasOwn(other, "const")) {
        node.enum = [other.const, null];
        delete node.const;
      } else if (Array.isArray(other.enum) && !other.enum.includes(null)) {
        node.enum = [...other.enum, null];
      }
    }
  }
  return node;
}

/** Share only repeated schemas whose references actually reduce serialized size. */
export function compactNativeSchema(schema: JsonSchema): JsonSchema {
  // Existing references may point inside a subtree that factoring would replace.
  // Resource/anchor boundaries can also change a moved reference's meaning.
  let scoped = false;
  mapNodes(schema, (node) => {
    if (
      ["$ref", "$id", "$anchor", "$dynamicAnchor", "$dynamicRef"].some((key) =>
        Object.hasOwn(node, key),
      )
    )
      scoped = true;
    return node;
  });
  if (scoped) return schema;
  const normalized = mapNodes(schema, mergeNullable);
  const { $defs: existing, ...initial } = normalized;
  let root: JsonSchema = initial;
  let definitions: JsonSchema = { ...objectOf(existing) };
  let size = JSON.stringify(normalized).length;
  for (let index = 0; index < 128; index += 1) {
    const counted = new Map<string, { node: JsonSchema; count: number }>();
    for (const part of [root, ...Object.values(definitions)]) {
      const object = objectOf(part);
      if (!object) continue;
      mapNodes(object, (node) => {
        if (typeof node.$ref === "string") return node;
        const key = JSON.stringify(node);
        const previous = counted.get(key);
        counted.set(key, { node, count: (previous?.count ?? 0) + 1 });
        return node;
      });
    }
    let name = index.toString(36);
    while (Object.hasOwn(definitions, name)) name = `_${name}`;
    const reference = { $ref: `#/$defs/${name}` };
    const referenceSize = JSON.stringify(reference).length;
    let best: { key: string; node: JsonSchema; gain: number } | undefined;
    for (const [key, candidate] of counted) {
      const gain =
        (candidate.count - 1) * key.length - candidate.count * referenceSize - name.length - 3;
      if (candidate.count > 1 && gain > (best?.gain ?? 0)) best = { key, ...candidate, gain };
    }
    if (!best) break;
    const selected = best;
    const replace = (node: JsonSchema) =>
      JSON.stringify(node) === selected.key ? reference : node;
    const nextRoot = mapNodes(root, replace);
    const nextDefinitions = Object.fromEntries(
      Object.entries(definitions).map(([key, value]) => [
        key,
        objectOf(value) ? mapNodes(value as JsonSchema, replace) : value,
      ]),
    );
    nextDefinitions[name] = selected.node;
    const nextSize = JSON.stringify({ ...nextRoot, $defs: nextDefinitions }).length;
    if (nextSize >= size) break;
    root = nextRoot;
    definitions = nextDefinitions;
    size = nextSize;
  }
  return Object.keys(definitions).length > 0 ? { ...root, $defs: definitions } : root;
}
