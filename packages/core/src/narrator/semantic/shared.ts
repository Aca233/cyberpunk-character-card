import { z } from "zod";
import { ITEM_ART_IDS } from "../../shared/item-art";

/** 只在模型协议内部共用的物件、人物与枚举结构，不随内核字段反射变化。 */
export const NpcCreateBodySymptomsItemSchema = z.strictObject({
  id: z.string().min(1),
  stage: z.enum(["detached", "unstable", "edge", "crisis"]),
  description: z.string().min(1),
  cause: z.string().min(1),
});

export const NpcCreateBodySymptomsSchema = z.array(NpcCreateBodySymptomsItemSchema);

export const NpcCreateBodyItemDefsItemProtectionSchema = z.strictObject({
  level: z.enum(["light", "ballistic", "heavy"]),
  coverage: z.array(z.enum(["head", "torso", "limbs"])).min(1),
});

export const NpcCreateBodyItemDefsItemBraindanceDeviceSchema = z.strictObject({
  playback: z.boolean(),
  analysis: z.array(z.enum(["visual", "audio", "thermal"])),
});

export const NewItemAbilitySchema = z
  .string()
  .trim()
  .min(1, "新物品必须填写描述 ability")
  .regex(/\S/, "新物品描述不能全部为空白")
  .describe(
    "物品详情描述，必填：用中文记录正文已确认的外观、实际用途与使用限制；普通工具、信物也要说明，不重复名称、不编造未展示的能力。未确认外观时只写已知用途与性质。",
  );

export const NewItemArtSchema = z
  .enum(ITEM_ART_IDS)
  .describe(
    "物品配图 ID，必填：按【物品配图目录】的中文说明选现有图片，须符合正文已确认的物品类型与外观；没有合适图片时填 notify.inventory。只返回目录中的完整 ID，不生成 URL 或猜测型号。",
  );

export const NpcCreateBodyItemDefsItemSchema = z.strictObject({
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
  preInstalledMods: z.record(z.enum(["muzzle", "scope", "plugin"]), z.string().min(1)).optional(),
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
});

export const NpcCreateBodyItemDefsSchema = z
  .array(NpcCreateBodyItemDefsItemSchema)
  .max(12)
  .meta({ hideFromModelDoc: true });

export const NpcCreateBodyCyberwareDefsItemExclusiveGroupSchema = z.enum([
  "cyberdeck",
  "spineDrive",
  "capacityCore",
  "optics",
  "armMount",
  "legDrive",
  "skinArmor",
  "fullBorg",
  "intimateCore",
  "skinStealth",
  "painOverride",
  "footTread",
  "exoskeletonFrame",
]);

export const NpcCreateBodyCyberwareDefsItemChassisProfileSchema = z.strictObject({
  hardCap: z.number().int().min(30).max(150),
  safeCap: z.number().int().min(0).max(120),
  constantOverload: z.boolean().optional(),
  torsoBonus: z.number().int().min(0).max(6).optional(),
  extremityBonus: z.number().int().min(0).max(6).optional(),
});

export const NpcCreateBodyCyberwareDefsItemBehaviorChipSchema = z.strictObject({
  purpose: z.string().min(1).max(160),
  awareness: z.enum(["present", "absent"]).optional(),
  recall: z.enum(["retained", "none"]).optional(),
  logging: z.enum(["none", "local-summary"]).optional(),
  safeword: z.string().min(1).max(40).optional(),
});

export const NpcCreateBodyCyberwareDefsItemSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string().min(1),
  slot: z.enum([
    "frontalCortex",
    "eyes",
    "nervous",
    "os",
    "circulatory",
    "integumentary",
    "skeleton",
    "hands",
    "arms",
    "legs",
  ]),
  rarity: z.enum(["common", "uncommon", "rare", "epic", "legendary"]),
  price: z.number().int().min(0),
  humanityCost: z.number().int().min(0).max(20),
  ability: z.string().min(1),
  armor: z.boolean().optional(),
  deckTraits: z
    .array(z.enum(["stealth", "spread", "combat", "blackwall", "netwatch", "antiIce", "recovery"]))
    .optional(),
  deckProfile: z.string().min(1).max(60).optional(),
  deckSlots: z.number().int().min(2).max(8).optional(),
  accelerator: z.boolean().optional(),
  iconic: z.boolean().optional(),
  worldSpawn: z.boolean().optional(),
  exclusiveGroup: NpcCreateBodyCyberwareDefsItemExclusiveGroupSchema.optional(),
  category: z
    .enum([
      "chassis",
      "cyberdeck",
      "spineDrive",
      "optics",
      "arms",
      "legDrive",
      "skinArmor",
      "neural",
      "sensory",
      "torso",
      "extremities",
      "lifestyle",
    ])
    .optional(),
  defaultArmSide: z.enum(["left", "right", "both"]).optional(),
  capacityBonus: z.number().int().min(1).max(40).optional(),
  safeLineBonus: z.number().int().min(1).max(30).optional(),
  chassisProfile: NpcCreateBodyCyberwareDefsItemChassisProfileSchema.optional(),
  variantGroup: z.string().min(1).max(60).optional(),
  variantKey: z.enum(["physical", "thermal", "electric", "toxic"]).optional(),
  smartLink: z.boolean().optional(),
  carryBonus: z.number().int().min(1).max(3).optional(),
  defenses: z.array(z.enum(["surge", "thermal", "ice"])).optional(),
  behaviorChip: NpcCreateBodyCyberwareDefsItemBehaviorChipSchema.optional(),
  art: z.string().min(1).max(80).optional(),
  customImage: z
    .string()
    .max(180000)
    .regex(/^data:image\/(?:png|jpeg|webp|gif);base64,/)
    .optional(),
});

export const NpcCreateBodyCyberwareDefsSchema = z
  .array(NpcCreateBodyCyberwareDefsItemSchema)
  .max(14)
  .meta({ hideFromModelDoc: true });

export const ShardsShardMediaItemVariant1Schema = z.strictObject({
  kind: z.literal("link"),
  url: z.string().min(1).max(2048).describe("已经存在且可用的媒体文件或网页地址，不得编造"),
  label: z.string().min(1).max(120),
  caption: z.string().min(1).max(800).optional(),
});

export const ShardsShardMediaItemVariant2Schema = z.strictObject({
  kind: z.literal("image"),
  url: z.string().min(1).max(2048).describe("已经存在且可用的媒体文件或网页地址，不得编造"),
  label: z.string().min(1).max(120),
  caption: z.string().min(1).max(800).optional(),
});

export const ShardsShardMediaItemVariant3Schema = z.strictObject({
  kind: z.literal("video"),
  url: z.string().min(1).max(2048).describe("已经存在且可用的媒体文件或网页地址，不得编造"),
  label: z.string().min(1).max(120),
  caption: z.string().min(1).max(800).optional(),
  poster: z.string().min(1).max(2048).optional(),
  captionsUrl: z.string().min(1).max(2048).optional(),
});

export const ShardsShardMediaItemVariant4Schema = z.strictObject({
  kind: z.literal("audio"),
  url: z.string().min(1).max(2048).describe("已经存在且可用的媒体文件或网页地址，不得编造"),
  label: z.string().min(1).max(120),
  caption: z.string().min(1).max(800).optional(),
});

export const ShardsShardMediaItemSchema = z.union([
  ShardsShardMediaItemVariant1Schema,
  ShardsShardMediaItemVariant2Schema,
  ShardsShardMediaItemVariant3Schema,
  ShardsShardMediaItemVariant4Schema,
]);

export const ShardsShardMediaSchema = z.array(ShardsShardMediaItemSchema).max(8);
