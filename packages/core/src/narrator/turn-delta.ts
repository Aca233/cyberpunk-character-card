import { z } from "zod";
import { MemoryAnchorFieldsSchema, MemoryAnchorResolutionSchema } from "../systems/memory/schema";
import { IncomingMessageSchema } from "../systems/phone/schema";
import { registry } from "../systems/registry";
import { ActionOutcomesSchema } from "./action-preflight";
import {
  ChoiceProposalSchema,
  ExtractDocSchema,
  MAX_CHOICES,
  normalizeChoiceProposal,
} from "./block";
import { commandDoc } from "./doc";
import { ObservationSchema } from "./observations";
import { SEMANTIC_PAYLOADS } from "./semantic";
import { SEMANTIC_COMMAND_BINDINGS, SEMANTIC_RULE_DOMAINS } from "./semantic/bindings";
import { type JsonObject, jsonSchema, objectOf, wireCodec } from "./semantic/wire-codec";

/** 模型字段来自独立语义 schema；显式绑定决定如何编译，不反射领域指令结构。 */
export interface DeltaField {
  readonly domain: string;
  readonly field: string;
  readonly type: string;
  readonly npc: boolean;
  readonly multiple: boolean;
  readonly detached: boolean;
  decode(value: unknown): unknown;
  encode(value: unknown): unknown;
}

export interface TurnDeltaContract {
  readonly schema: z.ZodType;
  /** Required dynamic facts array, also used to split its prompt documentation from static metadata. */
  readonly factsSchema: z.ZodType<{ evidence: string; [field: string]: unknown }[]>;
  readonly commandTypes: readonly string[];
  /** Enabled domain keys inside each fact object (used for root-domain repair & empty-fact pruning). */
  readonly factDomains: readonly string[];
  readonly fields: readonly DeltaField[];
  decodeMetadata(value: unknown): unknown;
  encodeMetadata(value: unknown): unknown;
  decodeMessages(value: unknown): unknown;
  encodeMessages(value: unknown): unknown;
  decodeFact(value: unknown): unknown;
  encodeFact(value: unknown): unknown;
  normalizeFact(value: unknown): unknown;
  normalizeInput(value: unknown): unknown;
}

const RequestedDomainSchema = z.strictObject({
  domain: z.enum(SEMANTIC_RULE_DOMAINS),
  evidence: z
    .string()
    .trim()
    .min(1)
    .max(600)
    .describe("逐字引用正文中已发生而当前协议没有可用字段记录的事实依据"),
});
const metadataCodec = wireCodec(
  jsonSchema(
    ExtractDocSchema.omit({ events: true }).extend({
      domainRequests: z
        .array(RequestedDomainSchema)
        .describe(
          "当前协议缺少记账领域时请求启用对应规则域；其余字段仍如实抽取。没有缺失领域写 []，本字段不产生任何结算",
        ),
    }),
  ),
);
/** 纯静态记账元数据，供 system 层复用；领域事实协议单独放入 user 层。 */
export const TURN_DELTA_META_SCHEMA = metadataCodec.schema;
const messageCodec = wireCodec(jsonSchema(z.array(IncomingMessageSchema)));

const contracts = new Map<string, TurnDeltaContract>();
const commandBindings = new Map(
  SEMANTIC_COMMAND_BINDINGS.map((binding) => [binding.type, binding]),
);

/** 新指令必须显式设计模型字段与适配绑定，不能自动泄露其内部存储结构。 */
function verifySemanticBindings(): void {
  if (commandBindings.size !== SEMANTIC_COMMAND_BINDINGS.length)
    throw new Error("TurnDelta 编译绑定重复，不能选择不明确的内核指令");
  if (new Set(SEMANTIC_COMMAND_BINDINGS.map(({ action }) => action)).size !== commandBindings.size)
    throw new Error("TurnDelta 语义字段重复，不能绑定多个不明确的内核指令");
  const missing = registry.commandTypes().filter((type) => !commandBindings.has(type));
  if (missing.length > 0)
    throw new Error(`TurnDelta 尚未声明这些指令的语义协议与编译绑定：${missing.join("、")}`);
  const ruleDomains = new Set<string>(SEMANTIC_RULE_DOMAINS);
  const missingRules = registry.rules.filter((module) => !ruleDomains.has(module.id));
  const inactiveRules = SEMANTIC_RULE_DOMAINS.filter(
    (id) => !registry.rules.some((module) => module.id === id),
  );
  if (missingRules.length > 0 || inactiveRules.length > 0)
    throw new Error(
      `TurnDelta 规则请求绑定与注册表不符：${[
        ...missingRules.map((module) => `未声明 ${module.id}`),
        ...inactiveRules.map((id) => `未注册 ${id}`),
      ].join("、")}`,
    );
}

/** 只组合本轮所需的独立语义字段；注册表仅用于验证适配器覆盖，不定义模型结构。 */
export function buildTurnDeltaContract(
  commandTypes: Iterable<string> = registry.commandTypes(),
): TurnDeltaContract {
  verifySemanticBindings();
  const requested = new Set(commandTypes);
  const registered = new Set(registry.commandTypes());
  const ordered = SEMANTIC_COMMAND_BINDINGS.filter(
    ({ type }) => requested.has(type) && registered.has(type),
  ).map(({ type }) => type);
  const unknown = [...requested].filter((type) => !ordered.includes(type));
  if (unknown.length > 0) throw new Error(`TurnDelta 未注册指令：${unknown.join("、")}`);
  const cacheKey = ordered.join("\n");
  const cached = contracts.get(cacheKey);
  if (cached) return cached;

  const fields: DeltaField[] = [];
  const factShape: Record<string, z.ZodType> = {
    evidence: z.string().trim().min(1).max(600).describe("本事实对应的正文原句"),
    causedBy: z
      .array(z.string().trim().min(1).max(600))
      .describe("须等哪些前序事实成功才成立，引其 evidence；可省默认 []"),
    dependsOnMainAction: z
      .boolean()
      .describe("仅本轮主行动成功才成立的成果填 true；可省默认 false"),
    afterPrevious: z.boolean().describe("须紧跟上一条成功才成立填 true；可省默认 false"),
    atomicWithPrevious: z.boolean().describe("与上一条同成同撤时填 true；可省默认 false"),
    messages: messageCodec.schema.optional(),
  };
  const npcShape: Record<string, z.ZodType> = {
    id: z.string().trim().min(1).describe("同一人物的已有 id 或唯一姓名；新人物在此指定稳定 id"),
  };
  const domains = new Map<string, Record<string, z.ZodType>>();
  let normalizeMisplacedTransactions = (value: unknown): unknown => value;
  for (const type of ordered) {
    const binding = commandBindings.get(type);
    if (!binding) throw new Error(`TurnDelta 指令缺少显式语义绑定：${type}`);
    const { domain, field, npc, multiple, detached } = binding;
    const codec = wireCodec(jsonSchema(SEMANTIC_PAYLOADS[binding.action]));
    const fieldSchema = multiple ? z.array(codec.schema) : codec.schema;
    fields.push({
      domain,
      field,
      type,
      npc,
      multiple,
      detached,
      decode: (value) => binding.toKernel(codec.decode(value)),
      encode: (value) => codec.encode(binding.fromKernel(value)),
    });
    if (npc) {
      npcShape[field] = fieldSchema.optional();
    } else if (type === "tie") {
      factShape.ties = fieldSchema.optional();
    } else {
      const shape = domains.get(domain) ?? {};
      if (shape[field]) throw new Error(`TurnDelta 领域字段重名：${domain}.${field}`);
      shape[field] = fieldSchema.optional();
      domains.set(domain, shape);
      if (binding.action === "inventory.transactions") {
        normalizeMisplacedTransactions = (value) => {
          const record = objectOf(value);
          if (!record || !Object.hasOwn(record, field)) return value;
          const { [field]: transactions, ...rest } = record;
          if (transactions === null) return rest;
          const target = objectOf(record[domain]);
          // 只归位已开放的交易字段；目标已填、容器损坏或交易本身非法时保留原值报错。
          if (
            (record[domain] !== undefined && record[domain] !== null && !target) ||
            (target && target[field] !== undefined && target[field] !== null)
          )
            return value;
          const normalized = Array.isArray(transactions)
            ? transactions.map(codec.normalize)
            : transactions;
          if (!fieldSchema.safeParse(normalized).success) return value;
          return { ...rest, [domain]: { ...target, [field]: normalized } };
        };
      }
    }
  }
  if (Object.keys(npcShape).length > 1) {
    factShape.npcs = z.array(z.strictObject(npcShape)).optional();
  }
  for (const [domain, shape] of domains) factShape[domain] = z.strictObject(shape).optional();
  const factDomains = [...domains.keys()];
  const factPayloadKeys = [
    ...factDomains,
    ...(Object.keys(npcShape).length > 1 ? ["npcs"] : []),
    ...(factShape.ties ? ["ties"] : []),
    "messages",
  ];
  const isEmptyEnvelope = (value: unknown): boolean => {
    if (value === null || value === undefined) return true;
    if (Array.isArray(value)) return value.length === 0;
    const rec = objectOf(value);
    return rec !== undefined && Object.values(rec).every(isEmptyEnvelope);
  };
  const factHasPayload = (value: unknown): boolean => {
    const rec = objectOf(value);
    if (!rec) return true;
    return factPayloadKeys.some((key) => !isEmptyEnvelope(rec[key]));
  };
  const factCodec = wireCodec(jsonSchema(z.strictObject(factShape)));
  const normalizeFact = (value: unknown): unknown => {
    const relocated = normalizeMisplacedTransactions(value);
    const rec = objectOf(relocated);
    if (!rec) return factCodec.normalize(relocated);
    // 弱模型常省略 DAG 样板字段或写 null，无损补齐安全默认值，避免因为样板字段格式打回整轮账目
    const withDefaults: JsonObject = {
      ...rec,
      causedBy: rec.causedBy === undefined || rec.causedBy === null ? [] : rec.causedBy,
      dependsOnMainAction:
        rec.dependsOnMainAction === undefined || rec.dependsOnMainAction === null
          ? false
          : rec.dependsOnMainAction,
      afterPrevious:
        rec.afterPrevious === undefined || rec.afterPrevious === null ? false : rec.afterPrevious,
      atomicWithPrevious:
        rec.atomicWithPrevious === undefined || rec.atomicWithPrevious === null
          ? false
          : rec.atomicWithPrevious,
    };
    return factCodec.normalize(withDefaults);
  };
  const metadataSchema = TURN_DELTA_META_SCHEMA;
  if (!(metadataSchema instanceof z.ZodObject)) throw new Error("TurnDelta 元数据必须是对象");
  const factsSchema = z
    .array(factCodec.schema)
    .describe(
      "按实际发生顺序记录有领域变化或实到来信的事实；facts 每项以领域名为容器，操作字段放进对应领域对象，evidence 与领域容器同级。不写事件 id、requires 或底层指令 type。没有变化的领域或字段可省略或写 null，空列表写 []，不能生成全空领域项；纯环境描写归入 sceneMemory。每一项是一件事，独立事实分开写；普通现实回合至少有一项 facts[].world.advance，与活动原句 evidence 同项",
    ) as TurnDeltaContract["factsSchema"];
  const schema = metadataSchema.extend({ facts: factsSchema });
  const contract: TurnDeltaContract = {
    schema,
    factsSchema,
    commandTypes: ordered,
    factDomains,
    fields,
    decodeMetadata: (value) => metadataCodec.decode(value),
    encodeMetadata: (value) => metadataCodec.encode({ domainRequests: [], ...objectOf(value) }),
    decodeMessages: (value) => messageCodec.decode(value),
    encodeMessages: (value) => messageCodec.encode(value),
    decodeFact: (value) => factCodec.decode(value),
    encodeFact: (value) => factCodec.encode(value),
    normalizeFact,
    normalizeInput(value) {
      const record = objectOf(value);
      if (!record) return value;
      const { facts, ...rawRest } = record;
      const rest: JsonObject = { ...rawRest };
      // 清除模型误放在根对象的“空”领域容器（非空错位仍保留给结构修复，绝不静默丢弃真实账目）
      for (const domain of factDomains) {
        if (Object.hasOwn(rest, domain) && isEmptyEnvelope(rest[domain])) delete rest[domain];
      }
      // 弱模型常省略无变化的基础元数据，安全补默认；cashSettlement 省略补 null 后仍由现金核对严查实变金额
      if (!Object.hasOwn(rest, "cashSettlement") || rest.cashSettlement === undefined)
        rest.cashSettlement = null;
      if (rest.domainRequests === undefined || rest.domainRequests === null)
        rest.domainRequests = [];
      if (rest.dropped === undefined || rest.dropped === null) rest.dropped = [];
      else if (Array.isArray(rest.dropped)) {
        rest.dropped = rest.dropped.flatMap((entry) =>
          typeof entry === "string"
            ? entry.trim() === ""
              ? []
              : [entry.trim()]
            : entry !== null && typeof entry === "object"
              ? [JSON.stringify(entry)]
              : [],
        );
      }
      if (rest.actionOutcomes === undefined || rest.actionOutcomes === null)
        rest.actionOutcomes = [];
      if (rest.sceneEnd === undefined || rest.sceneEnd === null) rest.sceneEnd = false;
      if (rest.pin === undefined || rest.pin === null) rest.pin = false;
      if (rest.clutch === undefined || rest.clutch === null) rest.clutch = false;
      // 旁枝元数据逐条隔离容错：单条选项、人物观察或记忆锚点格式瑕疵绝不连坐整轮核心账目
      if (rest.choices === undefined || rest.choices === null) {
        rest.choices = [];
      } else if (Array.isArray(rest.choices)) {
        const validChoices: unknown[] = [];
        for (const item of rest.choices) {
          if (validChoices.length >= MAX_CHOICES) break;
          const normalized = normalizeChoiceProposal(item);
          if (ChoiceProposalSchema.safeParse(normalized).success) validChoices.push(normalized);
        }
        rest.choices = validChoices;
      }
      if (Array.isArray(rest.observations)) {
        rest.observations = rest.observations.filter(
          (item) => ObservationSchema.safeParse(item).success,
        );
      }
      const sm = objectOf(rest.sceneMemory);
      if (sm) {
        const nextSm: JsonObject = { ...sm };
        if (nextSm.anchors === undefined || nextSm.anchors === null) nextSm.anchors = [];
        else if (Array.isArray(nextSm.anchors)) {
          nextSm.anchors = nextSm.anchors.filter(
            (item) => MemoryAnchorFieldsSchema.safeParse(item).success,
          );
        }
        if (nextSm.resolve === undefined || nextSm.resolve === null) nextSm.resolve = [];
        else if (Array.isArray(nextSm.resolve)) {
          nextSm.resolve = nextSm.resolve.filter(
            (item) => MemoryAnchorResolutionSchema.safeParse(item).success,
          );
        }
        rest.sceneMemory = nextSm;
      }
      const normalizedMeta = metadataCodec.normalize(rest) as JsonObject;
      let normalizedFacts: unknown = facts;
      if (Array.isArray(facts)) {
        const mapped = facts.map(normalizeFact);
        const nonEmpty = mapped.filter(factHasPayload);
        // 弱模型常把纯环境描写写成一条全空 facts 项；只要本轮已有其他实质事实，安全滤除纯空项避免整包报错
        normalizedFacts = nonEmpty.length > 0 ? nonEmpty : mapped;
      }
      return {
        ...normalizedMeta,
        ...(Object.hasOwn(record, "facts") ? { facts: normalizedFacts } : {}),
      };
    },
  };
  // 活跃域组合可变；有界缓存避免长局不断积累全部组合。
  if (contracts.size >= 64) contracts.delete(contracts.keys().next().value as string);
  contracts.set(cacheKey, contract);
  return contract;
}

/** 给模型看的格式由同一封闭 schema 生成（稀疏简写），不另维护第二份字段表。 */
export function turnDeltaDoc(contract: TurnDeltaContract): string {
  return commandDoc("TurnDelta", contract.schema, true);
}

/** Stable metadata format belongs in the cacheable extract system prefix. */
export function turnDeltaMetadataDoc(): string {
  return commandDoc("TurnDelta", TURN_DELTA_META_SCHEMA, true);
}

/** Only the per-turn facts portion varies with active command domains. */
export function turnDeltaFactsDoc(contract: TurnDeltaContract): string {
  return commandDoc("TurnDelta", z.strictObject({ facts: contract.factsSchema }), true);
}

/** 事件事实、现金核对与动作回执必须完整通过后才能进入原子结算。 */
export function turnDeltaSettlementSchema(contract: TurnDeltaContract) {
  if (!(TURN_DELTA_META_SCHEMA instanceof z.ZodObject))
    throw new Error("TurnDelta 元数据必须是对象");
  return z.strictObject({
    cashSettlement: ExtractDocSchema.shape.cashSettlement,
    actionOutcomes: ActionOutcomesSchema,
    domainRequests: TURN_DELTA_META_SCHEMA.shape.domainRequests,
    dropped: ExtractDocSchema.shape.dropped,
    sceneEnd: z.boolean(),
    pin: z.boolean(),
    clutch: z.boolean(),
    sceneMemory: ExtractDocSchema.shape.sceneMemory,
    facts: contract.factsSchema,
  });
}

export function turnDeltaSettlementDoc(contract: TurnDeltaContract): string {
  return commandDoc("TurnDeltaSettlement", turnDeltaSettlementSchema(contract), true);
}
