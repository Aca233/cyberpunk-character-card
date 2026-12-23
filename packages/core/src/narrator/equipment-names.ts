import { WEAPON_CATEGORY_LABELS, type WeaponCategory } from "../systems/inventory/schema";
import { CHROME_COMMON_ALIASES, ITEM_COMMON_ALIASES } from "../systems/npc/body";
import { catalogNameAliases, foldEntityAlias } from "./entity-aliases";

type Kind = "item" | "cyberware";
type Model = { readonly id: string; readonly name: string };

function byId(aliases: Readonly<Record<string, string>>) {
  const names = new Map<string, string[]>();
  for (const [term, id] of Object.entries(aliases)) {
    const list = names.get(id) ?? [];
    list.push(term);
    names.set(id, list);
  }
  return names;
}
const common = { item: byId(ITEM_COMMON_ALIASES), cyberware: byId(CHROME_COMMON_ALIASES) };

/** 型号、引号里的商品名和口语别名供两个阶段共同检索；不把「2 型」拆成「型」。 */
export function equipmentAliases(kind: Kind, model: Model): readonly string[] {
  const names = new Set(catalogNameAliases(model.name));
  const code = /^([a-z]+[\da-z-]*\d[\da-z-]*)\s/iu.exec(model.name)?.[1];
  if (code) names.add(code);
  const title = /[“「]([^”」]{2,})[”」]/u.exec(model.name)?.[1];
  if (title) names.add(title);
  const short = model.name.replace(/\s*[（(][a-z\s.]+[)）]$/iu, "");
  names.add(short);
  for (const name of common[kind].get(model.id) ?? []) names.add(name);
  return [...names];
}

/** 「守护大门」「统一着装」不是枪名；「警戒」「升级」等截尾词也不是型号证据。 */
function mentionTerm(kind: Kind, model: Model, term: string, text: string): boolean {
  if (term === "统一" || term === "守护") {
    return (
      text.trim() === term ||
      new RegExp(
        `(?:[“「"]${term}[”」"]|(?:[把支]|手持|握着|使用)${term}(?=$|[\\s\\p{P}]))`,
        "u",
      ).test(text)
    );
  }
  return (
    term === model.name ||
    term === model.id ||
    common[kind].get(model.id)?.includes(term) === true ||
    /\d/u.test(term) ||
    foldEntityAlias(term).length >= 4
  );
}

/** 核名和新人物选型共用。长型号先占用原文，保留同名候选；泛称只供建议。 */
export function equipmentMentions<
  I extends Model & { readonly category?: WeaponCategory | undefined },
  C extends Model,
>(text: string, items: Iterable<I>, cyberware: Iterable<C>): (I | C)[] {
  const query = foldEntityAlias(text);
  const hits = new Map<string, Set<I | C>>();
  const add = (key: string, model: I | C) => {
    const group = hits.get(key) ?? new Set<I | C>();
    group.add(model);
    hits.set(key, group);
  };
  const collect = (kind: Kind, model: I | C, category?: string) => {
    for (const term of [model.id, ...equipmentAliases(kind, model)]) {
      const key = foldEntityAlias(term);
      if (!key || !query.includes(key)) continue;
      // 单字品名（如「觉」）只接受独立名称或成对引号，避免「感觉」命中武器。
      if (key.length === 1) {
        if (
          term === model.name &&
          (query === key || [`「${term}」`, `“${term}”`, `"${term}"`].some((s) => text.includes(s)))
        )
          add(key, model);
        continue;
      }
      // 「守护冲锋枪」「M-10AF 手枪」中的类别不是第二把枪。
      if (category && query.includes(key + category)) add(key + category, model);
      if (mentionTerm(kind, model, term, text)) add(key, model);
    }
  };
  for (const item of items)
    collect("item", item, item.category && WEAPON_CATEGORY_LABELS[item.category]);
  for (const part of cyberware) collect("cyberware", part);
  let rest = query;
  const picks = new Set<I | C>();
  for (const [key, models] of [...hits].sort(([a], [b]) => b.length - a.length)) {
    if (!rest.includes(key)) continue;
    for (const model of models) picks.add(model);
    rest = rest.replaceAll(key, " ");
  }
  return [...picks];
}

/** 只消除外观修饰。保留品牌、代数、左右以外的型号差异和改装名，不按相似度吞并特制件。 */
function plainName(name: string): string {
  const bare = name.replace(
    /[（(](?:枪身|镜片|外壳)?(?:掉漆|磨花|磨损|褪色|有划痕|旧款|二手)[）)]$/u,
    "",
  );
  return foldEntityAlias(bare).replace(
    /^(?:(?:旧款|老旧|陈旧|破旧|磨旧|镜片磨花|磨花|磨损|掉漆|褪色|二手|崭新|黑色|灰色|白色|银色|旧)(?:的)?)+/u,
    "",
  );
}

// 只拦截明显冒用道具通道的装备名，不靠名字推算任何属性或选定具体型号。
const equipmentKinds = [
  ...Object.values(WEAPON_CATEGORY_LABELS),
  "步枪",
  "机枪",
  "散弹枪",
  "左轮",
  "武士刀",
  "防弹背心",
  "注射剂",
  "义眼",
  "义体",
  "义臂",
  "接入仓",
  "植入体",
];
export function isEquipmentName(name: string) {
  const key = plainName(name).replace(/[a-z0-9]+型?$/u, "");
  if (/(?:折纸|木雕|玩具|模型|仿制道具)/u.test(key)) return false;
  return equipmentKinds.some((term) => key.endsWith(term));
}

/** 命中优先级：真实 ID > 全名 > 去外观全名 > 别名。同分必须由调用者消歧。 */
export function equipmentMatches<T extends Model>(
  kind: Kind,
  raw: string,
  catalog: ReadonlyMap<string, T>,
): T[] {
  const direct = catalog.get(raw.trim());
  if (direct) return [direct];
  const key = foldEntityAlias(raw);
  if (!key) return [];
  const plain = plainName(raw.trim());
  // 口语表中的默认建议不是身份证据，哪怕当前目录里只有一个候选。
  if (plain === "手枪" || plain === "义眼") return [];
  const hits: T[] = [];
  let best = 0;
  for (const model of catalog.values()) {
    const full = foldEntityAlias(model.name);
    let score = key === full ? 4 : plain === full ? 3 : 0;
    if (!score) {
      for (const term of equipmentAliases(kind, model)) {
        const alias = foldEntityAlias(term);
        if (alias.length < 2) continue;
        if (alias === key || alias === plain) score = 2;
        else if (
          alias.length >= 3 &&
          plain.startsWith(alias) &&
          /^(?:手枪|左轮|冲锋枪|突击步枪|霰弹枪|义眼|义体|接入仓)$/u.test(plain.slice(alias.length))
        )
          score = Math.max(score, 1);
      }
    }
    if (!score || score < best) continue;
    if (score > best) hits.length = 0;
    best = score;
    hits.push(model);
  }
  return hits;
}
