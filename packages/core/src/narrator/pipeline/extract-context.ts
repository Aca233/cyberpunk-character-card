import type { LogRecord } from "../../kernel/turnlog";
import type { WorldState } from "../../kernel/world";
import type { ExtractProgressCheckpoint, PreparedCheckpointData } from "../checkpoint";
import type { NarratorPlan, PromptExtras } from "../prompts";
import type { TurnBuilder } from "./builder";
import type { NarratorDeps } from "./types";

export interface ExtractStageContext {
  readonly deps: NarratorDeps;
  readonly turnId: string;
  readonly world: WorldState;
  readonly records: readonly LogRecord[];
  readonly plan: NarratorPlan;
  readonly extras: PromptExtras;
  readonly preparedData: PreparedCheckpointData;
  readonly narrative: string;
  readonly ledger?: string | undefined;
  readonly inFlashback: boolean;
  readonly b: TurnBuilder;
  readonly onExtractProgress?:
    | ((progress: ExtractProgressCheckpoint) => Promise<void> | void)
    | undefined;
}
