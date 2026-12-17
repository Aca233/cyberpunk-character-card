import { stateOf } from "../../domains";
import type { WorldState } from "../../kernel/world";
import { InventoryStateSchema, withWorldObjects } from "../../systems/inventory";

/** 索引与详情都合入世界里实际登记的独立物件，交给 NPC 后也保留同一身份。 */
export function extractCatalogData(
  world: WorldState,
  data: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  return withWorldObjects(data, InventoryStateSchema.parse(stateOf(world, "inventory")).objects);
}
