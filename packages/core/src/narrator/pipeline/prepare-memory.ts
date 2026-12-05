import type { AbortSignalLike, Embedder, Reranker } from "../../kernel/ports";
import { effectiveTurns } from "../../kernel/turnlog";
import { memoryRecords } from "../../systems/memory";
import {
  contextBudget,
  fitMemories,
  historyMaxFor,
  historyStrideFor,
  historyTurns,
  memoryTokens,
} from "../budget";
import { HISTORY_TURNS } from "../prompts";
import {
  cosineSimilarity,
  expandMemories,
  judgeCandidates,
  type MemoryEntry,
  memoryPool,
  scoreMemories,
} from "../retrieve";
import { JUDGE_RECALL_CANDIDATES, type JudgeShape, MAX_RECALL, type Memory } from "../stages";
import type { PrepareStageContext } from "./prepare-types";
import { NarratorAbortedError } from "./types";

const RERANK_TOP_K = 20;

async function computeVectorScores(
  embedder: Embedder | undefined,
  pool: readonly MemoryEntry[],
  queryText: string,
  signal?: AbortSignalLike,
): Promise<ReadonlyMap<string, number> | undefined> {
  if (signal?.aborted) throw new NarratorAbortedError("已停止生成");
  if (!embedder || pool.length === 0 || queryText.trim() === "") return undefined;
  const docTexts = pool.map((e) => `${e.title}\n${e.text}`.slice(0, 600));
  let qVectors: readonly (readonly number[])[];
  let docVectors: readonly (readonly number[])[];
  try {
    [qVectors, docVectors] = await Promise.all([
      embedder.embed([queryText], { signal, task: "query" }),
      embedder.embed(docTexts, { signal, task: "document" }),
    ]);
  } catch {
    if (signal?.aborted) throw new NarratorAbortedError("已停止生成");
    return undefined;
  }
  const qVec = qVectors[0];
  if (!qVec || qVec.length === 0) return undefined;
  const map = new Map<string, number>();
  for (let i = 0; i < pool.length; i++) {
    const entry = pool[i];
    const dVec = docVectors[i];
    if (!entry || !dVec || dVec.length !== qVec.length) continue;
    const sim = cosineSimilarity(qVec, dVec);
    if (sim > 0) map.set(entry.id, sim);
  }
  return map.size > 0 ? map : undefined;
}

async function computeRerankScores(
  reranker: Reranker | undefined,
  candidates: readonly MemoryEntry[],
  queryText: string,
  signal?: AbortSignalLike,
): Promise<ReadonlyMap<string, number> | undefined> {
  if (signal?.aborted) throw new NarratorAbortedError("已停止生成");
  if (!reranker || candidates.length === 0 || queryText.trim() === "") return undefined;
  const docs = candidates.map((e) => `${e.title}\n${e.text}`.slice(0, 600));
  let ranked: readonly { readonly index: number; readonly score: number }[];
  try {
    ranked = await reranker.rerank(queryText, docs, { signal });
  } catch {
    if (signal?.aborted) throw new NarratorAbortedError("已停止生成");
    return undefined;
  }
  const map = new Map<string, number>();
  for (const row of ranked) {
    const entry = candidates[row.index];
    if (!entry || !Number.isFinite(row.score)) continue;
    const clamped = Math.max(0, Math.min(1, row.score));
    if (clamped > 0) map.set(entry.id, clamped);
  }
  return map.size > 0 ? map : undefined;
}

/** 候选检索只产出记忆线索；向量或精排不可用时保留确定性检索。 */
export async function retrievePreparationMemories(ctx: PrepareStageContext) {
  const { deps, world, records, plan, legacyOoc, b } = ctx;
  if (deps.signal?.aborted) throw new NarratorAbortedError("已停止生成");
  const budget = contextBudget(deps.contextWindow);
  const historyStride = historyStrideFor(budget.window);
  const historyMax = historyMaxFor(budget.window, HISTORY_TURNS);
  const promptRecords = memoryRecords(world, records);
  const hot = historyTurns(promptRecords, budget.parts.history, historyMax, historyStride);
  const recapTokens = budget.parts.recap;
  const pool =
    plan.kind === "action" && !legacyOoc ? memoryPool(world, records, hot, recapTokens) : [];
  const lately = effectiveTurns(promptRecords)
    .slice(-2)
    .map((t) => t.text)
    .join("\n");
  let vectorScores: ReadonlyMap<string, number> | undefined;
  if (plan.kind === "action" && !legacyOoc && deps.embedder && pool.length > 0) {
    const label = "检索旧记忆（向量）";
    deps.onStage?.({
      stage: "prepare",
      label,
      detail: `匹配 ${pool.length} 条记忆片段`,
    });
    const step = b.beginStep("prepare", label);
    vectorScores = await computeVectorScores(deps.embedder, pool, plan.input.text, deps.signal);
    b.checkAborted();
    b.finishStep(step, "complete", {
      result: vectorScores
        ? `已匹配 ${pool.length} 条记忆片段，${vectorScores.size} 条获得向量相关度`
        : "未获得有效向量相关度，继续使用规则检索",
    });
  }
  const coarseForRerank =
    plan.kind === "action" && !legacyOoc && deps.reranker && pool.length > 0
      ? scoreMemories(pool, world, { input: plan.input.text, context: lately, vectorScores })
          .slice(0, RERANK_TOP_K)
          .map((s) => s.entry)
      : [];
  let rerankScores: ReadonlyMap<string, number> | undefined;
  if (coarseForRerank.length > 0) {
    const label = "精排旧记忆（重排）";
    deps.onStage?.({
      stage: "prepare",
      label,
      detail: `精排前 ${coarseForRerank.length} 条候选记忆`,
    });
    const step = b.beginStep("prepare", label);
    rerankScores = await computeRerankScores(
      deps.reranker,
      coarseForRerank,
      plan.input.text,
      deps.signal,
    );
    b.checkAborted();
    b.finishStep(step, "complete", {
      result: rerankScores
        ? `已精排 ${coarseForRerank.length} 条候选记忆，${rerankScores.size} 条获得重排相关度`
        : "未获得有效重排相关度，保留原有检索排序",
    });
  }
  const memories: Memory[] =
    plan.kind === "action"
      ? judgeCandidates(pool, world, {
          input: plan.input.text,
          context: lately,
          vectorScores,
          rerankScores,
        })
      : [];

  return {
    budget,
    historyStride,
    promptRecords,
    hot,
    recapTokens,
    pool,
    lately,
    vectorScores,
    rerankScores,
    memories,
  };
}

export type PreparedMemorySearch = Awaited<ReturnType<typeof retrievePreparationMemories>>;

/** 只接纳实际展示候选的唯一标识或完整标题，再按扩展预算补入相关事实。 */
export function expandPreparationMemories(
  ctx: PrepareStageContext,
  search: PreparedMemorySearch,
  judge: JudgeShape,
  ooc: boolean,
  read: string | undefined,
) {
  const { deps, world, plan, b } = ctx;
  const { budget, promptRecords, hot, pool, lately, vectorScores, rerankScores, memories } = search;
  const candidates = memories.slice(0, JUDGE_RECALL_CANDIDATES);
  const recalled: Memory[] = [];
  if (!ooc) {
    for (const [i, raw] of (judge.recall ?? []).entries()) {
      const where = `recall[${i}]`;
      const text = typeof raw === "string" ? raw.trim() : "";
      const matches =
        text !== ""
          ? candidates.filter((memory) => {
              const references = [memory.title];
              if (memory.id) references.push(memory.id);
              if (memory.id?.startsWith("anchor:")) {
                const anchorId = memory.id.slice("anchor:".length);
                references.push(anchorId, `记忆锚点 ${anchorId}`);
              }
              return references.some(
                (reference) => text === reference || text.startsWith(`${reference}｜`),
              );
            })
          : [];
      const hit = matches.length === 1 ? matches[0] : undefined;
      if (!hit)
        b.drop(
          where,
          raw,
          matches.length > 1 ? "旧记忆引用有歧义，请使用候选的稳定 id" : "不在可调的旧记忆里",
          "rules",
        );
      else if (recalled.includes(hit)) continue;
      else if (recalled.length >= MAX_RECALL)
        b.drop(where, raw, `一轮最多调 ${MAX_RECALL} 条旧记忆`, "rules");
      else recalled.push(hit);
    }
  }
  const retrieval =
    plan.kind === "action" && !ooc
      ? expandMemories(
          pool,
          world,
          promptRecords,
          hot,
          {
            input: [plan.input.text, read ?? ""].join("\n"),
            context: lately,
            vectorScores,
            rerankScores,
          },
          recalled,
          deps.data ?? {},
        )
      : undefined;
  const cuts: string[] = [];
  const recalledTokens = recalled.reduce((n, m) => n + memoryTokens(m), 0);
  const fitted = fitMemories(
    (retrieval?.picked ?? []).map((m) => ({ title: m.title, text: m.text })),
    Math.max(0, budget.parts.expanded - recalledTokens),
  );
  const expanded: Memory[] = fitted.kept;
  if (fitted.dropped > 0) cuts.push(`扩展层超额，少补 ${fitted.dropped} 条`);

  return { recalled, retrieval, expanded, cuts };
}

export type PreparedMemoryExpansion = ReturnType<typeof expandPreparationMemories>;
