import type { Rng } from "../kernel/ports";
import type { TurnInput } from "../schemas/turn";
import { arcCatalog } from "../systems/arcs/apply";
import { ARC_NOTES_KEPT } from "../systems/arcs/schema";
import { recordDeed } from "../systems/character/apply";
import { drawFoeLoot } from "../systems/combat/apply";
import { ActiveFoeSchema, type LootItemSpec } from "../systems/combat/schema";
import { factionCatalog } from "../systems/factions/apply";
import { FACTION_DEFAULT_RANKS, MAX_FACTION_STRIKES } from "../systems/factions/schema";
import { recordWarrant } from "../systems/heat/apply";
import { ensureJobFixer, isOpen, syncJobDeadline } from "../systems/jobs/apply";
import { type Job, JobSchema } from "../systems/jobs/schema";
import { fixerCardOf } from "../systems/jobs/side";
import { NEMESES_MAX } from "../systems/nemesis/schema";
import { receiveMessage, replyMessage, sendPlayerMessage } from "../systems/phone/apply";
import { apartmentList } from "../systems/safehouse/apply";
import { RENT_DEFAULT_PERIOD_DAYS } from "../systems/safehouse/schema";
import { locationCatalog } from "../systems/world";
import { NarrativeChangeConflictError, type NarrativeDraft, requireState } from "./narrative-draft";

import { requireDeathEvidence } from "./narrative-evidence";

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
      syncJobDeadline(job, d.time);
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
      const wasOpen = isOpen(job);
      const { note, location, ...fields } = set;
      const destination = location ? d.place(location) : job.location;
      const previousDue = job.due;
      Object.assign(job, fields, { location: destination });
      syncJobDeadline(job, d.time, previousDue);
      if (note) {
        job.notes.push(note);
        if (job.overdue) job.dueHandled = true;
      }
      if (set.status) jobDates(job, d.time);
      if (wasOpen && job.status === "clean" && job.risk >= 3) {
        const ownerId = job.fixer ?? job.asker;
        const ownerName = ownerId ? d.current("npc").npcs[ownerId]?.name : undefined;
        recordDeed(
          d.edit("character"),
          {
            id: `job:${job.id}:clean`,
            summary: `干脆利落办妥高危委托「${job.title}」`,
            knownBy: ["中间人圈", "佣兵圈", ...(ownerName ? [ownerName] : [])],
            reach: job.risk >= 4 ? "district" : "local",
          },
          d.time,
        );
      }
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

function applyCombat(d: NarrativeDraft, rng: Rng) {
  const [change] = d.updates("combat");
  const active = change?.set.active;
  if (active || d.changes.creates.some((row) => row.kind === "foe")) {
    const loc = d.edit("world").location;
    const district = loc === null ? null : (locationCatalog(d.data).get(loc)?.district ?? null);
    d.edit("combat").active ??= {
      startedAt: d.time,
      district,
      location: loc,
      foes: [],
    };
  }
  for (const { id, value, evidence } of d.creates("foe")) {
    const combatState = d.edit("combat");
    const combat = requireState(combatState.active, "当前冲突");
    const initState = value.state ?? "up";
    const npcCard = value.npc ? d.person(value.npc) : undefined;
    if (initState === "dead") requireDeathEvidence(d, npcCard ?? value, evidence);
    if (npcCard) {
      if (npcCard.following) npcCard.following = false;
      syncFoeToNpc(d, npcCard.id, initState);
      combatState.groundLoot = combatState.groundLoot.filter((l) => l.npc !== npcCard.id);
    }
    const baseFoe = ActiveFoeSchema.parse({
      id,
      gang: null,
      archetype: "gunner",
      tier: "street",
      state: initState,
      ...value,
      npc: npcCard ? npcCard.id : null,
    });
    if (npcCard) {
      baseFoe.carry = [...(npcCard.body?.gear ?? [])];
    } else if (baseFoe.carry.length === 0) {
      const drawn = drawFoeLoot(baseFoe, d.data, rng);
      baseFoe.carry = drawn.carry;
      baseFoe.carrySpecs = drawn.carrySpecs;
    }
    combat.foes.push(baseFoe);
  }
  for (const { id, set, evidence } of d.updates("foe")) {
    const foe = requireState(
      d.edit("combat").active?.foes.find((row) => row.id === id),
      `对手 ${id}`,
    );
    const nextState = requireState(set.state, "对手状态");
    if (foe.state === "dead" && nextState !== "dead") {
      throw new NarrativeChangeConflictError(`对手 ${foe.name} 已经死亡，不能复活`);
    }
    if (nextState === "dead") requireDeathEvidence(d, foe.npc ? d.person(foe.npc) : foe, evidence);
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
      const left = combat.active.foes.flatMap((f) => {
        if ((f.state !== "down" && f.state !== "dead") || f.carry.length === 0) return [];
        const itemSpecs: Record<string, LootItemSpec> = {};
        for (const itemId of f.carry) {
          const spec = f.carrySpecs[itemId];
          if (spec) itemSpecs[itemId] = spec;
        }
        return [
          {
            from: f.id,
            name: f.name,
            npc: f.npc,
            location: combat.active?.location ?? d.edit("world").location,
            leftAt: d.time,
            items: [...f.carry],
            itemSpecs,
          },
        ];
      });
      combat.groundLoot.push(...left);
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

export function applySociety(d: NarrativeDraft, input: TurnInput | undefined, rng: Rng) {
  applyJobs(d);
  applyMessages(d, input);
  applyCombat(d, rng);
  for (const { id, set, optional } of d.updates("faction")) {
    optional("factions", `势力状态 ${id}`, (factions) => {
      const def = factionCatalog(d.data).get(id);
      const previous = factions.stances[id];
      if (!previous && !def) throw new NarrativeChangeConflictError(`未知势力 ${id}`);
      const reason = set.reason ?? previous?.reason ?? "正文";
      if (set.attitude !== undefined) {
        factions.stances[id] = {
          attitude: set.attitude,
          reason,
          at: d.time,
        };
      }
      if (set.membershipAction === "join") {
        const rank = set.rank ?? (def ? FACTION_DEFAULT_RANKS[def.kind] : "正式成员");
        const sponsor = set.sponsor ? d.person(set.sponsor).id : undefined;
        factions.membership = {
          faction: id,
          rank: rank.slice(0, 24),
          joinedAt: d.time,
          note: reason.slice(0, 80),
          ...(sponsor ? { sponsor } : {}),
          sponsorLost: false,
          strikes: [],
        };
      } else if (
        set.membershipAction === "rank" &&
        factions.membership?.faction === id &&
        set.rank
      ) {
        factions.membership.rank = set.rank.slice(0, 24);
        factions.membership.note = reason.slice(0, 80);
      } else if (set.membershipAction === "leave" && factions.membership?.faction === id) {
        factions.membership = null;
        if (set.betrayal && set.attitude === undefined) {
          factions.stances[id] = { attitude: "kos", reason, at: d.time };
        }
      } else if (set.membershipAction === "strike" && factions.membership?.faction === id) {
        factions.membership.strikes.push({ at: d.time, reason: reason.slice(0, 80) });
        if (factions.membership.strikes.length >= MAX_FACTION_STRIKES) {
          factions.membership = null;
          factions.stances[id] = { attitude: "kos", reason: `累计违纪除名：${reason}`, at: d.time };
        }
      } else if (set.membershipAction === "clearStrike" && factions.membership?.faction === id) {
        factions.membership.strikes.shift();
      }
    });
  }
  for (const { set, optional } of d.updates("heat")) {
    optional("heat", "通缉与悬赏", (heat) => {
      if (set.stars !== undefined) {
        heat.stars = set.stars;
        heat.lastSeenAt = d.time;
        heat.decayedAt = d.time;
      }
      if (set.newWarrant) {
        const loc = d.current("world").location;
        const district =
          set.newWarrant.district ??
          (loc ? (locationCatalog(d.data).get(loc)?.district ?? null) : null);
        recordWarrant(heat, {
          at: d.time,
          district,
          severity: set.newWarrant.severity,
          reason: set.newWarrant.reason,
          identified: set.newWarrant.identified ?? true,
          securityTier: 2,
        });
      }
      if (set.clearWarrantId && heat.warrants) {
        const warrant = heat.warrants.find(
          (w) => w.id === set.clearWarrantId && w.clearedAt === null,
        );
        if (warrant) {
          warrant.clearedAt = d.time;
          warrant.clearedHow = set.clearWarrantHow ?? "正文销案";
        }
      }
      if (set.newBounty) {
        heat.bounties ??= [];
        const hunterId = set.newBounty.hunter ? d.person(set.newBounty.hunter).id : null;
        const id = `b-${d.time}-${heat.bounties.length + 1}`;
        heat.bounties.push({
          id,
          at: d.time,
          reward: set.newBounty.reward,
          reasons: [set.newBounty.reason],
          hunter: hunterId,
          resolvedAt: null,
          resolution: null,
        });
      }
      if (set.resolveBountyId && heat.bounties) {
        const bounty = heat.bounties.find(
          (b) => b.id === set.resolveBountyId && b.resolvedAt === null,
        );
        if (bounty) {
          bounty.resolvedAt = d.time;
          bounty.resolution = set.resolveBountyHow ?? "settled";
        }
      }
    });
  }
  for (const { set } of d.updates("trauma", () => d.original("trauma").balanceDue ?? 0))
    Object.assign(d.edit("trauma"), set);
  for (const { id, set, evidence } of d.updates("sidegig")) {
    d.runSoft(`拳赛/赛车 ${id}`, evidence, () => {
      const state = d.edit("sidegigs");
      const rec = state.record[id] ?? { wins: 0, losses: 0, lastAt: null };
      if (set.action === "enter") {
        state.active = {
          gig: id,
          at: d.time,
          ...(set.vehicle ? { vehicle: set.vehicle } : {}),
        };
      } else if (set.action === "win") {
        rec.wins += 1;
        rec.lastAt = d.time;
        state.record[id] = rec;
        if (state.active?.gig === id) state.active = null;
      } else if (set.action === "lose") {
        rec.losses += 1;
        rec.lastAt = d.time;
        state.record[id] = rec;
        if (state.active?.gig === id) state.active = null;
      } else if (set.action === "quit") {
        if (state.active?.gig === id) state.active = null;
      }
    });
  }
  for (const { id, set, optional } of d.updates("ncpd")) {
    optional("ncpd", `NCPD 警情 ${id}`, (state) => {
      const idx = state.alerts.findIndex((a) => a.id === id);
      if (idx < 0) throw new NarrativeChangeConflictError(`警情 ${id} 不存在或已过期`);
      state.alerts.splice(idx, 1);
      if (set.action === "clear") state.cleared += 1;
    });
  }
  for (const { id, set, optional } of d.updates("arc")) {
    optional("arcs", `个人心事 ${id}`, (arcs) => {
      const npcId = d.person(id).id;
      const concernId = requireState(set.concern, "心事 id");
      let arc = arcs.arcs[npcId];
      if (!arc) {
        arc = { unlockedAt: d.time, concerns: {}, doneAt: null };
        arcs.arcs[npcId] = arc;
      }
      let concern = arc.concerns[concernId];
      if (!concern) {
        concern = {
          onset: null,
          status: null,
          toldAt: null,
          notes: [],
          outcome: null,
        };
        arc.concerns[concernId] = concern;
      }
      const text = set.text?.slice(0, 120);
      if (set.action === "start") {
        concern.onset ??= { text: text ?? "正文触发前因", at: d.time, by: "scene" };
      } else if (set.action === "tell") {
        concern.onset ??= { text: text ?? "对方主动提起", at: d.time, by: "scene" };
        if (concern.outcome && !concern.outcome.known) {
          concern.outcome.known = true;
        } else if (concern.status === null) {
          concern.status = "told";
        }
        concern.toldAt ??= d.time;
      } else if (set.action === "join") {
        concern.onset ??= { text: text ?? "玩家介入", at: d.time, by: "scene" };
        concern.status = "involved";
        concern.toldAt ??= d.time;
      } else if (set.action === "decline") {
        concern.status = "declined";
        concern.toldAt ??= d.time;
      } else if (set.action === "note" && text) {
        concern.notes.push({ text, at: d.time, by: "scene" });
        if (concern.notes.length > ARC_NOTES_KEPT) {
          concern.notes.splice(0, concern.notes.length - ARC_NOTES_KEPT);
        }
      } else if (set.action === "resolve") {
        concern.status = "resolved";
        concern.outcome = {
          text: text ?? "此事有了结果",
          fate: set.fate ?? "canon",
          at: d.time,
          by: "scene",
          known: true,
        };
        const seed = arcCatalog(d.data).get(npcId);
        if (
          seed &&
          arc.doneAt === null &&
          seed.concerns.every((c) => arc.concerns[c.id]?.status === "resolved")
        ) {
          arc.doneAt = d.time;
        }
      } else if (set.action === "hear" && concern.outcome) {
        concern.outcome.known = true;
      }
    });
  }
  for (const { id, set, optional } of d.updates("nemesis")) {
    optional("nemesis", `宿敌 ${id}`, (state) => {
      const npc = d.person(id);
      const idx = state.nemeses.findIndex((n) => n.npc === npc.id);
      if (set.action === "rise") {
        if (idx >= 0) return;
        if (!npc.alive) throw new NarrativeChangeConflictError(`${npc.name}已死，不能升级为宿敌`);
        if (state.nemeses.length >= NEMESES_MAX) {
          throw new NarrativeChangeConflictError(`宿敌已达上限 ${NEMESES_MAX} 个`);
        }
        state.nemeses.push({
          npc: npc.id,
          name: npc.name,
          since: d.time,
          how: (set.how ?? "结下死仇").slice(0, 80),
          prep:
            set.against && set.prep
              ? { against: set.against, text: set.prep.slice(0, 60), at: d.time }
              : null,
          known: false,
        });
      } else if (set.action === "prep" && idx >= 0 && set.against && set.prep) {
        const entry = state.nemeses[idx];
        if (entry) {
          entry.prep = { against: set.against, text: set.prep.slice(0, 60), at: d.time };
        }
      } else if (set.action === "reveal" && idx >= 0) {
        const entry = state.nemeses[idx];
        if (entry) entry.known = true;
      } else if (set.action === "end" && idx >= 0) {
        const [removed] = state.nemeses.splice(idx, 1);
        if (removed) {
          state.ended.push({
            npc: removed.npc,
            name: removed.name,
            since: removed.since,
            how: removed.how,
            end: set.end ?? "gone",
            text: (set.text ?? "恩怨了结").slice(0, 120),
            at: d.time,
          });
        }
      }
    });
  }
  for (const { id, set, evidence } of d.updates("home")) {
    d.runSoft(`住处 ${id}`, evidence, () => {
      const safehouse = d.edit("safehouse");
      const existing = safehouse.homes.find((h) => h.id === id);
      if (set.action === "lose") {
        safehouse.homes = safehouse.homes.filter((h) => h.id !== id);
        return;
      }
      if (set.action === "payRent") {
        if (!existing) throw new NarrativeChangeConflictError(`找不到住所 ${id}`);
        const periodDays = existing.rentPeriodDays ?? RENT_DEFAULT_PERIOD_DAYS;
        existing.rentPaidUntil =
          set.rentPaidUntil ??
          Math.max(existing.rentPaidUntil ?? d.time, d.time) + periodDays * 1440;
        existing.locked = false;
        return;
      }
      if (set.action === "acquire") {
        if (existing) {
          existing.locked = false;
          if (set.rentPaidUntil !== undefined) existing.rentPaidUntil = set.rentPaidUntil;
          return;
        }
        const apt = apartmentList(d.data).find((a) => a.id === id);
        const loc = set.location
          ? d.place(set.location)
          : (apt?.location ?? d.current("world").location);
        if (!loc) throw new NarrativeChangeConflictError(`住所 ${id} 缺少地点`);
        const tenure = set.tenure ?? (apt ? "owned" : "rented");
        safehouse.homes.push({
          id,
          name: set.name ?? apt?.name ?? id,
          location: loc,
          capacity: apt?.capacity ?? 30,
          since: d.time,
          tenure,
          ...(tenure === "rented"
            ? {
                rentAmount: set.rentAmount ?? 1200,
                rentPeriodDays: RENT_DEFAULT_PERIOD_DAYS,
                rentPaidUntil: set.rentPaidUntil ?? d.time + RENT_DEFAULT_PERIOD_DAYS * 1440,
              }
            : {}),
          locked: false,
        });
      }
    });
  }
}
