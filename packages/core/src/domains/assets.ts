import { z } from "zod";
import {
  type ContainerId,
  ContainerIdSchema,
  capacityAllowsNetChange,
  containerHolderId,
  containerIdFromHolder,
  placedContainerId,
  sameContainer,
} from "../shared/containers";
import { CyberwarePartSchema, type CyberwareState } from "../systems/cyberware/schema";
import {
  ClothingSlotSchema,
  type InventoryState,
  InventoryStateSchema,
  type PlacedItem,
  WorldObjectSchema,
} from "../systems/inventory/schema";

export { type ContainerId, ContainerIdSchema } from "../shared/containers";

/** Last recorded location is retained verbatim; it is not the player's live location. */
export const AssetCustodySchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("container"),
    container: ContainerIdSchema,
    recordedLocation: z.string().nullable(),
  }),
  z.strictObject({
    kind: z.literal("external"),
    holder: z.string().min(1),
    recordedLocation: z.string().nullable(),
  }),
]);
type AssetCustody = z.infer<typeof AssetCustodySchema>;

/** Unique-item slots refer to the entity's custody instead of storing a second position. */
const AssetPositionSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("container"), container: ContainerIdSchema }),
  z.strictObject({ kind: z.literal("entity"), asset: z.string().min(1) }),
]);
type AssetPosition = z.infer<typeof AssetPositionSchema>;

export const AssetEntitySchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("item"),
    value: WorldObjectSchema.omit({ holder: true, location: true }).strict(),
    custody: AssetCustodySchema,
  }),
  z.strictObject({
    kind: z.literal("cyberware"),
    value: CyberwarePartSchema.omit({ holder: true, location: true }).strict(),
    custody: AssetCustodySchema,
  }),
  z.strictObject({
    kind: z.literal("backpack"),
    value: z.strictObject({
      item: z.string().min(1),
      count: z.number().int().min(1),
      position: AssetPositionSchema,
    }),
  }),
  z.strictObject({
    kind: z.literal("worn"),
    value: z.strictObject({
      item: z.string().min(1),
      slot: ClothingSlotSchema,
      position: AssetPositionSchema,
    }),
  }),
  z.strictObject({
    kind: z.literal("quick"),
    value: z.strictObject({
      slot: z.enum(["healing", "grenade"]),
      id: z.string().min(1),
      charges: z.number().int().min(0),
      max: z.number().int().min(1),
      position: AssetPositionSchema,
    }),
  }),
  z.strictObject({
    kind: z.literal("placed"),
    value: z.strictObject({
      item: z.string().min(1),
      count: z.number().int().min(1),
      position: AssetPositionSchema,
      recordedLocation: z.string().nullable(),
      note: z.string().min(1).max(120).optional(),
      since: z.number().int(),
    }),
  }),
]);
export type AssetEntity = z.infer<typeof AssetEntitySchema>;
export type AssetLedger = Record<string, AssetEntity>;

export interface PhysicalContainerUsage {
  readonly container: ContainerId;
  readonly count: number;
}

export function containerIdentity(container: ContainerId): string {
  return JSON.stringify(container.kind === "player" ? ["player"] : [container.kind, container.id]);
}

/** Entities count once at their custody; slot references never duplicate their quantity. */
export function physicalContainerUsage(ledger: AssetLedger): readonly PhysicalContainerUsage[] {
  const usage = new Map<string, PhysicalContainerUsage>();
  const add = (container: ContainerId, count: number) => {
    if (count === 0) return;
    const key = containerIdentity(container);
    const total = (usage.get(key)?.count ?? 0) + count;
    if (!Number.isSafeInteger(total) || total < 0) throw new Error("容器物件数量超出安全整数范围");
    usage.set(key, { container, count: total });
  };
  for (const row of Object.values(ledger)) {
    if (row.kind === "item" || row.kind === "cyberware") {
      if (row.custody.kind === "container") add(row.custody.container as ContainerId, 1);
    } else if (row.value.position.kind === "container") {
      const count =
        row.kind === "backpack" || row.kind === "placed"
          ? row.value.count
          : row.kind === "quick" && row.value.charges === 0
            ? 0
            : 1;
      add(row.value.position.container as ContainerId, count);
    }
  }
  return [...usage.values()];
}

export interface InventoryCapacityState {
  readonly assets: AssetLedger;
  readonly homes: readonly { readonly id: string; readonly capacity?: number | null }[];
  readonly mobility: {
    readonly vehicles: readonly { readonly id: string; readonly capacity?: number | null }[];
  };
}

/** Only this owner's facts are inspected; overfull saves remain valid and may be reduced. */
export function assertInventoryCapacity(
  before: readonly PhysicalContainerUsage[],
  after: InventoryCapacityState,
): void {
  const prior = new Map(before.map((entry) => [containerIdentity(entry.container), entry.count]));
  const next = new Map(
    physicalContainerUsage(after.assets).map((entry) => [
      containerIdentity(entry.container),
      entry.count,
    ]),
  );
  for (const [kind, containers] of [
    ["home", after.homes],
    ["vehicle", after.mobility.vehicles],
  ] as const) {
    for (const container of containers) {
      if (container.capacity == null) continue;
      const key = containerIdentity({ kind, id: container.id });
      const count = next.get(key) ?? 0;
      if (!capacityAllowsNetChange(container.capacity, prior.get(key) ?? 0, count))
        throw new Error(
          `物理容器 ${kind}:${container.id} 容量不足：上限 ${container.capacity} 件，转移后为 ${count} 件`,
        );
    }
  }
}

export const InventoryAssetOrderSchema = z.strictObject({
  objects: z.array(z.string()),
  backpack: z.array(z.string()),
  clothing: z.array(ClothingSlotSchema),
});
export type InventoryAssetOrder = z.infer<typeof InventoryAssetOrderSchema>;

function placedContainer(entry: Pick<PlacedItem, "kind" | "target">): ContainerId {
  return placedContainerId(entry.kind, entry.target);
}

function holderOf(container: ContainerId): string {
  return containerHolderId(container);
}

function custodyOf(
  holder: string,
  location: string | null,
  placements: readonly PlacedItem[] = [],
): AssetCustody {
  // Only an explicit NPC placement can disambiguate a bare person id from a doctor/custodian.
  const placed = placements.find((entry) => entry.kind === "npc" && entry.target === holder);
  const container = placed ? placedContainer(placed) : containerIdFromHolder(holder);
  return container
    ? { kind: "container", container, recordedLocation: location }
    : { kind: "external", holder, recordedLocation: location };
}

function legacyCustody(custody: AssetCustody): { holder: string; location: string | null } {
  return {
    holder:
      custody.kind === "container" ? holderOf(custody.container as ContainerId) : custody.holder,
    location: custody.recordedLocation,
  };
}

function positionOf(state: InventoryState, item: string, container: ContainerId): AssetPosition {
  return state.objects[item]
    ? { kind: "entity", asset: `item:${item}` }
    : { kind: "container", container };
}

export function inventoryAssetFields(state: InventoryState): {
  readonly assets: AssetLedger;
  readonly order: InventoryAssetOrder;
} {
  const assets: AssetLedger = {};
  for (const [id, object] of Object.entries(state.objects)) {
    const { holder, location, ...value } = object;
    assets[`item:${id}`] = {
      kind: "item",
      value,
      custody: custodyOf(
        holder,
        location,
        state.placed.filter((entry) => entry.item === id),
      ),
    };
  }
  for (const [item, count] of Object.entries(state.backpack))
    assets[`backpack:${item}`] = {
      kind: "backpack",
      value: { item, count, position: positionOf(state, item, { kind: "player" }) },
    };
  for (const [slot, item] of Object.entries(state.clothing)) {
    if (item === undefined) continue;
    assets[`worn:${slot}`] = {
      kind: "worn",
      value: {
        item,
        slot: slot as keyof InventoryState["clothing"],
        position: positionOf(state, item, { kind: "player" }),
      },
    };
  }
  for (const slot of ["healing", "grenade"] as const) {
    const quick = state[slot];
    if (quick)
      assets[`quick:${slot}`] = {
        kind: "quick",
        value: { ...quick, slot, position: positionOf(state, quick.id, { kind: "player" }) },
      };
  }
  for (const [index, entry] of state.placed.entries()) {
    const { kind: _kind, target: _target, location, ...value } = entry;
    const position = positionOf(state, entry.item, placedContainer(entry));
    if (position.kind === "entity") {
      const entity = assets[position.asset];
      if (
        entity?.kind !== "item" ||
        entity.custody.kind !== "container" ||
        !sameContainer(entity.custody.container as ContainerId, placedContainer(entry))
      )
        throw new Error(`独立物件 ${entry.item} 的留置记录与实际保管者冲突，不能静默迁移`);
    }
    assets[`placed:${index}`] = {
      kind: "placed",
      value: { ...value, position, recordedLocation: location },
    };
  }
  return {
    assets,
    order: {
      objects: Object.keys(state.objects),
      backpack: Object.keys(state.backpack),
      clothing: Object.keys(state.clothing) as InventoryAssetOrder["clothing"],
    },
  };
}

export function cyberwareAssetFields(parts: CyberwareState["parts"]): AssetLedger {
  return Object.fromEntries(
    Object.entries(parts).map(([id, part]) => {
      const { holder, location, ...value } = part;
      return [
        `cyberware:${id}`,
        { kind: "cyberware", value, custody: custodyOf(holder, location) },
      ];
    }),
  );
}

function requireRow<K extends AssetEntity["kind"]>(ledger: AssetLedger, key: string, kind: K) {
  const row = ledger[key];
  if (!row || row.kind !== kind) throw new Error(`物理资产索引 ${key} 缺失或类型错误`);
  return row as Extract<AssetEntity, { kind: K }>;
}

function containerOf(ledger: AssetLedger, position: AssetPosition): ContainerId {
  if (position.kind === "container") return position.container as ContainerId;
  const row = requireRow(ledger, position.asset, "item");
  if (row.custody.kind !== "container") throw new Error("留置物件没有可解析的物理容器");
  return row.custody.container as ContainerId;
}

/** The application-facing DTO remains exact; the ledger owns every physical position. */
export function inventoryAssetState(ledger: AssetLedger, order: InventoryAssetOrder) {
  const objects = Object.fromEntries(
    order.objects.map((id) => {
      const row = requireRow(ledger, `item:${id}`, "item");
      return [id, { ...row.value, ...legacyCustody(row.custody) }];
    }),
  );
  const backpack = Object.fromEntries(
    order.backpack.map((id) => [id, requireRow(ledger, `backpack:${id}`, "backpack").value.count]),
  );
  const clothing = Object.fromEntries(
    order.clothing.map((slot) => [slot, requireRow(ledger, `worn:${slot}`, "worn").value.item]),
  );
  const quick = (slot: "healing" | "grenade") => {
    const row = ledger[`quick:${slot}`];
    if (!row) return null;
    const { id, charges, max } = requireRow(ledger, `quick:${slot}`, "quick").value;
    return { id, charges, max };
  };
  const placed = Object.entries(ledger)
    .filter(([, row]) => row.kind === "placed")
    .sort(([a], [b]) => Number(a.slice(7)) - Number(b.slice(7)))
    .map(([, row]) => {
      if (row.kind !== "placed") throw new Error("物理资产留置类型错误");
      const { position, recordedLocation, ...value } = row.value;
      const container = containerOf(ledger, position);
      if (container.kind === "player") throw new Error("玩家随身容器不能作为留置地点");
      return {
        ...value,
        kind: container.kind === "site" ? "place" : container.kind,
        target: container.id,
        location: recordedLocation,
      };
    });
  return {
    objects,
    backpack,
    clothing,
    healing: quick("healing"),
    grenade: quick("grenade"),
    placed,
  };
}

export function cyberwareAssetState(
  ledger: AssetLedger,
  order: readonly string[],
): CyberwareState["parts"] {
  return Object.fromEntries(
    order.map((id) => {
      const row = requireRow(ledger, `cyberware:${id}`, "cyberware");
      return [id, { ...row.value, ...legacyCustody(row.custody) }];
    }),
  );
}

export function validateInventoryAssets(
  raw: unknown,
  rawOrder: unknown,
  rawPartOrder: unknown,
): void {
  const ledger = z.record(z.string(), AssetEntitySchema).parse(raw);
  const order = InventoryAssetOrderSchema.parse(rawOrder);
  const partOrder = z.array(z.string()).parse(rawPartOrder);
  const manifested = new Set<string>();
  for (const [key, row] of Object.entries(ledger)) {
    if (!key.startsWith(`${row.kind}:`)) throw new Error(`物理资产身份索引错误：${key}`);
    if (row.kind === "backpack" && key !== `backpack:${row.value.item}`)
      throw new Error("背包资产身份不一致");
    if (row.kind === "worn" && key !== `worn:${row.value.slot}`)
      throw new Error("穿着资产槽位不一致");
    if (row.kind === "quick" && key !== `quick:${row.value.slot}`)
      throw new Error("快捷资产槽位不一致");
    if (row.kind === "cyberware" && key !== `cyberware:${row.value.id}`)
      throw new Error("义体资产身份不一致");
    if (row.kind === "item" || row.kind === "cyberware") {
      if (
        row.custody.kind === "external" &&
        (row.custody.holder === "player" || /^(home|vehicle|place):.+$/.test(row.custody.holder))
      )
        throw new Error("已知物理容器不能伪装成外部保管者");
      continue;
    }
    const position = row.value.position;
    if (position.kind === "entity") {
      const item = row.kind === "quick" ? row.value.id : row.value.item;
      if (position.asset !== `item:${item}`) throw new Error("物理槽位引用了不同的独立物件");
      const entity = requireRow(ledger, position.asset, "item");
      // An exhausted quick slot is retained as a zero-charge UI reference, not another item.
      const exhausted = row.kind === "quick" && row.value.charges === 0;
      if (!exhausted) {
        if (manifested.has(position.asset)) throw new Error("同一独立物件不能占据多个物理槽位");
        manifested.add(position.asset);
      }
      if ((row.kind === "backpack" || row.kind === "placed") && row.value.count !== 1)
        throw new Error("独立物件的物理数量必须为一");
      if (
        row.kind !== "placed" &&
        !exhausted &&
        (entity.custody.kind !== "container" || entity.custody.container.kind !== "player")
      )
        throw new Error("随身槽位引用的独立物件实际不在玩家容器");
    } else {
      const item = row.kind === "quick" ? row.value.id : row.value.item;
      if (Object.hasOwn(ledger, `item:${item}`))
        throw new Error("独立物件的槽位必须引用唯一实体保管记录");
      if (row.kind !== "placed" && position.container.kind !== "player")
        throw new Error("随身物理槽位必须位于玩家容器");
    }
  }
  for (const [field, kind] of [
    ["objects", "item"],
    ["backpack", "backpack"],
    ["clothing", "worn"],
  ] as const) {
    const expected = Object.keys(ledger)
      .filter((key) => key.startsWith(`${kind}:`))
      .map((key) => key.slice(kind.length + 1));
    const keys = order[field];
    if (
      new Set(keys).size !== keys.length ||
      keys.length !== expected.length ||
      keys.some((key) => !expected.includes(key))
    )
      throw new Error(`物理资产 ${field} 顺序索引不一致`);
  }
  const partIds = Object.keys(ledger)
    .filter((key) => key.startsWith("cyberware:"))
    .map((key) => key.slice(10));
  if (
    new Set(partOrder).size !== partOrder.length ||
    partIds.length !== partOrder.length ||
    partOrder.some((id) => !partIds.includes(id))
  )
    throw new Error("物理资产义体顺序索引不一致");
  const placed = Object.keys(ledger)
    .filter((key) => key.startsWith("placed:"))
    .map((key) => key.slice(7))
    .sort((a, b) => Number(a) - Number(b));
  if (placed.some((key, index) => key !== String(index)))
    throw new Error("物理资产留置顺序索引不连续");
  // Exercise every reference and reject obsolete or incomplete development layouts.
  const dto = inventoryAssetState(ledger, order);
  InventoryStateSchema.pick({
    objects: true,
    backpack: true,
    clothing: true,
    healing: true,
    grenade: true,
    placed: true,
  }).parse(dto);
}
