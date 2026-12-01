import { defineOperationModule } from "../../kernel/system";
import { jobsActions } from "../../systems/jobs/actions";
import {
  acceptJob,
  crewJob,
  endJob,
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
  // factions：派单看派单人所属势力的态度（用户 2026-10-31 选的「势力进机制」）；势力系统不依赖别的系统，不会循环
  queries: ["economy", "npc", "factions"],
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
    switch (command.type) {
      case "jobs.seedFixer":
        return seedFixer(draft, command);
      case "jobOffer": {
        const npcs = ctx.read<NpcState>("npc").npcs;
        return offerJob(draft, command, ctx.now, (id) => {
          // 同一轮先写的 npc 建卡已经结算进来（applyCommands 逐条结算），这里读得到
          const card = npcs[id];
          return card
            ? {
                name: card.name,
                alive: card.alive,
                faction: factionSide(card.faction, ctx.data, ctx.read("factions")),
              }
            : undefined;
        });
      }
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
        return endJob(draft, command, ctx.now);
      case "jobPayment":
        return payJob(draft, command, ctx.now);
    }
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
