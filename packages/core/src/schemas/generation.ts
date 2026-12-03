import { z } from "zod";

const GenerationTimingSchema = z.strictObject({
  /** First normalized provider event observed by the app; not HTTP first byte or hidden reasoning. */
  firstEventMs: z.number().int().nonnegative().optional(),
  /** Milliseconds from step start to the first returned model content; not provider-internal time. */
  firstContentMs: z.number().int().nonnegative().optional(),
  firstThoughtMs: z.number().int().nonnegative().optional(),
  firstTextMs: z.number().int().nonnegative().optional(),
});

const GenerationUsageSchema = z.strictObject({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cachedInputTokens: z.number().int().nonnegative().optional(),
  cacheWriteTokens: z.number().int().nonnegative().optional(),
});
export type GenerationUsage = z.infer<typeof GenerationUsageSchema>;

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
  ...GenerationTimingSchema.shape,
  estimatedInputTokens: z.number().int().nonnegative().optional(),
  usage: GenerationUsageSchema.optional(),
  model: z.string().optional(),
  input: z.string().optional(),
  output: z.string().optional(),
  thought: z.string().optional(),
  result: z.string().optional(),
  error: z.string().optional(),
  finishReason: z.string().optional(),
  upstreamFinishReason: z.string().optional(),
  termination: z.enum(["provider", "sentinel", "eof"]).optional(),
});
export type GenerationStep = z.infer<typeof GenerationStepSchema>;

/** 正文/思考增量只携带新片段及首次观测耗时；纯耗时更新允许空 text。 */
export const GenerationStepDeltaSchema = z.strictObject({
  id: z.string().min(1),
  channel: z.enum(["output", "thought"]),
  text: z.string(),
  timing: GenerationTimingSchema.optional(),
});
export type GenerationStepDelta = z.infer<typeof GenerationStepDeltaSchema>;
