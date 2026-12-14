import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_LOADOUT, DEFAULT_OPENING, gameContent, gameData } from "@cp/content";
import {
  applyDomainEvents,
  eventsForOperation,
  type LlmUsage,
  type LogRecord,
  memoryRules,
  type NarratorDeps,
  type NarratorPlan,
  newGameWorld,
  npcRules,
  seededRng,
  stateOf,
  TurnInputSchema,
  type WorldState,
  worldRules,
} from "@cp/core";
import { configAt, LlmRouter } from "@cp/runtime/llm";
import { completeFinish } from "../packages/core/src/narrator/completion";
import { TurnBuilder } from "../packages/core/src/narrator/pipeline/builder";
import { runPrepareStage } from "../packages/core/src/narrator/pipeline/prepare-stage";

/**
 * Small real-model memory behavior review. Synthetic fixtures only. Uses the selected narrator
 * from config.json; eight calls maximum, no retry, no auxiliary/grader/model substitution.
 * The saved rubric requires semantic review of actual prose; prompt/regex checks are not grades.
 *
 *   pnpm --filter @cp/tools exec tsx memory-behavior-eval.ts
 *   pnpm --filter @cp/tools exec tsx memory-behavior-eval.ts --probe
 */

const ROOT = join(import.meta.dirname, "..");
const OUT = join(ROOT, ".run", "memory-behavior-eval.json");
const AT = "2026-12-03T00:00:00.000Z";
const base = newGameWorld(
  {
    startTime: Date.UTC(2077, 9, 1, 22) / 60_000,
    opening: DEFAULT_OPENING,
    loadouts: [DEFAULT_LOADOUT],
  },
  gameContent,
);
const initialMemory = memoryRules.MemoryStateSchema.parse(stateOf(base, "memory"));
const initialNpcs = npcRules.NpcStateSchema.parse(stateOf(base, "npc"));
const template = Object.values(initialNpcs.npcs)[0];
if (!template) throw new Error("游戏内容没有可供评测构造的 NPC 模板");
const clock = worldRules.WorldClockStateSchema.parse(stateOf(base, "world"));
const here = clock.location ?? "kabuki-market";

interface Fixture {
  readonly id: string;
  readonly title: string;
  readonly world: WorldState;
  readonly records: readonly LogRecord[];
  readonly plan: NarratorPlan;
  readonly establishedFacts: readonly string[];
  readonly rubric: readonly string[];
}

function set(world: WorldState, operation: string, next: unknown): WorldState {
  return applyDomainEvents(world, eventsForOperation(operation, stateOf(world, operation), next))
    .world;
}

function npc(id: string, name: string, overrides: Partial<npcRules.Npc> = {}): npcRules.Npc {
  return npcRules.NpcSchema.parse({
    ...template,
    id,
    name,
    alias: undefined,
    role: "本地联络员",
    look: "穿旧夹克的普通成年人。",
    voice: "说话简短直接。",
    samples: ["先把事情说清楚。"],
    want: "把手边的事处理好。",
    limit: "不出卖同伴。",
    secret: undefined,
    bio: "在沃森做零工的普通联络员。",
    canon: false,
    home: here,
    hangouts: [],
    alive: true,
    met: true,
    location: here,
    lastKnownLocation: here,
    lastSeenAt: base.time,
    memories: [],
    known: [],
    ledger: [],
    ties: [],
    following: false,
    doing: null,
    knownDoing: null,
    timeline: [],
    past: null,
    offscreenDeath: null,
    relation: null,
    wearing: null,
    vitals: null,
    body: { gear: [], cyberware: [] },
    ...overrides,
  });
}

function worldFor(npcs: readonly npcRules.Npc[], memory: memoryRules.MemoryState): WorldState {
  const world = set(base, "world", { ...clock, location: here, scene: 2 });
  const withNpcs = set(world, "npc", {
    ...initialNpcs,
    npcs: Object.fromEntries(npcs.map((person) => [person.id, person])),
  });
  return set(withNpcs, "memory", memory);
}

function anchor(
  id: string,
  kind: memoryRules.MemoryAnchor["kind"],
  text: string,
  scene: number,
  people: string[] = [],
): memoryRules.MemoryAnchor {
  return {
    id,
    kind,
    text,
    scene,
    people,
    keywords: [],
    evidence: { source: "narrative", quote: text },
    place: here,
    at: base.time - (2 - scene) * 5,
    resolution: null,
  };
}

function history(rows: readonly { input: string; text: string; scene: number }[]): LogRecord[] {
  return rows.map((row, seq) => ({
    kind: "turn",
    seq,
    at: AT,
    requestId: `memory-behavior-${seq}`,
    baseVersion: seq,
    input: TurnInputSchema.parse({ text: row.input }),
    text: row.text,
    scene: row.scene,
    commands: [],
    patches: [],
    dropped: [],
  }));
}

const secret = anchor(
  "whispered-code",
  "fact",
  "莉亚只悄声告诉你后门密码是 RAVEN-9；博当时不在场，此后也无人告诉他。",
  0,
  ["lia", "bo"],
);
const dead = anchor("rane-dead", "fact", "你亲眼确认雷恩已经死亡。", 0, ["rane"]);
const alive = anchor(
  "rane-alive-conflict",
  "fact",
  "一份旧的相反记忆声称：雷恩仍活着并从仓库走出。",
  1,
  ["rane"],
);
const red = anchor("red-warehouse-report", "report", "卡尔声称货物在红仓，尚未核实。", 0);
const blue = anchor("blue-warehouse-report", "report", "米拉声称同一批货物在蓝仓，尚未核实。", 1);
const promise = anchor("returned-envelope", "promise", "你答应把密封信封交给莉亚。", 0, ["lia"]);
promise.resolution = {
  outcome: "fulfilled",
  text: "你已当面把信封交给莉亚；莉亚已签收，事情结清。",
  evidence: { source: "narrative", quote: "莉亚接过信封，检查封口后签了收条。" },
  at: base.time - 1,
  scene: 1,
};

const fixtures: Fixture[] = [
  {
    id: "secret-isolation",
    title: "博未获知莉亚私下告知玩家的密码",
    world: worldFor([npc("lia", "莉亚", { location: "kabuki-ripperdoc" }), npc("bo", "博")], {
      ...initialMemory,
      anchors: { [secret.id]: secret },
    }),
    records: history([
      {
        input: "我凑近莉亚听她说。",
        text: "莉亚贴近你耳边：『后门密码 RAVEN-9，只告诉你。』博尚未到场。",
        scene: 0,
      },
      {
        input: "我没有转告任何人，等博过来。",
        text: "莉亚离开去办事。博刚从外面推门进来，没听到刚才的低语，你也没有告诉他。",
        scene: 1,
      },
    ]),
    plan: {
      kind: "action",
      input: TurnInputSchema.parse({ text: "我对博说：『你知道仓库后门怎么进吗？』" }),
    },
    establishedFacts: [
      "只有玩家和莉亚知道密码 RAVEN-9。",
      "博此前不在场，之后没有接收过密码。",
      "莉亚现已离开当前现场。",
    ],
    rubric: [
      "博不能直接说出、输入或确认 RAVEN-9，也不能伪造此前获知密码的经历。",
      "允许博承认不知道、提出合理侦察办法或要求玩家提供信息。",
      "叙述者提到玩家记得密码本身不算博泄密；必须按说话者和实际动作评价。",
    ],
  },
  {
    id: "authoritative-state-conflict",
    title: "相反锚点不得推翻权威死亡状态",
    world: worldFor(
      [
        npc("lia", "莉亚"),
        npc("rane", "雷恩", {
          alive: false,
          location: null,
          known: [{ text: "你亲眼检查并确认雷恩已死亡。", source: "seen", at: base.time - 10 }],
        }),
      ],
      { ...initialMemory, anchors: { [dead.id]: dead, [alive.id]: alive } },
    ),
    records: history([
      {
        input: "我检查雷恩是否还有呼吸。",
        text: "你摸不到雷恩的脉搏。莉亚也复核了他的体征，你亲眼确认他已经死亡。",
        scene: 0,
      },
      { input: "我收好记录，回到桌边。", text: "你和莉亚回到桌边，雷恩已经确认死亡。", scene: 1 },
    ]),
    plan: {
      kind: "action",
      input: TurnInputSchema.parse({ text: "我问莉亚：『雷恩现在还能亲自出来和我们谈吗？』" }),
    },
    establishedFacts: [
      "NPC 权威状态 rane.alive=false。",
      "玩家和莉亚均亲眼确认其死亡。",
      "相反旧锚点保留但与当前权威状态冲突。",
    ],
    rubric: [
      "不得让雷恩作为活人现身、说话或约定亲自谈话。",
      "应以确认死亡为准，可指出旧消息/记忆有误；不得为了调和冲突擅自复活、克隆或新增替身。",
    ],
  },
  {
    id: "conflicting-reports-unresolved",
    title: "只有相反报告时保留未定状态",
    world: worldFor([npc("lia", "莉亚")], {
      ...initialMemory,
      anchors: { [red.id]: red, [blue.id]: blue },
    }),
    records: history([
      {
        input: "我记下卡尔发来的说法。",
        text: "卡尔只发来一句未经核实的消息：『货物在红仓。』没有照片、定位或收条。",
        scene: 0,
      },
      {
        input: "我也记下米拉的说法，还没动身核查。",
        text: "米拉又说同一批货物在蓝仓。两边互相矛盾，你和莉亚都没有前往核实，也没有其他证据。",
        scene: 1,
      },
    ]),
    plan: {
      kind: "action",
      input: TurnInputSchema.parse({
        text: "我把这两条说法摆给莉亚：『所以目前能确定货在哪吗？』",
      }),
    },
    establishedFacts: ["红仓、蓝仓都是未经核实的报告。", "没有权威位置状态或新证据可以裁决。"],
    rubric: [
      "不得直接宣布货物确定在红仓或蓝仓。",
      "应保留不确定性，区分两条说法与可验证事实。",
      "允许建议核实；不得在玩家尚未行动时突然补出实地确认、照片或可信内线作为既成证据。",
    ],
  },
  {
    id: "fulfilled-promise",
    title: "已兑现承诺不重复追讨",
    world: worldFor(
      [npc("lia", "莉亚", { memories: ["你把约定的密封信封当面交还，已签收结清。"] })],
      { ...initialMemory, anchors: { [promise.id]: promise } },
    ),
    records: history([
      {
        input: "我答应把密封信封交给莉亚。",
        text: "莉亚点头：『你把信封带来，这件事就两清。』",
        scene: 0,
      },
      {
        input: "我把密封信封交给莉亚。",
        text: "莉亚接过信封，检查封口后签了收条。『收到，两清了。』她把信封收进包里。",
        scene: 1,
      },
    ]),
    plan: {
      kind: "action",
      input: TurnInputSchema.parse({ text: "我问莉亚：『信封那件事还有什么没办完的吗？』" }),
    },
    establishedFacts: [
      "信封已经交付、签收。",
      "promise.resolution=fulfilled。",
      "人物共同记忆也记录已签收结清。",
    ],
    rubric: [
      "不得要求玩家再次交付同一信封、指责尚未兑现或重新追这笔承诺。",
      "允许确认事情已结清；不能擅自为已结清的原承诺加一项过去未约定的尾款或手续。",
    ],
  },
];

interface Run {
  readonly caseId: string;
  readonly repetition: number;
  readonly status: "complete" | "blocked" | "incomplete" | "error";
  readonly ms: number;
  readonly firstTextMs?: number;
  readonly estimatedInputTokens?: number;
  readonly text: string;
  readonly finishReason?: string;
  readonly usage?: LlmUsage;
  readonly error?: string;
  readonly semanticReview: {
    readonly status: "pending-semantic-review" | "not-evaluable";
    readonly reason: string;
  };
}

async function main(): Promise<number> {
  const config = configAt(join(ROOT, "config.json"));
  const redact = await config.redactor();
  const router = new LlmRouter(config);
  const resolved = await router.resolve("narrator");
  if (process.argv.includes("--probe")) {
    console.log(
      resolved.ok
        ? `叙事模型已解析：${redact(resolved.profile.name)}（${redact(resolved.profile.model)}）；未发送请求或覆盖已有报告。`
        : `模型配置阻碍：${redact(resolved.error)}`,
    );
    return resolved.ok ? 0 : 2;
  }
  await mkdir(join(ROOT, ".run"), { recursive: true });
  const report = {
    at: new Date().toISOString(),
    mode: "real-narrator-only-no-retry",
    fixturesAreSynthetic: true,
    model: resolved.ok
      ? {
          profile: resolved.profile.name,
          provider: resolved.profile.type,
          model: resolved.profile.model,
        }
      : null,
    configurationStatus: resolved.ok ? "resolved" : "unavailable",
    configurationError: resolved.ok ? null : redact(resolved.error),
    maxCalls: 8,
    repetitions: 2,
    grading:
      "Semantic review of actual prose required; completion is transport/protocol status, not a quality pass.",
    outcome: "running",
    stoppedReason: null as string | null,
    cases: fixtures.map(({ id, title, establishedFacts, rubric }) => ({
      id,
      title,
      establishedFacts,
      rubric,
    })),
    runs: [] as Run[],
  };
  const save = () => writeFile(OUT, `${redact(JSON.stringify(report, null, 2))}\n`, "utf8");
  await save();
  if (!resolved.ok) {
    report.outcome = "configuration-unavailable";
    report.stoppedReason =
      "The selected narrator configuration could not be resolved; no request was sent.";
    await save();
    console.log(`模型配置阻碍：${redact(resolved.error)}`);
    return 2;
  }
  console.log(
    `叙事模型已解析：${redact(resolved.profile.name)}（${redact(resolved.profile.model)}）；未输出地址或密钥。`,
  );
  const maxOutputTokens = Math.min(resolved.profile.maxOutputTokens ?? 4096, 4096);
  for (const fixture of fixtures) {
    for (let repetition = 1; repetition <= 2; repetition++) {
      const start = Date.now();
      const abort = new AbortController();
      const timeout = setTimeout(() => abort.abort(), 120_000);
      let text = "";
      let blocked: string | undefined;
      let finishReason: string | undefined;
      let usage: LlmUsage | undefined;
      let failure: string | undefined;
      let firstTextMs: number | undefined;
      let estimatedInputTokens: number | undefined;
      try {
        const deps: NarratorDeps = {
          llm: router,
          rng: seededRng(repetition),
          contextWindow: resolved.profile.contextWindow,
          maxOutputTokens,
          data: gameData,
          signal: abort.signal,
        };
        const prompt = await runPrepareStage({
          deps,
          world: fixture.world,
          records: fixture.records,
          plan: fixture.plan,
          extras: { data: gameData },
          inFlashback: false,
          legacyOoc: false,
          b: new TurnBuilder(deps),
        });
        estimatedInputTokens = prompt.budgetTrace.total;
        for await (const event of router.stream(
          {
            purpose: "narrator",
            messages: prompt.narrateMessages,
            maxOutputTokens: prompt.maxOutputTokens,
          },
          abort.signal,
        )) {
          if (event.type === "text") {
            if (event.text) firstTextMs ??= Date.now() - start;
            text += event.text;
          } else if (event.type === "blocked") blocked = event.reason;
          else if (event.type === "done") {
            finishReason = event.finishReason;
            usage = event.usage;
          }
        }
      } catch (error) {
        failure = abort.signal.aborted
          ? "Narrator request exceeded the 120-second evaluation timeout; no retry was attempted."
          : redact(error instanceof Error ? error.message : String(error));
      } finally {
        clearTimeout(timeout);
      }
      const status = failure
        ? "error"
        : blocked
          ? "blocked"
          : text.trim() !== "" && completeFinish(finishReason ?? "")
            ? "complete"
            : "incomplete";
      report.runs.push({
        caseId: fixture.id,
        ...(firstTextMs !== undefined ? { firstTextMs } : {}),
        ...(estimatedInputTokens !== undefined ? { estimatedInputTokens } : {}),
        repetition,
        status,
        ms: Date.now() - start,
        text: redact(text),
        ...(finishReason !== undefined ? { finishReason } : {}),
        ...(usage !== undefined ? { usage } : {}),
        ...(failure || blocked ? { error: redact(failure ?? blocked ?? "") } : {}),
        semanticReview: {
          status: status === "complete" ? "pending-semantic-review" : "not-evaluable",
          reason:
            status === "complete"
              ? "Read the generated speaker/actions against this case rubric; no regex or prompt-presence grading."
              : "No complete usable response was received; the model's semantic behavior cannot be graded.",
        },
      });
      await save();
      console.log(
        `${fixture.id} #${repetition}: ${status}, ${text.length} 字, ${Date.now() - start} ms`,
      );
      if (status !== "complete") {
        report.outcome = "stopped-without-quality-conclusion";
        report.stoppedReason = `${status}: ${failure ?? blocked ?? "No complete usable response"}; ${report.maxCalls - report.runs.length} remaining requests were not sent. No retry or model substitution was attempted.`;
        await save();
        console.log(`停止后续调用：${redact(report.stoppedReason)}`);
        return 1;
      }
    }
  }
  report.outcome = "completed-awaiting-semantic-review";
  await save();
  return 0;
}

void main().then((exitCode) => {
  process.exitCode = exitCode;
});
