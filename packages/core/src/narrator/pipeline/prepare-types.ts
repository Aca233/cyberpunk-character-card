import type { LogRecord } from "../../kernel/turnlog";
import type { WorldState } from "../../kernel/world";
import type { NarratorPlan, PromptExtras } from "../prompts";
import type { TurnBuilder } from "./builder";
import type { NarratorDeps } from "./types";

export interface PrepareStageContext {
  readonly deps: NarratorDeps;
  readonly world: WorldState;
  readonly records: readonly LogRecord[];
  readonly plan: NarratorPlan;
  readonly extras: PromptExtras;
  readonly inFlashback: boolean;
  readonly legacyOoc: boolean;
  readonly b: TurnBuilder;
}
