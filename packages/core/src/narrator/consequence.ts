import { z } from "zod";

export const ConsequenceTierSchema = z.object({
  risk: z.number().int().min(1).max(5),
  label: z.string().min(1),
  examples: z.array(z.string().min(1)).min(1),
});
export type ConsequenceTier = z.infer<typeof ConsequenceTierSchema>;

export const ConsequenceTableSchema = z.array(ConsequenceTierSchema).superRefine((rows, ctx) => {
  const seen = new Set<number>();
  for (const [i, row] of rows.entries()) {
    if (seen.has(row.risk)) {
      ctx.addIssue({ code: "custom", path: [i, "risk"], message: `风险档 ${row.risk} 重复` });
    }
    seen.add(row.risk);
  }
});

/** 给模型看的【后果参考表】：按局面与对手分量给例子 */
export function consequenceSection(data: Readonly<Record<string, unknown>>): string | undefined {
  if (data.consequences === undefined) return undefined;
  const table = [...ConsequenceTableSchema.parse(data.consequences)].sort(
    (a, b) => a.risk - b.risk,
  );
  const lines = [
    "【后果参考表】",
    "仅在既有条件确实引出后果时参考，不是每轮挑选惩罚的清单。按实际行动、环境和对手能力判断；伤害遵循前置物理裁决与当前伤势，暴露、跟踪或失去先机也必须有具体原因。准备充分可以顺利成功，无事发生时不补后果；同一损伤或警戒持续存在，不重复制造一次新伤害。",
    ...table.map((t) => `- ${t.label}：${t.examples.join("；")}`),
  ];
  return lines.join("\n");
}
