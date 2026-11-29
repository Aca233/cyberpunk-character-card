import { z } from "zod";

/** 生成过程的观察记录；不参与世界结算或后续模型的事实上下文。 */
export const GenerationStepSchema = z.strictObject({
  id: z.string().min(1),
  stage: z.enum([
    "judge",
    "prepare",
    "narrate",
    "extract",
    "repair",
    "offscreen",
    "summary",
    "commit",
  ]),
  label: z.string().min(1),
  status: z.enum(["running", "complete", "error", "blocked", "stopped"]),
  startedAt: z.number().int().nonnegative(),
  finishedAt: z.number().int().nonnegative().optional(),
  model: z.string().optional(),
  input: z.string().optional(),
  output: z.string().optional(),
  thought: z.string().optional(),
  result: z.string().optional(),
  error: z.string().optional(),
  finishReason: z.string().optional(),
});
export type GenerationStep = z.infer<typeof GenerationStepSchema>;

/** 正文/思考增量只携带新片段；完整步骤在状态切换时另外发布。 */
export const GenerationStepDeltaSchema = z.strictObject({
  id: z.string().min(1),
  channel: z.enum(["output", "thought"]),
  text: z.string(),
});
export type GenerationStepDelta = z.infer<typeof GenerationStepDeltaSchema>;
