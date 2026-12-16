import type { AbortSignalLike, LlmClient, LlmEvent, LlmRequest, LlmUsage } from "@cp/core";
import { z } from "zod";
import { type Profile, profileSamplingIssue } from "../config";
import { EmptyReplyError } from "./empty-reply";
import {
  type GeminiCacheEndpoint,
  geminiCacheEndpoint,
  invalidateGeminiCachedContent,
  resolveGeminiCachedContent,
} from "./gemini-cache";
import { GEMINI_BLOCK_REASONS, isGeminiBlockedError } from "./gemini-errors";
import {
  AbortedError,
  errorDetail,
  post,
  readSse,
  statusError,
  toAbortSignal,
  UpstreamError,
} from "./http";
import { messagesForSchema } from "./schema-messages";
import { markLlmConnected } from "./stream-watchdog";

/** Gemini 原生文本流；不自动重试或续写，避免额外调用。 */
const DEFAULT_BASE = "https://generativelanguage.googleapis.com/v1beta";

/** 只有明确指出缓存资源不存在或过期才回退；模型不存在、鉴权、拦截等错误不得重发。 */
function isMissingCachedContent(status: number, message: string): boolean {
  return (
    (status === 400 || status === 404) &&
    /\bcached[\s_-]*contents?\b(?:\s+with\s+(?:name|id)\s+\S+|\s+(?:["'][^"'\r\n]+["']|(?:projects\/|cachedContents\/)[^\s"']+|\d+))?\s+(?:(?:is|was|has|had)\s+)?(?:not\s+found|does\s+not\s+exist|expired)\b|缓存(?:内容|资源)\s*(?:[「“"'][^」”"'\r\n]+[」”"']\s*)?(?:不存在|已过期|过期了)/i.test(
      message,
    )
  );
}

/**
 * Gemini may reject an otherwise valid JSON Schema before generation when its
 * serving grammar would need too many constraint states. This is a schema
 * complexity limit, so retrying the same payload cannot succeed.
 */
function isSchemaStateLimitError(message: string): boolean {
  return /(?:too many states for serving|schema[^\r\n]{0,180}too many states|constraint[^\r\n]{0,180}too many states)/i.test(
    message,
  );
}

const SAFETY_CATEGORIES = [
  "HARM_CATEGORY_HARASSMENT",
  "HARM_CATEGORY_HATE_SPEECH",
  "HARM_CATEGORY_SEXUALLY_EXPLICIT",
  "HARM_CATEGORY_DANGEROUS_CONTENT",
] as const;

/** Vertex 专属安全类别（图像与越狱类），这些类别用 OFF 阈值关闭（参考 SillyTavern VERTEX_SAFETY） */
const VERTEX_SAFETY_CATEGORIES = [
  "HARM_CATEGORY_IMAGE_HATE",
  "HARM_CATEGORY_IMAGE_DANGEROUS_CONTENT",
  "HARM_CATEGORY_IMAGE_HARASSMENT",
  "HARM_CATEGORY_IMAGE_SEXUALLY_EXPLICIT",
  "HARM_CATEGORY_JAILBREAK",
] as const;

const TokenCount = z.number().int().min(0);
const ChunkSchema = z.object({
  promptFeedback: z
    .object({
      blockReason: z.string().optional(),
    })
    .optional(),
  candidates: z
    .array(
      z.object({
        index: z.number().int().min(0).optional(),
        content: z
          .object({
            parts: z
              .array(
                z.object({
                  text: z.string().optional(),
                  thought: z.boolean().optional(),
                }),
              )
              .optional(),
          })
          .optional(),
        finishReason: z.string().optional(),
        safetyRatings: z
          .array(
            z.object({
              blocked: z.boolean().optional(),
            }),
          )
          .optional(),
      }),
    )
    .optional(),
  usageMetadata: z
    .object({
      promptTokenCount: TokenCount.optional(),
      cachedContentTokenCount: TokenCount.optional(),
      candidatesTokenCount: TokenCount.optional(),
      thoughtsTokenCount: TokenCount.optional(),
    })
    .optional(),
  error: z
    .object({
      code: z.number().int().optional(),
      message: z.string().optional(),
      status: z.string().optional(),
    })
    .optional(),
});

/** baseUrl 填 API 根路径，通常以 /v1beta 结尾；密钥只放请求头。 */
export function geminiStreamUrl(profile: Profile): string {
  const base = new URL(profile.baseUrl ?? DEFAULT_BASE);
  if (
    !["http:", "https:"].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash
  ) {
    throw new UpstreamError(
      "Gemini 的 baseUrl 必须是 HTTP(S) API 根地址，不能带账号、查询参数或片段",
    );
  }
  const model = profile.model.replace(/^models\//, "");
  if (!model || model === "." || model === ".." || /[/?#\s]/u.test(model)) {
    throw new UpstreamError("Gemini 的 model 要填模型 ID，可带 models/ 前缀，不要填完整网址");
  }
  base.pathname = `${base.pathname.replace(/\/+$/, "")}/models/${encodeURIComponent(model)}:streamGenerateContent`;
  base.searchParams.set("alt", "sse");
  return base.toString();
}

/** 检查 schema 内部是否包含需要保留开放扩展字段的对象（如抽取指令 `changes[]`），Gemini 的 responseSchema 不支持 additionalProperties: true。 */
function hasOpenObject(raw: unknown, depth = 0): boolean {
  if (!raw || typeof raw !== "object") return false;
  if (depth > 64) throw new UpstreamError("Gemini 输出格式嵌套过深，无法完整保留其字段约束");
  if (Array.isArray(raw)) return raw.some((v) => hasOpenObject(v, depth + 1));
  const obj = raw as Record<string, unknown>;
  if (obj.additionalProperties === true || typeof obj.additionalProperties === "object") {
    return true;
  }
  return Object.values(obj).some((v) => hasOpenObject(v, depth + 1));
}

function geminiSchemaOf(rf: LlmRequest["responseFormat"]): Record<string, unknown> | undefined {
  return rf?.sparseSchema ?? rf?.schema;
}

function hasNativeGeminiSchema(request: LlmRequest): boolean {
  const schema = geminiSchemaOf(request.responseFormat);
  return request.responseFormat?.type === "json" && schema !== undefined && !hasOpenObject(schema);
}

const GEMINI_TYPES: Readonly<Record<string, string>> = {
  object: "OBJECT",
  array: "ARRAY",
  string: "STRING",
  number: "NUMBER",
  integer: "INTEGER",
  boolean: "BOOLEAN",
  null: "NULL",
};

function sanitizeGeminiSchema(
  raw: unknown,
  root?: Record<string, unknown>,
  depth = 0,
  references: readonly string[] = [],
): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new UpstreamError("Gemini 输出格式包含没有完整类型声明的字段");
  }
  if (depth > 64) throw new UpstreamError("Gemini 输出格式嵌套过深，无法完整保留其字段约束");
  const src = raw as Record<string, unknown>;
  const rootSchema = root ?? src;
  if (typeof src.$ref === "string") {
    if (!src.$ref.startsWith("#/") || references.includes(src.$ref)) {
      throw new UpstreamError("Gemini 输出格式含外部或循环引用，无法完整转换");
    }
    let target: unknown = rootSchema;
    for (const part of src.$ref.slice(2).split("/")) {
      const key = part.replace(/~1/g, "/").replace(/~0/g, "~");
      target =
        typeof target === "object" && target !== null
          ? (target as Record<string, unknown>)[key]
          : undefined;
    }
    if (!target) throw new UpstreamError(`Gemini 输出格式引用不存在：${src.$ref}`);
    return sanitizeGeminiSchema(target, rootSchema, depth + 1, [...references, src.$ref]);
  }

  const union = Array.isArray(src.anyOf)
    ? src.anyOf
    : Array.isArray(src.oneOf)
      ? src.oneOf
      : undefined;
  if (union) {
    const nonNull = union.filter(
      (v) => !(v && typeof v === "object" && (v as Record<string, unknown>).type === "null"),
    );
    const hasNull = nonNull.length < union.length;
    if (nonNull.length === 1) {
      const inner = sanitizeGeminiSchema(nonNull[0], rootSchema, depth + 1, references);
      return {
        ...inner,
        ...(hasNull ? { nullable: true } : {}),
        ...(typeof src.description === "string" && !inner.description
          ? { description: src.description }
          : {}),
      };
    }
    if (nonNull.length === 0) return { type: "NULL" };
    const variants = nonNull.map((v) => sanitizeGeminiSchema(v, rootSchema, depth + 1, references));
    return {
      anyOf: variants,
      ...(hasNull ? { nullable: true } : {}),
      ...(typeof src.description === "string" ? { description: src.description } : {}),
    };
  }

  if (Array.isArray(src.allOf)) {
    if (src.allOf.length !== 1) {
      throw new UpstreamError("Gemini 输出格式包含无法无损转换的交叉类型");
    }
    return sanitizeGeminiSchema(src.allOf[0], rootSchema, depth + 1, references);
  }

  let typeStr: string | undefined;
  let nullable = src.nullable === true;
  if (typeof src.type === "string") {
    typeStr = src.type;
  } else if (Array.isArray(src.type)) {
    const nonNullTypes = src.type.filter((t): t is string => typeof t === "string" && t !== "null");
    nullable = nullable || nonNullTypes.length < src.type.length;
    if (nonNullTypes.length > 1) {
      return {
        anyOf: nonNullTypes.map((type) =>
          sanitizeGeminiSchema({ ...src, type }, rootSchema, depth + 1, references),
        ),
        ...(nullable ? { nullable: true } : {}),
      };
    }
    typeStr = nonNullTypes[0] ?? "null";
  }

  const enumValues =
    src.const !== undefined ? [src.const] : Array.isArray(src.enum) ? src.enum : undefined;
  if (!typeStr && enumValues?.length) {
    const first = enumValues.find((value) => value !== null);
    typeStr = first === undefined ? "null" : typeof first;
  }

  const mappedType = typeStr ? GEMINI_TYPES[typeStr.toLowerCase()] : undefined;
  if (!mappedType) throw new UpstreamError("Gemini 输出格式包含不支持或缺失的字段类型");

  const out: Record<string, unknown> = { type: mappedType };
  if (nullable) out.nullable = true;
  if (typeof src.description === "string") out.description = src.description;
  for (const key of [
    "minimum",
    "maximum",
    "minLength",
    "maxLength",
    "minItems",
    "maxItems",
    "minProperties",
    "maxProperties",
    "pattern",
    "format",
    "title",
  ]) {
    if (src[key] !== undefined) out[key] = src[key];
  }
  if (enumValues) {
    const nonNull = enumValues.filter((value) => value !== null);
    if (nonNull.length < enumValues.length) out.nullable = true;
    if (mappedType === "STRING" && nonNull.every((value) => typeof value === "string")) {
      out.enum = nonNull;
    } else if (
      (mappedType === "NUMBER" || mappedType === "INTEGER") &&
      nonNull.every((value) => typeof value === "number")
    ) {
      // Legacy responseSchema.enum only accepts strings. Numeric literals are
      // equivalent closed intervals; preserve each union member without coercion.
      if (nonNull.length === 1) {
        out.minimum = nonNull[0];
        out.maximum = nonNull[0];
      } else {
        return {
          anyOf: nonNull.map((value) => ({ type: mappedType, minimum: value, maximum: value })),
          ...(out.nullable ? { nullable: true } : {}),
          ...(out.description ? { description: out.description } : {}),
        };
      }
    } else if (mappedType !== "NULL") {
      throw new UpstreamError("Gemini responseSchema 无法无损约束此枚举类型");
    }
  }

  if (mappedType === "OBJECT") {
    const props = src.properties as Record<string, unknown> | undefined;
    if (!props || typeof props !== "object" || Array.isArray(props)) {
      throw new UpstreamError("Gemini 输出对象缺少完整字段清单");
    }
    const cleanProps: Record<string, Record<string, unknown>> = {};
    for (const [k, v] of Object.entries(props)) {
      cleanProps[k] = sanitizeGeminiSchema(v, rootSchema, depth + 1, references);
    }
    out.properties = cleanProps;
    out.propertyOrdering = Object.keys(cleanProps);
    if (Array.isArray(src.required)) {
      const req = src.required.filter((k): k is string => typeof k === "string" && k in cleanProps);
      if (req.length > 0) out.required = req;
    }
  } else if (mappedType === "ARRAY") {
    out.items = sanitizeGeminiSchema(src.items, rootSchema, depth + 1, references);
  }

  return out;
}

/** 已知现代型号支持标准 JSON Schema，保留本地完整约束和共享引用，不展开为旧版 Schema。 */
function usesGeminiJsonSchema(profile: Profile): boolean {
  return (
    (profile.type === "gemini" || profile.type === "vertex") &&
    /^(?:models\/)?gemini-(?:2\.5|3(?:\.\d+)?|4(?:\.\d+)?)(?:-|$)/i.test(profile.model)
  );
}

/** Google 仅保证其原生支持子集；未支持的限制原样保留，并仍由本地合同严格校验。 */
function geminiJsonSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const maps = new Set(["properties", "$defs", "definitions", "patternProperties"]);
  const children = new Set([
    "items",
    "additionalProperties",
    "contains",
    "not",
    "if",
    "then",
    "else",
    "propertyNames",
  ]);
  const arrays = new Set(["anyOf", "oneOf", "allOf", "prefixItems"]);
  const objectOf = (value: unknown): Record<string, unknown> | undefined =>
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  const visit = (node: Record<string, unknown>, depth: number): Record<string, unknown> => {
    if (depth > 64) throw new UpstreamError("Gemini 输出格式嵌套过深，无法完整保留其字段约束");
    const out: Record<string, unknown> = { ...node };
    if (depth === 0) delete out.$schema;
    if (Object.hasOwn(node, "const") && !Object.hasOwn(node, "enum")) {
      out.enum = [node.const];
      delete out.const;
    }
    for (const [key, value] of Object.entries(node)) {
      const object = objectOf(value);
      if (maps.has(key) && object) {
        out[key] = Object.fromEntries(
          Object.entries(object).map(([name, child]) => [
            name,
            objectOf(child) ? visit(child as Record<string, unknown>, depth + 1) : child,
          ]),
        );
      } else if (children.has(key) && object) {
        out[key] = visit(object, depth + 1);
      } else if (arrays.has(key) && Array.isArray(value)) {
        out[key] = value.map((child) =>
          objectOf(child) ? visit(child as Record<string, unknown>, depth + 1) : child,
        );
      }
    }
    return out;
  };
  return visit(schema, 0);
}

const SEMI_STATIC_SYSTEM_PREFIX = /^(?:【前情】|【最近几轮)/;

/** 只提取连续 system 前缀；历史内的 system 留在原位置，不能上提破坏预设/世界书的深度。 */
function splitGeminiMessages(request: LlmRequest): {
  readonly staticSystem: string;
  readonly semiStaticSystem: string;
  readonly canCacheSystem: boolean;
  readonly conversation: LlmRequest["messages"];
} {
  const schema = geminiSchemaOf(request.responseFormat);
  const messages = messagesForSchema(request, schema !== undefined && !hasOpenObject(schema));
  const firstConversation = messages.findIndex((m) => m.role !== "system");
  const prefixLength = firstConversation < 0 ? messages.length : firstConversation;
  const prefix = messages.slice(0, prefixLength);
  const isBuiltinContext = (message: LlmRequest["messages"][number]) =>
    message.role === "system" &&
    (message.contextSource === "builtin-recap" || message.contextSource === "builtin-recent");
  const contextStart = prefix.findIndex(isBuiltinContext);
  // 仅显式标记且连续位于前缀尾部的内置任务资料可转 contents。
  // 后面若有预设/世界书 system，不跨过它搬移内容或改变其深度；仍走完整 system 保守路径。
  const contextSuffix =
    contextStart >= 0 && prefix.slice(contextStart).every(isBuiltinContext)
      ? prefix.slice(contextStart)
      : [];
  const instructionPrefix = contextSuffix.length > 0 ? prefix.slice(0, contextStart) : prefix;
  const staticParts: string[] = [];
  const semiParts: string[] = [];
  for (const m of instructionPrefix) {
    if (m.content.trim() === "") continue;
    if (semiParts.length > 0 || SEMI_STATIC_SYSTEM_PREFIX.test(m.content)) {
      semiParts.push(m.content);
    } else {
      staticParts.push(m.content);
    }
  }
  return {
    staticSystem: staticParts.join("\n\n"),
    semiStaticSystem: semiParts.join("\n\n"),
    // 遇到后继 system 屏障而留下的内置资料，无论标题或空白均不能纳入静态缓存。
    canCacheSystem: semiParts.length === 0 && !instructionPrefix.some(isBuiltinContext),
    conversation: [
      ...contextSuffix.map((message) => ({ ...message, role: "user" as const })),
      ...messages.slice(prefixLength),
    ],
  };
}

type GeminiPart =
  | { readonly text: string }
  | { readonly inlineData: { readonly mimeType: string; readonly data: string } };

/**
 * 与酒馆的 Google 适配一致：前置 system 单独传入，历史 system 原位转 user，assistant 转 model。
 * 原生 contents 无 system 角色；此转换保留文本与深度顺序，不保留历史 system 的协议级优先级。
 * 使用显式 cachedContent 时省略已缓存的 systemInstruction。
 */
export function geminiBody(
  profile: Profile,
  request: LlmRequest,
  cachedContent?: string,
  includeNativeSchema = true,
) {
  const issue = profileSamplingIssue(profile);
  if (issue) throw new UpstreamError(issue);
  const messageRequest = (() => {
    if (includeNativeSchema) return request;
    const { responseFormat: _responseFormat, ...withoutResponseFormat } = request;
    return withoutResponseFormat;
  })();
  const { staticSystem, semiStaticSystem, canCacheSystem, conversation } =
    splitGeminiMessages(messageRequest);
  const fullSystem = [staticSystem, semiStaticSystem].filter(Boolean).join("\n\n");
  // 未获 contextSource 授权的半静态 system 保持原角色；缓存只替代完整指令前缀。
  const effectiveCachedContent = canCacheSystem ? cachedContent : undefined;
  const contents: { role: "user" | "model"; parts: GeminiPart[] }[] = [];
  for (const m of conversation) {
    if (m.role === "system" && m.content.trim() === "") continue;
    const parts: GeminiPart[] = [];
    if (m.role === "user" && m.images?.length) {
      for (const img of m.images) {
        parts.push({ inlineData: { mimeType: img.mimeType, data: img.data } });
      }
    }
    if (m.content || parts.length === 0) {
      parts.push({ text: m.content });
    }
    const role = m.role === "assistant" ? "model" : "user";
    const last = contents[contents.length - 1];
    if (last?.role === role) {
      const tail = last.parts[last.parts.length - 1];
      const first = parts[0];
      if (tail && "text" in tail && first && "text" in first) {
        last.parts[last.parts.length - 1] = { text: `${tail.text}\n\n${first.text}` };
        last.parts.push(...parts.slice(1));
      } else {
        last.parts.push(...parts);
      }
    } else {
      contents.push({ role, parts });
    }
  }
  if (contents.length === 0) throw new UpstreamError("Gemini 请求里没有对话内容");
  const maxOutputTokens = request.maxOutputTokens ?? profile.maxOutputTokens;
  const temperature = request.temperature ?? profile.temperature;
  const topP = request.topP ?? profile.topP;
  const isGemini25 = /^(?:models\/)?gemini-2\.5(?:-|$)/i.test(profile.model);
  const isGemini3Plus = /^(?:models\/)?gemini-(?:3(?:\.\d+)?|4(?:\.\d+)?)(?:-|$)/i.test(
    profile.model,
  );
  const isGeminiFlash = /flash/i.test(profile.model);
  const effectiveThinking =
    (isGemini3Plus ? request.reasoningEffort : undefined) ?? profile.thinkingLevel;
  const thinkingConfig = (() => {
    // Gemini 2.5：Flash/Flash-Lite 支持 thinkingBudget: 0 关闭思考；Pro 型号最低只允许 128（传 0 会 400）。
    if (isGemini25) {
      if (
        profile.thinkingLevel === "off" ||
        (profile.thinkingLevel === undefined && request.reasoningEffort === "minimal")
      ) {
        return { thinkingBudget: isGeminiFlash ? 0 : 128, includeThoughts: false };
      }
      if (profile.thinkingLevel === "minimal") {
        return { thinkingBudget: isGeminiFlash ? 256 : 128, includeThoughts: false };
      }
      return profile.thinkingLevel !== undefined
        ? { thinkingLevel: profile.thinkingLevel, includeThoughts: false }
        : undefined;
    }
    if (effectiveThinking === undefined) return undefined;
    if (effectiveThinking === "off" || effectiveThinking === "minimal") {
      // Gemini 3/4 Flash 原生支持 minimal；Pro 等非 Flash 型号保守回落至 low
      return {
        thinkingLevel: isGeminiFlash ? "minimal" : "low",
        includeThoughts: false,
      };
    }
    return { thinkingLevel: effectiveThinking, includeThoughts: false };
  })();
  const nativeSchema =
    includeNativeSchema && hasNativeGeminiSchema(request)
      ? geminiSchemaOf(request.responseFormat)
      : undefined;
  const modernSchema = usesGeminiJsonSchema(profile);
  const responseSchema =
    nativeSchema && !modernSchema ? sanitizeGeminiSchema(nativeSchema) : undefined;
  const responseJsonSchema =
    nativeSchema && modernSchema ? geminiJsonSchema(nativeSchema) : undefined;
  // 仅当用户显式设置 thinkingLevel 时发送 thinkingConfig（includeThoughts 默认即 false），
  // 避免向不支持 thinkingConfig 的旧 Gemini 型号强行发送该字段导致 400。
  return {
    contents,
    ...(effectiveCachedContent
      ? { cachedContent: effectiveCachedContent }
      : fullSystem !== ""
        ? { systemInstruction: { parts: [{ text: fullSystem }] } }
        : {}),
    generationConfig: {
      candidateCount: 1,
      ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
      ...(temperature !== undefined ? { temperature } : {}),
      // topK 需要先确认模型元数据支持，不能无条件发送。
      ...(topP !== undefined ? { topP } : {}),
      ...(profile.frequencyPenalty !== undefined
        ? { frequencyPenalty: profile.frequencyPenalty }
        : {}),
      ...(profile.presencePenalty !== undefined
        ? { presencePenalty: profile.presencePenalty }
        : {}),
      ...(profile.seed !== undefined ? { seed: profile.seed } : {}),
      ...(request.responseFormat?.type === "json" ? { responseMimeType: "application/json" } : {}),
      ...(responseSchema ? { responseSchema } : {}),
      ...(responseJsonSchema ? { responseJsonSchema } : {}),
      ...(thinkingConfig !== undefined ? { thinkingConfig } : {}),
    },
    // 沿用配置含义：off/未设置不传，遵循上游默认；blockNone 显式传阈值。
    // 被拦截时报告 blocked，不重试修改安全设置。
    ...(profile.safety === "blockNone"
      ? {
          safetySettings: [
            ...SAFETY_CATEGORIES.map((category) => ({
              category,
              threshold: "BLOCK_NONE",
            })),
            ...(profile.type === "vertex"
              ? VERTEX_SAFETY_CATEGORIES.map((category) => ({
                  category,
                  threshold: "OFF",
                }))
              : []),
          ],
        }
      : {}),
  };
}

const blockedMessage = "Gemini 拦截了这段内容，请修改输入后重试";

/** 同协议端点的传输钩子；Vertex 用它换地址构造、请求头认证与显式缓存端点 */
export interface GeminiTransport {
  urlFor?: ((profile: Profile, apiKey: string) => string) | undefined;
  headersFor?:
    | ((
        profile: Profile,
        apiKey: string,
        signal?: AbortSignal,
      ) => Record<string, string> | Promise<Record<string, string>>)
    | undefined;
  cacheEndpointFor?:
    | ((profile: Profile, apiKey: string) => GeminiCacheEndpoint | undefined)
    | undefined;
}

export function geminiClient(
  profile: Profile,
  apiKey: string,
  transport?: GeminiTransport,
): LlmClient {
  const urlFor = transport?.urlFor ?? ((p: Profile) => geminiStreamUrl(p));
  const headersFor =
    transport?.headersFor ?? ((_p: Profile, key: string) => ({ "x-goog-api-key": key }));
  const cacheEndpointFor =
    transport?.cacheEndpointFor ?? ((p: Profile) => geminiCacheEndpoint(p, DEFAULT_BASE));
  const provider = `方案「${profile.name}」`;
  return {
    async *stream(request: LlmRequest, signalLike?: AbortSignalLike): AsyncGenerator<LlmEvent> {
      const signal = toAbortSignal(signalLike);
      if (signal?.aborted) throw new AbortedError();
      const issue = profileSamplingIssue(profile);
      if (issue) throw new UpstreamError(issue);
      // 缓存只包含实际发送的 system 前缀，历史注入仍随 contents 发送。
      const { staticSystem, canCacheSystem } = splitGeminiMessages(request);
      const headers = await headersFor(profile, apiKey, signal ?? undefined);
      // 未标记的半静态指令保留完整 systemInstruction；内置只读上下文已按明确来源留在 contents。
      const cachedContent = canCacheSystem
        ? await resolveGeminiCachedContent(
            profile,
            cacheEndpointFor(profile, apiKey),
            headers,
            staticSystem,
            signal ?? undefined,
          )
        : undefined;
      let res = await post(
        provider,
        urlFor(profile, apiKey),
        headers,
        geminiBody(profile, request, cachedContent),
        signal,
      );
      markLlmConnected(signal);
      if (!res.ok) {
        let detail = await errorDetail(res);
        if (signal?.aborted) throw new AbortedError();
        // 安全错误优先于缓存失效；即使文案提及 cachedContent 也不能重发。
        if (isGeminiBlockedError(detail)) {
          yield { type: "blocked", reason: blockedMessage };
          return;
        }
        if (cachedContent && isMissingCachedContent(res.status, detail.message)) {
          invalidateGeminiCachedContent(cachedContent);
          res = await post(
            provider,
            urlFor(profile, apiKey),
            headers,
            geminiBody(profile, request),
            signal,
          );
          if (!res.ok) {
            detail = await errorDetail(res);
            if (signal?.aborted) throw new AbortedError();
          }
        }
        // Google can reject a complex responseJsonSchema/responseSchema with
        // "too many states for serving". Retry once without the native schema;
        // the JSON MIME type, prompt fallback, and local Zod validation remain
        // active, while unrelated 400s keep their original error behavior.
        if (
          !res.ok &&
          res.status === 400 &&
          hasNativeGeminiSchema(request) &&
          isSchemaStateLimitError(detail.message)
        ) {
          res = await post(
            provider,
            urlFor(profile, apiKey),
            headers,
            geminiBody(profile, request, undefined, false),
            signal,
          );
          if (!res.ok) {
            detail = await errorDetail(res);
            if (signal?.aborted) throw new AbortedError();
          }
        }
        if (!res.ok) {
          if (isGeminiBlockedError(detail)) {
            yield { type: "blocked", reason: blockedMessage };
            return;
          }
          throw statusError(provider, res.status, detail.message);
        }
      }
      if (!res.body) throw new UpstreamError(`${provider} 没有返回内容`, res.status, true);
      const contentType = res.headers.get("content-type")?.toLowerCase() ?? "";
      if (!contentType.includes("text/event-stream")) {
        await res.body.cancel().catch(() => {});
        throw new UpstreamError(`${provider} 没有返回流式数据，请检查 baseUrl`, res.status);
      }

      let finishReason = "";
      let upstreamFinishReason: string | undefined;
      let sawSentinel = false;
      let visible = false;
      let hasThought = false;
      let tokens: z.infer<typeof ChunkSchema>["usageMetadata"];
      for await (const event of readSse(provider, res.body, signal)) {
        if (event.data === "[DONE]") {
          sawSentinel = true;
          break;
        }
        let raw: unknown;
        try {
          raw = JSON.parse(event.data);
        } catch {
          throw new UpstreamError(`${provider} 返回了看不懂的数据`, undefined, true);
        }
        const parsed = ChunkSchema.safeParse(raw);
        if (!parsed.success) {
          throw new UpstreamError(`${provider} 返回的数据格式不对`, undefined, true);
        }
        const chunk = parsed.data;
        if (chunk.error) {
          if (isGeminiBlockedError(chunk.error)) {
            yield { type: "blocked", reason: blockedMessage };
            return;
          }
          const code = chunk.error.code;
          if (code !== undefined && code >= 400 && code <= 599) {
            throw statusError(provider, code, chunk.error.message ?? "");
          }
          throw new UpstreamError(
            `${provider} 生成到一半出错：${chunk.error.message ?? chunk.error.status ?? "未知错误"}`,
            undefined,
            true,
          );
        }
        const blocked = chunk.promptFeedback?.blockReason;
        if (blocked && blocked !== "BLOCK_REASON_UNSPECIFIED") {
          yield { type: "blocked", reason: blockedMessage };
          return;
        }
        // 用量是到目前为止的累计值：后面的块覆盖前面的，不相加
        if (chunk.usageMetadata) tokens = { ...tokens, ...chunk.usageMetadata };
        const candidate = chunk.candidates?.find((c) => (c.index ?? 0) === 0);
        if (!candidate) continue;
        const reason = candidate.finishReason;
        if (reason && reason.trim() !== "") upstreamFinishReason = reason;
        if (
          (reason && GEMINI_BLOCK_REASONS.has(reason)) ||
          candidate.safetyRatings?.some((r) => r.blocked)
        ) {
          yield { type: "blocked", reason: blockedMessage };
          return;
        }
        // 先放出这一块的正文与思考，再看结束原因：截断时已写出的字留在界面上，但这一轮仍按出错处理
        for (const part of candidate.content?.parts ?? []) {
          if (!part.text) continue;
          if (part.thought === true) {
            if (part.text.trim() !== "") hasThought = true;
            yield { type: "thought", text: part.text };
            continue;
          }
          if (part.text.trim() !== "") visible = true;
          yield { type: "text", text: part.text };
        }
        if (reason === "MAX_TOKENS") {
          finishReason = "max_tokens";
        }
        if (reason === "CONTINUATION") {
          finishReason = "continuation";
        }
        if (
          reason &&
          reason !== "FINISH_REASON_UNSPECIFIED" &&
          reason !== "STOP" &&
          reason !== "MAX_TOKENS" &&
          reason !== "CONTINUATION"
        ) {
          throw new UpstreamError(`${provider} 异常结束（${reason}），这次回复不算数`);
        }
        if (reason === "STOP") finishReason = reason;
      }
      if (signal?.aborted) throw new AbortedError();
      const cachedInputTokens = tokens?.cachedContentTokenCount;
      const usage: LlmUsage | undefined = tokens
        ? {
            inputTokens: tokens.promptTokenCount ?? 0,
            // 思考 token 按输出计费，一起算进输出
            outputTokens: (tokens.candidatesTokenCount ?? 0) + (tokens.thoughtsTokenCount ?? 0),
            ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
          }
        : undefined;
      if (!visible) {
        throw new EmptyReplyError(provider, {
          finishReason,
          maxOutputTokens: request.maxOutputTokens ?? profile.maxOutputTokens,
          usage,
          hasThought,
          thinkingTokens: tokens?.thoughtsTokenCount,
        });
      }
      yield {
        type: "done",
        finishReason: finishReason || "incomplete",
        ...(upstreamFinishReason !== undefined ? { upstreamFinishReason } : {}),
        termination:
          upstreamFinishReason !== undefined ? "provider" : sawSentinel ? "sentinel" : "eof",
        ...(usage ? { usage } : {}),
      };
    },
  };
}
