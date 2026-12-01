import { stateOf } from "../../domains";
import { defineOperationModule } from "../../kernel/system";
import type { JobsState } from "../../systems/jobs";
import {
  applyNote,
  applyNoteDone,
  syncNotesOnJobEnded,
  syncNotesOnNpcDeath,
} from "../../systems/notes/apply";
import { notesRules, notesSection } from "../../systems/notes/prompt";
import {
  type NoteCommand,
  NoteCommandSchema,
  type NoteDone,
  NoteDoneSchema,
  type NotesState,
  NotesStateSchema,
} from "../../systems/notes/schema";
import type { NpcState } from "../../systems/npc";

/** 叙事模型自己的备忘：打算、个人主线、钩子；只进提示词，玩家看不到 */
export const notesOperations = defineOperationModule<NotesState, NoteCommand | NoteDone>({
  id: "notes",
  queries: ["npc", "jobs"],
  commands: {
    note: NoteCommandSchema,
    noteDone: NoteDoneSchema,
  },
  apply(draft, command, ctx) {
    if (command.type === "noteDone") return applyNoteDone(draft, command, ctx.now);
    return applyNote(draft, command, ctx.now);
  },
  on: {
    "npc.died": (draft, ctx) => {
      syncNotesOnNpcDeath(draft, ctx.read<NpcState>("npc"), ctx.now);
    },
    "job.ended": (draft, ctx) => {
      syncNotesOnJobEnded(draft, ctx.read<JobsState>("jobs"), ctx.now);
    },
  },
  rules: [notesRules],
  sections: [
    {
      order: 30,
      title: "备忘",
      stages: ["narrate", "extract"],
      render: ({ world }) => notesSection(NotesStateSchema.parse(stateOf(world, "notes") ?? {})),
    },
  ],
});
