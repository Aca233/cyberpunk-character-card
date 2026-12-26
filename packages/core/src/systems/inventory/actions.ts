import { z } from "zod";
import { stateOf } from "../../domains";
import { type Command, defineAction } from "../../kernel/system";
import type { WorldState } from "../../kernel/world";
import { HealthStateSchema } from "../health";
import { currentVitals, deathKnown, NpcStateSchema, onStage } from "../npc";
import { WorldClockStateSchema } from "../world";
import { itemCatalog, withWorldObjects } from "./apply";
import { GunsmithActionSchema, type GunsmithCommand, quoteGunsmith } from "./gunsmith";
import {
  availableQuickSupply,
  evaluateFieldAidUse,
  evaluateHealingUse,
  InventoryStateSchema,
} from "./schema";
import { quoteTrade } from "./trade";

/** 从背包装上一件：治疗品和手雷进快捷栏，服装穿到对应的格子；武器进背包即可直接使用 */
export const EquipItemActionSchema = z.strictObject({
  type: z.literal("equipItem"),
  id: z.string().min(1).max(64),
});

/** 非战斗时直接使用治疗品；投掷和其他情境性使用仍走行动回合。 */
export const UseHealingActionSchema = z.strictObject({
  type: z.literal("useHealing"),
  id: z.string().min(1).max(64),
});

/** 把穿着的服装脱下放回背包 */
export const UnequipItemActionSchema = z.strictObject({
  type: z.literal("unequipItem"),
  id: z.string().min(1).max(64),
});

/** 改装件：attach 从背包装到武器上，detach 拆下放回背包 */
export const ModWeaponActionSchema = z.strictObject({
  type: z.literal("modWeapon"),
  action: z.enum(["attach", "detach"]),
  weapon: z.string().min(1).max(64),
  mod: z.string().min(1).max(64),
});

/** 穿搭方案：保存当前 6 格穿着、一键整套换装或删除方案 */
export const OutfitPresetActionSchema = z.strictObject({
  type: z.literal("outfitPreset"),
  action: z.enum(["save", "apply", "delete"]),
  id: z.string().min(1).max(40).optional(),
  name: z.string().min(1).max(20).optional(),
});

/** 非战斗使用带现场急救能力的物品（按 ItemDef.consumableEffect.type === "field-aid" 驱动），可选 targetNpc 为在场受伤同伴处理 */
export const UseFieldAidActionSchema = z.strictObject({
  type: z.literal("useFieldAid"),
  id: z.string().min(1).max(64),
  targetNpc: z.string().min(1).max(64).optional(),
});

/** 非战斗直接服用带结构化效果的常规消耗品（饮料、食物、兴奋剂等） */
export const UseConsumableActionSchema = z.strictObject({
  type: z.literal("useConsumable"),
  id: z.string().min(1).max(64),
});

/** 在商店买一件，放进背包；传 forNpc 时直接为身边同行搭档购入配装 */
export const BuyItemActionSchema = z.strictObject({
  type: z.literal("buyItem"),
  shop: z.string().min(1).max(80),
  id: z.string().min(1).max(64),
  forNpc: z.string().min(1).max(64).optional(),
});

/** 把背包里的一件卖给商店 */
export const SellItemActionSchema = z.strictObject({
  type: z.literal("sellItem"),
  shop: z.string().min(1).max(80),
  id: z.string().min(1).max(64),
});

type ShopAction = z.infer<typeof BuyItemActionSchema> | z.infer<typeof SellItemActionSchema>;

/** 商店的买卖：人要在店里；买的要在货架上、肯卖，卖的只收背包里的 */
function shopCommands(
  world: WorldState,
  action: ShopAction,
  data: Readonly<Record<string, unknown>>,
): Command[] | string {
  const health = HealthStateSchema.parse(stateOf(world, "health"));
  if (health.condition !== "up") return "当前重伤失能，无法进行交易";
  const command = {
    type: "trade",
    action: action.type === "buyItem" ? "buy" : "sell",
    item: action.id,
    with: action.shop,
    reason: "通过商店面板完成交易",
  } as const;
  const quote = quoteTrade(world, data, command, {
    inCombat: inCombat(world),
    ...(action.type === "buyItem" && action.forNpc ? { forNpc: true } : {}),
  });
  if (!quote.ok) return quote.reason;

  if (action.type === "buyItem" && action.forNpc) {
    return [
      {
        type: "inventory.buyForNpc",
        shop: action.shop,
        item: action.id,
        npc: action.forNpc,
        reason: "通过商店面板为同行同伴购入装备",
      },
    ];
  }

  return [command];
}

function inCombat(world: WorldState): boolean {
  return Boolean((stateOf(world, "combat") as { active?: unknown } | undefined)?.active);
}

/** 装备栏、工作台和商店的操作：只翻成指令，统一由操作入口结算 */
export const inventoryActions = {
  useHealing: defineAction({
    schema: UseHealingActionSchema,
    commands: (action, { world, data }) => {
      if (inCombat(world)) return "交战中治疗需要结合掩护和当前处境，请在行动里描述";
      const inventory = InventoryStateSchema.parse(stateOf(world, "inventory"));
      const def =
        inventory.objects[action.id]?.definition ??
        itemCatalog(withWorldObjects(data, inventory.objects)).get(action.id);
      if (def?.kind !== "healing") return "这件物品不是治疗品";
      const held = inventory.healing;
      const current = held?.id === action.id;
      if (!current && (inventory.backpack[action.id] ?? 0) < 1) {
        return "背包里没有这件治疗品";
      }
      const available = current
        ? availableQuickSupply(inventory, "healing")
        : (inventory.objects[action.id]?.remaining ?? def.charges ?? 1) > 0;
      if (!available) return "这份补给已经耗尽，需要实际取得补充品";
      const health = HealthStateSchema.parse(stateOf(world, "health"));
      const healBlocked = evaluateHealingUse(health, {
        name: def.name,
        healPercent: def.healPercent,
      });
      if (healBlocked) return healBlocked;
      const commands: Command[] = [];
      if (!current) {
        commands.push({
          type: "item",
          action: "equip",
          id: action.id,
          reason: "使用背包里的治疗品",
        });
      }
      commands.push({ type: "heal", source: "maxdoc" });
      return commands;
    },
  }),
  // 战斗里换装备要花一个动作，只能在行动里说
  equipItem: defineAction({
    schema: EquipItemActionSchema,
    commands: (action, { world, data }) => {
      if (inCombat(world)) return "战斗中换装备要花一个动作，在行动里写";
      if (HealthStateSchema.parse(stateOf(world, "health")).condition !== "up")
        return "当前重伤失能，无法穿脱或调整装备";
      const def = itemCatalog(data).get(action.id);
      if (def?.kind === "weapon") return "武器放进背包即可直接使用，无需装武器槽";
      return [
        {
          type: "item",
          action: "equip",
          id: action.id,
          reason: "在装备栏里换",
        },
      ];
    },
  }),
  unequipItem: defineAction({
    schema: UnequipItemActionSchema,
    commands: (action, { world, data }) => {
      if (inCombat(world)) return "战斗中换装备要花一个动作，在行动里写";
      if (HealthStateSchema.parse(stateOf(world, "health")).condition !== "up")
        return "当前重伤失能，无法穿脱或调整装备";
      const def = itemCatalog(data).get(action.id);
      if (def?.kind === "weapon") return "武器已在随身背包里，无需单独收起";
      return [{ type: "item", action: "unequip", id: action.id, reason: "在装备栏里换" }];
    },
  }),
  modWeapon: defineAction({
    schema: ModWeaponActionSchema,
    commands: (action, { world }) => {
      if (inCombat(world)) return "战斗中来不及改装武器";
      if (HealthStateSchema.parse(stateOf(world, "health")).condition !== "up")
        return "当前重伤失能，无法拆装武器配件";
      return [
        { type: "inventory.mod", action: action.action, weapon: action.weapon, mod: action.mod },
      ];
    },
  }),
  outfitPreset: defineAction({
    schema: OutfitPresetActionSchema,
    commands: (action, { world }) => {
      if (action.action === "apply" && inCombat(world)) {
        return "战斗中来不及整套换装，请在行动里描述";
      }
      if (
        action.action === "apply" &&
        HealthStateSchema.parse(stateOf(world, "health")).condition !== "up"
      ) {
        return "当前重伤失能，无法换装";
      }
      return [
        {
          type: "inventory.outfit",
          action: action.action,
          ...(action.id ? { id: action.id } : {}),
          ...(action.name ? { name: action.name } : {}),
        },
      ];
    },
  }),
  useFieldAid: defineAction({
    schema: UseFieldAidActionSchema,
    commands: (action, { world, data }) => {
      if (inCombat(world)) return "交战中来不及自行包扎，请在行动里描述";
      const health = HealthStateSchema.parse(stateOf(world, "health"));
      if (health.condition !== "up") return "当前伤势过重，无法自行包扎";
      const inventory = InventoryStateSchema.parse(stateOf(world, "inventory"));
      const catalog = itemCatalog(withWorldObjects(data, inventory.objects));
      const def = inventory.objects[action.id]?.definition ?? catalog.get(action.id);
      const effect = def?.consumableEffect;
      if (!def || effect?.type !== "field-aid") return "这件物品不能用于现场包扎处理";
      if ((inventory.backpack[action.id] ?? 0) < 1) {
        return `背包里没有${def.name}`;
      }
      if (action.targetNpc) {
        if (!effect.allowCompanion) return `${def.name}不支持直接替同伴使用`;
        const npcState = NpcStateSchema.parse(stateOf(world, "npc"));
        const npc = npcState.npcs[action.targetNpc];
        if (!npc) return "对方不在现场，无法当场包扎";
        if (deathKnown(npc)) return `${npc.name}已经死亡，无法包扎`;
        const clock = WorldClockStateSchema.parse(stateOf(world, "world"));
        if (!onStage(npc, { location: clock.location, sceneStartedAt: clock.sceneStartedAt })) {
          return `${npc.name}不在现场，无法当场包扎`;
        }
        if (!npc.alive) return `${npc.name}已经死亡，无法包扎`;
        const vitals = currentVitals(npc, data, world.time);
        const check = evaluateFieldAidUse(
          { condition: vitals.condition, injuries: vitals.injuries },
          effect,
          npc.name,
        );
        if (!check.ok) return check.reason;
        const injury = vitals.injuries[check.injuryIndex];
        if (!injury || injury.tier === "lethal") return "当前没有可处理的伤口";
        return [
          {
            type: "item",
            action: "use",
            id: action.id,
            reason: `用${def.name}替${npc.name}处理伤口`,
          },
          {
            type: "npc.fieldAid",
            id: npc.id,
            injury: injury.id,
            tier: injury.tier,
          },
        ];
      }
      const check = evaluateFieldAidUse(health, effect);
      if (!check.ok) return check.reason;
      const target = health.injuries[check.injuryIndex];
      if (!target) return "当前没有可处理的伤口";
      return [
        {
          type: "item",
          action: "use",
          id: action.id,
          reason: `使用${def.name}处理伤口`,
        },
        { type: "health.treat", id: target.id },
      ];
    },
  }),
  useConsumable: defineAction({
    schema: UseConsumableActionSchema,
    commands: (action, { world, data }) => {
      if (inCombat(world)) return "交战中使用消耗品需要结合现场空当，请在行动里描述";
      const health = HealthStateSchema.parse(stateOf(world, "health"));
      if (health.condition !== "up") return "当前伤势过重，无法自行服用消耗品";
      const inventory = InventoryStateSchema.parse(stateOf(world, "inventory"));
      const catalog = itemCatalog(withWorldObjects(data, inventory.objects));
      const def = inventory.objects[action.id]?.definition ?? catalog.get(action.id);
      if (def?.kind !== "consumable") return "这件物品不是常规消耗品";
      if (def.suppressant) return "神经压制剂请走压制剂注射入口";
      const effect = def.consumableEffect;
      if (!effect || effect.type === "field-aid") {
        return "这件消耗品需要结合当前情境使用，请在行动里描述";
      }
      if ((inventory.backpack[action.id] ?? 0) < 1) {
        return `背包里没有${def.name}`;
      }
      return [{ type: "item", action: "use", id: action.id, reason: `在物品栏使用${def.name}` }];
    },
  }),
  buyItem: defineAction({
    schema: BuyItemActionSchema,
    commands: (action, { world, data }) => shopCommands(world, action, data),
  }),
  sellItem: defineAction({
    schema: SellItemActionSchema,
    commands: (action, { world, data }) => shopCommands(world, action, data),
  }),
  gunsmith: defineAction({
    schema: GunsmithActionSchema,
    commands: (action, { world, data }) => {
      if (inCombat(world)) return "战斗中无法进行枪匠工坊改装";
      if (HealthStateSchema.parse(stateOf(world, "health")).condition !== "up")
        return "当前重伤失能，无法操作枪匠工坊";
      const command: GunsmithCommand = {
        ...action,
        reason: "通过枪匠工坊完成定制服务",
      };
      const quoted = quoteGunsmith(world, data, command);
      if (!quoted.ok) return quoted.reason;
      if (quoted.quote.blocked) return quoted.quote.blocked;
      return [command];
    },
  }),
};
