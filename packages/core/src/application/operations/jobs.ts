import { defineOperationModule } from "../../kernel/system";
import { formatAmbiguousPersonError, resolvePersonRef } from "../../shared/entity-ref";
import { jobsActions } from "../../systems/jobs/actions";
import {
  acceptJob,
  crewJob,
  endJob,
  fixerBlocked,
  isOpen,
  noteJob,
  offerJob,
  payJob,
  repayCrew,
  seedFixer,
  tickJobs,
} from "../../systems/jobs/apply";
import { jobsEvents } from "../../systems/jobs/events";
import { jobsObjectives } from "../../systems/jobs/objectives";
import { jobsRules } from "../../systems/jobs/prompt";
import {
  type CrewRepaid,
  CrewRepaidSchema,
  JobAcceptSchema,
  type JobCommand,
  JobCrewSchema,
  JobEndSchema,
  JobNoteSchema,
  JobOfferSchema,
  JobPaymentSchema,
  type JobsState,
  type SeedFixer,
  SeedFixerSchema,
} from "../../systems/jobs/schema";
import { jobsSections, jobsStatus } from "../../systems/jobs/sections";
import { factionSide, fixerCardOf } from "../../systems/jobs/side";
import { jobsView } from "../../systems/jobs/view";
import { deathKnown, type NpcState } from "../../systems/npc";

/** 委托和中间人：委托卡、进展笔记、结局、中间人好感和结算；报酬交给欧元系统 */
export const jobsOperations = defineOperationModule<JobsState, JobCommand, SeedFixer | CrewRepaid>({
  id: "jobs",
  // factions/character：派单看势力态度，高危结单沉淀声名，均无循环依赖
  queries: ["economy", "npc", "factions", "character"],
  commands: {
    jobOffer: JobOfferSchema,
    jobAccept: JobAcceptSchema,
    jobNote: JobNoteSchema,
    jobCrew: JobCrewSchema,
    jobEnd: JobEndSchema,
    jobPayment: JobPaymentSchema,
  },
  internal: { "jobs.seedFixer": SeedFixerSchema, "jobs.crewRepaid": CrewRepaidSchema },
  apply(draft, command, ctx) {
    const npcs = ctx.read<NpcState>("npc").npcs;
    const resolveCard = fixerCardOf(npcs, ctx.read("factions"), ctx.data);
    switch (command.type) {
      case "jobs.crewRepaid":
        return repayCrew(draft, command);
      case "jobs.seedFixer":
        return seedFixer(draft, command);
      case "jobOffer": {
        if (command.fixer === undefined) return offerJob(draft, command, ctx.now, resolveCard);
        const match = resolvePersonRef(command.fixer, [
          ...Object.values(npcs).map((n) => ({ id: n.id, name: n.name, alias: n.alias })),
          ...Object.values(draft.fixers).map((f) => ({ id: f.id, name: f.name })),
        ]);
        if (!match.ok && match.reason === "ambiguous") {
          return {
            ok: false,
            reason: formatAmbiguousPersonError("中间人", command.fixer, match.candidates),
          };
        }
        const normalized = match.ok ? { ...command, fixer: match.id } : command;
        return offerJob(draft, normalized, ctx.now, resolveCard);
      }
      case "jobAccept":
        return acceptJob(draft, command, ctx.now);
      case "jobNote":
        return noteJob(draft, command);
      case "jobCrew": {
        return crewJob(draft, command, (id) => {
          const card = npcs[id];
          return card
            ? {
                name: card.name,
                alive: card.alive,
                met: card.met,
                hasGrudge: card.ledger.some((e) => e.settledAt === null && e.kind === "grudge"),
              }
            : undefined;
        });
      }
      case "jobEnd":
        return endJob(draft, command, ctx.now, resolveCard);
      case "jobPayment":
        return payJob(draft, command, ctx.now);
    }
  },
  on: {
    "npc.died": (draft, ctx) => {
      const npcs = ctx.read<NpcState>("npc").npcs;
      for (const job of draft.jobs) {
        if (!isOpen(job)) continue;
        const ownerId = job.fixer ?? job.asker;
        const ownerCard = ownerId ? npcs[ownerId] : undefined;
        if (ownerId && ownerCard?.alive === false) {
          const known = deathKnown(ownerCard);
          if (job.status === "offered") {
            job.status = "expired";
            job.closedAt = ctx.now;
            job.summary = known
              ? `派单人 ${ownerCard.name} 已身亡，待接委托失效`
              : `派单人 ${ownerCard.name} 突然失联，待接委托暂作废`;
          } else {
            const note = known
              ? `【变故】派单人 ${ownerCard.name} 已身亡，原定尾款去向未明`
              : `【变故】派单人 ${ownerCard.name} 暂时联系不上，原定尾款去向未明`;
            if (!job.notes.includes(note)) job.notes.push(note);
          }
        }
        for (const member of job.crew ?? []) {
          const memberCard = npcs[member.npc];
          if (member.status === "joined" && memberCard?.alive === false) {
            member.status = "left";
            const note = deathKnown(memberCard)
              ? `【阵亡】小队搭档 ${member.name} 在委托期间身亡，已移出后续分账名单`
              : `【失联】小队搭档 ${member.name} 在委托期间突然失联，暂移出后续分账名单`;
            if (!job.notes.includes(note)) job.notes.push(note);
          }
        }
      }
    },
    "factions.changed": (draft, ctx) => {
      const npcs = ctx.read<NpcState>("npc").npcs;
      const factions = ctx.read("factions");
      for (const job of draft.jobs) {
        if (job.status !== "offered" || !job.fixer) continue;
        const card = npcs[job.fixer];
        if (!card) continue;
        const side = factionSide(card.faction, ctx.data, factions);
        if (side && fixerBlocked(side.attitude)) {
          job.status = "expired";
          job.closedAt = ctx.now;
          job.summary = `${side.name}与玩家翻脸，待接委托已撤回`;
        }
      }
    },
  },
  tick: (draft, span) => tickJobs(draft, span),
  rules: [jobsRules],
  actions: jobsActions,
  sections: jobsSections,
  status: jobsStatus,
  objectives: jobsObjectives,
  events: jobsEvents,
  view: { key: "jobs", project: jobsView },
});
