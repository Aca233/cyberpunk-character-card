import type { z } from "zod";
import type { Command } from "../../kernel/system";
import type { ExtractShape } from "../block";
import { issueText } from "../block";
import { normalizeEvidenceText } from "../evidence";
import type { DeltaField, TurnDeltaContract } from "../turn-delta";

interface CompiledEvent {
  readonly id: string;
  readonly requires: string[];
  readonly changes: Command[];
  readonly messages?: unknown[];
}

interface Fact {
  readonly evidence: string;
  readonly causedBy: readonly string[];
  readonly dependsOnMainAction: boolean;
  readonly afterPrevious: boolean;
  readonly atomicWithPrevious: boolean;
  readonly npcs?: readonly Record<string, unknown>[];
  readonly messages?: readonly unknown[];
  readonly [domain: string]: unknown;
}

export type CompileDeltaResult =
  | { readonly ok: true; readonly extract: ExtractShape }
  | { readonly ok: false; readonly error: string; readonly issues?: readonly z.ZodIssue[] };

/** 因果格式错误只开放明确的依赖叶子，不能借整包重写删除合法领域事实。 */
function causalFailure(
  error: string,
  paths: readonly (readonly (string | number)[])[],
): CompileDeltaResult {
  return {
    ok: false,
    error,
    issues: paths.map((path) => ({ code: "custom", path: [...path], message: error })),
  };
}

function valuesOf(field: DeltaField, value: unknown): readonly unknown[] {
  return value === undefined || value === null
    ? []
    : field.multiple
      ? (value as unknown[])
      : [value];
}

function changesOf(
  fact: Fact,
  contract: TurnDeltaContract,
): { grouped: Command[]; detached: Command[] } {
  const grouped: Command[] = [];
  const detached: Command[] = [];
  for (const field of contract.fields) {
    if (field.npc) {
      for (const npc of fact.npcs ?? []) {
        for (const value of valuesOf(field, npc[field.field])) {
          const payload = field.decode(value) as Record<string, unknown>;
          (field.detached ? detached : grouped).push({ ...payload, type: field.type, id: npc.id });
        }
      }
    } else {
      const container = field.type === "tie" ? fact : fact[field.domain];
      if (typeof container !== "object" || container === null) continue;
      const value = (container as Record<string, unknown>)[
        field.type === "tie" ? "ties" : field.field
      ];
      for (const entry of valuesOf(field, value)) {
        const payload = field.decode(entry) as Record<string, unknown>;
        grouped.push({
          ...payload,
          type: field.type,
          ...(field.type === "tie" && (payload.aPlayerKnown || payload.bPlayerKnown)
            ? { evidence: fact.evidence }
            : {}),
        });
      }
    }
  }
  return { grouped, detached };
}

/**
 * 只编译协议，不决定剧情或执行结算。事件 id、依赖和独立 NPC 事件由代码生成；
 * 主行动依赖与前序事实依赖必须明确申报，绝不因为某条是收入/受伤就猜其因果。
 */
export function compileTurnDelta(value: unknown, contract: TurnDeltaContract): CompileDeltaResult {
  const parsed = contract.schema.safeParse(contract.normalizeInput(value));
  if (!parsed.success)
    return {
      ok: false,
      error: `TurnDelta 格式不正确：${issueText(parsed.error)}`,
      issues: parsed.error.issues,
    };
  try {
    const { facts: rawFacts, ...rawMetadata } = parsed.data as Record<string, unknown>;
    const facts = (rawFacts as unknown[]).map((fact) => contract.decodeFact(fact) as Fact);
    const metadata = contract.decodeMetadata(rawMetadata) as Record<string, unknown>;
    const domainRequests = metadata.domainRequests as { domain: string; evidence: string }[];
    if (domainRequests.length > 0) {
      return {
        ok: false,
        error: `TurnDelta 请求启用缺失记账领域：${domainRequests.map((request) => request.domain).join("、")}；必须扩展领域后重新抽取，不能跳过这些事实提交`,
      };
    }
    delete metadata.domainRequests;
    const events: CompiledEvent[] = [];
    let previous: CompiledEvent[] = [];
    const npcCreated = new Map<string, string>();
    const offerCreated = new Map<string, string>();
    let arrivalEventId: string | undefined;
    let itemGainedEventId: string | undefined;
    const evidenceEvents = new Map<string, Set<string>>();
    const evidenceOwners = new Map<string, Set<number>>();
    const normalizedEvidenceEvents = new Map<string, Set<string>>();
    const normalizedEvidenceOwners = new Map<string, Set<number>>();
    const npcTypes = new Set(
      contract.fields.filter((field) => field.npc).map((field) => field.type),
    );

    for (let index = 0; index < facts.length; index += 1) {
      const fact = facts[index] as Fact;
      if (index === 0 && (fact.afterPrevious || fact.atomicWithPrevious)) {
        return causalFailure(
          "第一项事实不能依赖或合并不存在的前一项事实",
          ["afterPrevious", "atomicWithPrevious"]
            .filter((field) => fact[field] === true)
            .map((field) => ["facts", index, field]),
        );
      }
      const { grouped, detached } = changesOf(fact, contract);
      const messages = fact.messages ? (contract.decodeMessages(fact.messages) as unknown[]) : [];
      if (grouped.length === 0 && detached.length === 0 && messages.length === 0) {
        return { ok: false, error: `facts[${index}] 没有任何已发生的领域变化，请删除空事实` };
      }
      const requires = new Set<string>(fact.dependsOnMainAction ? ["$action"] : []);
      if (fact.afterPrevious) for (const event of previous) requires.add(event.id);
      for (const [causeIndex, evidence] of fact.causedBy.entries()) {
        let causes = evidenceEvents.get(evidence);
        let ownerCount = evidenceOwners.get(evidence)?.size ?? 0;
        if (!causes) {
          const norm = normalizeEvidenceText(evidence);
          if (norm.length >= 2) {
            causes = normalizedEvidenceEvents.get(norm);
            ownerCount = normalizedEvidenceOwners.get(norm)?.size ?? 0;
          }
        }
        if (!causes || (ownerCount > 1 && causes.size > 1)) {
          return causalFailure(
            `facts[${index}].causedBy 的引文${causes ? "对应多个独立事实，有歧义" : "不是前序事实的 evidence"}：${evidence}`,
            [["facts", index, "causedBy", causeIndex]],
          );
        }
        for (const id of causes) requires.add(id);
      }
      const generated: CompiledEvent[] = [];
      const addEvent = (changes: Command[], suffix: string, incoming?: unknown[]) => {
        const dependencies = new Set(requires);
        for (const command of changes) {
          const references = [
            ...(npcTypes.has(command.type) && command.type !== "npc" ? [command.id] : []),
            command.with,
            command.doc,
            command.fixer,
            ...(command.type === "tie" ? [command.a, command.b] : []),
          ];
          for (const reference of references) {
            const creator = typeof reference === "string" ? npcCreated.get(reference) : undefined;
            if (creator) dependencies.add(creator);
          }
          // 确定性隐式因果推导：弱模型漏写 afterPrevious 时，按显式领域先后自动补全依赖
          if (
            command.type === "trade" ||
            command.type === "cyberware" ||
            command.type === "cyberware.service" ||
            command.type === "gunsmith"
          ) {
            if (arrivalEventId) dependencies.add(arrivalEventId);
            for (const key of [command.offer, command.with, command.doc, command.shop]) {
              const offerEvt = typeof key === "string" ? offerCreated.get(key) : undefined;
              if (offerEvt) dependencies.add(offerEvt);
            }
          }
          if (command.type === "weaponHold" && itemGainedEventId) {
            dependencies.add(itemGainedEventId);
          }
        }
        const event: CompiledEvent = {
          id: `delta-${index + 1}-${suffix}`,
          requires: [...dependencies],
          changes,
          ...(incoming?.length ? { messages: incoming } : {}),
        };
        generated.push(event);
        for (const command of changes) {
          if (command.type === "npc" && typeof command.id === "string") {
            npcCreated.set(command.id, event.id);
            if (typeof command.name === "string") npcCreated.set(command.name, event.id);
          } else if (command.type === "commerce.offer") {
            if (typeof command.id === "string") offerCreated.set(command.id, event.id);
            if (typeof command.seller === "string") offerCreated.set(command.seller, event.id);
          } else if (command.type === "world" && command.location !== undefined) {
            arrivalEventId = event.id;
          } else if (
            (command.type === "item" && command.action === "gain") ||
            (command.type === "trade" && command.action === "buy")
          ) {
            itemGainedEventId = event.id;
          }
        }
      };
      // 同一物理事实中的人物与交易变化保持原子；纯人物备注按独立投影拆分。
      // 需要精确动作先后的同成同撤过程，用相邻事实 + atomicWithPrevious 表达。
      if (grouped.length > 0 || messages.length > 0) {
        // 同事实的抵达/结束时刻先落定，人物再按该现场与时刻建卡或见面；
        // 其余指令仍排在建卡之后，不能把引用新人物的交易、委托等提前。
        const changes =
          detached.length === 0
            ? grouped
            : [
                ...grouped.filter((command) => command.type === "world"),
                ...detached,
                ...grouped.filter((command) => command.type !== "world"),
              ];
        addEvent(changes, "fact", messages);
      } else {
        for (const [offset, command] of detached.entries())
          addEvent([command], `npc-${offset + 1}`);
      }

      if (fact.atomicWithPrevious) {
        const previousDependsOnAction = previous.some((event) =>
          event.requires.includes("$action"),
        );
        if (previousDependsOnAction !== fact.dependsOnMainAction) {
          return causalFailure(`facts[${index}] 与前一项的主行动条件不同，不能合成同成同撤的事实`, [
            ["facts", index, "atomicWithPrevious"],
          ]);
        }
        const target = previous[0];
        if (!target)
          return causalFailure(`facts[${index}] 没有可合并的前序事实`, [
            ["facts", index, "atomicWithPrevious"],
          ]);
        const merged = [...previous, ...generated];
        const mergedIds = new Set(merged.map((event) => event.id));
        const combinedRequires = new Set(merged.flatMap((event) => event.requires));
        for (const id of mergedIds) combinedRequires.delete(id);
        const replacement: CompiledEvent = {
          id: target.id,
          requires: [...combinedRequires],
          changes: merged.flatMap((event) => event.changes),
          ...(merged.some((event) => event.messages?.length)
            ? { messages: merged.flatMap((event) => event.messages ?? []) }
            : {}),
        };
        for (const event of previous) {
          const eventIndex = events.indexOf(event);
          if (eventIndex >= 0) events.splice(eventIndex, 1);
        }
        events.push(replacement);
        for (const [id, eventId] of npcCreated) {
          if (mergedIds.has(eventId)) npcCreated.set(id, replacement.id);
        }
        for (const [id, eventId] of offerCreated) {
          if (mergedIds.has(eventId)) offerCreated.set(id, replacement.id);
        }
        if (arrivalEventId && mergedIds.has(arrivalEventId)) arrivalEventId = replacement.id;
        if (itemGainedEventId && mergedIds.has(itemGainedEventId))
          itemGainedEventId = replacement.id;
        for (const ids of [...evidenceEvents.values(), ...normalizedEvidenceEvents.values()]) {
          if ([...ids].some((id) => mergedIds.has(id))) {
            for (const id of mergedIds) ids.delete(id);
            ids.add(replacement.id);
          }
        }
        previous = [replacement];
      } else {
        events.push(...generated);
        previous = generated;
      }
      const knownEvidence = evidenceEvents.get(fact.evidence) ?? new Set<string>();
      for (const event of previous) knownEvidence.add(event.id);
      evidenceEvents.set(fact.evidence, knownEvidence);
      const owners = evidenceOwners.get(fact.evidence) ?? new Set<number>();
      owners.add(index);
      evidenceOwners.set(fact.evidence, owners);
      const normEvidence = normalizeEvidenceText(fact.evidence);
      if (normEvidence.length >= 2) {
        const knownNorm = normalizedEvidenceEvents.get(normEvidence) ?? new Set<string>();
        for (const event of previous) knownNorm.add(event.id);
        normalizedEvidenceEvents.set(normEvidence, knownNorm);
        const normOwners = normalizedEvidenceOwners.get(normEvidence) ?? new Set<number>();
        normOwners.add(index);
        normalizedEvidenceOwners.set(normEvidence, normOwners);
      }
    }
    return { ok: true, extract: { ...metadata, events } };
  } catch (error) {
    return {
      ok: false,
      error: `TurnDelta 无法编译：${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * 仅供离线评估夹具编码为最新模型协议，生产解析不调用此函数、不接受旧 events。
 * 一条指令一个有序事实，再按原事件原子合并，完整保留任意前序依赖和动作顺序。
 */
export function encodeTurnDeltaFixture(value: unknown, contract: TurnDeltaContract): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("TurnDelta 夹具必须是对象");
  }
  const { events, ...metadata } = value as Record<string, unknown>;
  if (!Array.isArray(events)) throw new Error("TurnDelta 夹具缺少 events");
  const facts: Record<string, unknown>[] = [];
  const evidenceById = new Map<string, string>();
  for (const raw of events) {
    const event = raw as {
      id: string;
      requires: string[];
      changes?: Command[];
      messages?: unknown[];
    };
    const evidence = `夹具事实：${event.id}`;
    const causedBy = event.requires
      .filter((id) => id !== "$action")
      .map((id) => {
        const cause = evidenceById.get(id);
        if (!cause) throw new Error(`TurnDelta 夹具依赖不存在的前序事件：${id}`);
        return cause;
      });
    let emitted = 0;
    const append = (payload: Record<string, unknown>) => {
      facts.push(
        contract.encodeFact({
          evidence,
          causedBy: emitted === 0 ? causedBy : [],
          dependsOnMainAction: event.requires.includes("$action"),
          afterPrevious: false,
          atomicWithPrevious: emitted > 0,
          ...payload,
        }) as Record<string, unknown>,
      );
      emitted += 1;
    };
    for (const command of event.changes ?? []) {
      const field = contract.fields.find((candidate) => candidate.type === command.type);
      if (!field) throw new Error(`TurnDelta 夹具指令未激活：${command.type}`);
      const payload: Record<string, unknown> = { ...command };
      delete payload.type;
      if (field.npc) delete payload.id;
      const encoded = field.encode(payload);
      if (field.npc) {
        append({ npcs: [{ id: command.id, [field.field]: field.multiple ? [encoded] : encoded }] });
      } else if (field.type === "tie") {
        append({ ties: [encoded] });
      } else {
        append({ [field.domain]: { [field.field]: [encoded] } });
      }
    }
    if (event.messages?.length) append({ messages: contract.encodeMessages(event.messages) });
    if (emitted === 0) throw new Error(`TurnDelta 夹具包含空事件：${event.id}`);
    evidenceById.set(event.id, evidence);
  }
  return { ...(contract.encodeMetadata(metadata) as Record<string, unknown>), facts };
}
