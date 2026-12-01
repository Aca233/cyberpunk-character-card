import type { Patch } from "immer";
import type { DeferredWorldTasks, LogRecord } from "../../kernel/turnlog";
import type { WorldState } from "../../kernel/world";
import type { ExtractedCheckpointData } from "../checkpoint";
import type { NarratorPlan, PromptExtras } from "../prompts";
import type { TurnBuilder } from "./builder";
import type { NarratorDeps } from "./types";

export interface PostTurnContext {
  readonly deps: NarratorDeps;
  readonly world: WorldState;
  readonly records: readonly LogRecord[];
  readonly plan: NarratorPlan;
  readonly extras: PromptExtras;
  readonly extractedData: Pick<
    ExtractedCheckpointData,
    "shape" | "accepted" | "settledWorld" | "facts" | "unsettled" | "considered"
  >;
  readonly narrative: string;
  readonly settle: boolean;
  readonly inFlashback: boolean;
  readonly b: TurnBuilder;
  /** 后台始终基于最新状态重算；当前正文只传一次，历史前缀不包含这条正文。 */
  readonly background?: {
    readonly tasks: DeferredWorldTasks;
    readonly before: WorldState;
    readonly records: readonly LogRecord[];
    readonly narrative: string;
    readonly messagesSent: number;
  };
}

export interface PostTurnResult {
  readonly world: WorldState;
  readonly offscreenPatches: readonly Patch[];
  readonly memoryPatches: readonly Patch[];
  readonly considered: readonly string[];
  readonly offscreenTrace: { readonly prompt: string; readonly reply: string } | undefined;
  readonly offscreenSkip: string | undefined;
  readonly summaryTrace: { readonly prompt: string; readonly reply: string } | undefined;
  readonly background?: DeferredWorldTasks;
  readonly remaining: DeferredWorldTasks;
  readonly errors: readonly string[];
  readonly blocked: boolean;
}
