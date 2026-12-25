import type { Patch } from "immer";
import type { LlmMessage, LlmUsage } from "../kernel/ports";
import type { Command } from "../kernel/system";
import type { WorldState } from "../kernel/world";
import type { GenerationStep } from "../schemas/generation";
import type { TurnConnections, TurnInput, TurnStage } from "../schemas/turn";
import type { PlannedTrip } from "../systems/travel";
import type { Choice, ExtractShape } from "./block";
import type { BudgetTrace } from "./budget";
import type { PresetRegex } from "./preset";
import type { Expansion } from "./retrieve";
import type { Memory } from "./stages";
import type { TurnReferences } from "./turn-context";

export type TurnCheckpointStage = "prepared" | "narrated" | "extracted";

export interface TurnDroppedEntry {
  /** 出问题的位置，例如 changes[2]、ruling、choices[1]、抽取 */
  readonly where: string;
  readonly raw: unknown;
  readonly reason: string;
  /** format：格式不合格且有限修复未能解决；verify：历史字段；rules：业务校验没通过 */
  readonly stage: "format" | "verify" | "rules";
}

export interface PreparedCheckpointData {
  readonly references?: TurnReferences | undefined;
  /** 本轮本地查回的共享引用；无匹配或显式场外时不填。 */
  readonly plannerContext?: string | undefined;
  readonly liveInput: TurnInput;
  readonly ooc: boolean;
  readonly activeBoost: { readonly id: string; readonly name: string } | undefined;
  readonly recalled: readonly Memory[];
  readonly expanded: readonly Memory[];
  readonly retrieval: Expansion | undefined;
  readonly trip: PlannedTrip | undefined;
  readonly decided: readonly string[];
  readonly newNpcLikely?: boolean | undefined;
  readonly budgetTrace: BudgetTrace;
  readonly promptModules: readonly string[];
  readonly narrateMessages: readonly LlmMessage[];
  readonly maxOutputTokens: number;
  readonly sampling: {
    readonly temperature?: number;
    readonly topP?: number;
    readonly topK?: number;
  };
  readonly presetName: string | undefined;
  /** 与已保存提示词配套的正文后处理；切换预设不能改变尚未完成的旧尝试。 */
  readonly narrationPreset: {
    readonly regex: readonly PresetRegex[];
    readonly maxOutputTokens?: number | undefined;
  } | null;
  readonly auxUsage: LlmUsage;
  readonly repairs: number;
  readonly repairUsage: LlmUsage;
  readonly notes: readonly string[];
  readonly dropped: readonly TurnDroppedEntry[];
  readonly flags: readonly string[];
}

export interface NarratedCheckpointData {
  readonly narrative: string;
  readonly ledger?: string | undefined;
  readonly thought?: string | undefined;
  readonly usage: LlmUsage | undefined;
  readonly notes: readonly string[];
  readonly dropped: readonly TurnDroppedEntry[];
  readonly extractProgress?: ExtractProgressCheckpoint | undefined;
}

/** 抽取断点只保存校验过的语义结果，不保存部分世界快照或补丁。 */
export interface ExtractProgressCheckpoint {
  readonly protocolVersion: 3;
  readonly baseVersion: number;
  readonly inputKey: string;
  readonly narrativeFingerprint: string;
  readonly shape: ExtractShape;
  readonly settlementFailure?: string | undefined;
  /** 独立复核明确否决的事件键；仅可与原变化重新推导的事件比对。 */
  readonly criticalFailure?: string | undefined;
  readonly usage: LlmUsage;
  readonly repairs: number;
  readonly repairUsage: LlmUsage;
}

export interface ExtractedCheckpointData {
  readonly narrativeFingerprint: string;
  readonly shape: ExtractShape;
  readonly choices: readonly Choice[];
  readonly accepted: readonly Command[];
  readonly considered: readonly string[];
  readonly settledWorld: WorldState;
  readonly settledPatches: readonly Patch[];
  readonly facts: Readonly<Record<string, unknown>>;
  readonly title: string | undefined;
  readonly unsettled: string | undefined;
  readonly auxUsage: LlmUsage;
  readonly repairs: number;
  readonly repairUsage: LlmUsage;
  readonly notes: readonly string[];
  readonly dropped: readonly TurnDroppedEntry[];
}

/** 回合阶段断点：每走完一次关键大模型调用即落盘，后续报错时从断点继续而不必重头再跑 */
export interface TurnCheckpoint {
  readonly schemaVersion: 5;
  readonly turnId: string;
  readonly saveId: string;
  readonly regenerateFrom?: number | undefined;
  readonly baseVersion: number;
  readonly input: TurnInput;
  readonly inputKey: string;
  readonly stage: TurnCheckpointStage;
  /** 缺失表示连接未知，恢复外发前须明确确认。 */
  readonly connections?: TurnConnections | undefined;
  readonly updatedAt: string;
  readonly generationSteps?: readonly GenerationStep[] | undefined;
  readonly prepared: PreparedCheckpointData;
  readonly narrated?: NarratedCheckpointData | undefined;
  readonly extracted?: ExtractedCheckpointData | undefined;
}

/** 返回给前端状态投影的轻量断点摘要（不含提示词全文或整份世界快照） */
export interface TurnCheckpointSummary {
  readonly baseVersion: number;
  readonly stage: TurnCheckpointStage;
  readonly completedLabels: readonly string[];
  readonly input: TurnInput;
  readonly narrativePreview?: string | undefined;
  readonly thoughtPreview?: string | undefined;
  readonly hasGenerationSteps: boolean;
  readonly regenerateFrom?: number | undefined;
  readonly updatedAt: string;
}

export const TURN_CHECKPOINT_LABELS: Readonly<Record<TurnCheckpointStage, readonly string[]>> = {
  prepared: ["准备上下文"],
  narrated: ["准备上下文", "生成正文"],
  extracted: ["准备上下文", "生成正文", "同步状态"],
};

export function checkpointSummaryOf(cp: TurnCheckpoint): TurnCheckpointSummary {
  const preview = cp.narrated?.narrative;
  const thoughtPreview = cp.narrated?.thought;
  return {
    baseVersion: cp.baseVersion,
    stage: cp.stage,
    completedLabels: TURN_CHECKPOINT_LABELS[cp.stage],
    input: cp.input,
    ...(preview !== undefined ? { narrativePreview: preview } : {}),
    ...(thoughtPreview !== undefined ? { thoughtPreview } : {}),
    hasGenerationSteps: Boolean(cp.generationSteps?.length),
    ...(cp.regenerateFrom !== undefined ? { regenerateFrom: cp.regenerateFrom } : {}),
    updatedAt: cp.updatedAt,
  };
}

export function turnInputKey(input: TurnInput): string {
  return JSON.stringify(input);
}

/** Stable non-cryptographic fingerprint that binds extraction progress to its saved narrative. */
export function turnNarrativeFingerprint(narrative: string): string {
  let first = 2_166_136_261;
  let second = 2_654_435_761;
  for (let index = 0; index < narrative.length; index += 1) {
    const code = narrative.charCodeAt(index);
    first = Math.imul(first ^ code, 16_777_619);
    second = Math.imul(second ^ code, 2_246_822_519);
  }
  return `${narrative.length}:${(first >>> 0).toString(16)}:${(second >>> 0).toString(16)}`;
}

/** 结构化阶段失败；尚未生成断点时不填 savedStage，不能将格式错误误报为安全拦截。 */
export class NarratorStageError extends Error {
  override name = "NarratorStageError";
  constructor(
    readonly stage: Extract<TurnStage, "narrate" | "extract">,
    message: string,
    readonly retryable: boolean,
    readonly savedStage?: TurnCheckpointStage,
  ) {
    super(message);
  }
}
