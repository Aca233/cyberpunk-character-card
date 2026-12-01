import type { LogRecord } from "../../kernel/turnlog";
import type { WorldState } from "../../kernel/world";
import type { PreparedCheckpointData } from "../checkpoint";
import type { NarratorPlan, PromptExtras } from "../prompts";
import type { BigSpend } from "../stages";
import type { TurnBuilder } from "./builder";
import type { NarratorDeps } from "./types";

export type PrepareStageResult =
  | { readonly kind: "prepared"; readonly data: PreparedCheckpointData }
  | { readonly kind: "blocked"; readonly reason: string }
  | ({
      readonly kind: "confirmSpend";
      readonly prepared?: PreparedCheckpointData;
    } & BigSpend);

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
