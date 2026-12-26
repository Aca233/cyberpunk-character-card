import { defineOperationModule } from "../../kernel/system";

import { memoryActions } from "../../systems/memory/actions";

import {
  applySceneSummary,
  applyWorkingMemory,
  editSceneSummary,
  logMemoryEdit,
} from "../../systems/memory/apply";

import {
  MemoryEditCommandSchema,
  type MemoryInternal,
  MemoryLogCommandSchema,
  MemorySceneCommandSchema,
  type MemoryState,
  MemoryWorkingCommandSchema,
} from "../../systems/memory/schema";

import { memoryView } from "../../systems/memory/view";

/**
 * 剧情记忆：本场提要、持久锚点、收场摘要，和记忆面板的修改记录；
 * 模型提议经过回合流程校验后登记，面板修改由玩家发出。
 */
export const memoryOperations = defineOperationModule<MemoryState, never, MemoryInternal>({
  id: "memory",
  queries: ["world"],
  commands: {},
  internal: {
    "memory.scene": MemorySceneCommandSchema,
    "memory.working": MemoryWorkingCommandSchema,
    "memory.edit": MemoryEditCommandSchema,
    "memory.log": MemoryLogCommandSchema,
  },
  apply(draft, command, ctx) {
    if (command.type === "memory.edit")
      return editSceneSummary(draft, command, ctx.now, ctx.facts.memorySourceThrough);
    if (command.type === "memory.log") return logMemoryEdit(draft, command, ctx.now);
    if (command.type === "memory.working") return applyWorkingMemory(draft, command, ctx.now);
    const at = ctx.facts.memorySceneAt;
    return applySceneSummary(
      draft,
      command,
      typeof at === "number" && Number.isSafeInteger(at) ? at : ctx.now,
    );
  },
  actions: memoryActions,
  view: { key: "memory", project: memoryView },
});
