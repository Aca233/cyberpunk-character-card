import { type LogisticsState, routeBlocked } from "./schema";

interface SupplyTransportState {
  readonly dueAt: number;
  readonly remainingMinutes: number;
  readonly paused: boolean;
  /** 本段运输开始计时的下界；商店用创建时刻，诊所用上次核对时刻。 */
  readonly progressAt: number;
  /** 商店解封至少再运一分钟；诊所保留零剩余时间可立即到货的语义。 */
  readonly resumeFloor: 0 | 1;
}

type SupplyTransportStep =
  | {
      readonly kind: "blocked";
      readonly remainingMinutes: number;
      readonly location: string;
      readonly reason: string;
    }
  | {
      readonly kind: "resumed" | "transit";
      readonly dueAt: number;
      readonly remainingMinutes: number;
      readonly ready: boolean;
    };

/** 只计算路线与时间；收货、营业、资产预留及各域的持久化字段由调用方处理。 */
export function advanceSupplyTransport(
  state: SupplyTransportState,
  now: number,
  routes: LogisticsState,
  route: readonly string[],
): SupplyTransportStep {
  const blocked = routeBlocked(routes, route);
  if (blocked && (state.paused || blocked.at <= state.dueAt)) {
    return {
      kind: "blocked",
      remainingMinutes: state.paused
        ? state.remainingMinutes
        : Math.max(1, state.dueAt - Math.max(state.progressAt, blocked.at)),
      location: blocked.location,
      reason: blocked.reason,
    };
  }
  const dueAt = state.paused
    ? now + Math.max(state.resumeFloor, state.remainingMinutes)
    : state.dueAt;
  return {
    kind: state.paused ? "resumed" : "transit",
    dueAt,
    remainingMinutes: Math.max(0, dueAt - now),
    ready: dueAt <= now,
  };
}
