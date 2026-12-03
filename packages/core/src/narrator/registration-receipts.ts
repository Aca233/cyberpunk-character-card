import { stateOf } from "../domains";
import type { Command } from "../kernel/system";
import type { WorldState } from "../kernel/world";
import { CyberwareStateSchema, cyberwareCatalog } from "../systems/cyberware";
import { HealthStateSchema } from "../systems/health";
import { InventoryStateSchema } from "../systems/inventory/schema";
import { registry } from "../systems/registry";
import type { ExtractedCheckpointData, PreparedCheckpointData } from "./checkpoint";
import {
  classifyEventDependencies,
  type EventDependencyState,
  isGainOrProgressCommand,
} from "./event-blocking";
import { readEventPlan } from "./event-plan";
import {
  buildIdLookup,
  findIdRuleIssues,
  type IdLookup,
  normalizeChangeIds,
} from "./normalize-ids";
import { preservesRepairFields, type RepairPath } from "./repair-preservation";
import { commandRequiresReceipt, REQUIRED_RECEIPT_POLICIES } from "./semantic/bindings";
import { TensionSourceContext } from "./tension-source-validation";
import { validateEntries } from "./validation";

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function atPath(value: unknown, path: RepairPath): unknown {
  let current = value;
  for (const part of path) {
    if (typeof current !== "object" || current === null || !Object.hasOwn(current, part))
      return undefined;
    current = Reflect.get(current, part);
  }
  return current;
}

function retainOriginalIds(candidate: unknown, original: unknown, paths: readonly RepairPath[]) {
  const copy: unknown = JSON.parse(JSON.stringify(candidate));
  for (const path of paths) {
    const parent = atPath(copy, path.slice(0, -1));
    const key = path.at(-1);
    if (typeof parent !== "object" || parent === null || key === undefined) return undefined;
    Reflect.set(parent, key, atPath(original, path));
  }
  return copy;
}

/** Recover only format/ID repairs the live pipeline could actually have accepted. */
async function matchesReceipt(
  raw: unknown,
  receipt: Command,
  key: string,
  lookup: IdLookup,
  world: WorldState,
  data: Readonly<Record<string, unknown>>,
  sources?: TensionSourceContext,
): Promise<boolean> {
  const source = recordOf(raw);
  if (!source || source.type !== receipt.type) return false;
  const base = registry.commandSchema(receipt.type);
  if (!base) return false;
  const schema = sources?.schema(receipt, base) ?? base;
  const original = normalizeChangeIds(registry.normalizeProposal(source).value, lookup).value;
  const canonical = schema.safeParse(receipt);
  if (!canonical.success) return false;
  const paths = findIdRuleIssues(new Map([[key, original]]), lookup, world, data).issues.flatMap(
    (issue) => issue.paths,
  );
  const formatCandidate = retainOriginalIds(canonical.data, original, paths);
  if (formatCandidate === undefined) return false;
  const checked = await validateEntries([{ key, raw: original, schema }], async () => ({
    fixes: [{ key, value: formatCandidate }],
  }));
  const value = checked.values.get(key);
  if (value === undefined || !preservesRepairFields(value, canonical.data, paths)) return false;
  if (
    paths.some((path) => {
      const id = atPath(canonical.data, path);
      return typeof id !== "string" || id.trim().length === 0;
    })
  )
    return false;
  return (
    findIdRuleIssues(new Map([[key, canonical.data]]), lookup, world, data).issues.length === 0
  );
}

/** Old extracted snapshots are checked from receipts, never by replaying stateful commands. */
export async function restoredRegistrationIssue(
  extracted: ExtractedCheckpointData,
  originalWorld: WorldState,
  prepared: PreparedCheckpointData,
  data: Readonly<Record<string, unknown>>,
): Promise<string | undefined> {
  const plan = readEventPlan(extracted.shape.events);
  if (!plan.ok) return `原记账断点的事件协议无效：${plan.error}`;
  const protectedKinds = ["registration", "reinforcement"] as const;
  if (
    !plan.changes.some((command) =>
      protectedKinds.some((kind) => commandRequiresReceipt(command, kind)),
    )
  )
    return undefined;

  const lookup = buildIdLookup(originalWorld, data, [...plan.changes, ...extracted.accepted]);
  const entries = new Map<string, unknown>([
    ...plan.changes.map((raw, index) => [`changes[${index}]`, raw] as const),
    ...plan.messages.map(
      (raw, index) => [`messages[${index}]`, { ...recordOf(raw), type: "phone.receive" }] as const,
    ),
  ]);
  const accepted = extracted.accepted;
  const consumed = new Set<number>();
  const prior = new Map<string, EventDependencyState>();
  const setupIds: string[] = [];
  const actionFailure =
    prepared.rulingSpec?.kind === "blocked" ? prepared.rulingSpec.reason : undefined;
  const match = (raw: unknown, receipt: Command, key: string, sources?: TensionSourceContext) =>
    matchesReceipt(raw, receipt, key, lookup, originalWorld, data, sources);

  const setup = async (id: string, command: Command): Promise<void> => {
    setupIds.push(id);
    let index = -1;
    for (const [at, receipt] of accepted.entries()) {
      if (!consumed.has(at) && (await match(command, receipt, id))) {
        index = at;
        break;
      }
    }
    if (index < 0) prior.set(id, { status: "failed", reason: "原断点缺少前置步骤成功回执" });
    else {
      consumed.add(index);
      prior.set(id, { status: "applied" });
    }
  };
  if (prepared.trip)
    await setup("$travel", {
      type: "travel",
      to: prepared.trip.to.id,
      mode: prepared.trip.route.mode,
    });
  if (prepared.liveInput.replyTo !== undefined) {
    const text = prepared.liveInput.text.trim().slice(0, 300);
    await setup("$reply", {
      type: "phone.reply",
      id: prepared.liveInput.replyTo,
      ...(text === "" ? {} : { text }),
    });
  }
  if (prepared.sandevistanBoosted) {
    const installed = CyberwareStateSchema.parse(stateOf(originalWorld, "cyberware")).installed;
    const broken = new Set(HealthStateSchema.parse(stateOf(originalWorld, "health")).brokenChrome);
    const catalog = cyberwareCatalog(data);
    const boost = installed
      .filter((part) => !broken.has(part.id))
      .map((part) => catalog.get(part.id))
      .find((part) => part?.accelerator === true);
    const boostRows = new Set(
      (prepared.actionPreflight ?? []).flatMap((row, index) =>
        row.intent.kind === "boost" ? [index] : [],
      ),
    );
    const outcomes = Array.isArray(extracted.shape.actionOutcomes)
      ? extracted.shape.actionOutcomes
      : [];
    const executed = outcomes.some((raw) => {
      const row = recordOf(raw);
      return (
        row?.status === "executed" && typeof row.index === "number" && boostRows.has(row.index)
      );
    });
    if (boost && executed) await setup("$boost", { type: "cyberware.boost", id: boost.id });
  }

  const inventory = InventoryStateSchema.parse(stateOf(extracted.settledWorld, "inventory"));
  let sources = new TensionSourceContext(
    originalWorld,
    data,
    prior.get("$travel")?.status === "applied" ? prepared : undefined,
  );
  for (const event of plan.events) {
    const commands = event.entries.map((key) => entries.get(key));
    const required = protectedKinds.filter((kind) =>
      commands.some((command) => commandRequiresReceipt(command, kind)),
    );
    const requires = new Set(event.requires);
    if (requires.has("$action")) for (const id of setupIds) requires.add(id);
    if (
      prepared.trip &&
      commands.some((raw) => {
        const command = recordOf(raw);
        return (
          (command?.type === "world" && command.location !== undefined) ||
          ["trade", "gunsmith", "cyberware", "cyberware.service"].includes(String(command?.type))
        );
      })
    )
      requires.add("$travel");
    const dependency = classifyEventDependencies([...requires], prior, actionFailure);
    const fallbackBlocked =
      actionFailure !== undefined &&
      commands.some((raw) => recordOf(raw) && isGainOrProgressCommand(raw as Command));
    const nextSources = sources.fork();
    const sourceCheck =
      dependency?.blockedByAction === true || fallbackBlocked ? undefined : nextSources;
    const tentative = new Map<string, number>();
    const used = new Set(consumed);
    let valid = true;
    let droppedEntry = false;
    for (const key of event.entries) {
      const raw = entries.get(key);
      const type = recordOf(raw)?.type;
      const base = typeof type === "string" ? registry.commandSchema(type) : undefined;
      const schema = base ? (sourceCheck?.schema(raw, base) ?? base) : undefined;
      const normalized = schema
        ? normalizeChangeIds(registry.normalizeProposal(raw).value, lookup).value
        : raw;
      const checked = schema
        ? await validateEntries([{ key, raw: normalized, schema }], async () => ({ fixes: [] }))
        : undefined;
      if (!checked?.values.has(key)) valid = false;
      if (extracted.dropped.some((drop) => drop.where === key)) droppedEntry = true;
      let matched = false;
      for (const [index, receipt] of accepted.entries()) {
        if (!used.has(index) && (await match(raw, receipt, key, sourceCheck))) {
          used.add(index);
          tentative.set(key, index);
          nextSources.advance(receipt);
          matched = true;
          break;
        }
      }
      if (!matched && checked?.values.has(key)) nextSources.advance(checked.values.get(key));
    }
    const applied = tentative.size === event.entries.length;
    const droppedEvent = extracted.dropped.some((drop) => drop.where === `events.${event.id}`);
    let state: EventDependencyState;
    if (applied && !droppedEntry && !droppedEvent && !dependency && !fallbackBlocked) {
      state = { status: "applied" };
      for (const index of tentative.values()) consumed.add(index);
      sources = nextSources;
    } else if (droppedEntry || !valid || applied) {
      state = { status: "failed", reason: "原事件格式或成功回执与因果前提不一致" };
    } else if (dependency) state = dependency;
    else if (fallbackBlocked)
      state = { status: "blocked", blockedByAction: true, reason: "主行动已被裁定阻断" };
    else state = { status: "failed", reason: "原事件缺少完整成功回执" };
    prior.set(event.id, state);

    if (required.length === 0) continue;
    if (state.status !== "applied") {
      const failed = required.find(
        (kind) =>
          !(
            state.status === "blocked" &&
            state.blockedByAction === true &&
            REQUIRED_RECEIPT_POLICIES[kind].allowActionBlocked
          ),
      );
      if (!failed) continue;
      return `原记账断点中有${REQUIRED_RECEIPT_POLICIES[failed].label}未能完整登记（事件 ${event.id}：${state.reason ?? "缺少成功回执"}）`;
    }
    for (const key of event.entries) {
      if (!commandRequiresReceipt(entries.get(key), "registration")) continue;
      const index = tentative.get(key);
      const receipt = index === undefined ? undefined : recordOf(accepted[index]);
      const id = receipt?.type === "item" ? receipt.id : receipt?.item;
      const object = typeof id === "string" ? inventory.objects[id] : undefined;
      if (
        typeof id !== "string" ||
        !object ||
        object.definition.id !== id ||
        typeof receipt?.origin !== "string" ||
        object.origin !== receipt.origin
      )
        return `原记账断点中新物件 ${String(id ?? "（未知）")} 的实物身份或来源登记不完整`;
    }
  }
  return sources.persistedIssue(extracted.settledWorld);
}
