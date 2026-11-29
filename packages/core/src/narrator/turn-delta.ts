import { z } from "zod";
import { IncomingMessageSchema } from "../systems/phone/schema";
import { registry, systems } from "../systems/registry";
import { ExtractDocSchema } from "./block";
import { commandDoc } from "./doc";

type JsonObject = Record<string, unknown>;

interface WireCodec {
  readonly schema: z.ZodType;
  decode(value: unknown): unknown;
  encode(value: unknown): unknown;
}

/** 内核字段来自注册 schema；模型只看到所属领域中的语义字段，不接触 type。 */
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
  readonly commandTypes: readonly string[];
  readonly fields: readonly DeltaField[];
  decodeMetadata(value: unknown): unknown;
  encodeMetadata(value: unknown): unknown;
  decodeMessages(value: unknown): unknown;
  encodeMessages(value: unknown): unknown;
  decodeFact(value: unknown): unknown;
  encodeFact(value: unknown): unknown;
}

const NPC_FIELDS: Readonly<Record<string, readonly [string, boolean, boolean]>> = {
  npc: ["create", false, true],
  npcUpdate: ["profile", false, true],
  meet: ["met", false, true],
  memory: ["memories", true, true],
  npcDeath: ["death", false, false],
  doing: ["doing", false, true],
  relation: ["relation", false, true],
  npcOutfit: ["outfit", false, true],
  ledger: ["ledger", true, true],
  ledgerSettle: ["settledLedgers", true, true],
  learn: ["knowledge", true, true],
  npcHurt: ["injuries", true, false],
  npcHeal: ["healing", true, false],
  npcGear: ["gear", true, false],
  npcChrome: ["cyberware", true, false],
  npcHumanity: ["neural", true, false],
  npcScan: ["scan", false, true],
  npcBehavior: ["behavior", true, false],
  npcCompanion: ["companion", false, true],
};

const SEMANTIC_FIELDS: Readonly<Record<string, string>> = {
  world: "advance",
  deadline: "deadlines",
  item: "items",
  weaponHold: "holding",
  trade: "transactions",
  money: "cash",
  damage: "injuries",
  heal: "healing",
  humanity: "neural",
  jobOffer: "offers",
  jobAccept: "accepted",
  jobNote: "notes",
  jobCrew: "crew",
  jobEnd: "outcomes",
  jobPayment: "payments",
};

function objectOf(value: unknown): JsonObject | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonObject)
    : undefined;
}

function jsonSchema(schema: z.ZodType): JsonObject {
  return z.toJSONSchema(schema, {
    io: "input",
    unrepresentable: "any",
    cycles: "throw",
    reused: "inline",
  }) as JsonObject;
}

/** 只移除当前指令对象的协议字段，不触及嵌套物件自身的 id/type。 */
function payloadShape(source: JsonObject, omitted: ReadonlySet<string>): JsonObject {
  const properties = objectOf(source.properties);
  if (properties) {
    return {
      ...source,
      properties: Object.fromEntries(
        Object.entries(properties).filter(([key]) => !omitted.has(key)),
      ),
      required: Array.isArray(source.required)
        ? source.required.filter((key) => typeof key === "string" && !omitted.has(key))
        : [],
    };
  }
  for (const key of ["anyOf", "oneOf", "allOf"]) {
    if (Array.isArray(source[key])) {
      return {
        ...source,
        [key]: source[key].map((part) => payloadShape(part as JsonObject, omitted)),
      };
    }
  }
  throw new Error("TurnDelta 指令必须是对象或对象联合，不能省略其业务结构");
}

function permitsNull(source: JsonObject): boolean {
  return (
    source.type === "null" ||
    (Array.isArray(source.type) && source.type.includes("null")) ||
    (Array.isArray(source.enum) && source.enum.includes(null)) ||
    [source.anyOf, source.oneOf].some(
      (union) => Array.isArray(union) && union.some((part) => permitsNull(part as JsonObject)),
    )
  );
}

/**
 * 递归封闭模型协议。动态键值表编码为 [{key,value}]，再确定性还原；
 * 不用 additionalProperties:true 或任意 JSON 字符串躲开原生约束。
 */
const wireCodecs = new Map<string, WireCodec>();

function wireCodec(source: JsonObject): WireCodec {
  // 完全相同的业务子结构复用同一 schema 实例，原生 JSON Schema 可用 $defs 引用一次。
  // 描述、默认值、约束与字段顺序也参与键，绝不合并只有表面类型相同的不同语义字段。
  const key = JSON.stringify(source);
  const shared = key.length <= 40_000;
  const cached = shared ? wireCodecs.get(key) : undefined;
  if (cached) return cached;
  const codec = buildWireCodec(source);
  // 大型动态事实根由 contract 自身缓存；这里只保留有界的可复用子结构。
  if (shared) {
    if (wireCodecs.size >= 2048) wireCodecs.delete(wireCodecs.keys().next().value as string);
    wireCodecs.set(key, codec);
  }
  return codec;
}

function buildWireCodec(source: JsonObject): WireCodec {
  const unionKey = Array.isArray(source.anyOf)
    ? "anyOf"
    : Array.isArray(source.oneOf)
      ? "oneOf"
      : undefined;
  if (unionKey) {
    const options = (source[unionKey] as JsonObject[]).map(wireCodec);
    const schema = z.union(options.map((option) => option.schema) as [z.ZodType, ...z.ZodType[]]);
    return {
      schema: source.description ? schema.describe(String(source.description)) : schema,
      decode(value) {
        const option = options.find((candidate) => candidate.schema.safeParse(value).success);
        if (!option) throw new Error("TurnDelta 联合字段未匹配任何已声明类型");
        return option.decode(value);
      },
      encode(value) {
        for (const option of options) {
          try {
            const encoded = option.encode(value);
            if (option.schema.safeParse(encoded).success) return encoded;
          } catch {
            // 原始值只匹配其中一个联合分支，继续核对其余已声明分支。
          }
        }
        throw new Error("TurnDelta 夹具值未匹配任何已声明联合类型");
      },
    };
  }
  const properties = objectOf(source.properties);
  const additional = objectOf(source.additionalProperties);
  if (source.type === "object" && additional && !properties) {
    const item = wireCodec(additional);
    const keySource = objectOf(source.propertyNames);
    if (
      Array.isArray(keySource?.enum) &&
      keySource.enum.every((key) => typeof key === "string") &&
      !permitsNull(additional)
    ) {
      const keys = keySource.enum as string[];
      const allowed = new Set(keys);
      return {
        schema: z
          .strictObject(Object.fromEntries(keys.map((key) => [key, item.schema.nullable()])))
          .describe(String(source.description ?? "固定键值表；未设置的键写 null")),
        decode(value) {
          const record = value as JsonObject;
          return Object.fromEntries(
            keys
              .filter((key) => record[key] !== null)
              .map((key) => [key, item.decode(record[key])]),
          );
        },
        encode(value) {
          const record = value as JsonObject;
          if (Object.keys(record).some((key) => !allowed.has(key)))
            throw new Error("TurnDelta 固定键值表出现未声明的键");
          return Object.fromEntries(
            keys.map((key) => [key, Object.hasOwn(record, key) ? item.encode(record[key]) : null]),
          );
        },
      };
    }
    const keySchema = keySource ? z.fromJSONSchema(keySource) : z.string();
    return {
      schema: z
        .array(z.strictObject({ key: keySchema, value: item.schema }))
        .describe(`${String(source.description ?? "键值表")}；用 key/value 条目列表，key 不得重复`),
      decode(value) {
        const output: JsonObject = Object.create(null) as JsonObject;
        for (const entry of value as { key: string; value: unknown }[]) {
          if (Object.hasOwn(output, entry.key))
            throw new Error(`TurnDelta 键值表重复键：${entry.key}`);
          Object.defineProperty(output, entry.key, {
            value: item.decode(entry.value),
            enumerable: true,
            writable: true,
            configurable: true,
          });
        }
        return output;
      },
      encode: (value) =>
        Object.entries(value as JsonObject).map(([key, entry]) => ({
          key,
          value: item.encode(entry),
        })),
    };
  }
  if (source.type === "object" || properties) {
    if (source.additionalProperties === true || additional) {
      throw new Error("TurnDelta 不支持混合固定字段与开放字段；请先定义明确的业务结构");
    }
    const required = new Set(Array.isArray(source.required) ? source.required : []);
    const hidden = new Set(
      Object.entries(properties ?? {})
        .filter(([, shape]) => objectOf(shape)?.hideFromModelDoc === true)
        .map(([key]) => key),
    );
    for (const key of hidden) {
      if (required.has(key)) throw new Error(`TurnDelta 内部字段 ${key} 不能是必填模型输入`);
    }
    const fields = Object.entries(properties ?? {})
      .filter(([key]) => !hidden.has(key))
      .map(([key, shape]) => ({
        key,
        codec: wireCodec(shape as JsonObject),
        required: required.has(key),
        nullable: permitsNull(shape as JsonObject),
      }));
    const shape = Object.fromEntries(
      fields.map(({ key, codec, required: needed }) => [
        key,
        needed ? codec.schema : codec.schema.nullable(),
      ]),
    );
    const schema = z.strictObject(shape);
    return {
      schema: source.description ? schema.describe(String(source.description)) : schema,
      decode(value) {
        const record = value as JsonObject;
        return Object.fromEntries(
          fields
            .filter(
              ({ key, required: needed, nullable }) =>
                record[key] !== undefined && !(record[key] === null && !needed && !nullable),
            )
            .map(({ key, codec }) => [key, codec.decode(record[key])]),
        );
      },
      encode(value) {
        const record = value as JsonObject;
        for (const key of hidden) {
          if (Object.hasOwn(record, key) && record[key] !== undefined)
            throw new Error(
              `TurnDelta 不接收内部快照或界面字段 ${key}；夹具应通过内容目录提供内部数据，不能混入模型事实`,
            );
        }
        return Object.fromEntries(
          fields.map(({ key, codec, required: needed, nullable }) => [
            key,
            record[key] === undefined && (!needed || nullable) ? null : codec.encode(record[key]),
          ]),
        );
      },
    };
  }
  if (source.type === "array") {
    const item = objectOf(source.items);
    if (!item) throw new Error("TurnDelta 数组必须声明元素类型");
    const codec = wireCodec(item);
    let schema = z.array(codec.schema);
    if (typeof source.minItems === "number") schema = schema.min(source.minItems);
    if (typeof source.maxItems === "number") schema = schema.max(source.maxItems);
    return {
      schema: source.description ? schema.describe(String(source.description)) : schema,
      decode: (value) => (value as unknown[]).map((entry) => codec.decode(entry)),
      encode: (value) => (value as unknown[]).map((entry) => codec.encode(entry)),
    };
  }
  if (source.type === undefined && source.const === undefined && source.enum === undefined) {
    throw new Error("TurnDelta 不允许没有类型声明的开放值");
  }
  // 内核默认值只在解码后由原始业务 schema 应用；wire 层不能变成可省略字段。
  const primitive = { ...source };
  delete primitive.default;
  const schema = z.fromJSONSchema(primitive);
  return { schema, decode: (value) => value, encode: (value) => value };
}

const RequestedDomainSchema = z.strictObject({
  domain: z.enum(registry.rules.map((module) => module.id) as [string, ...string[]]),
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

/** 只对本轮启用的域生成强类型协议；注册 schema 是业务字段的唯一来源。 */
export function buildTurnDeltaContract(
  commandTypes: Iterable<string> = registry.commandTypes(),
): TurnDeltaContract {
  const requested = new Set(commandTypes);
  const ordered = registry.commandTypes().filter((type) => requested.has(type));
  const unknown = [...requested].filter((type) => !ordered.includes(type));
  if (unknown.length > 0) throw new Error(`TurnDelta 未注册指令：${unknown.join("、")}`);
  const cacheKey = ordered.join("\n");
  const cached = contracts.get(cacheKey);
  if (cached) return cached;

  const fields: DeltaField[] = [];
  const factShape: Record<string, z.ZodType> = {
    evidence: z
      .string()
      .trim()
      .min(1)
      .max(600)
      .describe("已经发生的这件事实对应的正文原句；可供后续事实引用，不自造事件编号"),
    causedBy: z
      .array(z.string().trim().min(1).max(600))
      .describe(
        "本事实必须等哪些前序事实成功才成立：逐字引用它们的 evidence；允许引用非相邻事实，无前提写 []，不得引用未来或歧义引文",
      ),
    dependsOnMainAction: z
      .boolean()
      .describe(
        "本事实只有主行动成功才成立时为 true；独立耗时、受伤、费用、警报或独立收入为 false",
      ),
    afterPrevious: z
      .boolean()
      .describe(
        "本事实必须等紧前一项事实成功才成立时为 true，如取得物品后使用、到达后成交；第一项必须为 false",
      ),
    atomicWithPrevious: z
      .boolean()
      .describe(
        "与紧前一项是同一件不可拆交易/交付时为 true，同成同撤；独立人物出场、近况、情报和记忆为 false",
      ),
    messages: messageCodec.schema.optional(),
  };
  const npcShape: Record<string, z.ZodType> = {
    id: z.string().trim().min(1).describe("同一人物的已有 id 或唯一姓名；新人物在此指定稳定 id"),
  };
  const domains = new Map<string, Record<string, z.ZodType>>();
  for (const type of ordered) {
    const owner = systems.find((system) => Object.hasOwn(system.commands, type));
    const source = registry.commandSchema(type);
    if (!owner || !source) throw new Error(`TurnDelta 无法找到指令所属域：${type}`);
    const npcField = owner.id === "npc" ? NPC_FIELDS[type] : undefined;
    const field = npcField?.[0] ?? SEMANTIC_FIELDS[type] ?? type.replace(`${owner.id}.`, "");
    const codec = wireCodec(
      payloadShape(jsonSchema(source), new Set(npcField ? ["type", "id"] : ["type"])),
    );
    const multiple = npcField?.[1] ?? true;
    const fieldSchema = multiple ? z.array(codec.schema) : codec.schema;
    fields.push({
      domain: owner.id,
      field,
      type,
      npc: npcField !== undefined,
      multiple,
      detached: npcField?.[2] ?? false,
      decode: (value) => codec.decode(value),
      encode: (value) => codec.encode(value),
    });
    if (npcField) {
      npcShape[field] = fieldSchema.optional();
    } else if (type === "tie") {
      factShape.ties = fieldSchema.optional();
    } else {
      const domain = domains.get(owner.id) ?? {};
      if (domain[field]) throw new Error(`TurnDelta 领域字段重名：${owner.id}.${field}`);
      domain[field] = fieldSchema.optional();
      domains.set(owner.id, domain);
    }
  }
  if (Object.keys(npcShape).length > 1) {
    factShape.npcs = z.array(z.strictObject(npcShape)).optional();
  }
  for (const [domain, shape] of domains) factShape[domain] = z.strictObject(shape).optional();
  const factCodec = wireCodec(jsonSchema(z.strictObject(factShape)));
  const metadataSchema = TURN_DELTA_META_SCHEMA;
  if (!(metadataSchema instanceof z.ZodObject)) throw new Error("TurnDelta 元数据必须是对象");
  const schema = metadataSchema.extend({
    facts: z
      .array(factCodec.schema)
      .describe(
        "按实际发生顺序记录事实；不写事件 id、requires 或底层指令 type。没有变化的领域或字段写 null，空列表写 []。每一项是一件事，独立事实分开写；普通现实回合至少有一项 world.advance",
      ),
  });
  const contract: TurnDeltaContract = {
    schema,
    commandTypes: ordered,
    fields,
    decodeMetadata: (value) => metadataCodec.decode(value),
    encodeMetadata: (value) => metadataCodec.encode({ domainRequests: [], ...objectOf(value) }),
    decodeMessages: (value) => messageCodec.decode(value),
    encodeMessages: (value) => messageCodec.encode(value),
    decodeFact: (value) => factCodec.decode(value),
    encodeFact: (value) => factCodec.encode(value),
  };
  // 活跃域组合可变；有界缓存避免长局不断积累全部组合。
  if (contracts.size >= 64) contracts.delete(contracts.keys().next().value as string);
  contracts.set(cacheKey, contract);
  return contract;
}

/** 给模型看的格式由同一封闭 schema 生成，不另维护第二份字段表。 */
export function turnDeltaDoc(contract: TurnDeltaContract): string {
  return commandDoc("TurnDelta", contract.schema);
}
