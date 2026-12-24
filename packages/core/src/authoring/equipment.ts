import { z } from "zod";
import type { AbortSignalLike, LlmClient, LlmMessage } from "../kernel/ports";
import { completeFinish, isLengthFinish } from "../narrator/completion";
import { responseJsonSchema, schemaDoc } from "../narrator/doc";
import { ITEM_ART_GUIDE, ITEM_ART_IDS } from "../shared/item-art";
import { WeaponConcealmentSchema } from "../shared/physical";
import { RaritySchema } from "../systems/economy/schema";
import {
  ClothingSetBonusSchema,
  ClothingSlotSchema,
  ClothingStyleSchema,
  ConsumableEffectSchema,
  ItemActionHintSchema,
  ItemDefSchema,
  ItemKindSchema,
  ModSlotSchema,
  WeaponCategorySchema,
  WeaponTypeSchema,
} from "../systems/inventory/schema";

const EquipmentDraftSchema = z.strictObject({
  name: z.string().trim().min(1).max(40),
  rarity: RaritySchema,
  price: z.number().int().min(0),
  iconic: z.boolean().default(false),
  ability: z.string().trim().min(1).max(240),
  art: z.enum(ITEM_ART_IDS).optional(),
  category: WeaponCategorySchema.optional(),
  weaponType: WeaponTypeSchema.optional(),
  concealment: WeaponConcealmentSchema.optional(),
  grantsSmartLink: z.boolean().optional(),
  clothingSlot: ClothingSlotSchema.optional(),
  clothingStyle: ClothingStyleSchema.optional(),
  concealsCoatWeapon: z.boolean().optional(),
  charges: z.number().int().min(1).max(20).optional(),
  healPercent: z.number().int().min(1).max(100).optional(),
  suppressant: z.boolean().optional(),
  consumableEffect: ConsumableEffectSchema.optional(),
  actionHint: ItemActionHintSchema.optional(),
  modSlot: ModSlotSchema.optional(),
  modFits: z.array(WeaponCategorySchema).min(1).optional(),
});

export const EquipmentGenerateRequestSchema = z.strictObject({
  kind: ItemKindSchema,
  inspiration: z.string().trim().min(4, "请多写几句装备灵感").max(800, "灵感最多 800 字"),
  existingName: z.string().trim().max(40).default(""),
});
export type EquipmentGenerateRequest = z.infer<typeof EquipmentGenerateRequestSchema>;

export const EquipmentSetGenerateRequestSchema = z.strictObject({
  inspiration: z.string().trim().min(4, "请多写几句套装灵感").max(800, "灵感最多 800 字"),
  pieceCount: z.number().int().min(2).max(6).default(4),
});
export type EquipmentSetGenerateRequest = z.infer<typeof EquipmentSetGenerateRequestSchema>;

const EquipmentSetPieceSchema = z.strictObject({
  name: z.string().trim().min(1).max(40),
  clothingSlot: ClothingSlotSchema,
  clothingStyle: ClothingStyleSchema.optional(),
  rarity: RaritySchema,
  price: z.number().int().min(0),
  ability: z.string().trim().min(1).max(240),
  art: z.enum(ITEM_ART_IDS).optional(),
});

const EquipmentSetReplySchema = z.strictObject({
  name: z.string().trim().min(1).max(40),
  pieces: z.array(EquipmentSetPieceSchema).min(2).max(6),
  bonuses: ClothingSetBonusSchema.shape.bonuses,
});

export type EquipmentGenerateResult =
  | { readonly ok: true; readonly item: z.infer<typeof ItemDefSchema> }
  | { readonly ok: false; readonly error: string; readonly blocked?: boolean };

export type EquipmentSetGenerateResult =
  | { readonly ok: true; readonly items: readonly z.infer<typeof ItemDefSchema>[] }
  | { readonly ok: false; readonly error: string; readonly blocked?: boolean };

const KIND_GUIDANCE: Readonly<Record<EquipmentGenerateRequest["kind"], string>> = {
  weapon: "必须给出 category。远程武器必须给出 weaponType，近战刀剑/钝器不能填写 weaponType。",
  healing: "必须给出 charges 和 healPercent。",
  grenade: "必须给出 charges。",
  consumable: "只有确实属于神经压制剂时才填写 suppressant。",
  clothing: "必须给出 clothingSlot，可补充 clothingStyle、concealsCoatWeapon 等字段。",
  mod: "必须给出 modSlot 和 modFits。枪口或瞄准镜不能适配近战武器。",
  misc: "按普通随身装备设计，只写符合现有 schema 的属性。",
};

function buildEquipmentPrompt(request: EquipmentGenerateRequest): LlmMessage[] {
  const system = [
    "你在为《赛博朋克 2077》夜之城文字角色扮演游戏设计一件原创装备。",
    "只输出一个纯 JSON 对象，字段必须符合给出的 schema，不要 Markdown 或解释。",
    `装备类型固定为 ${request.kind}，不要更改类型。${KIND_GUIDANCE[request.kind]}`,
    `字段格式：\n${schemaDoc(EquipmentDraftSchema)}`,
    "ability 用中文写清外观、真实用途、生效条件和代价或限制。保持夜之城质感，不编造固定伤害百分比或属性加减公式。",
    "数值和效果保持克制、具体，避免无条件万能或无法执行的描述。价格按稀有度和夜之城常见市场水平估算。",
    "不要生成 id、kind、worldSpawn、customImage 或 source，这些由表单管理。",
    ITEM_ART_GUIDE,
  ].join("\n");
  const user = [
    `装备灵感：${request.inspiration}`,
    request.existingName
      ? `优先使用这个名称：${request.existingName}`
      : "请根据灵感起一个简洁的装备名称。",
  ].join("\n");
  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

function buildEquipmentSetPrompt(request: EquipmentSetGenerateRequest): LlmMessage[] {
  const system = [
    "你为《赛博朋克 2077》夜之城设计一套原创服装装备。",
    "只输出纯 JSON 对象，必须符合 schema。所有成员共用同一个套装身份和完整奖励表。",
    `生成恰好 ${request.pieceCount} 件服装，每件穿戴部位不能重复。件数只能从 head/face/outer/inner/legs/feet 中选择。`,
    "生成 2 件套奖励。如果总件数达到 4 件，再生成 4 件套奖励。奖励要贴合套装主题且有明确代价或场景条件，避免无条件万能。",
    "每件装备的 ability 说明外观、用途和限制。套装奖励的 ability 写触发条件和效果。不要写固定伤害百分比或属性加减公式。",
    `字段格式：\n${schemaDoc(EquipmentSetReplySchema)}`,
    "价格按各自稀有度和夜之城市场水平估算。图片只选符合该部位和外观的现有目录图片，没合适图片就省略 art。",
    ITEM_ART_GUIDE,
  ].join("\n");
  return [
    { role: "system", content: system },
    { role: "user", content: `套装灵感：${request.inspiration}` },
  ];
}

function parseEquipmentReply(
  text: string,
  kind: EquipmentGenerateRequest["kind"],
): EquipmentGenerateResult {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return { ok: false, error: "模型没有返回有效装备草稿，请重试" };

  let raw: unknown;
  try {
    raw = JSON.parse(text.slice(start, end + 1));
  } catch {
    return { ok: false, error: "模型返回的装备草稿不是合法 JSON，请重试" };
  }
  const generated = EquipmentDraftSchema.safeParse(raw);
  if (!generated.success) {
    return {
      ok: false,
      error: generated.error.issues[0]?.message ?? "模型生成的装备字段不完整，请重试",
    };
  }

  const draft = generated.data;
  const id = `custom-${kind === "weapon" ? "wp" : "item"}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const normalized: Record<string, unknown> = {
    ...draft,
    id,
    kind,
    worldSpawn: false,
  };

  if (kind === "weapon") {
    normalized.category = draft.category ?? "pistol";
    if (normalized.category === "blade" || normalized.category === "blunt") {
      delete normalized.weaponType;
    } else {
      normalized.weaponType = draft.weaponType ?? "power";
    }
  } else {
    delete normalized.category;
    delete normalized.weaponType;
    delete normalized.concealment;
    delete normalized.grantsSmartLink;
  }
  if (kind === "clothing") normalized.clothingSlot = draft.clothingSlot ?? "outer";
  else {
    delete normalized.clothingSlot;
    delete normalized.clothingStyle;
    delete normalized.concealsCoatWeapon;
  }
  if (kind === "healing") {
    normalized.charges = draft.charges ?? 3;
    normalized.healPercent = draft.healPercent ?? 40;
  } else if (kind === "grenade") {
    normalized.charges = draft.charges ?? 3;
    delete normalized.healPercent;
  } else {
    delete normalized.charges;
    delete normalized.healPercent;
  }
  if (kind === "mod") {
    normalized.modSlot = draft.modSlot ?? "plugin";
    normalized.modFits = draft.modFits ?? ["pistol"];
  } else {
    delete normalized.modSlot;
    delete normalized.modFits;
  }
  if (kind !== "consumable" && kind !== "healing") delete normalized.suppressant;
  if (kind !== "consumable" && kind !== "misc") delete normalized.consumableEffect;

  const parsed = ItemDefSchema.safeParse(normalized);
  return parsed.success
    ? { ok: true, item: parsed.data }
    : {
        ok: false,
        error: parsed.error.issues[0]?.message ?? "装备草稿未通过物品规则校验，请重试",
      };
}

function parseEquipmentSetReply(
  text: string,
  request: EquipmentSetGenerateRequest,
): EquipmentSetGenerateResult {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return { ok: false, error: "模型没有返回有效套装草稿，请重试" };

  let raw: unknown;
  try {
    raw = JSON.parse(text.slice(start, end + 1));
  } catch {
    return { ok: false, error: "模型返回的套装草稿不是合法 JSON，请重试" };
  }
  const generated = EquipmentSetReplySchema.safeParse(raw);
  if (!generated.success) {
    return {
      ok: false,
      error: generated.error.issues[0]?.message ?? "模型生成的套装字段不完整，请重试",
    };
  }
  if (generated.data.pieces.length !== request.pieceCount) {
    return {
      ok: false,
      error: `模型生成了 ${generated.data.pieces.length} 件，预期 ${request.pieceCount} 件，请重试`,
    };
  }
  const slots = generated.data.pieces.map((piece) => piece.clothingSlot);
  if (new Set(slots).size !== slots.length) {
    return { ok: false, error: "套装里有重复穿戴部位，请重试" };
  }
  if (generated.data.bonuses.some((bonus) => bonus.pieces > request.pieceCount)) {
    return { ok: false, error: "套装奖励阈值超过了套装件数，请重试" };
  }

  const createdAt = Date.now().toString(36);
  const setId = `custom-set-${createdAt}-${Math.random().toString(36).slice(2, 6)}`;
  const setBonus = ClothingSetBonusSchema.parse({
    id: setId,
    name: generated.data.name,
    bonuses: generated.data.bonuses,
  });
  const items = generated.data.pieces.map((piece, index) =>
    ItemDefSchema.parse({
      id: `custom-item-${createdAt}-${index + 1}-${Math.random().toString(36).slice(2, 6)}`,
      kind: "clothing",
      name: piece.name,
      clothingSlot: piece.clothingSlot,
      ...(piece.clothingStyle ? { clothingStyle: piece.clothingStyle } : {}),
      rarity: piece.rarity,
      price: piece.price,
      ability: piece.ability,
      ...(piece.art ? { art: piece.art } : {}),
      clothingSetBonus: setBonus,
      worldSpawn: false,
    }),
  );
  return { ok: true, items };
}

/** 生成一件可继续编辑的自建装备草稿，不写入本地库或回合日志。 */
export async function generateEquipmentDraft(
  llm: LlmClient,
  request: EquipmentGenerateRequest,
  signal?: AbortSignalLike,
): Promise<EquipmentGenerateResult> {
  let text = "";
  let finishReason: string | undefined;
  for await (const event of llm.stream(
    {
      purpose: "aux",
      messages: buildEquipmentPrompt(request),
      temperature: 0.6,
      responseFormat: responseJsonSchema("equipmentDraft", EquipmentDraftSchema),
    },
    signal,
  )) {
    if (event.type === "blocked") {
      return { ok: false, blocked: true, error: `模型拒绝或拦截了装备生成：${event.reason}` };
    }
    if (event.type === "text") text += event.text;
    else if (event.type === "done") finishReason = event.finishReason;
  }

  if (signal?.aborted) return { ok: false, error: "已停止装备生成，未采用不完整结果" };
  if (finishReason === undefined || !completeFinish(finishReason)) {
    return {
      ok: false,
      error:
        finishReason !== undefined && isLengthFinish(finishReason)
          ? "装备生成达到输出上限，未采用不完整结果；可调高辅助模型连接的最大输出或降低思考强度后重试"
          : "装备生成没有正常结束，未采用不完整结果，请重试",
    };
  }
  if (!text.trim()) return { ok: false, error: "模型没有返回装备草稿，请检查辅助模型配置或重试" };
  return parseEquipmentReply(text, request.kind);
}

/** 一次生成完整服装套装的成员与阈值效果，留给玩家检查、编辑和确认保存。 */
export async function generateEquipmentSetDraft(
  llm: LlmClient,
  request: EquipmentSetGenerateRequest,
  signal?: AbortSignalLike,
): Promise<EquipmentSetGenerateResult> {
  let text = "";
  let finishReason: string | undefined;
  for await (const event of llm.stream(
    {
      purpose: "aux",
      messages: buildEquipmentSetPrompt(request),
      temperature: 0.65,
      responseFormat: responseJsonSchema("equipmentSetDraft", EquipmentSetReplySchema),
    },
    signal,
  )) {
    if (event.type === "blocked") {
      return { ok: false, blocked: true, error: `模型拒绝或拦截了套装生成：${event.reason}` };
    }
    if (event.type === "text") text += event.text;
    else if (event.type === "done") finishReason = event.finishReason;
  }

  if (signal?.aborted) return { ok: false, error: "已停止套装生成，未采用不完整结果" };
  if (finishReason === undefined || !completeFinish(finishReason)) {
    return {
      ok: false,
      error:
        finishReason !== undefined && isLengthFinish(finishReason)
          ? "套装生成达到输出上限，未采用不完整结果；可调高辅助模型连接的最大输出或降低思考强度后重试"
          : "套装生成没有正常结束，未采用不完整结果，请重试",
    };
  }
  if (!text.trim()) return { ok: false, error: "模型没有返回套装草稿，请检查辅助模型配置或重试" };
  return parseEquipmentSetReply(text, request);
}
