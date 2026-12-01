import type { Patch } from "immer";
import type {
  AbortSignalLike,
  Embedder,
  LlmClient,
  LlmMessage,
  LlmUsage,
  Reranker,
  Rng,
} from "../../kernel/ports";
import type { Command } from "../../kernel/system";
import type { DeferredWorldTasks } from "../../kernel/turnlog";
import type { WorldState } from "../../kernel/world";
import type { GenerationStep, GenerationStepDelta } from "../../schemas/generation";
import type { TurnStage } from "../../schemas/turn";
import type { Choice } from "../block";
import type { BudgetTrace } from "../budget";
import type { TurnCheckpoint } from "../checkpoint";
import type { LoreSource, LoreTrace } from "../lore";
import type { TavernPreset } from "../preset";
import type { Expansion } from "../retrieve";
import type { BigSpend, Memory } from "../stages";
import type { ActiveWorldbook } from "../worldbook";

export interface Dropped {
  /** 出问题的位置，例如 changes[2]、ruling、choices[1]、抽取 */
  readonly where: string;
  readonly raw: unknown;
  readonly reason: string;
  /** format：格式不合格且有限修复未能解决；verify：历史字段；rules：业务校验没通过 */
  readonly stage: "format" | "verify" | "rules";
}

/** 同一句提示一轮只记一次 */
export function noteOnce(notes: string[], note: string): void {
  if (!notes.includes(note)) notes.push(note);
}

/** 关键条目：被拒、被丢或规则拦截时，这一轮正文标为未定稿 */
export const KEY_ITEMS: Readonly<Record<string, string>> = {
  combat: "战斗后果",
  hack: "快速破解",
  deckLoad: "程序芯片插拔",
  breach: "入侵协议",
  dive: "潜网行动",
  npcHack: "快速破解",
  damage: "伤害",
  healthCondition: "生命状态",
  "health.limb": "断肢",
  "health.die": "死亡",
  trauma: "创伤小组服务",
  npcDeath: "人物死亡",
  money: "欧元",
  trade: "买卖",
  gunsmith: "枪匠改装",
  cyberware: "义体交易",
  "cyberware.service": "义体服务",
  "cyberware.part": "义体实物",
  "cyberware.supply": "诊所供货",
  "cyberware.clinic": "诊所经营",
  shopOrder: "商店订货",
  shopBusiness: "商店经营",
  "logistics.route": "供货路况",
  vehicle: "车辆变更",
  itemPlace: "物品留置",
  home: "住所变更",
  "commerce.offer": "交易报价",
  "commerce.withdraw": "报价撤回",
  loot: "零钱",
  item: "物品",
  jobEnd: "委托结局",
  jobPayment: "委托到账",
  "phone.receive": "收到的消息",
  "phone.reply": "回复的消息",
};

/** 正文和账目对不上的原因；没有关键条目出问题时为 undefined */
export function unsettledReason(dropped: readonly Dropped[]): string | undefined {
  for (const d of dropped) {
    if (d.where === "抽取") return "这一轮的记账没完整抽出来，正文尚未定稿";
    if (d.stage === "format" && /^(changes|messages)\[/.test(d.where))
      return `本轮事实尚未完整记账：${d.reason}`;
    const raw = d.raw;
    if (typeof raw !== "object" || raw === null) continue;
    const type = (raw as { type?: unknown }).type;
    if (typeof type !== "string") continue;
    const label = type === "world" && "location" in raw ? "移动" : KEY_ITEMS[type];
    if (label) return `${label}没有记上：${d.reason}`;
  }
  return undefined;
}

export interface NarratorTurn {
  /** 本轮各阶段的实际输入、输出与结果，仅供回看诊断，不进入世界事实或模型历史。 */
  readonly generationSteps: readonly GenerationStep[];
  /** 正文 */
  readonly text: string;
  /** 本轮思维链（模型原生推理流或思考标签剥离所得），供前端默认折叠展示 */
  readonly thought?: string | undefined;
  readonly read: string | undefined;
  readonly choices: readonly Choice[];
  /** 自由行动不产生检定；投影维持现有界面形状 */
  readonly check: undefined;
  /** 自由行动不产生掷骰 */
  readonly rolled: undefined;
  /** 自由行动不产生属性门槛 */
  readonly gate: undefined;
  /** 生效的指令，按结算顺序 */
  readonly commands: readonly Command[];
  readonly dropped: readonly Dropped[];
  /** 未定稿：关键条目没记上时的原因；正文照常显示，但不进旧记忆 */
  readonly unsettled: string | undefined;
  /** 正文/整份记账尚未完整返回的零结算草稿，只能重新生成，不能按已结算账目改写。 */
  readonly draft?: true;
  /** 抽取考虑过但没抽的，和原因 */
  readonly considered: readonly string[];
  /** 判断给出物理与社会因果裁决时留档的摘要，只供剧透视图 */
  readonly ruling: string | undefined;
  /** ⑥ 场外推演跑了时：发出的用户消息和原始回复，只供剧透视图 */
  readonly offscreen: { readonly prompt: string; readonly reply: string } | undefined;
  /** ⑥ 收了场却没推演时的原因，只供剧透视图 */
  readonly offscreenSkip: string | undefined;
  /** ⑦ 场景摘要跑了时：发出的用户消息和原始回复，只供剧透视图 */
  readonly summary: { readonly prompt: string; readonly reply: string } | undefined;
  readonly background?: DeferredWorldTasks;
  readonly notes: readonly string[];
  /** 历史提醒字段，只供剧透视图 */
  readonly flags: readonly string[];
  readonly world: WorldState;
  readonly patches: readonly Patch[];
  readonly modules: readonly string[];
  readonly pin: boolean;
  /** 生死瞬间：下一轮可以开斯安威斯坦 */
  readonly clutch: boolean;
  /** 这一轮发生在第几个场景 */
  readonly scene: number;
  /** 场景标题卡的一行；还没有地点时为 undefined */
  readonly title: string | undefined;
  /** @deprecated 特写弹窗已退役，恒为 undefined */
  readonly closeup: undefined;
  /** 判断认为这次是场外提问：不改状态，也不顶掉上一轮的选项 */
  readonly ooc: boolean;
  /** 叙事模型的用量（写正文） */
  readonly usage: LlmUsage | undefined;
  /** 辅助模型的用量（判断、抽取、场外推演和场景摘要） */
  readonly auxUsage: LlmUsage;
  /** 修格式用的辅助模型调用次数和用量 */
  readonly repairs: number;
  readonly repairUsage: LlmUsage;
  /** 写正文时发给叙事模型的消息，上下文查看器和测评用 */
  readonly messages: readonly LlmMessage[];
  /** 写正文之前代码定下的事，记进回合日志，上下文查看器重建写正文那一步用 */
  readonly decided: readonly string[];
  /** 判断调出的旧记忆 */
  readonly recalled: readonly Memory[];
  /** 扩展层按分数补进来的旧记忆（不含判断调的） */
  readonly expanded: readonly Memory[];
  /** 扩展层为什么检索、前几名的分数和退回原因；没检索时为 undefined，只供剧透视图 */
  readonly retrieval: Expansion | undefined;
  /** 设定库：检索词、挑中的原作资料和分数；没接文本库或没查时为 undefined，只供剧透视图 */
  readonly lore: LoreTrace | undefined;
  /** 上下文预算：窗口、各部分占用和额度、原文带了几轮、裁了什么；只供剧透视图 */
  readonly budget: BudgetTrace;
}

export type NarratorResult =
  | { readonly kind: "done"; readonly turn: NarratorTurn }
  | { readonly kind: "blocked"; readonly reason: string }
  /** 提交前确认：这一轮要一次花掉一大笔钱，先问玩家；什么都没写，取消不算一轮 */
  | ({ readonly kind: "confirmSpend" } & BigSpend);

export interface TurnStageInfo {
  readonly stage: TurnStage;
  readonly label: string;
  readonly detail?: string;
}

export interface NarratorDeps {
  /** 服务端曾展示且玩家确认的具体报价；单独的 spendOk 不能授权不同交易。 */
  readonly approvedSpend?: string | undefined;
  readonly llm: LlmClient;
  /** 可选向量嵌入客户端：用于旧记忆语义检索，未配置或失败时自动退化为规则检索 */
  readonly embedder?: Embedder | undefined;
  /** 可选语义重排客户端：对粗排前 20 条候选做精排，可与向量模型共用或单独使用 */
  readonly reranker?: Reranker | undefined;
  readonly rng: Rng;
  /** 静态数据表（content 包） */
  readonly data?: Readonly<Record<string, unknown>>;
  /** 这个存档的开场设定（内容包），故事还没开始时给模型 */
  readonly opening?: string | undefined;
  /** 开场的游戏时间；按它算原剧时间线走到第几天 */
  readonly startTime?: number | undefined;
  readonly signal?: AbortSignalLike;
  /** 每收到一段可以显示的正文就调用 */
  readonly onText?: (text: string) => void;
  /** 每收到一段思维链（模型原生思考或思考标签内文本）就调用 */
  readonly onThought?: (text: string) => void;
  /** 每次进入主要生成阶段或模型调用前通知，让界面展示实时进度 */
  readonly onStage?: (stage: TurnStageInfo) => void;
  /** 一次阶段开始或结束时发送完整快照；增量文字通过独立回调发送。 */
  readonly onGenerationStep?: (step: GenerationStep) => void;
  readonly onGenerationDelta?: (delta: GenerationStepDelta) => void;
  /** 判断或前端触发了斯安威斯坦时，在正文流式输出前通知前端激活超频特效 */
  readonly onBoost?: (boost: { readonly id: string; readonly name: string }) => void;
  /** 场外推演隔几场跑一次；null 是关掉，没写按默认 3 场 */
  readonly offscreen?: number | null | undefined;
  /** 路上偶遇的频率倍数；0 是关掉，没写按 1 */
  readonly encounters?: number | undefined;
  /** 设定库：本机官方文本库的只读检索；没有文本库时不接，这一步自动关掉 */
  readonly lore?: LoreSource | undefined;
  /** 叙事模型方案的上下文窗口（token）；按它分上下文预算，没给按 32K */
  readonly contextWindow?: number | undefined;
  /** 正文连接本身的输出上限；预设不能把它扩大到窗口预算之外。 */
  readonly maxOutputTokens?: number | undefined;
  /** 辅助连接的实际窗口和输出上限，场外批次按该连接单独预算。 */
  readonly auxContextWindow?: number | undefined;
  readonly auxMaxOutputTokens?: number | undefined;
  /**
   * 玩家导入并启用的酒馆预设（用户定的）：只给写正文那一步，条目叠在本作提示词前面、本作规则在后，
   * 采样参数和正则也只用在这一步；判断、抽取、核对、修复、场外推演、摘要都不套
   */
  readonly preset?: TavernPreset | undefined;
  /**
   * 玩家导入并启用的酒馆世界书（可同时启用多本）：只在写正文那一步生效；
   * 蓝灯常驻进静态 system 缓存层，绿灯关键词命中进 user 槽位，@D 深度条目先于酒馆预设叠加，不干扰预设破甲位置
   */
  readonly worldbooks?: readonly ActiveWorldbook[] | undefined;
  /** 预设宏里 {{user}} 换成什么：玩家角色名 */
  readonly userName?: string | undefined;
  /** 可选阶段断点：跳过已完成的大模型调用，从断点继续 */
  readonly checkpoint?: TurnCheckpoint | undefined;
  /** 每走完一次核心阶段即回调保存断点 */
  readonly onCheckpoint?: ((checkpoint: TurnCheckpoint) => Promise<void> | void) | undefined;
  readonly saveId?: string | undefined;
  readonly baseVersion?: number | undefined;
  /** 是否跳过同步场外推演（由调用方在落盘后走后台异步队列执行，避免阻塞回合提交） */
  readonly deferOffscreen?: boolean | undefined;
}

export class NarratorEmptyReplyError extends Error {
  override name = "NarratorEmptyReplyError";
}

export class NarratorAbortedError extends Error {
  override name = "NarratorAbortedError";
}

export class NarratorIncompleteReplyError extends Error {
  override name = "NarratorIncompleteReplyError";
  readonly retryable = true;
}

/** 必需格式修复中的真实上游拦截，保留分类与原因，不覆盖为普通格式失败。 */
export class NarratorBlockedError extends Error {
  override name = "NarratorBlockedError";
}

export const ZERO_USAGE: LlmUsage = { inputTokens: 0, outputTokens: 0 };

export const addUsage = (a: LlmUsage, b: LlmUsage | undefined): LlmUsage => {
  if (!b) return a;
  const cached = (a.cachedInputTokens ?? 0) + (b.cachedInputTokens ?? 0);
  const write = (a.cacheWriteTokens ?? 0) + (b.cacheWriteTokens ?? 0);
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    ...(a.cachedInputTokens !== undefined || b.cachedInputTokens !== undefined
      ? { cachedInputTokens: cached }
      : {}),
    ...(a.cacheWriteTokens !== undefined || b.cacheWriteTokens !== undefined
      ? { cacheWriteTokens: write }
      : {}),
  };
};

export type Reply =
  | {
      readonly text: string;
      readonly usage: LlmUsage | undefined;
      readonly generationStepId: string;
    }
  | { readonly blocked: string; readonly generationStepId: string };

/** 一条等核对的提议：抽取的 changes 或 messages，格式已经校验过 */
export interface Proposal {
  readonly where: string;
  readonly kind: "change" | "message";
  value: Record<string, unknown>;
  readonly parse: (value: unknown) => Command | undefined;
}
