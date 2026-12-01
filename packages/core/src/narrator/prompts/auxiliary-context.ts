import { stateOf } from "../../domains";
import type { PlayerView } from "../../game";
import type { LogRecord } from "../../kernel/turnlog";
import type { WorldState } from "../../kernel/world";
import { arcCatalog, arcOf, arcUnlocked, concernOf } from "../../systems/arcs/apply";
import { ArcsStateSchema } from "../../systems/arcs/schema";
import { CombatStateSchema } from "../../systems/combat";
import { CommerceStateSchema } from "../../systems/commerce/schema";
import { cyberwareCatalog, ripperdocList } from "../../systems/cyberware";
import { CyberwareStateSchema } from "../../systems/cyberware/schema";
import { quickhackCatalog } from "../../systems/hacking";
import { HackingStateSchema } from "../../systems/hacking/schema";
import { HealthStateSchema } from "../../systems/health/schema";
import { HeatStateSchema } from "../../systems/heat/schema";
import { HumanityStateSchema } from "../../systems/humanity/schema";
import {
  InventoryStateSchema,
  itemCatalog,
  shopList,
  withMerchants,
} from "../../systems/inventory";
import { JobsStateSchema } from "../../systems/jobs/schema";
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
import { StealthStateSchema } from "../../systems/stealth/schema";
import { TensionStateSchema } from "../../systems/tension/schema";
import { projectedThreads } from "../../systems/threads/query";
import {
  formatGameTime,
  locationCatalog,
  WorldClockStateSchema,
  withSavedPlaces,
} from "../../systems/world";
import { catalogNameAliases, foldEntityAlias } from "../entity-aliases";
import { merchantContext } from "../merchant-context";
import { canUseFastJudge } from "../pipeline/router";
import { sceneMemorySection } from "../scene-memory";
import { extractCatalogData } from "./catalogs";
import {
  type NarratorPlan,
  type PromptExtras,
  physicsSection,
  stateSummary,
  uiActionsSection,
} from "./context";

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

/**
 * 只输出身份及持有/位置事实，不输出能力文案。优先级为本轮点名、同行/在场、
 * 本场见过、玩家持有/已装、相关现货；无关目录不参与填充，任意目录顺序不影响结果。
 */
export function auxiliaryEntityCandidates(
  world: WorldState,
  view: PlayerView,
  data: Readonly<Record<string, unknown>>,
  text: string,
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
  const npcChrome = new Set<string>();
  const factsByItem = new Map<string, string[]>();
  const candidates = new Map<string, AuxiliaryEntityCandidate>();
  const add = (
    kind: AuxiliaryEntityCandidate["kind"],
    id: string,
    name: string,
    relevance = Number.POSITIVE_INFINITY,
    facts: readonly string[] = [],
    aliases: readonly string[] = catalogNameAliases(name),
  ) => {
    const priority = Math.min(relevance, mentionPriority(query, id, name, aliases));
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
    if (!here && mentionPriority(query, npc.id, npc.name, npcNamesOf(npc)) > 1) continue;
    for (const id of npc.body?.gear ?? []) {
      npcGear.add(id);
      factsByItem.set(id, [...(factsByItem.get(id) ?? []), `人物 ${npc.id} 持有`]);
    }
    for (const id of npc.body?.cyberware ?? []) npcChrome.add(id);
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
  const stockItems = new Set<string>();
  const stockChrome = new Set<string>();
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
      stockItems.add(id);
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
      stockChrome.add(id);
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
  for (const item of items.values()) {
    const object = inventory.objects[item.id];
    const held = currentItems.has(item.id);
    const facts = [...(factsByItem.get(item.id) ?? [])];
    if (held) facts.push("玩家持有");
    if (object) {
      facts.push(`持有人 ${object.holder}`, `来源 ${object.origin}`);
      if (object.location) facts.push(`位置 ${object.location}`);
      const base = object.weaponState?.baseId ?? object.baseId;
      if (base) facts.push(`基础型号 ${base}`);
      const mods = Object.values(object.weaponState?.mods ?? {}).filter(Boolean);
      if (mods.length) facts.push(`配件 ${mods.join("、")}`);
    }
    add(
      "item",
      item.id,
      item.name,
      held ? 5 : npcGear.has(item.id) ? 6 : stockItems.has(item.id) ? 8 : Number.POSITIVE_INFINITY,
      facts,
    );
  }
  for (const part of cyberwareCatalog(data).values())
    add(
      "cyberware",
      part.id,
      part.name,
      currentChrome.has(part.id)
        ? 5
        : npcChrome.has(part.id)
          ? 6
          : stockChrome.has(part.id)
            ? 8
            : Number.POSITIVE_INFINITY,
      currentChrome.has(part.id) ? ["玩家已装"] : [],
    );
  for (const hack of quickhackCatalog(data).values()) add("quickhack", hack.id, hack.name);
  for (const place of locationCatalog(withSavedPlaces(data, world)).values()) {
    add("place", place.id, place.name, place.id === clock.location ? 5 : Number.POSITIVE_INFINITY);
  }
  return [...candidates.values()]
    .sort(
      (a, b) => a.priority - b.priority || a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id),
    )
    .slice(0, AUXILIARY_ENTITY_LIMIT);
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
function entityRows(candidates: readonly AuxiliaryEntityCandidate[]): string {
  let prior = "";
  return candidates
    .flatMap((candidate, index) => {
      const aliases = candidate.aliases.filter((alias) => !candidate.name.includes(alias));
      const shared = candidate.kind === "npc" ? candidate.facts.slice(1).join("；") : "";
      const label = `${candidate.kind}${shared ? `（${shared}）` : ""}`;
      const newGroup = index === 0 || label !== prior;
      prior = label;
      const facts = candidate.kind === "npc" ? candidate.facts.slice(0, 1) : [];
      return [
        ...(newGroup ? [`${label}:`] : []),
        `${candidate.id}=${candidate.name}${aliases.length ? `（${aliases.join("/")}）` : ""}${facts.length ? `；${facts.join("；")}` : ""}`,
      ];
    })
    .join("\n");
}

/** 仅在原有保守 gate 已确认平常交流时使用；不形成第二套放宽准入的规则。 */
function fastState(world: WorldState, view: PlayerView, npcs: readonly Npc[]): string {
  const clock = WorldClockStateSchema.parse(stateOf(world, "world"));
  const factions = new Set(npcs.map((npc) => npc.faction));
  return [
    `时间：${formatGameTime(world.time)}；地点：${clock.location ?? "未知"}；场景 ${clock.scene}`,
    `玩家：${view.character.name ?? "未建档"}${view.character.brief ? `；${view.character.brief}` : ""}`,
    `旁人所见：${view.perceived}`,
    ...(view.ripperdocDebts.length ? [`已存财务债务：${JSON.stringify(view.ripperdocDebts)}`] : []),
    `相关势力：${JSON.stringify({
      membership: view.factions.membership,
      list: view.factions.list
        .filter((faction) => factions.has(faction.id) || faction.here)
        .map((faction) => ({
          id: faction.id,
          name: faction.name,
          attitude: faction.attitude,
          reason: faction.reason,
          wings: faction.wings.map((wing) => ({
            id: wing.id,
            name: wing.name,
            ...(wing.leaders.some((leader) => npcs.some((npc) => npc.id === leader.id))
              ? {
                  leaders: wing.leaders,
                  ruling: wing.ruling,
                  vacant: wing.vacant,
                  playerSide: wing.playerSide,
                }
              : {}),
          })),
          rulingWingName: faction.rulingWingName,
          playerWingName: faction.playerWingName,
        })),
    })}`,
    "代码已按当前世界核验为平常交流；这不豁免人物底线、知识边界或输入中遗漏的真实风险，发现须裁决的事实就 needsFullJudge:true。",
  ].join("\n");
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
 * 抽取是核验已发生事实，不是另一次叙事。这里保留当前原始账目、状态和本轮引用的旧记录，
 * 不重复 UI 文案、整城地点/商家目录、人物演出资料或内部全历史去重数组。
 * 关闭的命令不妨碍读取已有活跃事实；补域后按同一套相关性重新提供该域的核验账本。
 */
function settlementFacts(
  world: WorldState,
  view: PlayerView,
  data: Readonly<Record<string, unknown>>,
  text: string,
  candidates: readonly AuxiliaryEntityCandidate[],
  replyTo: number | undefined,
  commands?: ReadonlySet<string>,
): string {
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
  const enabled = (id: string) =>
    commands === undefined ||
    registry.rules.some(
      (module) => module.id === id && module.commands?.some((command) => commands.has(command)),
    );
  const read = (id: Parameters<typeof stateOf>[1]) => factsOf(stateOf(world, id));
  const clock = WorldClockStateSchema.parse(stateOf(world, "world"));
  const inventory = InventoryStateSchema.parse(stateOf(world, "inventory"));
  const health = HealthStateSchema.parse(stateOf(world, "health"));
  const chrome = CyberwareStateSchema.parse(stateOf(world, "cyberware"));
  const nonEmptyObj = (value: Record<string, unknown>) =>
    Object.keys(value).length > 0 ? value : undefined;
  const invPayload = Object.fromEntries(
    Object.entries({
      backpack: nonEmptyObj(inventory.backpack),
      clothing: nonEmptyObj(inventory.clothing),
      heldWeapons: inventory.heldWeapons !== null ? inventory.heldWeapons : undefined,
      healing: inventory.healing ?? undefined,
      grenade: inventory.grenade ?? undefined,
      parts: inventory.parts > 0 ? inventory.parts : undefined,
    }).filter(([, v]) => v !== undefined),
  );
  const chromePayload = Object.fromEntries(
    Object.entries({
      installed: chrome.installed.length > 0 ? chrome.installed : undefined,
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
      brokenChrome: health.brokenChrome.length > 0 ? health.brokenChrome : undefined,
    }).filter(([, v]) => v !== undefined),
  );
  const result: Record<string, unknown> = {
    time: world.time,
    at: formatGameTime(world.time),
    location: clock.location,
    scene: clock.scene,
    player: {
      name: view.character.name,
      ...(view.character.traits.length ? { sources: view.character.traits } : {}),
      ...(view.character.brief ? { brief: view.character.brief } : {}),
      ...(view.character.visual ? { visual: view.character.visual } : {}),
      ...(view.character.flashback ? { flashback: view.character.flashback } : {}),
      ...(view.character.pastFacts.length ? { pastFacts: view.character.pastFacts } : {}),
    },
    money: view.money.eddies,
    ...(Object.keys(invPayload).length > 0 ? { inventory: invPayload } : {}),
    ...(Object.keys(chromePayload).length > 0 ? { cyberware: chromePayload } : {}),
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
  if (humanity.symptoms.length || humanity.immunosuppressantUntil !== undefined)
    result.humanity = pickFacts(humanity, ["symptoms", "immunosuppressantUntil"]);
  const psychosis = PsychosisStateSchema.parse(stateOf(world, "psychosis"));
  if (
    enabled("cyberpsychosis") ||
    psychosis.episodeScene !== null ||
    psychosis.blackouts.some((entry) => entry.to === null)
  ) {
    result.psychosis = pickFacts(psychosis, ["episodeScene", "doses", "blackouts"]);
  }
  const hacking = HackingStateSchema.parse(stateOf(world, "hacking"));
  if (
    enabled("hacking") ||
    hacking.dive ||
    hacking.thermal.heat > 0 ||
    hacking.traceAlert ||
    hacking.activeEffects.length ||
    hacking.breachedTargets.length
  ) {
    result.hacking = pickFacts(hacking, [
      "deck",
      "programs",
      "ownedPrograms",
      "thermal",
      "breachedTargets",
      "activeEffects",
      "traceAlert",
      "dive",
    ]);
    const networks = hacking.breachedNetworks.filter(
      (entry) => enabled("hacking") || related(entry),
    );
    if (networks.length) result.breachedNetworks = networks;
  }
  const combat = CombatStateSchema.parse(stateOf(world, "combat"));
  if (combat.active) result.combat = combat.active;
  const loot = combat.groundLoot.filter(
    (entry) => entry.location === clock.location || related(entry),
  );
  if (loot.length) result.groundLoot = loot;
  if (enabled("combat") && combat.last) result.lastCombat = combat.last;
  for (const key of ["dead", "rumors", "footage"] as const) {
    const rows = combat[key].filter(related);
    if (rows.length) result[key] = rows;
  }
  const tension = TensionStateSchema.parse(stateOf(world, "tension"));
  const stealth = StealthStateSchema.parse(stateOf(world, "stealth"));
  for (const [id, sites] of [
    ["tension", tension.sites],
    ["stealth", stealth.sites],
  ] as const) {
    const selected = Object.entries(sites).filter(
      ([location]) => location === clock.location || mentioned(location),
    );
    if (selected.length) result[id] = Object.fromEntries(selected);
  }
  const heat = HeatStateSchema.parse(stateOf(world, "heat"));
  if (enabled("events") || heat.stars > 0) result.heat = heat;
  const commerce = CommerceStateSchema.parse(stateOf(world, "commerce"));
  const quotes = Object.values(commerce.quotes).filter(
    (quote) =>
      related(quote) ||
      (quote.status === "offered" && (quote.expiresAt === null || quote.expiresAt >= world.time)),
  );
  if (quotes.length) result.quotes = quotes;
  const sessions = Object.values(commerce.sessions).filter(
    (session) => related(session) || session.status === "active" || session.status === "paused",
  );
  if (sessions.length) result.serviceSessions = sessions;
  if (chrome.debts.length) result.debts = chrome.debts;
  const services = Object.values(chrome.services).filter(
    (service) =>
      related(service) || (service.status !== "completed" && service.status !== "cancelled"),
  );
  if (services.length) result.cyberwareOrders = services;
  const parts = Object.entries(chrome.parts).filter(
    ([id, part]) => part.holder === "player" || mentioned(id) || related(part),
  );
  if (parts.length) result.cyberwareParts = Object.fromEntries(parts);
  const merchants = Object.entries(inventory.merchants).filter(([id]) => mentioned(id));
  if (merchants.length) result.merchants = Object.fromEntries(merchants);
  const clinics = Object.entries(chrome.clinics).filter(([id]) => mentioned(id));
  if (clinics.length) result.clinics = Object.fromEntries(clinics);
  const supplyOrders = Object.entries(inventory.supplyOrders).filter(
    ([id, row]) => mentioned(id) || related(row),
  );
  if (supplyOrders.length) result.supplyOrders = Object.fromEntries(supplyOrders);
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
  const phone = PhoneStateSchema.parse(stateOf(world, "phone"));
  const messages = phone.messages.filter(
    (message, index) =>
      message.id === replyTo || related(message) || index >= phone.messages.length - 5,
  );
  const phonePayload = Object.fromEntries(
    Object.entries({
      contacts: nonEmptyObj(phone.contacts),
      blockedChannels: phone.blockedChannels.length > 0 ? phone.blockedChannels : undefined,
      messages: messages.length > 0 ? messages : undefined,
      calls: view.calls.incoming || view.calls.history.length ? view.calls : undefined,
    }).filter(([, v]) => v !== undefined),
  );
  if (Object.keys(phonePayload).length > 0) result.phone = phonePayload;
  const arcs = ArcsStateSchema.parse(stateOf(world, "arcs"));
  const npcs = NpcStateSchema.parse(stateOf(world, "npc")).npcs;
  const concerns = [...arcCatalog(data).values()].flatMap((seed) => {
    const card = npcs[seed.npc];
    if (!card) return [];
    const progress = arcOf(arcs, seed.npc);
    const active = Object.values(progress.concerns).some((entry) => entry.onset !== null);
    // 关闭且尚无本存档前因的种子不是待核验事实，同地身份索引不触发整套素材。
    if (!enabled("arcs") && !active) return [];
    if (!mentioned(seed.npc) && !active && !(enabled("arcs") && onStage(card, clock))) return [];
    return [
      {
        npc: seed.npc,
        unlocked: arcUnlocked(arcs, seed, card),
        concerns: seed.concerns.map((seedConcern) => ({
          id: seedConcern.id,
          title: seedConcern.title,
          trigger: seedConcern.trigger,
          ...concernOf(progress, seedConcern.id),
        })),
      },
    ];
  });
  if (concerns.length) result.arcs = concerns;
  const threads = projectedThreads(world);
  const district =
    clock.location === null ? undefined : locationCatalog(data).get(clock.location)?.district;
  const currentThreads = threads.threads.filter(
    (thread) =>
      enabled("threads") ||
      related(thread) ||
      mentioned(thread.owner) ||
      (district !== undefined && thread.district === district),
  );
  const closedThreads = threads.closed.filter(
    (thread) => related(thread) || mentioned(thread.owner),
  );
  if (currentThreads.length || closedThreads.length)
    result.threads = { current: currentThreads, closed: closedThreads };
  // 非本轮的场所/资产模板不注入；开放相应记账域时恢复真实状态供核验。
  for (const [module, operation] of [
    ["safehouse", "safehouse"],
    ["travel", "travel"],
    ["trauma", "trauma"],
    ["shards", "shards"],
    ["braindance", "braindance"],
    ["factions", "factions"],
  ] as const) {
    if (enabled(module)) result[operation] = read(operation);
  }
  return JSON.stringify(result);
}

/** fast 保留社会因果和知识边界；extract 保留当前核验账目，不把后台动机变成事实。 */
function npcFacts(
  npc: Npc,
  all: Readonly<Record<string, Npc>>,
  world: WorldState,
  data: Readonly<Record<string, unknown>>,
  stage: "judge" | "extract",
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
  if (stage === "judge") {
    lines.push(`  幕后诉求：${npc.want}`, `  幕后底线：${npc.limit}`);
    if (npc.secret)
      lines.push(`  幕后秘密（不等于玩家或其他 NPC 已知，无目击/消息来源不得公开）：${npc.secret}`);
    const temperaments = Array.isArray(data.fixerTemperaments)
      ? (data.fixerTemperaments as readonly {
          readonly id: string;
          readonly preferredStyle: string;
          readonly taboo: string;
        }[])
      : [];
    const temperament = temperaments.find(
      (entry) => entry.id === npc.id || (npc.id === "mr-hands" && entry.id === "hands"),
    );
    if (temperament)
      lines.push(
        `  中间人做派：偏好「${temperament.preferredStyle}」；忌讳「${temperament.taboo}」`,
      );
  }
  if (stage === "extract") {
    const outfit = currentOutfit(npc);
    if (outfit) lines.push(`  当前穿着：${outfit}`);
    if (
      !npc.canon &&
      (npc.look.startsWith(NPC_UNDECIDED_PREFIX) || npc.voice.startsWith(NPC_UNDECIDED_PREFIX))
    ) {
      lines.push(
        "  档案未定型：实际正式出场时用 npcUpdate 定型；本轮没有该字段则申请 npcs，不另建卡。",
      );
    }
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
 * fast 仅在原 gate 通过时用身份/地点/相关势力与债务短态，省略远方任务/心事/风声与物理长文；
 * 未通过 gate 时仍保留完整状态和物理门禁，不声称本轮已核验安全。
 * 替换：旁白全人物列表/固定街坊演出卡 → 本轮 ≤30 身份及相关人物核验字段。
 * 省略：表演长相/口吻/样本/生平、非相关人物、物件能力展开；narrate 仍走原 situation。
 */
export function auxiliaryContext(
  world: WorldState,
  records: readonly LogRecord[],
  view: PlayerView,
  plan: NarratorPlan,
  extras: PromptExtras,
  stage: "judge" | "extract",
  text = plan.input.text,
  includeNpcProfiles = false,
  commands?: ReadonlySet<string>,
  forceFast?: boolean,
): string[] {
  const data = extras.data ?? {};
  const fast = stage === "judge" && (forceFast ?? canUseFastJudge(world, plan.input, extras.data));
  const candidates = auxiliaryEntityCandidates(world, view, data, text).filter(
    (candidate) =>
      !fast || candidate.kind === "npc" || candidate.kind === "place" || candidate.priority <= 1,
  );
  const npcs = NpcStateSchema.parse(stateOf(world, "npc")).npcs;
  const fixed = NpcCardSchema.array().safeParse(data.everydayPeople);
  const cards = fixed.success
    ? new Map(fixed.data.map((card) => [card.id, card]))
    : new Map<string, NpcCard>();
  const clock = WorldClockStateSchema.parse(stateOf(world, "world"));
  const query = foldEntityAlias(text);
  const focused = candidates.some((candidate) => {
    const card = npcs[candidate.id] ?? cards.get(candidate.id);
    return candidate.kind === "npc" && card !== undefined && addressed(query, card);
  });
  const people = candidates
    .filter((candidate) => candidate.kind === "npc")
    .flatMap((candidate) => {
      const npc = npcs[candidate.id];
      if (npc) {
        const involved =
          addressed(query, npc) ||
          (npc.following && npc.alive) ||
          (npc.met && npc.lastSeenAt !== null && npc.lastSeenAt >= clock.sceneStartedAt) ||
          (stage === "judge" && !focused && onStage(npc, clock));
        return involved ? [npcFacts(npc, npcs, world, data, stage)] : [];
      }
      const card = cards.get(candidate.id);
      if (!card || !addressed(query, card)) return [];
      if (stage === "extract" && includeNpcProfiles) {
        return [
          `- 固定街坊建卡资料（尚未正式接触，不代表玩家已知；实质来往沿用 id，不重抽）：${JSON.stringify(card)}`,
        ];
      }
      return [
        `- ${cardIdentity(card)}；固定街坊，尚未建卡，不代表在场或玩家已认识。${stage === "judge" ? `\n  幕后诉求：${card.want}\n  幕后底线：${card.limit}${card.secret ? `\n  幕后秘密（不等于玩家或其他 NPC 已知）：${card.secret}` : ""}` : "实际需要建卡资料时申请 npcs。"}`,
      ];
    });
  const parts = [
    `【${stage === "extract" ? "结算前快照" : "当前状态"}】\n${
      fast
        ? fastState(
            world,
            view,
            candidates.flatMap((candidate) =>
              npcs[candidate.id] ? [npcs[candidate.id] as Npc] : [],
            ),
          )
        : stage === "extract"
          ? settlementFacts(world, view, data, text, candidates, plan.input.replyTo, commands)
          : stateSummary(world, records, extras.data)
    }`,
    ...registry
      .sections({
        world,
        data: extras.data,
        input: { text: plan.input.text },
        stage,
        npcMentionText: text,
      })
      .filter(
        (part) =>
          !part.startsWith("【人物】\n") &&
          !part.startsWith("【街坊与日常来往】\n") &&
          (stage !== "extract" ||
            ![
              "地点",
              "相关经营入口",
              "委托",
              "通讯录",
              "全息电话",
              "心事",
              "城里的动静",
              "街头传闻",
              "传闻里的你",
              "眼前与本区实时风声",
              "城中远方脉动",
            ].some((title) => part.startsWith(`【${title}】\n`))) &&
          (!fast ||
            ![
              "委托",
              "心事",
              "经营入口",
              "相关经营入口",
              "地点",
              "城里的动静",
              "街头传闻",
              "传闻里的你",
              "眼前与本区实时风声",
              "城中远方脉动",
            ].some((title) => part.startsWith(`【${title}】\n`))),
      ),
    `【本轮已有实体候选（最多 ${AUXILIARY_ENTITY_LIMIT} 项）】\n仅身份索引；未列≠不存在，不证明持有/在场/知情/成交。\n${
      entityRows(candidates) || "（没有相关候选）"
    }`,
    ...(people.length
      ? [
          `【辅助人物核验】\n仅展开本轮点名/称呼、同行与本场实际来往的人；身份索引里的其他人不代表消失。关系并非情报渠道；后台位置/近况/死亡/身份不自动公开。${stage === "judge" ? "若涉及未展开人物的利益或底线，写 needsFullJudge:true。" : "已有身份沿用，不因未展开而另建卡。"}\n${people.join("\n")}`,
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
  const ui = plan.input.mode === "ooc" ? undefined : uiActionsSection(records, stage);
  if (ui) parts.push(ui);
  const market = merchantContext(view, text);
  if (market) parts.push(market);
  const memory = sceneMemorySection(world, text);
  if (memory) parts.push(memory);
  if (stage === "judge") {
    const physics = fast ? undefined : physicsSection(world, extras.data, plan.input.text);
    if (physics) parts.push(`【物理与安防现状】\n${physics}`);
    if (extras.opening && view.totalTurns === 0) parts.push(`【开场】\n${extras.opening}`);
  }
  return parts;
}
