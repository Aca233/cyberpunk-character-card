export type JsonObject = Record<string, unknown>;

export function objectOf(value: unknown): JsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("领域状态应为对象");
  }
  return value as JsonObject;
}

export function equalDomainValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every(
      (key) => Object.hasOwn(b, key) && equalDomainValue(Reflect.get(a, key), Reflect.get(b, key)),
    )
  );
}

const frozenJson = new WeakSet<object>();

/** Identity is reusable only for immutable data, never for getters or shallow-frozen inputs. */
export function isFrozenJson(value: unknown, visiting = new WeakSet<object>()): boolean {
  if (typeof value !== "object" || value === null) {
    return (
      value === null ||
      typeof value === "string" ||
      typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value))
    );
  }
  if (frozenJson.has(value)) return true;
  if (!Object.isFrozen(value) || visiting.has(value)) return false;
  const array = Array.isArray(value);
  const prototype = Object.getPrototypeOf(value);
  if (
    array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null
  ) {
    return false;
  }
  const keys = Reflect.ownKeys(value);
  if (array && keys.length !== value.length + 1) return false;
  visiting.add(value);
  for (const key of keys) {
    if (typeof key !== "string") return false;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !("value" in descriptor)) return false;
    if (array && key === "length") continue;
    if (
      !descriptor.enumerable ||
      (array && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= value.length)) ||
      !isFrozenJson(descriptor.value, visiting)
    ) {
      return false;
    }
  }
  visiting.delete(value);
  frozenJson.add(value);
  return true;
}

export function copyDomainValue<T>(value: T): T {
  if (isFrozenJson(value)) return value;
  if (Array.isArray(value)) return value.map(copyDomainValue) as T;
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, copyDomainValue(item)]),
    ) as T;
  }
  return value;
}

export function freezeValue<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    if (isFrozenJson(value)) return value;
    for (const item of Object.values(value)) freezeValue(item);
    Object.freeze(value);
  }
  return value;
}

export function omitKeys(value: JsonObject, keys: readonly string[]): JsonObject {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
}
