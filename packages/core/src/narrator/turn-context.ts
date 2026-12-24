import { stateOf } from "../domains";
import { type LogRecord, storyTimeline } from "../kernel/turnlog";
import type { WorldState } from "../kernel/world";
import type { TurnInput } from "../schemas/turn";
import { CharacterStateSchema } from "../systems/character/schema";
import { memoryRecords } from "../systems/memory/records";
import { MemoryStateSchema } from "../systems/memory/schema";
import { NpcStateSchema, onStage } from "../systems/npc";
import { PhoneStateSchema } from "../systems/phone/schema";
import { WorldClockStateSchema } from "../systems/world/schema";
import { pendingUiActions } from "../ui-actions";
import { memoryPeople } from "./memory-people";
import { anchorIdOf, sceneMemoryContext, unresolvedMemoryAnchor } from "./scene-memory";
import type { Memory } from "./stages";

/** 断点只保存引用键。引用内容始终取自同一基线的领域状态和有效日志。 */
export interface TurnReferences {
  readonly actions: readonly number[];
  readonly anchors: readonly string[];
  readonly npcs: readonly string[];
  readonly replyTo?: number | undefined;
}

export function turnContext(
  world: WorldState,
  records: readonly LogRecord[],
  input: TurnInput,
  frozen?: TurnReferences,
) {
  const timeline = storyTimeline(records);
  const flashback = CharacterStateSchema.parse(stateOf(world, "character")).flashback;
  const active = input.mode !== "ooc" && !flashback;
  const actions = active ? pendingUiActions(records) : [];
  const reply =
    input.replyTo === undefined
      ? undefined
      : PhoneStateSchema.parse(stateOf(world, "phone")).messages.find(
          (m) => m.id === input.replyTo,
        );
  const roster = NpcStateSchema.parse(stateOf(world, "npc")).npcs;
  const clock = WorldClockStateSchema.parse(stateOf(world, "world"));
  const npcs = Object.values(roster);
  const { named: mentioned, ambiguous } = memoryPeople(npcs)(input.text);
  // 回复由消息 ID 决定对方，Planner 和最近台词都不能把收件人扩大为其他同名者。
  const bondAudience = reply
    ? new Set([reply.from])
    : ambiguous || mentioned.size
      ? mentioned
      : undefined;
  if (reply) mentioned.add(reply.from);
  const scene = sceneMemoryContext(world, input.text);
  const memory = MemoryStateSchema.parse(stateOf(world, "memory"));
  const anchors = new Set(frozen?.anchors ?? scene?.visibleAnchorIds);
  const referenced =
    frozen?.npcs ??
    npcs.filter((npc) => mentioned.has(npc.id) || onStage(npc, clock)).map((npc) => npc.id);
  const references = (selected: readonly Memory[]): TurnReferences => {
    const ids = new Set(anchors);
    for (const entry of selected) {
      const id = anchorIdOf(entry);
      if (id && memory.anchors[id]) ids.add(id);
    }
    return {
      actions: actions.map((action) => action.seq),
      anchors: [...ids],
      npcs: referenced,
      replyTo: input.replyTo,
    };
  };
  const questions = timeline.questions
    .filter((turn) => {
      const correction =
        turn.scene === undefined ? undefined : memory.corrections[String(turn.scene)];
      return turn.seq > timeline.lastReality && (!correction || turn.seq > correction.through);
    })
    .slice(-2);
  return {
    promptRecords: memoryRecords(world, records),
    scene,
    actions,
    reply,
    mentioned,
    bondAudience,
    referenced,
    references,
    timeline,
    questions,
    flashback,
    requiredAnchors: (selected: readonly Memory[]) =>
      new Set(
        references(selected).anchors.filter((id) => {
          const anchor = memory.anchors[id];
          return anchor && unresolvedMemoryAnchor(anchor);
        }),
      ),
  };
}

export type TurnContext = ReturnType<typeof turnContext>;

/** 在发起恢复请求前核对引用集合。相同长度日志也可能已经改写或撤回。 */
export function sameReferences(saved: TurnReferences, current: TurnReferences): boolean {
  return (
    saved.replyTo === current.replyTo &&
    (["actions", "npcs", "anchors"] as const).every((key) => {
      const ids = new Set<string | number>(current[key]);
      return saved[key].length === ids.size && saved[key].every((id) => ids.delete(id));
    })
  );
}
