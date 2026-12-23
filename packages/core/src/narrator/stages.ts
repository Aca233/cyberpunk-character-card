import { z } from "zod";

/** 每一轮最多带回的旧记忆条数 */
export const MAX_RECALL = 4;

/** 召回并呈现给叙事模型的单条记忆 */
export interface Memory {
  readonly id?: string | undefined;
  readonly title: string;
  readonly text: string;
}

/** Planner 只描述可供后续检索的线索，不表达本轮已发生的剧情或状态变化。 */
export const PlannerEntityKindSchema = z.enum([
  "npc",
  "item",
  "cyberware",
  "place",
  "shop",
  "clinic",
  "quickhack",
]);

/** 候选 ID 必须来自调用方提供的候选资料；它不是事实确认或写入指令。 */
export const PlannerEntityReferenceSchema = z.strictObject({
  kind: PlannerEntityKindSchema.describe("被提及对象类别"),
  mention: z.string().trim().min(1).max(80).describe("输入中实际出现的名称、称呼或物品线索"),
  evidence: z.string().trim().min(1).max(120).describe("支持检索的玩家原文片段"),
  resolution: z.enum(["candidate", "unresolved"]).describe("候选匹配状态；不表示事实已确认"),
  candidateIds: z
    .array(z.string().trim().min(1).max(160))
    .max(1)
    .describe("仅列调用方候选池里可核对的 ID；无可靠匹配时为空"),
  unresolvedReason: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .nullable()
    .describe("无法唯一匹配时的简短原因，已匹配填 null"),
});

/** 疑似新人物只作后续检索/观察线索，绝不代表人物已经出现、建档或采取行动。 */
export const PlannerPossiblePersonSchema = z.strictObject({
  mention: z.string().trim().min(1).max(80).describe("输入里疑似新人物的称呼或描述"),
  evidence: z.string().trim().min(1).max(120).describe("支持该线索的玩家原文片段"),
  reason: z.string().trim().min(1).max(80).describe("为何需要后续核对人物身份"),
});

/** 只规划检索方向，不包含事件结果、状态补丁、命令或叙事结论。 */
export const PlannerResultSchema = z.strictObject({
  entityReferences: z
    .array(PlannerEntityReferenceSchema)
    .max(8)
    .describe("输入提及的既有人物、地点、物品或义体线索及候选检索结果"),
  possibleNewPeople: z
    .array(PlannerPossiblePersonSchema)
    .max(4)
    .describe("需要后续观察或查证的疑似新人物；不是已发生事实"),
  memoryQueries: z
    .array(
      z.strictObject({
        query: z.string().trim().min(1).max(80).describe("适合检索旧记忆的短查询"),
        evidence: z.string().trim().min(1).max(120).describe("触发此查询的玩家原文片段"),
      }),
    )
    .max(4)
    .describe("有明确关联时才提出的记忆检索请求"),
  sceneNeeds: z
    .array(
      z.strictObject({
        kind: z
          .enum(["place", "people", "inventory", "cyberware", "memory", "situation"])
          .describe("后续上下文需求类别"),
        query: z.string().trim().min(1).max(80).describe("具体需要检索/提供的上下文线索"),
        evidence: z.string().trim().min(1).max(120).describe("触发需求的玩家原文片段"),
      }),
    )
    .max(6)
    .describe("后续阶段按需提供的场景上下文，不是场景事实"),
});
export type PlannerEntityKind = z.infer<typeof PlannerEntityKindSchema>;
export type PlannerEntityReference = z.infer<typeof PlannerEntityReferenceSchema>;
export type PlannerPossiblePerson = z.infer<typeof PlannerPossiblePersonSchema>;
export type PlannerResult = z.infer<typeof PlannerResultSchema>;
