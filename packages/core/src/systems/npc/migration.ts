import { z } from "zod";
import type { WorldState } from "../../kernel/world";
import { NpcSchema, NpcStateSchema, NpcTieSchema } from "./schema";

const CurrentNpcStateSchema = NpcStateSchema.extend({
  npcs: z.record(z.string(), NpcSchema.extend({ ties: z.array(NpcTieSchema.strict()) }).strict()),
}).strict();
const LegacyNpcTieSchema = NpcTieSchema.omit({ playerKnown: true }).strict();
const LegacyNpcStateSchema = NpcStateSchema.extend({
  npcs: z.record(z.string(), NpcSchema.extend({ ties: z.array(LegacyNpcTieSchema) }).strict()),
}).strict();

/** 嵌套普通对象会被 Zod 剥离未知字段；转换前逐字段确认原始数据不会丢失或被改写。 */
function assertPreservedInput(raw: unknown, parsed: unknown, path = "npc"): void {
  if (Object.is(raw, parsed)) return;
  if (
    typeof raw !== "object" ||
    raw === null ||
    typeof parsed !== "object" ||
    parsed === null ||
    Array.isArray(raw) !== Array.isArray(parsed) ||
    (Array.isArray(raw) && raw.length !== (parsed as unknown[]).length)
  ) {
    throw new Error(`人物关系存档转换失败：${path} 无法原样保留，请保留原始存档`);
  }
  for (const key of Object.keys(raw)) {
    const field = `${path}.${key}`;
    if (!Object.hasOwn(parsed, key)) {
      throw new Error(`人物关系存档转换失败：${field} 是未知字段，请保留原始存档`);
    }
    assertPreservedInput(Reflect.get(raw, key), Reflect.get(parsed, key), field);
  }
}

/** 仅供一次性全历史转换：冻结旧投影在此历史时刻每个方向的实际可见性。 */
export function migrateNpcTieKnowledge(world: WorldState): WorldState {
  const current = CurrentNpcStateSchema.safeParse(world.slices.npc);
  if (current.success) {
    assertPreservedInput(world.slices.npc, current.data);
    return world;
  }
  const legacy = LegacyNpcStateSchema.safeParse(world.slices.npc);
  if (!legacy.success)
    throw new Error("人物关系存档转换失败：关系知情字段缺失或结构损坏，请保留原始存档");
  assertPreservedInput(world.slices.npc, legacy.data);
  const { npcs } = legacy.data;
  return {
    ...world,
    slices: {
      ...world.slices,
      npc: {
        ...legacy.data,
        npcs: Object.fromEntries(
          Object.entries(npcs).map(([id, npc]) => [
            id,
            {
              ...npc,
              ties: npc.ties.map((tie) => ({
                ...tie,
                playerKnown: npc.met && tie.open && npcs[tie.id]?.met === true,
              })),
            },
          ]),
        ),
      },
    },
  };
}

/** 旧日志从零重放前恢复旧关系路径；正常读档与结算不调用此函数。 */
export function legacyNpcTieKnowledgeInitial(world: WorldState): WorldState {
  const state = CurrentNpcStateSchema.parse(world.slices.npc);
  assertPreservedInput(world.slices.npc, state);
  return {
    ...world,
    slices: {
      ...world.slices,
      npc: {
        ...state,
        npcs: Object.fromEntries(
          Object.entries(state.npcs).map(([id, npc]) => [
            id,
            {
              ...npc,
              ties: npc.ties.map(({ playerKnown: _playerKnown, ...tie }) => tie),
            },
          ]),
        ),
      },
    },
  };
}
