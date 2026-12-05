import { stateOf } from "../domains";
import type { LogRecord } from "../kernel/turnlog";
import type { WorldState } from "../kernel/world";
import { CharacterStateSchema } from "../systems/character";
import { sameQuoteTerms } from "../systems/commerce/quotes";
import {
  CommerceStateSchema,
  OfferCommandSchema,
  quoteTermsIssue,
} from "../systems/commerce/schema";
import { cyberwareCatalog } from "../systems/cyberware/apply";
import { itemCatalog, withWorldObjects } from "../systems/inventory/apply";
import { InventoryStateSchema } from "../systems/inventory/schema";
import { WorldClockStateSchema } from "../systems/world";
import { cashSettlementIssue } from "./cash-settlement";
import {
  type ExtractedCheckpointData,
  type NarratedCheckpointData,
  NarratorStageError,
  type PreparedCheckpointData,
  type TurnCheckpointStage,
  turnInputKey,
} from "./checkpoint";
import { readEventPlan } from "./event-plan";
import { buildIdLookup, normalizeChangeIds } from "./normalize-ids";
import { TurnBuilder } from "./pipeline/builder";
import { runExtractAndSettleStage } from "./pipeline/extract-stage";
import { runNarrateStage } from "./pipeline/narrate-stage";
import { runPostTurnStage } from "./pipeline/postturn-stage";
import { refreshPreparedBudget, runPrepareStage } from "./pipeline/prepare-stage";
import { refreshFailedPurchases } from "./pipeline/refresh-purchases";
import { reconfirmFailedSales } from "./pipeline/sale-reconfirmation";
import {
  type Dropped,
  NarratorAbortedError,
  NarratorBlockedError,
  type NarratorDeps,
  NarratorEmptyReplyError,
  NarratorIncompleteReplyError,
  type NarratorResult,
  type NarratorTurn,
  type TurnStageInfo,
  unsettledReason,
} from "./pipeline/types";
import { sanitizePresetNarrative } from "./preset";
import type { NarratorPlan, PromptExtras } from "./prompts";
import { restoredRegistrationIssue } from "./registration-receipts";
import { sceneTitle } from "./scene";
import { requiredReceiptKind } from "./semantic/bindings";

export {
  type Dropped,
  NarratorAbortedError,
  NarratorBlockedError,
  type NarratorDeps,
  NarratorEmptyReplyError,
  NarratorIncompleteReplyError,
  type NarratorResult,
  type NarratorTurn,
  type TurnStageInfo,
  unsettledReason,
};

function withoutExtractProgress(narrated: NarratedCheckpointData): NarratedCheckpointData {
  const { extractProgress, ...saved } = narrated;
  return extractProgress === undefined ? narrated : saved;
}

/** 旧抽取快照也须满足现在的报价闭环，不能以同 id 的成功条目掩盖丢失实体或重复失败。 */
function restoredOfferIssue(
  extracted: ExtractedCheckpointData,
  data: Readonly<Record<string, unknown>>,
): string | undefined {
  const plan = readEventPlan(extracted.shape.events);
  if (!plan.ok) return `原记账断点的事件协议无效：${plan.error}`;
  const accepted = extracted.accepted
    .filter((command) => requiredReceiptKind(command.type) === "offer")
    .map((command) => OfferCommandSchema.safeParse(command));
  const quotes = CommerceStateSchema.parse(stateOf(extracted.settledWorld, "commerce")).quotes;
  const inventory = InventoryStateSchema.parse(stateOf(extracted.settledWorld, "inventory"));
  const catalog = itemCatalog(withWorldObjects(data, inventory.objects));
  const chrome = cyberwareCatalog(data);
  const consumed = new Set<number>();
  for (const raw of plan.changes) {
    if (
      typeof raw !== "object" ||
      raw === null ||
      !("type" in raw) ||
      typeof raw.type !== "string" ||
      requiredReceiptKind(raw.type) !== "offer"
    )
      continue;
    const index = accepted.findIndex(
      (result, at) =>
        !consumed.has(at) && result.success && "id" in raw && result.data.id === raw.id,
    );
    const result = accepted[index];
    if (!result?.success) return "原记账断点中有报价未能完整登记";
    consumed.add(index);
    const offer = result.data;
    const saved = quotes[offer.id];
    if (
      !saved ||
      quoteTermsIssue(saved) ||
      !sameQuoteTerms(saved, offer) ||
      saved.price !== offer.price
    )
      return `原记账断点中报价 ${offer.id} 的保存条款不完整或不一致`;
    if ((saved.kind === "item" || saved.kind === "gunsmith") && !catalog.has(saved.target))
      return `原记账断点中报价 ${offer.id} 缺少实物登记`;
    if (
      saved.kind === "gunsmith" &&
      (catalog.get(saved.weapon ?? "")?.kind !== "weapon" ||
        (saved.action !== "convert" && catalog.get(saved.target)?.kind !== "mod"))
    )
      return `原记账断点中报价 ${offer.id} 的武器或配件引用无效`;
    if (saved.kind === "cyberware" && !chrome.has(saved.target))
      return `原记账断点中报价 ${offer.id} 的义体引用无效`;
  }
  return undefined;
}

/** 每条现场人物事实都须有独立成功回执，旧断点不能用一次成功抵消重复失败。 */
function restoredPresenceIssue(
  extracted: ExtractedCheckpointData,
  data: Readonly<Record<string, unknown>>,
): string | undefined {
  const plan = readEventPlan(extracted.shape.events);
  if (!plan.ok) return `原记账断点的事件协议无效：${plan.error}`;
  const lookup = buildIdLookup(extracted.settledWorld, data, plan.changes);
  const accepted = extracted.accepted.filter(
    (command) => requiredReceiptKind(command.type) === "presence",
  );
  const consumed = new Set<number>();
  for (const raw of plan.changes) {
    if (
      typeof raw !== "object" ||
      raw === null ||
      !("type" in raw) ||
      typeof raw.type !== "string" ||
      requiredReceiptKind(raw.type) !== "presence"
    )
      continue;
    const command = normalizeChangeIds(raw, lookup).value as Record<string, unknown>;
    const index = accepted.findIndex(
      (success, at) =>
        !consumed.has(at) &&
        success.type === raw.type &&
        typeof command.id === "string" &&
        success.id === command.id,
    );
    if (index < 0)
      return `原记账断点中有${raw.type === "npc" ? "人物建卡" : "现场出场"}未能完整登记`;
    consumed.add(index);
  }
  return undefined;
}

/**
 * 回合总编排器：
 * ① 判断与上下文拼装（prepare-stage）→ ③ 正文流式演出（narrate-stage）
 * → ④ 抽取记账与事务结算（extract-stage）→ ⑥+⑦ 场外演化与记忆归档（postturn-stage）。
 * 只算出结果，不写日志：写日志、加锁和版本核对由调用方负责。
 */
export async function runNarratorTurn(
  deps: NarratorDeps,
  world: WorldState,
  records: readonly LogRecord[],
  plan: NarratorPlan,
): Promise<NarratorResult> {
  deps = {
    ...deps,
    data: withWorldObjects(
      deps.data ?? {},
      InventoryStateSchema.parse(stateOf(world, "inventory")).objects,
    ),
  };
  const b = new TurnBuilder(deps);
  try {
    return await runNarratorSteps(deps, world, records, plan, b);
  } catch (error) {
    b.failActiveSteps(error);
    throw error;
  }
}

async function runNarratorSteps(
  deps: NarratorDeps,
  world: WorldState,
  records: readonly LogRecord[],
  plan: NarratorPlan,
  b: TurnBuilder,
): Promise<NarratorResult> {
  b.checkAborted();
  const extras: PromptExtras = {
    data: deps.data,
    opening: deps.opening,
    startTime: deps.startTime,
  };
  const inFlashback = CharacterStateSchema.parse(stateOf(world, "character")).flashback !== null;
  const legacyOoc = plan.kind === "action" && plan.input.mode === "ooc";

  const saveCheckpoint = async (
    stage: TurnCheckpointStage,
    prepared: PreparedCheckpointData,
    narrated?: NarratedCheckpointData,
    extracted?: ExtractedCheckpointData,
  ): Promise<void> => {
    b.checkAborted();
    if (!deps.onCheckpoint || deps.saveId === undefined || deps.baseVersion === undefined) return;
    if (plan.kind !== "action") return;
    const checkpointNarrated =
      stage === "extracted" && narrated ? withoutExtractProgress(narrated) : narrated;
    await deps.onCheckpoint({
      schemaVersion: 3,
      saveId: deps.saveId,
      baseVersion: deps.baseVersion,
      input: plan.input,
      inputKey: turnInputKey(plan.input),
      stage,
      updatedAt: new Date().toISOString(),
      generationSteps: b.generationSteps.map((step) => ({ ...step })),
      prepared,
      ...(checkpointNarrated ? { narrated: checkpointNarrated } : {}),
      ...(extracted ? { extracted } : {}),
    });
    b.checkAborted();
  };

  // Stage 1: ① 判断 + ② 核验条件与上下文拼装
  let preparedData: PreparedCheckpointData;
  if (deps.checkpoint) {
    const cp = deps.checkpoint.prepared;
    preparedData = cp;
    b.auxUsage = cp.auxUsage;
    b.repairs = cp.repairs;
    b.repairUsage = cp.repairUsage;
    b.notes.push(...cp.notes);
    b.dropped.push(...cp.dropped);
    b.flags.push(...cp.flags);
    if (
      cp.confirmation &&
      ((deps.approvedSpend !== undefined && deps.approvedSpend !== cp.confirmation.quoteKey) ||
        (cp.spend &&
          !(
            plan.kind === "action" &&
            plan.input.spendOk === true &&
            deps.approvedSpend === cp.confirmation.quoteKey
          )))
    ) {
      return { kind: "confirmSpend", ...cp.confirmation };
    }
    deps.onStage?.({
      stage: "prepare",
      label: "从断点恢复",
      detail: "已跳过第 ① 步意图判断与上下文拼装",
    });
  } else {
    const prep = await runPrepareStage({
      deps,
      world,
      records,
      plan,
      extras,
      inFlashback,
      legacyOoc,
      b,
    });
    if (prep.kind === "confirmSpend") {
      if (prep.prepared) await saveCheckpoint("prepared", prep.prepared);
      return {
        kind: "confirmSpend",
        label: prep.label,
        price: prep.price,
        eddies: prep.eddies,
        quoteKey: prep.quoteKey,
      };
    }
    if (prep.kind !== "prepared") return prep;
    preparedData = prep.data;
    await saveCheckpoint("prepared", preparedData);
  }

  if (deps.checkpoint && !deps.checkpoint.narrated) {
    preparedData = refreshPreparedBudget(deps, preparedData);
    await saveCheckpoint("prepared", preparedData);
  }

  if (deps.checkpoint?.narrated && !deps.checkpoint.extracted) {
    const restoredCheckpoint = deps.checkpoint;
    let restoredNarrated = deps.checkpoint.narrated;
    b.notes.splice(0, b.notes.length, ...restoredNarrated.notes);
    b.dropped.splice(0, b.dropped.length, ...restoredNarrated.dropped);
    if (
      plan.kind === "action" &&
      deps.baseVersion !== undefined &&
      restoredCheckpoint.baseVersion === deps.baseVersion &&
      restoredCheckpoint.inputKey === turnInputKey(plan.input)
    ) {
      const refreshed = refreshFailedPurchases(world, deps.data ?? {}, preparedData);
      if (refreshed) {
        preparedData = refreshed;
        for (const note of refreshed.notes) if (!b.notes.includes(note)) b.notes.push(note);
        restoredNarrated = { ...restoredNarrated, notes: [...b.notes] };
        await saveCheckpoint("narrated", preparedData, restoredNarrated);
        deps = {
          ...deps,
          checkpoint: {
            ...restoredCheckpoint,
            prepared: preparedData,
            narrated: restoredNarrated,
          },
        };
      }
    }
    const previous = restoredNarrated.extractProgress;
    if (previous) {
      b.auxUsage = previous.usage;
      b.repairs = previous.repairs;
      b.repairUsage = previous.repairUsage;
    }
    let reconfirmed: PreparedCheckpointData | undefined;
    try {
      reconfirmed = await reconfirmFailedSales({
        deps,
        world,
        prepared: preparedData,
        narrative: sanitizePresetNarrative(restoredNarrated.narrative),
        b,
      });
    } catch (error) {
      if (previous)
        await saveCheckpoint("narrated", preparedData, {
          ...restoredNarrated,
          extractProgress: {
            ...previous,
            usage: b.auxUsage,
            repairs: b.repairs,
            repairUsage: b.repairUsage,
          },
        });
      throw error;
    }
    if (reconfirmed) {
      preparedData = reconfirmed;
      const narrated = {
        ...restoredNarrated,
        notes: [...b.notes],
        ...(previous
          ? {
              extractProgress: {
                ...previous,
                usage: b.auxUsage,
                repairs: b.repairs,
                repairUsage: b.repairUsage,
              },
            }
          : {}),
      };
      await saveCheckpoint("narrated", preparedData, narrated);
      deps = {
        ...deps,
        checkpoint: { ...restoredCheckpoint, prepared: preparedData, narrated },
      };
    }
  }

  const {
    ooc,
    read,
    ruling,
    sandevistanBoosted,
    activeBoost,
    recalled,
    expanded,
    retrieval,
    decided,
    loreTrace,
    budgetTrace,
    promptModules,
    narrateMessages,
  } = preparedData;

  if (sandevistanBoosted && activeBoost) {
    deps.onBoost?.({ id: activeBoost.id, name: activeBoost.name });
  }

  // Stage 2: ③ 写正文
  let narratedData: NarratedCheckpointData;
  if (deps.checkpoint?.narrated) {
    const restored = deps.checkpoint.narrated;
    const cleaned = sanitizePresetNarrative(restored.narrative);
    if (cleaned === "") {
      throw new NarratorStageError(
        "narrate",
        "已保存的正文只包含标签或注释，无法继续记账；正式存档未改变，请清除本轮断点后重新生成。",
        false,
        "narrated",
      );
    }
    narratedData = { ...restored, narrative: cleaned };
    b.notes.splice(0, b.notes.length, ...narratedData.notes);
    b.dropped.splice(0, b.dropped.length, ...narratedData.dropped);
    deps.onStage?.({
      stage: "narrate",
      label: "已恢复第 ③ 步正文",
      detail: "跳过重新生成，直接继续记账",
    });
    if (narratedData.thought) deps.onThought?.(narratedData.thought);
    deps.onText?.(narratedData.narrative);
  } else {
    const res = await runNarrateStage(deps, preparedData, b);
    if (res.kind === "blocked") return res;
    if (res.kind === "draft") {
      return {
        kind: "done",
        turn: {
          generationSteps: b.generationSteps.map((step) => ({ ...step })),
          text: res.text,
          ...(res.thought !== undefined ? { thought: res.thought } : {}),
          read,
          choices: [],
          check: undefined,
          rolled: undefined,
          gate: undefined,
          commands: [],
          dropped: b.dropped,
          unsettled: res.reason,
          draft: true,
          considered: [res.reason],
          ruling,
          offscreen: undefined,
          offscreenSkip: "正文尚未定稿，不推演",
          summary: undefined,
          notes: b.notes,
          flags: b.flags,
          world,
          patches: [],
          modules: promptModules,
          pin: false,
          clutch: false,
          scene: WorldClockStateSchema.parse(stateOf(world, "world")).scene,
          title: sceneTitle(world, deps.data ?? {}),
          closeup: undefined,
          ooc,
          usage: res.usage,
          auxUsage: b.auxUsage,
          repairs: b.repairs,
          repairUsage: b.repairUsage,
          messages: narrateMessages,
          decided,
          recalled,
          expanded,
          retrieval,
          lore: loreTrace,
          budget: budgetTrace,
        },
      };
    }
    narratedData = res.data;
    await saveCheckpoint("narrated", preparedData, narratedData);
  }

  const { narrative, thought, usage } = narratedData;

  // Stage 3: ④ 抽取状态与事务结算
  const settle = !ooc;
  let extractedData: ExtractedCheckpointData;
  if (deps.checkpoint?.extracted) {
    extractedData = deps.checkpoint.extracted;
    const enteredFlashback = extractedData.accepted.some(
      (command) => command.type === "flashback" && command.action === "start",
    );
    if (settle && !inFlashback && !enteredFlashback) {
      const cashIssue = cashSettlementIssue(
        extractedData.shape.cashSettlement,
        world,
        extractedData.settledWorld,
        narrative,
      );
      const issue = cashIssue
        ? `现金核对未通过：${cashIssue}`
        : (restoredOfferIssue(extractedData, deps.data ?? {}) ??
          restoredPresenceIssue(extractedData, deps.data ?? {}) ??
          (await restoredRegistrationIssue(extractedData, world, preparedData, deps.data ?? {})));
      if (issue) {
        if (narratedData.extractProgress)
          narratedData = {
            ...narratedData,
            extractProgress: { ...narratedData.extractProgress, settlementFailure: issue },
          };
        await saveCheckpoint("narrated", preparedData, narratedData);
        throw new NarratorStageError(
          "extract",
          `④ ${issue}；本轮账目未提交，已保留判断与正文，点重试将重新记账`,
          true,
          "narrated",
        );
      }
    }
    b.auxUsage = extractedData.auxUsage;
    b.repairs = extractedData.repairs;
    b.repairUsage = extractedData.repairUsage;
    b.notes.splice(0, b.notes.length, ...extractedData.notes);
    b.dropped.splice(0, b.dropped.length, ...extractedData.dropped);
    deps.onStage?.({
      stage: "extract",
      label: "已恢复第 ④ 步记账",
      detail: "跳过重新抽取，继续推演与保存",
    });
  } else {
    extractedData = await runExtractAndSettleStage({
      deps,
      world,
      records,
      plan,
      extras,
      preparedData,
      narrative,
      inFlashback,
      b,
      onExtractProgress: async (extractProgress) => {
        narratedData = {
          ...narratedData,
          extractProgress,
          notes: [...b.notes],
          dropped: [...b.dropped],
        };
        await saveCheckpoint("narrated", preparedData, narratedData);
      },
    });
    await saveCheckpoint("extracted", preparedData, narratedData, extractedData);
  }

  // Stage 4: ⑥ 场外演化 + ⑦ 场景记忆归档
  const post = await runPostTurnStage({
    deps,
    world,
    records,
    plan,
    extras,
    extractedData,
    narrative,
    settle,
    inFlashback,
    b,
  });

  const before = WorldClockStateSchema.parse(stateOf(world, "world"));
  const { shape, choices, accepted, settledPatches, title, unsettled } = extractedData;

  return {
    kind: "done",
    turn: {
      generationSteps: b.generationSteps.map((step) => ({ ...step })),
      text: narrative,
      ...(thought !== undefined ? { thought } : {}),
      read,
      choices: unsettled === undefined ? choices : [],
      check: undefined,
      rolled: undefined,
      gate: undefined,
      commands: accepted,
      dropped: b.dropped,
      unsettled,
      considered: post.considered,
      ruling,
      offscreen: post.offscreenTrace,
      offscreenSkip: post.offscreenSkip,
      summary: post.summaryTrace,
      ...(post.background ? { background: post.background } : {}),
      notes: b.notes,
      flags: b.flags,
      world: post.world,
      patches: ooc
        ? [...settledPatches]
        : [...settledPatches, ...post.offscreenPatches, ...post.memoryPatches],
      modules: promptModules,
      pin: settle && unsettled === undefined && shape.pin === true,
      clutch: settle && unsettled === undefined && shape.clutch === true,
      scene: before.scene,
      title,
      closeup: undefined,
      ooc,
      usage,
      auxUsage: b.auxUsage,
      repairs: b.repairs,
      repairUsage: b.repairUsage,
      messages: narrateMessages,
      decided,
      recalled,
      expanded,
      retrieval,
      lore: loreTrace,
      budget: budgetTrace,
    },
  };
}
