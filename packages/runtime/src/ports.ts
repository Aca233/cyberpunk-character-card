import {
  type GenerationStep,
  type ParsedLog,
  type SaveMeta,
  type Snapshot,
  type Storage,
  type TurnCheckpoint,
  TurnCheckpointSchema,
} from "@cp/core";
import { z } from "zod";

/**
 * 存储接口：本地工具可用文件版 DocStore，纯前端运行时使用 IndexedDB。
 * 这个文件和它引用的东西不能依赖 Node，浏览器里也要能用
 */

/**
 * 按路径存取整份文本，路径用 / 分隔，例如 characters/c-1.json、presets/active.json、config.json。
 * 角色卡、预设、模型配置、评测草稿都存在这上面
 */
export interface DocStore {
  /** folder 下一层的文件名（不含目录部分）；目录不存在时返回空数组 */
  list(folder: string): Promise<string[]>;
  /** 没有这个文件时返回 undefined */
  read(path: string): Promise<string | undefined>;
  /** 整份替换，不会留下写到一半的内容；secret 表示里面有密钥，只让当前用户能读 */
  write(path: string, text: string, options?: { readonly secret?: boolean }): Promise<void>;
  /** 删掉了返回 true，本来就没有返回 false */
  remove(path: string): Promise<boolean>;
  /** 仅玩家显式丢弃时使用。必须在同一事务确认仍是非文本损坏值，绝不删除正常断点。 */
  discardNonTextCheckpoint?(saveId: string): Promise<boolean>;
  /** 用上一份完整断点作条件；text 为 undefined 时只清除匹配的断点。 */
  writeCheckpoint?(
    saveId: string,
    text: string | undefined,
    expected: CheckpointExpectation,
  ): Promise<boolean>;
}

/** null 表示要求断点不存在。损坏数据只允许显式按原文清理，不能当作空槽覆盖。 */
export type CheckpointExpectation = TurnCheckpoint | null | { readonly corruptRaw: string };

export interface AppendOptions {
  /** 不传时必须没有断点，后台推演、手动重试等普通写入不能改变未完成回合的基线。 */
  readonly clearCheckpoint?: TurnCheckpoint | undefined;
  /** 本批最终提交的回合请求。 */
  readonly requestId?: string | undefined;
}

/** 列表只投影展示字段，不代表存档已通过当前结构校验。 */
export type SaveListMeta = Pick<SaveMeta, "title" | "characterId" | "createdAt" | "startTime"> & {
  readonly character?:
    | { readonly name: string; readonly alias: string; readonly origin: string }
    | undefined;
};

/** 只随轻日志返回的生成过程摘要；不属于可导入、导出的存档字段。 */
export interface PlayLogRow {
  readonly line: string;
  readonly count: number;
  readonly cacheComplete: boolean;
}

export function generationCacheComplete(steps: readonly GenerationStep[]): boolean {
  const calls = steps.filter(
    (step) =>
      step.input &&
      ((step.stage === "prepare" && step.label === "世界规划") ||
        ["narrate", "extract", "repair", "summary", "offscreen"].includes(step.stage)),
  );
  return calls.length > 0 && calls.every((step) => step.usage?.cachedInputTokens !== undefined);
}

/** 存档：meta、只追加的回合日志、快照 */
export interface SaveStorage extends Storage {
  /** 支持日志与断点同事务条件提交，不再做提交后清理。 */
  readonly atomicCheckpoints?: boolean;
  list(): Promise<string[]>;
  /** 仅读取列表展示字段，不触发迁移或完整读档。 */
  readSummary(id: string): Promise<SaveListMeta>;
  /** 已经有这个存档时抛 SaveExistsError */
  create(id: string, meta: SaveMeta): Promise<void>;
  /** 没有这个存档时抛 SaveNotFoundError */
  readMeta(id: string): Promise<SaveMeta>;
  /** 读取并严格解析完整日志；不完整或含未知字段时明确报错并保留原值。 */
  loadLog(id: string): Promise<ParsedLog>;
  /** 从已验证的日志前缀之后读取轻日志；需要完整内容时使用 readLog/loadLog。 */
  readLogTail?(id: string, fromSeq: number): Promise<readonly string[]>;
  /** 同一事务读取元信息和轻日志，绝不加载已分存的生成详情。 */
  readPlayTail?(
    id: string,
    fromSeq: number,
    includeSnapshots?: boolean,
  ): Promise<{ meta: SaveMeta; rows: readonly PlayLogRow[]; snapshots?: readonly Snapshot[] }>;
  /** 单条回合或后台记录；区分未记录与显式空数组，引用缺失或损坏时拒绝。 */
  readGenerationSteps?(id: string, seq: number): Promise<GenerationStep[] | undefined>;
  /** 导入新存档：meta、完整日志与快照必须一起提交；失败时不得留下可见的半份存档。 */
  createImported(
    id: string,
    meta: SaveMeta,
    lines: readonly string[],
    snapshot: Snapshot,
    options?: {
      readonly snapshots?: readonly Snapshot[];
      readonly checkpoint?: TurnCheckpoint;
    },
  ): Promise<void>;
  /**
   * 写回前的快照核对：确认日志现在正好有 seq 条记录，再追加这一行，核对和追加不可分
   * （IndexedDB 版在同一个事务里做）。条数不对时什么都不写，抛 SaveMovedError；不自动重试
   */
  appendAt(id: string, seq: number, line: string, options?: AppendOptions): Promise<void>;
  /** 同一次操作的多条记录：核对版本后全部写入，失败时不留下部分结果。 */
  appendManyAt(
    id: string,
    seq: number,
    lines: readonly string[],
    options?: AppendOptions,
  ): Promise<void>;
  /** 彻底删除整个存档（meta、日志、快照）；删掉了返回 true，本来就没有返回 false */
  remove(id: string): Promise<boolean>;
}

const SAVE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** 快照保留最近 10 个 */
export const SNAPSHOT_KEEP = 10;

/** 读快照时的格式校验；文件版和 IndexedDB 版共用 */
export const SnapshotFileSchema = z.strictObject({
  nextSeq: z.number().int().min(0),
  world: z.strictObject({ time: z.number().int(), slices: z.record(z.string(), z.unknown()) }),
});

/** 只携带可直接显示的完整性错误，不包含存档原文或模型响应。 */
export class SaveIntegrityError extends Error {
  override name = "SaveIntegrityError";
}

export class SaveNotFoundError extends Error {
  override name = "SaveNotFoundError";
}

export class SaveExistsError extends Error {
  override name = "SaveExistsError";
}

export class SaveOwnershipError extends Error {
  override name = "SaveOwnershipError";
  readonly code = "save_ownership_lost";
  constructor() {
    super("存档已由另一个标签页接管，此页面不能再写入。请在接管的页面继续游戏。");
  }
}

export class CheckpointConflictError extends Error {
  override name = "CheckpointConflictError";
  readonly code = "checkpoint_conflict";
  constructor() {
    super("未完成回合的断点已变化或与本次操作不匹配，未写入。请刷新后检查断点。");
  }
}

export class DuplicateRequestError extends Error {
  override name = "DuplicateRequestError";
  readonly code = "duplicate_request";
  constructor() {
    super("这次请求已经保存，未重复写入。请刷新存档后继续。");
  }
}

/** 比较整个断点，而不只比较阶段或毫秒时间戳：同阶段补写过程也会改变断点。 */
export function assertCheckpointMatches(
  id: string,
  raw: string | undefined,
  expected: CheckpointExpectation,
): void {
  if (expected === null) {
    if (raw !== undefined) throw new CheckpointConflictError();
    return;
  }
  if (typeof raw !== "string") throw new CheckpointConflictError();
  if ("corruptRaw" in expected) {
    if (raw !== expected.corruptRaw) throw new CheckpointConflictError();
    return;
  }
  if (expected.saveId !== id) throw new CheckpointConflictError();
  const serialized = JSON.stringify(expected);
  if (serialized === raw) return;
  // 续跑读取后 schema 会按字段定义重新排序，不能仅按原始 JSON 键的顺序比较。
  try {
    const stored = TurnCheckpointSchema.parse(JSON.parse(raw));
    if (
      JSON.stringify(stored) === JSON.stringify(TurnCheckpointSchema.parse(JSON.parse(serialized)))
    )
      return;
  } catch {
    // 不能将损坏断点当作匹配，也不把断点内容写进错误信息。
  }
  throw new CheckpointConflictError();
}

/** 续跑保留原 turnId（也是重演种子），只能推进同一存档、基线和输入的断点。 */
export function checkpointForWrite(
  id: string,
  text: string,
  expected: CheckpointExpectation,
): TurnCheckpoint {
  const next = TurnCheckpointSchema.parse(JSON.parse(text));
  if (
    next.saveId !== id ||
    (expected &&
      ("corruptRaw" in expected ||
        expected.turnId !== next.turnId ||
        expected.baseVersion !== next.baseVersion ||
        expected.inputKey !== next.inputKey ||
        expected.regenerateFrom !== next.regenerateFrom ||
        (expected.stage === "extracted" && next.stage !== "extracted") ||
        (expected.stage === "narrated" && next.stage === "prepared")))
  ) {
    throw new CheckpointConflictError();
  }
  return next;
}

/** 写回前核对发现存档在等待期间被改过（记录条数和预期不同）；这一次什么都没写 */
export class SaveMovedError extends Error {
  override name = "SaveMovedError";
  constructor(
    readonly expected: number,
    readonly actual: number,
  ) {
    super(`存档在生成期间被改动（应有 ${expected} 条记录，实际 ${actual} 条），这一轮没有保存`);
  }
}

export function isSaveId(id: string): boolean {
  return SAVE_ID.test(id);
}
