import { z } from "zod";
import { stateOf } from "../../domains";
import { defineAction } from "../../kernel/system";
import type { CombatState } from "../combat";
import type { InventoryState } from "../inventory";
import { heldChipDefinition } from "./apply";
import { SHARDS_READ_BATCH } from "./schema";

/** 数据库页打开芯片：只提交本次实际展示的芯片 id；不调用模型，不花游戏时间 */
export const ReadShardsActionSchema = z.strictObject({
  type: z.literal("readShards"),
  ids: z.array(z.number().int().min(1)).min(1).max(SHARDS_READ_BATCH),
});

export const InspectChipActionSchema = z.strictObject({
  type: z.literal("inspectChip"),
  carrier: z.string().min(1),
  device: z.string().min(1).optional(),
});

export const EquipChipActionSchema = z.strictObject({
  type: z.literal("equipChip"),
  carrier: z.string().min(1),
});

export const UnequipChipActionSchema = z.strictObject({
  type: z.literal("unequipChip"),
  carrier: z.string().min(1),
});

function inCombat(world: Parameters<typeof stateOf>[0]): boolean {
  return stateOf<CombatState>(world, "combat").active !== null;
}

/** 数据库与芯片槽操作：只翻成指令，统一由操作入口结算 */
export const shardsActions = {
  readShards: defineAction({
    schema: ReadShardsActionSchema,
    commands: (action) => [{ type: "shards.read", ids: action.ids }],
  }),
  inspectChip: defineAction({
    schema: InspectChipActionSchema,
    commands(action, ctx) {
      if (inCombat(ctx.world)) return "交战中来不及用隔离读写器查毒";
      const inv = stateOf<InventoryState>(ctx.world, "inventory");
      const device =
        action.device ??
        Object.keys(inv.backpack).find((id) => {
          const def = heldChipDefinition(inv, ctx.data, id);
          return def?.chipDevice === "reader-writer" || def?.chipDevice === "reader";
        });
      if (!device) return "随身没有隔离读写器，无法进行沙盒查毒";
      return [{ type: "chip", action: "inspect", carrier: action.carrier, device }];
    },
  }),
  equipChip: defineAction({
    schema: EquipChipActionSchema,
    commands(action, ctx) {
      if (inCombat(ctx.world)) return "交战中来不及插拔颈后神经芯片";
      return [{ type: "chip", action: "equip", carrier: action.carrier }];
    },
  }),
  unequipChip: defineAction({
    schema: UnequipChipActionSchema,
    commands(action, ctx) {
      if (inCombat(ctx.world)) return "交战中来不及插拔颈后神经芯片";
      return [{ type: "chip", action: "unequip", carrier: action.carrier }];
    },
  }),
};
