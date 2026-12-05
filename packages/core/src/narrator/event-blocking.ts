import type { Command } from "../kernel/system";

export interface EventDependencyState {
  readonly status: "applied" | "failed" | "blocked";
  readonly reason?: string;
  readonly blockedByAction?: true;
}

export interface EventDependencyFailure {
  readonly status: "failed" | "blocked";
  readonly reason: string;
  readonly blockedByAction?: true;
}

/** 判定指令是否属于推进/收益类结果，沿用主行动阻断时的兜底边界。 */
export function isGainOrProgressCommand(command: Command): boolean {
  const rec = command as Readonly<Record<string, unknown>>;
  switch (command.type) {
    case "loot":
    case "npcDeath":
    case "breach":
      return true;
    case "money":
      return typeof rec.delta === "number" && rec.delta > 0;
    case "item":
      return rec.action === "gain";
    case "cyberware":
      return rec.action === "install" || rec.action === "buy";
    case "vehicle":
      return rec.action === "buy" || rec.action === "steal" || rec.action === "sell";
    case "home":
      return rec.action === "gain";
    case "jobEnd":
      return rec.outcome === "clean" || rec.outcome === "messy";
    case "faction":
      return rec.turfChange === "gain";
    default:
      return false;
  }
}

/** 检查全部前提；真实依赖错误不能因 $action 或其阻断后代的顺序而被掩盖。 */
export function classifyEventDependencies(
  requires: readonly string[],
  prior: ReadonlyMap<string, EventDependencyState>,
  actionFailure?: string,
): EventDependencyFailure | undefined {
  let failed: EventDependencyFailure | undefined;
  let actionBlocked: EventDependencyFailure | undefined;
  for (const dependency of requires) {
    if (dependency === "$action") {
      if (actionFailure !== undefined)
        actionBlocked ??= {
          status: "blocked",
          reason: `玩家行动未成立：${actionFailure}`,
          blockedByAction: true,
        };
      continue;
    }
    const previous = prior.get(dependency);
    if (!previous) {
      failed ??= {
        status: "failed",
        reason: `依赖 ${dependency} 必须是此前已声明的事件`,
      };
      continue;
    }
    if (previous.status === "applied") continue;
    const reason = `依赖事件 ${dependency} 未生效：${previous.reason ?? previous.status}`;
    if (previous.status === "blocked" && previous.blockedByAction === true)
      actionBlocked ??= { status: "blocked", reason, blockedByAction: true };
    else failed ??= { status: "blocked", reason };
  }
  return failed ?? actionBlocked;
}
