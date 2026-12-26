import type { Snapshot } from "./world";

/** 骰子来源；后端用加密随机数实现，测试和测评可以固定结果 */
export interface Rng {
  /** 返回 1 到 sides 之间的整数 */
  roll(sides: number): number;
}

export interface Clock {
  now(): Date;
}

/** 存档读写；后端用 data/ 目录实现 */
export interface Storage {
  readLog(saveId: string): Promise<string>;
  appendLog(saveId: string, line: string): Promise<void>;
  readSnapshots(saveId: string): Promise<readonly Snapshot[]>;
  writeSnapshot(saveId: string, snapshot: Snapshot): Promise<void>;
}

/** core 不依赖 DOM 和 Node，这里只描述用到的部分，标准的 AbortSignal 可以直接传入 */
export interface AbortSignalLike {
  readonly aborted: boolean;
  addEventListener(type: "abort", listener: () => void): void;
}

export interface LlmMessageImage {
  readonly mimeType: "image/png" | "image/jpeg" | "image/webp";
  /** 纯 base64 字符串（不含 data:... 前缀） */
  readonly data: string;
}

export interface LlmMessage {
  readonly role: "system" | "user" | "assistant";
  readonly content: string;
  /**
   * 代码生成的只读前情/近期事实，不是预设指令。原生适配器可在保持原次序与全文的前提下
   * 将它作为对话上下文发送；未标记的 system（包括用户预设/世界书）不获得此转换权限。
   */
  readonly contextSource?: "builtin-recap" | "builtin-recent";
  /**
   * 内置格式说明的完整替代文本，仅在供应商未发送原生 JSON schema 时原位采用。
   * 不增加消息或改变 role/顺序；用户预设与世界书条目不设置此内部字段。
   */
  readonly schemaFallbackContent?: string;
  /** 可选多模态图片附件（仅用于支持视觉输入的 user 消息） */
  readonly images?: readonly LlmMessageImage[];
}

export interface LlmResponseFormat {
  readonly type: "json";
  readonly name?: string;
  /** 严格封闭格式（全字段必填+nullable），供 OpenAI json_schema strict:true 等端点 */
  readonly schema?: Record<string, unknown>;
  /** 原生稀疏格式（保留可选字段，无需输出大量 null），供 Gemini/Vertex/Anthropic 等原生支持可选字段的端点 */
  readonly sparseSchema?: Record<string, unknown>;
}

/** Per-request reasoning hint for providers/models with a documented effort control. */
export type LlmReasoningEffort = "minimal" | "low" | "medium" | "high";

export interface LlmRequest {
  /** narrator 用叙事模型，aux 用辅助模型 */
  readonly purpose: "narrator" | "aux";
  readonly messages: readonly LlmMessage[];
  readonly maxOutputTokens?: number;
  /** Optional request-level override; unsupported provider/model combinations ignore it. */
  readonly reasoningEffort?: LlmReasoningEffort;
  readonly temperature?: number;
  /** 酒馆预设带来的采样参数（只给叙事模型）；服务商不支持的由各家适配层忽略 */
  readonly topP?: number;
  readonly topK?: number;
  /** 开启服务商原生结构化 JSON 输出（纯文本流式叙事不传） */
  readonly responseFormat?: LlmResponseFormat;
  /** 可选提示缓存路由键（如存档 id + 阶段），供支持 prompt_cache_key 的服务商稳定命中同一缓存桶 */
  readonly cacheKey?: string;
}

export interface LlmUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** 已报告的缓存命中输入 token 数；0 表示明确未命中，undefined 表示未知。 */
  readonly cachedInputTokens?: number | undefined;
  /** 已报告的缓存写入输入 token 数；0 与未报告分别保留。 */
  readonly cacheWriteTokens?: number | undefined;
}

export type LlmEvent =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "thought"; readonly text: string }
  | { readonly type: "blocked"; readonly reason: string }
  | {
      readonly type: "done";
      readonly finishReason: string;
      /** 实际收到的上游结束原因；缺失时不以本地合成值冒充。 */
      readonly upstreamFinishReason?: string;
      /** provider 表示上游给出原因；否则区分仅收到结束哨兵与直接 EOF。 */
      readonly termination?: "provider" | "sentinel" | "eof";
      readonly usage?: LlmUsage;
      /** 异常用量只影响统计，不应阻止有效正文保存。 */
      readonly usageWarning?: string;
    };

export interface LlmClient {
  stream(request: LlmRequest, signal?: AbortSignalLike): AsyncIterable<LlmEvent>;
}

export type EmbedTask = "query" | "document";

export interface EmbedOptions {
  readonly signal?: AbortSignalLike | undefined;
  /** 区分查询与文档，供支持 taskType 的向量接口优化语义检索，并让缓存层只持久化文档向量 */
  readonly task?: EmbedTask | undefined;
}

/** 可选向量嵌入客户端：用于旧记忆语义检索，未配置或失败时自动退化为规则检索 */
export interface Embedder {
  embed(
    texts: readonly string[],
    signalOrOptions?: AbortSignalLike | EmbedOptions,
  ): Promise<readonly (readonly number[])[]>;
}

export interface RerankOptions {
  readonly topN?: number | undefined;
  readonly signal?: AbortSignalLike | undefined;
}

export interface RerankResult {
  readonly index: number;
  readonly score: number;
}

/** 可选语义重排客户端（如 Qwen3-Reranker / BGE-Reranker）：对粗排候选做深度相关性精排 */
export interface Reranker {
  rerank(
    query: string,
    documents: readonly string[],
    options?: RerankOptions,
  ): Promise<readonly RerankResult[]>;
}
