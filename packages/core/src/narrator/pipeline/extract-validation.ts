import type { z } from "zod";
import { stateOf } from "../../domains";
import type { Command } from "../../kernel/system";
import type { WorldState } from "../../kernel/world";
import {
  CharacterStateSchema,
  TRAIT_LABELS,
  type Trait,
  type TraitSlot,
} from "../../systems/character";
import { CyberwareStateSchema, cyberwareCatalog } from "../../systems/cyberware";
import { HealthStateSchema } from "../../systems/health";
import { NpcStateSchema } from "../../systems/npc";
import { IncomingMessageSchema, MESSAGES_PER_TURN } from "../../systems/phone";
import { registry } from "../../systems/registry";
import { ActionOutcomesSchema } from "../action-preflight";
import {
  type Choice,
  ChoiceProposalSchema,
  type ExtractShape,
  MAX_CHOICES,
  normalizeChoiceProposal,
} from "../block";
import { NarratorStageError } from "../checkpoint";
import {
  classifyEventDependencies,
  type EventDependencyState,
  isGainOrProgressCommand,
} from "../event-blocking";
import { readEventPlan } from "../event-plan";
import {
  buildIdLookup,
  findIdRuleIssues,
  normalizeChangeIds,
  normalizeMemoryNpcIds,
} from "../normalize-ids";
import { preservesRepairFields, type RepairPath } from "../repair-preservation";
import { commandRequiresReceipt } from "../semantic/bindings";
import { TensionSourceContext } from "../tension-source-validation";
import { MAX_STAGE_REPAIRS, type ValidationEntry } from "../validation";
import type { TurnBuilder } from "./builder";
import type { ExtractStageContext } from "./extract-context";
import { KEY_ITEMS, noteOnce, type Proposal } from "./types";

const FLASHBACK_REASON = "闪回里不推进时间、不记账";

/** 来源前缀能对上主板上的哪几类；过往也算上负面经历 */
const SOURCE_SLOTS: Readonly<Record<string, readonly TraitSlot[]>> = {
  出身: ["origin"],
  过往: ["past", "flaw"],
  本事: ["skill"],
  特长: ["skill"],
  负面经历: ["flaw"],
};

function verifySource(
  choice: Choice,
  chrome: ReadonlySet<string>,
  traits: readonly Trait[],
  notes: string[],
): Choice {
  const match = choice.source?.match(/^([^：:]+)[：:]\s*(.+)$/);
  if (!match) return choice;
  const kind = (match[1] ?? "").trim();
  const named = (match[2] ?? "").trim();
  let reason: string;
  if (kind === "义体") {
    if (chrome.has(named)) return choice;
    reason = "不是身上装着的义体";
  } else {
    const slots = SOURCE_SLOTS[kind];
    if (slots === undefined || traits.length === 0) return choice;
    const fits = traits.some(
      (t) => slots.includes(t.slot) && (t.label.includes(named) || named.includes(t.label)),
    );
    if (fits) return choice;
    reason = `不是主板上的${slots.map((s) => TRAIT_LABELS[s]).join("或")}`;
  }
  const { source: _source, ...rest } = choice;
  notes.push(`选项「${choice.text}」的来源「${choice.source}」${reason}，去掉了来源`);
  return rest;
}

function readConsidered(raw: readonly unknown[] | undefined): string[] {
  return (raw ?? []).flatMap((item) => {
    if (typeof item === "string" && item.trim() !== "") return [item.trim().slice(0, 200)];
    if (typeof item === "object" && item !== null) return [JSON.stringify(item).slice(0, 200)];
    return [];
  });
}

function keepsRepairIds(value: unknown, paths: readonly RepairPath[]): boolean {
  return paths.every((path) => {
    let field = value;
    for (const part of path) {
      if (typeof field !== "object" || field === null || !Object.hasOwn(field, part)) return false;
      field = (field as Record<string | number, unknown>)[part];
    }
    return typeof field === "string" && field.trim() !== "";
  });
}

const DEAD_NPC_BLOCKED_TYPES = new Set([
  "npcUpdate",
  "npcHack",
  "npcHumanity",
  "npcDeath",
  "npcHurt",
  "npcHeal",
  "npcGear",
  "npcChrome",
  "npcCompanion",
  "npcScan",
  "doing",
  "phoneContact",
]);

function sanityGuard(
  b: TurnBuilder,
  world: WorldState,
  proposals: readonly Proposal[],
): Proposal[] {
  const npcs = NpcStateSchema.safeParse(stateOf(world, "npc") ?? { npcs: {} });
  const cards = npcs.success ? npcs.data.npcs : {};
  const kept: Proposal[] = [];
  for (const proposal of proposals) {
    if (proposal.kind === "change") {
      const type = proposal.value.type;
      const npcId = proposal.value.id;
      if (
        typeof type === "string" &&
        DEAD_NPC_BLOCKED_TYPES.has(type) &&
        typeof npcId === "string" &&
        cards[npcId] &&
        !cards[npcId].alive
      ) {
        b.drop(
          proposal.where,
          proposal.value,
          `${cards[npcId].name}已经死了，不能再行动或改状态`,
          "rules",
        );
        continue;
      }
    }
    kept.push(proposal);
  }
  return kept;
}

// 旁枝记录类指令（人物记忆/情报/近况/笔记等）失败只拦截自身，不连坐卡死整场收尾
/** 实体、指令、选项与来信的有限校验；保留原事件的条目身份供原子结算。 */
export async function validateExtractedShape(ctx: ExtractStageContext, rawShape: ExtractShape) {
  const { deps, world, preparedData, inFlashback, b } = ctx;
  const settle = !preparedData.ooc;
  let shape = rawShape;
  const considered: string[] = settle ? readConsidered(shape.dropped) : [];
  const actionOutcomes = ActionOutcomesSchema.parse(shape.actionOutcomes ?? []);
  const executablePreflight = (preparedData.actionPreflight ?? []).map((row, index) => {
    const outcome = actionOutcomes.find(
      (item) => item.index === index && item.status === "executed",
    );
    return outcome
      ? {
          ...row,
          intent: row.intent.kind === "use" ? { ...row.intent, count: outcome.count } : row.intent,
        }
      : { ...row, status: "blocked" as const };
  });
  const eventPlan = readEventPlan(settle ? shape.events : []);
  if (!eventPlan.ok) {
    throw new NarratorStageError(
      "extract",
      `④ 事件因果不完整：${eventPlan.error}（已保存判断与正文，点重试将直接继续记账）`,
      true,
      "narrated",
    );
  }
  const owner = new Map(eventPlan.events.flatMap((e) => e.entries.map((entry) => [entry, e.id])));

  let idLookup = buildIdLookup(world, deps.data ?? {}, eventPlan.changes);
  const extractEntries: ValidationEntry[] = [];
  const rawChangeTypes = new Map<string, string>();
  for (const [i, item] of eventPlan.changes.entries()) {
    const where = `changes[${i}]`;
    const type =
      typeof item === "object" && item !== null ? (item as { type?: unknown }).type : undefined;
    if (typeof type === "string") rawChangeTypes.set(where, type);
    const schema = typeof type === "string" ? registry.commandSchema(type) : undefined;
    if (!schema) {
      b.drop(
        where,
        item,
        typeof type === "string" ? `未知的指令类型：${type}` : "指令缺少 type",
        "format",
      );
      continue;
    }
    const proposal = registry.normalizeProposal(item);
    if (proposal.note !== undefined) noteOnce(b.notes, proposal.note);
    const idNorm = normalizeChangeIds(proposal.value, idLookup, false);
    for (const note of idNorm.notes) noteOnce(b.notes, note);
    extractEntries.push({
      key: where,
      raw: idNorm.value,
      schema,
      priority: typeof type === "string" && (type === "world" || KEY_ITEMS[type]) ? 1 : 0,
    });
  }
  if (!inFlashback) {
    for (const [i, item] of eventPlan.messages.slice(0, MESSAGES_PER_TURN).entries())
      extractEntries.push({ key: `messages[${i}]`, raw: item, schema: IncomingMessageSchema });
  }
  const extracted = new Map(await b.validateBatch("extract", extractEntries));
  const validatedChanges = eventPlan.changes.flatMap((_, index) => {
    const value = extracted.get(`changes[${index}]`);
    return value === undefined ? [] : [value];
  });
  idLookup = buildIdLookup(world, deps.data ?? {}, validatedChanges);
  for (const [key, value] of extracted) {
    if (!key.startsWith("changes[")) continue;
    const normalized = normalizeChangeIds(value, idLookup);
    for (const note of normalized.notes) noteOnce(b.notes, note);
    extracted.set(key, normalized.value);
  }
  shape = {
    ...shape,
    sceneMemory: normalizeMemoryNpcIds(shape.sceneMemory, idLookup),
    summary: normalizeMemoryNpcIds(shape.summary, idLookup),
  };

  const idPrecheck = findIdRuleIssues(extracted, idLookup, world, deps.data ?? {});
  if (idPrecheck.issues.length > 0) {
    const issueMap = new Map(idPrecheck.issues.map((item) => [item.key, item]));
    const idRepairTask = [
      "下面几条记账指令引用了当前存档或目录中不存在的 id（例如把事件 slug 填成了人物 id）。",
      "请只根据下面的候选清单替换 paths 标明的错误 id，改成对应的已有规范 id；不能删除错误字段，其余字段保持原样，确实没有对应实体时省略该条修复。",
      '只返回 {"fixes":[{"key":"原样的条目键","value":修正后的完整指令对象}]}。',
      idPrecheck.candidates,
    ].join("\n");
    const idFixed = await b.repair(
      "extract-rules",
      idRepairTask,
      JSON.stringify(
        idPrecheck.issues.map(({ key, raw, error, paths }) => ({ key, raw, error, paths })),
      ),
    );
    const fixes =
      typeof idFixed === "object" && idFixed !== null && "fixes" in idFixed
        ? (idFixed as { fixes?: unknown }).fixes
        : undefined;
    if (Array.isArray(fixes)) {
      const fixKeys = fixes.map((f) =>
        typeof f === "object" && f !== null && "key" in f
          ? (f as { key?: unknown }).key
          : undefined,
      );
      for (const fix of fixes) {
        if (
          typeof fix !== "object" ||
          fix === null ||
          typeof (fix as { key?: unknown }).key !== "string"
        ) {
          continue;
        }
        const key = (fix as { key: string }).key;
        const original = issueMap.get(key);
        if (!original || fixKeys.filter((k) => k === key).length !== 1) continue;
        const candidateVal = (fix as { value?: unknown }).value;
        if (typeof candidateVal !== "object" || candidateVal === null) continue;
        const candidateType = (candidateVal as { type?: unknown }).type;
        if (candidateType !== original.raw.type) continue;
        const schema =
          typeof candidateType === "string" ? registry.commandSchema(candidateType) : undefined;
        if (!schema) continue;
        const normalized = normalizeChangeIds(
          registry.normalizeProposal(candidateVal).value,
          idLookup,
        ).value;
        const parsed = schema.safeParse(normalized);
        if (!parsed.success) continue;
        if (
          !keepsRepairIds(parsed.data, original.paths) ||
          !preservesRepairFields(original.raw, parsed.data, original.paths)
        )
          continue;
        const singleCheck = findIdRuleIssues(
          new Map([[key, parsed.data]]),
          idLookup,
          world,
          deps.data ?? {},
        );
        if (singleCheck.issues.length === 0) {
          extracted.set(key, parsed.data);
          b.notes.push(`${key} 的实体 id 已自动修正`);
        }
      }
    }
    const remaining = findIdRuleIssues(extracted, idLookup, world, deps.data ?? {}).issues;
    b.repairResult(
      "extract-rules",
      JSON.stringify({
        originallyInvalid: idPrecheck.issues.map((issue) => issue.key),
        remaining: remaining.map(({ key, error }) => ({ key, error })),
      }),
      remaining.length < idPrecheck.issues.length,
    );
  }

  // Source-dependent fields cannot be made globally required in a static command schema.
  // Validate canonical commands in their actual prefix, without executing world commands.
  const actionFailure =
    preparedData.rulingSpec?.kind === "blocked" ? preparedData.rulingSpec.reason : undefined;
  const needsSourceValidation = eventPlan.changes.some((command) =>
    commandRequiresReceipt(command, "reinforcement"),
  );
  const sourceEntries = (): ValidationEntry[] => {
    let sources = new TensionSourceContext(world, deps.data ?? {}, preparedData);
    const sourceEvents = new Map<string, EventDependencyState>();
    const missing = new Map<string, ValidationEntry>();
    for (const event of eventPlan.events) {
      const values = event.entries.map((key) => extracted.get(key));
      const complete = values.every((value) => value !== undefined);
      const dependency = classifyEventDependencies(event.requires, sourceEvents, actionFailure);
      const fallbackBlocked =
        actionFailure !== undefined &&
        values.some((value) => value !== undefined && isGainOrProgressCommand(value as Command));
      if (!complete || dependency || fallbackBlocked) {
        sourceEvents.set(
          event.id,
          !complete
            ? { status: "failed", reason: "事件条目未通过格式校验" }
            : (dependency ?? { status: "blocked", blockedByAction: true }),
        );
        continue;
      }
      const next = sources.fork();
      let valid = true;
      for (const key of event.entries) {
        if (!key.startsWith("changes[")) continue;
        const command = extracted.get(key) as Command;
        const base = registry.commandSchema(command.type);
        if (!base) continue;
        const schema = next.schema(command, base);
        if (!schema.safeParse(command).success) {
          const source = next.sourceKey(command) ?? key;
          if (!missing.has(source)) missing.set(source, { key, raw: command, schema });
          valid = false;
          continue;
        }
        next.advance(command);
      }
      sourceEvents.set(event.id, { status: valid ? "applied" : "failed" });
      if (valid) sources = next;
    }
    return [...missing.values()];
  };
  for (let attempt = 0; needsSourceValidation && attempt < MAX_STAGE_REPAIRS; attempt += 1) {
    const entries = sourceEntries();
    if (entries.length === 0) break;
    const repaired = await b.validateBatch("extract-rules", entries);
    for (const entry of entries) {
      const value = repaired.get(entry.key);
      if (value === undefined) extracted.delete(entry.key);
      else extracted.set(entry.key, value);
    }
    if (repaired.size === 0) break;
  }
  for (const entry of needsSourceValidation ? sourceEntries() : []) {
    b.drop(entry.key, entry.raw, "backupCause：增援来源仍无法确认；有限修复已结束", "format");
    extracted.delete(entry.key);
  }

  const parts = cyberwareCatalog(deps.data ?? {});
  const installedChrome = CyberwareStateSchema.parse(stateOf(world, "cyberware") ?? {}).installed;
  const broken = new Set(HealthStateSchema.parse(stateOf(world, "health")).brokenChrome);
  const working = installedChrome.filter((c) => !broken.has(c.id));
  const chrome = new Set(working.map((c) => parts.get(c.id)?.name ?? c.id));
  const traits = CharacterStateSchema.parse(stateOf(world, "character")).traits;
  const choices: Choice[] = [];
  for (const [i, item] of (shape.choices ?? []).entries()) {
    const where = `choices[${i}]`;
    if (i >= MAX_CHOICES) {
      b.drop(where, item, `建议选项最多 ${MAX_CHOICES} 个`, "rules");
      continue;
    }
    const choice = b.validate(where, normalizeChoiceProposal(item), ChoiceProposalSchema);
    if (!choice) continue;
    choices.push(verifySource(choice, chrome, traits, b.notes));
  }

  const proposals: Proposal[] = [];
  for (const [i] of eventPlan.changes.entries()) {
    const where = `changes[${i}]`;
    const command = extracted.get(where) as Command | undefined;
    if (!command) continue;
    proposals.push({
      where,
      kind: "change",
      value: command as Record<string, unknown>,
      parse: (v) => {
        const parsed = registry.parseCommand(v);
        return parsed.ok ? parsed.command : undefined;
      },
    });
  }
  for (const [i, item] of eventPlan.messages.entries()) {
    const where = `messages[${i}]`;
    if (inFlashback) {
      b.drop(where, item, FLASHBACK_REASON, "rules");
      continue;
    }
    if (i >= MESSAGES_PER_TURN) {
      b.drop(where, item, `消息每轮最多 ${MESSAGES_PER_TURN} 条`, "rules");
      continue;
    }
    const message = extracted.get(where) as z.infer<typeof IncomingMessageSchema> | undefined;
    if (!message) continue;
    const normalized = normalizeChangeIds({ type: "phone.receive", ...message }, idLookup);
    for (const note of normalized.notes) noteOnce(b.notes, note);
    proposals.push({
      where,
      kind: "message",
      value: normalized.value as Record<string, unknown>,
      parse: (v) => {
        const parsed = IncomingMessageSchema.safeParse(v);
        return parsed.success
          ? {
              type: "phone.receive",
              from: parsed.data.from,
              text: parsed.data.text,
              ...(parsed.data.job === undefined ? {} : { job: parsed.data.job }),
            }
          : undefined;
      },
    });
  }

  const verified = sanityGuard(b, world, proposals);
  return {
    shape,
    considered,
    actionOutcomes,
    executablePreflight,
    eventPlan,
    owner,
    rawChangeTypes,
    installedChrome,
    working,
    parts,
    choices,
    verified,
  };
}

export type ExtractValidation = Awaited<ReturnType<typeof validateExtractedShape>>;
