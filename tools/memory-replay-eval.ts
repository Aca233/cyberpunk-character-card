/**
 * Offline memory correction, log replay and prepared-checkpoint checks.
 * Uses local scripted replies only, never reads or changes a player's saves or calls a model.
 *
 *   pnpm --filter @cp/tools exec tsx memory-replay-eval.ts
 */
import { DEFAULT_LOADOUT, DEFAULT_OPENING, gameContent, gameData } from "@cp/content";
import {
  applyDomainEvents,
  applyNarrativeChangeSet,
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
  npcRules,
  type PlayerAction,
  parseLog,
  pickSnapshot,
  registry,
  replay,
  requestInputTokens,
  runNarratorTurn,
  SaveMetaSchema,
  SnapshotStaleError,
  sceneMemoryContext,
  scoreMemories,
  serializeRecord,
  stateOf,
  type TurnCheckpoint,
  TurnCheckpointSchema,
  turnInputKey,
  validateDomainWorld,
  type WorldState,
  type worldRules,
} from "@cp/core";
import { memoryRecords } from "../packages/core/src/systems/memory/records";
import type { MemoryState } from "../packages/core/src/systems/memory/schema";
import {
  bondPerspectives,
  invalidateNpcScene,
  recordKnowledge,
  rememberBond,
} from "../packages/core/src/systems/npc/memory";

import { prepareSaveBundle, saveInitialWorld } from "../packages/runtime/src/save-migration";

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

const at = new Date(0).toISOString();
const meta = SaveMetaSchema.parse({
  schemaVersion: 3,
  title: "离线记忆回放",
  characterId: "memory-eval",
  createdAt: at,
  startTime: Date.UTC(2077, 9, 1, 22) / 60_000,
  opening: DEFAULT_OPENING,
  loadouts: [DEFAULT_LOADOUT],
});
const initial = newGameWorld(meta, gameContent);
const memory0 = stateOf<MemoryState>(initial, "memory");

function snapshotChecks() {
  const zero = JSON.parse(JSON.stringify({ nextSeq: 0, world: initial }));
  const rebuilt = saveInitialWorld(JSON.parse(JSON.stringify(meta)));
  check("开档：零号快照与元信息独立重建的世界一致", equal(zero.world, rebuilt));
  const bundle = prepareSaveBundle({ meta, records: [], snapshots: [zero] });
  check("开档：完整存档校验接纳独立生成的零号快照", equal(bundle.snapshots[0]?.world, zero.world));
  let rejected = false;
  try {
    prepareSaveBundle({
      meta,
      records: [],
      snapshots: [{ ...zero, world: { ...zero.world, time: zero.world.time + 1 } }],
    });
  } catch (error) {
    rejected = error instanceof Error && error.message.includes("快照 0");
  }
  check("开档：坏的零号快照不得自证", rejected);
}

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
  const source = records[0];
  if (source?.kind !== "turn") throw new Error("缺少来源回合");
  check(
    "未定稿、未结算、场外或缺失的来源不向检索开放关联后台结果",
    [
      [late],
      [{ ...source, draft: true as const }, late],
      [{ ...source, unsettled: "搁置" }, late],
      [{ ...source, ooc: true }, late],
    ].every((rows) => memoryRecords(initial, rows).length === 0) &&
      memoryRecords(initial, [source, late]).length === 2,
  );
  const undo = LogRecordSchema.parse({ kind: "void", seq: 2, at, target: 0, reason: "undo" });
  check(
    "撤回来源使后台结果和旧正文同时失效",
    memoryRecords(initial, [...records.slice(0, 1), late, undo]).every(
      (row) => row.kind === "void",
    ),
  );
}

const offline = { rng: { roll: () => 1 }, data: gameData };
const roster = (world: WorldState) => stateOf<npcRules.NpcState>(world, "npc").npcs;

/** 定稿写入、现场和场外、私聊、玩家手改均走产品入口；不手工推断同句的来源。 */
function bondChecks() {
  const [first, second] = Object.values(roster(initial)).filter((npc) => npc.canon && npc.alive);
  if (!first || !second) throw new Error("记忆评测需要两位在世的原作人物");
  const id = first.id;
  const other = second.id;
  const old = "门卡编号 KEY-881 已交给你。";
  const repeated = "天亮前要确认接头时间。";
  const privateNote = "私聊另约见面。";
  const hand = "旧地址门口会合。";
  const accepted = "玩家确认在新地址会合。";
  const outside = "不在场的人不能知道这个秘密。";
  const notes = [old, repeated, hand, privateNote];
  const base = { nextSeq: 0, world: JSON.parse(JSON.stringify(initial)) as WorldState };
  let world = base.world;
  const records: LogRecord[] = [];
  const person = (w: WorldState) => {
    const npc = roster(w)[id];
    if (!npc) throw new Error("重放后人物卡缺失");
    return npc;
  };
  function appendTurn(scene: number, narrative: string, updates: unknown[]) {
    const result = applyNarrativeChangeSet(
      world,
      {
        updates,
        creates: [],
        removals: [],
        facts: [],
        unresolved: [],
      },
      { ...offline, turnId: `memory-scene-${scene}`, narrative, sceneEnd: true },
    );
    const summary = registry.applyCommands(
      result.world,
      [
        {
          type: "memory.scene",
          scene,
          title: "见面",
          people: [id],
          importance: "normal",
          place: null,
          text: narrative,
          keywords: scene ? [] : ["KEY-881"],
        },
      ],
      offline,
    );
    if (summary.results.some((r) => !r.result.ok)) throw new Error("测试场景存档失败");
    records.push(
      LogRecordSchema.parse({
        kind: "turn",
        seq: records.length,
        at,
        requestId: `memory-scene-${scene}`,
        baseVersion: records.length,
        input: { text: "继续" },
        commands: result.records,
        dropped: [],
        text: narrative,
        patches: [...result.patches, ...summary.patches],
        scene,
      }),
    );
    world = summary.world;
  }
  const action = (edit: Extract<PlayerAction, { type: "editMemory" }>) => {
    const result = applyPlayerAction(world, edit, {
      ...offline,
      facts: { memorySourceThrough: records.length - 1 },
    });
    if (!result.ok) throw new Error(`记忆操作失败：${result.reason}`);
    records.push(
      LogRecordSchema.parse({
        kind: "action",
        seq: records.length,
        at,
        requestId: `memory-op-${records.length}`,
        action: edit,
        commands: result.commands,
        notes: result.notes,
        patches: result.patches,
      }),
    );
    world = result.world;
  };
  const start = notes.join("");
  appendTurn(0, start, [
    { target: { kind: "npc", id }, set: { met: true, memories: notes }, evidence: notes },
    { target: { kind: "npc", id: other }, set: { memories: [outside] }, evidence: [old] },
  ]);
  check(
    "人物卡：定稿写明当面见面后保存场景来源，未在场者不得知情",
    equal(person(world).memories, notes) &&
      person(world).memorySources?.[0]?.[0]?.kind === "onsite" &&
      !roster(world)[other]?.memories.includes(outside),
  );
  const later = "另一场也用过门卡，但号码不同。";
  appendTurn(1, repeated + later, [
    { target: { kind: "world", id: "world" }, delta: { time: 1 }, evidence: [later] },
    {
      target: { kind: "npc", id },
      set: { met: true, memories: [repeated, later] },
      evidence: [repeated, later],
    },
  ]);
  const phone = registry.applyCommands(
    world,
    [
      { type: "memory", id, source: "phone", text: privateNote },
      { type: "memory", id: other, source: "phone", text: hand },
    ],
    offline,
  );
  if (phone.results.some((r) => !r.result.ok)) throw new Error("私聊记忆写入失败");
  const moved = applyDomainEvents(
    phone.world,
    eventsForOperation("npc", stateOf(phone.world, "npc"), {
      ...stateOf<npcRules.NpcState>(phone.world, "npc"),
      npcs: { ...roster(phone.world), [id]: { ...person(phone.world), lastSeenAt: null } },
    }),
  );
  records.push(
    LogRecordSchema.parse({
      kind: "action",
      seq: records.length,
      at,
      requestId: "memory-phone",
      action: { type: "phone" },
      commands: [],
      notes: [],
      patches: [...phone.patches, ...moved.patches],
    }),
  );
  world = moved.world;
  action({
    type: "editMemory",
    what: "bond",
    action: "edit",
    npc: id,
    index: 2,
    before: hand,
    text: accepted,
  });
  const edit = { type: "editMemory", what: "scene", scene: 0, before: start } as const;
  const before = world;
  action({ ...edit, action: "edit", title: "只改标题", importance: "key" });
  check("只改标题和重要度保留全部人物来源", equal(roster(before), roster(world)));
  check(
    "来源数量损坏显式拒绝",
    !npcRules.NpcSchema.safeParse({ ...person(world), memorySources: [] }).success,
  );
  const branched = world;
  const through = records.length;
  for (const mode of ["edit", "remove"] as const) {
    records.length = through;
    world = branched;
    action({ ...edit, action: mode, ...(mode === "edit" ? { text: "纠正后无门卡交易。" } : {}) });
    const parsed = parseLog(records.map(serializeRecord).join("")).records;
    const bundle = prepareSaveBundle(
      JSON.parse(
        JSON.stringify({
          meta,
          records: parsed,
          snapshots: [base, { nextSeq: parsed.length, world }],
        }),
      ),
    );
    const restored = replay(base, bundle.records);
    validateDomainWorld(restored);
    const npc = person(restored);
    const pool = memoryPool(restored, parsed, 0, 0, "KEY-881");
    const cast = npcRules.castSection(
      { npcs: { [id]: { ...npc, following: true } } },
      { location: null, sceneStartedAt: 0, stage: "narrate" },
    );
    check(
      `${mode}：重放后人物卡、人物提示和召回池均无旧编号`,
      equal(roster(world), roster(restored)) &&
        !npc.memories.includes(old) &&
        cast.includes(later) &&
        !cast.includes("KEY-881") &&
        pool.some((entry) => entry.kind === "bond" && entry.text === later) &&
        !JSON.stringify(pool).includes("KEY-881"),
    );
    check(
      `${mode}：保留别场同句、手改、独立私聊和另一人的同句`,
      equal(npc.memories, [repeated, accepted, privateNote, later]) &&
        equal(
          npc.memorySources?.map((row) => row.map((s) => ("scene" in s ? s.scene : s.kind))),
          [[1], ["player"], ["phone"], [1]],
        ) &&
        roster(restored)[other]?.memories.includes(hand) === true,
    );
    const undo = LogRecordSchema.parse({
      kind: "void",
      seq: parsed.length,
      at,
      target: through,
      reason: "undo",
    });
    const undone = replay(base, [...parsed, undo]);
    check(
      `${mode}：撤回重放恢复人物原句、来源和检索`,
      equal(roster(undone), roster(branched)) &&
        memoryPool(undone, [...parsed, undo], 0, 0).some(
          (entry) => entry.kind === "bond" && entry.text === old,
        ),
    );
    action({
      type: "editMemory",
      what: "scene",
      action: "remove",
      scene: 1,
      before: repeated + later,
    });
    check(
      `${mode}：最后一份场景依据被撤掉才移除同句`,
      equal(person(world).memories, [accepted, privateNote]),
    );
  }
}

/** 从正式变化集入口覆盖事实账，不能只验证滚动提要的辅助解析器。 */
function highImpactEvidenceChecks() {
  const { world } = fixtureWorld();
  const baseline = JSON.stringify(world);
  for (const [domain, claim, narrative, quote] of [
    ["现金", "玩家已经付款。", "如果玩家已经付款，柜台会亮灯。", "玩家已经付款"],
    ["资产", "你收到了门卡。", "传闻你收到了门卡。", "你收到了门卡"],
    ["身体", "你右手骨折。", "路灯闪了一下。", "路灯闪了一下。"],
    ["死讯", "店员已经死亡。", "他声称店员已经死亡。", "店员已经死亡"],
  ] as const) {
    let reason = "";
    try {
      applyNarrativeChangeSet(
        world,
        {
          updates: [],
          creates: [],
          removals: [],
          unresolved: [],
          facts: [
            {
              action: "update",
              id: "fact",
              value: { text: claim, evidence: { source: "narrative", quote } },
            },
          ],
        },
        { ...offline, narrative, turnId: "memory-high-impact" },
      );
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error);
    }
    check(
      `正式事实账：${domain}不能凭假设、转述或无关真引文覆盖既有事实`,
      reason.includes("事实 fact") &&
        reason.includes("正文结果") &&
        JSON.stringify(world) === baseline,
    );
  }
}

function sourceChecks() {
  const { world } = fixtureWorld();
  const person = Object.values(roster(world)).find(
    (npc) => npc.canon && npc.alive && !npc.following,
  );
  if (!person) throw new Error("离屏死讯评测缺少原作人物");
  const { id, name } = person;
  const dead = registry.applyCommands(
    world,
    [{ type: "npc.offscreenDeath", id, cause: "离屏事件" }],
    offline,
  ).world;
  const news = `你收到通知：${name}已经死亡。`;
  const learn = (source: string, narrative: string, quote: string, death = true) =>
    applyNarrativeChangeSet(
      dead,
      {
        updates: [
          {
            target: { kind: "npc", id },
            set: { known: [{ text: news, source, death }] },
            evidence: [quote],
          },
        ],
        creates: [],
        removals: [],
        facts: [],
        unresolved: [],
      },
      { ...offline, narrative, turnId: "memory-news" },
    ).world;
  const weather = "窗外下起了大雨。";
  check(
    "传闻、无关引文和否定句不授予死讯知情",
    [
      learn("rumor", news, news),
      learn("told", weather, weather, false),
      learn("told", `据说${name}已经死亡。`, `${name}已经死亡`),
      learn("told", `${name}已经死亡，消息被隐瞒。`, `${name}已经死亡`),
      learn("told", weather, weather),
      learn("told", `如果${name}已经死亡，你会收到通知。`, `${name}已经死亡`),
    ].every(
      (state) =>
        roster(state)[id]?.offscreenDeath?.knownAt === null &&
        roster(state)[id]?.known.length === 0,
    ),
  );
  const told = learn("told", news, news);
  check(
    "明确披露后的知情时间与死亡事实分账",
    roster(told)[id]?.offscreenDeath?.knownAt === told.time,
  );
  const corrected = applyPlayerAction(
    told,
    { type: "editMemory", what: "scene", scene: 0, action: "remove", before: "摘要原文" },
    { ...offline, facts: { memorySourceThrough: 0 } },
  );
  check(
    "撤销披露只收回知情，不复活已死人物",
    corrected.ok && equal(roster(corrected.world)[id], roster(dead)[id]),
  );

  const card = structuredClone(roster(dead)[id]);
  if (!card) throw new Error("缺失人物");
  const now = dead.time;
  const beforeDeath = recordKnowledge(
    card,
    { source: "seen", text: news, death: true },
    now - 1,
    1,
    true,
  );
  check(
    "披露时间早于离屏死亡时拒绝，不能偷写普通情报",
    !!beforeDeath && !card.known.length && card.offscreenDeath?.knownAt === null,
  );
  recordKnowledge(card, { source: "told", text: news, death: true }, now, 1, true);
  recordKnowledge(card, { source: "seen", text: news, death: true }, now + 5, 2, true);
  invalidateNpcScene(card, 1);
  check(
    "多次得知死讯：只纠正首次披露时，保留下一条时间和渠道",
    card.offscreenDeath?.knownAt === now + 5 &&
      card.known[0]?.at === now + 5 &&
      card.known[0]?.source === "seen" &&
      !card.alive,
  );
  const witness = structuredClone(person);
  const shared = "金属箱寄放在南门。";
  rememberBond(witness, shared, { kind: "onsite", scene: 1, at: now });
  rememberBond(witness, shared, { kind: "message", scene: 1, at: now + 1 });
  rememberBond(witness, shared, { kind: "phone", at: now + 3 });
  const views = (at: number, viewer: string) =>
    bondPerspectives(witness, at, {}, new Set([viewer])).find((row) => row.text === shared);
  check(
    "同场不同渠道分别溯源，不借未来转述或他人权限",
    views(now, id)?.sources.length === 1 &&
      views(now + 1, id)?.sources.length === 2 &&
      !views(now + 3, "someone-else"),
  );
  invalidateNpcScene(witness, 1);
  check(
    "撤销现场和同场通信后，独立私聊按自己的披露时间生效",
    !views(now + 1, id) &&
      views(now + 3, id)?.at === now + 3 &&
      views(now + 3, id)?.sources[0]?.kind === "phone",
  );

  const mem = stateOf<MemoryState>(world, "memory");
  const original = mem.anchors.fact;
  if (!original) throw new Error("锚点评测缺少基线");
  const clock = stateOf<worldRules.WorldClockState>(world, "world");
  const next = applyDomainEvents(world, eventsForOperation("world", clock, { ...clock, scene: 1 }));
  const text = "一分钟后，门卡已经放进抽屉。";
  const updated = applyNarrativeChangeSet(
    next.world,
    {
      updates: [{ target: { kind: "world", id: "world" }, delta: { time: 1 }, evidence: [text] }],
      creates: [],
      removals: [],
      facts: [
        {
          action: "update",
          id: original.id,
          value: { text, evidence: { source: "narrative", quote: text } },
        },
      ],
      unresolved: [],
    },
    { ...offline, narrative: text, turnId: "memory-update" },
  ).world;
  const removed = applyPlayerAction(
    updated,
    { type: "editMemory", what: "scene", scene: 0, action: "remove", before: "摘要原文" },
    { ...offline, facts: { memorySourceThrough: 1 } },
  );
  const latest = removed.ok
    ? stateOf<MemoryState>(removed.world, "memory").anchors.fact
    : undefined;
  check(
    "跨场更新同一锚点后删除旧场，保留新版本及其场次、地点和时间",
    latest?.text === text &&
      latest.scene === 1 &&
      latest.place === clock.location &&
      latest.at === world.time + 1,
  );

  const anchors = Object.fromEntries(
    Array.from({ length: 10 }, (_, i) => {
      const id = `rank-${i}`;
      return [id, { ...original, id, scene: 1, at: world.time + i }];
    }),
  );
  const ranked = applyDomainEvents(
    world,
    eventsForOperation("memory", mem, { ...mem, anchors }),
  ).world;
  const hot = sceneMemoryContext(ranked);
  const cold = scoreMemories(memoryPool(ranked, [], 0, 0), ranked, { input: "", context: "" });
  check(
    "同分锚点热区和检索均优先最近版本",
    hot?.visibleAnchorIds.has("rank-9") === true &&
      !hot.visibleAnchorIds.has("rank-0") &&
      cold.find((row) => row.entry.kind === "anchor")?.entry.id === "anchor:rank-9",
  );
  check(
    "指定锚点优先于同分时间排序",
    sceneMemoryContext(ranked, "", new Set(["rank-0"]))?.visibleAnchorIds.has("rank-0") === true,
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
  const planner = {
    entityReferences: [],
    possibleNewPeople: [],
    memoryQueries: [],
    sceneNeeds: [],
  };
  const narrative = "你花了一分钟检查桌面，没有带走任何物件。";
  const extract = {
    itemFlows: [],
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
  const script = [
    { task: "planner@aux", text: JSON.stringify(planner) },
    { task: "narrate@narrator", text: narrative },
    { task: "extract@aux", text: JSON.stringify(extract) },
  ];
  async function simulate(saved?: TurnCheckpoint) {
    // 断点只执行未完成的后缀；不能用同一个 aux 回复掩盖重发或错路由。
    const offset = !saved ? 0 : saved.stage === "prepared" ? 1 : saved.stage === "narrated" ? 2 : 3;
    const calls: LlmRequest[] = [];
    const checkpoints: TurnCheckpoint[] = [];
    const stages: string[] = [];
    const llm: LlmClient = {
      async *stream(request): AsyncIterable<LlmEvent> {
        const expected = script[offset + calls.length];
        const name = request.responseFormat ? request.responseFormat.name : "narrate";
        const task = `${name}@${request.purpose}`;
        calls.push(JSON.parse(JSON.stringify(request)) as LlmRequest);
        if (!expected || expected.task !== task)
          throw new Error(
            `${saved?.stage ?? "新回合"}：预期 ${expected?.task ?? "不再调用"}，实际 ${task}`,
          );
        yield { type: "text", text: expected.text };
        yield { type: "done", finishReason: "stop", usage: { inputTokens: 100, outputTokens: 20 } };
      },
    };
    const result = await runNarratorTurn(
      {
        ...offline,
        llm,
        checkpoint: saved,
        saveId: checkpoint.saveId,
        baseVersion: checkpoint.baseVersion,
        contextWindow: 65_536,
        maxOutputTokens: 600,
        auxContextWindow: 32_000,
        auxMaxOutputTokens: 1_024,
        offscreen: null,
        deferOffscreen: true,
        preset: saved
          ? {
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
            }
          : undefined,
        onStage: (stage) => stages.push(stage.label),
        onCheckpoint: (cp) => {
          checkpoints.push(cp);
        },
      },
      world,
      [] as LogRecord[],
      { kind: "action", input: checkpoint.input },
    );
    return { result, calls, checkpoints, stages };
  }

  const fresh = await simulate();
  check(
    "新回合：严格按 planner@aux → narrate@narrator → extract@aux 各调用一次",
    fresh.calls.length === 3,
  );
  check(
    "新回合：三阶段分别遵守主辅输出上限与完整请求预算",
    fresh.calls.length === 3 &&
      fresh.calls.every((call) => {
        const main = call.purpose === "narrator";
        return (
          call.maxOutputTokens === (main ? 600 : 1_024) &&
          requestInputTokens(call) + call.maxOutputTokens <= (main ? 65_536 : 32_000)
        );
      }),
  );
  const frozen = fresh.checkpoints.map((cp) =>
    TurnCheckpointSchema.parse(JSON.parse(JSON.stringify(cp))),
  );
  const prepared = frozen.find((cp) => cp.stage === "prepared");
  const narrated = frozen.find((cp) => cp.stage === "narrated" && !cp.narrated?.extractProgress);
  const extracted = frozen.find((cp) => cp.stage === "extracted");
  if (!prepared || !narrated || !extracted?.extracted)
    throw new Error("新回合缺少准备、正文或已结算断点");
  // 本例空计划且桌面检查未命中本地实体；不能把原始规划 JSON 传给正文或抽取。
  const plannerKeys = Object.keys(planner);
  const noRawPlanner = (call: LlmRequest) =>
    call.messages.every(({ content, schemaFallbackContent }) =>
      plannerKeys.every((key) => !content.includes(key) && !schemaFallbackContent?.includes(key)),
    );
  check(
    "新回合：空计划无本地引用，不转发原始规划，冻结辅助用量与正文消息",
    prepared.prepared.plannerContext === undefined &&
      fresh.calls.slice(1).every(noRawPlanner) &&
      equal(prepared.prepared.auxUsage, { inputTokens: 100, outputTokens: 20 }) &&
      equal(fresh.calls[1]?.messages, prepared.prepared.narrateMessages),
  );
  check(
    "新回合：两次辅助用量各计一次，正文只推进一分钟",
    fresh.result.kind === "done" &&
      fresh.result.turn.world.time === world.time + 1 &&
      equal(fresh.result.turn.auxUsage, { inputTokens: 200, outputTokens: 40 }),
  );
  for (const [cp, count] of [
    [prepared, 2],
    [narrated, 1],
    [extracted, 0],
  ] as const) {
    const resumed = await simulate(cp);
    // extracted 还未写入场景记忆；结算快照和回合完成后的世界须分别与同一阶段对照。
    const settlement =
      cp.extracted ?? resumed.checkpoints.find((row) => row.stage === "extracted")?.extracted;
    check(
      `checkpoint：${cp.stage} 恢复只调用剩余 ${count} 次，沿用规划、正文和结算基线`,
      resumed.calls.length === count &&
        resumed.calls.every(noRawPlanner) &&
        resumed.result.kind === "done" &&
        resumed.result.turn.text === narrative &&
        equal(resumed.result.turn.messages, prepared.prepared.narrateMessages) &&
        equal(resumed.result.turn.auxUsage, extracted.extracted.auxUsage) &&
        equal(settlement?.settledWorld, extracted.extracted.settledWorld) &&
        fresh.result.kind === "done" &&
        equal(resumed.result.turn.world, fresh.result.turn.world) &&
        equal(resumed.result.turn.patches, fresh.result.turn.patches),
    );
  }

  // 另保留手工冻结的旧预设、记忆和预算，验证恢复不受新配置覆盖。
  const { result, calls, checkpoints, stages } = await simulate(checkpoint);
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
  snapshotChecks();
  replayChecks();
  archivalChecks();
  bondChecks();
  sourceChecks();
  highImpactEvidenceChecks();
  await checkpointChecks();
  console.log(`\n记忆回放与断点评估：${assertions - failures.length}/${assertions} 项通过。`);
  console.log("本工具验证确定性保存/重放/恢复契约，不评判模型对人物知情边界或来源冲突的语义遵守。");
  if (failures.length > 0) process.exitCode = 1;
}

await main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
