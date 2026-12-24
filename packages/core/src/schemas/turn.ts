import { z } from "zod";
import { EncounterPaceSchema, TravelRequestSchema } from "../systems/travel/schema";
import type { GenerationStep, GenerationStepDelta } from "./generation";

/** 旧存档里的输入方式：做、说、想、出戏。新输入只有一个文本框，由叙事模型自己判断 */
export const InputModeSchema = z.enum(["do", "say", "think", "ooc"]);
export type InputMode = z.infer<typeof InputModeSchema>;

export const TurnInputSchema = z.strictObject({
  /** 只有旧存档带；新输入不写 */
  mode: InputModeSchema.optional(),
  text: z.string().trim().min(1, "行动不能为空").max(2000, "一次最多 2000 字"),
  /** 这一轮开了斯安威斯坦（玩家在面板选择）：慢动作里的几个动作 */
  sandevistan: z.boolean().optional(),
  /** 回复第几条消息 */
  replyTo: z.number().int().min(1).optional(),
  /** 路线面板确认的出行：去哪、怎么去；耗时和路费由代码按路线表算 */
  travel: TravelRequestSchema.optional(),
});
export type TurnInput = z.infer<typeof TurnInputSchema>;

/** 城里的动静（场外推演）多久跑一次：关、慢、常规、快；设置存在浏览器里，每轮随请求带上 */
export const OffscreenPaceSchema = z.enum(["off", "slow", "normal", "fast"]);
export type OffscreenPace = z.infer<typeof OffscreenPaceSchema>;
/** 隔几场推演一次；null 是关掉 */
export const OFFSCREEN_PACE_SCENES: Readonly<Record<OffscreenPace, number | null>> = {
  off: null,
  slow: 5,
  normal: 3,
  fast: 2,
};

/** 连接层只投影这些公开字段。共用主连接时 aux.actor 为 narrator。 */
export const PublicConnectionSchema = z.strictObject({
  actor: z.enum(["narrator", "aux"]),
  profileRef: z.string().min(1).max(40),
  provider: z.enum(["openai", "ollama", "anthropic", "gemini", "vertex"]),
  model: z.string().min(1),
  contextWindow: z.number().int().min(4096),
  maxOutputTokens: z.number().int().positive().nullable(),
});
export type PublicConnection = z.infer<typeof PublicConnectionSchema>;

export const TurnConnectionsSchema = z
  .strictObject({
    narrator: PublicConnectionSchema.extend({ actor: z.literal("narrator") }).optional(),
    aux: PublicConnectionSchema.optional(),
  })
  .refine((value) => Boolean(value.narrator || value.aux), "断点连接快照不能为空");
export type TurnConnections = z.infer<typeof TurnConnectionsSchema>;

/** 一次确认只适用于同一断点版本和剩余任务的同一组目标；不参与行动键、提示或重放。 */
export const ResumeConfirmationSchema = z.strictObject({
  turnId: z.string().min(1),
  updatedAt: z.iso.datetime(),
  stage: z.enum(["prepared", "narrated"]),
  previous: TurnConnectionsSchema.nullable(),
  current: TurnConnectionsSchema,
});
export type ResumeConfirmation = z.infer<typeof ResumeConfirmationSchema>;

/** POST /api/saves/:id/turns：每次请求提交一条自由行动 */
export const TurnRequestSchema = z.strictObject({
  /** 网页生成的请求 id；同一个 id 重复提交只执行一次 */
  requestId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{8,64}$/, "requestId 只能是 8–64 位字母、数字、- 或 _"),
  /** 提交时网页看到的存档版本；不一致时先刷新 */
  baseVersion: z.number().int().min(0),
  input: TurnInputSchema,
  resumeConfirmation: ResumeConfirmationSchema.optional(),
  /** 重发候选只在新回合成功提交时替换这个有效末轮。 */
  regenerateFrom: z.number().int().min(0).optional(),
  /** 没带时按常规 */
  offscreen: OffscreenPaceSchema.optional(),
  /** 路上偶遇的频率；没带时按常规 */
  encounters: EncounterPaceSchema.optional(),
});
export type TurnRequest = z.infer<typeof TurnRequestSchema>;

export interface TurnUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens?: number | undefined;
  readonly cacheWriteTokens?: number | undefined;
}

/** 已落盘回合的结果；草稿、未定稿与场外问答不能计为完整结算成功。 */
export type TurnCompletionOutcome = "complete" | "draft" | "unsettled" | "ooc";

export type TurnStage =
  | "prepare"
  | "narrate"
  | "extract"
  | "repair"
  | "offscreen"
  | "summary"
  | "commit";

/** 一轮生成过程中推给网页的事件；SSE 的事件名就是 type，事件 id 是它在这一轮里的序号 */
export type TurnEvent =
  | {
      readonly type: "started";
      readonly turnId: string;
      readonly requestId: string;
      readonly baseVersion: number;
    }
  /** 正在执行的后端阶段/模型调用提示，让玩家不必看着空白或停住的正文干等；不是终止事件 */
  | {
      readonly type: "stage";
      readonly stage: TurnStage;
      readonly label: string;
      readonly model?: string;
      readonly detail?: string;
    }
  /** 当前模型调用的完整观察记录，以及与之对应的输出增量；均非终止事件。 */
  | { readonly type: "step"; readonly step: GenerationStep }
  | ({ readonly type: "stepDelta" } & GenerationStepDelta)
  /** 确认检定后先掷骰并写进日志，再请叙事模型写结果；不是终止事件 */
  | {
      readonly type: "rolled";
      readonly checkId: string;
      readonly faces: readonly number[];
      readonly total: number;
      readonly dv: number;
      readonly outcome: "critical" | "success" | "costly" | "failure" | "fumble";
    }
  /** 这一轮激活了斯安威斯坦（前端主动开启或判断阶段识别）：不是终止事件 */
  | { readonly type: "boost"; readonly id: string; readonly name: string }
  | { readonly type: "thought"; readonly text: string }
  | { readonly type: "text"; readonly text: string }
  /** 以下五种是终止事件，每一轮恰好一个 */
  | {
      readonly type: "done";
      readonly seq: number;
      readonly version: number;
      readonly outcome: TurnCompletionOutcome;
      readonly usage?: TurnUsage;
    }
  | { readonly type: "blocked"; readonly reason: string }
  | { readonly type: "stopped" }
  | {
      readonly type: "error";
      readonly message: string;
      readonly retryable: boolean;
      readonly code?: "checkpoint_invalid" | "checkpoint_storage";
    };

export type TerminalTurnEvent = Extract<
  TurnEvent,
  { type: "done" | "blocked" | "stopped" | "error" }
>;

export function isTerminalEvent(event: TurnEvent): event is TerminalTurnEvent {
  return (
    event.type === "done" ||
    event.type === "blocked" ||
    event.type === "stopped" ||
    event.type === "error"
  );
}
