import { stateOf } from "../../domains";
import type { SystemSection, SystemStatus } from "../../kernel/system";
import type { WorldState } from "../../kernel/world";
import { NpcStateSchema, onStage, relationBrief } from "../npc";
import { formatGameTime, WorldClockStateSchema } from "../world";
import { isJobOverdue } from "./apply";
import { jobsSection } from "./prompt";
import { JobsStateSchema } from "./schema";
import { factionSide } from "./side";
import type { jobsView } from "./view";

export const jobsStatus: readonly SystemStatus[] = [
  {
    order: 51,
    lines: ({ views }) =>
      (views.jobs as ReturnType<typeof jobsView>).list
        .filter((job) => job.paymentHeld > 0)
        .map(
          (job) =>
            `委托分账暂存：${job.title} ${job.paymentHeld} 欧元（已到账，尚未分入钱包；下笔分配，尾款结清后余款归玩家）`,
        ),
  },
];

export interface DueEvent {
  readonly kind: "deadline" | "job";
  readonly id: string;
  readonly label: string;
  readonly due: number;
}

/** 已经到期、叙事模型还没回应的事：期限和超期的委托；一次跳过好几天时期间到期的一起列出 */
export function dueEvents(world: WorldState): DueEvent[] {
  const clock = WorldClockStateSchema.parse(stateOf(world, "world"));
  const jobs = JobsStateSchema.parse(stateOf(world, "jobs"));
  const events: DueEvent[] = [
    ...clock.deadlines
      .filter((d) => d.handledAt === null && d.due <= world.time)
      .map((d) => ({ kind: "deadline" as const, id: d.id, label: d.label, due: d.due })),
    ...jobs.jobs.flatMap((j) =>
      j.status === "active" && !j.dueHandled && j.due !== null && isJobOverdue(j, world.time)
        ? [{ kind: "job" as const, id: j.id, label: j.title, due: j.due }]
        : [],
    ),
  ];
  return events.sort((a, b) => a.due - b.due);
}

function elapsed(minutes: number): string {
  if (minutes < 60) return `${minutes} 分钟`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} 小时`;
  return `${Math.floor(minutes / 1440)} 天`;
}

/** 到期事实持续可查；只有实际发生并可感知的后果才进入当前镜头。 */
export function dueSection(world: WorldState, stage?: "narrate" | "extract"): string | undefined {
  const due = dueEvents(world);
  if (due.length === 0) return undefined;
  const header =
    stage === "extract"
      ? "这些约定已经到期。实际回应后期限写 deadline handle；委托有后续事实写 jobNote，确已了结才写 jobEnd。"
      : "这些约定已经到期。根据人物日程、通信条件和已发生的事推进后果；玩家可以继续当前行动，不因期限强制让人打电话或找上门，也不把离场信息直接告知玩家。";
  return [
    header,
    ...due.map(
      (e) =>
        `- ${e.kind === "job" ? "委托" : "期限"} ${e.label}［${e.id}］：${formatGameTime(e.due)} 到期，已经过了 ${elapsed(world.time - e.due)}`,
    ),
  ].join("\n");
}

const JOB_MENTION_WORDS = /委托|派单|接单|单子|活儿|中间人|干活|赚外快|尾款|定金|雇主|赏金/;

/** 给叙事模型的情境节：【委托】跟在【人物】后面，【到期事件】跟在【近期后果】后面 */
export const jobsSections: readonly SystemSection[] = [
  {
    order: 20,
    title: "委托",
    stages: ["narrate"],
    render: ({ world, data, input, npcMentionText }) => {
      const npcs = NpcStateSchema.parse(stateOf(world, "npc")).npcs;
      const clock = WorldClockStateSchema.parse(stateOf(world, "world"));
      const jobs = JobsStateSchema.parse(stateOf(world, "jobs"));
      const text = npcMentionText ?? input.text;
      const relevantFixers = new Set<string>();
      for (const fixer of Object.values(jobs.fixers)) {
        const card = npcs[fixer.id];
        if (
          (card && (onStage(card, clock) || card.following)) ||
          text.includes(fixer.name) ||
          text.includes(fixer.id) ||
          (card?.alias && text.includes(card.alias))
        ) {
          relevantFixers.add(fixer.id);
        }
      }
      const temperaments = Array.isArray(data?.fixerTemperaments)
        ? (data.fixerTemperaments as readonly {
            readonly id: string;
            readonly preferredStyle: string;
            readonly taboo: string;
          }[])
        : undefined;
      return jobsSection(
        jobs,
        world.time,
        (id) => {
          const card = npcs[id];
          return card ? relationBrief(card) : "一般交道";
        },
        // 派单人所属势力的态度（用户 2026-10-31 选的「势力进机制」）：和派单时一样算
        (id) => factionSide(npcs[id]?.faction, data ?? {}, stateOf(world, "factions")),
        temperaments,
        { relevantFixers, mentionsJobs: JOB_MENTION_WORDS.test(text) },
      );
    },
  },
  {
    order: 70,
    title: "到期事件",
    render: ({ world, stage }) => dueSection(world, stage),
  },
];
