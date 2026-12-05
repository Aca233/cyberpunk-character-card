import type { Patch } from "immer";
import { stateOf } from "../../domains";
import type { Command } from "../../kernel/system";
import { rulingFactFrom } from "../../shared/physical";
import { EconomyStateSchema } from "../../systems/economy/schema";
import { falloutKinds } from "../../systems/fallout";
import { registry } from "../../systems/registry";
import { tripFact } from "../../systems/travel";
import { WorldClockStateSchema } from "../../systems/world";
import { cashSettlementIssue } from "../cash-settlement";
import { type ExtractedCheckpointData, NarratorStageError } from "../checkpoint";
import { applyEventCommands, type SettlementEvent } from "../event-settlement";
import { sceneTitle } from "../scene";
import {
  commandRequiresReceipt,
  REQUIRED_RECEIPT_KINDS,
  REQUIRED_RECEIPT_POLICIES,
} from "../semantic/bindings";
import type { ExtractStageContext } from "./extract-context";
import type { ReconciledExtract } from "./extract-reconcile";
import type { ExtractValidation } from "./extract-validation";
import { matchPreflightCommand } from "./preflight-stage";
import { unsettledReason } from "./types";

/** A failed preview may be corrected from the same narrative before any world changes commit. */
export class CashSettlementError extends NarratorStageError {
  constructor(
    message: string,
    readonly diagnostic: unknown,
  ) {
    super("extract", message, true, "narrated");
  }
}

const SCENE_END_NON_BLOCKING_TYPES = new Set([
  "learn",
  "memory",
  "doing",
  "relation",
  "tie",
  "ledger",
  "ledgerSettle",
  "npcOutfit",
  "npcScan",
  "threadTold",
  "note",
  "chronicle",
]);

/** 组装原子事件、应用规则并核对实际消耗与现金；失败时不交付部分回合结果。 */
export function settleExtractedEvents(
  ctx: ExtractStageContext,
  validated: ExtractValidation,
  reconciled: ReconciledExtract,
): ExtractedCheckpointData {
  const { deps, world, records, plan, preparedData, narrative, inFlashback, b } = ctx;
  const {
    ooc,
    rulingSpec,
    counterHackSpec,
    sandevistanBoosted,
    trip,
    purchases: preparedPurchases,
  } = preparedData;
  const {
    shape,
    considered,
    actionOutcomes,
    executablePreflight,
    eventPlan,
    rawChangeTypes,
    installedChrome,
    working,
    parts,
    choices,
  } = validated;
  const { commands, entryCommands, redundant, deferredWorldClocks } = reconciled;
  const settle = !ooc;
  const facts: Record<string, unknown> = {
    tradeNarrative: narrative,
    braindanceInput: plan.kind === "action" ? plan.input.text : "",
    braindanceTurn: records.length,
  };
  facts.actionStartLocation = WorldClockStateSchema.parse(stateOf(world, "world")).location;
  facts.ruling = rulingFactFrom(`turn.${records.length}`, rulingSpec);
  if (counterHackSpec) {
    facts.npcHackRuling = rulingFactFrom(`turn.${records.length}.npcHack`, {
      kind: counterHackSpec.harm === "none" ? "possible" : "costly",
      harm: counterHackSpec.harm,
      reason: counterHackSpec.reason,
    });
  }
  const limbChrome: Record<string, { readonly id: string; readonly name: string }> = {};
  for (const c of installedChrome) {
    const info = { id: c.id, name: parts.get(c.id)?.name ?? c.id };
    if (c.slot === "legs") {
      limbChrome.legs = info;
    } else if (c.slot === "arms") {
      const side = (c as { armSide?: "left" | "right" | "both" }).armSide;
      if (side === "left") {
        limbChrome.leftArm = info;
      } else if (side === "right") {
        limbChrome.rightArm = info;
      } else {
        limbChrome.leftArm = info;
        limbChrome.rightArm = info;
      }
    }
  }
  if (Object.keys(limbChrome).length > 0) facts.chrome = limbChrome;
  const healthSlice = stateOf(world, "health") as
    | { brokenChrome?: readonly string[]; lostLimbs?: readonly string[] }
    | undefined;
  const brokenChrome = healthSlice?.brokenChrome ?? [];
  const lostLimbs = healthSlice?.lostLimbs ?? [];
  facts.hasWorkingOptics = installedChrome.some(
    (c) => c.slot === "eyes" && !brokenChrome.includes(c.id),
  );
  const lostArms =
    (lostLimbs.includes("left-arm") ? 1 : 0) + (lostLimbs.includes("right-arm") ? 1 : 0);
  facts.availableHands = Math.max(0, 2 - lostArms);
  const combatSlice = stateOf(world, "combat") as { active?: unknown } | undefined;
  if (combatSlice?.active) facts.inCombat = true;
  const here = (stateOf(world, "world") as { location?: unknown } | undefined)?.location;
  const homes = (
    stateOf(world, "safehouse") as
      | { homes?: { location?: unknown; locked?: unknown }[] }
      | undefined
  )?.homes;
  const leaves = commands.some(
    (c) => c.type === "world" && c.location !== undefined && c.location !== here,
  );
  const atUnlockedHome =
    !trip &&
    !leaves &&
    here !== undefined &&
    (homes ?? []).some((h) => h.location === here && h.locked !== true);
  if (atUnlockedHome) {
    facts.hideout = true;
    facts.restEnvironment = "home";
  } else if (!trip && !leaves && typeof here === "string") {
    const vehicles = (
      stateOf(world, "travel") as
        | { vehicles?: { location?: unknown; abandoned?: unknown; condition?: unknown }[] }
        | undefined
    )?.vehicles;
    const hasCarHere = (vehicles ?? []).some(
      (v) => v.location === here && v.abandoned !== true && v.condition !== "wrecked",
    );
    if (hasCarHere) {
      facts.restEnvironment = "vehicle";
    }
  }

  const setup: SettlementEvent[] = [];
  const prependSetup = (id: string, command: Command): void => {
    setup.unshift({ id, requires: [], commands: [command] });
  };
  if (sandevistanBoosted) {
    const boost = working.map((c) => parts.get(c.id)).find((d) => d?.accelerator === true);
    const boostRows = (preparedData.actionPreflight ?? []).flatMap((row, index) =>
      row.intent.kind === "boost" ? [index] : [],
    );
    const boostExecuted = actionOutcomes.some(
      (outcome) => boostRows.includes(outcome.index) && outcome.status === "executed",
    );
    if (boost && boostExecuted) prependSetup("$boost", { type: "cyberware.boost", id: boost.id });
  }
  if (plan.kind === "action" && plan.input.replyTo !== undefined && !ooc) {
    const said = plan.input.text.trim().slice(0, 300);
    prependSetup("$reply", {
      type: "phone.reply",
      id: plan.input.replyTo,
      ...(said === "" ? {} : { text: said }),
    });
  }
  if (trip) {
    facts.travel = tripFact(trip);
    prependSetup("$travel", { type: "travel", to: trip.to.id, mode: trip.route.mode });
  }
  const applyCtx = { rng: deps.rng, facts, ...(deps.data ? { data: deps.data } : {}) };
  const events: SettlementEvent[] = [
    ...setup,
    ...eventPlan.events.map((event): SettlementEvent => {
      const missing = event.entries.find(
        (entry) => !entryCommands.has(entry) && !redundant.has(entry),
      );
      const invalid = missing
        ? (b.dropped.find((d) => d.where === missing)?.reason ?? `${missing} 未通过事实校验`)
        : undefined;
      const eventCommands = event.entries.flatMap((entry) => {
        const command = entryCommands.get(entry);
        return command ? [command] : [];
      });
      eventCommands.push(...(deferredWorldClocks.get(event.id) ?? []));
      const requires = new Set(event.requires);
      if (requires.has("$action")) for (const e of setup) requires.add(e.id);
      if (
        trip &&
        eventCommands.some(
          (c) =>
            (c.type === "world" && c.location !== undefined) ||
            c.type === "trade" ||
            c.type === "gunsmith" ||
            c.type === "cyberware" ||
            c.type === "cyberware.service",
        )
      )
        requires.add("$travel");
      return {
        id: event.id,
        requires: [...requires],
        commands: eventCommands,
        ...(invalid ? { invalid } : {}),
      };
    }),
  ];
  const blockingEventIds = new Set<string>(setup.map((e) => e.id));
  for (const [idx, planEvent] of eventPlan.events.entries()) {
    const settledEvent = events[setup.length + idx];
    if (!settledEvent) continue;
    const dependsOnAction = settledEvent.requires.includes("$action");
    const hasBlockingCommand = settledEvent.commands.some(
      (c) => !SCENE_END_NON_BLOCKING_TYPES.has(c.type),
    );
    const hasBlockingRaw = planEvent.entries.some((entry) => {
      if (entry.startsWith("messages[")) return true;
      const t = rawChangeTypes.get(entry);
      return t === undefined || !SCENE_END_NON_BLOCKING_TYPES.has(t);
    });
    if (dependsOnAction || hasBlockingCommand || (settledEvent.invalid && hasBlockingRaw)) {
      blockingEventIds.add(settledEvent.id);
    }
  }
  if (settle && shape.sceneEnd === true && !inFlashback) {
    blockingEventIds.add("$scene-end");
    events.push({
      id: "$scene-end",
      requires: events.filter((event) => blockingEventIds.has(event.id)).map((event) => event.id),
      commands: [{ type: "world.endScene" }],
    });
  }
  const applied = applyEventCommands(
    world,
    events,
    applyCtx,
    preparedPurchases,
    rulingSpec?.kind === "blocked" ? rulingSpec.reason : undefined,
  );
  const successfulEvents = new Set(
    applied.events.filter((event) => event.status === "applied").map((event) => event.id),
  );
  const enteredFlashback = events.some(
    (event) =>
      successfulEvents.has(event.id) &&
      event.commands.some((command) => command.type === "flashback" && command.action === "start"),
  );
  for (const event of applied.events) {
    if (event.status === "applied") continue;
    b.drop(`events.${event.id}`, { event: event.id }, event.reason ?? "事件未生效", "rules");
  }
  const accepted: Command[] = [];
  for (const { command, result } of applied.results) {
    if (result.ok) {
      accepted.push(command);
      b.notes.push(...result.notes);
    } else {
      b.drop(command.type, command, result.reason, "rules");
    }
  }
  const rawChanges = new Map<string, unknown>(
    eventPlan.changes.map((command, index) => [`changes[${index}]`, command] as const),
  );
  for (const kind of REQUIRED_RECEIPT_KINDS) {
    if (!settle || inFlashback) break;
    const policy = REQUIRED_RECEIPT_POLICIES[kind];
    const failed = applied.events.find((event) => {
      if (event.status === "applied") return false;
      if (policy.allowActionBlocked && event.blockedByAction === true) return false;
      const commands = events.find((planned) => planned.id === event.id)?.commands ?? [];
      const entries = eventPlan.events.find((planned) => planned.id === event.id)?.entries ?? [];
      return (
        commands.some((command) => commandRequiresReceipt(command, kind)) ||
        entries.some((entry) => commandRequiresReceipt(rawChanges.get(entry), kind))
      );
    });
    if (!failed) continue;
    const { label, fallback } = policy;
    b.stageResult(
      "extract",
      JSON.stringify(
        {
          result: `${label}未能完整登记，本轮账目未提交`,
          reason: failed.reason,
          events: applied.events,
          accepted,
          dropped: b.dropped,
          notes: b.notes,
        },
        null,
        2,
      ),
      false,
    );
    throw new NarratorStageError(
      "extract",
      `④ ${label}记账未完成：事件 ${failed.id}（${failed.reason ?? fallback}）；本轮账目未提交，已保存判断与正文，点重试将按原文重新记账`,
      true,
      "narrated",
    );
  }
  if (settle && !inFlashback && !enteredFlashback) {
    if (
      !events.some(
        (event) =>
          successfulEvents.has(event.id) &&
          event.commands.some((command) => command.type === "world"),
      )
    ) {
      const worldEvents = new Set([
        ...events
          .filter((event) => event.commands.some((command) => command.type === "world"))
          .map((event) => event.id),
        ...eventPlan.events
          .filter((event) => event.entries.some((entry) => rawChangeTypes.get(entry) === "world"))
          .map((event) => event.id),
      ]);
      const reasons = applied.events
        .filter((event) => worldEvents.has(event.id) && event.status !== "applied")
        .map((event) => `事件 ${event.id}：${event.reason ?? "未生效"}`);
      const reason = reasons.join("；") || "未找到可执行的 world 时间与活动指令";
      b.stageResult(
        "extract",
        JSON.stringify(
          {
            result: "本轮账目未提交",
            reason,
            events: applied.events,
            accepted,
            dropped: b.dropped,
            notes: b.notes,
          },
          null,
          2,
        ),
        false,
      );
      throw new NarratorStageError(
        "extract",
        `④ 抽取记账不完整：本轮 world 时间与活动事件未能生效（${reason}）；本轮账目未提交（已保存判断与正文，点重试将直接继续记账）`,
        true,
        "narrated",
      );
    }
  }
  const anyFailedEvent = applied.events.find((event) => event.status !== "applied");
  const actualUses = new Map<number, number>();
  for (const command of accepted) {
    const mismatch = matchPreflightCommand(command, executablePreflight, actualUses);
    if (mismatch)
      throw new NarratorStageError(
        "extract",
        `④ 动作实际账目与预检不一致：${mismatch}；未提交本轮账目`,
        true,
        "narrated",
      );
  }
  for (const outcome of actionOutcomes) {
    const row = executablePreflight[outcome.index];
    if (outcome.status !== "executed" || !row?.command) continue;
    if (row.intent.kind === "boost") {
      if (
        !accepted.some(
          (command) => command.type === "cyberware.boost" && command.id === row.command?.id,
        )
      )
        throw new NarratorStageError(
          "extract",
          "④ 加速义体已回执启动但实际未能启动，未提交本轮账目",
          true,
          "narrated",
        );
      continue;
    }
    if ((actualUses.get(outcome.index) ?? 0) !== outcome.count)
      throw new NarratorStageError(
        "extract",
        `④ 动作 ${outcome.index} 已回执执行，但实际消耗或破解账目未完整生效；未提交本轮账目，已保留正文供继续记账`,
        true,
        "narrated",
      );
  }
  if (anyFailedEvent && accepted.length === 0 && applied.patches.length === 0) {
    throw new NarratorStageError(
      "extract",
      `④ 本轮事件未能结算：${anyFailedEvent.reason}（已保存判断与正文，点重试将直接继续记账）`,
      true,
      "narrated",
    );
  }
  const failedEvent = applied.events.find(
    (event) => event.status !== "applied" && blockingEventIds.has(event.id),
  );
  const settled =
    ooc || inFlashback
      ? applied
      : registry.applyCommands(
          applied.world,
          [{ type: "fallout.record", kinds: falloutKinds(accepted, false) }],
          applyCtx,
        );

  const beforeWorld = WorldClockStateSchema.parse(stateOf(world, "world"));
  const afterWorld = WorldClockStateSchema.parse(stateOf(settled.world, "world"));
  const computedTitle = sceneTitle(
    afterWorld.scene === beforeWorld.scene ? settled.world : world,
    deps.data ?? {},
  );
  const computedUnsettled = settle
    ? failedEvent
      ? `事件 ${failedEvent.id} 未生效：${failedEvent.reason}；独立事件已保留，可按账目改写正文`
      : unsettledReason(b.dropped)
    : undefined;
  if (settle && !inFlashback && !enteredFlashback) {
    const cashIssue = cashSettlementIssue(shape.cashSettlement, world, settled.world, narrative);
    if (cashIssue) {
      const failedReasons = applied.events
        .filter((event) => event.status !== "applied" && event.reason)
        .slice(0, 3)
        .map((event) => `${event.id.slice(0, 64)}：${event.reason?.slice(0, 180)}`);
      const blockedTrades = preparedPurchases
        .flatMap(({ quote }) => (quote.ok ? [] : [quote.reason.slice(0, 180)]))
        .slice(0, 3);
      const cashFailure =
        failedReasons.length > 0
          ? `${cashIssue}；本轮未生效事件：${failedReasons.join("；")}`
          : blockedTrades.length > 0
            ? `${cashIssue}；未通过的交易预检：${blockedTrades.join("；")}`
            : cashIssue;
      const diagnostic = {
        reason: cashFailure,
        cashSettlement: shape.cashSettlement,
        balanceBefore: EconomyStateSchema.parse(stateOf(world, "economy")).eddies,
        balanceAfter: EconomyStateSchema.parse(stateOf(settled.world, "economy")).eddies,
        purchases: preparedPurchases,
        events: applied.events,
        accepted,
        dropped: b.dropped.slice(),
        notes: b.notes.slice(),
      };
      b.stageResult(
        "extract",
        JSON.stringify(
          {
            result: "现金核对未通过，本轮账目未提交",
            ...diagnostic,
          },
          null,
          2,
        ),
        false,
      );
      throw new CashSettlementError(
        `④ 现金核对未通过：${cashFailure}；本轮账目未提交，已保留判断与正文，点重试将重新记账`,
        diagnostic,
      );
    }
  }
  b.stageResult(
    "extract",
    JSON.stringify(
      {
        result: computedUnsettled ?? (settle ? "本轮事件已结算" : "场外问答不修改世界"),
        cashSettlement: shape.cashSettlement,
        events: applied.events,
        accepted,
        dropped: b.dropped,
        notes: b.notes,
      },
      null,
      2,
    ),
  );
  const settledPatches: Patch[] = ooc
    ? [...applied.patches]
    : [...applied.patches, ...(settled === applied ? [] : settled.patches)];

  return {
    shape,
    choices,
    accepted,
    considered,
    settledWorld: settled.world,
    settledPatches,
    facts,
    title: computedTitle,
    unsettled: computedUnsettled,
    auxUsage: b.auxUsage,
    repairs: b.repairs,
    repairUsage: b.repairUsage,
    notes: [...b.notes],
    dropped: [...b.dropped],
  };
}
