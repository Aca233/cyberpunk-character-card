import { stateOf } from "../../domains";
import type { WorldState } from "../../kernel/world";
import { cyberwareCatalog } from "../../systems/cyberware";
import { InventoryStateSchema, itemCatalog } from "../../systems/inventory";
import { NPC_UNDECIDED_PREFIX, type Npc, NpcStateSchema, onStage } from "../../systems/npc";
import { WorldClockStateSchema } from "../../systems/world";

const NPC_ROLE_MENTION =
  /摊主|店员|酒保|服务员|保安|守卫|门卫|混混|打手|掮客|线人|接头人|雇主|警员|巡警|黑客|医生|技师|司机|前台|接待/gu;

/** 职业称呼只有唯一对应既有在场人物时才不提示建卡；陌生与新增身份另行保守放行。 */
export function hasUnresolvedNpcRole(text: string, present: readonly Npc[]): boolean {
  return [...new Set(text.match(NPC_ROLE_MENTION) ?? [])].some((role) => {
    const titles = role === "酒保" ? ["酒保", "调酒师"] : [role];
    return (
      present.filter((npc) =>
        [npc.role, npc.name, npc.alias].some((identity) =>
          titles.some((title) => identity?.includes(title)),
        ),
      ).length !== 1
    );
  });
}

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
      const role = name.match(NPC_ROLE_MENTION);
      return role !== null && role[0] !== name;
    })
    .sort((a, b) => b.length - a.length);
  let result = text;
  for (const name of new Set(names)) result = result.split(name).join("物件");
  return result;
}

function presentNpcs(world: WorldState) {
  const clock = WorldClockStateSchema.parse(stateOf(world, "world"));
  return Object.values(NpcStateSchema.parse(stateOf(world, "npc")).npcs).filter((npc) =>
    onStage(npc, clock),
  );
}

export function hasUndecidedOnStage(world: WorldState, mentionText?: string): boolean {
  const present = presentNpcs(world);
  const undecided = present.filter(
    (npc) =>
      !npc.canon &&
      (npc.role.startsWith(NPC_UNDECIDED_PREFIX) ||
        npc.look.startsWith(NPC_UNDECIDED_PREFIX) ||
        npc.voice.startsWith(NPC_UNDECIDED_PREFIX)),
  );
  if (!undecided.length) return false;
  if (mentionText === undefined || present.length === undecided.length) return true;
  return undecided.some(
    (npc) => mentionText.includes(npc.name) || (npc.alias && mentionText.includes(npc.alias)),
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
    hasUnresolvedNpcRole(referents, presentNpcs(world)) ||
    /物件的?(?:男人|女人|男子|女子|少年|少女|老者|青年|家伙|主人|人)/u.test(referents)
  )
    return true;
  return /陌生|兜帽|新面孔|一个男人|一个女人|一名男人|一名女人|自我介绍|新来的/.test(referents);
}
