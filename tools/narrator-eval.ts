import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { gameData } from "@cp/content";
import {
  buildExtractPrompt,
  buildNarratorPrompt,
  estimateTokens,
  type LlmClient,
  type LlmUsage,
  RULE_BUDGET_TOKENS,
  runNarratorTurn,
  seededRng,
} from "@cp/core";
import { configAt, LlmRouter, UpstreamError } from "@cp/runtime/llm";
import { buildScenario, type EvalCase, loadCases, type Scenario } from "./narrator-eval/case";
import { codeFindings, type Finding, moduleFindings } from "./narrator-eval/checks";
import { grade, type Score } from "./narrator-eval/grader";
import { offlineTurn } from "./narrator-eval/offline";
import {
  type EvalOutcome,
  type OutcomeSummary,
  summarizeOutcomes,
  turnOutcome,
} from "./narrator-eval/outcomes";
import { scriptedNarrator } from "./narrator-eval/scripted";

/**
 * 叙事模型测评：pnpm eval [--narrator 方案] [--aux 方案] [--grader 方案] [--tag a,b] [--case id,id]
 *   [--repeat 3] [--jobs 2] [--offline]
 * 调用真实模型，会花钱；--offline 检查用例、规则模块、固定回复调用与补丁重放，不调模型。
 * 结果写进 tools/evals/results/，并和上一次对比；不经过 GameService 提交，不是落盘成功率。
 */

const ROOT = join(import.meta.dirname, "..");

/** 连不上时最多再连几次、每次多等多久 */
const CONNECT_RETRIES = 3;
const CONNECT_WAIT_MS = 20_000;
let reconnects = 0;

/**
 * 只在测评里用：连接阶段尚未收到模型事件时有限重连；fetch 失败不能保证上游未接单或未计费。
 * 已经开始返回内容、或上游回了状态码的错误照常报。
 */
function retryConnect(inner: LlmClient): LlmClient {
  return {
    async *stream(request, signal) {
      for (let attempt = 0; ; attempt++) {
        let started = false;
        try {
          for await (const event of inner.stream(request, signal)) {
            started = true;
            yield event;
          }
          return;
        } catch (error) {
          const connect =
            error instanceof UpstreamError &&
            error.status === undefined &&
            error.message.startsWith("连不上");
          if (started || !connect || attempt >= CONNECT_RETRIES) throw error;
          reconnects++;
          await new Promise((resolve) => setTimeout(resolve, CONNECT_WAIT_MS * (attempt + 1)));
        }
      }
    },
  };
}
const CASES = join(import.meta.dirname, "evals");
const RESULTS = join(CASES, "results");

const { values: args } = parseArgs({
  options: {
    narrator: { type: "string" },
    aux: { type: "string" },
    grader: { type: "string" },
    tag: { type: "string" },
    case: { type: "string" },
    repeat: { type: "string", default: "3" },
    jobs: { type: "string", default: "2" },
    offline: { type: "boolean", default: false },
    config: { type: "string", default: join(ROOT, "config.json") },
  },
});

const list = (v: string | undefined) =>
  v
    ? v
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

function positive(name: string, raw: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) throw new Error(`--${name} 要是正整数：${raw}`);
  return n;
}

interface Usage {
  inputTokens: number;
  outputTokens: number;
}
const zero = (): Usage => ({ inputTokens: 0, outputTokens: 0 });
function add(total: Usage, u: LlmUsage | undefined): void {
  if (!u) return;
  total.inputTokens += u.inputTokens;
  total.outputTokens += u.outputTokens;
}

interface RunResult {
  readonly rep: number;
  readonly outcome: EvalOutcome;
  /** 只有通过全部生效的校验项，才计入用例通过数。 */
  readonly ok: boolean;
  readonly findings: readonly Finding[];
  readonly scores: readonly Score[];
  readonly gradeError?: string;
  readonly text?: string;
  readonly block?: unknown;
  /** ⑤ 审守则的提醒；只统计，不算失败 */
  readonly flags?: readonly string[];
  readonly generationUsage?: Usage;
  readonly ms: number;
}

interface CaseSummary {
  readonly title: string;
  readonly tags: readonly string[];
  readonly passed: number;
  readonly runs: number;
  /** 所有评分项、所有重复的平均分；没有评分时为 null */
  readonly score: number | null;
  readonly failures: Readonly<Record<string, number>>;
  readonly results: readonly RunResult[];
  readonly reliability: OutcomeSummary;
}

interface ResultFile {
  readonly at: string;
  readonly narrator: string;
  readonly aux: string;
  readonly grader: string | null;
  readonly repeat: number;
  readonly usage: Readonly<Record<"narrator" | "aux" | "repair" | "grader", Usage>>;
  readonly cases: Readonly<Record<string, CaseSummary>>;
  readonly reliability: OutcomeSummary;
}

async function pool<T>(items: readonly T[], jobs: number, work: (item: T) => Promise<void>) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next] as T;
      next += 1;
      await work(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(jobs, items.length) }, worker));
}

async function previousResult(): Promise<ResultFile | undefined> {
  let files: string[];
  try {
    files = (await readdir(RESULTS)).filter((f) => f.endsWith(".json")).sort();
  } catch {
    return undefined;
  }
  const last = files.at(-1);
  return last ? (JSON.parse(await readFile(join(RESULTS, last), "utf8")) as ResultFile) : undefined;
}

const rate = (s: Pick<CaseSummary, "passed" | "runs">) => (s.runs === 0 ? 0 : s.passed / s.runs);

async function offline(
  cases: readonly EvalCase[],
  scenarios: ReadonlyMap<string, Scenario>,
): Promise<number> {
  let moduleCases = 0;
  let moduleFailures = 0;
  let routed = 0;
  const plannerEstimates: number[] = [];
  const syncEstimates: number[] = [];
  let failed = 0;
  const peak = { planner: 0, narrate: 0, extract: 0 };
  const peakCase = { planner: "", narrate: "", extract: "" };
  for (const c of cases) {
    const scenario = scenarios.get(c.id) as Scenario;
    const extras = { data: gameData, opening: scenario.opening };
    const { world, records, plan } = scenario;
    const prompt = buildNarratorPrompt(world, records, plan, extras);
    const modules = moduleFindings(c, prompt.modules);
    if (modules.length) moduleCases++;
    if (modules.some((f) => !f.ok)) moduleFailures++;
    const run = await offlineTurn(c, scenario);
    const { planner } = run;
    if (planner) plannerEstimates.push(planner.input);
    if (run.tokens !== undefined) syncEstimates.push(run.tokens);
    if (run.normalRoute) routed++;
    const bad = [...modules, ...run.findings].filter((f) => !f.ok);
    if (bad.length > 0) failed += 1;
    const chars = prompt.messages.reduce((n, m) => n + m.content.length, 0);
    // 规则层：只算系统消息里守则、阶段说明、输出约定和规则模块那一段
    const layer = (stage: keyof typeof peak, tokens: number) => {
      if (tokens > peak[stage]) {
        peak[stage] = tokens;
        peakCase[stage] = c.id;
      }
    };
    const ruleTokens = (built: { messages: readonly { content: string }[]; rules: number }) =>
      estimateTokens(built.messages[0]?.content.slice(0, built.rules) ?? "");
    if (planner) layer("planner", planner.rules);
    layer("narrate", ruleTokens(prompt));
    layer(
      "extract",
      ruleTokens(buildExtractPrompt(world, records, plan, extras, c.narrative ?? "你抬头看雨。")),
    );
    console.log(
      `${bad.length > 0 ? "✗" : "✓"} ${c.id.padEnd(28)} 模块 [${prompt.modules.join(",")}] 共 ${chars} 字；${run.route}；规划输入约 ${planner?.input ?? "未知"}；同步输入约 ${run.tokens ?? "未知"}${bad.length > 0 ? `  ${bad.map((f) => `${f.name}：${f.detail}`).join("；")}` : ""}`,
    );
  }
  console.log(
    `\n搭建 ${cases.length} 例，其中 ${moduleCases} 例含模块断言、${moduleFailures} 例模块不符；固定剧情流三次正常调用 ${routed}/${cases.length}，含补丁重放等检查失败 ${failed} 例。`,
  );
  console.log(
    `仅 ${cases.filter((c) => c.narrative).length} 例含固定定稿和同步夹具，其他只测中性回复。不代表模型抽取、剧情质量、场外识别或存档提交成功率。`,
  );
  for (const [label, estimates] of [
    ["规划", plannerEstimates],
    ["同步", syncEstimates],
  ] as const) {
    estimates.sort((a, b) => a - b);
    const percentile = (p: number) => estimates[Math.ceil(estimates.length * p) - 1] ?? "无样本";
    console.log(
      `完整${label}输入估算（含协议，${estimates.length} 次）：P50 ${percentile(0.5)}，P95 ${percentile(0.95)}；非上游用量。`,
    );
  }
  const labels = { planner: "世界规划", narrate: "生成正文", extract: "同步状态" } as const;
  console.log(`\n规则层（粗估 token，汉字按 1 个算；32K 模型的预算约 ${RULE_BUDGET_TOKENS}）：`);
  for (const stage of ["planner", "narrate", "extract"] as const) {
    if (!peakCase[stage]) continue;
    const over = peak[stage] > RULE_BUDGET_TOKENS;
    console.log(
      `${over ? "!" : "✓"} ${labels[stage]} 最多约 ${peak[stage]}（${peakCase[stage]}）${over ? "  超出预算，只是提醒" : ""}`,
    );
  }
  return failed > 0 ? 1 : 0;
}

async function main(): Promise<number> {
  const repeat = positive("repeat", args.repeat);
  const jobs = positive("jobs", args.jobs);
  const tags = list(args.tag);
  const ids = list(args.case);
  const all = await loadCases(CASES);
  const cases = all.filter(
    (c) =>
      (tags.length === 0 || c.tags.some((t) => tags.includes(t))) &&
      (ids.length === 0 || ids.includes(c.id)),
  );
  if (cases.length === 0) throw new Error("没有符合条件的用例");
  const missing = ids.filter((id) => !all.some((c) => c.id === id));
  if (missing.length > 0) throw new Error(`没有这些用例：${missing.join("、")}`);

  const scenarios = new Map<string, Scenario>();
  for (const c of cases) {
    try {
      scenarios.set(c.id, buildScenario(c));
    } catch (error) {
      throw new Error(
        `用例 ${c.id} 搭不起来：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  if (args.offline) return offline(cases, scenarios);

  const config = configAt(args.config);
  const redact = await config.redactor();
  const pick = {
    ...(args.narrator ? { narrator: args.narrator } : {}),
    ...(args.aux ? { aux: args.aux } : {}),
  };
  const narratorRouter = new LlmRouter(config, pick);
  const narratorLlm = retryConnect(narratorRouter);
  const describe = async (router: LlmRouter, purpose: "narrator" | "aux") => {
    const resolved = await router.resolve(purpose);
    if (!resolved.ok) throw new Error(redact(resolved.error));
    return `${resolved.profile.name}（${resolved.profile.model}）`;
  };
  const narratorName = await describe(narratorRouter, "narrator");
  const narratorConfig = await narratorRouter.resolve("narrator");
  if (!narratorConfig.ok) throw new Error(redact(narratorConfig.error));
  const auxName = await describe(narratorRouter, "aux");
  const auxConfig = await narratorRouter.resolve("aux");
  if (!auxConfig.ok) throw new Error(redact(auxConfig.error));
  let graderLlm: LlmClient | undefined;
  let graderName: string | null = null;
  if (args.grader) {
    const router = new LlmRouter(config, { narrator: args.grader });
    graderName = await describe(router, "narrator");
    graderLlm = retryConnect(router);
  }
  console.log(
    `叙事模型 ${narratorName}，辅助 ${auxName}，评分 ${graderName ?? "不评（没给 --grader，只跑代码检查）"}`,
  );
  console.log(`${cases.length} 条用例 × ${repeat} 次，并发 ${jobs}；调用真实模型，会产生费用\n`);

  const usage = { narrator: zero(), aux: zero(), repair: zero(), grader: zero() };
  const results = new Map<string, RunResult[]>(cases.map((c) => [c.id, []]));
  const tasks = cases.flatMap((c) => Array.from({ length: repeat }, (_, rep) => ({ c, rep })));

  await pool(tasks, jobs, async ({ c, rep }) => {
    const scenario = scenarios.get(c.id) as Scenario;
    const started = Date.now();
    const rng = seededRng(rep + 1);
    let run: RunResult;
    try {
      const result = await runNarratorTurn(
        {
          llm: scriptedNarrator(c, narratorLlm),
          rng,
          data: gameData,
          opening: scenario.opening,
          contextWindow: narratorConfig.profile.contextWindow,
          maxOutputTokens: narratorConfig.profile.maxOutputTokens,
          auxContextWindow: auxConfig.profile.contextWindow,
          auxMaxOutputTokens: auxConfig.profile.maxOutputTokens,
        },
        scenario.world,
        scenario.records,
        scenario.plan,
      );
      if (result.kind === "blocked") {
        run = {
          rep,
          outcome: "blocked",
          ok: false,
          findings: [{ name: "管线拦截", ok: false, detail: redact(result.reason) }],
          scores: [],
          ms: Date.now() - started,
        };
      } else {
        const { turn } = result;
        add(usage.narrator, turn.usage);
        add(usage.aux, turn.auxUsage);
        add(usage.repair, turn.repairUsage);
        const findings = codeFindings(c, turn, scenario.world);
        const generationUsage = zero();
        add(generationUsage, turn.usage);
        add(generationUsage, turn.auxUsage);
        add(generationUsage, turn.repairUsage);
        let scores: readonly Score[] = [];
        let gradeError: string | undefined;
        if (graderLlm && c.rubric.length > 0) {
          try {
            const graded = await grade(graderLlm, c, scenario, scenario.plan, turn);
            add(usage.grader, graded.usage);
            if (graded.ok) scores = graded.scores;
            else gradeError = graded.error;
          } catch (error) {
            gradeError = redact(error instanceof Error ? error.message : String(error));
          }
        }
        if (gradeError) findings.push({ name: "评分未完成", ok: false, detail: gradeError });
        run = {
          rep,
          outcome: turnOutcome(turn),
          ok: findings.every((f) => f.ok),
          findings,
          scores,
          ...(turn.usage !== undefined ||
          generationUsage.inputTokens + generationUsage.outputTokens > 0
            ? { generationUsage }
            : {}),
          ...(gradeError ? { gradeError } : {}),
          text: turn.text,
          block: {
            ooc: turn.ooc,
            unsettled: turn.unsettled,
            commands: turn.commands,
            dropped: turn.dropped,
            notes: turn.notes,
            modules: turn.modules,
            repairs: turn.repairs,
          },
          ...(turn.flags.length > 0 ? { flags: turn.flags } : {}),
          ms: Date.now() - started,
        };
      }
    } catch (error) {
      run = {
        rep,
        outcome: "error",
        ok: false,
        findings: [
          {
            name: "调用出错",
            ok: false,
            detail: redact(error instanceof Error ? error.message : String(error)),
          },
        ],
        scores: [],
        ms: Date.now() - started,
      };
    }
    (results.get(c.id) as RunResult[]).push(run);
    const bad = run.findings.filter((f) => !f.ok).map((f) => f.name);
    const avg =
      run.scores.length > 0
        ? (run.scores.reduce((n, s) => n + s.score, 0) / run.scores.length).toFixed(1)
        : "-";
    console.log(
      `${run.ok ? "✓" : "✗"} ${c.id} #${rep + 1}  ${run.outcome}  评分 ${avg}  ${(run.ms / 1000).toFixed(1)}s${bad.length > 0 ? `  ${bad.join("、")}` : ""}`,
    );
  });

  const summaries: Record<string, CaseSummary> = {};
  for (const c of cases) {
    const runs = (results.get(c.id) as RunResult[]).sort((a, b) => a.rep - b.rep);
    const scores = runs.flatMap((r) => r.scores.map((s) => s.score));
    const failures: Record<string, number> = {};
    for (const r of runs)
      for (const f of r.findings) if (!f.ok) failures[f.name] = (failures[f.name] ?? 0) + 1;
    summaries[c.id] = {
      title: c.title,
      tags: c.tags,
      passed: runs.filter((r) => r.ok).length,
      runs: runs.length,
      score: scores.length > 0 ? scores.reduce((a, b) => a + b, 0) / scores.length : null,
      failures,
      results: runs,
      reliability: summarizeOutcomes(runs),
    };
  }

  const previous = await previousResult();
  const reliability = summarizeOutcomes([...results.values()].flat());
  const file: ResultFile = {
    at: new Date().toISOString(),
    narrator: narratorName,
    aux: auxName,
    grader: graderName,
    repeat,
    usage,
    cases: summaries,
    reliability,
  };
  await mkdir(RESULTS, { recursive: true });
  const name = `${file.at.replace(/[:.]/g, "-")}.json`;
  await writeFile(join(RESULTS, name), `${JSON.stringify(file, null, 2)}\n`);

  console.log("\n用例                          通过   评分  失败项");
  for (const [id, s] of Object.entries(summaries)) {
    const fails = Object.entries(s.failures)
      .map(([k, n]) => `${k}×${n}`)
      .join("、");
    console.log(
      `${id.padEnd(30)}${`${s.passed}/${s.runs}`.padEnd(7)}${(s.score?.toFixed(1) ?? "-").padEnd(6)}${fails}`,
    );
  }
  const total = Object.values(summaries);
  const passed = total.reduce((n, s) => n + s.passed, 0);
  const runs = total.reduce((n, s) => n + s.runs, 0);
  console.log(`\n用例行为验证通过 ${passed}/${runs} 次`);
  const outcomes = reliability.outcomes;
  console.log(
    `管线结果：完整结算 ${outcomes.complete}，完整场外问答 ${outcomes.ooc}，草稿 ${outcomes.draft}，未定稿 ${outcomes.unsettled}，拦截 ${outcomes.blocked}，错误 ${outcomes.error}；总尝试 ${reliability.attempts}`,
  );
  console.log(
    `同时通过用例验证的完整输出 ${reliability.verifiedCompleteOutputs}/${reliability.attempts} 次，其中正常完整结算 ${reliability.verifiedCompleteSettlements} 次；预期规则拦截不计完整成功`,
  );
  const seconds = (ms: number | null) => (ms === null ? "无样本" : `${(ms / 1000).toFixed(1)}s`);
  console.log(
    `全体尝试耗时：P50 ${seconds(reliability.latencyMs.p50)}，P95 ${seconds(reliability.latencyMs.p95)}（含失败及评分耗时）`,
  );
  const perOutput = reliability.knownTokensPerVerifiedCompleteOutput;
  console.log(
    `每验证成功输出的已知生成 token（含场外问答，不含评分）：${perOutput ? `输入 ${Math.round(perOutput.inputTokens)}，输出 ${Math.round(perOutput.outputTokens)}` : "无验证成功的完整输出，无法计算"}；${reliability.usageUnreportedRuns} 次没有已知用量，未回传的调用用量不计入，实际消耗可能更高`,
  );
  console.log(
    "统计仅覆盖叙事管线，不覆盖 GameService 存档提交、刷新或断点恢复；不等同于首次端到端成功率。",
  );

  if (previous) {
    const worse: string[] = [];
    for (const [id, s] of Object.entries(summaries)) {
      const before = previous.cases[id];
      if (!before) continue;
      const reasons: string[] = [];
      if (rate(s) < rate(before))
        reasons.push(`通过 ${before.passed}/${before.runs} → ${s.passed}/${s.runs}`);
      if (s.score !== null && before.score !== null && s.score <= before.score - 0.5) {
        reasons.push(`评分 ${before.score.toFixed(1)} → ${s.score.toFixed(1)}`);
      }
      if (reasons.length > 0) worse.push(`  ${id}：${reasons.join("，")}`);
    }
    console.log(
      `和上一次（${previous.at}，${previous.narrator}）相比：${worse.length > 0 ? `${worse.length} 条变差` : "没有变差的用例"}`,
    );
    for (const line of worse) console.log(line);
  }
  const u = (x: Usage) => `输入 ${x.inputTokens}，输出 ${x.outputTokens}`;
  console.log(
    `\ntoken 用量：叙事模型 ${u(usage.narrator)}；辅助模型（世界规划、抽取和核对）${u(usage.aux)}；格式修复 ${u(usage.repair)}；评分 ${u(usage.grader)}；连不上后重连 ${reconnects} 次`,
  );
  // ⑤ 审守则的提醒：只统计，不算失败
  const flagged = [...results.entries()].flatMap(([id, runs]) =>
    runs.flatMap((r) => (r.flags ?? []).map((f) => `${id} #${r.rep + 1}  ${f}`)),
  );
  console.log(
    `守则提醒 ${flagged.length} 条${flagged.length > 0 ? `：\n${flagged.map((f) => `  ${f}`).join("\n")}` : ""}`,
  );
  console.log(`结果：tools/evals/results/${name}`);
  return passed === runs ? 0 : 1;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
