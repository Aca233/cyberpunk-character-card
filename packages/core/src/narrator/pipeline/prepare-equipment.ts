import { stateOf } from "../../domains";
import type { WorldState } from "../../kernel/world";
import { cyberwareCatalog } from "../../systems/cyberware";
import { InventoryStateSchema, itemCatalog } from "../../systems/inventory";
import { NPC_UNDECIDED_PREFIX, NpcStateSchema, onStage } from "../../systems/npc";
import { WorldClockStateSchema } from "../../systems/world";

const NEW_NPC_ROLE_HINT =
  /陌生人|兜帽|摊主|店员|酒保|服务员|保安|守卫|门卫|混混|打手|掮客|线人|接头人|雇主|警员|巡警|黑客|义体医生|技师|司机|前台|接待/;

/** 完整物名里的职业词不是人物指代；只供人物检测使用，不遮掉其他领域的真实装备事实。 */
export function npcReferentText(
  world: WorldState,
  text: string,
  data: Readonly<Record<string, unknown>> = {},
): string {
  const inventory = InventoryStateSchema.safeParse(stateOf(world, "inventory"));
  const names = [
    ...itemCatalog(data).values(),
    ...cyberwareCatalog(data).values(),
    ...(inventory.success
      ? Object.values(inventory.data.objects).map((object) => object.definition)
      : []),
  ]
    .map((definition) => definition.name)
    .filter((name) => {
      const role = NEW_NPC_ROLE_HINT.exec(name);
      return role !== null && role[0] !== name;
    })
    .sort((a, b) => b.length - a.length);
  let result = text;
  for (const name of new Set(names)) result = result.split(name).join("物件");
  return result;
}

export function hasUndecidedOnStage(world: WorldState, mentionText?: string): boolean {
  const clock = WorldClockStateSchema.parse(stateOf(world, "world"));
  const stage = { location: clock.location, sceneStartedAt: clock.sceneStartedAt };
  const undecided = Object.values(NpcStateSchema.parse(stateOf(world, "npc")).npcs).filter(
    (npc) => npc.alive && onStage(npc, stage) && npc.role.startsWith(NPC_UNDECIDED_PREFIX),
  );
  if (undecided.length === 0) return false;
  if (mentionText === undefined) return true;
  const onStageAll = Object.values(NpcStateSchema.parse(stateOf(world, "npc")).npcs).filter(
    (npc) => npc.alive && onStage(npc, stage),
  );
  if (onStageAll.length === undecided.length) return true;
  return undecided.some(
    (npc) =>
      mentionText.includes(npc.name) ||
      (npc.alias !== undefined && npc.alias !== "" && mentionText.includes(npc.alias)),
  );
}

/** 抽取阶段是否需要附带新人物装备选型参考：判断预判新人物、存在未定型旧识，或正文疑似出现未登记角色 */
export function narrativeNeedsNpcEquipment(
  world: WorldState,
  newNpcLikely: boolean,
  narrative: string,
  data?: Readonly<Record<string, unknown>>,
): boolean {
  if (newNpcLikely || hasUndecidedOnStage(world)) return true;
  const referents = npcReferentText(world, narrative, data);
  if (
    NEW_NPC_ROLE_HINT.test(referents) ||
    /物件的?(?:男人|女人|男子|女子|少年|少女|老者|青年|家伙|主人|人)/u.test(referents)
  )
    return true;
  const clock = WorldClockStateSchema.parse(stateOf(world, "world"));
  const stage = { location: clock.location, sceneStartedAt: clock.sceneStartedAt };
  const anyoneOnStage = Object.values(NpcStateSchema.parse(stateOf(world, "npc")).npcs).some(
    (npc) => npc.alive && onStage(npc, stage),
  );
  return !anyoneOnStage && /[“「]/.test(narrative);
}
