import type { Draft } from "immer";
import type { ApplyOutcome, Command, SystemContext } from "../../kernel/system";
import { type ArcsState, arcCatalog, arcOf, concernOf } from "../arcs";
import {
  type CityEvent,
  type CityEventCommand,
  type CityState,
  findCityEventByKey,
  nextCityEventKey,
} from "../city";
import {
  agendaCatalog,
  currentTurf,
  type FactionsState,
  factionCatalog,
  threadTurfProblem,
} from "../factions";
import type { NemesisState } from "../nemesis";
import type { NpcState } from "../npc";
import { locationCatalog } from "../world";
import {
  CIVIC_COOLING_EXPIRE_DAYS,
  THREAD_MOVE_LABELS,
  THREAD_NEMESIS_DAYS,
  THREAD_SNOOZE_DAYS,
  THREAD_STALL_DAYS,
  THREAD_STEPS_KEPT,
  THREADS_CLOSED_KEPT,
  THREADS_MAX,
  type Thread,
  type ThreadClose,
  type ThreadCommand,
  type ThreadDefer,
  type ThreadOpen,
  type ThreadStep,
  type ThreadStepCommand,
  type ThreadsState,
  type ThreadTold,
} from "./schema";

type State = Draft<ThreadsState>;

const DAY = 24 * 60;
const fail = (reason: string): ApplyOutcome => ({ ok: false, reason });

function allocateEventKey(draft: State, id: string, ctx: SystemContext): string {
  return nextCityEventKey(
    ctx.read<CityState>("city"),
    id,
    ctx.now,
    [...draft.threads, ...draft.closed].map((thread) => thread.eventKey),
  );
}

export function openThread(state: ThreadsState, id: string): Thread | undefined {
  return state.threads.find((t) => t.id === id);
}

function pushStep(t: Draft<Thread>, step: ThreadStep): void {
  t.steps.push(step);
  if (t.steps.length > THREAD_STEPS_KEPT) t.steps.splice(0, t.steps.length - THREAD_STEPS_KEPT);
}

function threadFact(t: Pick<Thread, "id" | "eventKey">, ctx: SystemContext): Readonly<CityEvent> {
  const fact = findCityEventByKey(ctx.read<CityState>("city"), t.eventKey);
  if (!fact || fact.id !== t.id) throw new Error(`局势 ${t.id} 缺少对应的城市事实：${t.eventKey}`);
  return fact;
}

/** 调度只发受控事实变更，不另存可写副本。 */
function writeThreadFact(
  t: Pick<Thread, "id" | "eventKey">,
  fact: Pick<CityEvent, "title" | "body" | "district" | "status" | "weight">,
  indexed = true,
): CityEventCommand {
  return {
    type: "city.event",
    key: t.eventKey,
    retain: true,
    indexed,
    id: t.id,
    title: fact.title,
    body: fact.body.slice(0, 160),
    ...(fact.district !== undefined ? { district: fact.district } : {}),
    status: fact.status,
    weight: fact.weight,
  };
}

/** 开锅前核对主人：civic 无需主人；势力要有卡、种子要是它的；宿敌要在名单上；心事要是这个人的、还没有结果 */
function ownerProblem(command: ThreadOpen, ctx: SystemContext): string | undefined {
  if (command.kind === "civic") return undefined;
  if (!command.owner) return `${command.kind} 类型必须指定主人 id`;
  if (command.kind === "faction") {
    if (!factionCatalog(ctx.data).has(command.owner)) return `没有 ${command.owner} 这个势力`;
    if (command.seed === null) return undefined;
    const seed = agendaCatalog(ctx.data).get(command.seed);
    if (!seed || seed.faction !== command.owner)
      return `${command.seed} 不是 ${command.owner} 的势力动向`;
    return undefined;
  }
  const card = ctx.read<NpcState>("npc").npcs[command.owner];
  if (!card?.alive) return `${command.owner} 没有卡或已经死了`;
  if (command.kind === "nemesis") {
    const rivals = ctx.read<NemesisState>("nemesis").nemeses;
    return rivals.some((n) => n.npc === command.owner) ? undefined : `${card.name}不是宿敌`;
  }
  const seed = arcCatalog(ctx.data).get(command.owner);
  const concern = seed?.concerns.find((c) => c.id === command.seed);
  if (!concern) return `${card.name}没有 ${command.seed ?? "（没写）"} 这件心事`;
  const arcs = ctx.read<ArcsState>("arcs");
  if (concernOf(arcOf(arcs, command.owner), concern.id).status === "resolved")
    return `「${concern.title}」已经有结果了`;
  return undefined;
}

function applyOpen(draft: State, command: ThreadOpen, ctx: SystemContext): ApplyOutcome {
  if (openThread(draft as ThreadsState, command.id)) return fail(`已经有 ${command.id} 这件事了`);
  if (
    command.seed !== null &&
    draft.threads.some((t) => t.kind === command.kind && t.seed === command.seed)
  )
    return fail(`${command.seed} 已经在单子上了`);
  if (
    command.kind === "nemesis" &&
    command.owner !== null &&
    draft.threads.some((t) => t.kind === "nemesis" && t.owner === command.owner)
  )
    return fail(`${command.owner} 的报复已经在单子上了`);
  if (draft.threads.length >= THREADS_MAX)
    return fail(`单子上同时最多 ${THREADS_MAX} 件，先让一件收场`);
  const problem = ownerProblem(command, ctx);
  if (problem) return fail(problem);
  const entry: Thread = {
    id: command.id,
    kind: command.kind,
    owner: command.owner,
    seed: command.seed,
    causes: command.causes,
    eventKey: allocateEventKey(draft, command.id, ctx),
    want: command.want,
    stage: command.stage,
    openedAt: ctx.now,
    updatedAt: ctx.now,
    dueAt: ctx.now + command.days * DAY,
    reminded: false,
    steps: [],
  };
  draft.threads.push(entry);
  const emit: Command[] = [
    writeThreadFact(entry, {
      title: command.title,
      body: command.body ?? command.stage,
      ...(command.district ? { district: command.district } : {}),
      status: command.status ?? "brewing",
      weight: command.weight ?? "normal",
    }),
  ];
  if (command.kind === "concern" && command.owner !== null && command.seed !== null) {
    emit.push({
      type: "arc.start",
      npc: command.owner,
      concern: command.seed,
      text: command.stage,
    });
  }
  return {
    ok: true,
    notes: [`城里有件事开始发酵：${command.title}`],
    emit,
  };
}

/**
 * 场外推演写下一步：记进这件事，表按主持人给的天数重新拨。
 * 势力的地盘变化按硬账核对，不合格的只去掉地盘、这一步照记；心事的一步交给心事系统记进展；
 * 城市事实仅由低层 city 写入，私有记录只保留调度和消息步骤。
 */
function applyStep(draft: State, command: ThreadStepCommand, ctx: SystemContext): ApplyOutcome {
  const t = draft.threads.find((x) => x.id === command.id);
  if (!t) return fail(`单子上没有 ${command.id} 这件事`);
  const fact = threadFact(t, ctx);
  if ((t.kind === "nemesis" || t.kind === "concern") && t.owner !== null) {
    const card = ctx.read<NpcState>("npc").npcs[t.owner];
    if (!card?.alive) return fail(`${t.owner} 已经死了，此事不再继续推进`);
  }
  const notes: string[] = [];
  const emit: Command[] = [];
  let turf = command.turf;
  if (turf !== null) {
    const problem =
      t.kind !== "faction" || t.owner === null
        ? "只有势力的事能改地盘"
        : threadTurfProblem(
            t.owner,
            t.seed === null ? undefined : agendaCatalog(ctx.data).get(t.seed),
            turf,
            currentTurf(ctx.read<FactionsState>("factions"), ctx.data),
            ctx.data,
          );
    if (problem) {
      notes.push(`「${fact.title}」的地盘变化不算：${problem}`);
      turf = null;
    } else emit.push({ type: "faction.turf", thread: t.id, ...turf });
  }
  if (t.kind === "concern" && t.owner !== null && t.seed !== null)
    emit.push({
      type: "arc.offscreen",
      npc: t.owner,
      concern: t.seed,
      text: command.text,
      resolve: false,
    });
  pushStep(t, {
    at: ctx.now,
    kind: "move",
    text: command.text,
    news: command.news,
    turf,
    told: false,
  });
  if (command.stage) t.stage = command.stage;
  if (command.causes !== undefined) t.causes = command.causes;
  t.updatedAt = ctx.now;
  t.dueAt = ctx.now + command.days * DAY;
  t.reminded = false;
  const district = command.district === undefined ? fact.district : (command.district ?? undefined);
  const nextStatus = command.status ?? (fact.status === "brewing" ? "heating" : fact.status);
  // 势力局势升温且落在合法城区、尚未完成易主时，联动拉起该城区的地盘火拼争夺态（带动当地店价与街面气氛）
  if (
    t.kind === "faction" &&
    t.owner !== null &&
    turf === null &&
    nextStatus === "heating" &&
    district
  ) {
    const knownDistricts = new Set(
      [...locationCatalog(ctx.data).values()].map((loc) => loc.district),
    );
    const factionsState = ctx.read<FactionsState>("factions");
    if (
      (knownDistricts.size === 0 || knownDistricts.has(district)) &&
      factionsState.contested[district] === undefined
    ) {
      emit.push({
        type: "faction",
        action: "turf",
        id: t.owner,
        district,
        turfChange: "contest",
        reason: command.text.slice(0, 80),
      });
    }
  }
  emit.push(
    writeThreadFact(t, {
      title: fact.title,
      body: command.text,
      ...(district !== undefined ? { district } : {}),
      weight: command.weight ?? fact.weight,
      status: nextStatus,
    }),
  );
  return { ok: true, notes, emit };
}

/** 响了先不写：主持人给理由，表往后拨 */
function applyDefer(draft: State, command: ThreadDefer, ctx: SystemContext): ApplyOutcome {
  const t = draft.threads.find((x) => x.id === command.id);
  if (!t) return fail(`单子上没有 ${command.id} 这件事`);
  const fact = threadFact(t, ctx);
  t.dueAt = ctx.now + command.days * DAY;
  t.reminded = false;
  t.updatedAt = ctx.now;
  return { ok: true, notes: [`「${fact.title}」往后推了 ${command.days} 天：${command.why}`] };
}

/** 收场：挪进了结的单子，只留最近几件 */
function closeThread(draft: State, index: number, now: number, emit: Command[]): Thread {
  const t = draft.threads[index] as Draft<Thread>;
  t.updatedAt = now;
  draft.threads.splice(index, 1);
  draft.closed.push({ ...(t as Thread), closedAt: now });
  if (draft.closed.length > THREADS_CLOSED_KEPT) {
    const released = draft.closed.splice(0, draft.closed.length - THREADS_CLOSED_KEPT);
    emit.push({ type: "city.event.release", keys: released.map((thread) => thread.eventKey) });
  }
  return t as Thread;
}

/** 场外推演或别的系统让一件事收场；心事收场时交给心事系统记结果（玩家要听说了才知道） */
function applyClose(draft: State, command: ThreadClose, ctx: SystemContext): ApplyOutcome {
  const index = draft.threads.findIndex((x) => x.id === command.id);
  if (index < 0) return fail(`单子上没有 ${command.id} 这件事`);
  const emit: Command[] = [];
  const t = closeThread(draft, index, ctx.now, emit);
  const fact = threadFact(t, ctx);
  emit.push(writeThreadFact(t, { ...fact, body: command.end, status: "over" }));
  if (
    t.kind === "faction" &&
    fact.district &&
    ctx.read<FactionsState>("factions").contested[fact.district] !== undefined
  ) {
    emit.push({ type: "faction.turfCalm", district: fact.district });
  }
  if (t.kind === "concern" && t.owner !== null && t.seed !== null) {
    const alive = ctx.read<NpcState>("npc").npcs[t.owner]?.alive === true;
    if (alive) {
      emit.push({
        type: "arc.offscreen",
        npc: t.owner,
        concern: t.seed,
        text: command.end,
        resolve: true,
        fate: command.fate ?? "canon",
      });
    }
  }
  return { ok: true, notes: [`「${fact.title}」收场了：${command.end}`], emit };
}

/** 玩家插手：push 马上到点，stall 表往后拨，derail 这件事收场；插手过的玩家都知道 */
function applyPlayer(draft: State, command: ThreadCommand, ctx: SystemContext): ApplyOutcome {
  const index = draft.threads.findIndex((x) => x.id === command.id);
  const t = draft.threads[index];
  if (!t) return fail(`单子上没有 ${command.id} 这件事`);
  const fact = threadFact(t, ctx);
  const last = t.steps.at(-1);
  if (last && last.at === ctx.now && last.kind !== "move")
    return fail(`「${fact.title}」这一刻已经插过手了，一次只算一下`);
  const label = THREAD_MOVE_LABELS[command.move];
  pushStep(t, {
    at: ctx.now,
    kind: command.move,
    text: command.reason,
    news: command.reason,
    turf: null,
    told: true,
  });
  t.updatedAt = ctx.now;
  const notes = [`${fact.title}：${label}`];
  if (command.move === "derail") {
    const emit: Command[] = [];
    const closed = closeThread(draft, index, ctx.now, emit);
    emit.push(
      writeThreadFact(closed, { ...fact, body: `玩家${label}：${command.reason}`, status: "over" }),
    );
    if (
      closed.kind === "faction" &&
      fact.district &&
      ctx.read<FactionsState>("factions").contested[fact.district] !== undefined
    ) {
      emit.push({ type: "faction.turfCalm", district: fact.district });
    }
    return {
      ok: true,
      notes,
      emit,
    };
  }
  t.dueAt =
    command.move === "push" ? ctx.now : Math.max(t.dueAt, ctx.now) + THREAD_STALL_DAYS * DAY;
  t.reminded = false;
  return { ok: true, notes };
}

/** 传到玩家耳朵里了：把还没听说的几步都记成听说了；尚无新 step 或已全部听说过时幂等通过，不连坐回滚同事件 */
function applyTold(draft: State, command: ThreadTold, ctx: SystemContext): ApplyOutcome {
  const t =
    draft.threads.find((x) => x.id === command.id) ?? draft.closed.find((x) => x.id === command.id);
  if (!t) return fail(`没有 ${command.id} 这件事`);
  const fresh = t.steps.filter((s) => !s.told && s.news !== null);
  if (fresh.length === 0) return { ok: true, notes: [] };
  for (const s of fresh) s.told = true;
  // 听说势力的事时同步公开地盘账，避免正文和地图对不上
  return {
    ok: true,
    notes: [`${threadFact(t, ctx).title}：${fresh.at(-1)?.news ?? ""}`],
    emit: t.kind === "faction" ? [{ type: "faction.turfTold", thread: t.id }] : [],
  };
}

/**
 * 推演过一次以后：响了没写的记成提醒过，下次推演再提一次；提醒过还是没写的，代码不替它编，表往后拨
 */
function applyRemind(draft: State, ctx: SystemContext): ApplyOutcome {
  const now = ctx.now;
  const notes: string[] = [];
  for (const t of draft.threads) {
    if (t.dueAt > now) continue;
    if (!t.reminded) t.reminded = true;
    else {
      t.dueAt = now + THREAD_SNOOZE_DAYS * DAY;
      t.reminded = false;
      notes.push(`「${threadFact(t, ctx).title}」提醒过还没写，往后拨 ${THREAD_SNOOZE_DAYS} 天`);
    }
  }
  return { ok: true, notes };
}

/** 清理主人已死或已了结的宿敌与心事事项（在时间推进与 npc.died 信号时立即执行） */
export function cleanupDeadThreads(draft: State, ctx: SystemContext): readonly Command[] {
  const emit: Command[] = [];
  const rivals = ctx.read<NemesisState>("nemesis").nemeses;
  const npcs = ctx.read<NpcState>("npc").npcs;
  for (let i = draft.threads.length - 1; i >= 0; i--) {
    const t = draft.threads[i] as Draft<Thread>;
    if (t.kind === "nemesis") {
      const rival = rivals.find((n) => n.npc === t.owner);
      if (!rival || (t.owner !== null && npcs[t.owner]?.alive === false)) {
        const end = rival ? "他死了" : "恩怨了结了";
        const closed = closeThread(draft, i, ctx.now, emit);
        emit.push(
          writeThreadFact(closed, { ...threadFact(closed, ctx), body: end, status: "over" }),
        );
      }
    } else if (t.kind === "concern") {
      if (t.owner !== null && npcs[t.owner]?.alive === false) {
        const end = "当事人在变故中身亡，此事无疾而终";
        const closed = closeThread(draft, i, ctx.now, emit);
        emit.push(
          writeThreadFact(closed, { ...threadFact(closed, ctx), body: end, status: "over" }),
        );
      }
    }
  }
  return emit;
}

/**
 * 时间推进时同步宿敌、已死人物心事与长期降温的城中突发事
 */
export function tickThreads(draft: State, ctx: SystemContext): readonly Command[] {
  const emit = [...cleanupDeadThreads(draft, ctx)];
  const rivals = ctx.read<NemesisState>("nemesis").nemeses;
  const npcs = ctx.read<NpcState>("npc").npcs;
  // 长期处于 cooling 且超过 CIVIC_COOLING_EXPIRE_DAYS 天未动的城中突发事自动自然平息
  for (let i = draft.threads.length - 1; i >= 0; i--) {
    const t = draft.threads[i] as Draft<Thread>;
    if (t.kind !== "civic" || threadFact(t, ctx).status !== "cooling") continue;
    const touched = t.updatedAt ?? t.openedAt;
    if (ctx.now - touched >= CIVIC_COOLING_EXPIRE_DAYS * DAY) {
      const end = "风波随时间自然平息";
      const closed = closeThread(draft, i, ctx.now, emit);
      emit.push(writeThreadFact(closed, { ...threadFact(closed, ctx), body: end, status: "over" }));
    }
  }
  for (const n of rivals) {
    if (draft.threads.length >= THREADS_MAX) break;
    if (npcs[n.npc]?.alive === false) continue;
    if (draft.threads.some((t) => t.kind === "nemesis" && t.owner === n.npc)) continue;
    if (
      draft.closed.some((t) => t.kind === "nemesis" && t.owner === n.npc && t.openedAt >= n.since)
    )
      continue;
    const id = `nemesis-${n.npc}`.slice(0, 40);
    const entry: Thread = {
      id,
      kind: "nemesis",
      owner: n.npc,
      seed: null,
      causes: [],
      eventKey: allocateEventKey(draft, id, ctx),
      want: `找玩家算账：${n.how}`.slice(0, 120),
      stage: "刚输给玩家，在舔伤口",
      openedAt: ctx.now,
      updatedAt: ctx.now,
      dueAt: ctx.now + THREAD_NEMESIS_DAYS * DAY,
      reminded: false,
      steps: [],
    };
    draft.threads.push(entry);
    // 宿敌初生过去只在调度单里出现；保留事实供投影，但不提前进入城市动静索引。
    emit.push(
      writeThreadFact(
        entry,
        {
          title: `${n.name}的报复`.slice(0, 24),
          body: entry.stage,
          weight: "normal",
          status: "brewing",
        },
        false,
      ),
    );
  }
  return emit;
}

export function applyThreads(
  draft: State,
  command:
    | ThreadCommand
    | ThreadTold
    | ThreadOpen
    | ThreadStepCommand
    | ThreadDefer
    | ThreadClose
    | { type: "thread.remind" },
  ctx: SystemContext,
): ApplyOutcome {
  switch (command.type) {
    case "thread":
      return applyPlayer(draft, command, ctx);
    case "threadTold":
      return applyTold(draft, command, ctx);
    case "thread.open":
      return applyOpen(draft, command, ctx);
    case "thread.step":
      return applyStep(draft, command, ctx);
    case "thread.defer":
      return applyDefer(draft, command, ctx);
    case "thread.close":
      return applyClose(draft, command, ctx);
    case "thread.remind":
      return applyRemind(draft, ctx);
  }
}
