import type { SemanticAction } from "./index";

/** 已发布的规则请求身份与顺序；运行时所有者重组不改变模型枚举。 */
export const SEMANTIC_RULE_DOMAINS = [
  "cyberpsychosis",
  "economy",
  "places",
  "npcs",
  "adult-services",
  "factions",
  "commerce",
  "city",
  "logistics",
  "merchant",
  "gunsmith",
  "health",
  "reputation",
  "habits",
  "flashback",
  "stealth",
  "combat",
  "jobs",
  "cyberware",
  "events",
  "heat",
  "tension",
  "phone",
  "hacking",
  "ncpd",
  "travel",
  "trauma",
  "safehouse",
  "suppressant",
  "sidegigs",
  "notes",
  "chronicle",
  "nemesis",
  "arcs",
  "threads",
  "shards",
  "braindance",
] as const;

type PayloadAdapter = (payload: unknown) => unknown;

export interface SemanticCommandBinding {
  readonly action: SemanticAction;
  readonly type: string;
  readonly domain: string;
  readonly field: string;
  readonly npc: boolean;
  readonly multiple: boolean;
  readonly detached: boolean;
  toKernel: PayloadAdapter;
  fromKernel: PayloadAdapter;
}

interface BindingOptions {
  readonly npc?: boolean;
  readonly single?: boolean;
  readonly detached?: boolean;
  readonly toKernel?: PayloadAdapter;
  readonly fromKernel?: PayloadAdapter;
}

function identityPayload(payload: unknown): unknown {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload))
    throw new Error("语义动作必须编译为明确的指令字段对象");
  return payload;
}

/** 模型字段身份与内核 type 分别声明；字段重命名由此处双向适配，不回写模型 schema。 */
export function bindSemanticCommand(
  action: SemanticAction,
  type: string,
  options: BindingOptions = {},
): SemanticCommandBinding {
  const at = action.indexOf(".");
  return {
    action,
    type,
    domain: action.slice(0, at),
    field: action.slice(at + 1),
    npc: options.npc === true,
    multiple: options.single !== true,
    detached: options.detached === true,
    toKernel: options.toKernel ?? identityPayload,
    fromKernel: options.fromKernel ?? identityPayload,
  };
}

/** 显式编译绑定；所有权或命令改名不能自动更改已发布的模型语义契约。 */
export const SEMANTIC_COMMAND_BINDINGS: readonly SemanticCommandBinding[] = [
  bindSemanticCommand("humanity.neural", "humanity"),
  bindSemanticCommand("economy.loot", "loot"),
  bindSemanticCommand("world.advance", "world"),
  bindSemanticCommand("world.deadlines", "deadline"),
  bindSemanticCommand("npc.create", "npc", { npc: true, single: true, detached: true }),
  bindSemanticCommand("npc.profile", "npcUpdate", { npc: true, single: true, detached: true }),
  bindSemanticCommand("npc.met", "meet", { npc: true, single: true, detached: true }),
  bindSemanticCommand("npc.memories", "memory", { npc: true, detached: true }),
  bindSemanticCommand("npc.death", "npcDeath", { npc: true, single: true }),
  bindSemanticCommand("npc.doing", "doing", { npc: true, single: true, detached: true }),
  bindSemanticCommand("npc.relation", "relation", { npc: true, single: true, detached: true }),
  bindSemanticCommand("npc.outfit", "npcOutfit", { npc: true, single: true, detached: true }),
  bindSemanticCommand("npc.tie", "tie"),
  bindSemanticCommand("npc.ledger", "ledger", { npc: true, detached: true }),
  bindSemanticCommand("npc.settledLedgers", "ledgerSettle", { npc: true, detached: true }),
  bindSemanticCommand("npc.knowledge", "learn", { npc: true, detached: true }),
  bindSemanticCommand("npc.injuries", "npcHurt", { npc: true }),
  bindSemanticCommand("npc.healing", "npcHeal", { npc: true }),
  bindSemanticCommand("npc.gear", "npcGear", { npc: true }),
  bindSemanticCommand("npc.cyberware", "npcChrome", { npc: true }),
  bindSemanticCommand("npc.neural", "npcHumanity", { npc: true }),
  bindSemanticCommand("npc.scan", "npcScan", { npc: true, single: true, detached: true }),
  bindSemanticCommand("npc.behavior", "npcBehavior", { npc: true }),
  bindSemanticCommand("npc.companion", "npcCompanion", { npc: true, single: true, detached: true }),
  bindSemanticCommand("factions.faction", "faction"),
  bindSemanticCommand("commerce.offer", "commerce.offer"),
  bindSemanticCommand("commerce.withdraw", "commerce.withdraw"),
  bindSemanticCommand("commerce.service", "commerce.service"),
  bindSemanticCommand("city.rumorHeard", "rumorHeard"),
  bindSemanticCommand("logistics.route", "logistics.route"),
  bindSemanticCommand("inventory.items", "item"),
  bindSemanticCommand("inventory.holding", "weaponHold"),
  bindSemanticCommand("inventory.transactions", "trade"),
  bindSemanticCommand("inventory.gunsmith", "gunsmith"),
  bindSemanticCommand("inventory.shopBusiness", "shopBusiness"),
  bindSemanticCommand("inventory.shopOrder", "shopOrder"),
  bindSemanticCommand("health.injuries", "damage"),
  bindSemanticCommand("health.healing", "heal"),
  bindSemanticCommand("health.healthCondition", "healthCondition"),
  bindSemanticCommand("character.reputation", "reputation"),
  bindSemanticCommand("character.habit", "habit"),
  bindSemanticCommand("character.flashback", "flashback"),
  bindSemanticCommand("stealth.alert", "alert"),
  bindSemanticCommand("combat.combat", "combat"),
  bindSemanticCommand("jobs.offers", "jobOffer"),
  bindSemanticCommand("jobs.accepted", "jobAccept"),
  bindSemanticCommand("jobs.notes", "jobNote"),
  bindSemanticCommand("jobs.crew", "jobCrew"),
  bindSemanticCommand("jobs.outcomes", "jobEnd"),
  bindSemanticCommand("jobs.payments", "jobPayment"),
  bindSemanticCommand("cyberware.cyberware", "cyberware"),
  bindSemanticCommand("cyberware.clinic", "cyberware.clinic"),
  bindSemanticCommand("cyberware.part", "cyberware.part"),
  bindSemanticCommand("cyberware.service", "cyberware.service"),
  bindSemanticCommand("cyberware.supply", "cyberware.supply"),
  bindSemanticCommand("cyberware.behavior", "cyberware.behavior"),
  bindSemanticCommand("heat.event", "event"),
  bindSemanticCommand("heat.heat", "heat"),
  bindSemanticCommand("heat.bounty", "bounty"),
  bindSemanticCommand("tension.tension", "tension"),
  bindSemanticCommand("phone.phoneContact", "phoneContact"),
  bindSemanticCommand("hacking.hack", "hack"),
  bindSemanticCommand("hacking.breach", "breach"),
  bindSemanticCommand("hacking.dive", "dive"),
  bindSemanticCommand("hacking.npcHack", "npcHack"),
  bindSemanticCommand("hacking.deckLoad", "deckLoad"),
  bindSemanticCommand("ncpd.ncpd", "ncpd"),
  bindSemanticCommand("travel.vehicle", "vehicle"),
  bindSemanticCommand("trauma.trauma", "trauma"),
  bindSemanticCommand("safehouse.itemPlace", "itemPlace"),
  bindSemanticCommand("safehouse.home", "home"),
  bindSemanticCommand("psychosis.suppressant", "suppressant"),
  bindSemanticCommand("psychosis.episode", "episode"),
  bindSemanticCommand("psychosis.lostControl", "lostControl"),
  bindSemanticCommand("sidegigs.sidegig", "sidegig"),
  bindSemanticCommand("notes.note", "note"),
  bindSemanticCommand("notes.noteDone", "noteDone"),
  bindSemanticCommand("chronicle.chronicle", "chronicle"),
  bindSemanticCommand("nemesis.nemesis", "nemesis"),
  bindSemanticCommand("arcs.arc", "arc"),
  bindSemanticCommand("threads.thread", "thread"),
  bindSemanticCommand("threads.threadTold", "threadTold"),
  bindSemanticCommand("shards.shard", "shard"),
  bindSemanticCommand("shards.chip", "chip"),
  bindSemanticCommand("braindance.braindance", "braindance"),
];
