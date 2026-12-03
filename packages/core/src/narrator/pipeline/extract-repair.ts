import { preservesRepairContainerValue } from "../repair-preservation";

type JsonPath = readonly (string | number)[];
type JsonRecord = Record<string, unknown>;

export interface ExtractRepairPath {
  readonly path: JsonPath;
  readonly removable: boolean;
}

export interface RootDomainRepairPlan {
  readonly domains: readonly string[];
  accepts(repaired: unknown): boolean;
}

function recordOf(value: unknown): JsonRecord | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonRecord)
    : undefined;
}

function copyJson(value: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(value)) as unknown;
  } catch {
    return undefined;
  }
}

/** Empty command envelopes have no effect; entries inside a real command array stay exact. */
function emptyEnvelope(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (Array.isArray(value)) return value.length === 0;
  const record = recordOf(value);
  return record !== undefined && Object.keys(record).length === 0;
}

function emptyDomain(value: unknown): boolean {
  if (emptyEnvelope(value)) return true;
  const record = recordOf(value);
  return record !== undefined && Object.values(record).every(emptyEnvelope);
}

function samePath(a: JsonPath, b: JsonPath): boolean {
  return a.length === b.length && a.every((part, index) => part === b[index]);
}

function atPath(value: unknown, path: JsonPath): unknown {
  let current = value;
  for (const part of path) {
    if (Array.isArray(current)) {
      if (typeof part !== "number" || !Number.isInteger(part) || part < 0) return undefined;
      current = current[part];
    } else {
      const record = recordOf(current);
      if (!record || typeof part !== "string" || !Object.hasOwn(record, part)) return undefined;
      current = record[part];
    }
  }
  return current;
}

function scalar(value: unknown): boolean {
  return value === null || typeof value !== "object";
}

/**
 * Container repairs only change singleton wrapping and schema null placeholders;
 * scalar error leaves remain locally repairable without opening sibling fields.
 */
export function preservesExtractPatchValue(before: unknown, after: unknown): boolean {
  return scalar(before) || preservesRepairContainerValue(before, after);
}

function sameJson(
  before: unknown,
  after: unknown,
  leaves: readonly JsonPath[] = [],
  path: JsonPath = [],
  allowEmpty = false,
): boolean {
  if (leaves.some((leaf) => samePath(leaf, path))) return scalar(before) && scalar(after);
  if (allowEmpty && emptyEnvelope(before) && emptyEnvelope(after)) return true;
  if (Array.isArray(before) || Array.isArray(after)) {
    return (
      Array.isArray(before) &&
      Array.isArray(after) &&
      before.length === after.length &&
      before.every((entry, index) => sameJson(entry, after[index], leaves, [...path, index], false))
    );
  }
  const a = recordOf(before);
  const b = recordOf(after);
  if (!a || !b) return before === after;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    if (!sameJson(a[key], b[key], leaves, [...path, key], allowEmpty)) return false;
  }
  return true;
}

function sameDomain(before: unknown, after: unknown): boolean {
  const a = recordOf(before);
  const b = recordOf(after);
  if (!a || !b) return false;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of keys) {
    if (emptyEnvelope(a[key]) && emptyEnvelope(b[key])) continue;
    if (!sameJson(a[key], b[key])) return false;
  }
  return true;
}

/**
 * A full-schema repair may relocate an enabled root domain, but cannot rewrite its commands.
 * Existing fact indices preserve afterPrevious/atomicWithPrevious semantics. Strict decoding
 * and narrative evidence validation remain the caller's responsibility.
 */
export function planRootDomainRepair(
  original: unknown,
  paths: readonly ExtractRepairPath[],
  factDomains: Iterable<string>,
  normalize: (value: unknown) => unknown,
): RootDomainRepairPlan | undefined {
  const before = recordOf(copyJson(original));
  if (!before || !Array.isArray(before.facts)) return undefined;
  const oldFacts = before.facts;
  const enabled = new Set(factDomains);
  const domains: string[] = [];
  const leaves: JsonPath[] = [];
  for (const { path, removable } of paths) {
    if (
      path.length === 0 ||
      path.some((part) => part === "__proto__" || part === "constructor" || part === "prototype")
    )
      return undefined;
    const value = atPath(before, path);
    if (removable) {
      if (emptyEnvelope(value)) continue;
      const domain = path[0];
      if (
        path.length !== 1 ||
        typeof domain !== "string" ||
        !enabled.has(domain) ||
        !recordOf(value)
      )
        return undefined;
      if (!domains.includes(domain)) domains.push(domain);
    } else {
      // The only editable leaf inside an existing fact is a separately reported bad quote.
      if (
        path[0] === "facts" &&
        !(
          path.length === 3 &&
          typeof path[1] === "number" &&
          Number.isInteger(path[1]) &&
          path[1] >= 0 &&
          path[1] < oldFacts.length &&
          path[2] === "evidence"
        )
      )
        return undefined;
      if (!scalar(value)) return undefined;
      leaves.push([...path]);
    }
  }
  if (domains.length === 0) return undefined;

  const payloads = new Map<string, unknown>();
  try {
    for (const domain of domains) {
      const normalized = recordOf(normalize({ facts: [{ [domain]: copyJson(before[domain]) }] }));
      const facts = normalized?.facts;
      const normalizedFact = Array.isArray(facts) ? recordOf(facts[0]) : undefined;
      const payload = copyJson(normalizedFact?.[domain]);
      if (!recordOf(payload) || emptyDomain(payload)) return undefined;
      payloads.set(domain, payload);
    }
  } catch {
    return undefined;
  }
  const domainSet = new Set(domains);
  const metadata = Object.fromEntries(
    Object.entries(before).filter(([key]) => key !== "facts" && !domainSet.has(key)),
  );

  return {
    domains: Object.freeze([...domains]),
    accepts(repaired) {
      const after = recordOf(repaired);
      if (!after || !Array.isArray(after.facts)) return false;
      const facts = after.facts;
      if (facts.length !== oldFacts.length + domains.length) return false;
      for (const [index, previous] of oldFacts.entries()) {
        if (!sameJson(previous, facts[index], leaves, ["facts", index])) return false;
      }
      const remaining = new Set(domains);
      for (const raw of facts.slice(oldFacts.length)) {
        const fact = recordOf(raw);
        if (
          !fact ||
          typeof fact.evidence !== "string" ||
          fact.evidence.trim() === "" ||
          !Array.isArray(fact.causedBy) ||
          fact.causedBy.length !== 0 ||
          fact.dependsOnMainAction !== false ||
          fact.afterPrevious !== false ||
          fact.atomicWithPrevious !== false
        )
          return false;
        const moved = domains.filter((domain) => !emptyDomain(fact[domain]));
        if (moved.length !== 1) return false;
        const domain = moved[0];
        if (!domain || !remaining.delete(domain) || !sameDomain(payloads.get(domain), fact[domain]))
          return false;
        for (const [key, value] of Object.entries(fact)) {
          if (
            key !== domain &&
            key !== "evidence" &&
            key !== "causedBy" &&
            key !== "dependsOnMainAction" &&
            key !== "afterPrevious" &&
            key !== "atomicWithPrevious" &&
            !emptyEnvelope(value) &&
            !(enabled.has(key) && emptyDomain(value))
          )
            return false;
        }
      }
      if (remaining.size !== 0) return false;
      for (const domain of domains) if (!emptyEnvelope(after[domain])) return false;
      const afterMetadata = Object.fromEntries(
        Object.entries(after).filter(([key]) => key !== "facts" && !domainSet.has(key)),
      );
      return sameJson(metadata, afterMetadata, leaves, [], true);
    },
  };
}
