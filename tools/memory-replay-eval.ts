/**
 * Offline memory correction, log replay and prepared-checkpoint checks.
 * Uses local scripted replies only, never reads or changes a player's saves or calls a model.
 *
 *   pnpm --filter @cp/tools exec tsx memory-replay-eval.ts
 */
import { DEFAULT_LOADOUT, DEFAULT_OPENING, gameContent, gameData } from "@cp/content";
import {
  applyDomainEvents,
  applyPlayerAction,
  effectiveTurns,
  eventsForOperation,
  type LlmClient,
  type LlmEvent,
  type LlmRequest,
  type LogRecord,
  LogRecordSchema,
  memoryPool,
  memoryRules,
  newGameWorld,
  parseLog,
  pickSnapshot,
  replay,
  runNarratorTurn,
  SnapshotStaleError,
  serializeRecord,
  stateOf,
  type TurnCheckpoint,
  TurnCheckpointSchema,
  turnInputKey,
  type WorldState,
} from "@cp/core";
import { memoryRecords } from "../packages/core/src/systems/memory/records";
import type { MemoryState } from "../packages/core/src/systems/memory/schema";

const failures: string[] = [];
let assertions = 0;

function check(name: string, condition: boolean): void {
  assertions += 1;
  if (condition) console.log(`✓ ${name}`);
  else {
    failures.push(name);
    console.log(`✗ ${name}`);
  }
}

function equal(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

const initial = newGameWorld(
  {
    startTime: Date.UTC(2077, 9, 1, 22) / 60_000,
    opening: DEFAULT_OPENING,
    loadouts: [DEFAULT_LOADOUT],
  },
  gameContent,
);
const memory0 = stateOf<MemoryState>(initial, "memory");
const at = new Date(0).toISOString();

function fixtureWorld() {
  const memory: MemoryState = {
    ...memory0,
    scenes: [
      {
        scene: 0,
        title: "开场",
        text: "摘要原文",
        people: [],
        place: null,
        importance: "key",
        keywords: ["门卡", "开场"],
        at: initial.time,
      },
    ],
    active: { scene: 0, place: null, text: "本场正在进行", at: initial.time },
    pending: {
      "0": { scene: 0, place: null, text: "本场待整理", at: initial.time },
      "1": { scene: 1, place: null, text: "别场待整理", at: initial.time },
    },
    anchors: {
      fact: {
        id: "fact",
        kind: "fact",
        text: "门卡留在桌上。",
        people: [],
        keywords: ["门卡"],
        evidence: { source: "narrative", quote: "门卡留在桌上。" },
        scene: 0,
        place: null,
        at: initial.time,
        resolution: null,
      },
    },
  };
  const setup = applyDomainEvents(initial, eventsForOperation("memory", memory0, memory));
  const source = LogRecordSchema.parse({
    kind: "turn",
    seq: 0,
    at,
    requestId: "memory-source",
    baseVersion: 0,
    input: { text: "查看桌面" },
    commands: [],
    dropped: [],
    text: "门卡留在桌上。",
    patches: setup.patches,
    scene: 0,
  });
  return { world: setup.world, source };
}

function editedFixture(action: "edit" | "remove") {
  const fixture = fixtureWorld();
  const edit = {
    type: "editMemory" as const,
    what: "scene" as const,
    action,
    scene: 0,
    before: "摘要原文",
    ...(action === "edit" ? { text: "纠正后的摘要" } : {}),
  };
  const result = applyPlayerAction(fixture.world, edit, {
    rng: { roll: () => 1 },
    data: gameData,
    facts: { memorySourceThrough: fixture.source.seq },
  });
  if (!result.ok) throw new Error(`记忆编辑夹具失败：${result.reason}`);
  const record = LogRecordSchema.parse({
    kind: "action",
    seq: 1,
    at,
    requestId: `memory-${action}`,
    action: edit,
    commands: result.commands,
    notes: result.notes,
    patches: result.patches,
  });
  const serialized = [fixture.source, record].map(serializeRecord).join("");
  const records = parseLog(serialized).records;
  // JSON round-trip the initial snapshot as a save export/import would, then replay actual patches.
  const base = JSON.parse(JSON.stringify({ nextSeq: 0, world: initial })) as {
    nextSeq: number;
    world: WorldState;
  };
  const world = replay(base, records);
  return { ...fixture, corrected: world, records, serialized, base };
}

function replayChecks(): void {
  for (const action of ["edit", "remove"] as const) {
    const fixture = editedFixture(action);
    const corrected = memoryRules.MemoryStateSchema.parse(stateOf(fixture.corrected, "memory"));
    check(`${action}：保存并重放纠错截止序号`, corrected.corrections["0"]?.through === 0);
    check(
      `${action}：只使目标场衍生记忆失效`,
      corrected.active === null &&
        corrected.pending["0"] === undefined &&
        corrected.pending["1"]?.text === "别场待整理" &&
        Object.keys(corrected.anchors).length === 0,
    );
    check(
      `${action}：旧原文不再作为记忆来源`,
      effectiveTurns(memoryRecords(fixture.corrected, fixture.records)).length === 0,
    );
    check(
      `${action}：摘要结果正确`,
      action === "remove"
        ? corrected.scenes.length === 0
        : corrected.scenes[0]?.text === "纠正后的摘要",
    );
    const undo = LogRecordSchema.parse({ kind: "void", seq: 2, at, target: 1, reason: "undo" });
    const undone = parseLog(fixture.serialized + serializeRecord(undo)).records;
    const restored = replay(fixture.base, undone);
    check(
      `${action}：撤回操作后重放恢复原记忆`,
      equal(stateOf(restored, "memory"), stateOf(fixture.world, "memory")),
    );
    check(
      `${action}：撤回后原回合重新参与记忆`,
      effectiveTurns(memoryRecords(restored, undone))
        .map((record) => record.seq)
        .join(",") === "0",
    );
    const stale = { nextSeq: 2, world: fixture.corrected };
    let rejected = false;
    try {
      replay(stale, undone);
    } catch (error) {
      rejected = error instanceof SnapshotStaleError;
    }
    check(`${action}：含已撤回编辑的快照明确拒绝`, rejected);
    check(
      `${action}：选取最新有效快照恢复`,
      pickSnapshot([fixture.base, stale], undone)?.nextSeq === 0,
    );
  }
}

function archivalChecks() {
  const { corrected, records } = editedFixture("edit");
  const memory = memoryRules.MemoryStateSchema.parse(stateOf(corrected, "memory"));
  const snapshots = Array.from({ length: memoryRules.MEMORY_KEPT }, (_, i) => ({
    scene: i + 1,
    title: "雨夜",
    text: `雨夜里的第 ${i + 1} 次记录。`,
    people: [],
    place: null,
    importance: "normal" as const,
    keywords: [],
    at: initial.time,
  }));
  const full = structuredClone({ ...memory, scenes: [...memory.scenes, ...snapshots] });
  const saved = memoryRules.applySceneSummary(
    full,
    {
      type: "memory.scene",
      scene: 201,
      title: "雨停",
      text: "雨停了。",
      people: [],
      place: null,
      importance: "normal",
      keywords: [],
    },
    initial.time + 1,
  );
  check(
    "超过 200 条普通摘要后仍保留更正文",
    saved.ok &&
      full.scenes.length === 201 &&
      full.scenes[0]?.text === "纠正后的摘要" &&
      full.scenes[1]?.scene === 2,
  );
  const evicted = applyDomainEvents(
    corrected,
    eventsForOperation("memory", memory, { ...memory, scenes: [] }),
  ).world;
  const pool = memoryPool(evicted, records, 0, 0, "纠正后的摘要");
  check(
    "从有效编辑记录恢复已被淘汰的更正，原文继续失效",
    pool.some((row) => row.id === "scene:0" && row.text === "纠正后的摘要") &&
      !pool.some((row) => row.id === "turn:0"),
  );
  const missing: number[] = [];
  memoryPool(evicted, records.slice(0, 1), 0, 0, "", new Set(), (scene) => missing.push(scene));
  check("缺少编辑来源时明确报告受影响场次", equal(missing, [0]));
  const late = LogRecordSchema.parse({
    kind: "background",
    seq: 1,
    sourceSeq: 0,
    at,
    sceneId: "0",
    task: "summary",
    payload: {},
    patches: [],
  });
  const undo = LogRecordSchema.parse({ kind: "void", seq: 2, at, target: 0, reason: "undo" });
  check(
    "撤回来源使后台结果和旧正文同时失效",
    memoryRecords(initial, [...records.slice(0, 1), late, undo]).every(
      (row) => row.kind === "void",
    ),
  );
}

function preparedCheckpoint(): TurnCheckpoint {
  const input = { text: "继续检查桌面" };
  return TurnCheckpointSchema.parse({
    schemaVersion: 5,
    turnId: "memory-eval-turn",
    saveId: "memory-eval",
    baseVersion: 0,
    input,
    inputKey: turnInputKey(input),
    stage: "prepared",
    updatedAt: at,
    prepared: {
      liveInput: input,
      ooc: false,
      recalled: [{ id: "anchor:frozen-fact", title: "冻结的记忆", text: "准备时门卡在桌上。" }],
      expanded: [],
      decided: ["只检查桌面，不拿取物品。"],
      budgetTrace: {
        window: 32_768,
        history: 0,
        recapTokens: 0,
        parts: [{ part: "reply", label: "回复", tokens: 0, limit: 400 }],
        total: 100,
        limit: 32_368,
        cuts: [],
      },
      promptModules: ["memory-eval-frozen-module"],
      narrateMessages: [
        { role: "system", content: "冻结的旧系统提示。" },
        {
          role: "system",
          content: "冻结的旧前情：准备时门卡在桌上。",
          contextSource: "builtin-recap",
        },
        { role: "user", content: "冻结的旧请求：继续检查桌面。" },
      ],
      maxOutputTokens: 400,
      sampling: { temperature: 0.42, topP: 0.83, topK: 17 },
      presetName: "已保存的旧预设",
      narrationPreset: { regex: [] },
      auxUsage: { inputTokens: 0, outputTokens: 0 },
      repairs: 0,
      repairUsage: { inputTokens: 0, outputTokens: 0 },
      notes: [],
      dropped: [],
      flags: [],
    },
  });
}

async function checkpointChecks(): Promise<void> {
  const checkpoint = preparedCheckpoint();
  const invalid = TurnCheckpointSchema.safeParse({
    ...checkpoint,
    prepared: { ...checkpoint.prepared, liveInput: { text: "不同的行动" } },
  });
  check("checkpoint：准备产物与原始行动不一致时拒绝", !invalid.success);
  const calls: LlmRequest[] = [];
  const checkpoints: TurnCheckpoint[] = [];
  const stages: string[] = [];
  const narrative = "你花了一分钟检查桌面，没有带走任何物件。";
  const extract = {
    choices: [],
    narrativeChanges: {
      updates: [
        { target: { kind: "world", id: "world" }, delta: { time: 1 }, evidence: [narrative] },
      ],
      creates: [],
      removals: [],
      facts: [],
      unresolved: [],
    },
    sceneMemory: { text: "你检查了桌面，没有带走任何物件。" },
    sceneEnd: false,
    pin: false,
    clutch: false,
    dropped: [],
  };
  const llm: LlmClient = {
    async *stream(request): AsyncIterable<LlmEvent> {
      calls.push(JSON.parse(JSON.stringify(request)) as LlmRequest);
      if (request.purpose === "aux" && calls.filter((call) => call.purpose === "aux").length > 1)
        throw new Error("恢复场景不应重新判断、重试或调用其他辅助请求");
      yield {
        type: "text",
        text: request.purpose === "narrator" ? narrative : JSON.stringify(extract),
      };
      yield { type: "done", finishReason: "stop", usage: { inputTokens: 100, outputTokens: 20 } };
    },
  };
  const changedMemory = {
    ...memory0,
    active: {
      scene: 0,
      place: null,
      text: "恢复时新增的记忆，不能替换旧准备消息。",
      at: initial.time,
    },
  };
  const world = applyDomainEvents(
    initial,
    eventsForOperation("memory", memory0, changedMemory),
  ).world;
  const result = await runNarratorTurn(
    {
      llm,
      rng: { roll: () => 1 },
      data: gameData,
      checkpoint,
      saveId: checkpoint.saveId,
      baseVersion: checkpoint.baseVersion,
      contextWindow: 65_536,
      maxOutputTokens: 600,
      offscreen: null,
      deferOffscreen: true,
      preset: {
        name: "恢复时切换的新预设",
        entries: [
          {
            id: "new",
            name: "新条目",
            role: "system",
            content: "不能进入旧准备消息的新预设。",
            enabled: true,
            depth: null,
          },
        ],
        regex: [],
        sampling: { temperature: 0.99, topP: 0.99, topK: 99 },
      },
      onStage: (stage) => stages.push(stage.label),
      onCheckpoint: (saved) => {
        checkpoints.push(saved);
      },
    },
    world,
    [] as LogRecord[],
    { kind: "action", input: checkpoint.input },
  );
  const request = calls.find((call) => call.purpose === "narrator");
  check(
    "checkpoint：跳过准备阶段且只调用正文与抽取",
    stages.includes("从断点恢复") &&
      calls.length === 2 &&
      calls[0]?.purpose === "narrator" &&
      calls[1]?.purpose === "aux",
  );
  check(
    "checkpoint：恢复时完整使用冻结的消息及原顺序",
    equal(request?.messages, checkpoint.prepared.narrateMessages),
  );
  check(
    "checkpoint：切换预设后仍使用保存的采样",
    request?.temperature === 0.42 && request.topP === 0.83 && request.topK === 17,
  );
  check(
    "checkpoint：只按新连接预算更新输出上限",
    request?.maxOutputTokens === 600 && checkpoints[0]?.prepared.budgetTrace.window === 65_536,
  );
  check(
    "checkpoint：已冻结消息在断点回写时保持不变",
    checkpoints.length >= 3 &&
      checkpoints.every((saved) =>
        equal(saved.prepared.narrateMessages, checkpoint.prepared.narrateMessages),
      ),
  );
  check(
    "checkpoint：各阶段断点均可 JSON 往返解析",
    checkpoints.every(
      (saved) => TurnCheckpointSchema.safeParse(JSON.parse(JSON.stringify(saved))).success,
    ),
  );
  check(
    "checkpoint：恢复后完成确定性结算",
    result.kind === "done" &&
      result.turn.draft !== true &&
      result.turn.unsettled === undefined &&
      result.turn.world.time === world.time + 1,
  );
  check(
    "checkpoint：完成结果保留冻结记忆及提示诊断",
    result.kind === "done" &&
      equal(result.turn.recalled, checkpoint.prepared.recalled) &&
      equal(result.turn.messages, checkpoint.prepared.narrateMessages),
  );
}

async function main(): Promise<void> {
  replayChecks();
  archivalChecks();
  await checkpointChecks();
  console.log(`\n记忆回放与断点评估：${assertions - failures.length}/${assertions} 项通过。`);
  console.log("本工具验证确定性保存/重放/恢复契约，不评判模型对人物知情边界或来源冲突的语义遵守。");
  if (failures.length > 0) process.exitCode = 1;
}

await main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
