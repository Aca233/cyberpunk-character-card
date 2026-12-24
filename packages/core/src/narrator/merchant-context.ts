import type { PlayerView } from "../game";
import {
  canAttachMod,
  type ItemDef,
  MOD_SLOT_LABELS,
  type ModSlot,
  WEAPON_CATEGORY_LABELS,
  type WeaponCategory,
  type WeaponType,
} from "../systems/inventory/schema";

type ShopItem = PlayerView["shops"][number]["shelf"][number];
type WeaponTarget = Pick<ItemDef, "id" | "name" | "kind" | "category" | "weaponType" | "modSlots">;
interface ModDemand {
  readonly silencer?: true;
  readonly slot?: ModSlot;
}

function modDemand(text: string): readonly ModDemand[] | undefined {
  const demands: ModDemand[] = [];
  if (/消音|消声|枪口抑制器|静音配件|静音枪口/.test(text))
    demands.push({ silencer: true, slot: "muzzle" });
  if (/瞄准镜|瞄具|倍镜|光学镜/.test(text)) demands.push({ slot: "scope" });
  if (/枪口(?:配件|装置|改装)/.test(text)) demands.push({ slot: "muzzle" });
  if (/武器插件|枪械插件|枪械模组|武器模组|改装插件/.test(text)) demands.push({ slot: "plugin" });
  if (demands.length > 0) return demands;
  if (/改装件|改装配件|枪械配件|武器配件|装(?:上|个|点)?配件/.test(text)) return [{}];
  return undefined;
}

const WEAPON_DEMANDS: readonly [RegExp, WeaponCategory][] = [
  [/左轮/, "revolver"],
  [/手枪/, "pistol"],
  [/冲锋枪/, "smg"],
  [/突击步枪/, "assaultRifle"],
  [/霰弹枪|散弹枪/, "shotgun"],
  [/精准步枪|精确步枪/, "precisionRifle"],
  [/狙击枪|狙击步枪/, "sniperRifle"],
  [/轻机枪/, "lmg"],
];

const WEAPON_TYPE_DEMANDS: readonly [RegExp, WeaponType][] = [
  [
    /(?:威能|动能)(?:手枪|左轮|冲锋枪|突击步枪|精准步枪|狙击(?:步)?枪|霰弹枪|轻机枪|枪|武器)/,
    "power",
  ],
  [
    /(?:技术|电磁)(?:手枪|左轮|冲锋枪|突击步枪|精准步枪|狙击(?:步)?枪|霰弹枪|轻机枪|枪|武器)/,
    "tech",
  ],
  [/智能(?:手枪|左轮|冲锋枪|突击步枪|精准步枪|狙击(?:步)?枪|霰弹枪|轻机枪|枪|武器)/, "smart"],
];

/** 问货、问价、点单但没点名型号时，列出店里现货供正文挑选，免得现编商品和价格。 */
const BROWSING =
  /买|卖|货|价|多少钱|看看|有什么|有啥|推荐|来(?:一|两|几)?(?:杯|瓶|份|盒|包|件|把)|点(?:一|两|几)?(?:杯|瓶|份)|喝点|吃点/;
/** 每家店按枪种列出的现货、泛问时列出的现货上限 */
const CATEGORY_LISTED = 10;
const BROWSE_LISTED = 16;

/** 只扩展当前商店的真实现货；适配复用安装校验，不从商品文案猜能力。 */
function demandedMod(
  item: ShopItem,
  demand: NonNullable<ReturnType<typeof modDemand>>,
  targets: readonly WeaponTarget[],
  categories: readonly WeaponCategory[],
  weaponTypes: readonly WeaponType[],
): boolean {
  if (item.kind !== "mod" || item.left <= 0) return false;
  if (
    !demand.some(
      (request) =>
        (request.slot === undefined || item.modSlot === request.slot) &&
        (!request.silencer || item.silencer),
    )
  )
    return false;
  const mod = {
    id: item.id,
    name: item.name,
    kind: item.kind,
    modSlot: item.modSlot ?? undefined,
    modFits: item.modFits,
    modTypes: item.modTypes ?? undefined,
  };
  if (targets.length > 0)
    return targets.some((target) => canAttachMod(target, mod, undefined, { ignoreLock: true }).ok);
  // 只给出枪种/体系时检查是否存在适配组合，不把该组合当成玩家持有的实物。
  const requestedCategories = categories.length > 0 ? categories : item.modFits;
  const requestedTypes: readonly WeaponType[] =
    weaponTypes.length > 0 ? weaponTypes : (item.modTypes ?? ["power", "tech", "smart"]);
  return requestedCategories.some((category) =>
    requestedTypes.some(
      (weaponType) =>
        canAttachMod(
          {
            id: category,
            name: WEAPON_CATEGORY_LABELS[category],
            kind: "weapon",
            category,
            weaponType,
          },
          mod,
        ).ok,
    ),
  );
}

/** 字面提及与用途需求共用实际面板报价，不把整城目录塞进正文。 */
export function merchantContext(
  view: Pick<PlayerView, "inventory" | "names" | "ripperdoc" | "shops">,
  input: string,
): string | undefined {
  const text = input.normalize("NFKC").toLowerCase();
  const mentioned = (id: string, name: string) =>
    [id, name, ...name.split(/[\s·()（）-]+/)].some(
      (word) => word.length >= 2 && text.includes(word.toLowerCase()),
    );
  const namedShops = view.shops.filter(
    (shop) => mentioned(shop.id, shop.name) || mentioned(shop.keeperNpc ?? "", shop.keeper),
  );
  const shops = namedShops.length > 0 ? namedShops : view.shops;
  const demand = modDemand(text);
  const targets: WeaponTarget[] = view.inventory.carriedWeapons.flatMap((weapon) => {
    const name = view.names.items[weapon.id] ?? view.names.items[weapon.baseId] ?? weapon.id;
    if (!mentioned(weapon.id, name) && !mentioned(weapon.baseId, name)) return [];
    const slots = view.inventory.details[weapon.id]?.modSlots;
    return [
      {
        id: weapon.id,
        name,
        kind: "weapon" as const,
        category: weapon.category ?? undefined,
        weaponType: weapon.weaponType ?? undefined,
        modSlots: slots ? [...slots] : undefined,
      },
    ];
  });
  if (targets.length === 0) {
    for (const shop of shops) {
      for (const item of shop.shelf) {
        if (item.kind !== "weapon" || !mentioned(item.id, item.name)) continue;
        targets.push({
          id: item.id,
          name: item.name,
          kind: item.kind,
          category: item.category ?? undefined,
          weaponType: item.weaponType ?? undefined,
          modSlots: [...item.modSlots],
        });
      }
    }
  }
  const categories = WEAPON_DEMANDS.filter(([pattern]) => pattern.test(text)).map(
    ([, kind]) => kind,
  );
  // 左轮手枪不额外匹配普通手枪，已明确点名实物时以其实物定义为准。
  const requestedCategories = categories.includes("revolver")
    ? categories.filter((category) => category !== "pistol")
    : categories;
  const weaponTypes = WEAPON_TYPE_DEMANDS.filter(([pattern]) => pattern.test(text)).map(
    ([, type]) => type,
  );
  const browsing =
    BROWSING.test(text) && !demand && requestedCategories.length + weaponTypes.length === 0;
  const lines: string[] = [];
  for (const shop of shops) {
    const relatedMods = demand
      ? shop.shelf.filter((item) =>
          demandedMod(
            item,
            demand,
            targets,
            targets.length > 0 ? [] : requestedCategories,
            targets.length > 0 ? [] : weaponTypes,
          ),
        )
      : [];
    const selectedMods = new Set(relatedMods.slice(0, 8).map((item) => item.id));
    // 问“手枪”“智能冲锋枪”这类枪种时，列出这家店该类现货
    const relatedWeapons =
      !demand && requestedCategories.length + weaponTypes.length > 0
        ? shop.shelf.filter(
            (item) =>
              item.kind === "weapon" &&
              item.left > 0 &&
              (requestedCategories.length === 0 ||
                (item.category != null && requestedCategories.includes(item.category))) &&
              (weaponTypes.length === 0 ||
                (item.weaponType != null && weaponTypes.includes(item.weaponType))),
          )
        : [];
    const named = shop.shelf.filter((item) => mentioned(item.id, item.name));
    // 没点名型号、也没说枪种和配件时，泛问就给一份现货概览
    const browsed =
      browsing && named.length === 0 ? shop.shelf.filter((item) => item.left > 0) : [];
    const extra = relatedWeapons.length > 0 ? relatedWeapons : browsed;
    const extraCap = relatedWeapons.length > 0 ? CATEGORY_LISTED : BROWSE_LISTED;
    const selectedExtra = new Set(extra.slice(0, extraCap).map((item) => item.id));
    for (const item of shop.shelf) {
      if (
        !mentioned(item.id, item.name) &&
        !selectedMods.has(item.id) &&
        !selectedExtra.has(item.id)
      )
        continue;
      const modInfo =
        item.kind === "mod" && item.modSlot
          ? `；${item.silencer ? "消音器" : MOD_SLOT_LABELS[item.modSlot]}，适配${item.modFits.map((category) => WEAPON_CATEGORY_LABELS[category]).join("、")}`
          : "";
      lines.push(
        `${shop.id} ${shop.name}：${item.id} ${item.name}，${item.price} 欧元，剩 ${item.left}${modInfo}${item.locked ? `；不能成交：${item.locked}` : ""}`,
      );
      if (!demand || item.kind !== "mod") continue;
      for (const weapon of shop.gunsmith?.weapons ?? []) {
        if (!targets.some((target) => target.id === weapon.id)) continue;
        for (const slot of weapon.slots) {
          const option = slot.options.find((row) => row.id === item.id && row.source === "shelf");
          if (!option || option.left <= 0 || option.total === null) continue;
          lines.push(
            `${shop.id} 货架直装：${item.id} → ${weapon.id} ${weapon.name}，共 ${option.total} 欧元（配件 ${option.partsFee}，工时 ${option.serviceFee}）${option.locked ? `；不能成交：${option.locked}` : ""}`,
          );
        }
      }
    }
    const more =
      relatedMods.length - selectedMods.size + Math.max(0, extra.length - selectedExtra.size);
    if (more > 0) lines.push(`${shop.id} 另有 ${more} 种匹配需求的现货，可进一步指定型号。`);
  }
  const doc = view.ripperdoc;
  if (doc) {
    for (const item of doc.shelf) {
      if (!mentioned(item.id, item.name)) continue;
      lines.push(
        `${doc.id} ${doc.name}：${item.id} ${item.name}，${item.installed ? "已经安装" : `报价 ${item.net} 欧元`}${item.replacesId ? `；该展示价以玩家同意回收 ${item.replacesId} 为条件，尚不能代替玩家授权` : ""}${item.locked ? `；不能成交：${item.locked}` : ""}`,
      );
    }
  }
  return lines.length
    ? `【相关商品参考价与库存】\n${lines.join("\n")}\n店里拿出来的商品从这些现货里选；按实际货源、玩家接受的条件和交付结果写明最终成交金额。`
    : undefined;
}
