import { stateOf } from "../../domains";
import type { NarrativeView } from "../../game";
import type { LogRecord } from "../../kernel/turnlog";
import type { WorldState } from "../../kernel/world";
import { ArcsStateSchema } from "../../systems/arcs/schema";
import { BraindanceStateSchema } from "../../systems/braindance/schema";
import { CombatStateSchema } from "../../systems/combat";
import { type CyberwareDef, cyberwareCatalog, ripperdocList } from "../../systems/cyberware";
import { brokenChromeIds, CyberwareStateSchema } from "../../systems/cyberware/schema";
import { FactionsStateSchema } from "../../systems/factions/schema";
import { quickhackCatalog } from "../../systems/hacking";
import { HackingStateSchema } from "../../systems/hacking/schema";
import { HealthStateSchema } from "../../systems/health/schema";
import { HeatStateSchema } from "../../systems/heat/schema";
import { HumanityStateSchema } from "../../systems/humanity/schema";
import {
  InventoryStateSchema,
  type ItemDef,
  itemCatalog,
  shopList,
  withMerchants,
} from "../../systems/inventory";
import { JobsStateSchema } from "../../systems/jobs/schema";
import { NcpdStateSchema } from "../../systems/ncpd/schema";
import { NemesisStateSchema } from "../../systems/nemesis/schema";
import {
  currentOutfit,
  currentVitals,
  EverydayLifeSchema,
  KNOWN_SOURCE_LABELS,
  LEDGER_KIND_LABELS,
  NPC_UNDECIDED_PREFIX,
  type Npc,
  type NpcCard,
  NpcCardSchema,
  NpcStateSchema,
  npcNamesOf,
  onStage,
} from "../../systems/npc";
import { PhoneStateSchema } from "../../systems/phone/schema";
import { PsychosisStateSchema } from "../../systems/psychosis/schema";
import { registry } from "../../systems/registry";
import { SafehouseStateSchema } from "../../systems/safehouse/schema";
import { ShardsStateSchema } from "../../systems/shards/schema";
import { SidegigsStateSchema } from "../../systems/sidegigs/schema";
import { StealthStateSchema } from "../../systems/stealth/schema";
import { TraumaStateSchema } from "../../systems/trauma/schema";
import { TravelStateSchema } from "../../systems/travel/schema";
import {
  formatGameTime,
  locationCatalog,
  WorldClockStateSchema,
  withSavedPlaces,
} from "../../systems/world";
import { catalogNameAliases, foldEntityAlias } from "../entity-aliases";
import { equipmentAliases, equipmentMentions } from "../equipment-names";
import { merchantContext } from "../merchant-context";
import { sceneMemoryContext } from "../scene-memory";
import { turnContext } from "../turn-context";
import { extractCatalogData } from "./catalogs";
import { type NarratorPlan, type PromptExtras, uiActionsSection } from "./context";

/** 辅助阶段共用的身份预算；不把全目录当作当前持有、在场或玩家已知。 */
export const AUXILIARY_ENTITY_LIMIT = 30;

export interface AuxiliaryEntityCandidate {
  readonly kind: "npc" | "item" | "cyberware" | "quickhack" | "place" | "shop" | "clinic";
  readonly id: string;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly priority: number;
  readonly facts: readonly string[];
}

/** 完整 id/名字优先于目录简称；只做确定性的规范化匹配，不猜相似拼写。 */
function mentionPriority(
  text: string,
  id: string,
  name: string,
  aliases: readonly string[],
): number {
  const has = (term: string) => {
    const key = foldEntityAlias(term);
    return key.length >= 2 && text.includes(key);
  };
  if (has(id) || has(name)) return 0;
  return aliases.some(has) ? 1 : Number.POSITIVE_INFINITY;
}

/** 同型号可有多个装配者或库存来源；合并为一条短事实，不挤占其他身份信息。 */
function equipmentSources() {
  const sources = new Map<string, Set<string>>();
  return {
    add(id: string, source: string) {
      const ids = sources.get(id) ?? new Set<string>();
      ids.add(source);
      sources.set(id, ids);
    },
    describe(id: string) {
      const ids = sources.get(id);
      if (!ids) return undefined;
      return [...ids].sort().slice(0, 3).join("、") + (ids.size > 3 ? "等" : "");
    },
  };
}

/**
 * 只输出身份及持有/位置事实，不输出能力文案。优先级为本轮点名、同行/在场、
 * 本场见过、玩家持有/已装、相关现货；无关目录不参与填充，任意目录顺序不影响结果。
 */
export function auxiliaryEntityCandidates(
  world: WorldState,
  view: NarrativeView,
  data: Readonly<Record<string, unknown>>,
  text: string,
  referencedNpcs: ReadonlySet<string> = new Set(),
): readonly AuxiliaryEntityCandidate[] {
  const query = foldEntityAlias(text);
  const inventory = InventoryStateSchema.parse(stateOf(world, "inventory"));
  const npcs = NpcStateSchema.parse(stateOf(world, "npc")).npcs;
  const clock = WorldClockStateSchema.parse(stateOf(world, "world"));
  const chrome = CyberwareStateSchema.parse(stateOf(world, "cyberware"));
  const items = itemCatalog(extractCatalogData(world, data));
  const currentItems = new Set(Object.keys(view.inventory.details));
  const currentChrome = new Set(view.cyberware.map((part) => part.id));
  const npcGear = new Set<string>();
  const npcChrome = equipmentSources();
  const privateItems = new Map<ItemDef, string>();
  const privateChrome = new Map<CyberwareDef, string>();
  const factsByItem = new Map<string, string[]>();
  const candidates = new Map<string, AuxiliaryEntityCandidate>();
  const add = (
    kind: AuxiliaryEntityCandidate["kind"],
    id: string,
    name: string,
    relevance = Number.POSITIVE_INFINITY,
    facts: readonly string[] = [],
    aliases: readonly string[] = catalogNameAliases(name),
    mention = mentionPriority(query, id, name, aliases),
  ) => {
    const priority = kind === "npc" && referencedNpcs.has(id) ? 0 : Math.min(relevance, mention);
    if (!Number.isFinite(priority)) return;
    const key = `${kind}:${id}`;
    const prior = candidates.get(key);
    candidates.set(key, {
      kind,
      id,
      name,
      aliases,
      priority: Math.min(priority, prior?.priority ?? Number.POSITIVE_INFINITY),
      facts: [...new Set([...(prior?.facts ?? []), ...facts])],
    });
  };
  for (const npc of Object.values(npcs)) {
    const here = onStage(npc, clock);
    const priority =
      npc.following && npc.alive
        ? 2
        : here
          ? 3
          : npc.lastSeenAt !== null && npc.lastSeenAt >= clock.sceneStartedAt
            ? 4
            : Number.POSITIVE_INFINITY;
    add(
      "npc",
      npc.id,
      npc.name,
      priority,
      [
        npc.role,
        npc.met ? "已见过" : "尚未见过",
        npc.following && npc.alive ? "同行" : here ? "在场" : "不在场",
      ],
      npcNamesOf(npc).filter((name) => name !== npc.name),
    );
    if (
      !here &&
      !referencedNpcs.has(npc.id) &&
      mentionPriority(query, npc.id, npc.name, npcNamesOf(npc)) > 1
    )
      continue;
    for (const id of npc.body?.gear ?? []) {
      npcGear.add(id);
      factsByItem.set(id, [...(factsByItem.get(id) ?? []), `人物 ${npc.id} 持有`]);
    }
    for (const id of npc.body?.cyberware ?? []) npcChrome.add(id, npc.id);
    // 卡内私有定义不在全局表里。只在涉及本人时展示，不能拿去给另一人配装。
    for (const def of npc.body?.itemDefs ?? []) privateItems.set(def, npc.id);
    for (const def of npc.body?.cyberwareDefs ?? []) privateChrome.set(def, npc.id);
  }
  const everyday = NpcCardSchema.array().safeParse(data.everydayPeople);
  const life = EverydayLifeSchema.safeParse(data.everydayLife);
  if (everyday.success)
    for (const card of everyday.data) {
      if (npcs[card.id]) continue;
      const local =
        life.success &&
        life.data.some((row) => row.location === clock.location && row.people.includes(card.id));
      add(
        "npc",
        card.id,
        card.name,
        local ? 7 : Number.POSITIVE_INFINITY,
        ["固定街坊资料，尚未建卡；不代表已见面或在场"],
        npcNamesOf(card).filter((name) => name !== card.name),
      );
    }
  const stockItems = equipmentSources();
  const stockChrome = equipmentSources();
  for (const shop of shopList(withMerchants(data, inventory.merchants))) {
    const relevant =
      shop.location === clock.location ||
      mentionPriority(query, shop.id, shop.name, [shop.keeper]) <= 1;
    add("shop", shop.id, shop.name, relevant ? 7 : Number.POSITIVE_INFINITY, [
      `地点 ${shop.location}`,
    ]);
    if (!relevant) continue;
    const stock = inventory.merchants[shop.id]?.stock;
    for (const id of stock
      ? Object.keys(stock).filter((id) => (stock[id] ?? 0) > 0)
      : shop.shelf.filter((id) => (shop.initialStock?.[id] ?? 1) > 0))
      stockItems.add(id, shop.id);
  }
  for (const doc of ripperdocList(data, chrome)) {
    const relevant =
      doc.location === clock.location || mentionPriority(query, doc.id, doc.name, []) <= 1;
    add("clinic", doc.id, doc.name, relevant ? 7 : Number.POSITIVE_INFINITY, [
      `地点 ${doc.location}`,
    ]);
    if (!relevant) continue;
    const stock = chrome.clinics[doc.id]?.stock;
    for (const id of stock
      ? Object.keys(stock).filter((id) => (stock[id] ?? 0) > 0)
      : doc.shelf.filter((id) => (doc.initialStock?.[id] ?? 1) > 0))
      stockChrome.add(id, doc.id);
  }
  const combat = CombatStateSchema.parse(stateOf(world, "combat"));
  for (const foe of combat.active?.foes ?? [])
    for (const id of foe.carry) {
      npcGear.add(id);
      factsByItem.set(id, [...(factsByItem.get(id) ?? []), `对手 ${foe.id} 持有`]);
    }
  for (const loot of combat.groundLoot)
    if (loot.location === clock.location) {
      for (const id of loot.items) {
        npcGear.add(id);
        factsByItem.set(id, [...(factsByItem.get(id) ?? []), `现场遗留，原持有人 ${loot.from}`]);
      }
    }
  const parts = cyberwareCatalog(data);
  // 在同一次检索中让全名覆盖短别名。未命中的装备只能按持有、已装、库存等事实补充。
  const mentioned = new Set(
    equipmentMentions(
      text,
      [...items.values(), ...privateItems.keys()],
      [...parts.values(), ...privateChrome.keys()],
    ),
  );
  const addEquipment = (
    kind: "item" | "cyberware",
    model: ItemDef | CyberwareDef,
    relevance: number,
    facts: readonly string[],
  ) => {
    const { id, name } = model;
    const named = mentioned.has(model);
    if (!named && !Number.isFinite(relevance)) return;
    const mention = named
      ? Math.min(1, mentionPriority(query, id, name, []))
      : Number.POSITIVE_INFINITY;
    add(kind, id, name, relevance, facts, equipmentAliases(kind, model), mention);
  };
  for (const [def, owner] of privateItems) addEquipment("item", def, 6, [`${owner} 专属随身物`]);
  for (const [def, owner] of privateChrome)
    addEquipment("cyberware", def, 6, [`${owner} 专属义体`]);
  for (const item of items.values()) {
    const object = inventory.objects[item.id];
    const held = currentItems.has(item.id);
    const facts = [...(factsByItem.get(item.id) ?? [])];
    if (held) facts.push("玩家持有");
    const shops = stockItems.describe(item.id);
    if (shops) facts.push(`商店库存 ${shops}`);
    if (object) {
      facts.push(`持有人 ${object.holder}`, `来源 ${object.origin}`);
      if (object.location) facts.push(`位置 ${object.location}`);
      const base = object.weaponState?.baseId ?? object.baseId;
      if (base) facts.push(`基础型号 ${base}`);
      const mods = Object.values(object.weaponState?.mods ?? {}).filter(Boolean);
      if (mods.length) facts.push(`配件 ${mods.join("、")}`);
    }
    addEquipment(
      "item",
      item,
      held ? 5 : npcGear.has(item.id) ? 6 : shops ? 8 : Number.POSITIVE_INFINITY,
      facts,
    );
  }
  for (const part of parts.values()) {
    const installed = currentChrome.has(part.id);
    const wearers = npcChrome.describe(part.id);
    const clinics = stockChrome.describe(part.id);
    const facts = installed ? ["玩家已装"] : [];
    if (wearers) facts.push(`人物 ${wearers} 已装`);
    if (clinics) facts.push(`诊所库存 ${clinics}`);
    addEquipment(
      "cyberware",
      part,
      installed ? 5 : wearers ? 6 : clinics ? 8 : Number.POSITIVE_INFINITY,
      facts,
    );
  }
  for (const hack of quickhackCatalog(data).values()) add("quickhack", hack.id, hack.name);
  for (const place of locationCatalog(withSavedPlaces(data, world)).values()) {
    add("place", place.id, place.name, place.id === clock.location ? 5 : Number.POSITIVE_INFINITY);
  }
  const ordered = [...candidates.values()].sort(
    (a, b) => a.priority - b.priority || a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id),
  );
  const required = ordered.filter((c) => c.priority <= 1);
  return ordered.slice(0, required.length + AUXILIARY_ENTITY_LIMIT);
}

function cardIdentity(npc: NpcCard): string {
  return `${npc.name}［${npc.id}${npc.alias ? `；外号 ${npc.alias}` : ""}；${npc.pronoun}；${npc.role}；势力 ${npc.faction}］`;
}

/** 确切名字/外号与有限职业称呼只负责选择短卡，不改变在场判据或建立新身份。 */
function addressed(text: string, npc: NpcCard): boolean {
  if (mentionPriority(text, npc.id, npc.name, npcNamesOf(npc)) <= 1) return true;
  if (text.includes("酒保") && /调酒|吧台/.test(npc.role)) return true;
  return [
    "酒保",
    "店主",
    "老板",
    "医生",
    "保安",
    "门卫",
    "守卫",
    "司机",
    "前台",
    "接待",
    "中间人",
    "搭档",
    "同伴",
  ].some((role) => text.includes(role) && npc.role.includes(role));
}

function identityFacts(npc: NpcCard): string | undefined {
  const facts = [
    npc.age !== undefined ? `年龄 ${npc.age}` : undefined,
    npc.adult !== undefined ? `已确认${npc.adult ? "成年" : "未成年"}` : undefined,
    npc.entity ? `实体 ${npc.entity}` : undefined,
  ].filter(Boolean);
  return facts.length ? `  已定身份（不自动代表玩家已知）：${facts.join("；")}` : undefined;
}

/** 连续同类共用类别与相同 NPC 门禁；保留优先顺序、每个事实值与非姓名子串别名。 */
function entityRows(candidates: readonly AuxiliaryEntityCandidate[], query: string): string {
  let prior = "";
  return candidates
    .flatMap((candidate, index) => {
      const aliases = candidate.aliases.filter(
        (alias) =>
          !candidate.name.includes(alias) &&
          ((candidate.kind !== "item" && candidate.kind !== "cyberware") ||
            query.includes(foldEntityAlias(alias))),
      );
      const shared = candidate.kind === "npc" ? candidate.facts.slice(1).join("；") : "";
      const label = `${candidate.kind}${shared ? `（${shared}）` : ""}`;
      const newGroup = index === 0 || label !== prior;
      prior = label;
      const facts =
        candidate.kind === "npc"
          ? candidate.facts.slice(0, 1)
          : candidate.kind === "item" || candidate.kind === "cyberware"
            ? candidate.facts.filter((fact) => !fact.startsWith("来源 "))
            : [];
      return [
        ...(newGroup ? [`${label}:`] : []),
        `${candidate.id}=${candidate.name}${aliases.length ? `（${aliases.join("/")}）` : ""}${facts.length ? `；${facts.join("；")}` : ""}`,
      ];
    })
    .join("\n");
}

/** 明确缺失身份时只补查原始基线，保留同名候选供模型结合定稿区分。 */
export function missingEntityContext(
  world: WorldState,
  view: NarrativeView,
  data: Readonly<Record<string, unknown>>,
  query: string,
) {
  const candidates = auxiliaryEntityCandidates(world, view, data, query).filter(
    (row) => row.priority <= 1,
  );
  const people = NpcStateSchema.parse(stateOf(world, "npc")).npcs;
  const entries = candidates.slice(0, 12).map(({ kind, id, name, facts }) => {
    const npc = kind === "npc" ? people[id] : undefined;
    return {
      kind,
      id,
      name,
      facts,
      ...(npc ? { role: npc.role, met: npc.met, location: npc.location } : {}),
    };
  });
  const terms = foldEntityAlias(query);
  const matches = (id: string, label: string) =>
    terms.includes(foldEntityAlias(id)) || terms.includes(foldEntityAlias(label));
  const jobs = JobsStateSchema.parse(stateOf(world, "jobs"))
    .jobs.filter((row) => matches(row.id, row.title))
    .slice(0, 6);
  const deadlines = WorldClockStateSchema.parse(stateOf(world, "world"))
    .deadlines.filter((row) => matches(row.id, row.label))
    .slice(0, 6);
  if (!entries.length && !jobs.length && !deadlines.length) return undefined;
  return JSON.stringify({
    entries,
    jobs: jobs.map(({ id, title, status, paid }) => ({ id, title, status, paid })),
    deadlines,
  });
}

type Facts = Readonly<Record<string, unknown>>;

function factsOf(value: unknown): Facts {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("辅助核验需要有效的世界状态对象");
  }
  return value as Facts;
}

function pickFacts(value: unknown, keys: readonly string[]): Facts {
  const source = factsOf(value);
  return Object.fromEntries(
    keys.filter((key) => source[key] !== undefined).map((key) => [key, source[key]]),
  );
}

/**
 * 抽取是核验已发生事实，不是另一次叙事。拆分为半静态档案（跨轮稳定，利于缓存）与实时结算快照；
 * 仅保留 NarrativeChangeSet 可写域所需的精简原始状态，不注入无写入口系统的原始大快照噪音。
 */
function settlementFacts(
  world: WorldState,
  view: NarrativeView,
  _data: Readonly<Record<string, unknown>>,
  text: string,
  candidates: readonly AuxiliaryEntityCandidate[],
  replyTo: number | undefined,
  modules?: ReadonlySet<string>,
): { readonly profile: string; readonly live: string } {
  const query = foldEntityAlias(text);
  const ids = new Set(candidates.map((candidate) => candidate.id));
  const mentioned = (value: unknown): boolean =>
    typeof value === "string" &&
    (ids.has(value) ||
      (foldEntityAlias(value).length >= 2 && query.includes(foldEntityAlias(value))));
  const related = (value: unknown): boolean => {
    if (!value || typeof value !== "object") return false;
    const row = factsOf(value);
    return [
      "id",
      "name",
      "title",
      "label",
      "npc",
      "from",
      "seller",
      "doc",
      "target",
      "location",
      "model",
    ].some((key) => mentioned(row[key]));
  };
  const enabled = (id: string) => modules === undefined || modules.has(id);
  const clock = WorldClockStateSchema.parse(stateOf(world, "world"));
  const inventory = InventoryStateSchema.parse(stateOf(world, "inventory"));
  const health = HealthStateSchema.parse(stateOf(world, "health"));
  const chrome = CyberwareStateSchema.parse(stateOf(world, "cyberware"));
  const phone = PhoneStateSchema.parse(stateOf(world, "phone"));
  const safehouse = SafehouseStateSchema.parse(stateOf(world, "safehouse"));
  const travel = TravelStateSchema.parse(stateOf(world, "travel"));
  const nonEmptyObj = (value: Record<string, unknown>) =>
    Object.keys(value).length > 0 ? value : undefined;

  // 1. 半静态档案：跨多轮变化极少，放在用户消息最前段提升前缀缓存命中
  const profileObj: Record<string, unknown> = {
    player: {
      name: view.character.name,
      ...(view.character.traits.length ? { sources: view.character.traits } : {}),
      ...(view.character.brief ? { brief: view.character.brief } : {}),
      ...(view.character.visual ? { visual: view.character.visual } : {}),
      ...(view.character.flashback ? { flashback: view.character.flashback } : {}),
      ...(view.character.pastFacts.length ? { pastFacts: view.character.pastFacts } : {}),
    },
    ...(chrome.installed.length > 0 ? { installedCyberware: chrome.installed } : {}),
    ...(nonEmptyObj(phone.contacts) ? { contacts: phone.contacts } : {}),
    ...(phone.blockedChannels.length > 0 ? { blockedChannels: phone.blockedChannels } : {}),
    ...(safehouse.homes.length > 0
      ? {
          homes: safehouse.homes.map(({ id, name, location }) => ({ id, name, location })),
        }
      : {}),
    ...(travel.vehicles.length > 0
      ? {
          vehicles: travel.vehicles.map(({ id, model, location, condition, abandoned }) => ({
            id,
            model,
            location,
            condition,
            ...(abandoned ? { abandoned: true } : {}),
          })),
        }
      : {}),
  };

  // 2. 每轮实时快照：仅包含可写域的当下数值与活跃条目
  const invPayload = Object.fromEntries(
    Object.entries({
      backpack: nonEmptyObj(inventory.backpack),
      clothing: nonEmptyObj(inventory.clothing),
      heldWeapons: inventory.heldWeapons !== null ? inventory.heldWeapons : undefined,
      healing: inventory.healing ?? undefined,
      grenade: inventory.grenade ?? undefined,
    }).filter(([, v]) => v !== undefined),
  );
  const chromeLive = Object.fromEntries(
    Object.entries({
      instances:
        chrome.installed.length && (enabled("cyberware") || enabled("combat"))
          ? Object.values(view.bodyRig.rig.items).map(
              ({ instanceId, modelId, nodeId, integrity }) => ({
                instanceId,
                modelId,
                nodeId,
                integrity,
              }),
            )
          : undefined,
      boost: chrome.boost ?? undefined,
      behaviorChips: chrome.behaviorChips ?? undefined,
    }).filter(([, v]) => v !== undefined),
  );
  // 玩家伤口的唯一原始档案；不能以过滤掉 combatSource 的 UI injury 列表替代。
  const healthPayload = Object.fromEntries(
    Object.entries({
      condition: health.condition !== "up" ? health.condition : undefined,
      painSuppressed: health.painSuppressed ? true : undefined,
      painSuppressedUntil: health.painSuppressedUntil ?? undefined,
      stabilizedBy: health.stabilizedBy ?? undefined,
      injuries: health.injuries.length > 0 ? health.injuries : undefined,
      lostLimbs: health.lostLimbs.length > 0 ? health.lostLimbs : undefined,
      brokenChrome: brokenChromeIds(chrome).length > 0 ? brokenChromeIds(chrome) : undefined,
    }).filter(([, v]) => v !== undefined),
  );
  const result: Record<string, unknown> = {
    startMinute: world.time,
    startAt: formatGameTime(world.time),
    location: clock.location,
    scene: clock.scene,
    money: view.money.eddies,
    ...(Object.keys(invPayload).length > 0 ? { inventory: invPayload } : {}),
    ...(Object.keys(chromeLive).length > 0 ? { cyberwareLive: chromeLive } : {}),
    ...(Object.keys(healthPayload).length > 0 ? { health: healthPayload } : {}),
  };
  const objects = Object.entries(inventory.objects).filter(
    ([id, object]) =>
      object.holder === "player" || mentioned(id) || mentioned(object.definition.name),
  );
  if (objects.length)
    result.objects = objects.map(([id, object]) => ({
      id,
      name: object.definition.name,
      ...pickFacts(object, [
        "baseId",
        "holder",
        "location",
        "remaining",
        "weaponState",
        "origin",
        "lastChange",
        "copiedFrom",
      ]),
    }));
  const placed = inventory.placed.filter(
    (entry) => related(entry) || entry.location === clock.location,
  );
  if (placed.length) result.placed = placed;
  const deadlines = clock.deadlines.filter((entry) => entry.handledAt === null || related(entry));
  if (deadlines.length) result.deadlines = deadlines;
  const humanity = HumanityStateSchema.parse(stateOf(world, "humanity"));
  if (humanity.symptoms.length) result.humanity = { symptoms: humanity.symptoms };
  const combat = CombatStateSchema.parse(stateOf(world, "combat"));
  if (combat.active) result.combat = combat.active;
  const loot = combat.groundLoot.filter(
    (entry) => entry.location === clock.location || related(entry),
  );
  if (loot.length) result.groundLoot = loot;
  const stealth = StealthStateSchema.parse(stateOf(world, "stealth"));
  const stealthSelected = Object.entries(stealth.sites).filter(
    ([location]) => location === clock.location || mentioned(location),
  );
  if (stealthSelected.length) result.stealth = Object.fromEntries(stealthSelected);
  const heat = HeatStateSchema.parse(stateOf(world, "heat"));
  const openWarrants = (heat.warrants ?? []).filter((w) => w.clearedAt === null);
  const openBounties = (heat.bounties ?? []).filter((b) => b.resolvedAt === null);
  if (
    enabled("events") ||
    enabled("heat") ||
    heat.stars > 0 ||
    openWarrants.length > 0 ||
    openBounties.length > 0
  ) {
    result.heat = {
      stars: heat.stars,
      ...(openWarrants.length > 0
        ? {
            warrants: openWarrants.map(({ id, severity, district, reason }) => ({
              id,
              severity,
              district,
              reason,
            })),
          }
        : {}),
      ...(openBounties.length > 0
        ? {
            bounties: openBounties.map(({ id, reward, hunter, reasons }) => ({
              id,
              reward,
              hunter,
              reasons,
            })),
          }
        : {}),
    };
  }
  const psychosis = PsychosisStateSchema.parse(stateOf(world, "psychosis"));
  const openBlackout = psychosis.blackouts.some((b) => b.to === null);
  if (psychosis.episodeScene !== null || openBlackout || enabled("cyberpsychosis")) {
    result.psychosis = {
      episodeScene: psychosis.episodeScene,
      openBlackout,
      recentDoses: psychosis.doses.length,
    };
  }
  const hacking = HackingStateSchema.parse(stateOf(world, "hacking"));
  if (
    enabled("hacking") ||
    hacking.dive !== null ||
    hacking.activeEffects.length > 0 ||
    hacking.traceAlert !== null ||
    hacking.thermal.heat > 0
  ) {
    result.hacking = {
      deck: hacking.deck,
      heat: hacking.thermal.heat,
      ...(hacking.dive ? { dive: hacking.dive } : {}),
      ...(hacking.traceAlert ? { traceAlert: hacking.traceAlert } : {}),
      ...(hacking.breachedNetworks.length > 0
        ? { breachedNetworks: hacking.breachedNetworks.slice(-6) }
        : {}),
    };
  }
  const shards = ShardsStateSchema.parse(stateOf(world, "shards"));
  if (enabled("shards") || shards.slots.length > 0) {
    result.shards = {
      slots: shards.slots,
      inspected: shards.inspected,
      cleansed: shards.cleansed,
      drained: shards.drained,
    };
  }
  const bd = BraindanceStateSchema.parse(stateOf(world, "braindance"));
  if (enabled("braindance") || bd.active !== null) {
    result.braindance = {
      active: bd.active,
      discoveries: bd.discoveries.slice(-8),
    };
  }
  const sidegigs = SidegigsStateSchema.parse(stateOf(world, "sidegigs"));
  if (sidegigs.active !== null || enabled("sidegigs")) {
    result.sidegigs = sidegigs;
  }
  const ncpd = NcpdStateSchema.parse(stateOf(world, "ncpd"));
  if (ncpd.alerts.length > 0) {
    result.ncpdAlerts = ncpd.alerts.map(({ id, label, location, district, reward }) => ({
      id,
      label,
      location,
      district,
      reward,
    }));
  }
  const arcs = ArcsStateSchema.parse(stateOf(world, "arcs"));
  const openArcEntries = Object.entries(arcs.arcs).flatMap(([npcId, arc]) =>
    Object.entries(arc.concerns)
      .filter(([, c]) => c.onset !== null && c.status !== "resolved")
      .map(([concern, c]) => ({ npc: npcId, concern, status: c.status })),
  );
  if (openArcEntries.length > 0 || enabled("arcs")) {
    result.arcs = openArcEntries;
  }
  const nemesis = NemesisStateSchema.parse(stateOf(world, "nemesis"));
  if (nemesis.nemeses.length > 0 || nemesis.recent !== null) {
    result.nemesis = {
      active: nemesis.nemeses.map(({ npc, name, how, known }) => ({ npc, name, how, known })),
      ...(nemesis.recent ? { recentFoes: nemesis.recent.foes } : {}),
    };
  }
  const parts = Object.entries(chrome.parts).filter(
    ([id, part]) => part.holder === "player" || mentioned(id) || related(part),
  );
  if (parts.length) result.cyberwareParts = Object.fromEntries(parts);
  const merchants = Object.entries(inventory.merchants)
    .filter(([id]) => mentioned(id))
    .map(([id, m]) => [id, { open: m.open, stock: m.stock }] as const);
  if (merchants.length) result.merchants = Object.fromEntries(merchants);
  const jobs = JobsStateSchema.parse(stateOf(world, "jobs")).jobs.filter(
    (job) =>
      job.status === "active" ||
      job.status === "offered" ||
      related(job) ||
      job.paymentHeld > 0 ||
      (job.paymentTotal !== null && (job.paid ?? 0) < job.paymentTotal),
  );
  if (jobs.length) result.jobs = jobs;
  // replyTo 优先于最近消息窗口；历史记录不能恢复已封禁的联络权限。
  const messages = phone.messages.filter(
    (message, index) =>
      message.id === replyTo || related(message) || index >= phone.messages.length - 5,
  );
  if (messages.length > 0) result.messages = messages;
  if (view.calls.incoming || view.calls.history.length) result.calls = view.calls;
  if (enabled("factions")) {
    const factions = FactionsStateSchema.parse(stateOf(world, "factions"));
    result.factions = {
      stances: factions.stances,
      ...(factions.membership
        ? {
            membership: {
              faction: factions.membership.faction,
              rank: factions.membership.rank,
            },
          }
        : {}),
    };
  }
  if (enabled("trauma")) {
    const trauma = TraumaStateSchema.parse(stateOf(world, "trauma"));
    result.trauma = {
      tier: trauma.tier,
      paidUntil: trauma.paidUntil,
      balanceDue: trauma.balanceDue,
    };
  }
  return { profile: JSON.stringify(profileObj), live: JSON.stringify(result) };
}

/** 仅展开核验所需的当前账目，不把幕后动机当成已发生事实。 */
function npcFacts(
  npc: Npc,
  all: Readonly<Record<string, Npc>>,
  world: WorldState,
  data: Readonly<Record<string, unknown>>,
): string {
  const clock = WorldClockStateSchema.parse(stateOf(world, "world"));
  const vitals = currentVitals(npc, data, world.time);
  const lines = [
    `- ${cardIdentity(npc)}；${npc.following && npc.alive ? "同行" : onStage(npc, clock) ? "在场" : "不在场"}；${npc.met ? "已见过" : "尚未见过"}`,
  ];
  const identity = identityFacts(npc);
  if (identity) lines.push(identity);
  if (!npc.alive)
    lines.push(
      `  死亡事实：${npc.offscreenDeath?.cause ?? "已死"}；${npc.offscreenDeath && npc.offscreenDeath.knownAt === null ? "幕后，玩家尚未知死讯；获知须有正文/消息证据" : "玩家已知"}`,
    );
  lines.push(
    `  位置：实际 ${npc.location ?? "未知"}（后台，不自动公开）；玩家最后确认 ${npc.lastKnownLocation ?? "未知"}`,
  );
  const outfit = currentOutfit(npc);
  if (outfit) lines.push(`  当前穿着：${outfit}`);
  if (
    !npc.canon &&
    (npc.look.startsWith(NPC_UNDECIDED_PREFIX) || npc.voice.startsWith(NPC_UNDECIDED_PREFIX))
  ) {
    lines.push("  档案未定型：本轮正式出场时按实际表现更新原人物字段。");
  }
  // 不展开物品/义体能力长文；currentVitals 同原人物卡按现在时刻排除已康复创口。
  lines.push(
    `  身体核验：${JSON.stringify({
      condition: vitals.condition,
      injuries: vitals.injuries,
      symptoms: vitals.symptoms,
      scannedAt: vitals.scannedAt,
      gear: npc.body?.gear ?? [],
      cyberware: npc.body?.cyberware ?? [],
      ...(npc.behaviorChips ? { behaviorChips: npc.behaviorChips } : {}),
    })}`,
  );
  if (npc.relation) lines.push(`  与玩家关系：${npc.relation.text}`);
  if (npc.ties.length)
    lines.push(
      `  人物关系：${npc.ties
        .map(
          (tie) =>
            `${all[tie.id]?.name ?? tie.id}［${tie.id}］：${tie.text}（${tie.open ? "公开关系" : "私下关系"}；${tie.playerKnown ? "玩家已确认" : "玩家尚未知晓"}${all[tie.id]?.alive === false ? "；对方已死是后台事实，不代表此人获知" : ""}）`,
        )
        .join("；")}`,
    );
  if (npc.known.length)
    lines.push(
      `  玩家已知（保留来源，不把自述/传闻当证实）：${npc.known
        .map((known) => `${known.text}（${KNOWN_SOURCE_LABELS[known.source]}，${known.at}）`)
        .join("；")}`,
    );
  const debts = npc.ledger.flatMap((entry, index) =>
    entry.settledAt === null
      ? [`#${index + 1} ${LEDGER_KIND_LABELS[entry.kind]}：${entry.text}`]
      : [],
  );
  if (debts.length) lines.push(`  未结人情和仇（沿用原序号）：${debts.join("；")}`);
  if (npc.memories.length) lines.push(`  共同记忆（已记过不重复）：${npc.memories.join("；")}`);
  if (npc.doing) lines.push(`  幕后近况（不等于玩家已知）：${npc.doing.text}`);
  if (npc.knownDoing) lines.push(`  已公开近况：${npc.knownDoing.text}`);
  return lines.join("\n");
}

/**
 * extract 用原始相关账本替代叙事/UI 状态长文，保留进行中事实、引用旧记录、已结算操作、锚点与报价。
 * 替换：旁白全人物列表/固定街坊演出卡 → 本轮点名对象、最多 30 项补充及相关人物核验字段。
 * 省略：表演长相/口吻/样本/生平、非相关人物、物件能力展开；narrate 仍走原 situation。
 */
export function auxiliaryContext(
  world: WorldState,
  records: readonly LogRecord[],
  view: NarrativeView,
  plan: NarratorPlan,
  extras: PromptExtras,
  text = plan.input.text,
  includeNpcProfiles = false,
  modules?: ReadonlySet<string>,
  speakers: ReadonlySet<string> = new Set(),
): string[] {
  const data = extras.data ?? {};
  const context = extras.context ?? turnContext(world, records, plan.input);
  const referenced = new Set([...context.mentioned, ...speakers]);
  const candidates = auxiliaryEntityCandidates(
    world,
    view,
    data,
    text,
    new Set([...context.referenced, ...speakers]),
  );
  const npcs = NpcStateSchema.parse(stateOf(world, "npc")).npcs;
  const fixed = NpcCardSchema.array().safeParse(data.everydayPeople);
  const cards = fixed.success
    ? new Map(fixed.data.map((card) => [card.id, card]))
    : new Map<string, NpcCard>();
  const clock = WorldClockStateSchema.parse(stateOf(world, "world"));
  const query = foldEntityAlias(text);
  const people = candidates
    .filter((candidate) => candidate.kind === "npc")
    .flatMap((candidate) => {
      const npc = npcs[candidate.id];
      if (npc) {
        const involved =
          referenced.has(npc.id) ||
          addressed(query, npc) ||
          (npc.following && npc.alive) ||
          (npc.met && npc.lastSeenAt !== null && npc.lastSeenAt >= clock.sceneStartedAt);
        return involved ? [npcFacts(npc, npcs, world, data)] : [];
      }
      const card = cards.get(candidate.id);
      if (!card || !addressed(query, card)) return [];
      if (includeNpcProfiles) {
        return [
          `- 固定街坊建卡资料（尚未正式接触，不代表玩家已知；实质来往用 existingCard 引入原卡）：${JSON.stringify(card)}`,
        ];
      }
      return [
        `- ${cardIdentity(card)}；固定街坊，尚未建卡，不代表在场或玩家已认识。实际出场用 existingCard 引入原卡。`,
      ];
    });
  const snapshot = settlementFacts(
    world,
    view,
    data,
    text,
    candidates,
    plan.input.replyTo,
    modules,
  );
  const parts = [
    `【角色与长期档案】\n${snapshot.profile}`,
    `【结算前快照】\n${snapshot.live}`,
    ...registry.sections({
      world,
      data: extras.data,
      input: { text: plan.input.text },
      stage: "extract",
      npcMentionText: text,
    }),
    `【本轮已有实体候选（明确引用及最多 ${AUXILIARY_ENTITY_LIMIT} 项补充）】\n仅身份索引；未列≠不存在，不证明持有/在场/知情/成交。\n${
      entityRows(candidates, query) || "（没有相关候选）"
    }`,
    ...(people.length
      ? [
          `【辅助人物核验】\n仅展开本轮点名/称呼、同行与本场实际来往的人；身份索引里的其他人不代表消失。关系并非情报渠道；后台位置/近况/死亡/身份不自动公开。已有身份沿用，不因未展开而另建卡。\n${people.join("\n")}`,
        ]
      : []),
  ];
  const life = EverydayLifeSchema.safeParse(data.everydayLife);
  const candidateIds = new Set(
    candidates.filter((candidate) => candidate.kind === "npc").map((candidate) => candidate.id),
  );
  const localServices = life.success
    ? life.data
        .filter(
          (row) => row.location === clock.location || row.people.some((id) => candidateIds.has(id)),
        )
        .map((row) => ({
          id: row.id,
          location: row.location,
          note: row.note,
          services: row.services,
        }))
    : [];
  if (localServices.length)
    parts.push(
      `【相关街坊与参考服务】\n${JSON.stringify(localServices)}\n仅参考，不代表当前成交、扣款或行为芯片已开启。`,
    );
  const ui = uiActionsSection(records, "extract", context.actions);
  if (ui) parts.push(ui);
  const market = merchantContext(view, text);
  if (market) parts.push(market);
  const memory = sceneMemoryContext(
    world,
    text,
    context.requiredAnchors(extras.recalled ?? []),
  )?.text;
  if (memory) parts.push(memory);
  return parts;
}
