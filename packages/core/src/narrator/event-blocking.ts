export interface EventDependencyState {
  readonly status: "applied" | "failed" | "blocked";
  readonly reason?: string;
}

/** 仅沿已记录的真实事件依赖传播失败。$action 的具体操作依赖由结算层展开。 */
export function classifyEventDependencies(
  requires: readonly string[],
  prior: ReadonlyMap<string, EventDependencyState>,
): { readonly status: "failed" | "blocked"; readonly reason: string } | undefined {
  for (const dependency of requires) {
    if (dependency === "$action") continue;
    const previous = prior.get(dependency);
    if (!previous) return { status: "failed", reason: `依赖 ${dependency} 必须是此前已声明的事件` };
    if (previous.status !== "applied")
      return {
        status: "blocked",
        reason: `依赖事件 ${dependency} 未生效：${previous.reason ?? previous.status}`,
      };
  }
  return undefined;
}
