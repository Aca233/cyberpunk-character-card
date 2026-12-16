import { z } from "zod";
import { validateDomainWorld } from "../domains";
import type { LlmMessage } from "../kernel/ports";
import { GenerationStepSchema } from "../schemas/generation";
import { TurnInputSchema } from "../schemas/turn";
import { ImportanceSchema } from "../systems/memory/schema";
import { validateThreadCityReferences } from "../systems/threads";
import { EncounterDefSchema, RiskSchema, TravelModeSchema } from "../systems/travel/schema";
import { LocationDefSchema } from "../systems/world/schema";
import { ChoiceSchema, NarrativeExtractDocSchema } from "./block";
import {
  type ExtractedCheckpointData,
  type NarratedCheckpointData,
  type PreparedCheckpointData,
  type TurnCheckpoint,
  turnInputKey,
  turnNarrativeFingerprint,
} from "./checkpoint";

const count = z.number().int().nonnegative();
const strings = z.array(z.string());
const UsageSchema = z.strictObject({
  inputTokens: count,
  outputTokens: count,
  cachedInputTokens: count.optional(),
  cacheWriteTokens: count.optional(),
});
const DroppedSchema = z.strictObject({
  where: z.string(),
  raw: z.unknown(),
  reason: z.string(),
  stage: z.enum(["format", "verify", "rules"]),
});
// 调出的记忆可直接引用完整 MemoryEntry；标题/正文之外的检索信息原样保留。
const MemorySchema = z.looseObject({
  id: z.string().min(1).optional(),
  title: z.string(),
  text: z.string(),
});
const MemoryEntrySchema = MemorySchema.extend({
  id: z.string(),
  kind: z.enum(["turn", "scene", "bond", "city", "anchor", "pending"]),
  people: strings,
  place: z.string().nullable(),
  at: z.number().nullable(),
  importance: ImportanceSchema,
  keywords: strings,
  activity: z.string().optional(),
});
const ExpansionSchema = z.strictObject({
  triggers: strings,
  picked: z.array(MemoryEntrySchema),
  top: z.array(
    z.strictObject({ id: z.string(), title: z.string(), score: z.number(), parts: z.string() }),
  ),
  fallback: strings,
});
const LoreTraceSchema = z.strictObject({
  terms: strings,
  picked: z.array(
    z.strictObject({
      source: z.string(),
      title: z.string(),
      kind: z.string(),
      score: z.number(),
      hits: strings,
    }),
  ),
  candidates: count,
  note: z.string().optional(),
  section: z.string().optional(),
});
const BudgetTraceSchema = z.strictObject({
  sources: z
    .array(z.strictObject({ id: z.string().min(1), message: count, reason: z.string().min(1) }))
    .optional(),
  window: z.number().positive(),
  history: count,
  recapTokens: count,
  parts: z.array(
    z.strictObject({
      part: z.string(),
      label: z.string(),
      tokens: count,
      limit: z.number().nonnegative().nullable(),
    }),
  ),
  total: count,
  limit: z.number().nonnegative(),
  cuts: strings,
});
const RouteSchema = z
  .strictObject({
    mode: TravelModeSchema,
    vehicle: z.string().optional(),
    label: z.string(),
    minutes: z.number().int().positive(),
    cost: count,
    risk: RiskSchema,
    riskLabel: z.string(),
    warnings: strings.optional(),
    blocked: z.string().optional(),
  })
  .transform(({ vehicle, warnings, blocked, ...route }) => ({
    ...route,
    ...(vehicle !== undefined ? { vehicle } : {}),
    ...(warnings !== undefined ? { warnings } : {}),
    ...(blocked !== undefined ? { blocked } : {}),
  }));
const PlannedTripSchema = z.strictObject({
  from: LocationDefSchema.strict(),
  to: LocationDefSchema.strict(),
  route: RouteSchema,
  arriveAt: z.number().int(),
  encounter: EncounterDefSchema.strict().nullable(),
});
const MessageSchema: z.ZodType<LlmMessage> = z
  .strictObject({
    role: z.enum(["system", "user", "assistant"]),
    content: z.string(),
    contextSource: z.enum(["builtin-recap", "builtin-recent"]).optional(),
    schemaFallbackContent: z.string().optional(),
    images: z
      .array(
        z.strictObject({
          mimeType: z.enum(["image/png", "image/jpeg", "image/webp"]),
          data: z.string().min(1),
        }),
      )
      .optional(),
  })
  .transform(({ images, contextSource, schemaFallbackContent, ...message }) => ({
    ...message,
    ...(contextSource !== undefined ? { contextSource } : {}),
    ...(schemaFallbackContent !== undefined ? { schemaFallbackContent } : {}),
    ...(images !== undefined ? { images } : {}),
  }));
const SamplingSchema = z
  .strictObject({
    temperature: z.number().optional(),
    topP: z.number().optional(),
    topK: z.number().optional(),
  })
  .transform(({ temperature, topP, topK }) => ({
    ...(temperature !== undefined ? { temperature } : {}),
    ...(topP !== undefined ? { topP } : {}),
    ...(topK !== undefined ? { topK } : {}),
  }));

const PreparedSchema: z.ZodType<PreparedCheckpointData> = z
  .strictObject({
    references: z
      .strictObject({
        actions: z.array(count),
        anchors: strings,
        npcs: strings,
        replyTo: z.number().int().positive().optional(),
      })
      .optional(),
    liveInput: TurnInputSchema,
    ooc: z.boolean(),
    activeBoost: z.strictObject({ id: z.string(), name: z.string() }).optional(),
    recalled: z.array(MemorySchema),
    expanded: z.array(MemorySchema),
    retrieval: ExpansionSchema.optional(),
    trip: PlannedTripSchema.optional(),
    decided: strings,
    newNpcLikely: z.boolean().optional(),
    loreTrace: LoreTraceSchema.optional(),
    loreSection: z.string().optional(),
    budgetTrace: BudgetTraceSchema,
    promptModules: strings,
    narrateMessages: z.array(MessageSchema).min(1),
    maxOutputTokens: z.number().int().positive(),
    sampling: SamplingSchema,
    presetName: z.string().optional(),
    narrationPreset: z
      .strictObject({
        regex: z.array(
          z.strictObject({
            id: z.string(),
            name: z.string(),
            find: z.string(),
            flags: z.string(),
            replace: z.string(),
            enabled: z.boolean(),
            promptOnly: z.boolean(),
          }),
        ),
        maxOutputTokens: z.number().int().positive().optional(),
      })
      .nullable(),
    auxUsage: UsageSchema,
    repairs: count,
    repairUsage: UsageSchema,
    notes: strings,
    dropped: z.array(DroppedSchema),
    flags: strings,
  })
  .transform((prepared) => ({
    ...prepared,
    activeBoost: prepared.activeBoost,
    retrieval: prepared.retrieval,
    trip: prepared.trip,
    loreTrace: prepared.loreTrace,
    loreSection: prepared.loreSection,
    presetName: prepared.presetName,
  }));
const NarratedSchema: z.ZodType<NarratedCheckpointData> = z
  .strictObject({
    narrative: z.string().refine((value) => value.trim() !== "", "已完成正文不能为空"),
    ledger: z.string().optional(),
    thought: z.string().optional(),
    usage: UsageSchema.optional(),
    notes: strings,
    dropped: z.array(DroppedSchema),
    extractProgress: z
      .strictObject({
        protocolVersion: z.literal(3),
        baseVersion: count,
        inputKey: z.string().min(1),
        narrativeFingerprint: z.string().min(1),
        shape: NarrativeExtractDocSchema,
        settlementFailure: z.string().min(1).optional(),
        usage: UsageSchema,
        repairs: count,
        repairUsage: UsageSchema,
      })
      .optional(),
  })
  .transform((narrated) => ({ ...narrated, usage: narrated.usage }));

const PatchSchema = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("remove"),
    path: z.array(z.union([z.string(), count])),
    value: z.unknown().optional(),
  }),
  z.strictObject({
    op: z.enum(["add", "replace"]),
    path: z.array(z.union([z.string(), count])),
    value: z.unknown().refine((value) => value !== undefined, "写入补丁缺少 value"),
  }),
]);
const WorldSchema = z
  .strictObject({ time: z.number().int(), slices: z.record(z.string(), z.unknown()) })
  .superRefine((world, ctx) => {
    // 当前领域结构与聚合索引必须完整；不迁移旧断点，也不补写默认事实。
    try {
      validateDomainWorld(world);
    } catch (error) {
      ctx.addIssue({
        code: "custom",
        path: ["slices"],
        message: error instanceof Error ? error.message : "当前领域状态损坏",
      });
      return;
    }
    try {
      validateThreadCityReferences(world);
    } catch (error) {
      ctx.addIssue({
        code: "custom",
        path: ["slices", "worldSim", "scheduler"],
        message: error instanceof Error ? error.message : "城市事实引用损坏",
      });
    }
  });
const ExtractedSchema: z.ZodType<ExtractedCheckpointData> = z
  .strictObject({
    shape: NarrativeExtractDocSchema,
    narrativeFingerprint: z.string().min(1),
    choices: z.array(ChoiceSchema),
    accepted: z.array(z.looseObject({ type: z.string().min(1) })),
    considered: strings,
    settledWorld: WorldSchema,
    settledPatches: z.array(PatchSchema),
    facts: z.record(z.string(), z.unknown()),
    title: z.string().optional(),
    unsettled: z.string().optional(),
    auxUsage: UsageSchema,
    repairs: count,
    repairUsage: UsageSchema,
    notes: strings,
    dropped: z.array(DroppedSchema),
  })
  .transform((extracted) => ({
    ...extracted,
    title: extracted.title,
    unsettled: extracted.unsettled,
  }));

const base = {
  schemaVersion: z.literal(5),
  turnId: z.string().min(1),
  generationSteps: z.array(GenerationStepSchema).optional(),
  saveId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  baseVersion: count,
  input: TurnInputSchema,
  inputKey: z.string().min(1),
  updatedAt: z.iso.datetime(),
  prepared: PreparedSchema,
};

/** 当前版本的完整断点；阶段与已保存产物必须严格对应，不补旧结构或丢弃坏字段。 */
export const TurnCheckpointSchema: z.ZodType<TurnCheckpoint> = z
  .discriminatedUnion("stage", [
    z.strictObject({
      ...base,
      stage: z.literal("prepared"),
      narrated: z.undefined().optional(),
      extracted: z.undefined().optional(),
    }),
    z.strictObject({
      ...base,
      stage: z.literal("narrated"),
      narrated: NarratedSchema,
      extracted: z.undefined().optional(),
    }),
    z.strictObject({
      ...base,
      stage: z.literal("extracted"),
      narrated: NarratedSchema,
      extracted: ExtractedSchema,
    }),
  ])
  .superRefine((checkpoint, ctx) => {
    const refs = checkpoint.prepared.references;
    if (
      refs &&
      (refs.replyTo !== checkpoint.input.replyTo ||
        refs.actions.some((seq) => seq >= checkpoint.baseVersion))
    )
      ctx.addIssue({
        code: "custom",
        path: ["prepared", "references"],
        message: "回合引用与消息目标或日志版本不一致",
      });
    if (
      checkpoint.prepared.budgetTrace.sources?.some(
        (source) => source.message >= checkpoint.prepared.narrateMessages.length,
      )
    )
      ctx.addIssue({
        code: "custom",
        path: ["prepared", "budgetTrace", "sources"],
        message: "引用位置超出冻结消息范围",
      });
    if (checkpoint.inputKey !== turnInputKey(checkpoint.input))
      ctx.addIssue({ code: "custom", path: ["inputKey"], message: "断点输入键与原始输入不一致" });
    const extractProgress = checkpoint.narrated?.extractProgress;
    if (extractProgress) {
      if (extractProgress.baseVersion !== checkpoint.baseVersion)
        ctx.addIssue({
          code: "custom",
          path: ["narrated", "extractProgress", "baseVersion"],
          message: "抽取批次与父断点版本不一致",
        });
      if (extractProgress.inputKey !== checkpoint.inputKey)
        ctx.addIssue({
          code: "custom",
          path: ["narrated", "extractProgress", "inputKey"],
          message: "抽取批次与父断点输入不一致",
        });
      if (
        extractProgress.narrativeFingerprint !==
        turnNarrativeFingerprint(checkpoint.narrated?.narrative ?? "")
      )
        ctx.addIssue({
          code: "custom",
          path: ["narrated", "extractProgress", "narrativeFingerprint"],
          message: "抽取批次与已保存正文不一致",
        });
    }
    if (turnInputKey(checkpoint.prepared.liveInput) !== turnInputKey(checkpoint.input))
      ctx.addIssue({
        code: "custom",
        path: ["prepared", "liveInput"],
        message: "已准备的行动与断点原始输入不一致",
      });
    if (
      checkpoint.stage === "extracted" &&
      (extractProgress ||
        checkpoint.extracted.narrativeFingerprint !==
          turnNarrativeFingerprint(checkpoint.narrated.narrative))
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["extracted", "narrativeFingerprint"],
        message: "已完成的状态同步与定稿正文不一致",
      });
    }
    if (checkpoint.input.mode === "ooc" && !checkpoint.prepared.ooc) {
      ctx.addIssue({
        code: "custom",
        path: ["prepared", "ooc"],
        message: "场外问答断点模式不一致",
      });
    }
  });
