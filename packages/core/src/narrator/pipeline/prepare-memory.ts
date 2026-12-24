import type { AbortSignalLike, Embedder, Reranker } from "../../kernel/ports";
import { effectiveTurns } from "../../kernel/turnlog";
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
  type MemoryEntry,
  MIN_SCORE,
  memoryDocument,
  memoryPool,
  plannerTurnMatches,
  scoreMemories,
} from "../retrieve";
import { MAX_RECALL, type Memory } from "../stages";
import { turnContext } from "../turn-context";
import type { PrepareStageContext } from "./prepare-types";
import { NarratorAbortedError, noteOnce } from "./types";

const RERANK_TOP_K = 20;

async function computeVectorScores(
  embedder: Embedder | undefined,
  pool: readonly MemoryEntry[],
  queryText: string,
  signal?: AbortSignalLike,
): Promise<ReadonlyMap<string, number> | undefined> {
  if (signal?.aborted) throw new NarratorAbortedError("已停止生成");
  if (!embedder || pool.length === 0 || queryText.trim() === "") return undefined;
  const docTexts = pool.map(memoryDocument);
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
  const docs = candidates.map(memoryDocument);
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
  const context = turnContext(world, records, plan.input);
  const { promptRecords } = context;
  const hot = historyTurns(promptRecords, budget.parts.history, historyMax, historyStride);
  const recapTokens = budget.parts.recap;
  const poolFor = (history: number, recap: number) =>
    legacyOoc
      ? []
      : memoryPool(
          world,
          promptRecords,
          history,
          recap,
          plan.input.text,
          context.scene?.covered,
          (scene) =>
            noteOnce(b.notes, `第 ${scene + 1} 场的纠正内容缺少有效编辑记录，旧原文仍已排除`),
          context.bondAudience,
        );
  const pool = poolFor(hot, recapTokens);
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
  const query = { input: plan.input.text, context: lately, vectorScores, rerankScores };
  const ranked = scoreMemories(pool, world, query);
  const memories = ranked.filter(({ score }) => score >= MIN_SCORE).map(({ entry }) => entry);
  const prior = new Map(ranked.map((row) => [row.entry.id, row]));
  const candidatesFor = (history: number, recap: number) => {
    if (history === hot && recap === recapTokens) return { pool, ranked };
    const next = poolFor(history, recap);
    const added = scoreMemories(
      next.filter((entry) => !prior.has(entry.id)),
      world,
      query,
    );
    for (const row of added) prior.set(row.entry.id, row);
    const updated = next.flatMap((entry) => prior.get(entry.id) ?? []);
    return {
      pool: next,
      ranked: updated.sort((a, b) => Number(b.exact) - Number(a.exact) || b.score - a.score),
    };
  };

  return {
    context,
    candidatesFor,
    query,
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

/** 只从本轮合格的旧记忆中补召回。规划词不获得玩家点名的强制保留权。 */
export function withPlannerQueries(
  ctx: PrepareStageContext,
  search: PreparedMemorySearch,
  queries: readonly string[],
): PreparedMemorySearch {
  const terms = [...new Set(queries.map((q) => q.trim()).filter(Boolean))];
  if (!terms.length || ctx.legacyOoc) return search;
  // 限定在初始权限基线。长档代号在本地定位一次；裁窗时仅重新判定哪些原文退出热区。
  const turns = effectiveTurns(search.promptRecords);
  const matches = plannerTurnMatches(ctx.world, search.promptRecords, 0, terms.join("\n"));
  const scores = new Map<string, number>();
  return {
    ...search,
    candidatesFor(history, recap) {
      const { pool, ranked } = search.candidatesFor(history, recap);
      const hot = new Set(history ? turns.slice(-history).map((turn) => `turn:${turn.seq}`) : []);
      const original = ranked.filter((row) => row.score >= MIN_SCORE);
      const qualified = new Set(original.map((row) => row.entry.id));
      const remaining = new Map(
        ranked.filter((row) => row.score < MIN_SCORE).map((row) => [row.entry.id, row]),
      );
      for (const entry of matches) {
        if (hot.has(entry.id) || qualified.has(entry.id)) continue;
        // 定位词可能只见于长文末尾。不能沿用另一片段的向量分，也不能借此制造玩家强引用。
        remaining.set(entry.id, {
          entry,
          score: 0,
          parts: "本地原文定位",
          exact: false,
          references: [],
        });
      }
      const rows = [...remaining.values()];
      const fresh = rows.filter(({ entry }) => !scores.has(entry.id)).map(({ entry }) => entry);
      if (fresh.length) {
        for (const input of terms) {
          for (const { entry, score } of scoreMemories(fresh, ctx.world, { input, context: "" })) {
            scores.set(entry.id, Math.max(scores.get(entry.id) ?? 0, score));
          }
        }
      }
      // 原始精确、点名、语义召回先竞争原有名额；补查只填空位，保留候选内部次序供裁窗重选。
      const supplement = rows
        .map((row) => {
          const score = scores.get(row.entry.id) ?? 0;
          return score >= MIN_SCORE
            ? { ...row, score, parts: `规划补查（原始命中优先） ${score}；${row.parts}` }
            : row;
        })
        .sort((a, b) => b.score - a.score);
      const next = [...original, ...supplement];
      // 维持原池的时间顺序，避免无命中时改变同地点/城区的回退选择。
      const baseIds = new Set(pool.map((entry) => entry.id));
      const added = rows.filter(({ entry }) => !baseIds.has(entry.id)).map(({ entry }) => entry);
      return { pool: [...pool, ...added], ranked: next };
    },
  };
}

/** 按相关度保留核心记忆，再在剩余额度内补充场景与关联线索。 */
export function expandPreparationMemories(
  ctx: PrepareStageContext,
  search: PreparedMemorySearch,
  hot = search.hot,
  recap = search.recapTokens,
  omitted: ReadonlySet<string> = new Set(),
) {
  const { deps, world, legacyOoc: ooc } = ctx;
  const { budget, promptRecords, query } = search;
  const candidates = search.candidatesFor(hot, recap);
  const pool = candidates.pool.filter((entry) => !omitted.has(entry.id));
  const ranked = candidates.ranked.filter((row) => !omitted.has(row.entry.id));
  const eligible = ranked.filter((s) => s.score >= MIN_SCORE);
  // 每个精确引用至少保留一条可核验来源。同一代号的其余记录参与常规排序。
  const coveredTerms = new Set<string>();
  const required = eligible
    .filter((row) => {
      if (!row.references.some((term) => !coveredTerms.has(term))) return false;
      for (const term of row.references) coveredTerms.add(term);
      return true;
    })
    .map((row) => row.entry);
  const exact = new Set(required.map((entry) => entry.id));
  const remaining =
    budget.parts.expanded - required.reduce((sum, entry) => sum + memoryTokens(entry), 0);
  const selected = fitMemories(
    eligible.filter((row) => !exact.has(row.entry.id)).map((s) => s.entry),
    remaining,
  );
  const recalled = [
    ...required,
    ...selected.kept.slice(0, Math.max(0, MAX_RECALL - required.length)),
  ];
  const retrieval = !ooc
    ? expandMemories(pool, world, promptRecords, hot, query, recalled, deps.data ?? {}, ranked)
    : undefined;
  const cuts: string[] = [];
  const recalledTokens = recalled.reduce((n, m) => n + memoryTokens(m), 0);
  const fitted = fitMemories(
    retrieval?.picked ?? [],
    Math.max(0, budget.parts.expanded - recalledTokens),
  );
  const expanded: Memory[] = fitted.kept;
  if (fitted.dropped > 0) cuts.push(`扩展层超额，少补 ${fitted.dropped} 条`);

  return { recalled, retrieval, expanded, cuts, exact };
}

export type PreparedMemoryExpansion = ReturnType<typeof expandPreparationMemories>;
