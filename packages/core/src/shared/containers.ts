export type ContainerKind = "home" | "vehicle" | "place" | "npc";

/** 人物仍以其实体 id 持有物件，其余容器使用带类型的身份，避免同名串联。 */
export function containerHolderTag(kind: ContainerKind, target: string): string {
  return kind === "npc" ? target : `${kind}:${target}`;
}

/** 只解析明确的物理容器前缀；player、world、手术及人物 id 不冒充容器。 */
export function parseContainerHolder(
  holder: string,
): { readonly kind: Exclude<ContainerKind, "npc">; readonly target: string } | undefined {
  const match = /^(home|vehicle|place):(.+)$/.exec(holder);
  return match
    ? { kind: match[1] as Exclude<ContainerKind, "npc">, target: match[2] as string }
    : undefined;
}

/** 转移只减少同一来源的实际数量；独立物件不能以堆叠数量复制。 */
export function physicalTransferIssue(input: {
  readonly quantity: number;
  readonly available: number;
  readonly unique?: boolean;
  readonly actualHolder?: string;
  readonly expectedHolder?: string;
}): "insufficient" | "unique-count" | "holder" | undefined {
  if (
    !Number.isSafeInteger(input.quantity) ||
    input.quantity < 1 ||
    input.available < input.quantity
  )
    return "insufficient";
  if (input.unique && (input.quantity !== 1 || input.available !== 1)) return "unique-count";
  if (input.actualHolder !== undefined && input.actualHolder !== input.expectedHolder)
    return "holder";
  return undefined;
}
