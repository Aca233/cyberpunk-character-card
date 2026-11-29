import { z } from "zod";
import type { WorldState } from "../kernel/world";
import { EconomyStateSchema } from "../systems/economy/schema";

/** 独立于状态指令的现金断言；仅用于核对，绝不据此生成或修补 money。 */
export const CashSettlementSchema = z
  .object({
    delta: z
      .number()
      .int()
      .describe("本轮尚未落盘的全部收支合计净变化，收入为正、支出为负；同伴所得不算玩家收入"),
    balanceAfter: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("正文明确写出本轮结束时的玩家账户余额才填写，照原金额，不从 changes 反推"),
    evidence: z
      .array(z.string().trim().min(1).max(600))
      .min(1)
      .max(12)
      .describe("逐字引用本轮正文里已完成收款、付款或期末余额的依据；多笔收支逐项覆盖"),
  })
  .nullable()
  .describe(
    "必填现金核对：独立阅读正文中的已发生收支与已确认定价后填写，不照抄拟发指令的结果；本轮没有新发生收支写 null。排除界面已提前结算操作的回述、计划、报价、许诺、历史账目和他人账户；有明确期末余额时一并核对。此字段不会发钱，和实际账目不符会中止提交并保留正文待重试",
  );

/** 归一文本用于证据子串匹配：兼容全半角、中文/英文标点与破折号差异，不放松对真实文字内容的核验。 */
function normalizeEvidenceText(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[\s\p{P}\p{S}]+/gu, "")
    .toLowerCase();
}

/** 与不可变的预结算结果核对；失败时由回合流程保留 narrated 断点，不提交任何本轮账目。 */
export function cashSettlementIssue(
  raw: unknown,
  before: WorldState,
  after: WorldState,
  narrative: string,
): string | undefined {
  const parsed = CashSettlementSchema.safeParse(raw);
  if (!parsed.success) return "缺少或无效的 cashSettlement 现金核对，不能确认正文与账目一致";
  const balanceBefore = EconomyStateSchema.parse(before.slices.economy).eddies;
  const balanceAfter = EconomyStateSchema.parse(after.slices.economy).eddies;
  const actual = balanceAfter - balanceBefore;
  const expected = parsed.data;
  if (expected === null)
    return actual === 0 ? undefined : `未申报本轮现金收支，但实际净变化为 ${actual} 欧元`;

  const source = normalizeEvidenceText(narrative);
  if (
    expected.evidence.some((quote) => {
      const normalized = normalizeEvidenceText(quote);
      return normalized.length === 0 || !source.includes(normalized);
    })
  )
    return "现金核对的依据不在本轮正文中，不能用计划、历史或补写的内容证明到账";
  if (expected.delta !== actual)
    return `正文现金净变化应为 ${expected.delta} 欧元，实际结算为 ${actual} 欧元`;
  if (expected.balanceAfter !== undefined && expected.balanceAfter !== balanceAfter)
    return `正文期末余额应为 ${expected.balanceAfter} 欧元，实际结算为 ${balanceAfter} 欧元`;
  return undefined;
}
