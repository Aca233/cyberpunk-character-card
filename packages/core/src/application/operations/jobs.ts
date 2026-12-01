import { defineOperationModule } from "../../kernel/system";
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
  seedFixer,
  tickJobs,
} from "../../systems/jobs/apply";
import { jobsEvents } from "../../systems/jobs/events";
import { jobsObjectives } from "../../systems/jobs/objectives";
import { jobsRules } from "../../systems/jobs/prompt";
import {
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
import { factionSide } from "../../systems/jobs/side";
import { jobsView } from "../../systems/jobs/view";
import type { NpcState } from "../../systems/npc";

/** 委托和中间人：委托卡、进展笔记、结局、中间人好感和结算；报酬交给欧元系统 */
export const jobsOperations = defineOperationModule<JobsState, JobCommand, SeedFixer>({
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
  internal: { "jobs.seedFixer": SeedFixerSchema },
  apply(draft, command, ctx) {
    const resolveCard = (id: string) => {
      const card = ctx.read<NpcState>("npc").npcs[id];
      if (!card) return undefined;
      const side = factionSide(card.faction, ctx.data, ctx.read("factions"));
      return {
        name: card.name,
        alive: card.alive,
        faction: side ? { ...side, id: card.faction } : undefined,
      };
    };
    switch (command.type) {
      case "jobs.seedFixer":
        return seedFixer(draft, command);
      case "jobOffer":
        return offerJob(draft, command, ctx.now, resolveCard);
      case "jobAccept":
        return acceptJob(draft, command, ctx.now);
      case "jobNote":
        return noteJob(draft, command);
      case "jobCrew": {
        const npcs = ctx.read<NpcState>("npc").npcs;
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
        if (ownerId && npcs[ownerId]?.alive === false) {
          if (job.status === "offered") {
            job.status = "expired";
            job.closedAt = ctx.now;
            job.summary = `派单人 ${npcs[ownerId]?.name ?? ownerId} 已身亡，待接委托失效`;
          } else {
            const note = `【变故】派单人 ${npcs[ownerId]?.name ?? ownerId} 已身亡，原定尾款去向未明`;
            if (!job.notes.includes(note)) job.notes.push(note);
          }
        }
        for (const member of job.crew ?? []) {
          if (member.status === "joined" && npcs[member.npc]?.alive === false) {
            member.status = "left";
            const note = `【阵亡】小队搭档 ${member.name} 在委托期间身亡，已移出后续分账名单`;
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
