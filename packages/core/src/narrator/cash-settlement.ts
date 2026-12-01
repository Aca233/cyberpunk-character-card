import { z } from "zod";
import { stateOf } from "../domains";
import type { WorldState } from "../kernel/world";
import { EconomyStateSchema } from "../systems/economy/schema";
import { evidenceMatches } from "./evidence";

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
    "必填现金核对：独立阅读正文中的已发生收支与已确认定价后填写，不照抄拟发指令的结果；本轮没有新发生收支写 null。正文已写完成的收付即使对应事件被预检或规则拒绝，也须保留原金额和证据供代码核对，不因 dropped 或无法入账改成零。排除界面已提前结算操作的回述、计划、报价、许诺、历史账目和他人账户；有明确期末余额时一并核对。此字段不会发钱，差异会阻止完整结算并保留明确的未结清原因",
  );

/** 与不可变的预结算结果核对；调用方阻止完整结算，或保留独立事件及明确的未结清原因。 */
export function cashSettlementIssue(
  raw: unknown,
  before: WorldState,
  after: WorldState,
  narrative: string,
): string | undefined {
  const parsed = CashSettlementSchema.safeParse(raw);
  if (!parsed.success) return "缺少或无效的 cashSettlement 现金核对，不能确认正文与账目一致";
  const balanceBefore = EconomyStateSchema.parse(stateOf(before, "economy")).eddies;
  const balanceAfter = EconomyStateSchema.parse(stateOf(after, "economy")).eddies;
  const actual = balanceAfter - balanceBefore;
  const expected = parsed.data;
  if (expected === null)
    return actual === 0 ? undefined : `未申报本轮现金收支，但实际净变化为 ${actual} 欧元`;

  if (expected.evidence.some((quote) => !evidenceMatches(narrative, quote)))
    return "现金核对的依据不在本轮正文中，不能用计划、历史或补写的内容证明到账";
  if (expected.delta !== actual)
    return `正文现金净变化应为 ${expected.delta} 欧元，实际结算为 ${actual} 欧元`;
  if (expected.balanceAfter !== undefined && expected.balanceAfter !== balanceAfter)
    return `正文期末余额应为 ${expected.balanceAfter} 欧元，实际结算为 ${balanceAfter} 欧元`;
  return undefined;
}

/** 已明确未结清的回合保留独立事件，同时留下现金差异；断点复核不重复追加同一诊断。 */
export function withCashSettlementIssue(unsettled: string, issue: string): string {
  const detail = `现金核对未通过：${issue}`;
  return unsettled.includes(detail) ? unsettled : `${unsettled}；${detail}`;
}
