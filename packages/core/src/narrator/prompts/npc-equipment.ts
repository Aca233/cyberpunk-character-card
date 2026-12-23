import { stateOf } from "../../domains";
import type { WorldState } from "../../kernel/world";
import { type CyberwareDef, cyberwareCatalog, SLOT_LABELS } from "../../systems/cyberware";
import {
  CLOTHING_SLOT_LABELS,
  CLOTHING_STYLE_LABELS,
  InventoryStateSchema,
  ITEM_KIND_LABELS,
  type ItemDef,
  itemCatalog,
  PROTECTION_LEVEL_LABELS,
  WEAPON_CATEGORY_LABELS,
  WEAPON_TYPE_LABELS,
} from "../../systems/inventory";
import { equipmentMentions } from "../equipment-names";

interface Candidate {
  readonly id: string;
  readonly name: string;
  readonly use: string;
  readonly category?: ItemDef["category"];
}

/** 只列常规职业用品；同一稀有度也可能有帮派制服、特殊器械，不能从全表补位。 */
const JOBS = [
  {
    role: /保安|安保|门卫|警卫|守卫|保镖|巡警|警员|保全|哨兵/,
    outfit: "security-uniform",
    carry: "holo-phone",
  },
  { role: /医生|护士|医护|急救员/, outfit: "turtleneck-knit", carry: "med-kit" },
  { role: /技师|修理|维修|机工|工人|工程师/, outfit: "techie-coverall", carry: "tool-kit" },
  {
    role: /摊主|摊贩|商贩|店员|店主|酒保|调酒师|服务员|厨师|咖啡师/,
    outfit: "work-apron",
    carry: "holo-phone",
  },
  { role: /黑客|潜网者|网络行者/, outfit: "netrunner-suit", carry: "holo-phone" },
  {
    role: /公司职员|公司员工|白领|经理|前台|接待员|文员/,
    outfit: "corpo-suit",
    carry: "holo-phone",
  },
] as const;

function defaults(text: string) {
  const job = JOBS.find(({ role }) => role.test(text));
  const guard = job?.outfit === "security-uniform";
  const heavy = /重装|重火力|重型作战/.test(text);
  const weapons: string[] = [];
  if (/狙击手|狙击枪/.test(text)) weapons.push("grad");
  else if (/霰弹枪|散弹枪/.test(text)) weapons.push("carnage");
  else if (/重机枪/.test(text)) weapons.push("mk31-hmg");
  else if (/轻机枪/.test(text)) weapons.push("defender");
  else if (heavy) weapons.push("copperhead");
  else if (guard || /配枪|持枪|佩枪|持械|武装人员/.test(text)) weapons.push("unity");
  const clothes: string[] = [job?.outfit ?? "street-jacket"];
  if (heavy) clothes.push("tactical-helmet");
  const chrome = ["kiroshi-mk1", "biomonitor"];
  if (heavy) chrome.push("subdermal-armor");
  if (job?.outfit === "netrunner-suit") chrome.push("fuyutsuki-deck");
  return { clothes, belongings: [job?.carry ?? "holo-phone"], weapons, chrome };
}

function belongingUse(item: ItemDef): string {
  if (item.kind !== "misc") return ITEM_KIND_LABELS[item.kind];
  if (item.id === "holo-phone") return "通信";
  if (item.id === "tool-kit") return "维修";
  if (item.id === "med-kit") return "急救";
  if (item.carryBonus) return "携行";
  if (item.hazards?.length) return "防护";
  if (item.stealthTags?.length) return "隐匿";
  if (item.braindanceDevice) return "超梦设备";
  if (item.chipDevice) return "芯片设备";
  return ITEM_KIND_LABELS[item.kind];
}

function chromeUse(part: CyberwareDef): string {
  if (part.slot === "os" && part.deckTraits) return "网络接入仓";
  if (part.accelerator) return "神经加速";
  if (part.smartLink) return "智能联锁";
  if (part.armor) return "护甲";
  if (part.defenses?.includes("ice")) return "防入侵";
  if (part.defenses?.includes("thermal")) return "隔热";
  if (part.defenses?.includes("surge")) return "抗电击";
  return SLOT_LABELS[part.slot];
}

/** 点名时优先按目录核名；未点名的类别只给职业常备项，缺项宁空不补。 */
function selectEquipment(
  world: WorldState,
  data: Readonly<Record<string, unknown>>,
  situation: string,
) {
  const objects = InventoryStateSchema.parse(stateOf(world, "inventory") ?? {}).objects;
  const weapons: Candidate[] = [];
  const clothes: Candidate[] = [];
  const belongings: Candidate[] = [];
  const chrome: Candidate[] = [];
  const items = data.items === undefined ? [] : itemCatalog(data).values();
  for (const item of items) {
    if (item.iconic || item.chipContentId || objects[item.id] || item.id.startsWith("wpn:"))
      continue;
    const { id, name } = item;
    if (item.kind === "weapon") {
      const group = item.category ? WEAPON_CATEGORY_LABELS[item.category] : "武器";
      const type = item.weaponType ? WEAPON_TYPE_LABELS[item.weaponType] : "近战";
      weapons.push({ id, name, category: item.category, use: `${type}${group}` });
    } else if (item.kind === "clothing" && item.clothingSlot) {
      const group = CLOTHING_SLOT_LABELS[item.clothingSlot];
      const use = item.protection
        ? PROTECTION_LEVEL_LABELS[item.protection.level]
        : item.clothingStyle
          ? CLOTHING_STYLE_LABELS[item.clothingStyle]
          : group;
      clothes.push({ id, name, use });
    } else if (item.kind !== "mod" && item.kind !== "clothing") {
      belongings.push({
        id,
        name,
        use: belongingUse(item),
      });
    }
  }
  for (const part of cyberwareCatalog(data).values()) {
    if (part.iconic) continue;
    const { id, name } = part;
    chrome.push({ id, name, use: chromeUse(part) });
  }

  // 否定重装需求、日常动词和枪类的子串不能把保安升级成特种兵。
  const text = situation
    .replace(
      /(?:非|不是|不要|没有|并非|不需要|不带)(?:重装|重火力|重型作战|狙击步枪|狙击枪|重机枪|轻机枪|霰弹枪)/gu,
      "",
    )
    .replaceAll("狙击步枪", "狙击枪");
  const unarmed =
    /手无寸铁|徒手|空手|未武装|无枪|(?:没有|没|不|未)(?:携带|带|佩|配|拿|持)?(?:手?枪|武器)/.test(
      text,
    );
  const unchromed = /纯肉体|没装义体|未装义体|无义体|没有义体/.test(text);
  const named = equipmentMentions(text, [...clothes, ...belongings, ...weapons], chrome);
  const basic = defaults(text);
  const pick = (pool: readonly Candidate[], preferred: readonly string[], limit: number) => {
    const picks = named.filter((entry) => pool.includes(entry));
    if (picks.length) return picks.slice(0, limit);
    return preferred.flatMap((id) => pool.filter((entry) => entry.id === id));
  };
  return [
    ["服装", pick(clothes, basic.clothes, 4)],
    ["随身物", pick(belongings, basic.belongings, 3)],
    ["武器", unarmed ? [] : pick(weapons, basic.weapons, 2)],
    ["义体", unchromed ? [] : pick(chrome, basic.chrome, 5)],
  ] as const;
}

/** includeIds 只控制呈现；正文保留目录原名，方便按定稿回查同一型号。 */
export function npcEquipmentReference(
  world: WorldState,
  data: Readonly<Record<string, unknown>> | undefined,
  includeIds = false,
  situation = "",
): string | undefined {
  if (!data) return undefined;
  const lines: string[] = [];
  for (const [group, picks] of selectEquipment(world, data, situation)) {
    if (!picks.length) continue;
    const labels = picks.map(({ id, name, use }) =>
      includeIds ? `${id}=${name}` : `${name}（${use}）`,
    );
    lines.push(`${group}：${labels.join("、")}`);
  }
  if (!lines.length) return undefined;
  const lead = includeIds
    ? "【新人物装备选型提示】按定稿核对并复用型号 ID，简称或外观差异不另建型号。候选不代表持有或安装。"
    : "【新人物装备创作参考】仅供按身份、财力选用，已有型号照旧，不必配齐。";
  return [lead, ...lines].join("\n");
}
