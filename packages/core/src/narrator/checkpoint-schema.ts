import { z } from "zod";
import { validateDomainWorld } from "../domains";
import type { LlmMessage } from "../kernel/ports";
import { GenerationStepSchema } from "../schemas/generation";
import { TurnInputSchema } from "../schemas/turn";
import { priceMentioned } from "../systems/commerce/quotes";
import { QuoteTermsSchema } from "../systems/commerce/schema";
import { ImportanceSchema } from "../systems/memory/schema";
import { registry } from "../systems/registry";
import { validateThreadCityReferences } from "../systems/threads";
import { EncounterDefSchema, RiskSchema, TravelModeSchema } from "../systems/travel/schema";
import { LocationDefSchema } from "../systems/world/schema";
import { ActionOutcomesSchema, ActionPreflightSchema } from "./action-preflight";
import { ChoiceSchema, ExtractDocSchema, ExtractMetadataBatchSchema } from "./block";
import { CashSettlementSchema } from "./cash-settlement";
import {
  type ExtractedCheckpointData,
  type NarratedCheckpointData,
  type PreparedCheckpointData,
  type TurnCheckpoint,
  turnInputKey,
  turnNarrativeFingerprint,
} from "./checkpoint";
import { readEventPlan } from "./event-plan";
import { evidenceMatches } from "./evidence";
import { SaleReconfirmationSchema } from "./pipeline/sale-reconfirmation";
import { BuyProposalSchema, CounterHackRulingSchema, JudgeRulingSchema } from "./stages";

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
const MemorySchema = z.looseObject({ title: z.string(), text: z.string() });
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
const BigSpendSchema = z.strictObject({
  label: z.string(),
  price: count,
  eddies: count,
  quoteKey: z.string().min(1),
});
const NarratedPurchaseSchema = QuoteTermsSchema.pick({
  seller: true,
  kind: true,
  target: true,
  service: true,
  replace: true,
  part: true,
  disposition: true,
})
  .extend({
    action: z.string(),
    price: count,
    tradeIn: z.boolean().optional(),
    cash: count.optional(),
    credit: count.optional(),
    creditAllowed: z.boolean().optional(),
    armSide: z.enum(["left", "right", "both"]).optional(),
    startsAt: z.number().int().optional(),
    endsAt: z.number().int().optional(),
    provider: z.string().optional(),
    stockRevision: count.optional(),
    serviceOrder: z.string().optional(),
    debtDue: z.number().int().nullable().optional(),
    weapon: z.string().optional(),
    mod: z.string().optional(),
    source: z.enum(["shelf", "backpack"]).optional(),
    slot: z.string().optional(),
    conversion: z.enum(["smart-link", "precision-lock"]).optional(),
    lock: z.boolean().optional(),
  })
  .strict();
const PurchaseQuoteSchema = z.discriminatedUnion("ok", [
  z
    .strictObject({
      ok: z.literal(true),
      label: z.string(),
      price: count,
      quoteKey: z.string().min(1),
      detail: z.string(),
      settlement: NarratedPurchaseSchema.optional(),
    })
    .transform(({ settlement, ...quote }) => ({
      ...quote,
      ...(settlement !== undefined ? { settlement } : {}),
    })),
  z.strictObject({
    ok: z.literal(false),
    reason: z.string(),
    invalid: z.literal(true).optional(),
    recoverable: z.literal(true).optional(),
  }),
]);
const PreparedPurchaseSchema = z
  .strictObject({
    proposal: BuyProposalSchema.strict(),
    quote: PurchaseQuoteSchema,
    journey: z.string().optional(),
  })
  .transform(({ journey, ...purchase }) => ({
    ...purchase,
    ...(journey !== undefined ? { journey } : {}),
  }));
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
    liveInput: TurnInputSchema,
    ooc: z.boolean(),
    read: z.string().optional(),
    rulingSpec: JudgeRulingSchema.strict().optional(),
    counterHackSpec: CounterHackRulingSchema.strict().optional(),
    ruling: z.string().optional(),
    sandevistanBoosted: z.boolean(),
    actionPreflight: z.array(ActionPreflightSchema).optional(),
    activeBoost: z.strictObject({ id: z.string(), name: z.string() }).optional(),
    recalled: z.array(MemorySchema),
    expanded: z.array(MemorySchema),
    retrieval: ExpansionSchema.optional(),
    trip: PlannedTripSchema.optional(),
    purchases: z.array(PreparedPurchaseSchema),
    saleReconfirmation: SaleReconfirmationSchema.optional(),
    confirmation: BigSpendSchema.optional(),
    spend: BigSpendSchema.optional(),
    decided: strings,
    extractDecided: strings.optional(),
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
  .superRefine((prepared, ctx) => {
    prepared.purchases.forEach(({ quote }, index) => {
      if (!quote.ok && quote.invalid && !quote.recoverable)
        ctx.addIssue({
          code: "custom",
          path: ["purchases", index, "quote"],
          message: `交易信息校验未通过，不能恢复正文生成：${quote.reason}`,
        });
    });
  })
  .transform((prepared) => ({
    ...prepared,
    read: prepared.read,
    rulingSpec: prepared.rulingSpec,
    counterHackSpec: prepared.counterHackSpec,
    ruling: prepared.ruling,
    activeBoost: prepared.activeBoost,
    retrieval: prepared.retrieval,
    trip: prepared.trip,
    confirmation: prepared.confirmation,
    spend: prepared.spend,
    loreTrace: prepared.loreTrace,
    loreSection: prepared.loreSection,
    presetName: prepared.presetName,
  }));
const NarratedSchema: z.ZodType<NarratedCheckpointData> = z
  .strictObject({
    narrative: z.string().refine((value) => value.trim() !== "", "已完成正文不能为空"),
    thought: z.string().optional(),
    usage: UsageSchema.optional(),
    notes: strings,
    dropped: z.array(DroppedSchema),
    extractProgress: z
      .strictObject({
        protocolVersion: z.literal(2),
        baseVersion: count,
        inputKey: z.string().min(1),
        narrativeFingerprint: z.string().min(1),
        contractKey: z.string().min(1),
        requestedDomains: strings,
        settlement: z
          .strictObject({
            facts: z.array(z.unknown()),
            cashSettlement: z.unknown(),
            actionOutcomes: ActionOutcomesSchema,
            domainRequests: z.array(z.unknown()),
            dropped: strings,
            sceneEnd: z.boolean(),
            pin: z.boolean(),
            clutch: z.boolean(),
            sceneMemory: ExtractDocSchema.shape.sceneMemory,
          })
          .superRefine((settlement, ctx) => {
            const cash = CashSettlementSchema.safeParse(settlement.cashSettlement);
            if (!cash.success)
              ctx.addIssue({
                code: "custom",
                path: ["cashSettlement"],
                message: "现金核对结构无效",
              });
            if (settlement.domainRequests.length > 0)
              ctx.addIssue({
                code: "custom",
                path: ["domainRequests"],
                message: "未补齐领域的账目不能作为已完成批次恢复",
              });
          }),
        settlementFailure: z.string().min(1).optional(),
        metadata: ExtractMetadataBatchSchema.optional(),
        metadataAttempted: z.boolean(),
        usage: UsageSchema,
        repairs: count,
        repairUsage: UsageSchema,
      })
      .optional(),
  })
  .transform((narrated) => ({ ...narrated, usage: narrated.usage }));

const CommandSchema = z.looseObject({ type: z.string().min(1) }).superRefine((command, ctx) => {
  const result = registry.parseInternal(command);
  if (!result.ok) ctx.addIssue({ code: "custom", message: "已结算指令不符合当前规则结构" });
});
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
// 原始候选可能包含已被逐条拒绝的条目，不能要求它们再次全部通过业务 schema。
const ExtractShapeSchema = ExtractDocSchema.partial()
  .extend({
    choices: z.array(z.unknown()).optional(),
    events: z.unknown().optional(),
    cashSettlement: z.unknown().optional(),
    observations: z.unknown().optional(),
    sceneMemory: z.unknown().optional(),
    summary: z.unknown().optional(),
    dropped: z.array(z.unknown()).optional(),
  })
  .strict();
const ExtractedSchema: z.ZodType<ExtractedCheckpointData> = z
  .strictObject({
    shape: ExtractShapeSchema,
    choices: z.array(ChoiceSchema),
    accepted: z.array(CommandSchema),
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
  schemaVersion: z.literal(3),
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
    const reconfirmed = checkpoint.prepared.saleReconfirmation;
    for (const [index, sale] of (reconfirmed?.sales ?? []).entries()) {
      const narrative = checkpoint.narrated?.narrative ?? "";
      const purchase = checkpoint.prepared.purchases.find(
        (row) =>
          row.proposal.action === "sell" &&
          row.proposal.item === sale.item &&
          row.proposal.with === sale.with &&
          row.proposal.offer === sale.offerId,
      );
      if (
        !evidenceMatches(checkpoint.input.text, sale.inputEvidence) ||
        !priceMentioned(sale.inputEvidence, sale.price) ||
        !evidenceMatches(narrative, sale.acceptanceEvidence) ||
        !priceMentioned(sale.acceptanceEvidence, sale.price) ||
        !evidenceMatches(narrative, sale.receiptEvidence) ||
        !purchase?.quote.ok ||
        purchase.quote.settlement?.price !== sale.price ||
        purchase.quote.settlement.seller !== sale.with ||
        purchase.quote.settlement.kind !== "item" ||
        purchase.quote.settlement.action !== "sell" ||
        purchase.quote.settlement.target !== sale.item
      )
        ctx.addIssue({
          code: "custom",
          path: ["prepared", "saleReconfirmation", "sales", index],
          message: "出售复核必须同时匹配玩家授权、正文成交及交付证据与保存报价",
        });
    }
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
    // 自动追加加速标志后仍按输入 schema 排序，避免 JSON 键顺序被误判成行动变化。
    const liveInput = TurnInputSchema.parse(
      checkpoint.prepared.sandevistanBoosted
        ? { ...checkpoint.input, sandevistan: true }
        : checkpoint.input,
    );
    if (turnInputKey(checkpoint.prepared.liveInput) !== turnInputKey(liveInput))
      ctx.addIssue({
        code: "custom",
        path: ["prepared", "liveInput"],
        message: "已准备的行动与断点原始输入不一致",
      });
    if (checkpoint.prepared.sandevistanBoosted && !checkpoint.prepared.activeBoost)
      ctx.addIssue({
        code: "custom",
        path: ["prepared", "activeBoost"],
        message: "已启用加速但缺少对应设备",
      });
    for (const [index, row] of (checkpoint.prepared.actionPreflight ?? []).entries()) {
      if (!evidenceMatches(checkpoint.input.text, row.intent.evidence))
        ctx.addIssue({
          code: "custom",
          path: ["prepared", "actionPreflight", index, "intent", "evidence"],
          message: "动作预检授权引文与原始输入不一致",
        });
      if (row.command && !registry.parseInternal(row.command).ok)
        ctx.addIssue({
          code: "custom",
          path: ["prepared", "actionPreflight", index, "command"],
          message: "预检命令不符合当前内核规则",
        });
      if (
        row.intent.kind === "boost" &&
        row.command &&
        row.command.id !== checkpoint.prepared.activeBoost?.id
      )
        ctx.addIssue({
          code: "custom",
          path: ["prepared", "actionPreflight", index, "command", "id"],
          message: "加速预检设备与本轮已核对设备不一致",
        });
    }
    if (checkpoint.stage === "extracted" && !checkpoint.prepared.ooc) {
      const plan = readEventPlan(checkpoint.extracted.shape.events);
      if (!plan.ok)
        ctx.addIssue({
          code: "custom",
          path: ["extracted", "shape", "events"],
          message: "已完成抽取的事件因果清单不符合当前结构",
        });
    }
  });
