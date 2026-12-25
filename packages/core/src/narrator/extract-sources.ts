import { equalDomainValue } from "../domains/values";
import { type ExtractDomain, ExtractDomainSchema } from "./extract-wire";
import type { NarrativeChangeSet } from "./narrative-schema";

// 反查仅用于按原断点重开协议、逐项核对补查结果；不能据此授权任何状态写入。
type EntityKind =
  | NarrativeChangeSet["updates"][number]["target"]["kind"]
  | NarrativeChangeSet["creates"][number]["kind"]
  | NarrativeChangeSet["removals"][number]["target"]["kind"];

export const domainByKind = {
  world: "world",
  deadline: "world",
  place: "world",
  site: "world",
  economy: "cash",
  npc: "people",
  tie: "people",
  health: "body",
  injury: "body",
  symptom: "body",
  cyberware: "body",
  psychosis: "body",
  rest: "body",
  item: "items",
  holding: "items",
  placement: "items",
  equipment: "items",
  part: "items",
  shopStock: "items",
  combat: "combat",
  foe: "combat",
  job: "society",
  message: "society",
  faction: "society",
  heat: "society",
  trauma: "society",
  vehicle: "society",
  trip: "society",
  character: "society",
  sidegig: "society",
  ncpd: "society",
  arc: "society",
  nemesis: "society",
  home: "society",
  hacking: "netspace",
  shards: "netspace",
  braindance: "netspace",
} as const satisfies Record<EntityKind, ExtractDomain>;

export type Unresolved = NarrativeChangeSet["unresolved"][number];

export function pendingDomain(row: Unresolved): ExtractDomain | undefined {
  const target = row.target;
  if (!target) return;
  if (target.kind === "uncovered") return ExtractDomainSchema.safeParse(target.id).data;
  const kind = target.kind;
  if (Object.hasOwn(domainByKind, kind)) return domainByKind[kind as EntityKind];
  if (kind === "facts" || kind === "fact") return "facts";
  return ExtractDomainSchema.safeParse(kind).data;
}

/** 已确认的域用于冲突校正；补查只需待确认项，不让模型重写整包。 */
export function changeSources(changes: NarrativeChangeSet, prior?: NarrativeChangeSet) {
  // 补查时原封不动复述已确认项，不算为同域的另一个缺项补来了证据。
  const additions = <T>(rows: readonly T[], base?: readonly T[]) =>
    base?.length ? rows.filter((row) => !base.some((prev) => equalDomainValue(prev, row))) : rows;
  return [
    ...[
      ...additions(changes.updates, prior?.updates),
      ...additions(changes.removals, prior?.removals),
    ].map(({ target, evidence }) => ({
      domain: domainByKind[target.kind],
      id: target.id,
      evidence,
    })),
    ...additions(changes.creates, prior?.creates).map(({ kind, localId, evidence }) => ({
      domain: domainByKind[kind],
      id: `new:${localId}`,
      evidence,
    })),
    ...additions(changes.facts, prior?.facts).map((row) => ({
      domain: "facts" as const,
      id: row.action === "create" ? `new:${row.localId}` : row.id,
      evidence: row.value.evidence?.source === "narrative" ? [row.value.evidence.quote] : undefined,
    })),
  ];
}
