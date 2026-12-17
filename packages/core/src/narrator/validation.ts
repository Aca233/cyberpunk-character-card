import { estimateTokens } from "./prompts/layers";

export type RepairStage = "extract" | "offscreen-macro" | "offscreen-social";
export const REPAIR_INPUT_TOKENS = 8_000;
export const REPAIR_OUTPUT_TOKENS = 2_048;

/** 每阶段允许最多 2 次修复（避免一次顶层 JSON 修补直接耗尽后续条目/规则校验预算）。 */
export const MAX_STAGE_REPAIRS = 2;

export class RepairBudget {
  private readonly counts = new Map<RepairStage, number>();

  claim(stage: RepairStage, input: string, inputLimit = REPAIR_INPUT_TOKENS): string | undefined {
    const used = this.counts.get(stage) ?? 0;
    if (used >= MAX_STAGE_REPAIRS) return "本阶段的修复额度已用完";
    if (estimateTokens(input) > inputLimit) return "修复内容超出输入预算";
    this.counts.set(stage, used + 1);
    return undefined;
  }
}
