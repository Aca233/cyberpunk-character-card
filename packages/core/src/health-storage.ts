import { z } from "zod";
import type { WorldState } from "./kernel/world";
import { DamageTierSchema } from "./shared/physical";
import { CombatStateSchema } from "./systems/combat";
import {
  BodyPartSchema,
  CombatInjurySourceSchema,
  HealthStateSchema,
  type Injury,
  InjurySchema,
  ScarSchema,
} from "./systems/health";

/** 只在一次性存档转换中解释旧路径；运行中的系统仅接受最新伤势结构。 */
const LegacyWoundSchema = CombatInjurySourceSchema.extend({
  id: z.string().min(1),
  part: BodyPartSchema,
  tier: DamageTierSchema,
  at: z.number().int(),
  healsAt: z.number().int().nullable(),
  treated: z.boolean(),
}).strict();
const LegacyHealthSchema = HealthStateSchema.omit({ scars: true })
  .extend({ injuries: z.array(InjurySchema.omit({ combatSource: true }).strict()).default([]) })
  .strict();
const LegacyCombatSchema = CombatStateSchema.extend({
  wounds: z.array(LegacyWoundSchema).default([]),
  scars: z
    .array(ScarSchema.extend({ district: z.string().nullable().default(null) }).strict())
    .default([]),
}).strict();

/** Nested `z.object` schemas strip unknown keys unless each level is strict. */
function assertPreservedInput(raw: unknown, parsed: unknown, path: string): void {
  if (Object.is(raw, parsed)) return;
  if (
    typeof raw !== "object" ||
    raw === null ||
    typeof parsed !== "object" ||
    parsed === null ||
    Array.isArray(raw) !== Array.isArray(parsed) ||
    (Array.isArray(raw) && raw.length !== (parsed as unknown[]).length)
  ) {
    throw new Error(`伤势存档转换失败：${path} 无法原样保留，请保留原始存档`);
  }
  if (Array.isArray(raw)) {
    const parsedArray = parsed as unknown[];
    for (const [index, value] of raw.entries()) {
      assertPreservedInput(value, parsedArray[index], `${path}[${index}]`);
    }
    return;
  }
  const target = parsed as Record<string, unknown>;
  for (const [key, value] of Object.entries(raw)) {
    if (!Object.hasOwn(target, key)) {
      throw new Error(`伤势存档转换失败：${path}.${key} 是未知字段，请保留原始存档`);
    }
    assertPreservedInput(value, target[key], `${path}.${key}`);
  }
}

function uniqueIds(entries: readonly { id: string }[], label: string): void {
  const ids = new Set<string>();
  for (const entry of entries) {
    if (ids.has(entry.id)) throw new Error(`伤势存档转换失败：${label}存在重复编号 ${entry.id}`);
    ids.add(entry.id);
  }
}

/**
 * 将完整旧世界投影为唯一健康档案。已有健康记录决定生理状态；旧战斗记录只补来源。
 * 孤立战斗档案仍承载真实伤口，按原快照补齐健康记录，交给正常恢复流程处理。
 * 调用方须逐条重放旧日志并转换 before/after，不能只对最新快照调用本函数。
 */
export function migrateHealthStorage(world: WorldState): WorldState {
  const healthResult = LegacyHealthSchema.safeParse(world.slices.health);
  const combatResult = LegacyCombatSchema.safeParse(world.slices.combat);
  if (!healthResult.success || !combatResult.success)
    throw new Error("伤势存档转换失败：旧健康或战斗档案结构损坏，请保留原始存档");
  assertPreservedInput(world.slices.health, healthResult.data, "health");
  assertPreservedInput(world.slices.combat, combatResult.data, "combat");
  const health = healthResult.data;
  const combat = combatResult.data;
  uniqueIds(health.injuries, "健康档案");
  uniqueIds(combat.wounds, "战斗伤口");
  const injuries: Injury[] = health.injuries.map((injury) => ({ ...injury }));
  const byId = new Map(injuries.map((injury) => [injury.id, injury]));
  for (const wound of combat.wounds) {
    const combatSource = {
      by: wound.by,
      gang: wound.gang,
      weapon: wound.weapon,
      district: wound.district,
    };
    const injury = byId.get(wound.id);
    if (injury) {
      injury.part ??= wound.part;
      injury.source = "combat";
      injury.combatSource = combatSource;
    } else {
      const from = wound.gang ? `${wound.gang}的${wound.by}` : wound.by;
      injuries.push({
        id: wound.id,
        part: wound.part,
        tier: wound.tier,
        cause: `${from}的${wound.weapon}`,
        at: wound.at,
        healsAt: wound.healsAt,
        treated: wound.treated,
        source: "combat",
        origin: null,
        combatSource,
      });
    }
  }
  const {
    wounds: _wounds,
    scars: _scars,
    ...combatState
  } = world.slices.combat as Record<string, unknown>;
  return {
    ...world,
    slices: {
      ...world.slices,
      health: HealthStateSchema.parse({ ...health, injuries, scars: combat.scars }),
      combat: combatState,
    },
  };
}

/** 仅为从 meta 建立的全新初态恢复旧补丁父路径，不是运行期旧版兼容分支。 */
export function legacyHealthStorageInitial(world: WorldState): WorldState {
  const health = HealthStateSchema.parse(world.slices.health);
  const combat = CombatStateSchema.strict().parse(world.slices.combat);
  if (health.scars.length || health.injuries.some((injury) => injury.combatSource !== undefined))
    throw new Error("伤势存档转换失败：旧日志初态不能包含迁移后的伤口或疤痕");
  const { scars: _scars, ...legacyHealth } = health;
  return {
    ...world,
    slices: {
      ...world.slices,
      health: legacyHealth,
      combat: { ...combat, wounds: [], scars: [] },
    },
  };
}
