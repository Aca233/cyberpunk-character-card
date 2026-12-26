import { z } from "zod";
import { stateOf } from "../../domains";
import { type Command, defineAction } from "../../kernel/system";
import { HealthStateSchema } from "../health";
import type { InventoryState } from "../inventory/schema";
import type { NpcState } from "../npc";
import { WorldClockStateSchema } from "../world";
import { CombatStateSchema } from "./schema";

/** 战后在当前地点拾取倒地/阵亡敌人身上的单件战利品 */
export const LootCombatItemActionSchema = z.strictObject({
  type: z.literal("lootCombatItem"),
  from: z.string().min(1).max(80),
  item: z.string().min(1).max(120),
});

/** 战后一键拾取当前地点指定目标或全部未拾取战利品 */
export const LootCombatAllActionSchema = z.strictObject({
  type: z.literal("lootCombatAll"),
  from: z.string().min(1).max(80).optional(),
});

export const combatActions = {
  lootCombatItem: defineAction({
    schema: LootCombatItemActionSchema,
    commands: (action, { world }) => {
      const combat = CombatStateSchema.parse(stateOf(world, "combat"));
      if (combat.active) return "交战中拾取战利品需要在行动里描述";
      const health = HealthStateSchema.parse(stateOf(world, "health"));
      if (health.condition !== "up") return "当前伤势过重，无法自行搜刮战利品";
      const here = WorldClockStateSchema.parse(stateOf(world, "world")).location;
      const entry = combat.groundLoot.find(
        (l) => l.from === action.from && l.location === here && l.items.includes(action.item),
      );
      if (!entry) return "这里已经找不到这件战利品了";
      return [{ type: "combat", action: "loot", target: entry.from, item: action.item }];
    },
  }),
  lootCombatAll: defineAction({
    schema: LootCombatAllActionSchema,
    commands: (action, { world }) => {
      const combat = CombatStateSchema.parse(stateOf(world, "combat"));
      if (combat.active) return "交战中拾取战利品需要在行动里描述";
      const health = HealthStateSchema.parse(stateOf(world, "health"));
      if (health.condition !== "up") return "当前伤势过重，无法自行搜刮战利品";
      const here = WorldClockStateSchema.parse(stateOf(world, "world")).location;
      const npcs = (stateOf(world, "npc") as NpcState | undefined)?.npcs ?? {};
      const objects = stateOf<InventoryState>(world, "inventory").objects;
      const targets = combat.groundLoot.filter(
        (l) =>
          l.location === here &&
          l.items.length > 0 &&
          (action.from === undefined || l.from === action.from),
      );
      const commands: Command[] = targets.flatMap((entry) => {
        const items =
          entry.npc === null
            ? entry.items.filter((id) => !objects[id])
            : (() => {
                const card = npcs[entry.npc];
                if (!card || (card.location !== null && card.location !== here)) return [];
                if (
                  card.alive &&
                  card.vitals?.condition !== "down" &&
                  card.vitals?.condition !== "dying"
                ) {
                  return [];
                }
                return entry.items.filter(
                  (id) =>
                    card.body?.gear.includes(id) &&
                    (!objects[id] || objects[id]?.holder === entry.npc),
                );
              })();
        return items.map((item) => ({
          type: "combat",
          action: "loot",
          target: entry.from,
          item,
        }));
      });
      if (commands.length === 0) return "当前地点没有可拾取的战利品";
      return commands;
    },
  }),
};
