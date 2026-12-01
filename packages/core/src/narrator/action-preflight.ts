import { z } from "zod";
import { evidenceMatches } from "./evidence";

const evidence = z
  .string()
  .trim()
  .min(1)
  .max(240)
  .describe(
    "逐字引用玩家本轮输入中明确要求当前执行这一动作的完整短句；问题、假设、否定、引述、过往行为不构成授权。不能引用意图理解、正文或模型自拟文本",
  );
const topology = {
  vector: z.enum(["wireless", "directLink", "localSubnet", "unknown"]),
  topologyEvidence: z
    .string()
    .trim()
    .min(1)
    .max(400)
    .optional()
    .describe(
      "仅在当前地点说明或已保存场景记忆明确写有该目标的气隙/子网/接口事实时逐字引用；必须同时包含目标名称。玩家提出的做法不证明端口存在或已接通，未知则省略",
    ),
  airGapped: z.boolean().optional().describe("仅 topologyEvidence 明确确认目标气隙/离线时填写"),
  subnet: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .optional()
    .describe("仅 topologyEvidence 明确确认的目标所属内网名"),
};

/** 语义判断只提出本轮授权动作；代码核对原文、真实资源与规则，不由关键词触发行动。 */
export const ActionIntentSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("use"),
    evidence,
    item: z.string().min(1),
    count: z.number().int().min(1).max(10).describe("原句明确要求的实际使用次数；未明确数量只填 1"),
  }),
  z.strictObject({ kind: z.literal("boost"), evidence }),
  z.strictObject({
    kind: z.literal("hack"),
    evidence,
    target: z.string().min(1).max(40),
    program: z.string().min(1).max(40),
    npc: z.string().min(1).optional(),
    breakIce: z
      .boolean()
      .optional()
      .describe("仅原句明确要求本轮先破冰再上传时为 true；不因程序需要而替玩家补动作"),
    ...topology,
  }),
  z.strictObject({
    kind: z.literal("breach"),
    evidence,
    network: z.string().min(1).max(30),
    via: z.string().min(1).max(30).optional(),
    gains: z.array(z.enum(["doors", "cameras", "turrets", "data", "alarms"])).min(1),
    ...topology,
  }),
  z.strictObject({
    kind: z.literal("enter"),
    evidence,
    location: z.string().min(1),
    venueEvidence: z
      .string()
      .min(1)
      .max(400)
      .optional()
      .describe("已保存地点说明/场景记忆中明确确认高端场所安检的逐字引文；未知不填"),
  }),
]);
export const ActionIntentsSchema = z.array(ActionIntentSchema).max(16);
export type ActionIntent = z.infer<typeof ActionIntentSchema>;

export const ActionPreflightSchema = z
  .strictObject({
    intent: ActionIntentSchema,
    status: z.enum(["ready", "blocked", "conditional"]),
    reason: z.string(),
    command: z.record(z.string(), z.unknown()).optional(),
    availableCount: z.number().int().positive().optional(),
  })
  .superRefine((row, ctx) => {
    const command = row.command;
    if (!command) {
      if (row.status !== "blocked" && row.intent.kind !== "enter")
        ctx.addIssue({ code: "custom", path: ["command"], message: "可执行动作缺少对应预检命令" });
      return;
    }
    const intent = row.intent;
    const expected =
      intent.kind === "use"
        ? intent.item === "maxdoc"
          ? { type: "heal", source: "maxdoc" }
          : intent.item === "suppressant"
            ? { type: "suppressant", reason: intent.evidence }
            : { type: "item", action: "use", id: intent.item, reason: intent.evidence }
        : intent.kind === "hack"
          ? {
              type: "hack",
              program: intent.program,
              target: intent.target,
              ...(intent.npc ? { npc: intent.npc } : {}),
              ...(intent.breakIce === true ? { iceBreached: true } : {}),
            }
          : intent.kind === "breach"
            ? {
                type: "breach",
                network: intent.network,
                gains: intent.gains,
                ...(intent.via ? { via: intent.via } : {}),
              }
            : intent.kind === "boost"
              ? { type: "cyberware.boost", id: command.id }
              : undefined;
    if (
      !expected ||
      JSON.stringify(Object.entries(expected).sort()) !==
        JSON.stringify(Object.entries(command).sort())
    )
      ctx.addIssue({
        code: "custom",
        path: ["command"],
        message: "预检命令与授权意图的对象、数量或条件不一致",
      });
    if (
      intent.kind === "use" &&
      (row.availableCount === undefined || row.availableCount > intent.count)
    )
      ctx.addIssue({
        code: "custom",
        path: ["availableCount"],
        message: "物品可用次数必须明确且不超过授权",
      });
  });
export type ActionPreflight = z.infer<typeof ActionPreflightSchema>;

export const ActionOutcomesSchema = z.array(
  z.strictObject({
    index: z.number().int().nonnegative().describe("【动作预检索引】中的序号，每项恰好回执一次"),
    status: z
      .enum(["executed", "notExecuted"])
      .describe(
        "只按定稿正文已发生结果；失败、被打断、未尝试写 notExecuted，不能因资源可用而默认执行",
      ),
    count: z
      .number()
      .int()
      .min(0)
      .max(10)
      .describe(
        "正文中实际执行次数；notExecuted 必须为 0，执行物品按实际次数逐条记账；加速、破解与进入为 1",
      ),
    evidence: z
      .string()
      .trim()
      .min(1)
      .max(600)
      .describe("逐字引用定稿正文中实际执行或没有执行/失败的结果，不引用玩家计划"),
  }),
);
export type ActionOutcome = z.infer<typeof ActionOutcomesSchema>[number];

export function actionOutcomeIssue(
  value: unknown,
  rows: readonly ActionPreflight[],
  narrative: string,
): string | undefined {
  if (rows.length === 0 && value === undefined) return undefined;
  const parsed = ActionOutcomesSchema.safeParse(value);
  if (!parsed.success) return "动作预检必须提供完整 actionOutcomes 结果回执";
  const outcomes = parsed.data;
  if (outcomes.length !== rows.length)
    return "动作结果回执必须逐项覆盖动作预检索引，不能遗漏或额外添加";
  const seen = new Set<number>();
  for (const outcome of outcomes) {
    const row = rows[outcome.index];
    if (!row || seen.has(outcome.index)) return "动作结果回执索引越界或重复";
    seen.add(outcome.index);
    if (!evidenceMatches(narrative, outcome.evidence))
      return `动作 ${outcome.index} 的结果必须逐字引用定稿正文`;
    if (outcome.status === "notExecuted" && outcome.count !== 0)
      return "未执行的动作不能产生使用次数";
    if (outcome.status === "executed") {
      if (row.status === "blocked") return `动作 ${outcome.index} 前置预检失败，不能回执为成功执行`;
      const count =
        row.intent.kind === "use"
          ? Math.min(row.intent.count, row.availableCount ?? row.intent.count)
          : 1;
      if (outcome.count < 1 || outcome.count > count)
        return `动作 ${outcome.index} 的执行数量超过玩家授权或预检可用数量`;
    }
  }
  return undefined;
}
