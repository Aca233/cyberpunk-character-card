import { stateOf } from "../../domains";
import type { WorldState } from "../../kernel/world";
import { cyberwareCatalog } from "../../systems/cyberware";
import { InventoryStateSchema, itemCatalog, withWorldObjects } from "../../systems/inventory";
import { equipmentMentions } from "../equipment-names";

/** 索引与详情都合入世界里实际登记的独立物件，交给 NPC 后也保留同一身份。 */
export function extractCatalogData(
  world: WorldState,
  data: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  return withWorldObjects(
    data.items ? data : { ...data, items: [] },
    InventoryStateSchema.parse(stateOf(world, "inventory")).objects,
  );
}

/** 玩家点名（含型号、口语别名）时从完整目录找回原名，不受静态抽样或窗口降档影响。 */
export function equipmentMentionGuide(
  world: WorldState,
  data: Readonly<Record<string, unknown>>,
  text: string,
  includeIds = false,
): string | undefined {
  const merged = extractCatalogData(world, data);
  const matches = equipmentMentions(
    text,
    itemCatalog(merged).values(),
    cyberwareCatalog(data).values(),
  );
  if (!matches.length) return undefined;
  const labels = matches.map(({ id, name }) => (includeIds ? `${id}=${name}` : name));
  return `【本轮物品与义体核名】${[...new Set(labels)].slice(0, 12).join("、")}。仅供核名，泛称不确定型号；以实际持有、已装或现货为准。`;
}
