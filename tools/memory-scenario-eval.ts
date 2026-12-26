import {
  DEFAULT_LOADOUT,
  DEFAULT_OPENING,
  gameContent,
  gameData,
  openingPremise,
} from "@cp/content";
import {
  applyDomainEvents,
  applyExpandedPreset,
  applyPlayerAction,
  applyWorldbookDepth,
  buildExtractPrompt,
  buildNarratorPrompt,
  eventsForOperation,
  type LlmMessage,
  type LlmRequest,
  type LogRecord,
  LogRecordSchema,
  MIN_SCORE,
  memoryPool,
  memoryRules,
  type NarratorDeps,
  newGameWorld,
  npcRules,
  phoneRules,
  readTavernPreset,
  readTavernWorldbook,
  registry,
  requestInputTokens,
  resolveWorldbooks,
  runNarratorTurn,
  scoreMemories,
  stateOf,
  type TurnCheckpoint,
  TurnCheckpointSchema,
  TurnInputSchema,
  type TurnRecord,
  type WorldState,
  worldRules,
} from "@cp/core";
import { TurnBuilder } from "../packages/core/src/narrator/pipeline/builder";
import {
  expandPreparationMemories,
  retrievePreparationMemories,
} from "../packages/core/src/narrator/pipeline/prepare-memory";
import { runPrepareStage } from "../packages/core/src/narrator/pipeline/prepare-stage";
import type { PrepareStageContext } from "../packages/core/src/narrator/pipeline/prepare-types";
import { readSceneMemory, sceneMemoryContext } from "../packages/core/src/narrator/scene-memory";
import { extractSpeech } from "../packages/core/src/narrator/speech";
import type { MemoryAnchor, MemoryState } from "../packages/core/src/systems/memory/schema";
import { requestTask } from "./narrator-eval/scripted";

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

const at = new Date(0).toISOString();
function turn(seq: number, text: string, properties: Partial<TurnRecord> = {}): TurnRecord {
  return {
    kind: "turn",
    seq,
    at,
    requestId: `fixture-${seq}`,
    baseVersion: seq,
    input: actionInput("继续。"),
    commands: [],
    dropped: [],
    patches: [],
    scene: 0,
    text,
    ...properties,
  };
}

const emptyPlanner = {
  entityReferences: [],
  possibleNewPeople: [],
  memoryQueries: [],
  sceneNeeds: [],
};

type PlannerLookup = { inventory: string } | { memory: string; proposal: string };

function plannerReply(request: LlmRequest, input: string, lookup?: PlannerLookup): string {
  if (request.purpose !== "aux" || request.responseFormat?.name !== "planner")
    throw new Error(`预期 planner@aux，实际 ${requestTask(request)}@${request.purpose}`);
  const user = request.messages.at(-1);
  if (user?.role !== "user" || !user.content.endsWith(`【玩家原始输入】\n${input}`))
    throw new Error(`Planner 未收到本轮原始输入：${input}`);
  if (lookup && "memory" in lookup) {
    if (
      !user.content
        .split("【近期对话节选】")[1]
        ?.split("【可核对的既有对象候选")[0]
        ?.includes(lookup.proposal)
    )
      throw new Error("Planner 的近期对话缺少上一轮交易提议");
    return JSON.stringify({
      ...emptyPlanner,
      memoryQueries: [{ query: lookup.memory, evidence: input }],
    });
  }
  return JSON.stringify(
    lookup
      ? {
          ...emptyPlanner,
          sceneNeeds: [{ kind: "inventory", query: lookup.inventory, evidence: input }],
        }
      : emptyPlanner,
  );
}

function hasPlannerJson(text: string): boolean {
  return /"(?:entityReferences|possibleNewPeople|memoryQueries|sceneNeeds)"\s*:/u.test(text);
}

async function prepare(
  text: string,
  records: readonly LogRecord[],
  world = world0,
  options: Partial<NarratorDeps> = {},
  lookup?: PlannerLookup,
  inspectPlanner?: (request: LlmRequest) => void,
) {
  let plannerCalls = 0;
  const deps: NarratorDeps = {
    llm: {
      async *stream(request) {
        inspectPlanner?.(request);
        if (++plannerCalls !== 1) throw new Error("准备阶段重复调用 Planner");
        yield { type: "text", text: plannerReply(request, text, lookup) };
        yield { type: "done", finishReason: "stop" };
      },
    },
    rng: { roll: () => 1 },
    data: gameData,
    contextWindow: 32_000,
    ...options,
  };
  const prepared = await runPrepareStage({
    deps,
    world,
    records,
    plan: { kind: "action", input: actionInput(text) },
    extras: { data: gameData, startTime: world.time },
    inFlashback: false,
    legacyOoc: false,
    b: new TurnBuilder(deps),
  });
  if (plannerCalls !== 1) throw new Error(`准备阶段 Planner 调用次数错误：${plannerCalls}`);
  if (
    hasPlannerJson(prepared.plannerContext ?? "") ||
    prepared.narrateMessages.some((m) => hasPlannerJson(m.content))
  )
    throw new Error("Planner JSON 直接进入准备断点引用或正文提示");
  return prepared;
}

function preset(size: number) {
  return {
    name: "预算压力",
    entries: [
      {
        id: "one",
        name: "style",
        enabled: true,
        role: "system" as const,
        depth: null,
        content: "风".repeat(size),
      },
    ],
    regex: [],
    sampling: {},
  };
}

async function promptSlotChecks() {
  const history = [turn(0, "A1", { input: actionInput("U1") })];
  const entry = (id: string, depth: number, role = "assistant") => ({
    identifier: id,
    content: id,
    role,
    injection_position: 1,
    injection_depth: depth,
  });
  const style = readTavernPreset(
    {
      prompts: [
        entry("P0", 0),
        entry("P1a", 1),
        entry("P1b", 1, "user"),
        entry("P99", 99, "system"),
        entry("off", 1),
      ],
      prompt_order: [
        {
          order: ["P0", "P1b", "off", "P1a", "P99"].map((identifier) => ({
            identifier,
            enabled: identifier !== "off",
          })),
        },
      ],
      extensions: {
        regex_scripts: [
          { placement: [2], findRegex: "A1", replaceString: "A1副本", promptOnly: true },
        ],
      },
    },
    "原文锚点",
  );
  const book = readTavernWorldbook(
    {
      entries: [
        { id: "w0", content: "W0", constant: true, position: 4, depth: 0, role: 1 },
        { id: "w1b", content: "W1b", constant: true, position: 4, depth: 1, role: 2, order: 9 },
        { id: "w1a", content: "W1a", constant: true, position: 4, depth: 1, role: 0, order: 1 },
        { id: "w99", content: "W99", constant: true, position: 4, depth: 99, role: 2 },
        { id: "static", content: "当前宏 {{lastUserMessage}}", constant: true, position: 0 },
      ],
    },
    "深度",
  );
  if (!book.ok || !style.ok) throw new Error("原文槽位夹具无效");
  const worldbooks = [{ ...book.worldbook, id: "slots" }];
  const preset = style.preset;
  const plain = await prepare("U2", history, world0, { preset });
  const mixed = await prepare("U2", history, world0, { preset, worldbooks });
  const sig = (messages: readonly LlmMessage[]) =>
    messages
      .map((m, index) => {
        const content =
          index === 0
            ? "S"
            : index === messages.length - 1
              ? "U2"
              : m.content.includes("U1")
                ? "U1"
                : m.content;
        return `${m.role}:${content}`;
      })
      .join(" ");
  check(
    "以原文为锚，世界书不占预设深度；同槽按世界书 order、预设 prompt_order 与原 role 注入",
    sig(plain.narrateMessages) ===
      "system:S system:P99 user:U1 user:P1b assistant:P1a assistant:A1副本 assistant:P0 user:U2" &&
      sig(mixed.narrateMessages) ===
        "system:S assistant:W99 system:P99 user:U1 system:W1a assistant:W1b user:P1b assistant:P1a assistant:A1副本 user:W0 assistant:P0 user:U2" &&
      history[0]?.text === "A1",
    `${sig(plain.narrateMessages)} / ${sig(mixed.narrateMessages)}`,
  );
  const source = (id: string) => mixed.budgetTrace.sources?.find((s) => s.id === id);
  check(
    "超深说明、易变常驻缓存边界及原文引用定位到实际发送消息",
    source("preset:P99")?.reason.includes("99 → 2") === true &&
      source("worldbook:slots:w99")?.reason.includes("99 → 2") === true &&
      source("worldbook:slots:static")?.message === 0 &&
      source("worldbook:slots:static")?.reason.includes("缓存") === true &&
      mixed.narrateMessages[0]?.content.startsWith("【附加世界书（常驻）】\n当前宏 U2") === true &&
      source("turn:0")?.message === 8 &&
      source("preset:P0")?.message === 10 &&
      mixed.budgetTrace.total ===
        requestInputTokens({ purpose: "narrator", messages: mixed.narrateMessages }),
    "来源索引、宏位置或完整估算错误",
  );
  const empty = await prepare("U2", [], world0, { preset, worldbooks });
  check(
    "无原文时深度钳在系统之后、本轮输入之前，预填仍紧贴尾条",
    empty.narrateMessages[0]?.content.startsWith("【附加世界书") === true &&
      empty.narrateMessages.at(-2)?.content === "P0" &&
      empty.narrateMessages.at(-1)?.role === "user" &&
      empty.budgetTrace.sources?.some(
        (s) => s.id === "preset:P99" && s.reason.includes("99 → 0"),
      ) === true,
    sig(empty.narrateMessages),
  );
  const original: LlmMessage[] = [
    { role: "system", content: "S" },
    { role: "system", content: "R", contextSource: "builtin-recap" },
    { role: "user", content: "U1" },
    { role: "assistant", content: "A1" },
    { role: "user", content: "U2" },
  ];
  const resolved = resolveWorldbooks(worldbooks, {
    inputText: "U2",
    recentTurnTexts: [],
    sceneTerms: [],
    macro: { user: "玩家", char: "叙事者", lastUserMessage: "U2", roll: () => 1 },
  });
  const withBook = applyWorldbookDepth(
    original,
    resolved.atDepth.filter((h) => h.depth === 0),
  );
  const sequence = applyExpandedPreset(withBook, {
    head: [],
    inChat: [1, 99].map((depth) => ({
      depth,
      message: { role: "assistant", content: `P${depth}` },
    })),
  })
    .map((m) => m.content)
    .join(" ");
  check(
    "单独组合注入接口也不跨越系统与前情、不重复计入世界书",
    sequence === "S R P99 U1 P1 A1 W0 U2",
    sequence,
  );
}

async function longHistoryChecks() {
  const history = Array.from({ length: 300 }, (_, seq) => turn(seq, "雨还在下。"));
  history[0] = turn(0, "纸条上的旧柜号为 EQ-010。");
  history[127] = turn(127, "纸条上的旧柜号为 EQ-127。");
  history[200] = turn(200, "你收好纸条。", { input: actionInput("这是门牌号码 EQ-200。") });
  history[220] = turn(220, `K-12。${"雨".repeat(500)}纸条上的旧柜号为 EQ-220。旁边写着 K-1。`);
  const errands = Array.from({ length: 10 }, (_, i) => ({
    ...factAnchor(`errand-${i + 1}`, `代领钟塔街第${i + 1}号包裹。`),
    kind: "promise" as const,
    keywords: ["钟塔街"],
    at: world0.time - 20 + i,
  }));
  const district = withMemory(world0, {
    ...memory0,
    anchors: Object.fromEntries(errands.map((e) => [e.id, e])),
  });
  for (const contextWindow of [32_000, 128_000, 512_000]) {
    const opts = { contextWindow };
    for (const [query, seq, needle] of [
      ["EQ-010", 0, "旧柜号为 EQ-010"],
      ["EQ-127", 127, "旧柜号为 EQ-127"],
      ["我之前记下的 EQ-127 是在哪张纸上？", 127, "旧柜号为 EQ-127"],
      ["EQ-200", 200, "玩家原话（意图或自述）：这是门牌号码 EQ-200"],
      ["EQ-220", 220, "旧柜号为 EQ-220"],
      ["k-1", 220, "旁边写着 K-1"],
    ] as const) {
      const prepared = await prepare(query, history, world0, opts);
      const hit = prepared.budgetTrace.sources?.find((s) => s.id === `turn:${seq}`);
      check(
        `${contextWindow} 窗口，300 轮内追溯 ${query}`,
        !!hit && prepared.narrateMessages[hit.message]?.content.includes(needle) === true,
        "定位或原文片段不匹配",
      );
    }
    const prepared = await prepare("钟塔街", [], district, opts);
    const final = prepared.narrateMessages.map((m) => m.content).join("\n");
    check(
      `${contextWindow} 窗口，十条承诺各出现一次`,
      errands.every((e) => final.split(e.text).length === 2) &&
        prepared.references?.anchors.length === 10,
      "同主题来源占用重复名额",
    );
  }
  const pressure = Array.from({ length: 20 }, (_, seq) =>
    turn(seq, `${seq === 8 ? "D47-XR。" : ""}${"雨".repeat(780)}`),
  );
  const style = readTavernPreset(
    {
      prompts: [
        { identifier: "style", content: "风".repeat(11000) },
        {
          identifier: "pre",
          role: "assistant",
          content: "预填 {{roll:1d6}}",
          injection_position: 1,
          injection_depth: 0,
        },
        { identifier: "head", role: "user", content: "世界书同文" },
      ],
      prompt_order: [
        { order: [{ identifier: "head" }, { identifier: "style" }, { identifier: "pre" }] },
      ],
    },
    "裁剪",
  );
  const book = readTavernWorldbook(
    {
      entries: [
        { id: "depth", content: "世界书同文", constant: true, position: 4, depth: 0, role: 2 },
        { id: "ghost", content: "问题假设触发了世界书", key: ["紫色钟塔"] },
      ],
    },
    "顺序",
  );
  if (!book.ok || !style.ok) throw new Error("合成预设或世界书格式错误");
  let rolls = 0;
  const options = {
    preset: style.preset,
    worldbooks: [{ ...book.worldbook, id: "wb" }],
    rng: { roll: () => ++rolls },
  };
  const prepared = await prepare("D47-XR", pressure, world0, options);
  const messages = prepared.narrateMessages;
  check(
    "历史裁至 8 轮，重新选中 turn:8",
    prepared.budgetTrace.history === 8 &&
      prepared.recalled.some((m) => m.id === "turn:8" && m.text.includes("D47-XR")) &&
      prepared.budgetTrace.total <= prepared.budgetTrace.limit,
    JSON.stringify(prepared.budgetTrace.cuts),
  );
  check(
    "裁剪复用一次宏，保留预设顺序、深度条目、助手预填与正确来源",
    rolls === 1 &&
      messages[0]?.role === "user" &&
      messages[1]?.content.startsWith("风") === true &&
      messages.at(-2)?.content === "预填 1" &&
      messages.at(-3)?.role === "assistant" &&
      prepared.budgetTrace.sources?.some(
        (s) => s.id === "worldbook:wb:depth" && s.message === messages.length - 3,
      ) === true,
    "消息位置或掷骰次数错误",
  );
  const ooc = await prepare("继续。", [turn(0, "【场外回答】紫色钟塔", { ooc: true })], world0, {
    worldbooks: options.worldbooks,
  });
  check(
    "仅自由场外回答出现的词不进剧情历史或触发世界书",
    !ooc.narrateMessages.some(
      (m) => m.content.includes("紫色钟塔") || m.content.includes("问题假设触发了世界书"),
    ),
    "场外假设进入剧情",
  );
  return errands;
}

/** 正常回合入口，保存每一步真实请求，使用固定的本地正文和账目。 */
async function scriptedTurn(
  text: string,
  narrative: string,
  options: {
    world?: WorldState;
    records?: readonly LogRecord[];
    replyTo?: number;
    mode?: "ooc";
    deps?: Partial<NarratorDeps>;
    resolveId?: string;
  } = {},
) {
  const { world = world0, records = [], replyTo, resolveId } = options;
  const calls: LlmRequest[] = [];
  const checkpoints: TurnCheckpoint[] = [];
  const input = TurnInputSchema.parse({ text, replyTo, mode: options.mode });
  const clean = extractSpeech(narrative, {}).narrative;
  const ooc = input.mode === "ooc";
  const stage = options.deps?.checkpoint?.stage;
  const expected: string[] = [];
  if (!stage && !ooc) expected.push("planner");
  if (!stage || stage === "prepared") expected.push("narrate");
  if (stage !== "extracted" && !ooc) expected.push("extract");
  const extract = {
    itemFlows: [],
    ...(replyTo
      ? { society: { messages: [{ id: String(replyTo), reply: text, evidence: [clean] }] } }
      : {}),
    ...(resolveId
      ? {
          facts: {
            resolves: [
              {
                id: resolveId,
                value: {
                  outcome: "fulfilled",
                  text: "信封已归还。",
                  evidence: { source: "narrative", quote: clean },
                },
              },
            ],
          },
        }
      : {}),
    choices: [],
    sceneMemory: { text: "已核对本轮经过。" },
    sceneEnd: false,
    pin: false,
    clutch: false,
    dropped: [],
  };
  const result = await runNarratorTurn(
    {
      llm: {
        async *stream(request) {
          calls.push(request);
          const task = requestTask(request);
          if (task !== expected[calls.length - 1])
            throw new Error(
              `请求顺序不符：预期 ${expected.join(" → ")}，实际 ${calls.map(requestTask).join(" → ")}`,
            );
          yield {
            type: "text",
            text:
              task === "planner"
                ? plannerReply(request, input.text)
                : task === "narrate"
                  ? narrative
                  : JSON.stringify(extract),
          };
          yield { type: "done", finishReason: "stop" };
        },
      },
      rng: { roll: () => 1 },
      data: gameData,
      contextWindow: 32_000,
      auxContextWindow: 32_000,
      startTime: world.time,
      saveId: "offline",
      baseVersion: records.length,
      onCheckpoint: async (cp) => {
        checkpoints.push(TurnCheckpointSchema.parse(JSON.parse(JSON.stringify(cp))));
      },
      ...options.deps,
    },
    world,
    records,
    { kind: "action", input },
  );
  if (result.kind !== "done") throw new Error(`脚本回合被拦截：${result.reason}`);
  if (
    result.turn.draft ||
    Boolean(result.turn.ooc) !== ooc ||
    result.turn.unsettled !== undefined ||
    calls.length !== expected.length
  )
    throw new Error(
      `未完成脚本回合 ${text}：${result.turn.unsettled ?? calls.map(requestTask).join(" → ")}`,
    );
  return {
    calls,
    checkpoints,
    turn: result.turn,
    // 完整请求顺序已逐项核对；原有跨阶段记忆断言只对正文与抽取检查，不要求 Planner 拿到全文。
    storyRequests: calls
      .filter((request) => requestTask(request) !== "planner")
      .map((request) => request.messages.map((m) => m.content).join("\n")),
  };
}

async function ellipticalTradeCheck() {
  const input = "行，就按你说的办。";
  const proposal = "店员说：“按寄存单上的约定抵掉押金，余款交货时再付，行吗？”";
  const receipt = "寄存单编号 DX-417。柜台已经收下押金七十欧元，交货时抵扣。";
  const records = Array.from({ length: 32 }, (_, seq) => turn(seq, "雨还没停。"));
  records[0] = turn(0, receipt);
  records[31] = turn(31, proposal);
  const marker = "规划指令ZX92";
  // 同一段历史做空计划对照，避免前情或常规召回误充 Planner 补查。
  const baseline = await prepare(input, records);
  const external: string[] = [];
  const prepared = await prepare(
    input,
    records,
    world0,
    {
      embedder: {
        async embed(texts) {
          external.push(texts.length === 1 ? (texts[0] ?? "") : "文档");
          return [];
        },
      },
      reranker: {
        async rerank(query) {
          external.push(query);
          return [];
        },
      },
    },
    { memory: `DX-417 押金 ${marker}`, proposal },
  );
  const source = prepared.budgetTrace.sources?.find((s) => s.id === "turn:0");
  check(
    "省略句承接上一轮交易提议，Planner 仅本地补查旧收据，不传计划指令或重复外调",
    !baseline.narrateMessages.some((m) => m.content.includes(receipt)) &&
      prepared.recalled.some((m) => m.id === "turn:0" && m.text.includes(receipt)) &&
      source?.message === prepared.narrateMessages.length - 1 &&
      prepared.narrateMessages[source.message]?.content.includes(receipt) === true &&
      ![
        prepared.plannerContext ?? "",
        ...prepared.decided,
        ...prepared.narrateMessages.map((m) => m.content),
      ].some((s) => s.includes(marker)) &&
      external.join("|") === `${input}|文档|${input}`,
    JSON.stringify({ source, external, recalled: prepared.recalled.map((m) => m.id) }),
  );
}

/** 同一份长档覆盖冷层、近期原文、异步来源和角色视角；只用固定回复和本地打分。 */
async function mixedHistoryChecks() {
  const records: LogRecord[] = Array.from({ length: 300 }, (_, seq) =>
    turn(seq, seq >= 280 ? "雨".repeat(780) : "雨还没停。", { scene: seq }),
  );
  const proposal = "店员问：按早先的抵扣约定办理吗？";
  records[0] = turn(0, `${"雨".repeat(480)}寄存单 DR-981，预收押金。`);
  records[299] = turn(299, proposal, { scene: 299 });
  const obsolete = "旧保险柜 VOID-17";
  records[91] = turn(91, obsolete, { scene: 91 });
  records[92] = turn(92, "保险柜编号已改为 SAFE-812。", { scene: 92, replaces: 91 });
  records[293] = turn(293, "撤回的地址 UNDO-21", { scene: 293 });
  records.push(LogRecordSchema.parse({ kind: "void", seq: 300, at, target: 293, reason: "undo" }));
  records[294] = turn(294, "未定稿 DRAFT-33", { draft: true, scene: 294 });
  records[295] = turn(295, "未结算 FAIL-37", { unsettled: "待修复", scene: 295 });
  records[296] = turn(296, "场外假设 OOC-81", { ooc: true, scene: 296 });
  const old = "错误代号 STALE-193，见面地点是码头。";
  records[90] = turn(90, old, { scene: 90 });
  const corrected = "更正：碰头的地点是车站。";
  const promise: MemoryAnchor = {
    ...factAnchor("return-key", "答应归还钥匙。", [], 8),
    kind: "promise",
    at: world0.time - 50,
    resolution: {
      scene: 180,
      at: world0.time - 10,
      outcome: "cancelled",
      text: "对方已撤销要求。",
      evidence: { source: "narrative", quote: "不用还了。" },
    },
  };
  records[8] = turn(8, promise.text, { scene: 8 });
  records[180] = turn(180, "对方撤销要求：不用还了。", { scene: 180 });
  const npcState = stateOf<npcRules.NpcState>(world0, "npc");
  const sample = Object.values(npcState.npcs).find((n) => n.alive);
  if (!sample) throw new Error("同名夹具缺少人物");
  const first = "twin-east";
  const second = "twin-west";
  const secret = "私聊密码 ICE-773，旁人没有收到。";
  const relay = "对方只转告了接头地点：书店。";
  const twin = (id: string, text: string): npcRules.Npc => ({
    ...sample,
    id,
    name: "白鸦",
    alias: id === first ? "东岸联络人" : "西岸联络人",
    met: true,
    following: false,
    lastSeenAt: null,
    memories: [text],
    memorySources: [[{ kind: "message", scene: 9, at: world0.time - 1 }]],
  });
  const populated = applyDomainEvents(
    world0,
    eventsForOperation("npc", npcState, {
      ...npcState,
      npcs: { ...npcState.npcs, [first]: twin(first, secret), [second]: twin(second, relay) },
    }),
  ).world;
  const original = withMemory(populated, {
    ...memory0,
    anchors: { [promise.id]: promise },
    scenes: [
      {
        scene: 90,
        title: "旧会面 STALE-193",
        text: old,
        importance: "key",
        keywords: ["STALE-193"],
        people: [first],
        at: world0.time,
        place: null,
      },
    ],
  });
  const action = {
    type: "editMemory",
    what: "scene",
    action: "edit",
    scene: 90,
    before: old,
    text: corrected,
  } as const;
  const edited = applyPlayerAction(original, action, {
    rng: { roll: () => 1 },
    data: gameData,
    facts: { memorySourceThrough: 300 },
  });
  if (!edited.ok) throw new Error(edited.reason);
  records.push(
    LogRecordSchema.parse({
      kind: "action",
      seq: 301,
      at,
      requestId: "fixture-edit",
      action,
      commands: edited.commands,
      patches: edited.patches,
      notes: edited.notes,
    }),
  );
  const world = edited.world;
  const cases = [
    [65, "医务室在河边。", "诊所在哪儿？"],
    [77, "寄存柜放在东边。", "储物柜的位置？"],
    [102, "付了三百欧元定金。", "订金交过多少？"],
    [132, "接头地点是钟楼。", "在哪碰头？"],
    [157, "取消了上次的约定。", "那次约定作废了吗？"],
    [166, "交货时间改到周五。", "几时交付？"],
    [189, "失踪的搭档去了北区。", "那个失联的同伴呢？"],
    [220, "尾款已经结清。", "余款付清了吗？"],
  ] as const;
  for (const [seq, text] of cases) records[seq] = turn(seq, text, { scene: seq });
  let hits = 0;
  let retained = 0;
  let trimmed = 0;
  for (const [seq, text, input] of cases) {
    const deps: NarratorDeps = {
      contextWindow: 32000,
      data: gameData,
      rng: { roll: () => 1 },
      llm: {
        stream() {
          throw new Error("检索基线不应发模型请求");
        },
      },
    };
    const initial = await retrievePreparationMemories({
      deps,
      records,
      world,
      plan: { kind: "action", input: actionInput(input) },
      extras: { data: gameData },
      b: new TurnBuilder(deps),
      legacyOoc: false,
      inFlashback: false,
    });
    const result = await prepare(input, records, world, { preset: preset(13600) });
    const id = `turn:${seq}`;
    const hit = initial
      .candidatesFor(initial.hot, initial.recapTokens)
      .ranked.slice(0, 7)
      .some((row) => row.entry.id === id && row.score >= MIN_SCORE);
    if (hit) hits++;
    if (
      hit &&
      result.budgetTrace.sources?.some(
        (source) =>
          source.id === id && result.narrateMessages[source.message]?.content.includes(text),
      )
    )
      retained++;
    if (result.budgetTrace.cuts.some((c) => c.includes("原文按缓存步长收紧"))) trimmed++;
  }
  console.log(
    `300 轮改述（无向量/重排、空规划，本地达阈值 Top7）：Recall@7 ${hits}/${cases.length}，裁剪后原文留存 ${retained}/${hits}，实际缩窗 ${trimmed}/${cases.length}。`,
  );
  check(
    "300 轮改述：真实缩窗后仍能定位本地命中来源",
    hits === cases.length && retained === hits && trimmed === cases.length,
    JSON.stringify({ hits, retained, trimmed }),
  );
  const forbidden = /VOID-17|UNDO-21|DRAFT-33|FAIL-37|OOC-81|STALE-193|ICE-773/u;
  const inspected: string[] = [];
  const captured: string[] = [];
  const capture = (stage: string, text: string) => {
    inspected.push(stage);
    if (forbidden.test(text)) captured.push(`${stage}:${text.match(forbidden)?.[0]}`);
  };
  const probe = await prepare(
    `问白鸦 ${second}，你收到的接头地点呢？`,
    records,
    world,
    {
      embedder: {
        async embed(texts) {
          capture("向量", texts.join("\n"));
          return [];
        },
      },
      reranker: {
        async rerank(_, texts) {
          capture("精排", texts.join("\n"));
          return [];
        },
      },
    },
    { memory: "ICE-773 STALE-193 VOID-17 UNDO-21 DRAFT-33 FAIL-37 OOC-81", proposal },
    (request) => capture("规划", JSON.stringify(request.messages)),
  );
  const messages = probe.narrateMessages.map((m) => m.content).join("\n");
  capture("正文", messages);
  check(
    "300 轮：同名按 ID 隔离秘密，只召回本人获转述内容；更正、换版、撤回与草稿不进入各阶段",
    inspected.join("|") === "向量|向量|精排|规划|正文" &&
      !captured.length &&
      messages.includes(relay) &&
      messages.includes(corrected) &&
      messages.includes("已取消：对方已撤销要求") &&
      !messages.includes("承诺，尚未兑现"),
    JSON.stringify({ inspected, captured, ids: probe.recalled.map((e) => e.id) }),
  );
  const correctedPool = memoryPool(world, records, 0, 0, "更正").find(
    (row) => row.id === "scene:90",
  );
  check(
    "纠错后重新建立摘要索引，不继承旧标题、关键词和人物",
    correctedPool?.text === corrected &&
      !correctedPool.people.includes(first) &&
      !JSON.stringify(correctedPool).includes("STALE-193"),
    JSON.stringify(correctedPool),
  );
  const recap = memoryRules.recapSection(stateOf<MemoryState>(world, "memory"), new Set());
  check(
    "玩家纠正后，旧标题只留面板，不由前情重注入",
    !!recap && recap.includes(corrected) && !recap.includes("STALE-193"),
    recap ?? "遗漏前情",
  );
  const direct = memoryPool(world, records, 0, 0, "ICE-773").find((entry) => entry.text === secret);
  check(
    "私信须由明确对象或玩家直接引用授权，知情者不扩展到同名人物",
    !memoryPool(world, records, 0, 0, "继续。").some((entry) => entry.text === secret) &&
      direct?.knownBy?.join("|") === `player|${first}` &&
      direct.sources?.[0]?.kind === "message",
    JSON.stringify(direct),
  );
  const ambiguous = await prepare("白鸦告诉了我什么？", records, world);
  check(
    "只有同名、没有 ID 时不猜测私聊来源",
    !ambiguous.references?.npcs.some((id) => [first, second].includes(id)) &&
      !ambiguous.narrateMessages.some(
        (m) => m.content.includes(secret) || m.content.includes(relay),
      ),
    JSON.stringify(ambiguous.references),
  );
  const cold = await prepare(
    "行，按原先的约定。",
    records,
    world,
    {},
    { memory: "DR-981", proposal },
  );
  check(
    "规划可本地追溯超过普通池上限的长文本，不获得强制保留权",
    cold.recalled.some((e) => e.id === "turn:0" && e.text.includes("寄存单 DR-981")) &&
      cold.budgetTrace.sources?.some((s) => s.id === "turn:0" && s.reason === "相关旧记忆") ===
        true,
    JSON.stringify(cold.recalled.map((e) => e.id)),
  );
  const competing = records.map((r) =>
    r.seq >= 110 && r.seq < 119
      ? turn(r.seq, `无关旧单 DIST-997 的第 ${r.seq} 张副本。`, { scene: r.seq })
      : r,
  );
  const ranked = await prepare(
    "取回 SAFE-812，别忘记原先的单据。",
    competing,
    world,
    {
      reranker: {
        async rerank(_, texts) {
          return texts.flatMap((text, index) =>
            text.includes("寄存柜") ? [{ index, score: 0.55 }] : [],
          );
        },
      },
      embedder: {
        async embed(texts) {
          return texts.map((text) =>
            text.includes("寄存柜") || text.includes("取回 SAFE-812") ? [1, 0] : [0, 1],
          );
        },
      },
    },
    { memory: "DIST-997", proposal },
  );
  check(
    "规划批量误命中不得挤掉玩家精确引用或原始向量/精排高相关项",
    ranked.recalled[0]?.id === "turn:92" &&
      ranked.budgetTrace.sources?.some((s) => s.id === "turn:92" && s.reason === "精确引用") ===
        true &&
      ranked.recalled[1]?.id === "turn:77" &&
      ranked.recalled.slice(2).some((e) => e.text.includes("DIST-997")) &&
      ranked.narrateMessages.some((m) => m.content.includes("保险柜编号已改为 SAFE-812")) &&
      !ranked.budgetTrace.sources?.some((s) => s.id === "turn:110" && s.reason === "精确引用"),
    JSON.stringify(ranked.recalled.map((e) => e.id)),
  );
}

async function crossStageChecks(errands: readonly MemoryAnchor[]) {
  await ellipticalTradeCheck();
  const prompt = "再看看刚才那款。";
  const recent = [turn(0, "店员提到了倾力治 2 型。")];
  const unplanned = await prepare(prompt, recent);
  const lookup = await prepare(
    prompt,
    recent,
    world0,
    {},
    { inventory: "倾力治 2 型 检索标记ZX81" },
  );
  const ref = "maxdoc-mk2=倾力治 2 型";
  check(
    "Planner 只用检索词核对本地目录，正文不接收原始计划或查询标记",
    unplanned.plannerContext === undefined &&
      lookup.plannerContext?.includes(ref) === true &&
      !lookup.plannerContext.includes("检索标记ZX81") &&
      lookup.narrateMessages.at(-1)?.content.includes(ref) === true &&
      !lookup.narrateMessages.some((m) => m.content.includes("检索标记ZX81")),
    JSON.stringify([unplanned.plannerContext, lookup.plannerContext]),
  );
  const ooc = await scriptedTurn("现在是几点？", "【场外回答】现在是晚上。", { mode: "ooc" });
  check(
    "显式场外模式只发正文，不规划、不抽取",
    ooc.calls.length === 1 &&
      ooc.calls[0]?.purpose === "narrator" &&
      ooc.checkpoints[0]?.prepared.ooc === true &&
      ooc.checkpoints[0].prepared.plannerContext === undefined &&
      !ooc.storyRequests.some(hasPlannerJson),
    ooc.calls.map(requestTask).join(" → "),
  );
  const old = phoneRules.PhoneStateSchema.parse(stateOf(world0, "phone"));
  const original = "只在西区的铜钟下见面。";
  const messages = Array.from({ length: 7 }, (_, i) => ({
    id: i + 1,
    from: "yoko-tsuru",
    name: "洋子",
    sender: "npc" as const,
    text: i ? `后续来信 ${i}` : original,
    at: world0.time - 10 + i,
    read: true,
    replied: false,
  }));
  const phone = applyDomainEvents(
    world0,
    eventsForOperation("phone", old, { ...old, messages, nextId: 8 }),
  ).world;
  const reply = await scriptedTurn("好，我会准时到。", "你发出了确认消息：“好，我会准时到。”", {
    world: phone,
    replyTo: 1,
  });
  check(
    "回复七条消息中的第一条，正文与抽取各收到一次原话",
    phoneRules.PhoneStateSchema.parse(stateOf(reply.turn.world, "phone")).messages[0]?.reply ===
      "好，我会准时到。" &&
      reply.storyRequests.length === 2 &&
      reply.storyRequests.every((r) => r.split(original).length === 2 && r.includes("yoko-tsuru")),
    "旧消息丢失或重复",
  );
  const envelope = {
    ...factAnchor("keep-envelope", "青色信封，日落归还。"),
    kind: "promise" as const,
  };
  const pending = withMemory(world0, {
    ...memory0,
    anchors: Object.fromEntries([...errands.slice(0, 8), envelope].map((e) => [e.id, e])),
  });
  const fulfilled = await scriptedTurn("青色信封", "你把青色信封递还给他。", {
    world: pending,
    resolveId: envelope.id,
  });
  const next = await prepare("青色信封", [], fulfilled.turn.world);
  check(
    "第九条承诺跨阶段保留原 ID，核销后下轮显示结果",
    fulfilled.storyRequests.every((r) => r.includes(envelope.id)) &&
      next.narrateMessages.some((m) => m.content.includes("已兑现：信封已归还")),
    JSON.stringify({
      visible: fulfilled.storyRequests.map((r) => r.includes(envelope.id)),
      state: stateOf<MemoryState>(fulfilled.turn.world, "memory").anchors[envelope.id],
      notes: fulfilled.turn.notes,
      selected: next.references,
    }),
  );
  const narrated = fulfilled.checkpoints.find(
    (cp) => cp.stage === "narrated" && !cp.narrated?.extractProgress,
  );
  if (!narrated) throw new Error("缺少定稿断点");
  const retry = await scriptedTurn("青色信封", "你把青色信封递还给他。", {
    world: pending,
    resolveId: envelope.id,
    deps: { checkpoint: narrated },
  });
  check(
    "定稿断点只续跑抽取并按原承诺结清",
    retry.calls.length === 1 &&
      retry.calls[0] !== undefined &&
      requestTask(retry.calls[0]) === "extract" &&
      retry.calls[0].purpose === "aux" &&
      retry.storyRequests[0] === fulfilled.storyRequests[1] &&
      stateOf<MemoryState>(retry.turn.world, "memory").anchors[envelope.id]?.resolution?.outcome ===
        "fulfilled",
    "续跑时丢失引用或再次生成正文",
  );
  let rejected = false;
  try {
    await scriptedTurn("青色信封", "你把青色信封递还给他。", { deps: { checkpoint: narrated } });
  } catch (error) {
    rejected = error instanceof Error && error.message.includes("引用与当前回合不一致");
  }
  check("同版号但引用对象已变的断点在请求前拒绝恢复", rejected, "沿用了失效的承诺");
  const speech = "“明晚八点，老地方。”";
  const first = await scriptedTurn("核对时间。", `⟦yoko-tsuru|现场⟧${speech}⟧`);
  const second = await scriptedTurn("核对时间。", `⟦cheri-nowlin|消息⟧${speech}⟧`);
  check(
    "同句不同说话人和渠道的归属可追溯，干净引文一致",
    first.storyRequests[1]?.includes("yoko-tsuru · 现场") === true &&
      second.storyRequests[1]?.includes("cheri-nowlin · 消息") === true &&
      [first, second].every((row) => row.storyRequests[1]?.includes(`【本轮定稿正文】\n${speech}`)),
    "归属或定稿引文错误",
  );
  const damaged = extractSpeech(`⟦甲|未知⟧${speech}⟧⟦乙|现场⟧${speech}`, {});
  check(
    "残缺标记保留相同原话并标为待核对",
    damaged.narrative === speech + speech &&
      damaged.attribution?.includes("渠道未知") === true &&
      damaged.attribution.includes("2. 称呼 乙") &&
      !damaged.newSpeaker,
    "误认渠道或身份",
  );
  const action = LogRecordSchema.parse({
    kind: "action",
    seq: 1,
    requestId: "costume",
    at,
    commands: [],
    notes: ["换上夹克KZ-901。"],
    patches: [],
    action: { type: "equipItem", id: "shirt" },
  });
  const records = [
    turn(0, "回到公寓。"),
    action,
    turn(2, "【场外回答】紫色钟塔只是猜测。", { ooc: true }),
  ];
  const carried = await scriptedTurn("继续。", "你整理了衣领。", { records });
  const corrected = withMemory(world0, {
    ...memory0,
    corrections: { "0": { action: "edit", through: 3, at: world0.time } },
    scenes: [
      {
        scene: 0,
        text: "修正后的雨夜。",
        title: "雨夜",
        at: world0.time,
        importance: "normal",
        people: [],
        keywords: [],
        place: null,
        edited: true,
      },
    ],
  });
  const later = await scriptedTurn("继续。", "你推开窗户。", {
    world: corrected,
    records: [...records, turn(3, "你整理了衣领。")],
    deps: { opening: "重放开场" },
  });
  check(
    "场外问答后承接操作，纠正后旧操作和开场不重放",
    carried.storyRequests.every((r) => r.split("KZ-901").length === 2 && !r.includes("紫色钟塔")) &&
      later.storyRequests.every(
        (r) =>
          !r.includes("KZ-901") &&
          !r.includes("重放开场") &&
          r.split("修正后的雨夜。").length === 2,
      ),
    "回执丢失、复活或纠正重复",
  );
  const opening = openingPremise(DEFAULT_OPENING);
  const plain = await scriptedTurn("晚安。", "你说了声晚安。", { deps: { opening } });
  const quoted = await scriptedTurn("“晚安。”", "你说了声晚安。", { deps: { opening } });
  check(
    "普通引号不触发整套建卡及肖像资料",
    quoted.calls.every(
      (call, i) =>
        Math.abs(requestInputTokens(call) - requestInputTokens(plain.calls[i] as LlmRequest)) < 10,
    ),
    "加引号改变了路由",
  );
  const npcState = npcRules.NpcStateSchema.parse(stateOf(world0, "npc"));
  const clock = worldRules.WorldClockStateSchema.parse(stateOf(world0, "world"));
  for (const count of [3, 5]) {
    const onstage = Object.values(npcState.npcs)
      .filter((npc) => npc.alive)
      .slice(0, count)
      .map((npc, i) => ({
        ...npc,
        role: i === 0 ? "店员" : "顾客",
        met: true,
        lastSeenAt: world0.time,
        location: clock.location,
      }));
    const updated = {
      ...npcState,
      npcs: { ...npcState.npcs, ...Object.fromEntries(onstage.map((npc) => [npc.id, npc])) },
    };
    const crowded = applyDomainEvents(world0, eventsForOperation("npc", npcState, updated)).world;
    const cards = await prepare("朝店员点点头。", [], crowded);
    const last = cards.narrateMessages.at(-1)?.content ?? "";
    check(
      `${count} 人在场时保留口吻和样本，唯一已有店员沿用原卡`,
      onstage.length === count &&
        onstage.every(
          (npc) => last.includes(npc.voice) && npc.samples.every((sample) => last.includes(sample)),
        ) &&
        !cards.newNpcLikely,
      "人物资料缺失或重复建卡",
    );
  }
  const surprise = buildExtractPrompt(
    world0,
    [],
    { kind: "action", input: actionInput("点点头。") },
    { data: gameData },
    "⟦雨衣客|现场⟧“回见。”⟧",
  );
  check(
    "定稿出现新身份时保留建卡协议及配图兜底",
    surprise.messages.some((m) => m.schemaFallbackContent?.includes("portraitId")) &&
      surprise.messages.some((m) => m.content.includes("notify.inventory")),
    "缺少建卡字段或合法配图提示",
  );
  const priceLabel = "正文 128K、辅助 32K 动态预留至多 16K，询价在辅助连接内完成同步";
  try {
    const price = await scriptedTurn(
      "去柜台找店员问一瓶水多少钱，只问价。",
      "店员说：“十欧元。”你还没有付款。",
      {
        deps: {
          opening,
          contextWindow: 128_000,
          auxContextWindow: 32_000,
          auxMaxOutputTokens: 16_000,
        },
      },
    );
    const [planner, body, sync] = price.calls;
    const actual = price.calls
      .map(
        (call) =>
          `${requestTask(call)}@${call.purpose} ${requestInputTokens(call)}+${call.maxOutputTokens}`,
      )
      .join(" → ");
    console.log(`询价完整请求估算（输入+输出上限）：${actual}`);
    check(
      priceLabel,
      price.calls.length === 3 &&
        planner?.purpose === "aux" &&
        planner.responseFormat?.name === "planner" &&
        !!planner.responseFormat.schema &&
        !!planner.maxOutputTokens &&
        requestInputTokens(planner) + planner.maxOutputTokens <= 32_000 &&
        body?.purpose === "narrator" &&
        sync?.purpose === "aux" &&
        requestTask(sync) === "extract" &&
        sync.maxOutputTokens !== undefined &&
        sync.maxOutputTokens >= 4096 &&
        sync.maxOutputTokens <= 16_000 &&
        requestInputTokens(sync) + sync.maxOutputTokens <= 32_000 &&
        (sync.maxOutputTokens === 16_000 ||
          price.turn.notes.some((note) =>
            note.includes(`本次同步输出上限调整为 ${sync.maxOutputTokens}`),
          )) &&
        !!sync.responseFormat?.schema &&
        !!sync.responseFormat.sparseSchema &&
        sync.messages.some((m) => m.content.includes("店员说：“十欧元。”你还没有付款。")) &&
        JSON.stringify(stateOf(price.turn.world, "economy")) ===
          JSON.stringify(stateOf(world0, "economy")),
      `应走 aux、输入+输出 ≤ 32000、预留 4096–16000 且缩减有记录、带定稿与协议且不扣款，实际 ${actual}`,
    );
  } catch (error) {
    check(priceLabel, false, error instanceof Error ? error.message : String(error));
  }
  const capped = await scriptedTurn("继续。", "你抬头看雨。", {
    deps: { maxOutputTokens: 2048, auxMaxOutputTokens: 2048 },
  });
  check(
    "主辅连接上限均为 2048，规划、正文和同步请求均不超限",
    capped.calls.every(
      (call) =>
        call.maxOutputTokens !== undefined &&
        call.maxOutputTokens > 0 &&
        call.maxOutputTokens <= 2048,
    ),
    capped.calls
      .map((call) => `${requestTask(call)}@${call.purpose} ${call.maxOutputTokens}`)
      .join(" → "),
  );
  const stress = Array.from({ length: 3 }, (_, seq) => turn(seq, "雨".repeat(800)));
  const deps = { preset: preset(15300), maxOutputTokens: 8000 };
  const originalTurn = await scriptedTurn("继续。", "你抬头看雨。", { records: stress, deps });
  const checkpoint = originalTurn.checkpoints[0];
  if (!checkpoint) throw new Error("缺少准备断点");
  const resumed = await scriptedTurn("继续。", "你抬头看雨。", {
    records: stress,
    deps: { ...deps, checkpoint },
  });
  check(
    "超长预设的准备断点经 JSON 往返后沿用可发送上限",
    checkpoint.stage === "prepared" &&
      !hasPlannerJson(checkpoint.prepared.plannerContext ?? "") &&
      !originalTurn.storyRequests.some(hasPlannerJson) &&
      originalTurn.calls.length === 3 &&
      resumed.calls.length === 2 &&
      resumed.calls[0]?.purpose === "narrator" &&
      checkpoint.prepared.maxOutputTokens < 8000 &&
      resumed.calls[0]?.maxOutputTokens === checkpoint.prepared.maxOutputTokens &&
      resumed.storyRequests[0] === originalTurn.storyRequests[0],
    "同配置恢复改变了请求",
  );
  console.log(
    `完整请求估算，晚安 ${plain.calls.map(requestInputTokens).join("/")}，引号 ${quoted.calls.map(requestInputTokens).join("/")}，恢复 ${checkpoint.prepared.budgetTrace.total}+${checkpoint.prepared.maxOutputTokens}`,
  );
}

function promptText(
  world: WorldState,
  text: string,
  recalled: readonly { id?: string | undefined; title: string; text: string }[] = [],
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
  await mixedHistoryChecks();
  await promptSlotChecks();
  const errands = await longHistoryChecks();
  await crossStageChecks(errands);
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
  // 当前场相同权重以外，同分取近。第 12 条在热区，第 2 条走额外召回。
  const omittedId = "dossier-2";
  const omittedContext = sceneMemoryContext(memoryWorld, "看看四周");
  check(
    "同分锚点优先展示最新一条，较早的非本场锚点不占热区",
    omittedContext?.visibleAnchorIds.has("dossier-12") === true &&
      !omittedContext.visibleAnchorIds.has(omittedId),
    JSON.stringify([...(omittedContext?.visibleAnchorIds ?? [])]),
  );
  const omittedPrompt = promptText(memoryWorld, "看看四周", [
    {
      id: `anchor:${omittedId}`,
      title: `记忆锚点 ${omittedId}：旧档案记录第2条`,
      text: "旧档案记录第2条：备用钥匙代号为 K-2.（已确认）",
    },
  ]);
  check(
    "可见区以外的远期事实仍能召回",
    !omittedContext?.visibleAnchorIds.has(omittedId) &&
      omittedPrompt.includes("【调出的旧记忆】") &&
      omittedPrompt.includes(omittedId) &&
      omittedPrompt.split("备用钥匙代号为 K-2.").length === 2,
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

  const bogus = readSceneMemory(
    {
      text: "店员给出报价，尚未付款。",
      anchors: [
        {
          ...factAnchor("false-cash", "你支付了十欧元。"),
          evidence: { source: "narrative", quote: "店员开价十欧元。" },
          settlement: [{ type: "money", delta: -10 }],
        },
        {
          ...factAnchor("false-death", "琳达已经死亡。"),
          evidence: { source: "narrative", quote: "琳达已经死亡" },
        },
        {
          ...factAnchor("false-injury", "你右手骨折。"),
          evidence: { source: "narrative", quote: "柜台亮了。" },
        },
        {
          ...factAnchor("false-item", "你已经拿到护照。"),
          evidence: { source: "narrative", quote: "你拿到护照" },
        },
        ...["开价十欧元。", "传闻琳达已经死亡。", "你猜测她离开了。"].map((text, i) => ({
          ...factAnchor(`report-${i}`, text),
          kind: "report",
        })),
      ],
      resolve: [
        {
          id: promise.id,
          outcome: "fulfilled",
          text: "护照已交给琳达。",
          evidence: { source: "narrative", quote: "护照交给琳达" },
        },
      ],
    },
    promiseWorld,
    promiseWorld,
    actionInput("去看看。"),
    "店员开价十欧元。传闻琳达已经死亡。柜台亮了。如果你拿到护照，就把护照交给琳达。你猜测她离开了。",
  );
  const accepted =
    bogus.command &&
    registry.applyCommands(promiseWorld, [bogus.command], {
      rng: { roll: () => 1 },
      data: gameData,
    });
  const claims = accepted && sceneMemoryContext(accepted.world)?.text;
  check(
    "记忆不以报价、传闻、无关证据或假设确认付款、死亡、受伤、得物或履约",
    bogus.command?.anchors.length === 3 &&
      bogus.command.anchors.every((a) => a.kind === "report") &&
      !bogus.command.resolve.length &&
      !!claims &&
      ["报价，非成交", "传闻，未核实", "猜测，未证实", "承诺，尚未兑现"].every((label) =>
        claims.includes(label),
      ),
    JSON.stringify(bogus.notes),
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
    const expanded = expandPreparationMemories(ctx, search);
    const titles = new Set(expanded.expanded.map((entry) => entry.title));
    const picked = (expanded.retrieval?.picked ?? []).filter((entry) => titles.has(entry.title));
    const actualIds = new Set(
      [...expanded.recalled, ...picked].flatMap((entry) => (entry.id ? [entry.id] : [])),
    );
    const all = memoryPool(memoryWorld, [], 0, 0);
    const visible = all.filter((entry) => search.context.scene?.covered.has(entry.id));
    for (const row of scoreMemories(visible, memoryWorld, search.query)) {
      if (row.score >= MIN_SCORE) actualIds.add(row.entry.id);
    }
    const final = promptText(memoryWorld, fixture.input, [
      ...expanded.recalled,
      ...expanded.expanded,
    ]);
    check(
      `最终消息按来源去重：${fixture.input}`,
      fixture.expected.every(
        (id) => final.split(anchors[id.slice(7)]?.text ?? "missing").length === 2,
      ) && !search.pool.some((e) => search.context.scene?.covered.has(e.id)),
      "候选重复或最终证据缺失",
    );
    const expectedIds = new Set(fixture.expected);
    expectedTotal += expectedIds.size;
    pickedTotal += actualIds.size;
    correctTotal += [...actualIds].filter((id) => expectedIds.has(id)).length;
    traceableTotal += [...actualIds].filter((id) => all.some((entry) => entry.id === id)).length;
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
