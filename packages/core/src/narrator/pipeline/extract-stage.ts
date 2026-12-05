import { CashSettlementSchema } from "../cash-settlement";
import {
  type ExtractedCheckpointData,
  type ExtractProgressCheckpoint,
  NarratorStageError,
  turnInputKey,
  turnNarrativeFingerprint,
} from "../checkpoint";
import { evidenceMatches } from "../evidence";
import type { ExtractStageContext } from "./extract-context";
import { reconcileExtractCommands } from "./extract-reconcile";
import { requestExtractShape } from "./extract-request";
import { CashSettlementError, settleExtractedEvents } from "./extract-settlement";
import { validateExtractedShape } from "./extract-validation";
import { applySaleReconfirmation } from "./sale-reconfirmation-events";

export type { ExtractStageContext } from "./extract-context";

type CashAssertion = NonNullable<ReturnType<typeof CashSettlementSchema.parse>>;

function cashAssertionIssue(
  raw: unknown,
  assertion: CashAssertion | undefined,
): CashSettlementError | undefined {
  if (!assertion) return undefined;
  const cash = CashSettlementSchema.safeParse(raw);
  if (
    !cash.success ||
    cash.data === null ||
    cash.data.delta !== assertion.delta ||
    (assertion.balanceAfter !== undefined && cash.data.balanceAfter !== assertion.balanceAfter)
  )
    return new CashSettlementError("④ 收支复核改动了已有正文依据的现金断言，本轮账目未提交", {
      expectedCash: assertion,
      actualCash: raw,
    });
  return undefined;
}

function savedCashAssertion(
  progress: ExtractProgressCheckpoint | undefined,
  ctx: ExtractStageContext,
): CashAssertion | undefined {
  if (
    !progress?.settlementFailure ||
    progress.baseVersion !== (ctx.deps.checkpoint?.baseVersion ?? ctx.deps.baseVersion ?? 0) ||
    progress.inputKey !== (ctx.deps.checkpoint?.inputKey ?? turnInputKey(ctx.plan.input)) ||
    progress.narrativeFingerprint !== turnNarrativeFingerprint(ctx.narrative)
  )
    return undefined;
  const cash = CashSettlementSchema.safeParse(progress.settlement.cashSettlement);
  return cash.success &&
    cash.data?.evidence.every((evidence) => evidenceMatches(ctx.narrative, evidence))
    ? cash.data
    : undefined;
}

/** ④ 语义事实 → 实体校验 → 指令协调 → 原子结算；每层保留可验证边界。 */
export async function runExtractAndSettleStage(
  ctx: ExtractStageContext,
): Promise<ExtractedCheckpointData> {
  let progress = ctx.deps.checkpoint?.narrated?.extractProgress;
  let retryProgress: ExtractProgressCheckpoint | undefined;
  let cashAssertion = savedCashAssertion(progress, ctx);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const noteCount = ctx.b.notes.length;
    const droppedCount = ctx.b.dropped.length;
    let settlementRolls = 0;
    try {
      const shape = await requestExtractShape(
        {
          ...ctx,
          onExtractProgress: async (latest) => {
            const cashIssue = cashAssertionIssue(latest.settlement.cashSettlement, cashAssertion);
            // 先保存原断言，持久化后取消也不能留下已清零的恢复断点。
            progress = cashAssertion
              ? {
                  ...latest,
                  settlement: { ...latest.settlement, cashSettlement: cashAssertion },
                  ...(cashIssue
                    ? {
                        settlementFailure: `${cashIssue.message}\n【实际结算诊断】${JSON.stringify(cashIssue.diagnostic)}`,
                      }
                    : {}),
                }
              : latest;
            await ctx.onExtractProgress?.(progress);
          },
        },
        retryProgress,
      );
      const cashIssue = cashAssertionIssue(shape.cashSettlement, cashAssertion);
      if (cashIssue) throw cashIssue;
      const validated = await validateExtractedShape(ctx, applySaleReconfirmation(ctx, shape));
      const reconciled = reconcileExtractCommands(ctx, validated);
      return settleExtractedEvents(
        {
          ...ctx,
          deps: {
            ...ctx.deps,
            rng: {
              roll: (sides) => {
                settlementRolls += 1;
                return ctx.deps.rng.roll(sides);
              },
            },
          },
        },
        validated,
        reconciled,
      );
    } catch (error) {
      if (error instanceof NarratorStageError && progress) {
        const failure = {
          ...progress,
          ...(cashAssertion
            ? { settlement: { ...progress.settlement, cashSettlement: cashAssertion } }
            : {}),
          settlementFailure:
            error instanceof CashSettlementError
              ? `${error.message}\n【实际结算诊断】${JSON.stringify(error.diagnostic)}`
              : error.message,
          usage: ctx.b.auxUsage,
          repairs: ctx.b.repairs,
          repairUsage: ctx.b.repairUsage,
        };
        progress = failure;
        await ctx.onExtractProgress?.(failure);
        // 原始诊断和调用日志保留，失败账目的备注不污染下一次完整重抽。
        ctx.b.notes.splice(noteCount);
        ctx.b.dropped.splice(droppedCount);
        if (error instanceof CashSettlementError && attempt === 0 && settlementRolls === 0) {
          cashAssertion ??= savedCashAssertion(progress, ctx);
          retryProgress = failure;
          ctx.deps.onStage?.({
            stage: "extract",
            label: "④ 核对遗漏收支",
            detail: "沿已完成正文和原交易授权重新核对一次账目",
          });
          continue;
        }
      }
      throw error;
    }
  }
  throw new Error("抽取结算尝试次数异常");
}
