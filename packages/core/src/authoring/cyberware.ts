import { z } from "zod";
import type { AbortSignalLike, LlmClient, LlmMessage } from "../kernel/ports";
import { completeFinish, isLengthFinish } from "../narrator/completion";
import { responseJsonSchema, schemaDoc } from "../narrator/doc";
import type { StartCyberware } from "../schemas/board";
import {
  ActiveDriveKindSchema,
  CyberwareGradeSchema,
  VisibilityLevelSchema,
} from "../schemas/body-rig";
import { clampByArchetype } from "../systems/cyberware/anatomy/engine";
import {
  ARCHETYPE_MAP,
  archetypeOf,
  BODY_MOUNT_CATALOG,
  CYBERWARE_ARCHETYPES,
  findMountCatalogEntry,
  findMountCatalogGroup,
} from "../systems/cyberware/catalog/archetypes";
import {
  type CyberwareCategoryId,
  CyberwareCategoryIdSchema,
  type CyberwareSlot,
  type ExclusiveGroup,
} from "../systems/cyberware/schema";
import type { Rarity } from "../systems/economy/schema";

const ARCHETYPE_IDS = CYBERWARE_ARCHETYPES.map((a) => a.id) as [string, ...string[]];

const CyberwareDraftReplySchema = z.strictObject({
  name: z.string().trim().min(1).max(40),
  archetypeId: z.enum(ARCHETYPE_IDS),
  nodeId: z.string().trim().min(1).max(64).optional(),
  mountId: z.string().trim().min(1).max(64).optional(),
  grade: CyberwareGradeSchema.default("commercial"),
  powerDraw: z.number().int().min(0).max(3).default(1),
  volumeCost: z.number().min(0.2).max(4).default(1),
  visibility: VisibilityLevelSchema.default("subtle"),
  armor: z.boolean().default(false),
  activeDrive: ActiveDriveKindSchema.optional(),
  ability: z.string().trim().min(1).max(200),
});

export const CyberwareGenerateRequestSchema = z.strictObject({
  inspiration: z.string().trim().min(2, "请至少写 2 个字的义体灵感").max(800, "灵感最多 800 字"),
  targetNodeId: z.string().trim().min(1).max(64).optional(),
  targetMountId: z.string().trim().min(1).max(64).optional(),
  lockMount: z.boolean().default(false),
  archetypeId: z.string().trim().max(60).optional(),
  category: CyberwareCategoryIdSchema.optional(),
  existingName: z.string().trim().max(40).default(""),
});
export type CyberwareGenerateRequest = z.infer<typeof CyberwareGenerateRequestSchema>;

export type CyberwareGenerateResult =
  | { readonly ok: true; readonly cyberware: StartCyberware }
  | { readonly ok: false; readonly error: string; readonly blocked?: boolean };

function categoryAndSlotForArchetype(archetypeId: string): {
  readonly category: CyberwareCategoryId;
  readonly slot: CyberwareSlot;
  readonly exclusiveGroup?: ExclusiveGroup | undefined;
} {
  const arch = archetypeOf(archetypeId);
  if (!arch) return { category: "lifestyle", slot: "integumentary" };
  switch (arch.group) {
    case "chassis":
      return { category: "chassis", slot: "skeleton", exclusiveGroup: "fullBorg" };
    case "brain":
      if (arch.id.startsWith("cyberdeck")) {
        return { category: "cyberdeck", slot: "os", exclusiveGroup: "cyberdeck" };
      }
      return { category: "neural", slot: "frontalCortex" };
    case "eyes":
      return { category: "optics", slot: "eyes", exclusiveGroup: "optics" };
    case "face":
      return { category: "sensory", slot: "eyes" };
    case "spine":
      if (arch.id === "sandevistan_spine" || arch.id === "berserk_spine") {
        return { category: "spineDrive", slot: "os", exclusiveGroup: "spineDrive" };
      }
      return { category: "torso", slot: "skeleton" };
    case "torso":
      if (arch.armorLayer === "subdermal" || arch.armorLayer === "skin") {
        return { category: "skinArmor", slot: "integumentary", exclusiveGroup: "skinArmor" };
      }
      return { category: "torso", slot: "circulatory" };
    case "arms":
      if (arch.mountId === "arm_frame") {
        return { category: "arms", slot: "arms", exclusiveGroup: "armMount" };
      }
      return { category: "extremities", slot: "hands" };
    case "legs":
      if (arch.mountId === "leg_frame") {
        return { category: "legDrive", slot: "legs", exclusiveGroup: "legDrive" };
      }
      return { category: "extremities", slot: "legs" };
    case "pelvis":
      if (arch.interferenceGroup === "intimate_core") {
        return { category: "lifestyle", slot: "integumentary", exclusiveGroup: "intimateCore" };
      }
      if (arch.mountId === "pelvic_skeleton" || arch.mountId === "tailbone_anchor") {
        return { category: "torso", slot: "skeleton" };
      }
      return { category: "lifestyle", slot: "integumentary" };
    case "mod":
      if (arch.mountId === "chip_slots") return { category: "neural", slot: "frontalCortex" };
      if (arch.mountId === "optic_lens") return { category: "optics", slot: "eyes" };
      if (arch.mountId === "calf_holster_bay" || arch.mountId === "sole_mod") {
        return { category: "extremities", slot: "legs" };
      }
      return { category: "extremities", slot: "arms" };
    default:
      return { category: "lifestyle", slot: "integumentary" };
  }
}

function buildCyberwarePrompt(request: CyberwareGenerateRequest): LlmMessage[] {
  const mountLines = BODY_MOUNT_CATALOG.map((g) => {
    const slots = g.mounts.map((m) => `${m.mountId}(${m.label})`).join(" / ");
    return `- ${g.id}「${g.label}」[nodes: ${g.nodeIds.join(",")}]: ${slots}`;
  }).join("\n");
  const archetypeLines = CYBERWARE_ARCHETYPES.map(
    (a) =>
      `- ${a.id}（${a.name}，节点=${a.allowedNodes.join("/")}，挂点=${a.mountId}，最低容积=${a.minVolume}，最低供电=${a.minPower}）：${a.summary}`,
  ).join("\n");

  const lockedEntry =
    request.lockMount && request.targetNodeId && request.targetMountId
      ? findMountCatalogEntry(request.targetNodeId, request.targetMountId)
      : null;

  const system = [
    "你在为《赛博朋克 2077》夜之城挂点制义体系统编译一件原创或地下魔改义体。",
    "只输出单个纯 JSON 对象，不要 Markdown 代码块或任何解释。",
    "【物理守恒铁律】高威力、高防护或非人改造必须伴随合理的供电消耗、容积占用或显式物理/社交代价（发热、安检拦截、供电吃紧、感官疏离、缺锚自伤等），严禁产出零代价万能神装。",
    "若属于骨盆枢纽改造（骨盆承力锚点 pelvic_skeleton、盆底改造舱 intimate_front、盆底快拆感官模组 intimate_mod、尾椎锚点 tailbone_anchor、骨盆皮下/表皮/微创）、机械尾端改件（tail_tip）或非标改造，请准确填写真实 nodeId、mountId 与最贴近的 archetypeId。",
    lockedEntry
      ? `【锁定目标挂点】玩家已明确锁定挂点「${lockedEntry.group.label} · ${lockedEntry.mount.label}」（nodeId="${request.targetNodeId}", mountId="${request.targetMountId}"），必须严格围绕此挂点设计义体，archetypeId 优先从 [${lockedEntry.mount.archetypeIds.join(", ")}] 中选择。`
      : "可按灵感自由匹配最合适的解剖部位（nodeId）、具体挂点（mountId）与原型（archetypeId）。",
    `解剖部位与挂点槽位目录：\n${mountLines}`,
    `可用规则原型列表：\n${archetypeLines}`,
    `字段格式：\n${schemaDoc(CyberwareDraftReplySchema)}`,
    "ability 用 1–2 句凝练中文写清物理工作原理、实战或日常用途，以及真实代价或限制；禁止写固定伤害百分比或属性加减公式。",
  ].join("\n");

  const refGroup =
    !lockedEntry && request.targetNodeId
      ? findMountCatalogGroup(request.targetNodeId, request.targetMountId)
      : null;
  const user = [
    `改造灵感：${request.inspiration}`,
    lockedEntry
      ? `锁定挂点：${lockedEntry.group.label} · ${lockedEntry.mount.label}（nodeId=${request.targetNodeId}, mountId=${request.targetMountId}）`
      : refGroup
        ? `当前所在部位参考：${refGroup.label}${request.targetMountId ? ` · ${request.targetMountId}` : ""}（若灵感更适合其他部位请自由调整）`
        : "",
    request.archetypeId && ARCHETYPE_MAP.has(request.archetypeId)
      ? `优先匹配的原型 ID：${request.archetypeId}`
      : "",
    request.existingName ? `优先使用的名称：${request.existingName}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

function gradeToRarity(grade: "civilian" | "commercial" | "military", isFbc: boolean): Rarity {
  if (grade === "military") return isFbc ? "legendary" : "epic";
  if (grade === "commercial") return "rare";
  return "common";
}

function resolveAllowedNodesForSelection(
  targetNodeId: string,
  mountId: string,
): { readonly nodeId: string; readonly allowedNodes: readonly string[] } {
  if (targetNodeId === "fbc" || mountId === "chassis_frame") {
    return { nodeId: "torso", allowedNodes: ["torso"] };
  }
  if (targetNodeId === "*" || targetNodeId === "any") {
    return { nodeId: "torso", allowedNodes: ["*"] };
  }
  const group = findMountCatalogGroup(targetNodeId, mountId);
  if (group.bilateral && (targetNodeId === group.id || group.bilateral.includes(targetNodeId))) {
    // 若明确传了单侧（如 left_arm）则记录单侧默认，同时允许双侧装配；若传组 id（如 arms）默认取左侧
    const defaultNode = group.bilateral.includes(targetNodeId) ? targetNodeId : group.bilateral[0];
    return { nodeId: defaultNode, allowedNodes: [...group.bilateral] };
  }
  const primary = group.nodeIds[0] ?? "torso";
  return { nodeId: primary === "*" ? "torso" : primary, allowedNodes: [...group.nodeIds] };
}

function parseCyberwareReply(
  text: string,
  request: CyberwareGenerateRequest,
): CyberwareGenerateResult {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return { ok: false, error: "模型没有返回有效义体草稿，请重试" };
  let raw: unknown;
  try {
    raw = JSON.parse(text.slice(start, end + 1));
  } catch {
    return { ok: false, error: "模型返回的义体草稿不是合法 JSON，请重试" };
  }
  const parsed = CyberwareDraftReplySchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues[0]?.message ?? "模型生成的义体字段不完整，请重试",
    };
  }
  const draft = parsed.data;
  let arch = archetypeOf(draft.archetypeId);
  if (!arch) return { ok: false, error: `无效的原型 ID：${draft.archetypeId}` };

  let finalNodeId: string;
  let finalMountId: string;
  let finalAllowedNodes: readonly string[];

  if (request.lockMount && request.targetNodeId && request.targetMountId) {
    const locked = findMountCatalogEntry(request.targetNodeId, request.targetMountId);
    if (locked && !locked.mount.archetypeIds.includes(arch.id)) {
      const fallbackArch = archetypeOf(locked.mount.defaultArchetypeId);
      if (fallbackArch) arch = fallbackArch;
    }
    const resolved = resolveAllowedNodesForSelection(request.targetNodeId, request.targetMountId);
    finalNodeId = resolved.nodeId;
    finalAllowedNodes = resolved.allowedNodes;
    finalMountId = request.targetMountId;
  } else if (draft.nodeId && draft.mountId) {
    const entry = findMountCatalogEntry(draft.nodeId, draft.mountId);
    if (entry) {
      const resolved = resolveAllowedNodesForSelection(draft.nodeId, draft.mountId);
      finalNodeId = resolved.nodeId;
      finalAllowedNodes = resolved.allowedNodes;
      finalMountId = entry.mount.mountId;
    } else {
      finalNodeId = arch.allowedNodes[0] === "*" ? "torso" : (arch.allowedNodes[0] ?? "torso");
      finalAllowedNodes = [...arch.allowedNodes];
      finalMountId = arch.mountId;
    }
  } else {
    finalNodeId = arch.allowedNodes[0] === "*" ? "torso" : (arch.allowedNodes[0] ?? "torso");
    finalAllowedNodes = [...arch.allowedNodes];
    finalMountId = arch.mountId;
  }

  // 防膨胀物理护栏 Clamp：强制锁定不低于原型的最低容积与最低供电下限
  const clamped = clampByArchetype(arch, draft.volumeCost, draft.powerDraw);
  const { category, slot, exclusiveGroup } = categoryAndSlotForArchetype(arch.id);
  const isLifestyle = category === "lifestyle";
  const isFbc = Boolean(arch.fbcChassis);
  const humanityCost = isLifestyle
    ? 0
    : isFbc
      ? 14
      : clamped.powerDraw === 0
        ? 2
        : clamped.powerDraw === 1
          ? 4
          : clamped.powerDraw === 2
            ? 7
            : 10;

  const id = `custom-cw-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
  const cyberware: StartCyberware = {
    id,
    name: draft.name,
    slot,
    category,
    rarity: gradeToRarity(draft.grade, isFbc),
    humanityCost,
    archetypeId: arch.id,
    nodeId: finalNodeId,
    mountId: finalMountId,
    allowedNodes: [...finalAllowedNodes],
    grade: draft.grade,
    powerDraw: clamped.powerDraw,
    volumeCost: clamped.volumeCost,
    visibility: draft.visibility,
    ability: draft.ability,
    ...(draft.armor || arch.armorLayer ? { armor: true } : {}),
    ...((draft.activeDrive ?? arch.activeDrive)
      ? {
          activeDrive: draft.activeDrive ?? arch.activeDrive,
          accelerator: (draft.activeDrive ?? arch.activeDrive) === "sandevistan",
        }
      : {}),
    ...(exclusiveGroup ? { exclusiveGroup } : {}),
    ...(category === "cyberdeck" ? { deckProfile: "定制快速破解接入仓" } : {}),
    custom: true,
    packId: "local",
    worldSpawn: true,
  };
  return { ok: true, cyberware };
}

export async function generateCyberwareDraft(
  llm: LlmClient,
  request: CyberwareGenerateRequest,
  signal?: AbortSignalLike,
): Promise<CyberwareGenerateResult> {
  let text = "";
  let finishReason: string | undefined;
  for await (const event of llm.stream(
    {
      purpose: "aux",
      messages: buildCyberwarePrompt(request),
      temperature: 0.65,
      responseFormat: responseJsonSchema("cyberwareDraft", CyberwareDraftReplySchema),
    },
    signal,
  )) {
    if (event.type === "blocked") {
      return {
        ok: false,
        blocked: true,
        error: `模型拒绝或拦截了义体编译：${event.reason}`,
      };
    }
    if (event.type === "text") text += event.text;
    else if (event.type === "done") finishReason = event.finishReason;
  }

  if (signal?.aborted) return { ok: false, error: "已停止义体编译，未采用不完整结果" };
  if (finishReason === undefined || !completeFinish(finishReason)) {
    return {
      ok: false,
      error:
        finishReason !== undefined && isLengthFinish(finishReason)
          ? "义体编译达到输出上限，未采用不完整结果；可调高辅助模型输出上限后重试"
          : "义体编译没有正常结束，未采用不完整结果，请重试",
    };
  }
  if (!text.trim()) return { ok: false, error: "模型没有返回义体草稿，请检查辅助模型配置或重试" };
  return parseCyberwareReply(text, request);
}
