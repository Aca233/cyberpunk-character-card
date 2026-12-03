import type { Patch } from "immer";
import type { LlmMessage, LlmUsage } from "../kernel/ports";
import type { Command } from "../kernel/system";
import type { WorldState } from "../kernel/world";
import type { GenerationStep } from "../schemas/generation";
import type { TurnInput, TurnStage } from "../schemas/turn";
import type { PlannedTrip } from "../systems/travel";
import type { ActionPreflight } from "./action-preflight";
import type { Choice, ExtractMetadataBatch, ExtractShape } from "./block";
import type { BudgetTrace } from "./budget";
import type { LoreTrace } from "./lore";
import type { PreparedPurchase } from "./merchant-settlement";
import type { SaleReconfirmation } from "./pipeline/sale-reconfirmation";
import type { PresetRegex } from "./preset";
import type { Expansion } from "./retrieve";
import type { BigSpend, CounterHackRuling, JudgeRuling, Memory } from "./stages";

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
  readonly liveInput: TurnInput;
  readonly ooc: boolean;
  readonly read: string | undefined;
  readonly rulingSpec: JudgeRuling | undefined;
  readonly counterHackSpec: CounterHackRuling | undefined;
  readonly ruling: string | undefined;
  readonly sandevistanBoosted: boolean;
  readonly actionPreflight?: readonly ActionPreflight[] | undefined;
  readonly activeBoost: { readonly id: string; readonly name: string } | undefined;
  readonly recalled: readonly Memory[];
  readonly expanded: readonly Memory[];
  readonly retrieval: Expansion | undefined;
  readonly trip: PlannedTrip | undefined;
  readonly purchases: readonly PreparedPurchase[];
  /** 失败断点中重新核对的出售授权与当前正文报价；实际钱货仍由事件结算。 */
  readonly saleReconfirmation?: SaleReconfirmation | undefined;
  readonly confirmation: BigSpend | undefined;
  readonly spend: BigSpend | undefined;
  readonly decided: readonly string[];
  readonly extractDecided?: readonly string[] | undefined;
  readonly newNpcLikely?: boolean | undefined;
  readonly loreTrace: LoreTrace | undefined;
  readonly loreSection: string | undefined;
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
  readonly thought?: string | undefined;
  readonly usage: LlmUsage | undefined;
  readonly notes: readonly string[];
  readonly dropped: readonly TurnDroppedEntry[];
  readonly extractProgress?: ExtractProgressCheckpoint | undefined;
}

/** 抽取断点只保存校验过的语义结果，不保存部分世界快照或补丁。 */
export interface ExtractProgressCheckpoint {
  readonly protocolVersion: 2;
  readonly baseVersion: number;
  readonly inputKey: string;
  readonly narrativeFingerprint: string;
  readonly contractKey: string;
  readonly requestedDomains: readonly string[];
  readonly settlement: {
    readonly facts: unknown[];
    readonly cashSettlement: unknown;
    readonly actionOutcomes: unknown[];
    readonly domainRequests: unknown[];
    readonly dropped: string[];
    readonly sceneEnd: boolean;
    readonly pin: boolean;
    readonly clutch: boolean;
    readonly sceneMemory: unknown;
  };
  /** 规则结算已明确拒绝这份账目；保留原始片段供下次手动重试校对，不再直接恢复执行。 */
  readonly settlementFailure?: string | undefined;
  readonly metadata?: ExtractMetadataBatch | undefined;
  /** 兼容旧断点字段；完整抽取统一在同一响应内产生元数据。 */
  readonly metadataAttempted: boolean;
  readonly usage: LlmUsage;
  readonly repairs: number;
  readonly repairUsage: LlmUsage;
}

export interface ExtractedCheckpointData {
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
  readonly schemaVersion: 3;
  readonly saveId: string;
  readonly baseVersion: number;
  readonly input: TurnInput;
  readonly inputKey: string;
  readonly stage: TurnCheckpointStage;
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
  readonly generationSteps?: readonly GenerationStep[] | undefined;
  readonly updatedAt: string;
}

export const TURN_CHECKPOINT_LABELS: Readonly<Record<TurnCheckpointStage, readonly string[]>> = {
  prepared: ["① 意图判断与因果裁决"],
  narrated: ["① 意图判断与因果裁决", "③ 正文生成"],
  extracted: ["① 意图判断与因果裁决", "③ 正文生成", "④ 抽取状态与记账"],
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
    ...(cp.generationSteps !== undefined ? { generationSteps: cp.generationSteps } : {}),
    updatedAt: cp.updatedAt,
  };
}

/** 计算与花费确认解耦的输入键，确保确认大额花费或重试时命中同一断点 */
export function turnInputKey(input: TurnInput): string {
  const { spendOk: _spendOk, ...rest } = input;
  return JSON.stringify(rest);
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
    readonly stage: Extract<TurnStage, "judge" | "narrate" | "extract">,
    message: string,
    readonly retryable: boolean,
    readonly savedStage?: TurnCheckpointStage,
  ) {
    super(message);
  }
}
