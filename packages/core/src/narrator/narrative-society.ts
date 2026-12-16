import type { TurnInput } from "../schemas/turn";
import { ActiveFoeSchema } from "../systems/combat/schema";
import { factionCatalog } from "../systems/factions/apply";
import { ensureJobFixer } from "../systems/jobs/apply";
import { type Job, JobSchema } from "../systems/jobs/schema";
import { fixerCardOf } from "../systems/jobs/side";
import { receiveMessage, replyMessage, sendPlayerMessage } from "../systems/phone/apply";
import { NarrativeChangeConflictError, type NarrativeDraft, requireState } from "./narrative-draft";

function jobDates(job: Job, at: number) {
  if (job.status === "active") job.acceptedAt ??= at;
  if (job.status === "offered" || job.status === "active") job.closedAt = null;
  else job.closedAt ??= at;
}

function applyJobs(d: NarrativeDraft) {
  for (const { id, value, evidence } of d.creates("job")) {
    d.runSoft(`新建委托 ${value.title}`, evidence, () => {
      const jobsState = d.edit("jobs");
      const { jobs } = jobsState;
      const { note, asker, fixer, location, ...fields } = value;
      let fixerId: string | null = null;
      if (fixer) {
        const normalized = d.resolveFixerId(fixer);
        const cardOf = fixerCardOf(d.edit("npc").npcs, d.original("factions"), d.data);
        const ensured = ensureJobFixer(jobsState, normalized, cardOf);
        if (!ensured.ok) throw new NarrativeChangeConflictError(ensured.reason);
        fixerId = ensured.fixer.id;
        d.notes.push(...ensured.notes);
      }
      const job = JobSchema.parse({
        id,
        status: "offered",
        reward: 0,
        paid: null,
        risk: 1,
        due: null,
        conflict: "尚未交代",
        summary: null,
        ...fields,
        asker: asker ? d.person(asker).id : null,
        fixer: fixerId,
        location: location ? d.place(location) : null,
        twist: null,
        notes: note ? [note] : [],
        offeredAt: d.time,
        acceptedAt: null,
        closedAt: null,
        overdue: false,
      });
      jobDates(job, d.time);
      jobs.push(job);
    });
  }
  const lookup = (id: string) =>
    requireState(
      d.edit("jobs").jobs.find((row) => row.id === id),
      `委托 ${id}`,
    );
  for (const { id, set, evidence } of d.updates(
    "job",
    (id) => d.edit("jobs").jobs.find((row) => row.id === id)?.paid ?? 0,
  )) {
    d.runSoft(`更新委托 ${id}`, evidence, () => {
      const job = lookup(id);
      const { note, location, ...fields } = set;
      Object.assign(job, fields);
      if (location) job.location = d.place(location);
      if (note) {
        job.notes.push(note);
        if (job.overdue) job.dueHandled = true;
      }
      if (set.status) jobDates(job, d.time);
    });
  }
}

function applyMessages(d: NarrativeDraft, input?: TurnInput) {
  for (const { id, set, evidence } of d.updates("message")) {
    d.runSoft(`回复消息 ${id}`, evidence, () => {
      const messageId = Number(id);
      if (!/^[1-9]\d*$/.test(id) || (input?.replyTo !== undefined && messageId !== input.replyTo))
        throw new NarrativeChangeConflictError(`回复目标 ${id} 与玩家选定的消息不一致`);
      const text = requireState(set.reply, "实际发出的回复");
      const result = replyMessage(d.edit("phone"), messageId, text, d.time);
      if (!result.ok) throw new NarrativeChangeConflictError(result.reason);
      d.records.push({ type: "phone.reply", id: messageId, text });
    });
  }
  for (const { localId, value, evidence } of d.creates("message")) {
    d.runSoft(`通讯消息 ${value.from}`, evidence, () => {
      const phone = d.edit("phone");
      const { jobs } = d.edit("jobs");
      const { id: from, name: partner } = d.resolveMessagePartner(value.from);
      const job = value.job ? d.resolve("job", value.job) : undefined;
      if (job)
        requireState(
          jobs.find((row) => row.id === job),
          `委托 ${job}`,
        );
      const open = new Set(
        jobs
          .filter((row) => row.status === "offered" || row.status === "active")
          .map((row) => row.id),
      );
      d.bind("message", localId, String(phone.nextId));
      if (value.sender === "player" && job)
        throw new NarrativeChangeConflictError("发出的消息不能登记为收到派单");
      const result =
        value.sender === "player"
          ? sendPlayerMessage(phone, from, partner, value.text, d.time, open)
          : receiveMessage(phone, from, partner, value.text, d.time, job, open);
      if (!result.ok) throw new NarrativeChangeConflictError(result.reason);
      if (value.sender !== "player")
        d.records.push({ type: "phone.receive", from, text: value.text, ...(job ? { job } : {}) });
    });
  }
}

function syncFoeToNpc(d: NarrativeDraft, npcId: string, state: "up" | "down" | "dead" | "fled") {
  const npc = d.person(npcId);
  if (state === "dead") {
    npc.alive = false;
    npc.following = false;
    npc.vitals = {
      ...(npc.vitals ?? {
        condition: "dead",
        injuries: [],
        symptoms: [],
        nextInjuryId: 1,
        hurtAt: null,
        scannedAt: null,
      }),
      condition: "dead",
    };
    if (npc.offscreenDeath && npc.offscreenDeath.knownAt === null) {
      npc.offscreenDeath.knownAt = d.time;
    }
    return;
  }
  if (!npc.alive) {
    throw new NarrativeChangeConflictError(`${npc.name} 已经死亡，不能置为${state}`);
  }
  if (state === "down") {
    const cur = npc.vitals?.condition ?? "up";
    if (cur === "up") {
      npc.vitals = {
        ...(npc.vitals ?? {
          condition: "down",
          injuries: [],
          symptoms: [],
          nextInjuryId: 1,
          hurtAt: null,
          scannedAt: null,
        }),
        condition: "down",
      };
    }
    return;
  }
  // up / fled：若此前处于倒地（非未处理的致命伤）则同步恢复清醒
  if (npc.vitals?.condition === "down") {
    const hasUntreatedLethal = npc.vitals.injuries.some((i) => i.tier === "lethal" && !i.treated);
    if (!hasUntreatedLethal) npc.vitals.condition = "up";
  }
}

function applyCombat(d: NarrativeDraft) {
  const [change] = d.updates("combat");
  const active = change?.set.active;
  if (active || d.changes.creates.some((row) => row.kind === "foe")) {
    d.edit("combat").active ??= {
      startedAt: d.time,
      district: null,
      location: d.edit("world").location,
      foes: [],
    };
  }
  for (const { id, value } of d.creates("foe")) {
    const combat = requireState(d.edit("combat").active, "当前冲突");
    const initState = value.state ?? "up";
    const npcCard = value.npc ? d.person(value.npc) : undefined;
    if (npcCard) {
      if (npcCard.following) npcCard.following = false;
      syncFoeToNpc(d, npcCard.id, initState);
    }
    combat.foes.push(
      ActiveFoeSchema.parse({
        id,
        gang: null,
        archetype: "gunner",
        tier: "street",
        state: initState,
        ...value,
        npc: npcCard ? npcCard.id : null,
      }),
    );
  }
  for (const { id, set, evidence } of d.updates("foe")) {
    const foe = d.edit("combat").active?.foes.find((row) => row.id === id);
    if (!foe) {
      d.degradeToFact(`对手状态 ${id}`, `找不到对手 ${id}`, evidence);
      continue;
    }
    const nextState = requireState(set.state, "对手状态");
    if (foe.state === "dead" && nextState !== "dead") {
      throw new NarrativeChangeConflictError(`对手 ${foe.name} 已经死亡，不能复活`);
    }
    foe.state = nextState;
    if (foe.npc) syncFoeToNpc(d, foe.npc, nextState);
  }
  // 若本轮在 applyPeople 中将某已关联对手的 NPC 标为死亡，同步收口其 foe 状态
  const liveCombat = d.current("combat").active;
  if (liveCombat) {
    const npcs = d.current("npc").npcs;
    for (const foe of liveCombat.foes) {
      if (foe.npc && foe.state !== "dead" && npcs[foe.npc]?.alive === false) {
        const editable = d.edit("combat").active?.foes.find((row) => row.id === foe.id);
        if (editable) editable.state = "dead";
      }
    }
  }
  if (active === false) {
    const combat = d.edit("combat");
    if (combat.active) {
      combat.last = {
        endedAt: d.time,
        foes: combat.active.foes.flatMap(({ npc, name, state }) =>
          npc ? [{ npc, name, state }] : [],
        ),
      };
      combat.active = null;
    }
  }
}

export function applySociety(d: NarrativeDraft, input?: TurnInput) {
  applyJobs(d);
  applyMessages(d, input);
  applyCombat(d);
  for (const { id, set, evidence } of d.updates("faction")) {
    d.runSoft(`势力态度 ${id}`, evidence, () => {
      const { stances } = d.edit("factions");
      const previous = stances[id];
      if (!previous) requireState(factionCatalog(d.data).get(id), `势力 ${id}`);
      stances[id] = {
        attitude: requireState(set.attitude ?? previous?.attitude, "势力态度"),
        reason: set.reason ?? previous?.reason ?? "正文",
        at: d.time,
      };
    });
  }
  for (const { id, set, evidence } of d.updates("quote")) {
    d.runSoft(`报价状态 ${id}`, evidence, () => {
      requireState(d.edit("commerce").quotes[id], `报价 ${id}`).status = requireState(
        set.status,
        "报价状态",
      );
    });
  }
  for (const { set } of d.updates("heat")) d.edit("heat").stars = requireState(set.stars, "热度");
  for (const { set } of d.updates("trauma", () => d.original("trauma").balanceDue ?? 0))
    Object.assign(d.edit("trauma"), set);
}
