import { stateOf } from "../domains";
import type { LogRecord } from "../kernel/turnlog";
import type { WorldState } from "../kernel/world";
import { CharacterStateSchema } from "../systems/character";
import { withWorldObjects } from "../systems/inventory/apply";
import { InventoryStateSchema } from "../systems/inventory/schema";
import { WorldClockStateSchema } from "../systems/world";
import {
  type ExtractedCheckpointData,
  type NarratedCheckpointData,
  NarratorStageError,
  type PreparedCheckpointData,
  type TurnCheckpointStage,
  turnInputKey,
  turnNarrativeFingerprint,
} from "./checkpoint";
import { TurnBuilder } from "./pipeline/builder";
import { runExtractAndSettleStage } from "./pipeline/extract-stage";
import { runNarrateStage } from "./pipeline/narrate-stage";
import { runPostTurnStage } from "./pipeline/postturn-stage";
import { refreshPreparedBudget, runPrepareStage } from "./pipeline/prepare-stage";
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
} from "./pipeline/types";
import { sanitizePresetNarrative } from "./preset";
import type { NarratorPlan, PromptExtras } from "./prompts";
import { sceneTitle } from "./scene";
import { sameReferences, turnContext } from "./turn-context";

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
};

function withoutExtractProgress(narrated: NarratedCheckpointData): NarratedCheckpointData {
  const { extractProgress, ...saved } = narrated;
  return extractProgress === undefined ? narrated : saved;
}

/**
 * 组装上下文 → 生成正文 → 按定稿同步状态 → 场外演化与记忆归档。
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
  const turnId =
    deps.checkpoint?.turnId ??
    deps.turnId ??
    turnNarrativeFingerprint(JSON.stringify([deps.saveId, records.length, plan.input]));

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
      schemaVersion: 5,
      turnId,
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

  let preparedData: PreparedCheckpointData;
  if (deps.checkpoint) {
    const cp = deps.checkpoint.prepared;
    if (
      deps.checkpoint.schemaVersion !== 5 ||
      (deps.saveId !== undefined && deps.checkpoint.saveId !== deps.saveId) ||
      (deps.baseVersion !== undefined && deps.checkpoint.baseVersion !== deps.baseVersion) ||
      deps.checkpoint.inputKey !== turnInputKey(plan.input) ||
      (cp.references &&
        !sameReferences(
          cp.references,
          turnContext(world, records, plan.input).references([...cp.recalled, ...cp.expanded]),
        ))
    ) {
      throw new NarratorStageError(
        deps.checkpoint.narrated ? "extract" : "narrate",
        "断点的存档、版本、输入或引用与当前回合不一致，无法沿用该断点。",
        false,
        deps.checkpoint.stage,
      );
    }
    preparedData = cp;
    b.auxUsage = cp.auxUsage;
    b.repairs = cp.repairs;
    b.repairUsage = cp.repairUsage;
    b.notes.push(...cp.notes);
    b.dropped.push(...cp.dropped);
    b.flags.push(...cp.flags);
    deps.onStage?.({
      stage: "prepare",
      label: "从断点恢复",
      detail: "沿用已保存的上下文",
    });
  } else {
    preparedData = await runPrepareStage({
      deps,
      world,
      records,
      plan,
      extras,
      inFlashback,
      legacyOoc,
      b,
    });
    await saveCheckpoint("prepared", preparedData);
  }

  if (deps.checkpoint && !deps.checkpoint.narrated) {
    preparedData = refreshPreparedBudget(deps, preparedData);
    await saveCheckpoint("prepared", preparedData);
  }

  const {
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

  if (activeBoost && !deps.checkpoint?.narrated) {
    deps.onBoost?.({ id: activeBoost.id, name: activeBoost.name });
  }

  // Stage 2: 写正文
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
      label: "已恢复正文",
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
          read: undefined,
          choices: [],
          check: undefined,
          rolled: undefined,
          gate: undefined,
          commands: [],
          dropped: b.dropped,
          unsettled: res.reason,
          draft: true,
          considered: [res.reason],
          ruling: undefined,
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
          ooc: preparedData.ooc,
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

  // Stage 3: 抽取状态与事务结算
  // 自由输入的场外提问由正文模型直接回答，不推进世界或占用记账请求。
  const ooc = legacyOoc || narrative.startsWith("【场外回答】");
  if (preparedData.ooc && !ooc)
    throw new NarratorStageError(
      "extract",
      "断点中保存的场外模式与玩家输入及定稿不一致。",
      false,
      deps.checkpoint?.stage,
    );
  const settle = !ooc;
  if (ooc) preparedData = { ...preparedData, ooc: true };
  const extractedData = await runExtractAndSettleStage({
    deps,
    turnId,
    world,
    records,
    plan,
    extras,
    preparedData,
    narrative,
    ...(narratedData.ledger !== undefined ? { ledger: narratedData.ledger } : {}),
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
  if (!deps.checkpoint?.extracted)
    await saveCheckpoint("extracted", preparedData, narratedData, extractedData);
  const flashbackTurn =
    inFlashback || extractedData.accepted.some((entry) => entry.type === "flashback");

  // Stage 4: 场外演化 + 场景记忆归档
  const post = await runPostTurnStage({
    deps,
    world,
    records,
    plan,
    extras,
    extractedData,
    narrative,
    settle,
    inFlashback: flashbackTurn,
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
      read: undefined,
      choices: unsettled === undefined ? choices : [],
      check: undefined,
      rolled: undefined,
      gate: undefined,
      commands: accepted,
      dropped: b.dropped,
      unsettled,
      considered: post.considered,
      ruling: undefined,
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
