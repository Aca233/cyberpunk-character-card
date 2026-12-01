import { z } from "zod";

/** 容器身份与业务 id 分开保存；site 在现有 DTO 中仍编码为 place。 */
export const ContainerIdSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("player") }),
  ...(["home", "vehicle", "site", "npc"] as const).map((kind) =>
    z.strictObject({ kind: z.literal(kind), id: z.string().min(1) }),
  ),
]);
export type ContainerId =
  | { readonly kind: "player" }
  | { readonly kind: "home" | "vehicle" | "site" | "npc"; readonly id: string };

/** 物理容量以件计；省略或 null 表示不限量，不由座位数、玩家负重或目录缺省值推算。 */
export const ContainerCapacitySchema = z.number().int().nonnegative().nullable().optional();

export type ContainerKind = "home" | "vehicle" | "place" | "npc";

export function placedContainerId(kind: ContainerKind, target: string): ContainerId {
  return { kind: kind === "place" ? "site" : kind, id: target };
}

export function containerHolderId(container: ContainerId): string {
  if (container.kind === "player") return "player";
  return containerHolderTag(container.kind === "site" ? "place" : container.kind, container.id);
}

/** 只有明确编码的身份才可从 holder 判断；裸人物、医生、service、world 等保持外部 custody。 */
export function containerIdFromHolder(holder: string): ContainerId | undefined {
  if (holder === "player") return { kind: "player" };
  const parsed = parseContainerHolder(holder);
  return parsed ? placedContainerId(parsed.kind, parsed.target) : undefined;
}

export function sameContainer(a: ContainerId, b: ContainerId): boolean {
  return a.kind === b.kind && (a.kind === "player" || (b.kind !== "player" && a.id === b.id));
}

/** 超量状态仍可读取和减量；只拒绝超过有限容量的净增加。 */
export function capacityAllowsNetChange(
  capacity: number | null | undefined,
  before: number,
  after: number,
): boolean {
  if (!Number.isSafeInteger(before) || before < 0 || !Number.isSafeInteger(after) || after < 0)
    return false;
  if (capacity == null) return true;
  if (!Number.isSafeInteger(capacity) || capacity < 0) return false;
  return after <= capacity || after <= before;
}

interface ContainerInventory {
  readonly objects: Readonly<Record<string, { readonly holder: string }>>;
  readonly placed: readonly {
    readonly item: string;
    readonly kind: ContainerKind;
    readonly target: string;
    readonly count: number;
  }[];
  readonly backpack: Readonly<Record<string, number>>;
  readonly clothing: Readonly<Record<string, string | undefined>>;
  readonly healing: { readonly id: string; readonly charges: number } | null;
  readonly grenade: { readonly id: string; readonly charges: number } | null;
}

/**
 * DTO 预检与 canonical ledger 使用同一件数语义：独立实体按 custody 计一次，
 * 目录物品按实际 holding 计数；穿搭预设、持用引用、附件与快捷栏用量不复制物件。
 */
export function containerItemUsage(
  container: ContainerId,
  inventory: ContainerInventory,
  cyberware: { readonly parts: Readonly<Record<string, { readonly holder: string }>> },
): number {
  let total = 0;
  const add = (position: ContainerId | undefined, count: number) => {
    if (!position || !sameContainer(position, container)) return;
    total += count;
    if (!Number.isSafeInteger(total) || total < 0) throw new Error("容器物件数量超出安全整数范围");
  };
  for (const [id, object] of Object.entries(inventory.objects)) {
    const explicitNpc = inventory.placed.find(
      (entry) => entry.item === id && entry.kind === "npc" && entry.target === object.holder,
    );
    add(
      explicitNpc
        ? placedContainerId("npc", explicitNpc.target)
        : containerIdFromHolder(object.holder),
      1,
    );
  }
  for (const part of Object.values(cyberware.parts)) add(containerIdFromHolder(part.holder), 1);
  for (const entry of inventory.placed)
    if (!inventory.objects[entry.item])
      add(placedContainerId(entry.kind, entry.target), entry.count);
  if (container.kind === "player") {
    for (const [item, count] of Object.entries(inventory.backpack))
      if (!inventory.objects[item]) add(container, count);
    for (const item of Object.values(inventory.clothing))
      if (item !== undefined && !inventory.objects[item]) add(container, 1);
    for (const slot of [inventory.healing, inventory.grenade])
      if (slot && slot.charges > 0 && !inventory.objects[slot.id]) add(container, 1);
  }
  return total;
}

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
