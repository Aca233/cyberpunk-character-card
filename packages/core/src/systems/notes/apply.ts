import type { Draft } from "immer";
import type { ApplyOutcome } from "../../kernel/system";
import type { JobsState } from "../jobs";
import type { NpcState } from "../npc";
import {
  NOTE_TEXT_CHARS,
  NOTES_DONE_KEPT,
  NOTES_OPEN_KEPT,
  type NoteCommand,
  type NoteDone,
  type NotesState,
} from "./schema";

/** 没了结的超出上限时删最早改过的；了结的超出上限时删最早了结的 */
function trim(draft: Draft<NotesState>): void {
  const drop = (pick: (n: NotesState["notes"][number]) => number | null, kept: number) => {
    const list = draft.notes.filter((n) => pick(n) !== null);
    if (list.length <= kept) return;
    const gone = new Set(
      [...list]
        .sort((a, b) => (pick(a) ?? 0) - (pick(b) ?? 0))
        .slice(0, list.length - kept)
        .map((n) => n.id),
    );
    draft.notes = draft.notes.filter((n) => !gone.has(n.id));
  };
  drop((n) => (n.doneAt === null ? n.updatedAt : null), NOTES_OPEN_KEPT);
  drop((n) => n.doneAt, NOTES_DONE_KEPT);
}

/** 叙事模型记下或更新一条备忘；只有模型自己看得到，不出提示条 */
export function applyNote(
  draft: Draft<NotesState>,
  command: NoteCommand,
  now: number,
): ApplyOutcome {
  const old = draft.notes.find((n) => n.id === command.id);
  if (old && old.doneAt !== null) {
    return { ok: false, reason: `备忘 ${command.id} 已经了结了，新的打算换个 id` };
  }
  if (old) {
    if (old.title !== command.title || old.kind !== command.kind || old.text !== command.text) {
      old.title = command.title;
      old.kind = command.kind;
      old.text = command.text;
      old.updatedAt = now;
    }
    return { ok: true };
  }
  draft.notes.push({
    id: command.id,
    kind: command.kind,
    title: command.title,
    text: command.text,
    at: now,
    updatedAt: now,
    doneAt: null,
  });
  trim(draft);
  return { ok: true };
}

export function applyNoteDone(
  draft: Draft<NotesState>,
  command: NoteDone,
  now: number,
): ApplyOutcome {
  const note = draft.notes.find((n) => n.id === command.id);
  if (!note) return { ok: false, reason: `【备忘】里没有 ${command.id}` };
  if (note.doneAt !== null) return { ok: true };
  note.doneAt = now;
  note.how = command.how;
  trim(draft);
  return { ok: true };
}

/** 人物死亡时给引用到该人物的未了结备忘追加事实同步（保留长期线索，不误删） */
export function syncNotesOnNpcDeath(
  draft: Draft<NotesState>,
  npcState: NpcState,
  now: number,
): void {
  const dead = Object.values(npcState.npcs).filter((n) => !n.alive);
  if (dead.length === 0) return;
  for (const note of draft.notes) {
    if (note.doneAt !== null) continue;
    const hay = `${note.id} ${note.title} ${note.text}`;
    for (const person of dead) {
      const matched =
        (person.name.length >= 2 && hay.includes(person.name)) ||
        (person.id.length >= 3 && note.id.includes(person.id));
      if (!matched) continue;
      const tag = `[已身亡:${person.name}]`;
      if (note.text.includes(tag) || note.text.includes(`${person.name}已死`)) continue;
      note.text = `${note.text} ${tag}`.slice(0, NOTE_TEXT_CHARS);
      note.updatedAt = now;
    }
  }
}

/** 委托结案/失败/放弃时自动归档对应短期备忘（plan/hook），保留长期个人主线（arc）只做注记 */
export function syncNotesOnJobEnded(
  draft: Draft<NotesState>,
  jobsState: JobsState,
  now: number,
): void {
  const ended = jobsState.jobs.filter((j) => j.status !== "offered" && j.status !== "active");
  if (ended.length === 0) return;
  let changed = false;
  for (const note of draft.notes) {
    if (note.doneAt !== null) continue;
    const hay = `${note.id} ${note.title} ${note.text}`;
    const hit = ended.find(
      (j) =>
        (j.id.length >= 3 && (note.id === j.id || note.id.includes(j.id))) ||
        (j.title.length >= 3 && hay.includes(j.title)),
    );
    if (!hit) continue;
    if (note.kind === "arc") {
      const tag = `[委托已终结:${hit.title}]`;
      if (!note.text.includes(tag)) {
        note.text = `${note.text} ${tag}`.slice(0, NOTE_TEXT_CHARS);
        note.updatedAt = now;
      }
    } else {
      note.doneAt = now;
      note.how = `委托「${hit.title}」已结束，自动归档`.slice(0, 60);
      note.updatedAt = now;
      changed = true;
    }
  }
  if (changed) trim(draft);
}
