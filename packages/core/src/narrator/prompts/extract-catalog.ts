import { itemCatalog } from "../../systems/inventory";
import type { ExtractSelection } from "../extract-wire";
import { extractStaticWorldCatalog } from "./world-catalog";

type RawData = Readonly<Record<string, unknown>>;

/** 只缓存静态表的投影。点名实体、存档物件、库存和在场人物始终由 auxiliaryContext 单独提供。 */
const catalogs = new WeakMap<RawData, Map<string, string>>();

export function extractReferenceCatalog(
  data: RawData | undefined,
  fields: ExtractSelection,
  text: string,
  compact: boolean,
): string | undefined {
  if (!data) return;
  const selected = new Set<string>();
  const add = (...keys: string[]) => {
    for (const key of keys) selected.add(key);
  };
  const society = fields.society;
  const net = fields.netspace;
  const cards = fields.people === true;
  if (cards) add("npcs", "everydayPeople");
  if (cards || society === true || society?.includes("factions")) add("factions");
  if (society === true || society?.includes("vehicles")) add("vehicles");
  if (net === true || net?.includes("hacking")) add("quickhacks");
  if (net === true || net?.includes("braindance")) add("braindances");
  if (!compact && fields.world === true) add("locations");
  if (!compact && fields.body && /义体|义眼|植入|手术|诊所|改装/.test(text))
    add("cyberware", "ripperdocs");

  // 日常交易需要可直接复用的消耗品 id，但无需附送全城武器、服装和义体表。
  if ((fields.items === true || fields.items?.includes("consumptions")) && data.items !== undefined)
    add("consumable");
  if (
    !compact &&
    data.items !== undefined &&
    (fields.items || fields.people || fields.combat || fields.body)
  ) {
    if (cards || /换装|衣服|外套|夹克|头盔|护甲|穿上/.test(text)) add("clothing");
    if (fields.combat || /枪|刀|武器|手雷|弹药/.test(text)) add("weapon", "grenade");
    if (/枪匠|枪管|消音|配件|瞄准镜|弹匣/.test(text)) add("mod");
    if (fields.body) add("healing");
  }
  if (!selected.size) return;
  const key = [...selected].join(":");
  const cache = catalogs.get(data) ?? new Map<string, string>();
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  const subset: Record<string, unknown> = {};
  for (const name of selected) if (Object.hasOwn(data, name)) subset[name] = data[name];
  if (data.items !== undefined) {
    const items = [...itemCatalog(data).values()].filter((item) => selected.has(item.kind));
    if (items.length) subset.items = items;
  }
  const catalog = extractStaticWorldCatalog(subset) ?? "";
  if (cache.size >= 32) cache.delete(cache.keys().next().value as string);
  cache.set(key, catalog);
  catalogs.set(data, cache);
  return catalog;
}
