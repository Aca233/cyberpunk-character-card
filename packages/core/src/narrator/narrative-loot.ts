import type { Rng } from "../kernel/ports";
import { loot } from "../systems/combat/apply";
import { applyItem, itemCatalog, withWorldObjects } from "../systems/inventory/apply";
import { ItemCommandSchema } from "../systems/inventory/schema";
import type { ItemFlow } from "./extract-wire";
import { NarrativeChangeConflictError, type NarrativeDraft } from "./narrative-draft";

/** 核销来源与发放物品在同一个草稿内执行。不能只把型号写进背包，丢失持有人或改装状态。 */
export function applyNarrativeLoot(d: NarrativeDraft, flows: readonly ItemFlow[], rng: Rng) {
  for (const flow of flows) {
    if (!flow.lootFrom || flow.lootFrom === "other") continue;
    if (flow.shop || flow.receipt || flow.delta <= 0 || !Number.isSafeInteger(flow.delta))
      throw new NarrativeChangeConflictError("战利品来源只能用于本轮实际取得的非商店物品");
    if (d.current("health").condition !== "up")
      throw new NarrativeChangeConflictError("当前伤势过重，无法自行搜刮战利品");
    const item = d.resolve("item", flow.id);
    if (d.lootQuantities.has(item))
      throw new NarrativeChangeConflictError(`战利品 ${item} 重复登记`);
    const target = d.resolve("foe", flow.lootFrom);
    const inv = d.edit("inventory");
    const people = d.edit("npc");
    const world = d.current("world");
    const sources: Record<string, unknown> = { inventory: inv, npc: people, world };
    for (let i = 0; i < flow.delta; i++) {
      const result = loot(
        d.edit("combat"),
        { type: "combat", action: "loot", target, item },
        {
          data: d.data,
          now: d.time,
          rng,
          facts: {},
          read: <T>(key: string) => sources[key] as T,
        },
      );
      if (!result.ok) throw new NarrativeChangeConflictError(result.reason);
      const gain = ItemCommandSchema.parse(result.emit?.find((row) => row.type === "item"));
      const previous = new Set(Object.keys(inv.objects));
      const grant = applyItem(
        inv,
        gain,
        itemCatalog(withWorldObjects(d.data, inv.objects)),
        d.time,
        world.location,
        people.npcs,
        { autoQuick: false },
      );
      if (!grant.ok) throw new NarrativeChangeConflictError(grant.reason);
      for (const row of [...(result.emit ?? []), ...(grant.emit ?? [])]) {
        if (row.type !== "npcGear" || typeof row.id !== "string") continue;
        const body = people.npcs[row.id]?.body;
        if (body) body.gear = body.gear.filter((id) => id !== item);
      }
      for (const [id, obj] of Object.entries(inv.objects)) {
        if (
          !previous.has(id) &&
          (obj.baseId === item || obj.weaponState?.baseId === item) &&
          id !== item &&
          obj.holder === "player"
        )
          d.lootInstances.set(id, item);
      }
    }
    d.lootQuantities.set(item, flow.delta);
  }
}
