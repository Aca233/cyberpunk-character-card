import {
  DEFAULT_LOADOUT,
  DEFAULT_OPENING,
  type OpeningContext,
  openingPremise,
  openings,
  RADAR_ANCHORS,
} from "@cp/content";
import {
  type ActionRecord,
  type ActionRequest,
  applyManualWorldPatch,
  applyPlayerAction,
  applyRecordPatches,
  boardStart,
  buildExtractPrompt,
  buildImageSceneContext,
  buildLedger,
  buildNarratorPrompt,
  type Clock,
  characterRules,
  checkpointSummaryOf,
  cityRules,
  collectPresentedContentMedia,
  commerceRules,
  contextBudget,
  type Embedder,
  effectiveTurns,
  estimateTokens,
  extractThoughtFromText,
  type GenerationStep,
  HISTORY_TURNS,
  historyMaxFor,
  historyStrideFor,
  historyTurns,
  LEDGER_TURNS,
  type LlmMessage,
  type LogRecord,
  loadoutText,
  logVersion,
  memoryDocument,
  memoryPool,
  memoryRules,
  NarratorAbortedError,
  NarratorBlockedError,
  NarratorContextError,
  NarratorEmptyReplyError,
  NarratorIncompleteReplyError,
  type NarratorPlan,
  NarratorStageError,
  type NarratorTurn,
  NPC_OVERRIDES_MAX,
  newGameWorld,
  npcRules,
  OFFSCREEN_PACE_SCENES,
  OFFSCREEN_SYSTEM,
  type OffscreenPace,
  type PhoneChatRequest,
  type PlayerView,
  phoneRules,
  pickLoadouts,
  pickSnapshot,
  pickStartLocation,
  projectState,
  projectStoryPage,
  type Rng,
  replay,
  runNarratorTurn,
  runPhoneChat,
  type SaveMeta,
  SaveMetaSchema,
  type Snapshot,
  SUMMARY_SYSTEM,
  safehouseRules,
  sandevistanBlock,
  saveCharacter,
  sceneMemoryContext,
  sceneStartSeq,
  serializeRecord,
  stateOf,
  stripSpeechMarks,
  type TurnCheckpoint,
  type TurnCheckpointSummary,
  TurnInputSchema,
  type TurnRecord,
  type TurnRequest,
  type TurnStage,
  type TurnUsage,
  travelBlock,
  travelRules,
  turnInputKey,
  type VoidRecord,
  validatePhoneChatTarget,
  voidedSeqs,
  type WorldState,
  worldRules,
} from "@cp/core";
import { z } from "zod";
import {
  type BackgroundWorldStatus,
  backgroundVersionCompatible,
  pendingWorldFollowups,
  storyEnded,
  type WorldTrack,
} from "./background-world";
import type { BackgroundWorldEvents } from "./background-world-events";
import { BackgroundWorldWorker } from "./background-world-worker";
import type { CharacterStore } from "./characters";
import {
  TurnCheckpointCorruptError,
  type TurnCheckpointStore,
  TurnCheckpointValidationError,
} from "./checkpoints";
import type { ConfigService } from "./config";
import type { EmbeddingCacheStore } from "./embedding-cache";
import { GenerationTrace } from "./generation";
import type { ImageStore } from "./images";
import { KeyedMutex } from "./mutex";
import { PlayReader } from "./play-reader";
import {
  CheckpointConflictError,
  DuplicateRequestError,
  SaveIntegrityError,
  SaveMovedError,
  SaveNotFoundError,
  SaveOwnershipError,
  type SaveStorage,
} from "./ports";
import type { PresetStore } from "./presets";
import { AbortedError, UpstreamError } from "./providers/http";
import {
  frozenTextClient,
  type LlmRouter,
  resolveAuxiliary,
  type TextConnection,
} from "./providers/index";
import { randomHex } from "./random";
import { replacementPrefix } from "./replacement";
import { checkResumeConnection, localCheckpointReplay, turnConnections } from "./resume-connection";
import {
  canReplayCheckpoint,
  prepareSaveBundle,
  saveInitialWorld,
  saveRuntime,
  validateCurrentWorld,
  verifySnapshots,
} from "./save-migration";
import type { TurnHub, TurnRun } from "./turns";
import type { WorkshopStore } from "./workshop";
import { requiredPackIds, workshopRuntime } from "./workshop-content";
import type { WorldbookStore } from "./worldbooks";

/** 每追加这么多条记录写一次快照 */
export const SNAPSHOT_EVERY = 10;
export const DEFAULT_START = "2077-04-12 21:00";

export const CreateSaveSchema = z.strictObject({
  title: z.string().trim().min(1, "存档名不能为空").max(80, "存档名最多 80 字"),
  characterId: z.string().min(1),
  /** 开场时间，格式 YYYY-MM-DD HH:mm；没给时优先用所选剧本默认时间，再退回 DEFAULT_START */
  startTime: worldRules.GameTimeSchema.optional(),
  /** 所选剧本 / 开场 id；不传时默认 DEFAULT_OPENING（2077 自由沙盘） */
  opening: z.string().trim().min(1).max(80).optional(),
  /**
   * 开局地点：原作固定地点 id，或原作地标 ft:、服务点 poi:（用户定的，2026-10-30："可以选择地点开局"，"在地图上选择"）。
   * 不给时照旧用开场自带的丽姿酒吧；建档时按地图数据校验，对不上的拒收
   */
  startLocation: z.string().trim().min(1).max(80).optional(),
  /** 全局本地改写过的原作/世界 NPC 卡面（优先级低于角色卡自身专属覆写） */
  npcOverrides: z.array(npcRules.NpcCardSchema).max(NPC_OVERRIDES_MAX).optional(),
  /** 全局本地自建 NPC 卡面（开新档自动加入世界，不覆盖同 id 已有角色） */
  customNpcs: z.array(npcRules.NpcCardSchema).max(NPC_OVERRIDES_MAX).optional(),
});

/** 完整导出的文件格式：meta、整份回合日志和最新快照；含剧透，只用来备份和换电脑 */
export const SAVE_EXPORT_FORMAT = "cp2077-save";
export const SaveExportSchema = z.object({
  format: z.literal(SAVE_EXPORT_FORMAT),
  version: z.literal(3, { error: "存档版本不受支持，仅可导入版本 3，原始文件未更改" }),
  exportedAt: z.string().optional(),
  meta: z.unknown(),
  records: z.array(z.unknown()),
  snapshot: z.unknown().optional(),
  snapshots: z.array(z.unknown()).optional(),
  checkpoint: z.unknown().optional(),
  checkpointOmitted: z.literal("corrupt").optional(),
});

/** 改写沿用原回合的结算；它的结算前世界应追溯到最初被改写的回合。 */
function originalTurnSeq(record: TurnRecord, records: readonly LogRecord[]): number {
  let original = record;
  while (original.replaces !== undefined) {
    const previous = records[original.replaces];
    if (previous?.kind !== "turn" || previous.seq >= original.seq) {
      throw new Error(`第 ${original.seq} 轮的改写来源不合法`);
    }
    original = previous;
  }
  return original.seq;
}

function openingContextOf(world: WorldState, startTime: number): OpeningContext {
  const char = characterRules.CharacterStateSchema.safeParse(stateOf(world, "character"));
  const safehouse = safehouseRules.SafehouseStateSchema.safeParse(stateOf(world, "safehouse"));
  const npcs = npcRules.NpcStateSchema.safeParse(stateOf(world, "npc"));
  const acquaintances = npcs.success
    ? Object.values(npcs.data.npcs)
        .filter((n) => n.met)
        .slice(0, 6)
        .map((n) => {
          const relation = n.relation?.text ?? n.role;
          return { name: n.name, ...(relation ? { relation } : {}) };
        })
    : [];
  return {
    timeMinutes: startTime,
    ...(char.success && char.data.brief ? { origin: char.data.brief.split("\n")[0] } : {}),
    ...(safehouse.success && safehouse.data.homes.length > 0
      ? { homes: safehouse.data.homes.map((h) => h.name) }
      : {}),
    ...(acquaintances.length > 0 ? { acquaintances } : {}),
  };
}

const newSaveId = () => `s-${Date.now().toString(36)}-${randomHex(3)}`;

/** 路由直接把 body 按 status 返回 */
export interface Reply {
  readonly status: 200 | 201 | 202 | 400 | 404 | 409 | 502 | 503;
  readonly body: Record<string, unknown>;
}

export interface GameDeps {
  readonly saves: SaveStorage;
  readonly characters: CharacterStore;
  readonly config: ConfigService;
  readonly llm: LlmRouter;
  readonly hub: TurnHub;
  readonly clock: Clock;
  /** 初始细节与世界事件抽样，不结算玩家行动成败 */
  readonly rng: Rng;
  readonly log: (message: string) => void;
  /** 玩家导入的酒馆预设（用户定的）：每轮开始时读当前启用的那一份，只给写正文 */
  readonly presets?: PresetStore | undefined;
  /** 玩家导入的酒馆世界书（可同时启用多本）：每轮开始时读全部启用中的世界书，只给写正文 */
  readonly worldbooks?: WorldbookStore | undefined;
  /** 回合阶段断点存储：每步调用完成后落盘，防止报错重头再来 */
  readonly checkpoints?: TurnCheckpointStore | undefined;
  /** 本地持久化向量缓存：按存档缓存旧记忆文档向量 */
  readonly embeddingCache?: EmbeddingCacheStore | undefined;
  /** 本地图片绑定存储：删档时顺手清理该存档的图片绑定 */
  readonly images?: ImageStore | undefined;
  readonly workshop?: WorkshopStore | undefined;
  readonly backgroundEvents?: BackgroundWorldEvents | undefined;
}

interface Loaded {
  readonly meta: SaveMeta;
  readonly records: readonly LogRecord[];
  readonly world: WorldState;
}

class VersionMovedError extends Error {
  override name = "VersionMovedError";
}

class CheckpointWriteError extends Error {
  override name = "CheckpointWriteError";
  readonly code: "checkpoint_invalid" | "checkpoint_storage";

  constructor(cause: unknown) {
    const invalid = cause instanceof TurnCheckpointValidationError;
    const name = cause instanceof Error ? cause.name : "";
    const storageReason =
      name === "QuotaExceededError"
        ? "浏览器站点存储空间不足，阶段断点未能保存。"
        : name === "SecurityError" || name === "NotAllowedError"
          ? "浏览器拒绝了站点存储访问，阶段断点未能保存。"
          : name === "InvalidStateError"
            ? "浏览器存储连接已关闭或不可用，阶段断点未能保存。"
            : "阶段断点未能写入浏览器存储；请检查站点存储空间与访问权限。";
    super(
      invalid
        ? cause.message
        : `${storageReason}本轮尚未提交，已有存档未改动。最新生成结果尚未可靠保存，请勿刷新页面或清除站点数据。`,
      { cause },
    );
    this.code = invalid ? "checkpoint_invalid" : "checkpoint_storage";
  }
}

function addUsage(a: TurnUsage | undefined, b: TurnUsage): TurnUsage | undefined {
  if (
    !a &&
    b.inputTokens === 0 &&
    b.outputTokens === 0 &&
    b.cachedInputTokens === undefined &&
    b.cacheWriteTokens === undefined
  )
    return undefined;
  const cached = (a?.cachedInputTokens ?? 0) + (b.cachedInputTokens ?? 0);
  const write = (a?.cacheWriteTokens ?? 0) + (b.cacheWriteTokens ?? 0);
  return {
    inputTokens: (a?.inputTokens ?? 0) + b.inputTokens,
    outputTokens: (a?.outputTokens ?? 0) + b.outputTokens,
    ...(a?.cachedInputTokens !== undefined || b.cachedInputTokens !== undefined
      ? { cachedInputTokens: cached }
      : {}),
    ...(a?.cacheWriteTokens !== undefined || b.cacheWriteTokens !== undefined
      ? { cacheWriteTokens: write }
      : {}),
  };
}

/** 断点只保存已完成阶段的累计值，生成过程还保留失败尝试的实报。两者不可相加。 */
function reportedUsage(
  steps: readonly GenerationStep[],
  completed: TurnUsage | undefined,
): TurnUsage | undefined {
  const total = steps.reduce<TurnUsage | undefined>(
    (sum, step) => (step.usage ? addUsage(sum, step.usage) : sum),
    undefined,
  );
  // 过程详情是可选的，缺失时仍保留断点已有的阶段合计。
  if (!completed) return total;
  if (
    !total ||
    total.inputTokens < completed.inputTokens ||
    total.outputTokens < completed.outputTokens
  )
    return completed;
  return total;
}

/**
 * 存档和回合：同一存档的读写都排在一把锁里。
 * 行动的顺序是 校验 → 登记进行中 → 调叙事模型（锁外） → 加锁追加回合日志；
 * 主动停止、无正文的失败或拦截不写回合；正文中断或整份抽取失败时保存零结算草稿。
 * 重试由 requestId 和版本核对防止重复写入。
 */
export class GameService {
  private readonly locks = new KeyedMutex();
  private readonly phoneRequests = new Map<string, Promise<Reply>>();
  private readonly generationTraces = new Map<string, GenerationTrace>();
  /** 后台异步向量预热的取消句柄：新一轮提交时立即中止，避免争抢资源或阻塞 */
  private readonly prewarmControllers = new Map<string, AbortController>();
  private readonly reader: PlayReader;
  private readonly stateViews = new WeakMap<Loaded, PlayerView>();
  private readonly backgroundWorker: BackgroundWorldWorker;
  constructor(private readonly deps: GameDeps) {
    this.reader = new PlayReader(deps.saves);
    this.backgroundWorker = new BackgroundWorldWorker({
      saves: deps.saves,
      config: deps.config,
      llm: deps.llm,
      hub: deps.hub,
      clock: deps.clock,
      rng: deps.rng,
      log: deps.log,
      locks: this.locks,
      backgroundEvents: deps.backgroundEvents,
      load: (id) => this.load(id),
      worldAt: (id, meta, records) => this.worldAt(id, meta, records),
      checkpointState: (id) => this.checkpointState(id),
      dataFor: (meta) => this.runtime(meta).data,
      maybeSnapshot: (id, version) => this.maybeSnapshot(id, version),
    });
  }

  private cancelPrewarm(saveId: string): void {
    const prev = this.prewarmControllers.get(saveId);
    if (!prev) return;
    this.prewarmControllers.delete(saveId);
    prev.abort();
  }

  /** Backend task policy is owned by the worker; GameService only delegates lifecycle. */
  retryBackground(id: string, track?: WorldTrack): Promise<Reply> {
    return this.backgroundWorker.retry(id, track);
  }

  private readonly runtime = saveRuntime;

  async list(): Promise<Record<string, unknown>[]> {
    const out: Record<string, unknown>[] = [];
    for (const id of await this.deps.saves.list()) {
      try {
        const meta = await this.deps.saves.readSummary(id);
        out.push({ id, ...meta, running: this.deps.hub.running(id) !== undefined });
      } catch (error) {
        // 列表枚举后可能刚好删档；数据库访问异常也不能伪装成某一份档的损坏。
        if (error instanceof SaveNotFoundError) {
          if (!(await this.deps.saves.list()).includes(id)) continue;
        } else if (
          !(
            error instanceof z.ZodError ||
            error instanceof SyntaxError ||
            error instanceof SaveIntegrityError
          )
        ) {
          throw error;
        }
        this.deps.log(`存档 ${id} 的元信息损坏或版本不兼容，原始数据已保留。`);
        out.push({
          id,
          title: `存档损坏或版本不兼容 · ${id}（请导入备份）`,
          corrupt: true,
          characterId: "",
          createdAt: "",
          startTime: 0,
          running: this.deps.hub.running(id) !== undefined,
        });
      }
    }
    return out;
  }

  async deleteSave(saveId: string): Promise<Reply> {
    return this.locks.run(saveId, async () => {
      if (this.deps.hub.running(saveId) !== undefined) {
        return { status: 409, body: { error: "这个存档正在生成回合，请先停止后再删除" } };
      }
      this.cancelPrewarm(saveId);
      const removed = await this.deps.saves.remove(saveId);
      if (!removed) return { status: 404, body: { error: "没有这个存档" } };
      this.reader.forget(saveId);
      this.backgroundWorker.forget(saveId);
      await Promise.all([
        !this.deps.saves.atomicCheckpoints &&
          this.deps.checkpoints?.clear(saveId).catch(() => undefined),
        this.deps.embeddingCache?.remove(saveId).catch(() => undefined),
        this.deps.images?.removeSaveBindings(saveId).catch(() => undefined),
      ]);
      return { status: 200, body: { ok: true } };
    });
  }

  async create(input: z.output<typeof CreateSaveSchema>): Promise<Reply> {
    // 开局地点“在地图上选择”：只收已有地图锚点，未传时优先取角色卡预设位置或出身默认起点
    if (
      input.startLocation !== undefined &&
      !RADAR_ANCHORS.some((anchor) => anchor.id === input.startLocation)
    ) {
      return { status: 400, body: { error: "开局地点不在可选的地图地点里，请重新选择" } };
    }
    const id = newSaveId();
    const entry = await this.deps.characters.get(input.characterId);
    if (!entry) return { status: 400, body: { error: "没有这个角色，先在角色页建一个" } };
    const installed = (await this.deps.workshop?.list()) ?? [];
    const required = requiredPackIds(entry.card.board, entry.card.replacesNpcId);
    const missing = [...required].filter(
      (packId) => !installed.some((item) => item.pack.id === packId),
    );
    if (missing.length > 0) {
      return {
        status: 400,
        body: {
          error: `角色使用的内容包尚未安装：${missing.join("、")}。请先重新安装，或从角色卡移除相关内容。`,
        },
      };
    }
    const workshopPacks = installed
      .filter((item) => item.enabled || required.has(item.pack.id))
      .map((item) => item.pack);
    if (workshopPacks.length > 40) {
      return { status: 400, body: { error: "每份存档最多使用 40 个内容包，请先停用部分包。" } };
    }
    const baseStart = boardStart(entry.card);
    const globalOverrides = input.npcOverrides ?? [];
    const globalCustomNpcs = input.customNpcs ?? [];
    const start = (() => {
      if (globalOverrides.length === 0 && globalCustomNpcs.length === 0) return baseStart;
      // 角色专属覆写优先保留在前面，再补不冲突的全局覆写，避免超限时高优先级被尾部截断
      const mergedOverridesMap = new Map<string, npcRules.NpcCard>();
      for (const card of baseStart?.npcOverrides ?? []) mergedOverridesMap.set(card.id, card);
      for (const card of globalOverrides) {
        if (!mergedOverridesMap.has(card.id)) mergedOverridesMap.set(card.id, card);
      }
      const existingPeople = [...(baseStart?.people ?? [])];
      const existingIndexById = new Map(existingPeople.map((p, i) => [p.id, i] as const));
      const BOARD_PEOPLE_MAX = 60;
      for (const card of globalCustomNpcs) {
        const hitIdx = existingIndexById.get(card.id);
        if (hitIdx !== undefined) {
          const prev = existingPeople[hitIdx];
          // 若角色旧识里只有未定型的空壳占位，用全局完整自建卡面补齐，保留 met/relation/ledger
          if (
            prev &&
            (prev.look.startsWith(npcRules.NPC_UNDECIDED_PREFIX) ||
              prev.voice.startsWith(npcRules.NPC_UNDECIDED_PREFIX))
          ) {
            existingPeople[hitIdx] = {
              ...card,
              id: prev.id,
              canon: false,
              met: prev.met,
              ...(prev.relation ? { relation: prev.relation } : {}),
              ledger: prev.ledger,
            };
          }
          continue;
        }
        if (existingPeople.length >= BOARD_PEOPLE_MAX) break;
        existingIndexById.set(card.id, existingPeople.length);
        existingPeople.push({ ...card, canon: false, met: false, ledger: [] });
      }
      return {
        ...(baseStart ?? { cyberware: [], customCyberware: [], acquaintances: [] }),
        people: existingPeople.slice(0, BOARD_PEOPLE_MAX),
        npcOverrides: [...mergedOverridesMap.values()].slice(0, NPC_OVERRIDES_MAX),
      };
    })();
    const requestedOpeningId = input.opening ?? DEFAULT_OPENING;
    const chosenOpening = openings.find((o) => o.id === requestedOpeningId && !o.hidden);
    if (!chosenOpening) {
      return { status: 400, body: { error: `没有可用的剧本 ${requestedOpeningId}` } };
    }
    const startTime =
      input.startTime ??
      (chosenOpening.startTime
        ? worldRules.GameTimeSchema.parse(chosenOpening.startTime)
        : worldRules.GameTimeSchema.parse(DEFAULT_START));
    const runtime = workshopRuntime(
      workshopPacks,
      start?.customCyberware,
      start?.kit?.customItems,
      [
        // 全局与角色卡的覆写/自建人物卡都会进档：收集内嵌的自建装备与义体定义
        ...globalOverrides,
        ...globalCustomNpcs,
        ...(start?.npcOverrides ?? []),
        ...(start?.people ?? []),
      ],
      chosenOpening.id,
    );
    const matchInput = loadoutText(entry.card);
    const cardStart = entry.card.board?.startLocation;
    const startLocation =
      input.startLocation ??
      (chosenOpening.id !== DEFAULT_OPENING
        ? chosenOpening.location
        : cardStart && RADAR_ANCHORS.some((anchor) => anchor.id === cardStart)
          ? cardStart
          : pickStartLocation(matchInput, runtime.content.loadouts ?? []));
    const { npcOverrides: _o, customNpcs: _c, opening: _op, startTime: _st, ...saveInput } = input;
    const meta: SaveMeta = {
      schemaVersion: 3,
      ...saveInput,
      startTime,
      startLocation,
      createdAt: this.deps.clock.now().toISOString(),
      character: saveCharacter(entry.card),
      opening: chosenOpening.id,
      loadouts: pickLoadouts(matchInput, runtime.content.loadouts ?? [], DEFAULT_LOADOUT),
      workshopPacks,
      ...(start ? { board: start } : {}),
    };
    const metaCheck = SaveMetaSchema.safeParse(meta);
    if (!metaCheck.success) {
      return {
        status: 400,
        body: {
          error: metaCheck.error.issues[0]?.message ?? "角色开局设定格式不合法",
        },
      };
    }
    try {
      newGameWorld(metaCheck.data, runtime.content);
    } catch (error) {
      return {
        status: 400,
        body: { error: error instanceof Error ? error.message : "角色开局设定无法初始化" },
      };
    }
    await this.deps.saves.create(id, metaCheck.data);
    return { status: 201, body: { id, ...metaCheck.data } };
  }

  /** 完整导出：meta、整份回合日志和最新的有效快照；含剧透 */
  exportSave(id: string): Promise<Reply> {
    return this.locks.run(id, async (): Promise<Reply> => {
      const meta = await this.deps.saves.readMeta(id);
      const log = await this.deps.saves.loadLog(id);
      pendingWorldFollowups(log.records);
      const snapshots = verifySnapshots(meta, log.records, await this.deps.saves.readSnapshots(id));
      const initial = snapshots.find((snapshot) => snapshot.nextSeq === 0) ?? {
        nextSeq: 0,
        world: saveInitialWorld(meta),
      };
      const { checkpoint, checkpointError } = await this.checkpointState(id);
      const omitCheckpoint =
        checkpointError ||
        (checkpoint &&
          !canReplayCheckpoint(checkpoint, log.records, meta, { initial: initial.world }));
      const snapshot = pickSnapshot(snapshots, log.records) ?? null;
      return {
        status: 200,
        body: {
          format: SAVE_EXPORT_FORMAT,
          version: 3,
          exportedAt: this.deps.clock.now().toISOString(),
          meta,
          records: log.records,
          snapshot,
          snapshots,
          ...(omitCheckpoint ? { checkpointOmitted: "corrupt" } : { checkpoint }),
        },
      };
    });
  }

  /** 导入完整导出：逐行校验日志和全部快照，从头重放后建成一个新存档。 */
  async importSave(input: z.output<typeof SaveExportSchema>): Promise<Reply> {
    let prepared: ReturnType<typeof prepareSaveBundle>;
    try {
      const metaVersion = z.record(z.string(), z.unknown()).parse(input.meta).schemaVersion;
      if (metaVersion !== input.version) throw new Error("导出文件版本与存档结构版本不一致");
      if (input.checkpointOmitted && input.checkpoint !== undefined) {
        throw new Error("存档文件同时标记了断点缺失并包含断点数据，请检查备份文件");
      }
      prepared = prepareSaveBundle({
        meta: input.meta,
        records: input.records,
        snapshots: [
          ...(input.snapshots ?? []),
          ...(input.snapshot != null ? [input.snapshot] : []),
        ],
        ...(input.checkpoint !== undefined ? { checkpoint: input.checkpoint } : {}),
      });
    } catch (error) {
      return {
        status: 400,
        body: { error: error instanceof Error ? error.message : String(error) },
      };
    }
    const { meta, records } = prepared;
    let world: WorldState;
    const runtime = this.runtime(meta);
    try {
      world = replay(
        prepared.snapshots.find((snapshot) => snapshot.nextSeq === 0) as Snapshot,
        records,
      );
      validateCurrentWorld(world);
      projectState(world, records, runtime.data);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      return { status: 400, body: { error: `回合日志重放不了：${why}` } };
    }
    const notes: string[] = [];
    if (input.checkpointOmitted) {
      notes.push("已恢复正式存档。导出时未完成回合的断点已损坏，这一轮需要重新发送。");
    }
    const id = newSaveId();
    await this.deps.saves.createImported(
      id,
      meta,
      records.map(serializeRecord),
      {
        nextSeq: records.length,
        world,
      },
      {
        snapshots: prepared.snapshots,
        ...(prepared.checkpoint ? { checkpoint: { ...prepared.checkpoint, saveId: id } } : {}),
      },
    );
    return { status: 201, body: { id, ...meta, notes } };
  }

  private async checkpointState(
    id: string,
    loaded?: Loaded,
  ): Promise<{
    readonly checkpoint?: TurnCheckpoint;
    readonly checkpointError?: string;
  }> {
    try {
      const checkpoint = await this.deps.checkpoints?.get(id);
      if (checkpoint && loaded && checkpoint.baseVersion === loaded.records.length) {
        const { meta, world, records } = loaded;
        if (!canReplayCheckpoint(checkpoint, records, meta, { current: world }))
          throw new TurnCheckpointCorruptError(id, ["引用或结算与存档不一致"]);
      }
      return checkpoint ? { checkpoint } : {};
    } catch (error) {
      if (error instanceof TurnCheckpointCorruptError) return { checkpointError: error.message };
      throw error;
    }
  }

  /** 未完成回合依赖当前世界版本；普通操作不能悄悄推进版本并清掉断点。 */
  private async checkpointWriteBlock(id: string, version: number): Promise<Reply | undefined> {
    const { checkpoint, checkpointError } = await this.checkpointState(id);
    if (checkpointError) {
      return {
        status: 409,
        body: { error: checkpointError, code: "checkpoint_corrupt", version },
      };
    }
    if (!checkpoint) return undefined;
    return {
      status: 409,
      body: {
        error:
          "这一轮还有已保存的未完成进度，请先从断点继续，或主动清除断点后再操作；本次未更改存档。",
        code: "checkpoint_pending",
        version,
      },
    };
  }

  history(id: string, version: number, before: number): Promise<Reply> {
    return this.locks.run(id, async (): Promise<Reply> => {
      const { world, records, steps } = await this.reader.load(id);
      const page =
        version === logVersion(records) ? projectStoryPage(world, records, before) : undefined;
      if (!page) return { status: 409, body: { error: "剧情记录已变化，请刷新后再查看历史" } };
      return {
        status: 200,
        body: {
          ...page,
          turns: page.turns.map((turn) => ({ ...turn, hasGenerationSteps: steps.has(turn.seq) })),
        },
      };
    });
  }

  async state(id: string): Promise<
    PlayerView & {
      readonly activeTurnId?: string;
      readonly activeTurnInput?: TurnRequest["input"];
      readonly activeRegenerateFrom?: number;
      readonly checkpoint?: TurnCheckpointSummary;
      readonly checkpointError?: string;
      readonly background: BackgroundWorldStatus;
    }
  > {
    return this.locks.run(id, async () => {
      const loaded = await this.reader.load(id);
      const { meta, world, records, steps } = loaded;
      let projection = this.stateViews.get(loaded);
      if (!projection) {
        // 撤销可能原子追加多条 void；不截在这批记录中间重放，也不把撤销当成新事件。
        const before =
          records.length > 0 && records.at(-1)?.kind !== "void"
            ? await this.worldAt(id, meta, records.slice(0, -1))
            : undefined;
        const projected = projectState(world, records, this.runtime(meta).data, before);
        projection = {
          ...projected,
          turns: projected.turns.map((turn) => ({
            ...turn,
            hasGenerationSteps: steps.has(turn.seq),
          })),
        };
        this.stateViews.set(loaded, projection);
      }
      const active = this.deps.hub.running(id);
      const view = {
        ...projection,
        ...(active ? { activeTurnId: active.turnId, activeTurnInput: active.input } : {}),
        ...(active?.regenerateFrom !== undefined
          ? { activeRegenerateFrom: active.regenerateFrom }
          : {}),
      };
      const background = this.backgroundWorker.status(id, records, world);
      const version = logVersion(records);
      const { checkpoint: cp, checkpointError } = await this.checkpointState(id, loaded);
      if (checkpointError) return { ...view, checkpointError, background };
      if (cp && cp.baseVersion === version) {
        return { ...view, checkpoint: checkpointSummaryOf(cp), background };
      }
      if (cp)
        return {
          ...view,
          checkpointError: "未完成回合与当前存档版本不一致。请先备份，再手动清除旧断点。",
          background,
        };
      return { ...view, background };
    });
  }

  checkpointGeneration(id: string): Promise<Reply> {
    return this.locks.run(id, async (): Promise<Reply> => {
      const { checkpoint, checkpointError } = await this.checkpointState(id);
      if (checkpointError) return { status: 409, body: { error: checkpointError } };
      if (!checkpoint) return { status: 404, body: { error: "没有未完成回合" } };
      return { status: 200, body: { generationSteps: checkpoint.generationSteps ?? [] } };
    });
  }

  /** 主动放弃当前存档尚未完成的回合断点，下一次提交将重新准备上下文 */
  clearCheckpoint(id: string): Promise<Reply> {
    return this.locks.run(id, async (): Promise<Reply> => {
      if (this.deps.hub.running(id)) {
        return { status: 409, body: { error: "这一轮还在生成，等它结束再操作" } };
      }
      const cleared = (await this.deps.checkpoints?.clear(id)) ?? false;
      if (cleared) this.backgroundWorker.schedule(id);
      return { status: 200, body: { cleared } };
    });
  }

  /**
   * 跳过自动状态同步，将断点里已经生成的正文直接保存为正式回合（0 次模型调用）。
   * 适合同步阶段反复报错时直接保留正文，再由玩家在「变量修复」里按需调整状态。
   */
  commitCheckpointManual(
    id: string,
    request: z.output<typeof CommitCheckpointManualSchema>,
  ): Promise<Reply> {
    return this.locks
      .run(id, async (): Promise<Reply> => {
        const { meta, world, records } = await this.load(id);
        const runtime = this.runtime(meta);
        const version = logVersion(records);
        if (this.deps.hub.running(id)) {
          return { status: 409, body: { error: "这一轮还在生成，等它结束再操作", version } };
        }
        if (!backgroundVersionCompatible(records, request.baseVersion)) {
          return { status: 409, body: { error: "存档已经更新过，请刷新后再操作", version } };
        }
        if (storyEnded(world))
          return { status: 409, body: { error: "这个角色的故事已经结束，只能回看", version } };
        const { checkpoint, checkpointError } = await this.checkpointState(id, {
          meta,
          world,
          records,
        });
        if (checkpointError) {
          return {
            status: 409,
            body: { error: checkpointError, code: "checkpoint_corrupt", version },
          };
        }
        if (!checkpoint || checkpoint.baseVersion !== version) {
          return { status: 404, body: { error: "没有可保存的未完成断点", version } };
        }
        if (checkpoint.regenerateFrom !== undefined) {
          return {
            status: 409,
            body: { error: "不能用未核对的重发稿替换原回合，请继续同步或放弃候选。", version },
          };
        }
        if (!checkpoint.narrated || checkpoint.narrated.narrative.trim() === "") {
          return {
            status: 409,
            body: { error: "该断点尚未生成正文，无法跳过同步直接保存", version },
          };
        }
        const narrative = checkpoint.narrated.narrative;
        const progress = checkpoint.narrated.extractProgress;
        const usage = reportedUsage(
          checkpoint.generationSteps ?? [],
          addUsage(
            addUsage(
              checkpoint.narrated.usage,
              checkpoint.extracted?.auxUsage ?? progress?.usage ?? checkpoint.prepared.auxUsage,
            ),
            checkpoint.extracted?.repairUsage ??
              progress?.repairUsage ??
              checkpoint.prepared.repairUsage,
          ),
        );
        const clock = worldRules.WorldClockStateSchema.safeParse(stateOf(world, "world"));
        let imageContext: ReturnType<typeof buildImageSceneContext> | undefined;
        try {
          imageContext = buildImageSceneContext(world, [], runtime.data, narrative);
        } catch {
          // 跳过配图上下文失败，不影响正文落盘
        }
        const record: TurnRecord = {
          kind: "turn",
          seq: version,
          at: this.deps.clock.now().toISOString(),
          requestId: `manual-${checkpoint.turnId}`,
          baseVersion: version,
          input: checkpoint.input,
          commands: [],
          dropped: [],
          text: narrative,
          ...(usage ? { usage } : {}),
          unsettled: "玩家跳过自动同步，仅保存正文，未计入已确认的剧情与记忆。",
          ...(checkpoint.narrated.thought ? { thought: checkpoint.narrated.thought } : {}),
          ...(checkpoint.generationSteps?.length
            ? { generationSteps: [...checkpoint.generationSteps] }
            : {}),
          ...(imageContext ? { imageContext } : {}),
          patches: [],
          scene: clock.success ? clock.data.scene : 0,
          notes: [
            "已跳过自动状态同步并直接保存正文；如需变更数值或物品，可在「变量修复」中手动调整",
          ],
        };
        try {
          await this.deps.saves.appendAt(id, version, serializeRecord(record), {
            clearCheckpoint: checkpoint,
            requestId: record.requestId,
          });
        } catch (error) {
          if (!(error instanceof SaveMovedError)) throw error;
          return { status: 409, body: { error: error.message, version: error.actual } };
        }
        this.backgroundWorker.cancel(id);
        await this.clearDetachedCheckpoint(id, checkpoint);
        await this.maybeSnapshot(id, version + 1);
        return { status: 200, body: { seq: version, version: version + 1 } };
      })
      .finally(() => this.backgroundWorker.schedule(id));
  }

  /** 读取当前存档的完整世界变量快照，供「手动调整 / 修复变量」面板使用 */
  worldSnapshot(id: string): Promise<Reply> {
    return this.locks.run(id, async (): Promise<Reply> => {
      const { world, records } = await this.load(id);
      return {
        status: 200,
        body: {
          version: logVersion(records),
          time: world.time,
          slices: world.slices,
        },
      };
    });
  }

  /**
   * 玩家手动调整或修复世界变量：严格通过领域 Schema 与全量世界校验后，
   * 生成标准 Immer Patch 并以 ActionRecord 写入回合日志，完整兼容重放、快照与退回上回合。
   */
  manualPatch(id: string, request: z.output<typeof ManualPatchRequestSchema>): Promise<Reply> {
    return this.locks
      .run(id, async (): Promise<Reply> => {
        const { meta, world, records } = await this.load(id);
        const runtime = this.runtime(meta);
        const version = logVersion(records);
        const done = records.find((r) => r.kind === "action" && r.requestId === request.requestId);
        if (done)
          return {
            status: 200,
            body: { duplicate: true, seq: done.seq, version, changed: false, notes: [] },
          };
        if (this.deps.hub.running(id)) {
          return { status: 409, body: { error: "这一轮还在生成，等它结束再修复变量", version } };
        }
        if (storyEnded(world)) {
          return { status: 409, body: { error: "这个角色的故事已经结束，只能回看", version } };
        }
        // 修复提交的是整块旧 JSON，不是基于最新世界重新结算的操作。只放行未触及目标的后台追加。
        if (
          !backgroundVersionCompatible(records, request.baseVersion) ||
          records.slice(request.baseVersion).some(
            (row) =>
              row.kind === "background" &&
              row.patches.some(({ path }) => {
                if (path[0] === "time") return request.time !== undefined;
                if (path[0] !== "slices" || typeof path[1] !== "string") return true;
                return Object.hasOwn(request.slices ?? {}, path[1]);
              }),
          )
        ) {
          return {
            status: 409,
            body: { error: "存档已经更新过，请重新打开变量面板再保存", version },
          };
        }
        const checkpointBlock = await this.checkpointWriteBlock(id, version);
        if (checkpointBlock) return checkpointBlock;
        let patched: ReturnType<typeof applyManualWorldPatch>;
        try {
          patched = applyManualWorldPatch(world, {
            ...(request.time !== undefined ? { time: request.time } : {}),
            ...(request.slices !== undefined ? { slices: request.slices } : {}),
          });
          validateCurrentWorld(patched.world);
          if (storyEnded(patched.world))
            throw new Error("请通过履历页结束故事，不能直接写入结局。");
          // 现实与闪回时间线由回合指令重建；无对应指令的手动切换会让两者永久分叉。
          if (patched.changedDomains.includes("character")) {
            const flashback = (w: WorldState) =>
              characterRules.CharacterStateSchema.parse(stateOf(w, "character")).flashback;
            if (JSON.stringify(flashback(world)) !== JSON.stringify(flashback(patched.world)))
              throw new Error(
                "闪回进度只能通过剧情回合变更，不能直接修改。请在剧情中开始或结束闪回。",
              );
          }
          projectState(patched.world, records, runtime.data);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return {
            status: 400,
            body: { error: `变量校验未通过，未改动存档：${message}`, version },
          };
        }
        if (patched.patches.length === 0) {
          return { status: 200, body: { version, changed: false, notes: ["未检测到变量变化"] } };
        }
        const summary =
          request.note?.trim() ||
          `手动修复变量（${patched.changedDomains.length > 0 ? patched.changedDomains.join("、") : "时间"}）`;
        const record: ActionRecord = {
          kind: "action",
          seq: version,
          at: this.deps.clock.now().toISOString(),
          requestId: request.requestId,
          action: {
            type: "manualPatch",
            domains: [...patched.changedDomains],
            ...(request.note?.trim() ? { note: request.note.trim() } : {}),
          },
          commands: [],
          notes: [summary],
          patches: [...patched.patches],
        };
        try {
          await this.deps.saves.appendAt(id, version, serializeRecord(record));
        } catch (error) {
          if (!(error instanceof SaveMovedError)) throw error;
          return { status: 409, body: { error: error.message, version: error.actual } };
        }
        this.backgroundWorker.cancel(id);
        await this.maybeSnapshot(id, version + 1);
        return {
          status: 200,
          body: { seq: version, version: version + 1, changed: true, notes: [summary] },
        };
      })
      .finally(() => this.backgroundWorker.schedule(id));
  }

  submit(id: string, request: TurnRequest): Promise<Reply> {
    this.cancelPrewarm(id);
    const { hub } = this.deps;
    return this.locks
      .run(id, async (): Promise<Reply> => {
        const { meta, world, records } = await this.load(id);
        const runtime = this.runtime(meta);
        const version = logVersion(records);
        const done = records.find((r) => r.kind === "turn" && r.requestId === request.requestId);
        if (done) return { status: 200, body: { duplicate: true, seq: done.seq, version } };
        const dead = deathBlock(world, records, version, runtime.data);
        if (dead) return dead;
        const same = hub.byRequest(id, request.requestId);
        if (same) return { status: 202, body: { turnId: same.turnId, replayed: true } };
        const busy = hub.running(id);
        if (busy)
          return {
            status: 409,
            body: {
              error: "上一轮还在生成，先等它结束或停止",
              turnId: busy.turnId,
              input: busy.input,
              regenerateFrom: busy.regenerateFrom,
              version,
            },
          };
        if (!backgroundVersionCompatible(records, request.baseVersion)) {
          return { status: 409, body: { error: "存档已经更新过，请刷新后再提交", version } };
        }
        const inputKey = turnInputKey(request.input);
        let prefix: VoidRecord[] = [];
        let baseline = world;
        let history = records;
        if (request.regenerateFrom !== undefined) {
          try {
            prefix = replacementPrefix(
              records,
              request.regenerateFrom,
              inputKey,
              this.deps.clock.now().toISOString(),
            );
          } catch (error) {
            return {
              status: 409,
              body: { error: error instanceof Error ? error.message : "重发目标无效", version },
            };
          }
          history = [...records, ...prefix];
          baseline = await this.worldAt(id, meta, history);
          const priorBlock = deathBlock(baseline, history, version, runtime.data);
          if (priorBlock) return priorBlock;
        }
        if (request.input.sandevistan) {
          const blocked = sandevistanBlock(baseline, history, runtime.data);
          if (blocked) return { status: 409, body: { error: blocked, version } };
        }
        if (request.input.travel !== undefined) {
          const blocked = travelBlock(baseline, runtime.data, request.input.travel);
          if (blocked) return { status: 409, body: { error: blocked, version } };
        }
        if (request.input.replyTo !== undefined) {
          const blocked = phoneRules.replyBlock(baseline, request.input.replyTo);
          if (blocked) return { status: 409, body: { error: blocked, version } };
        }
        const { checkpoint: storedCheckpoint, checkpointError } = await this.checkpointState(id, {
          meta,
          world,
          records,
        });
        if (checkpointError) {
          return { status: 409, body: { error: checkpointError, code: "checkpoint_corrupt" } };
        }
        if (
          storedCheckpoint &&
          (storedCheckpoint.baseVersion !== version ||
            storedCheckpoint.inputKey !== inputKey ||
            storedCheckpoint.regenerateFrom !== request.regenerateFrom)
        ) {
          return {
            status: 409,
            body: {
              error: "已有未完成的回合，请继续该回合或先清除断点再提交新输入。",
              code: "checkpoint_pending",
              version,
            },
          };
        }
        if (!storedCheckpoint && request.resumeConfirmation) {
          const gone = checkResumeConnection(undefined, undefined, request.resumeConfirmation);
          if (gone) return gone;
        }
        // 已结算断点只在本地重演；不因玩家移除了模型连接而丢失提交机会。
        const models = localCheckpointReplay(storedCheckpoint)
          ? undefined
          : await this.deps.llm.freeze();
        const story = await models?.resolve("narrator");
        if (story && !story.ok && storedCheckpoint?.stage !== "narrated") {
          const redact = await this.deps.config.redactor();
          return { status: 503, body: { error: redact(story.error) } };
        }
        const narrator = story?.ok ? story : undefined;
        const aux =
          models && request.input.mode !== "ooc"
            ? await resolveAuxiliary(models, narrator)
            : undefined;
        if (aux && !aux.ok) {
          const redact = await this.deps.config.redactor();
          return { status: 503, body: { error: redact(aux.error) } };
        }
        const connections = turnConnections(narrator, aux, storedCheckpoint);
        const changed = checkResumeConnection(
          storedCheckpoint,
          connections,
          request.resumeConfirmation,
        );
        if (changed) return changed;
        // 先以旧断点为条件认领，保留决定重演随机数的逻辑 turnId。
        const checkpoint = storedCheckpoint && {
          ...storedCheckpoint,
          ...(connections ? { connections } : {}),
          updatedAt: this.deps.clock.now().toISOString(),
        };
        if (checkpoint && storedCheckpoint)
          await this.deps.checkpoints?.save(id, checkpoint, storedCheckpoint);
        this.backgroundWorker.cancel(id);
        const run = hub.start(
          id,
          request.requestId,
          version,
          request.input,
          request.regenerateFrom,
        );
        void this.execute(
          run,
          models,
          narrator,
          aux,
          baseline,
          history,
          runtime.data,
          { kind: "action", input: request.input },
          meta.opening,
          meta.startTime,
          request.offscreen,
          request.encounters,
          meta.startLocation,
          checkpoint,
          prefix,
        );
        return { status: 202, body: { turnId: run.turnId, replayed: false } };
      })
      .finally(() => this.backgroundWorker.schedule(id));
  }

  /** 界面操作（装备、交易、读消息等）：不调用模型，结算后写一条 action 记录 */
  action(id: string, request: ActionRequest): Promise<Reply> {
    return this.locks
      .run(id, async (): Promise<Reply> => {
        const { meta, world, records } = await this.load(id);
        const runtime = this.runtime(meta);
        const version = logVersion(records);
        const done = records.find((r) => r.kind === "action" && r.requestId === request.requestId);
        if (done) return { status: 200, body: { duplicate: true, seq: done.seq, version } };
        const dead = deathBlock(world, records, version, runtime.data);
        if (dead) return dead;
        if (this.deps.hub.running(id)) {
          return { status: 409, body: { error: "这一轮还在生成，等它结束再操作", version } };
        }
        if (!backgroundVersionCompatible(records, request.baseVersion)) {
          return { status: 409, body: { error: "存档已经更新过，请刷新后再操作", version } };
        }
        const checkpointBlock = await this.checkpointWriteBlock(id, version);
        if (checkpointBlock) return checkpointBlock;
        const result = applyPlayerAction(world, request.action, {
          rng: this.deps.rng,
          data: runtime.data,
          facts: {
            memorySourceThrough: records.reduce((last, record) => Math.max(last, record.seq), -1),
          },
        });
        if (!result.ok) return { status: 409, body: { error: result.reason, version } };
        const record: ActionRecord = {
          kind: "action",
          seq: version,
          at: this.deps.clock.now().toISOString(),
          requestId: request.requestId,
          action: request.action,
          commands: [...result.commands],
          notes: [...result.notes],
          patches: [...result.patches],
        };
        try {
          await this.deps.saves.appendAt(id, version, serializeRecord(record));
        } catch (error) {
          if (!(error instanceof SaveMovedError)) throw error;
          return { status: 409, body: { error: error.message, version: error.actual } };
        }
        if (request.action.type === "endStory") this.backgroundWorker.cancel(id);
        else this.backgroundWorker.invalidateAction(id, record.patches);
        await this.maybeSnapshot(id, version + 1);
        return { status: 200, body: { seq: version, version: version + 1, notes: result.notes } };
      })
      .finally(() => this.backgroundWorker.schedule(id));
  }

  /** 手机窗口内轻量直聊：仅调辅助模型与双人窄上下文，推进 1–3 分钟游戏时钟并记入 action 日志 */
  phoneChat(id: string, request: PhoneChatRequest): Promise<Reply> {
    const key = `${id}:${request.requestId}`;
    const sending = this.phoneRequests.get(key);
    if (sending) {
      return sending.then((result) =>
        result.status === 200
          ? {
              status: 200,
              body: { duplicate: true, seq: result.body.seq, version: result.body.version },
            }
          : result,
      );
    }
    const pending = this.executePhoneChat(id, request).finally(() =>
      this.phoneRequests.delete(key),
    );
    this.phoneRequests.set(key, pending);
    return pending;
  }

  private async executePhoneChat(id: string, request: PhoneChatRequest): Promise<Reply> {
    const checked = await this.locks.run(
      id,
      async (): Promise<{ reply: Reply } | { sending: Promise<Reply> }> => {
        const { meta, world, records } = await this.load(id);
        const runtime = this.runtime(meta);
        const version = logVersion(records);
        const done = records.find((r) => r.kind === "action" && r.requestId === request.requestId);
        if (done) {
          return { reply: { status: 200, body: { duplicate: true, seq: done.seq, version } } };
        }
        const dead = deathBlock(world, records, version, runtime.data);
        if (dead) return { reply: dead };
        const refuse = (error: string): { reply: Reply } => ({
          reply: { status: 409, body: { error, version } },
        });
        if (this.deps.hub.running(id)) return refuse("这一轮还在生成，等它结束再发消息");
        if (!backgroundVersionCompatible(records, request.baseVersion))
          return refuse("存档已经更新过，请刷新后再发");
        const checkpointBlock = await this.checkpointWriteBlock(id, version);
        if (checkpointBlock) return { reply: checkpointBlock };
        if (characterRules.CharacterStateSchema.parse(stateOf(world, "character")).flashback) {
          return refuse("闪回期间现实时间冻结，请结束闪回后再发私信");
        }
        const target = validatePhoneChatTarget(world, request.contact);
        if (!target.ok) return refuse(target.reason);
        // 只在通过去重与前置校验后暂停后台。在锁内登记暂停，但绝不持锁等待模型回复。
        return {
          sending: this.backgroundWorker.withPaused(id, () =>
            this.sendPhoneChat(id, request, world, version, runtime.data),
          ),
        };
      },
    );
    return "reply" in checked ? checked.reply : checked.sending;
  }

  private async sendPhoneChat(
    id: string,
    request: PhoneChatRequest,
    world: WorldState,
    version: number,
    data: ReturnType<GameService["runtime"]>["data"],
  ): Promise<Reply> {
    const redact = await this.deps.config.redactor();
    const aux = await resolveAuxiliary(this.deps.llm);
    if (!aux.ok) return { status: 503, body: { error: redact(aux.error) } };

    let chat: Awaited<ReturnType<typeof runPhoneChat>>;
    try {
      chat = await runPhoneChat(
        {
          llm: frozenTextClient(undefined, aux),
          rng: this.deps.rng,
          data,
          purpose: "aux",
          signal: AbortSignal.timeout(PHONE_CHAT_TIMEOUT_MS),
        },
        world,
        request.contact,
        request.text,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { status: 502, body: { error: `消息发送失败：${redact(message)}`, version } };
    }
    if (!chat.ok) {
      return { status: chat.status, body: { error: redact(chat.reason), version } };
    }

    return this.locks.run(id, async (): Promise<Reply> => {
      const { records } = await this.load(id);
      const now = logVersion(records);
      const done = records.find((r) => r.kind === "action" && r.requestId === request.requestId);
      if (done) return { status: 200, body: { duplicate: true, seq: done.seq, version: now } };
      if (now !== version || this.deps.hub.running(id)) {
        return {
          status: 409,
          body: { error: "等待回复期间存档已有新的变化，这次私信未写入，请重发", version: now },
        };
      }
      const checkpointBlock = await this.checkpointWriteBlock(id, now);
      if (checkpointBlock) return checkpointBlock;
      const record: ActionRecord = {
        kind: "action",
        seq: version,
        at: this.deps.clock.now().toISOString(),
        requestId: request.requestId,
        action: { type: "phoneChat", contact: request.contact, text: request.text },
        commands: [...chat.commands],
        notes: [...chat.notes],
        patches: [...chat.patches],
      };
      try {
        await this.deps.saves.appendAt(id, version, serializeRecord(record));
      } catch (error) {
        if (!(error instanceof SaveMovedError)) throw error;
        return { status: 409, body: { error: error.message, version: error.actual } };
      }
      await this.maybeSnapshot(id, version + 1);
      return {
        status: 200,
        body: {
          seq: version,
          version: version + 1,
          notes: chat.notes,
          reply: chat.reply,
          minutes: chat.minutes,
        },
      };
    });
  }

  /**
   * 夜之城难度死亡后从这个场景开头重来：把场景开始以后的回合、掷骰和操作都作废，
   * 骰子之后重新掷；每个场景只能重来一次，作废记录就是履历里的“重来过”
   */
  restart(id: string, request: z.output<typeof RestartRequestSchema>): Promise<Reply> {
    return this.locks
      .run(id, async (): Promise<Reply> => {
        const { meta, world, records } = await this.load(id);
        const runtime = this.runtime(meta);
        const version = logVersion(records);
        if (this.deps.hub.running(id)) {
          return { status: 409, body: { error: "这一轮还在生成，等它结束再操作", version } };
        }
        if (!backgroundVersionCompatible(records, request.baseVersion)) {
          return { status: 409, body: { error: "存档已经更新过，请刷新后再操作", version } };
        }
        const view = projectState(world, records, runtime.data);
        const checkpointBlock = await this.checkpointWriteBlock(id, version);
        if (checkpointBlock) return checkpointBlock;
        if (view.ended)
          return { status: 409, body: { error: "这个角色的故事已经结束，只能回看", version } };
        if (!view.death) return { status: 409, body: { error: "角色还活着，不用重来", version } };
        if (!view.death.canRestart) {
          return {
            status: 409,
            body: {
              error: "这个场景已经重来过一次，这一次是真的死了",
              version,
            },
          };
        }
        const snapshots = await this.reader.snapshots(id, meta, records);
        const initialWorld =
          snapshots.find((snapshot) => snapshot.nextSeq === 0)?.world ??
          newGameWorld(meta, runtime.content);
        const deathScene = view.death.scene;
        const start = sceneStartSeq(initialWorld, records);
        const voided = voidedSeqs(records);
        const targets = records.filter(
          (r) => r.seq >= start && r.kind !== "void" && !voided.has(r.seq),
        );
        if (!targets.length)
          return { status: 409, body: { error: "本场没有可以重来的有效记录", version } };
        const at = this.deps.clock.now().toISOString();
        const lines = targets.map((target, index) => {
          const record: VoidRecord = {
            kind: "void",
            seq: version + index,
            at,
            target: target.seq,
            reason: "restart",
            scene: deathScene,
          };
          return serializeRecord(record);
        });
        try {
          await this.deps.saves.appendManyAt(id, version, lines);
        } catch (error) {
          if (!(error instanceof SaveMovedError)) throw error;
          return { status: 409, body: { error: error.message, version: error.actual } };
        }
        this.backgroundWorker.cancel(id);
        return { status: 200, body: { version: version + targets.length, voided: targets.length } };
      })
      .finally(() => this.backgroundWorker.schedule(id));
  }

  /** 只返回重发候选的身份和输入。提交新结果之前，正式日志、断点和世界均不改变。 */
  regenerate(id: string, request: z.output<typeof RegenerateRequestSchema>): Promise<Reply> {
    return this.locks
      .run(id, async (): Promise<Reply> => {
        const { meta, world, records } = await this.load(id);
        const runtime = this.runtime(meta);
        const version = logVersion(records);
        if (this.deps.hub.running(id)) {
          return { status: 409, body: { error: "这一轮还在生成，等它结束再操作", version } };
        }
        if (!backgroundVersionCompatible(records, request.baseVersion)) {
          return { status: 409, body: { error: "存档已经更新过，请刷新后再操作", version } };
        }
        const checkpointBlock = await this.checkpointWriteBlock(id, version);
        if (checkpointBlock) return checkpointBlock;
        const view = projectState(world, records, runtime.data);
        if (view.ended) {
          return { status: 409, body: { error: "这个角色的故事已经结束，不能重新发送", version } };
        }
        if (view.death) {
          return {
            status: 409,
            body: { error: "角色已经死亡，请先退回上回合或从场景开头重来", version },
          };
        }
        const latestTurn = effectiveTurns(records).at(-1);
        if (!latestTurn) {
          return { status: 409, body: { error: "还没有可以重新发送的回合", version } };
        }
        const input = TurnInputSchema.safeParse(latestTurn.input);
        if (!input.success) {
          return { status: 409, body: { error: "这一轮的输入读不出来，不能重新发送", version } };
        }
        try {
          replacementPrefix(
            records,
            latestTurn.seq,
            turnInputKey(input.data),
            this.deps.clock.now().toISOString(),
          );
        } catch (error) {
          return {
            status: 409,
            body: { error: error instanceof Error ? error.message : "重发目标无效", version },
          };
        }
        return {
          status: 200,
          body: {
            version,
            pending: { kind: "input", input: input.data, regenerateFrom: latestTurn.seq },
          },
        };
      })
      .finally(() => this.backgroundWorker.schedule(id));
  }

  /**
   * 删楼（撤销指定回合及之后的所有有效记录）：把 fromSeq 及之后的回合、界面操作与后台记录一并作废，
   * 并将该回合的原始玩家输入返回给前端，便于玩家直接修改后再发或放弃。
   */
  undoTurn(id: string, request: z.output<typeof UndoTurnRequestSchema>): Promise<Reply> {
    return this.locks
      .run(id, async (): Promise<Reply> => {
        const { meta, world, records } = await this.load(id);
        const runtime = this.runtime(meta);
        const version = logVersion(records);
        if (this.deps.hub.running(id)) {
          return { status: 409, body: { error: "这一轮还在生成，等它结束再退回", version } };
        }
        if (!backgroundVersionCompatible(records, request.baseVersion)) {
          return { status: 409, body: { error: "存档已经更新过，请刷新后再操作", version } };
        }
        const checkpointBlock = await this.checkpointWriteBlock(id, version);
        if (checkpointBlock) return checkpointBlock;
        const view = projectState(world, records, runtime.data);
        if (view.ended) {
          return { status: 409, body: { error: "这个角色的故事已经结束，不能退回回合", version } };
        }
        const voided = voidedSeqs(records);
        const effective = effectiveTurns(records);
        if (effective.length === 0) {
          return { status: 409, body: { error: "还没有可以退回的回合", version } };
        }
        const targetTurn =
          request.fromSeq !== undefined
            ? effective.find((t) => t.seq === request.fromSeq)
            : effective.at(-1);
        if (!targetTurn) {
          return {
            status: 404,
            body: { error: "找不到要退回的那一回合（可能已被撤回）", version },
          };
        }
        const targets =
          targetTurn.draft === true &&
          targetTurn.patches.length === 0 &&
          targetTurn.seq === effective.at(-1)?.seq
            ? [targetTurn]
            : records.filter(
                (r) => r.seq >= targetTurn.seq && r.kind !== "void" && !voided.has(r.seq),
              );
        const at = this.deps.clock.now().toISOString();
        const lines = targets.map((target, index) => {
          const record: VoidRecord = {
            kind: "void",
            seq: version + index,
            at,
            target: target.seq,
            reason: "undo",
          };
          return serializeRecord(record);
        });
        try {
          await this.deps.saves.appendManyAt(id, version, lines);
        } catch (error) {
          if (!(error instanceof SaveMovedError)) throw error;
          return { status: 409, body: { error: error.message, version: error.actual } };
        }
        this.backgroundWorker.cancel(id);
        const parsedInput = TurnInputSchema.safeParse(targetTurn.input);
        return {
          status: 200,
          body: {
            version: version + targets.length,
            voided: targets.length,
            fromSeq: targetTurn.seq,
            ...(parsedInput.success ? { input: parsedInput.data } : {}),
          },
        };
      })
      .finally(() => this.backgroundWorker.schedule(id));
  }

  stop(id: string, turnId: string): Reply {
    const run = this.deps.hub.get(id, turnId);
    if (!run) return { status: 404, body: { error: "没有这一轮，可能已经过期" } };
    if (run.finishedAt !== null) {
      if (run.events.at(-1)?.type === "stopped") {
        return { status: 200, body: { stopping: true, stopped: true } };
      }
      return { status: 409, body: { error: "这一轮已经结束", result: run.events.at(-1)?.type } };
    }
    if (run.committing) return { status: 409, body: { error: "已开始写入存档，不能中途停止" } };
    run.controller.abort();
    // 尚未进入不可逆落盘前立即向事件流宣告停止，不让上游连接关闭延迟拖住前端
    if (!run.committing) {
      this.generationTraces.get(run.turnId)?.finish("stopped");
      this.deps.hub.push(run, { type: "stopped" });
    }
    return { status: 202, body: { stopping: true } };
  }

  /**
   * 上下文查看器：第 seq 轮的规则模块、被丢弃的指令、token 用量，
   * 优先读取生成时保存的脱敏应用层请求，旧回合才按日志重建。
   */
  context(id: string, seq: number): Promise<Reply> {
    return this.locks.run(id, async (): Promise<Reply> => {
      const { meta, records, steps, cacheComplete } = await this.reader.load(id);
      const runtime = this.runtime(meta);
      const light = records[seq];
      if (light?.kind !== "turn" || !effectiveTurns(records).includes(light)) {
        return { status: 404, body: { error: `没有第 ${seq} 轮` } };
      }
      const record = steps.has(seq) ? await this.reader.withSteps(id, light) : light;
      const before = records.slice(0, originalTurnSeq(record, records));
      const upto = records.slice(0, seq + 1);
      const world = await this.worldAt(id, meta, before);
      const input = TurnInputSchema.safeParse(record.input);
      const { prompts, rebuildError } = turnPrompts(record, records, world, meta, runtime.data);
      const prev = effectiveTurns(before).at(-1);
      const previous = prev && steps.has(prev.seq) ? await this.reader.withSteps(id, prev) : prev;
      const prior = previous && recordedPrompts(previous).findLast((p) => p.stage === "narrate");
      const current = prompts.findLast((p) => p.stage === "narrate" && p.source === "recorded");
      const prefixTokens =
        prior && current ? sharedPrefixTokens(prior.messages, current.messages) : undefined;
      const narrate = prompts.findLast((p) => p.stage === "narrate");
      const prompt = narrate ? { messages: narrate.messages, modules: narrate.modules } : null;
      const usageTurns = effectiveTurns(records).filter((t) => t.usage);
      const total = usageTurns.reduce<TurnUsage | undefined>(
        (sum, t) => (t.usage ? addUsage(sum, t.usage) : sum),
        undefined,
      );
      return {
        status: 200,
        body: {
          seq,
          at: record.at,
          input: input.success ? input.data : null,
          text: stripSpeechMarks(record.text),
          generationSteps: record.generationSteps ?? [],
          read: record.read ?? null,
          modules: record.replaces === undefined ? (record.modules ?? []) : [],
          commands: record.commands,
          dropped: record.dropped,
          notes: record.notes ?? [],
          considered: record.considered ?? [],
          ruling: record.ruling ?? null,
          flags: record.flags ?? [],
          // 扩展层：为什么检索、前几名的分数、补进来的条目和退回原因；旧记录没有
          retrieval: record.retrieval
            ? { ...record.retrieval, picked: (record.expanded ?? []).map((m) => m.title) }
            : null,
          recalled: (record.recalled ?? []).map((m) => m.title),
          // 上下文预算：窗口、带了几轮原文、各部分用量对上限、为了塞进窗口砍掉了什么；旧记录没有
          budget: record.replaces === undefined ? (record.budget ?? null) : null,
          // 没跑的原因：收场时记下的，其余按这一轮的情况推
          offscreenSkip:
            record.replaces !== undefined
              ? "按账目改写只修改正文，不执行场外推演"
              : record.offscreen
                ? null
                : (record.offscreenSkip ??
                  (record.ooc ? "场外提问，不推演" : "尚未触发需要推演的世界变化")),
          // 这一轮结算之后城里的动静（含已结束的），只在剧透视图里看
          city: cityRules
            .listCityEvents(
              cityRules.CityStateSchema.parse(
                stateOf(applyRecordPatches(world, record.patches), "city") ?? {},
              ),
            )
            .map((e) => ({
              id: e.id,
              title: e.title,
              body: e.body,
              district: e.district ?? null,
              status: cityRules.CITY_STATUS_LABELS[e.status],
              weight: e.weight,
              over: e.status === "over",
              updatedAt: e.updatedAt,
            })),
          // 账目对账：最近 10 轮各改了哪些硬数值，和当时生效的指令
          ledger: await (async () => {
            const ledgerStart = effectiveTurns(upto).slice(-LEDGER_TURNS)[0]?.seq ?? 0;
            const base = await this.snapshotFor(id, meta, upto, ledgerStart);
            return buildLedger(base, upto);
          })(),
          unsettled: record.unsettled ?? null,
          choices: record.choices ?? [],
          usage: record.usage ?? null,
          totalUsage: {
            inputTokens: 0,
            outputTokens: 0,
            ...total,
            turns: usageTurns.length,
            cacheComplete:
              usageTurns.length > 0 && usageTurns.every((t) => cacheComplete.has(t.seq)),
          },
          cacheComplete: cacheComplete.has(seq),
          prefixTokens,
          prompt,
          prompts,
          rebuildError,
        },
      };
    });
  }

  /**
   * 上下文查看器的「存为评测用例」：截出第 seq 轮之前的世界和回合日志、这一轮的输入，
   * 连同当时的回复构建成用例草稿 JSON 返回给网页下载；补上期望后可放进 tools/evals/ 进测评
   */
  evalDraft(id: string, seq: number): Promise<Reply> {
    return this.locks.run(id, async (): Promise<Reply> => {
      const { meta, records } = await this.reader.load(id);
      const record = records[seq];
      const effective = effectiveTurns(records);
      if (
        record?.kind !== "turn" ||
        (!effective.includes(record) &&
          !effective.some((turn) => originalTurnSeq(turn, records) === seq))
      ) {
        return { status: 404, body: { error: `没有第 ${seq} 轮` } };
      }
      if (record.replaces !== undefined) {
        const originalSeq = originalTurnSeq(record, records);
        const alternative = `/api/saves/${id}/turns/${originalSeq}/eval-case`;
        return {
          status: 409,
          body: {
            error: `第 ${seq} 轮是按账目改写，当前评测器只支持普通回合。请改为导出原第 ${originalSeq} 轮：${alternative}`,
            originalSeq,
            alternative,
          },
        };
      }
      const input = TurnInputSchema.safeParse(record.input);
      if (!input.success) return { status: 400, body: { error: "这一轮的玩家输入格式不对" } };
      const before = records.slice(0, seq);
      const ask = { input: input.data };
      const world = await this.worldAt(id, meta, before);
      const opening = openingPremise(
        meta.opening,
        meta.startLocation,
        openingContextOf(world, meta.startTime),
      );
      const caseId = `playtest-${id}-${seq}`;
      const draft = {
        id: caseId,
        title: `试玩「${meta.title}」第 ${seq} 轮：写清这一轮哪里不对`,
        tags: ["playtest"],
        setup: {
          snapshot: { ...(opening ? { opening } : {}), world, records: before },
        },
        ...ask,
        expect: {},
        rubric: [],
        actual: {
          text: stripSpeechMarks(record.text),
          commands: record.commands,
          dropped: record.dropped,
          choices: record.choices ?? [],
        },
      };
      return { status: 200, body: { id: caseId, fileName: `${caseId}.json`, draft } };
    });
  }

  /**
   * 导出单个存档的脱敏诊断快照（无需打开剧透开关）：
   * 包含全部世界状态切片（35+ 子系统）、聚合核心状态、最近 N 轮全链路记录（含检定/骰子/召回/检索/守则提醒/抽取考量）、
   * 界面操作、当前活跃报价与挂起断点，勾选时还附带最后一轮全阶段提示词，覆盖全游戏各类 bug 排查。
   */
  diagnostics(
    id: string,
    options: {
      readonly turns?: number;
      readonly includeThought?: boolean;
      readonly includePrompt?: boolean;
      readonly includeWorldState?: boolean;
    } = {},
  ): Promise<Record<string, unknown>> {
    return this.locks.run(id, async () => {
      const { meta, world, records, steps } = await this.reader.load(id);
      const runtime = this.runtime(meta);
      const view = projectState(world, records, runtime.data);
      const clock = worldRules.WorldClockStateSchema.safeParse(stateOf(world, "world"));
      const commerce = commerceRules.CommerceStateSchema.safeParse(
        stateOf(world, "commerce") ?? {},
      );
      const { checkpoint: storedCheckpoint, checkpointError } = await this.checkpointState(id, {
        meta,
        world,
        records,
      });
      const checkpoint =
        storedCheckpoint && storedCheckpoint.baseVersion === logVersion(records)
          ? checkpointSummaryOf(storedCheckpoint)
          : null;

      const limit = Math.max(1, Math.min(30, Math.floor(options.turns ?? 10)));
      const includeThought = options.includeThought !== false;
      const includePrompt = options.includePrompt === true;
      const includeWorldState = options.includeWorldState !== false;
      const turns = effectiveTurns(records);
      const recent = turns.slice(-limit);
      const slicedTurns = includePrompt
        ? await Promise.all(
            recent.map((t) => (steps.has(t.seq) ? this.reader.withSteps(id, t) : t)),
          )
        : recent;
      let voidedCount = 0;
      let actionCount = 0;
      for (const rec of records) {
        if (rec.kind === "action") actionCount += 1;
        else if (rec.kind === "void") voidedCount += 1;
      }
      const firstSeq = slicedTurns[0]?.seq ?? 0;
      const recentActions = records
        .map((rec, seq) => ({ rec, seq }))
        .filter(
          (entry): entry is { rec: ActionRecord; seq: number } =>
            entry.seq >= Math.max(0, firstSeq - 5) && entry.rec.kind === "action",
        )
        .map(({ rec, seq }) => ({
          seq,
          at: rec.at,
          action: rec.action,
          notes: rec.notes,
          commands: rec.commands,
        }));

      const recentTurns = slicedTurns.map((t) => ({
        seq: t.seq,
        at: t.at,
        ooc: t.ooc ?? false,
        draft: t.draft ?? false,
        scene: t.scene ?? null,
        title: t.title ?? null,
        input: t.input,
        read: t.read ?? null,
        ruling: t.ruling ?? null,
        decided: t.decided ?? [],
        commands: t.commands,
        dropped: t.dropped,
        considered: t.considered ?? [],
        flags: t.flags ?? [],
        notes: t.notes ?? [],
        unsettled: t.unsettled ?? null,
        recalled: t.recalled ?? [],
        expanded: t.expanded ?? [],
        retrieval: t.retrieval ?? null,
        offscreenSkip: t.offscreenSkip ?? null,
        offscreen: t.offscreen ?? null,
        summary: t.summary ?? null,
        closeup: t.closeup ?? null,
        clutch: t.clutch ?? false,
        choices: t.choices ?? [],
        modules: t.modules ?? [],
        usage: t.usage ?? null,
        budget: t.budget ?? null,
        text: stripSpeechMarks(t.text),
        ...(includePrompt && t.generationSteps !== undefined
          ? {
              generationSteps: t.generationSteps.map(({ thought, ...step }) => ({
                ...step,
                ...(!includeThought && step.output !== undefined
                  ? { output: extractThoughtFromText(step.output).body }
                  : {}),
                ...(includeThought && thought !== undefined ? { thought } : {}),
              })),
            }
          : {}),
        ...(includeThought && t.thought !== undefined ? { thought: t.thought } : {}),
      }));

      let lastTurnStages: StagePrompt[] | undefined;
      let lastTurnMessages: readonly LlmMessage[] | undefined;
      let promptRebuildError: string | null = null;
      const lastTurn = slicedTurns[slicedTurns.length - 1];
      if (includePrompt && lastTurn) {
        try {
          const before = records.slice(0, originalTurnSeq(lastTurn, records));
          const previous = await this.worldAt(id, meta, before);
          const result = turnPrompts(lastTurn, records, previous, meta, runtime.data);
          lastTurnStages = result.prompts;
          lastTurnMessages = result.prompts.findLast((p) => p.stage === "narrate")?.messages;
          promptRebuildError = result.rebuildError;
        } catch (error) {
          promptRebuildError = error instanceof Error ? error.message : String(error);
        }
      }

      const hereDest = view.travel.destinations.find((d) => d.here);
      const activeSessions = commerce.success
        ? Object.values(commerce.data.sessions).filter((s) =>
            ["active", "paused"].includes(s.status),
          )
        : [];
      const eddies =
        typeof (stateOf(world, "economy") as { eddies?: unknown } | undefined)?.eddies === "number"
          ? (stateOf(world, "economy") as { eddies: number }).eddies
          : 0;

      return {
        meta: {
          id,
          title: meta.title,
          characterId: meta.characterId,
          createdAt: meta.createdAt,
          startTime: meta.startTime,
          opening: meta.opening ?? null,
          startLocation: meta.startLocation ?? null,
          characterName: view.character.name ?? null,
          loadouts: meta.loadouts ?? [],
          workshopPacks: (meta.workshopPacks ?? []).map((pack) => ({
            id: pack.id,
            title: pack.title,
            version: pack.version,
          })),
        },
        snapshot: {
          version: logVersion(records),
          totalTurns: view.totalTurns,
          totalRecords: records.length,
          actionCount,
          voidedCount,
          locationId: clock.success ? clock.data.location : null,
          locationName: hereDest?.name ?? null,
          gameTime: view.time.text,
          worldTimeMinutes: world.time,
          eddies,
          death: view.death !== null,
          ended: view.ended !== null,
          sliceKeys: Object.keys(world.slices).sort(),
        },
        checkpoint,
        checkpointError: checkpointError ?? null,
        reliability: this.deps.hub.diagnostics(id),
        commerce: {
          activeSessions,
        },
        ...(includeWorldState
          ? {
              worldState: {
                time: world.time,
                slices: world.slices,
              },
              characterMeta: meta.character ?? null,
              boardStart: meta.board ?? null,
            }
          : {}),
        recentActions,
        recentTurns,
        ...(lastTurnStages ? { lastTurnStages } : {}),
        ...(lastTurnMessages ? { lastTurnMessages } : {}),
        ...(promptRebuildError ? { promptRebuildError } : {}),
      };
    });
  }

  /** 叙事模型没配好时直接告诉玩家，不换别的服务商 */
  private async execute(
    run: TurnRun,
    models: LlmRouter | undefined,
    resolved: TextConnection | undefined,
    aux: TextConnection | undefined,
    world: WorldState,
    records: readonly LogRecord[],
    data: Readonly<Record<string, unknown>>,
    plan: NarratorPlan,
    opening: string | undefined,
    startTime: number,
    offscreen: OffscreenPace | undefined,
    encounters?: travelRules.EncounterPace,
    startLocation?: string | undefined,
    checkpoint?: TurnCheckpoint | undefined,
    prefix: readonly VoidRecord[] = [],
  ): Promise<void> {
    const { hub } = this.deps;
    const signal = run.controller.signal;
    let latestCheckpoint = checkpoint;
    let redact: (text: string) => string;
    let trace: GenerationTrace;
    try {
      redact = await this.deps.config.redactor();
      trace = new GenerationTrace(await this.deps.config.secrets(), (event) =>
        hub.push(run, event),
      );
    } catch {
      hub.push(run, {
        type: "error",
        message: "无法读取本地模型配置，本轮未提交。请检查连接设置和站点存储。",
        retryable: false,
      });
      this.backgroundWorker.schedule(run.saveId);
      return;
    }
    this.generationTraces.set(run.turnId, trace);
    // 不推进断点阶段，只补存本次失败/停止前已经收到的过程。
    const preserveTrace = async () => {
      if (!latestCheckpoint || !this.deps.checkpoints || trace.values().length === 0) return;
      try {
        await this.locks.run(run.saveId, async () => {
          const active = hub.running(run.saveId);
          if (active && active !== run) return;
          const stored = await this.deps.checkpoints?.get(run.saveId);
          if (
            !stored ||
            stored.baseVersion !== run.baseVersion ||
            stored.turnId !== latestCheckpoint?.turnId ||
            stored.inputKey !== latestCheckpoint?.inputKey ||
            stored.updatedAt !== latestCheckpoint?.updatedAt
          )
            return;
          await this.deps.checkpoints?.save(
            run.saveId,
            {
              ...stored,
              generationSteps: trace.values(),
            },
            stored,
          );
        });
      } catch (error) {
        this.deps.log(
          `生成过程补存失败，原有断点仍保留：${redact(error instanceof Error ? error.message : String(error))}`,
        );
      }
    };
    run.restoredStage = checkpoint?.stage;
    const connections = checkpoint?.connections ?? turnConnections(resolved, aux);
    try {
      const narratorModel = resolved?.profile.model;
      const auxModel = aux?.profile.model;
      const stageModel = (stage: TurnStage, label: string): string | undefined => {
        switch (stage) {
          case "narrate":
            return narratorModel;
          case "extract":
          case "repair":
          case "offscreen":
          case "summary":
            return auxModel;
          case "prepare":
            return label === "世界规划" ? auxModel : undefined;
          case "commit":
            return undefined;
        }
      };
      const snapshot = (step: GenerationStep) => {
        if (run.finishedAt !== null) return;
        const model = step.model ?? stageModel(step.stage, step.label);
        trace.snapshot({ ...step, ...(model ? { model } : {}) });
      };
      for (const step of checkpoint?.generationSteps ?? []) snapshot(step);
      const [embedder, reranker] =
        !models || plan.input.mode === "ooc"
          ? [undefined, undefined]
          : await Promise.all([
              models.resolveEmbedder((msg) => this.deps.log(msg), {
                saveId: run.saveId,
                cache: this.deps.embeddingCache,
              }),
              models.resolveReranker((msg) => this.deps.log(msg)),
            ]);
      const [preset, worldbooks] = await Promise.all([
        this.deps.presets?.active(),
        this.deps.worldbooks?.active(),
      ]);
      if (signal.aborted) throw new NarratorAbortedError("已停止");
      const result = await runNarratorTurn(
        {
          llm: frozenTextClient(resolved, aux),
          embedder,
          reranker,
          contextWindow: resolved?.profile.contextWindow,
          maxOutputTokens: resolved?.profile.maxOutputTokens,
          auxContextWindow: aux?.profile.contextWindow,
          auxMaxOutputTokens: aux?.profile.maxOutputTokens,
          turnId: run.turnId,
          rng: this.deps.rng,
          data,
          opening: openingPremise(opening, startLocation, openingContextOf(world, startTime)),
          startTime,
          offscreen: OFFSCREEN_PACE_SCENES[offscreen ?? "normal"],
          deferOffscreen: true,
          encounters: travelRules.ENCOUNTER_PACE_FACTORS[encounters ?? "normal"],
          // 本轮开始前读取一次预设与世界书；生成途中切换开关，不改变这一轮已经选定的内容。
          preset,
          worldbooks,
          signal,
          saveId: run.saveId,
          baseVersion: run.baseVersion,
          checkpoint,
          onCheckpoint: async (cp) => {
            if (signal.aborted) throw new NarratorAbortedError("已停止");
            const safeCheckpoint = {
              ...cp,
              ...(connections ? { connections } : {}),
              regenerateFrom: run.regenerateFrom,
              generationSteps: trace.values(),
            };
            if (!this.deps.checkpoints) return;
            try {
              await this.deps.checkpoints.save(
                run.saveId,
                safeCheckpoint,
                latestCheckpoint ?? null,
              );
            } catch (cause) {
              if (
                cause instanceof CheckpointConflictError ||
                cause instanceof SaveOwnershipError ||
                cause instanceof SaveMovedError
              )
                throw cause;
              const error = new CheckpointWriteError(cause);
              this.deps.log(`断点保存失败（${cp.stage}）：${redact(error.message)}`);
              throw error;
            }
            latestCheckpoint = safeCheckpoint;
          },
          onGenerationStep: snapshot,
          onGenerationDelta: (delta) => {
            if (run.finishedAt === null) trace.delta(delta);
          },
          onText: (text) => hub.push(run, { type: "text", text }),
          onThought: (text) => hub.push(run, { type: "thought", text }),
          onStage: (info) => {
            const model = stageModel(info.stage, info.label);
            hub.push(run, { type: "stage", ...info, ...(model ? { model } : {}) });
          },
          onBoost: (boost) => hub.push(run, { type: "boost", ...boost }),
        },
        world,
        records,
        plan,
      );
      if (signal.aborted) throw new NarratorAbortedError("已停止");
      if (result.kind === "blocked") {
        trace.finish("blocked", result.reason);
        await preserveTrace();
        hub.push(run, { type: "blocked", reason: redact(result.reason) });
        return;
      }
      const { turn } = result;
      if (prefix.length && (turn.draft || turn.unsettled !== undefined)) {
        throw new NarratorStageError("narrate", "重发结果未定稿，原回合和后续操作均已保留。", true);
      }
      const usage = reportedUsage(
        trace.values(),
        addUsage(addUsage(turn.usage, turn.auxUsage), turn.repairUsage),
      );
      hub.push(run, {
        type: "stage",
        stage: "commit",
        label: "写入回合日志",
        detail: "保存世界状态与快照",
      });
      const commitStep: GenerationStep = {
        id: `commit-${run.turnId}`,
        stage: "commit",
        label: "写入回合日志",
        status: "running",
        startedAt: Date.now(),
      };
      trace.snapshot(commitStep);
      const saved = await this.commit(
        run,
        plan,
        turn,
        usage,
        world,
        data,
        trace,
        latestCheckpoint,
        prefix,
      );
      if (turn.repairs > 0) {
        this.deps.log(`存档 ${run.saveId} 第 ${saved.seq} 轮修了 ${turn.repairs} 次指令格式`);
      }
      hub.push(run, {
        type: "done",
        seq: saved.seq,
        version: saved.version,
        outcome: turn.draft
          ? "draft"
          : turn.unsettled !== undefined
            ? "unsettled"
            : turn.ooc
              ? "ooc"
              : "complete",
        ...(usage ? { usage } : {}),
      });
      if (embedder && !turn.draft && !turn.ooc) {
        void this.prewarmEmbeddings(
          run.saveId,
          embedder,
          turn.world,
          [...records, saved.record],
          turn.budget.window,
        );
      }
    } catch (error) {
      trace.finish(
        signal.aborted || error instanceof NarratorAbortedError || error instanceof AbortedError
          ? "stopped"
          : error instanceof NarratorBlockedError
            ? "blocked"
            : "error",
        error instanceof Error ? error.message : String(error),
      );
      await preserveTrace();
      const savedHint = latestCheckpoint
        ? `（最近成功保存：${latestCheckpoint.stage === "extracted" ? "同步状态" : latestCheckpoint.stage === "narrated" ? "完整正文" : "准备上下文"}阶段；可从该断点继续）`
        : "";
      if (
        !signal.aborted &&
        (error instanceof UpstreamError ||
          error instanceof NarratorStageError ||
          error instanceof NarratorIncompleteReplyError ||
          error instanceof NarratorContextError)
      ) {
        this.deps.log(`生成失败（${run.lastStage ?? "未知阶段"}）：${redact(error.message)}`);
      }
      if (
        error instanceof NarratorAbortedError ||
        error instanceof AbortedError ||
        signal.aborted
      ) {
        hub.push(run, { type: "stopped" });
      } else if (error instanceof CheckpointWriteError) {
        hub.push(run, {
          type: "error",
          code: error.code,
          message: `${error.message}${savedHint}`,
          retryable: false,
        });
      } else if (error instanceof NarratorBlockedError) {
        hub.push(run, { type: "blocked", reason: `${redact(error.message)}${savedHint}` });
      } else if (
        error instanceof NarratorStageError ||
        error instanceof NarratorIncompleteReplyError
      ) {
        hub.push(run, {
          type: "error",
          message:
            error instanceof NarratorIncompleteReplyError
              ? `${redact(error.message)}${savedHint}`
              : redact(error.message),
          retryable: error.retryable,
        });
      } else if (error instanceof NarratorContextError) {
        hub.push(run, {
          type: "error",
          message: `${redact(error.message)}${savedHint}`,
          retryable: false,
        });
      } else if (error instanceof NarratorEmptyReplyError) {
        hub.push(run, {
          type: "error",
          message: `${redact(error.message)}${savedHint}`,
          retryable: true,
        });
      } else if (error instanceof UpstreamError) {
        hub.push(run, {
          type: "error",
          message: `${run.lastStage === "extract" ? "同步状态失败：" : ""}${redact(error.message)}${savedHint}`,
          retryable: error.retryable,
        });
      } else if (
        error instanceof VersionMovedError ||
        error instanceof SaveMovedError ||
        error instanceof CheckpointConflictError ||
        error instanceof SaveOwnershipError ||
        error instanceof DuplicateRequestError
      ) {
        // 写回前核对没通过：什么都没写，不自动重试，原因直接告诉玩家
        hub.push(run, { type: "error", message: error.message, retryable: false });
      } else {
        this.deps.log(
          `回合出错：${redact(error instanceof Error ? (error.stack ?? error.message) : String(error))}`,
        );
        hub.push(run, {
          type: "error",
          message: `生成时出错，详情见后端日志${savedHint}`,
          retryable: latestCheckpoint !== undefined,
        });
      }
    } finally {
      this.generationTraces.delete(run.turnId);
      this.backgroundWorker.schedule(run.saveId);
    }
  }

  private commit(
    run: TurnRun,
    plan: NarratorPlan,
    turn: NarratorTurn,
    usage: TurnUsage | undefined,
    before: WorldState,
    data: Readonly<Record<string, unknown>>,
    trace: GenerationTrace,
    checkpoint: TurnCheckpoint | undefined,
    prefix: readonly VoidRecord[],
  ): Promise<{ seq: number; version: number; record: TurnRecord }> {
    const { saves } = this.deps;
    return this.locks.run(run.saveId, async () => {
      // 写回前核对（第 4 项）：等锁期间玩家可能点了停止，或者这一轮已经结束、被新的一轮顶掉
      if (run.controller.signal.aborted) throw new NarratorAbortedError("已停止");
      if (run.finishedAt !== null || this.deps.hub.running(run.saveId) !== run) {
        throw new VersionMovedError("这一轮已经结束或被新的一轮顶掉，没有保存");
      }
      // 物理基线用于 CAS；候选日志序号必须跳过同批撤销的记录。
      const seq = run.baseVersion + prefix.length;
      const media = turn.draft
        ? []
        : collectPresentedContentMedia(before, turn.world, turn.commands, data);
      let imageContext: ReturnType<typeof buildImageSceneContext> | undefined;
      try {
        imageContext = buildImageSceneContext(turn.world, [], data, turn.text);
      } catch (error) {
        this.deps.log(
          `存档 ${run.saveId} 第 ${seq} 轮的配图场景记录失败，配图将仅依据正文：${error instanceof Error ? error.message : String(error)}`,
        );
      }
      const record: TurnRecord = {
        kind: "turn",
        seq,
        at: this.deps.clock.now().toISOString(),
        requestId: run.requestId,
        baseVersion: run.baseVersion,
        input: plan.input,
        commands: [...turn.commands],
        dropped: [...turn.dropped],
        text: turn.text,
        generationSteps: trace.values().map((step) =>
          step.stage === "commit" && step.status === "running"
            ? {
                ...step,
                status: "complete",
                finishedAt: Date.now(),
                result: `回合 ${seq} 已保存`,
              }
            : step,
        ),
        ...(turn.thought ? { thought: turn.thought } : {}),
        ...(media.length ? { media } : {}),
        ...(imageContext ? { imageContext } : {}),
        patches: [...turn.patches],
        ...(turn.read !== undefined ? { read: turn.read } : {}),
        ...(turn.choices.length > 0 ? { choices: [...turn.choices] } : {}),
        ...(turn.clutch ? { clutch: true } : {}),
        scene: turn.scene,
        ...(turn.title !== undefined ? { title: turn.title } : {}),
        ...(turn.closeup !== undefined ? { closeup: turn.closeup } : {}),
        ...(turn.ooc ? { ooc: true } : {}),
        ...(turn.notes.length > 0 ? { notes: [...turn.notes] } : {}),
        ...(turn.unsettled !== undefined ? { unsettled: turn.unsettled } : {}),
        ...(turn.draft ? { draft: true as const } : {}),
        ...(turn.considered.length > 0 ? { considered: [...turn.considered] } : {}),
        ...(turn.ruling !== undefined ? { ruling: turn.ruling } : {}),
        ...(turn.flags.length > 0 ? { flags: [...turn.flags] } : {}),
        ...(turn.offscreen !== undefined ? { offscreen: turn.offscreen } : {}),
        ...(turn.offscreenSkip !== undefined ? { offscreenSkip: turn.offscreenSkip } : {}),
        ...(turn.summary !== undefined ? { summary: turn.summary } : {}),
        ...(turn.background ? { background: turn.background } : {}),
        ...(turn.decided.length > 0 ? { decided: [...turn.decided] } : {}),
        ...(turn.recalled.length > 0
          ? { recalled: turn.recalled.map((m) => ({ id: m.id, title: m.title, text: m.text })) }
          : {}),
        ...(turn.expanded.length > 0
          ? { expanded: turn.expanded.map((m) => ({ id: m.id, title: m.title, text: m.text })) }
          : {}),
        ...(turn.retrieval !== undefined
          ? {
              retrieval: {
                triggers: [...turn.retrieval.triggers],
                top: turn.retrieval.top.map((t) => ({ ...t })),
                fallback: [...turn.retrieval.fallback],
              },
            }
          : {}),
        budget: {
          ...turn.budget,
          sources: turn.budget.sources?.map((source) => ({ ...source })),
          parts: turn.budget.parts.map((p) => ({ ...p })),
          cuts: [...turn.budget.cuts],
        },
        ...(turn.modules.length > 0 ? { modules: [...turn.modules] } : {}),
        ...(usage ? { usage } : {}),
      };
      run.committing = true;
      await saves.appendManyAt(
        run.saveId,
        run.baseVersion,
        [...prefix.map(serializeRecord), serializeRecord(record)],
        {
          clearCheckpoint: checkpoint,
          requestId: run.requestId,
        },
      );
      for (const step of record.generationSteps ?? []) {
        if (step.stage === "commit" && step.id === `commit-${run.turnId}`) trace.snapshot(step);
      }
      if (checkpoint) await this.clearDetachedCheckpoint(run.saveId, checkpoint);
      const version = seq + 1;
      await this.maybeSnapshot(run.saveId, version);
      return { seq, version, record };
    });
  }

  /** 断点只是续跑缓存：落盘成功后清断点失败不能把已保存的操作误报为失败。 */
  private async clearDetachedCheckpoint(id: string, checkpoint: TurnCheckpoint): Promise<void> {
    if (this.deps.saves.atomicCheckpoints) return;
    try {
      await this.deps.checkpoints?.clear(id, checkpoint);
    } catch (error) {
      this.deps.log(
        `存档 ${id} 的记录已保存，但清理旧断点失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** 快照只是缓存：失败不能把已经落盘的操作误报为失败。调用方持有这个存档的锁。 */
  private async maybeSnapshot(id: string, version: number): Promise<void> {
    if (version % SNAPSHOT_EVERY !== 0) return;
    try {
      // 另一页可能在日志落盘后又提交了一步，快照版本必须与实际重建的状态一致。
      const { world, records } = await this.load(id);
      await this.deps.saves.writeSnapshot(id, { nextSeq: logVersion(records), world });
    } catch (error) {
      this.deps.log(
        `存档 ${id} 的回合已保存，但自动快照创建失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** 选一个位于指定记录区间及之前（且不晚于 maxSeq）的最新有效快照；没有时退回初始世界 */
  private async snapshotFor(
    id: string,
    meta: SaveMeta,
    records: readonly LogRecord[],
    maxSeq?: number,
  ): Promise<Snapshot> {
    const runtime = this.runtime(meta);
    const all = await this.reader.snapshots(id, meta, records);
    const eligible = maxSeq === undefined ? all : all.filter((s) => s.nextSeq <= maxSeq);
    const snapshot = pickSnapshot(eligible, records) ?? {
      nextSeq: 0,
      world: newGameWorld(meta, runtime.content),
    };
    validateCurrentWorld(snapshot.world);
    return snapshot;
  }

  /** 从适用于这段日志的快照重建世界；调用方持有这个存档的锁 */
  private async worldAt(
    id: string,
    meta: SaveMeta,
    records: readonly LogRecord[],
  ): Promise<WorldState> {
    return replay(await this.snapshotFor(id, meta, records), records);
  }

  /** 回合落盘后的后台异步向量预热：不持存档锁，新一轮提交时立即中止，提前缓存新增记忆文档向量 */
  private async prewarmEmbeddings(
    saveId: string,
    embedder: Embedder,
    world: WorldState,
    records: readonly LogRecord[],
    window: number,
  ): Promise<void> {
    this.cancelPrewarm(saveId);
    const controller = new AbortController();
    this.prewarmControllers.set(saveId, controller);
    try {
      const budget = contextBudget(window);
      const hot = historyTurns(
        memoryRules.memoryRecords(world, records),
        budget.parts.history,
        historyMaxFor(window, HISTORY_TURNS),
        historyStrideFor(window),
      );
      const pool = memoryPool(
        world,
        records,
        hot,
        budget.parts.recap,
        "",
        sceneMemoryContext(world)?.covered,
      );
      if (pool.length === 0 || controller.signal.aborted) return;
      const docTexts = pool.map(memoryDocument);
      await embedder.embed(docTexts, { task: "document", signal: controller.signal });
    } catch {
      // 后台预热完全尽力而为，取消或失败静默忽略，不影响玩家体验
    } finally {
      if (this.prewarmControllers.get(saveId) === controller) {
        this.prewarmControllers.delete(saveId);
      }
    }
  }

  /** 调用方持有这个存档的锁 */
  private async load(id: string): Promise<Loaded> {
    return this.reader.load(id);
  }
}

/** 上下文查看器里一步的提示词 */
interface StagePrompt {
  readonly stage: "prepare" | "narrate" | "extract" | "offscreen" | "summary";
  readonly source: "recorded" | "rebuilt";
  readonly stepId?: string;
  readonly usage?: TurnUsage | undefined;
  readonly estimatedInputTokens?: number | undefined;
  readonly label: string;
  readonly messages: LlmMessage[];
  readonly modules: string[];
  readonly chars: number;
}

const recordedMessage = z.object({
  role: z.enum(["system", "user", "assistant"]),
  content: z.string(),
  schemaFallbackContent: z.string().optional(),
  contextSource: z.enum(["builtin-recap", "builtin-recent"]).optional(),
});

function recordedPrompts(turn: TurnRecord): StagePrompt[] {
  const prompts: StagePrompt[] = [];
  for (const step of turn.generationSteps ?? []) {
    const stage = step.stage;
    if (
      !step.input ||
      (stage !== "prepare" &&
        stage !== "narrate" &&
        stage !== "extract" &&
        stage !== "offscreen" &&
        stage !== "summary")
    )
      continue;
    try {
      const parsed = z
        .object({ messages: z.array(recordedMessage).min(1) })
        .safeParse(JSON.parse(step.input));
      if (!parsed.success) continue;
      const messages = parsed.data.messages.map(
        ({ role, content, contextSource, schemaFallbackContent }) => ({
          role,
          content,
          ...(contextSource ? { contextSource } : {}),
          ...(schemaFallbackContent !== undefined ? { schemaFallbackContent } : {}),
        }),
      );
      prompts.push({
        stage,
        source: "recorded",
        stepId: step.id,
        label: step.label,
        messages,
        modules: stage === "narrate" ? (turn.modules ?? []) : [],
        chars: messages.reduce((sum, m) => sum + m.content.length, 0),
        usage: step.usage,
        estimatedInputTokens: step.estimatedInputTokens,
      });
    } catch {
      // 旧步骤可能只存了文字说明。缺失的阶段另行标明重建来源。
    }
  }
  return prompts;
}

function turnPrompts(
  turn: TurnRecord,
  records: readonly LogRecord[],
  world: WorldState,
  meta: SaveMeta,
  data: Readonly<Record<string, unknown>>,
) {
  const prompts = recordedPrompts(turn);
  const missing = (stage: StagePrompt["stage"]) => !prompts.some((p) => p.stage === stage);
  const add = (
    stage: StagePrompt["stage"],
    label: string,
    built: { messages: readonly LlmMessage[]; modules: readonly string[] },
  ) => {
    const item: StagePrompt = {
      stage,
      label,
      source: "rebuilt",
      messages: [...built.messages],
      modules: [...built.modules],
      chars: built.messages.reduce((n, m) => n + m.content.length, 0),
    };
    if (stage === "narrate") prompts.unshift(item);
    else prompts.push(item);
  };
  let rebuildError: string | null = null;
  try {
    if (turn.replaces !== undefined) {
      const previous = records[turn.replaces];
      if (previous?.kind !== "turn") throw new Error("改写前的回合记录不存在");
      if (missing("narrate")) rebuildError = "这条历史改写没有保存原始提示词。";
    } else {
      const before = records.slice(0, turn.seq);
      const plan: NarratorPlan = { kind: "action", input: TurnInputSchema.parse(turn.input) };
      const extras = {
        data,
        startTime: meta.startTime,
        decided: turn.decided,
        recalled: [...(turn.recalled ?? []), ...(turn.expanded ?? [])],
      };
      if (missing("narrate"))
        add(
          "narrate",
          "生成正文",
          buildNarratorPrompt(world, before, plan, {
            ...extras,
            opening: openingPremise(
              meta.opening,
              meta.startLocation,
              openingContextOf(world, meta.startTime),
            ),
            history: turn.budget?.history,
            recapTokens: turn.budget?.recapTokens,
          }),
        );
      if (!turn.ooc && !turn.draft && missing("extract"))
        add("extract", "同步状态", buildExtractPrompt(world, before, plan, extras, turn.text));
      for (const stage of ["offscreen", "summary"] as const) {
        const saved = turn[stage];
        if (!saved || !missing(stage)) continue;
        add(stage, stage === "summary" ? "场景摘要" : "场外推演", {
          messages: [
            { role: "system", content: stage === "summary" ? SUMMARY_SYSTEM : OFFSCREEN_SYSTEM },
            { role: "user", content: saved.prompt },
            { role: "assistant", content: saved.reply },
          ],
          modules: [],
        });
      }
    }
  } catch (error) {
    rebuildError = error instanceof Error ? error.message : String(error);
  }
  return { prompts, rebuildError };
}

function sharedPrefixTokens(
  previous: readonly LlmMessage[],
  current: readonly LlmMessage[],
): number {
  let tokens = 0;
  for (const [i, message] of current.entries()) {
    const prior = previous[i];
    if (!prior || message.role !== prior.role) break;
    if (message.content !== prior.content) {
      let at = 0;
      while (at < message.content.length && message.content[at] === prior.content[at]) at++;
      tokens += estimateTokens(message.content.slice(0, at));
      break;
    }
    tokens += estimateTokens(message.content);
  }
  return tokens;
}

/** 夜之城难度死亡后重来：基于哪个日志版本 */
export const RestartRequestSchema = z.object({ baseVersion: z.number().int().min(0) });

/** 重新生成最后一轮：基于哪个日志版本 */
/** 手机私信直聊最多等这么久 */
const PHONE_CHAT_TIMEOUT_MS = 45_000;

export const RegenerateRequestSchema = z.object({ baseVersion: z.number().int().min(0) });

/** 删楼 / 撤销到指定回合之前：fromSeq 缺省时删除最后一楼 */
export const UndoTurnRequestSchema = z.object({
  baseVersion: z.number().int().min(0),
  fromSeq: z.number().int().min(0).optional(),
});

/** 跳过自动状态同步，直接保存已生成的断点正文 */
export const CommitCheckpointManualSchema = z.object({
  baseVersion: z.number().int().min(0),
});

/** 手动调整/修复世界变量 */
export const ManualPatchRequestSchema = z.object({
  requestId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{8,64}$/, "requestId 只能是 8–64 位字母、数字、- 或 _"),
  baseVersion: z.number().int().min(0),
  time: z.number().int().optional(),
  slices: z.record(z.string(), z.unknown()).optional(),
  note: z.string().trim().max(120).optional(),
});

/** 角色死了、或玩家给故事收了尾，就不能再提交回合和操作 */
function deathBlock(
  world: WorldState,
  records: readonly LogRecord[],
  version: number,
  data: Readonly<Record<string, unknown>>,
): Reply | undefined {
  const { death, ended } = projectState(world, records, data);
  if (ended) {
    return {
      status: 409,
      body: { error: "这个角色的故事已经结束，只能回看", ended, version },
    };
  }
  if (!death) return undefined;
  return {
    status: 409,
    body: {
      error: death.canRestart
        ? "角色已经死亡：可以从这个场景开头重来一次"
        : "角色已经死亡，这份存档到此为止，只能回看",
      death,
      version,
    },
  };
}
