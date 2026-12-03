export type RepairPath = readonly (string | number)[];

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function samePath(a: RepairPath, b: RepairPath): boolean {
  return a.length === b.length && a.every((part, index) => part === b[index]);
}

/** Compare canonical payloads, allowing only the explicitly diagnosed fields to change. */
export function preservesRepairFields(
  before: unknown,
  after: unknown,
  paths: readonly RepairPath[],
  path: RepairPath = [],
): boolean {
  if (paths.some((allowed) => samePath(allowed, path))) return true;
  if (Object.is(before, after)) return true;
  if (Array.isArray(before) || Array.isArray(after)) {
    return (
      Array.isArray(before) &&
      Array.isArray(after) &&
      before.length === after.length &&
      before.every((value, index) =>
        preservesRepairFields(value, after[index], paths, [...path, index]),
      )
    );
  }
  const a = recordOf(before);
  const b = recordOf(after);
  if (!a || !b) return false;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((key) =>
    preservesRepairFields(a[key], b[key], paths, [...path, key]),
  );
}

interface RepairContainerAlignment {
  readonly value: unknown;
}

/** Retain declared leaves while following only lossless singleton wrapper changes. */
export function alignRepairContainerValue(
  before: unknown,
  after: unknown,
): RepairContainerAlignment | undefined {
  if (before === null || before === undefined)
    return Object.is(before, after) ? { value: before } : undefined;
  if (Array.isArray(before)) {
    if (!Array.isArray(after))
      return before.length === 1 ? alignRepairContainerValue(before[0], after) : undefined;
    if (before.length !== after.length) return undefined;
    const values: unknown[] = [];
    for (const [index, value] of before.entries()) {
      const aligned = alignRepairContainerValue(value, after[index]);
      if (!aligned) return undefined;
      values.push(aligned.value);
    }
    return { value: values };
  }
  if (Array.isArray(after)) {
    if (after.length !== 1) return undefined;
    const aligned = alignRepairContainerValue(before, after[0]);
    return aligned ? { value: [aligned.value] } : undefined;
  }
  const previous = recordOf(before);
  const next = recordOf(after);
  if (previous) {
    if (!next) return undefined;
    const entries: [string, unknown][] = [];
    for (const key of new Set([...Object.keys(previous), ...Object.keys(next)])) {
      // Only the caller's exact schema may prove that an added null is a placeholder.
      if (!Object.hasOwn(previous, key)) {
        if (next[key] !== null && next[key] !== undefined) return undefined;
        continue;
      }
      if (!Object.hasOwn(next, key)) return undefined;
      const aligned = alignRepairContainerValue(previous[key], next[key]);
      if (!aligned) return undefined;
      entries.push([key, aligned.value]);
    }
    return { value: Object.fromEntries(entries) };
  }
  if (next || after === null || after === undefined) return undefined;
  // The caller's exact schema decides whether coercion or trimming is lossless.
  return { value: before };
}

/** Container-only repairs cannot introduce, remove, or rewrite declared payload values. */
export function preservesRepairContainerValue(before: unknown, after: unknown): boolean {
  const aligned = alignRepairContainerValue(before, after);
  return aligned !== undefined && preservesRepairFields(aligned.value, after, []);
}
