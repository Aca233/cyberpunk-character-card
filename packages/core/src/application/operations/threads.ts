import { defineOperationModule } from "../../kernel/system";

import { applyThreads, cleanupDeadThreads, tickThreads } from "../../systems/threads/apply";

import { threadsFeed } from "../../systems/threads/feed";

import { threadRules, threadSections } from "../../systems/threads/prompt";

import {
  ThreadCloseSchema,
  ThreadCommandSchema,
  ThreadDeferSchema,
  ThreadOpenSchema,
  ThreadRemindSchema,
  ThreadStepCommandSchema,
  type ThreadsCommand,
  type ThreadsInternal,
  type ThreadsState,
  ThreadToldSchema,
} from "../../systems/threads/schema";

import { threadsView } from "../../systems/threads/view";

/**
 * 城里在发酵的事（统一城中局势账本）：
 * 城中突发与余波（civic）、势力打算、宿敌报复、人物心事并成一张调度单；共享事实仅保存在 city。
 */
export const threadsOperations = defineOperationModule<
  ThreadsState,
  ThreadsCommand,
  ThreadsInternal
>({
  id: "threads",
  queries: ["world", "npc", "nemesis", "factions", "arcs", "city"],
  commands: {
    thread: ThreadCommandSchema,
    threadTold: ThreadToldSchema,
  },
  internal: {
    "thread.open": ThreadOpenSchema,
    "thread.step": ThreadStepCommandSchema,
    "thread.defer": ThreadDeferSchema,
    "thread.close": ThreadCloseSchema,
    "thread.remind": ThreadRemindSchema,
  },
  apply: (draft, command, ctx) => applyThreads(draft, command, ctx),
  on: {
    "npc.died": (draft, ctx) => cleanupDeadThreads(draft, ctx),
  },
  tick: (draft, _span, ctx) => tickThreads(draft, ctx),
  rules: [threadRules],
  sections: threadSections,
  view: { key: "threads", project: threadsView },
  feed: threadsFeed,
});
