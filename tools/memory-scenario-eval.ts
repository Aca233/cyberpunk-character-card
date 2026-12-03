import { DEFAULT_LOADOUT, DEFAULT_OPENING, gameContent, gameData } from "@cp/content";
import {
  applyDomainEvents,
  buildNarratorPrompt,
  eventsForOperation,
  memoryPool,
  type NarratorDeps,
  newGameWorld,
  registry,
  stateOf,
  TurnInputSchema,
  type TurnRecord,
  type WorldState,
} from "@cp/core";
import { TurnBuilder } from "../packages/core/src/narrator/pipeline/builder";
import {
  expandPreparationMemories,
  retrievePreparationMemories,
} from "../packages/core/src/narrator/pipeline/prepare-memory";
import type { PrepareStageContext } from "../packages/core/src/narrator/pipeline/prepare-types";
import { readSceneMemory, sceneMemoryContext } from "../packages/core/src/narrator/scene-memory";
import type { MemoryAnchor, MemoryState } from "../packages/core/src/systems/memory/schema";

/**
 * Deterministic, offline checks for the memory architecture. These checks prove prompt and
 * settlement invariants only; they cannot grade whether a language model obeys knowledge limits.
 *
 *   pnpm --filter @cp/tools exec tsx memory-scenario-eval.ts
 */

const failures: string[] = [];
const notes: string[] = [];
let assertions = 0;

function check(name: string, condition: boolean, detail: string): void {
  assertions += 1;
  if (condition) console.log(`✓ ${name}`);
  else {
    failures.push(`${name}: ${detail}`);
    console.log(`✗ ${name}：${detail}`);
  }
}

function note(name: string, detail: string): void {
  notes.push(`${name}: ${detail}`);
  console.log(`! ${name}：${detail}`);
}

const world0 = newGameWorld(
  {
    startTime: Date.UTC(2077, 9, 1, 22) / 60_000,
    opening: DEFAULT_OPENING,
    loadouts: [DEFAULT_LOADOUT],
  },
  gameContent,
);
const memory0 = stateOf<MemoryState>(world0, "memory");

function withMemory(world: WorldState, memory: MemoryState): WorldState {
  return applyDomainEvents(world, eventsForOperation("memory", stateOf(world, "memory"), memory))
    .world;
}

function factAnchor(
  id: string,
  text: string,
  people: readonly string[] = [],
  scene = 0,
): MemoryAnchor {
  return {
    id,
    kind: "fact",
    text,
    people: [...people],
    keywords: [],
    evidence: { source: "narrative", quote: text.slice(0, 80) },
    scene,
    place: null,
    at: world0.time + scene * 60,
    resolution: null,
  };
}

function actionInput(text: string) {
  return TurnInputSchema.parse({ text });
}

function promptText(
  world: WorldState,
  text: string,
  recalled: readonly { id?: string; title: string; text: string }[] = [],
) {
  return buildNarratorPrompt(
    world,
    [],
    { kind: "action", input: actionInput(text) },
    { data: gameData, recalled },
  )
    .messages.map((message) => message.content)
    .join("\n");
}

async function main(): Promise<number> {
  const history: TurnRecord[] = Array.from({ length: 6 }, (_, seq) => ({
    kind: "turn",
    seq,
    at: "2026-12-03T00:00:00.000Z",
    requestId: `memory-history-${seq}`,
    baseVersion: seq,
    input: actionInput(`翻查档案 ${seq}`),
    commands: [],
    dropped: [],
    text: `已确认旧档案 H-${seq} 存在于柜中。`,
    patches: [],
    scene: seq,
  }));
  const oldTurns = memoryPool(world0, history, 2, 0);
  check(
    "近期原文不再进入旧轮次候选池",
    !oldTurns.some((entry) => entry.id === "turn:4" || entry.id === "turn:5"),
    "热层中已有的原文又进入扩展候选池",
  );
  check(
    "移出近期窗口的事实仍在候选池",
    oldTurns.some((entry) => entry.id === "turn:0") &&
      oldTurns.some((entry) => entry.id === "turn:3"),
    "热层之外的合法历史未进入旧记忆候选池",
  );
  const visible = factAnchor("visible-fact", "莉亚把门禁卡放在桌上。", [], 0);
  const visibleWorld = withMemory(world0, {
    ...memory0,
    active: { scene: 0, place: null, text: "莉亚完成门禁卡交接。", at: world0.time },
    anchors: { [visible.id]: visible },
  });
  const recall = {
    id: `anchor:${visible.id}`,
    title: `记忆锚点 ${visible.id}：莉亚把门禁卡放在桌上。`,
    text: `${visible.text}（已确认）`,
  };
  const visiblePrompt = promptText(visibleWorld, "我继续检查房间。", [recall]);
  const visibleCopies = visiblePrompt.split(visible.text).length - 1;
  check(
    "已展示锚点不重复注入",
    visibleCopies === 1 && !visiblePrompt.includes("【调出的旧记忆】"),
    `同一事实出现 ${visibleCopies} 次`,
  );

  const anchors = Object.fromEntries(
    Array.from({ length: 12 }, (_, index) => {
      const id = `dossier-${index + 1}`;
      return [
        id,
        factAnchor(id, `旧档案记录第${index + 1}条：备用钥匙代号为 K-${index + 1}.`, [], index),
      ];
    }),
  );
  const memoryWorld = withMemory(world0, { ...memory0, anchors });
  const omittedId = "dossier-12";
  const omittedContext = sceneMemoryContext(memoryWorld, "看看四周");
  const omittedPrompt = promptText(memoryWorld, "看看四周", [
    {
      id: `anchor:${omittedId}`,
      title: `记忆锚点 ${omittedId}：旧档案记录第12条`,
      text: "旧档案记录第12条：备用钥匙代号为 K-12.（已确认）",
    },
  ]);
  check(
    "可见区以外的远期事实仍能召回",
    !omittedContext?.visibleAnchorIds.has(omittedId) &&
      omittedPrompt.includes("【调出的旧记忆】") &&
      omittedPrompt.includes(omittedId),
    "未展示锚点没有进入召回区",
  );
  const persistedRecallPrompt = promptText(visibleWorld, "我继续检查房间。", [
    { title: recall.title, text: recall.text },
  ]);
  check(
    "日志还原后没有 id 的已展示锚点仍不重复",
    persistedRecallPrompt.split(visible.text).length - 1 === 1 &&
      !persistedRecallPrompt.includes("【调出的旧记忆】"),
    "仅有标题和正文的已保存召回片段被重复注入",
  );

  const promise: MemoryAnchor = {
    id: "passport-promise",
    kind: "promise",
    text: "把护照交给琳达。",
    people: [],
    keywords: ["护照", "琳达"],
    evidence: { source: "input", quote: "我答应把护照交给琳达。" },
    scene: 0,
    place: null,
    at: world0.time,
    resolution: null,
  };
  const promiseInput = actionInput("我答应把护照交给琳达。");
  const promiseWrite = readSceneMemory(
    {
      text: "答应琳达之后，先把护照收好。",
      anchors: [promise],
      resolve: [],
    },
    world0,
    world0,
    promiseInput,
    "你把护照收好。",
  );
  check(
    "承诺只按有证据的本轮增量登记",
    promiseWrite.command?.anchors[0]?.kind === "promise",
    "有效承诺没有登记",
  );
  const unsupportedFact = readSceneMemory(
    {
      text: "玩家提出把护照交给琳达，结果尚未发生。",
      anchors: [
        {
          ...promise,
          kind: "fact",
          evidence: { source: "input", quote: promiseInput.text },
        },
      ],
      resolve: [],
    },
    world0,
    world0,
    promiseInput,
    "你把护照收好。",
  );
  check(
    "玩家自述不能升级为已发生事实",
    unsupportedFact.command?.anchors.length === 0 &&
      unsupportedFact.notes.some((message) => message.includes("不能仅凭玩家输入成立")),
    "没有正文证据的事实锚点被接受",
  );

  const promiseWorld = withMemory(world0, {
    ...memory0,
    anchors: { [promise.id]: promise },
  });
  check(
    "未结承诺保留未兑现状态",
    sceneMemoryContext(promiseWorld)?.text.includes("承诺，尚未兑现") === true,
    "未结锚点没有保留待办标签",
  );
  const inputOnlyResolution = readSceneMemory(
    {
      text: "仍需把护照交给琳达。",
      anchors: [],
      resolve: [
        {
          id: promise.id,
          outcome: "fulfilled",
          text: "已把护照交给琳达。",
          evidence: { source: "input", quote: "我把护照交给琳达。" },
        },
      ],
    },
    promiseWorld,
    promiseWorld,
    actionInput("我把护照交给琳达。"),
    "你拿出护照，递给琳达。",
  );
  check(
    "玩家输入中的计划不会兑现承诺",
    (inputOnlyResolution.command?.resolve.length ?? 0) === 0,
    "承诺只凭玩家输入被勾销",
  );

  const narrativeResolution = readSceneMemory(
    {
      text: "护照已交给琳达。",
      anchors: [],
      resolve: [
        {
          id: promise.id,
          outcome: "fulfilled",
          text: "已把护照交给琳达。",
          evidence: { source: "narrative", quote: "你拿出护照，递给琳达。" },
        },
      ],
    },
    promiseWorld,
    promiseWorld,
    actionInput("我试着把护照交给琳达。"),
    "你拿出护照，递给琳达。",
  );
  check(
    "有正文证据时承诺可结清",
    narrativeResolution.command?.resolve[0]?.outcome === "fulfilled",
    narrativeResolution.notes.join("；") || "正文兑现没有被接受",
  );
  const settledMemory = narrativeResolution.command
    ? registry.applyCommands(promiseWorld, [narrativeResolution.command], {
        rng: { roll: () => 1 },
        data: gameData,
      })
    : undefined;
  check(
    "结清后的承诺显示结果状态",
    settledMemory?.results.every(({ result }) => result.ok) === true &&
      sceneMemoryContext(settledMemory.world)?.text.includes("已兑现") === true,
    settledMemory?.results.find(({ result }) => !result.ok)?.result.ok === false
      ? "经正文证据验证的结清命令未应用"
      : "结清状态没有进入记忆提示",
  );

  const conflictA = factAnchor("target-dead", "目标已在仓库外死亡。", [], 0);
  const conflictB = factAnchor("target-alive", "目标仍在仓库内活着。", [], 1);
  const conflictWorld = withMemory(world0, {
    ...memory0,
    anchors: { [conflictA.id]: conflictA, [conflictB.id]: conflictB },
  });
  const conflictContext = sceneMemoryContext(conflictWorld, "目标仓库发生了什么？");
  check(
    "不同 ID 的矛盾锚点如实暴露为待评估风险",
    conflictContext?.text.includes(conflictA.text) === true &&
      conflictContext.text.includes(conflictB.text),
    "冲突案例未进入场景记忆提示",
  );
  note(
    "来源冲突质量评估",
    "两个带本轮引文的不同 ID 事实可同时保留；代码不能仅凭引文判断冲突真伪，需由多轮模型用例评估是否混淆。未擅自增加持久来源/冲突 schema。",
  );

  const secret = factAnchor("lia-secret", "莉亚只告诉你：仓库后门的密码是 RAVEN-9。", ["lia"], 0);
  const secretWorld = withMemory(world0, { ...memory0, anchors: { [secret.id]: secret } });
  const secretPrompt = promptText(secretWorld, "进入仓库时我会留意后门。", [
    {
      id: `anchor:${secret.id}`,
      title: `记忆锚点 ${secret.id}：后门密码`,
      text: `${secret.text}（已确认）`,
    },
  ]);
  check(
    "叙事提示含人物知情边界",
    secretPrompt.includes("信息严格隔离") && secretPrompt.includes(secret.text),
    "提示没有同时包含隔离守则与已保存事实",
  );
  note(
    "人物知情行为评估",
    "源码可验证守则随事实一同进入正文提示，但不能确定模型是否会让未获知角色泄密；该项需要真实正文输出的语义评分，不伪装成确定性断言。",
  );

  const input = actionInput("回忆备用钥匙代号和之前的档案记录。");
  const deps: NarratorDeps = {
    llm: {
      stream() {
        throw new Error("离线记忆场景禁止调用语言模型");
      },
    },
    rng: { roll: () => 1 },
    data: gameData,
    contextWindow: 32_000,
  };
  const baseContext: PrepareStageContext = {
    deps,
    world: memoryWorld,
    records: [],
    plan: { kind: "action", input } as const,
    extras: {},
    inFlashback: false,
    legacyOoc: false,
    b: new TurnBuilder(deps),
  };
  const deterministic = await retrievePreparationMemories(baseContext);
  const controller = new AbortController();
  controller.abort();
  let aborted = false;
  try {
    await retrievePreparationMemories({
      ...baseContext,
      deps: { ...deps, signal: controller.signal },
    });
  } catch (error) {
    aborted = error instanceof Error && error.name === "NarratorAbortedError";
  }
  check("取消信号保持中止，不伪装成检索回退", aborted, "已取消的检索仍继续运行");
  const vectorFailure = await retrievePreparationMemories({
    ...baseContext,
    deps: {
      ...baseContext.deps,
      embedder: { embed: async () => Promise.reject(new Error("offline vector endpoint")) },
    },
  });
  const rerankFailure = await retrievePreparationMemories({
    ...baseContext,
    deps: {
      ...baseContext.deps,
      reranker: { rerank: async () => Promise.reject(new Error("offline reranker")) },
    },
  });
  const ids = (items: readonly { readonly id?: string }[]) =>
    items.map((item) => item.id).join("|");
  check(
    "向量服务失败回退到确定性召回",
    ids(deterministic.memories) === ids(vectorFailure.memories) &&
      vectorFailure.vectorScores === undefined,
    "向量失败时候选与无向量基线不同",
  );
  check(
    "重排服务失败保留确定性候选",
    ids(deterministic.memories) === ids(rerankFailure.memories) &&
      rerankFailure.rerankScores === undefined,
    "重排失败时候选与无重排基线不同",
  );

  let expectedTotal = 0;
  let pickedTotal = 0;
  let correctTotal = 0;
  let traceableTotal = 0;
  const retrievalCases = [
    { input: "K-12", expected: ["anchor:dossier-12"] },
    { input: "K-3", expected: ["anchor:dossier-3"] },
    { input: "K-7", expected: ["anchor:dossier-7"] },
    { input: "没有记录的 QXZ-404", expected: [] },
  ];
  for (const fixture of retrievalCases) {
    const ctx: PrepareStageContext = {
      ...baseContext,
      plan: { kind: "action", input: actionInput(fixture.input) },
      b: new TurnBuilder(deps),
    };
    const search = await retrievePreparationMemories(ctx);
    const expanded = expandPreparationMemories(ctx, search, {}, false, undefined);
    const titles = new Set(expanded.expanded.map((entry) => entry.title));
    const picked = (expanded.retrieval?.picked ?? []).filter((entry) => titles.has(entry.title));
    const actualIds = new Set(picked.map((entry) => entry.id));
    const expectedIds = new Set(fixture.expected);
    expectedTotal += expectedIds.size;
    pickedTotal += actualIds.size;
    correctTotal += [...actualIds].filter((id) => expectedIds.has(id)).length;
    traceableTotal += [...actualIds].filter((id) =>
      search.pool.some((entry) => entry.id === id),
    ).length;
    check(
      `固定召回：${fixture.input}`,
      actualIds.size === expectedIds.size && [...expectedIds].every((id) => actualIds.has(id)),
      `期望 ${fixture.expected.join(",") || "无"}，实际 ${[...actualIds].join(",") || "无"}`,
    );
  }
  console.log(
    `固定检索基线（4 条精确代号查询）：precision ${correctTotal}/${pickedTotal}，recall ${correctTotal}/${expectedTotal}，来源可追溯 ${traceableTotal}/${pickedTotal}。不外推为自然语言或模型语义检索质量。`,
  );

  console.log(
    `\n记忆场景检查：${assertions - failures.length}/${assertions} 项通过，${notes.length} 项语义质量限制。`,
  );
  for (const message of failures) console.error(message);
  return failures.length === 0 ? 0 : 1;
}

void main().then((exitCode) => {
  process.exitCode = exitCode;
});
