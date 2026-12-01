import type { OperationStateId } from "../domains/operation-state";
import type { WorldState } from "./world";

/** 操作内的显式查询输入，不是可保存的世界状态。 */
export interface QuerySnapshot {
  readonly kind: "query-snapshot";
  readonly time: number;
  readonly inputs: Readonly<Partial<Record<OperationStateId, unknown>>>;
}

export type WorldReadModel = WorldState | QuerySnapshot;

/** 仅传入本操作获准查询的 DTO 与尚未提交的自有草稿。 */
export function querySnapshot(time: number, inputs: QuerySnapshot["inputs"]): QuerySnapshot {
  return Object.freeze({
    kind: "query-snapshot",
    time,
    inputs: Object.freeze({ ...inputs }),
  });
}
