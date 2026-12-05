import { z } from "zod";
import {
  NewItemAbilitySchema,
  NewItemArtSchema,
  NpcCreateBodyItemDefsItemBraindanceDeviceSchema,
  NpcCreateBodyItemDefsItemProtectionSchema,
  NpcCreateBodyItemDefsItemSchema,
} from "./shared";

const ItemOriginSchema = z
  .string()
  .trim()
  .min(1)
  .max(240)
  .describe(
    "新物件的真实来源及此前归属；与 definition 同填，仅依据已发生事实，不以放置位置或动作代替",
  );

function requireItemDefinitionOrigin(
  value: { readonly definition?: unknown; readonly origin?: string | undefined },
  ctx: z.RefinementCtx,
): void {
  if (value.definition !== undefined && !value.origin?.trim()) {
    ctx.addIssue({
      code: "custom",
      path: ["origin"],
      message: "登记新物件必须说明真实来源 origin；仅依据已发生事实，不能用放置位置或动作代替",
    });
  }
}

/** 模型语义协议的显式定义；不导入领域指令或运行时注册表。 */
export const InventorySemantics = {
  "inventory.items": z
    .strictObject({
      action: z.enum(["gain", "lose", "use", "equip", "unequip"]),
      id: z.string().min(1),
      reason: z.string().min(1),
      definition: z
        .strictObject({
          id: z.string().min(1),
          name: z.string().min(1),
          kind: z.enum(["weapon", "healing", "grenade", "consumable", "clothing", "mod", "misc"]),
          charges: z.number().int().min(1).optional(),
          healPercent: z.number().int().min(1).max(100).optional(),
          iconic: z.boolean().optional(),
          worldSpawn: z.boolean().meta({ hideFromModelDoc: true }).optional(),
          untradable: z.boolean().optional(),
          price: z.number().int().min(0).optional(),
          rarity: z.enum(["common", "uncommon", "rare", "epic", "legendary"]).optional(),
          carryUnits: z.number().int().min(0).max(40).optional(),
          category: z
            .enum([
              "pistol",
              "revolver",
              "smg",
              "assaultRifle",
              "shotgun",
              "precisionRifle",
              "sniperRifle",
              "lmg",
              "blade",
              "blunt",
            ])
            .optional(),
          weaponType: z.enum(["power", "tech", "smart"]).optional(),
          concealment: z.enum(["pocket", "coat", "open", "heavy"]).optional(),
          suppressant: z.boolean().optional(),
          modSlots: z.array(z.enum(["muzzle", "scope", "plugin"])).optional(),
          preInstalledMods: z
            .record(z.enum(["muzzle", "scope", "plugin"]), z.string().min(1))
            .optional(),
          lockedModSlots: z.array(z.enum(["muzzle", "scope", "plugin"])).optional(),
          clothingSlot: z.enum(["head", "face", "outer", "inner", "legs", "feet"]).optional(),
          clothingStyle: z
            .enum(["corpo", "street", "nomad", "tactical", "formal", "workwear", "netrunner"])
            .optional(),
          concealsCoatWeapon: z.boolean().optional(),
          carryBonus: z.number().int().min(1).max(8).optional(),
          protection: NpcCreateBodyItemDefsItemProtectionSchema.optional(),
          netThermalRelief: z.number().int().min(1).max(3).optional(),
          hazards: z.array(z.enum(["toxic", "emp", "fire", "thermal", "flash"])).optional(),
          stealthTags: z
            .array(z.enum(["quiet-step", "face-conceal", "low-profile", "thermal-dampen"]))
            .optional(),
          factionDisguise: z.string().min(1).optional(),
          modSlot: z.enum(["muzzle", "scope", "plugin"]).optional(),
          modFits: z
            .array(
              z.enum([
                "pistol",
                "revolver",
                "smg",
                "assaultRifle",
                "shotgun",
                "precisionRifle",
                "sniperRifle",
                "lmg",
                "blade",
                "blunt",
              ]),
            )
            .min(1)
            .optional(),
          modTypes: z
            .array(z.enum(["power", "tech", "smart"]))
            .min(1)
            .optional(),
          concealmentShift: z.number().int().min(-3).max(3).optional(),
          silencer: z.boolean().optional(),
          grantsSmartLink: z.boolean().optional(),
          ability: NewItemAbilitySchema,
          chipContentId: z.string().min(1).optional(),
          quickhackId: z.string().min(1).optional(),
          chipDevice: z.enum(["reader", "reader-writer"]).optional(),
          chipStorage: z.boolean().optional(),
          braindanceDevice: NpcCreateBodyItemDefsItemBraindanceDeviceSchema.optional(),
          art: NewItemArtSchema,
          customImage: z
            .string()
            .max(180000)
            .regex(/^data:image\/(?:png|jpeg|webp|gif);base64,/)
            .meta({ hideFromModelDoc: true })
            .optional(),
          source: z
            .string()
            .regex(/^text:\S+$/)
            .meta({ hideFromModelDoc: true })
            .optional(),
        })
        .describe(
          "首次获得目录外独立物件时写完整定义，definition.id 必须等于 id；不要重新定义已有物件",
        )
        .optional(),
      origin: ItemOriginSchema.optional(),
      weaponState: z
        .strictObject({
          baseId: z.string().min(1),
          mods: z.record(z.enum(["muzzle", "scope", "plugin"]), z.string().min(1)).optional(),
          lockedSlots: z.array(z.enum(["muzzle", "scope", "plugin"])).optional(),
          smartLink: z.boolean().optional(),
        })
        .describe("获得带预装改装的武器时可附带其改装状态；改装件 id 必须真实存在且兼容该武器")
        .optional(),
      recipient: z
        .string()
        .min(1)
        .max(80)
        .describe("lose 转交物件时写接收者；没写表示留在当前地点")
        .optional(),
      slot: z.number().int().min(1).max(3).meta({ hideFromModelDoc: true }).optional(),
    })
    .superRefine(requireItemDefinitionOrigin)
    .describe(
      "物品：gain 获得、lose 失去、use 使用；equip/unequip 仅穿脱服装或切换治疗品/手雷快捷栏。武器与胸挂、携行包等 misc 物品随身即可取用或生效，不发装备指令；离身按实际去向记录 itemPlace 留置或 lose 交付。目录外物件首次 gain 写 definition 和 origin，此后始终复用同一 id。use 只消耗一次性物品；用钥匙、工具等不发 use。",
    ),
  "inventory.holding": z
    .strictObject({
      weapons: z.array(z.string().min(1)).max(2),
      reason: z.string().min(1).max(160),
    })
    .describe(
      "正文明确改变玩家持用武器时记录最终仍在手中的全部武器 id；已明确收起全部写空数组，未发生变化不发。只能引用随身武器，不把攻击意图当成已经拔出，不因停火或切场自动清空。",
    ),
  "inventory.transactions": z
    .strictObject({
      action: z
        .enum(["buy", "sell", "service"])
        .describe("buy 买物品，sell 卖物品，service 买服务（含超梦按次与成年从业者服务）"),
      item: z
        .string()
        .min(1)
        .describe("buy 和 sell 写物品表里的 id；车辆使用 travel.vehicle")
        .optional(),
      service: z
        .enum([
          "meal",
          "drink",
          "lodging",
          "cab",
          "info",
          "medical",
          "fine",
          "favor",
          "bd-session",
          "adult-service",
        ])
        .describe(
          "service 写：meal 吃一顿，drink 一杯酒，lodging 住一晚，cab 打车，info 买情报，medical 看伤，fine 罚款，favor 打点，bd-session 店内超梦，adult-service 成年从业者服务",
        )
        .optional(),
      serviceTarget: z
        .string()
        .min(1)
        .max(80)
        .describe(
          "具体服务身份；自由业务沿报价 target，不能用 favor/info 替换其业务 id；固定服务可省略",
        )
        .optional(),
      offer: z
        .string()
        .min(1)
        .max(80)
        .describe("引用已谈妥报价的 id；省略时使用同条件有效报价或当前店价")
        .optional(),
      amount: z
        .number()
        .int()
        .min(1)
        .max(300000)
        .describe(
          "可省略；普通物品与固定服务填写时仅核对最终报价，必须等额，不能改价。favor/info 自由剧情服务可填实际约定金额；引用 offer 时仍须等额",
        )
        .optional(),
      with: z
        .string()
        .min(1)
        .max(80)
        .describe("实际交易对象的稳定店铺 id、人物 id 或已登记经营者 id；店内私人买卖写人物 id"),
      reason: z.string().min(1),
    })
    .describe(
      "已经同意且实际交付的买卖；仅询价、计划或尚未落实的赊账不发。钱、货或地点不成立时整笔不生效，不另发同笔 item 或 money",
    ),
  "inventory.gunsmith": z
    .strictObject({
      shop: z.string().min(1).max(80).describe("提供枪匠工坊服务的商店稳定 id"),
      action: z
        .enum(["install", "detach", "convert"])
        .describe(
          "install 从货架购买或用自带件安装/替换改装件；detach 拆除已锁定改装件并解锁槽位；convert 为智能武器加装智能靶向联锁或精工固锁已有改装槽位",
        ),
      weapon: z.string().min(1).max(64).describe("随身携带的武器 id（模板 id 或定制实例 id）"),
      mod: z.string().min(1).max(64).describe("install/detach 对应的改装件 id").optional(),
      slot: z
        .enum(["muzzle", "scope", "plugin"])
        .describe("detach 或 convert(precision-lock) 指定的槽位")
        .optional(),
      source: z
        .enum(["shelf", "backpack"])
        .describe("install 时配件来源：默认 shelf 商店货架购买，backpack 玩家背包自带件")
        .optional(),
      replace: z.string().min(1).max(64).describe("同槽位替换时原有的旧改装件 id").optional(),
      lock: z.boolean().describe("install 时是否顺带由枪匠精工固锁该槽位").optional(),
      conversion: z
        .enum(["smart-link", "precision-lock"])
        .describe("convert 改造方式：smart-link 智能靶向联锁，precision-lock 槽位精工固锁")
        .optional(),
      offer: z.string().min(1).max(80).describe("引用已谈妥报价的 id").optional(),
      reason: z.string().min(1),
    })
    .describe(
      "枪匠工坊定制服务：由商店与共同报价决定价格、现货与条件，不另发 money、item 或 trade 重复结算。",
    ),
  "inventory.shopBusiness": z.strictObject({
    shop: z.string().min(1).max(80),
    action: z.enum(["open", "close", "staff"]),
    keeperNpc: z.string().min(1).optional(),
    serviceNpcs: z.array(z.string().min(1)).max(12).optional(),
    reason: z.string().min(1).max(240),
    evidence: z
      .string()
      .min(2)
      .max(500)
      .describe("本轮正文中真实营业变化或人员接替的原话；不能凭空关闭所有同城区商店"),
    sourceEvent: z
      .string()
      .min(1)
      .describe("来自城市事件时写已存在的事件 id，evidence 引用该事件事实")
      .optional(),
  }),
  "inventory.shopOrder": z.strictObject({
    action: z.enum(["place", "cancel"]),
    id: z.string().min(1).max(160),
    shop: z.string().min(1).max(80),
    item: z.string().min(1).optional(),
    quantity: z.number().int().min(1).max(50).optional(),
    evidence: z
      .string()
      .min(2)
      .max(500)
      .describe(
        "引用本轮正文中店方接受订货或同意取消的原话；单方面要求不算。到货付款，不预扣订金、不生成债务",
      ),
  }),
  "travel.vehicle": z
    .strictObject({
      action: z.enum([
        "buy",
        "steal",
        "drive",
        "damage",
        "repair",
        "wreck",
        "abandon",
        "chase",
        "sell",
      ]),
      model: z.string().min(1).optional(),
      vehicle: z.string().min(1).describe("名下具体车辆 id；sell 必填").optional(),
      location: z.string().min(1).optional(),
      witnesses: z.number().int().min(0).max(1000).optional(),
      stake: z.enum(["damage", "stopped", "heat"]).optional(),
      reason: z.string().min(1),
    })
    .describe(
      "载具：buy 买车；sell 仅明确成交的名下非赃车出售或有偿回收，vehicle 写具体车辆 id，代码按车况回款并移除车辆，不另发物品交易或 money；steal 偷车；drive 记录正文里实际取回/驾驶/呼叫名下车辆并停到当前位置或指定 location（同步车内物品位置）；damage 受损、wreck 彻底损毁（如沉海、烧毁或撞毁，无回款），远处发生时标明地点；repair、chase 只能操作身边车辆；abandon 可随时丢下车辆（车内留有物品或证据时连车带物留下并继续承受后果），损毁后弃置先 wreck 再 abandon；多辆候选车须明确 vehicle",
    ),
  "safehouse.itemPlace": z
    .strictObject({
      action: z.enum(["leave", "take"]),
      item: z.string().min(1),
      count: z.number().int().min(1).max(99).optional(),
      source: z.enum(["backpack", "worn", "quick"]).optional(),
      where: z
        .string()
        .min(1)
        .optional()
        .describe(
          "目标容器身份：住所 home:<住所id>、车辆 vehicle:<车辆id>、场景 place:<地点id>、人物用人物id。住所内的架子/柜子等子位置写 note，不写 where；当前位置的本地住处或场景可省略 where。不能把住所所在地图地点id当作住所。",
        ),
      definition: NpcCreateBodyItemDefsItemSchema.optional(),
      origin: ItemOriginSchema.optional(),
      note: z
        .string()
        .min(1)
        .max(120)
        .optional()
        .describe("可选的容器内具体位置，例如武器架、床头柜；不能代替 where 的容器身份。"),
      reason: z.string().min(1).max(80),
    })
    .superRefine(requireItemDefinitionOrigin)
    .describe(
      "留置与取回：只有玩家明确把东西留在家、放进车里、留在某处或暂交某人，或从这些地方拿回随身时才写；普通杂物不建档。容器目标必须使用带类型的身份：住所 home:<住所id>、车辆 vehicle:<车辆id>、场景 place:<地点id>、人物用人物id；住所内架子/柜子等具体位置放在 note。不能用住所的地图地点id代替住所，若在当前位置的本地住处或场景可省略 where。回家换装拿物再出门在同一轮里一起完成，穿戴中或快捷栏的物品留下时自动脱下。",
    ),
  "safehouse.home": z
    .strictObject({
      action: z.enum(["gain", "lose"]),
      id: z.string().min(1).describe("住所稳定 id（lose 填已有住所 id）"),
      name: z.string().min(1).max(24).optional(),
      location: z.string().min(1).optional(),
      reason: z.string().min(1).max(80),
    })
    .describe(
      "住所变化：剧情里新得/借住落脚点写 gain（写 id、name、location），抄家暴露或退掉写 lose",
    ),
} as const;
