import {
  effectiveTurns,
  type LogRecord,
  TurnInputSchema,
  turnInputKey,
  type VoidRecord,
  voidedSeqs,
} from "@cp/core";

/** 只在内存构造撤销前缀。生成、断点校验和恢复必须使用完全相同的有效历史。 */
export function replacementPrefix(
  records: readonly LogRecord[],
  from: number,
  inputKey: string,
  at: string,
): VoidRecord[] {
  const latest = effectiveTurns(records).at(-1);
  if (
    !latest ||
    latest.seq !== from ||
    turnInputKey(TurnInputSchema.parse(latest.input)) !== inputKey
  ) {
    throw new Error("重发目标不再是当前最后一轮，或输入与原始行动不一致。请刷新后重试。");
  }
  const voided = voidedSeqs(records);
  const targets = records.slice(from).filter((r) => r.kind !== "void" && !voided.has(r.seq));
  if (targets.some((target) => target.kind === "action")) {
    throw new Error(
      "本轮之后还有界面操作或私信。重发会丢失后续操作，请先核对记录，如需撤销请明确选择退回。",
    );
  }
  return targets.map((target, index) => ({
    kind: "void",
    seq: records.length + index,
    target: target.seq,
    reason: "regenerate",
    at,
  }));
}
