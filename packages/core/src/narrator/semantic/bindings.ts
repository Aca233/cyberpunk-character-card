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

export const REQUIRED_RECEIPT_KINDS = [
  "offer",
  "presence",
  "registration",
  "reinforcement",
] as const;
export type RequiredReceiptKind = (typeof REQUIRED_RECEIPT_KINDS)[number];

export const REQUIRED_RECEIPT_POLICIES = {
  offer: {
    label: "报价",
    fallback: "报价条款或实物未通过校验",
    allowActionBlocked: false,
  },
  presence: {
    label: "现场人物",
    fallback: "人物建卡或现场出场未通过校验",
    allowActionBlocked: false,
  },
  registration: {
    label: "新物件",
    fallback: "新物件定义、来源或实物归属未通过校验",
    allowActionBlocked: true,
  },
  reinforcement: {
    label: "增援",
    fallback: "增援的来源、呼叫、抵达或取消未通过校验",
    allowActionBlocked: true,
  },
} as const satisfies Record<
  RequiredReceiptKind,
  { readonly label: string; readonly fallback: string; readonly allowActionBlocked: boolean }
>;

export const BACKUP_RECEIPT_FIELDS = [
  "backupCause",
  "cancelBackupReason",
  "backupArrived",
  "triggerBackupInMinutes",
] as const;

export interface SemanticCommandBinding {
  readonly action: SemanticAction;
  readonly type: string;
  readonly domain: string;
  readonly field: string;
  readonly npc: boolean;
  readonly multiple: boolean;
  readonly detached: boolean;
  /** 新结算与断点恢复共用的必需成功回执；不由指令顺序或 detached 猜测。 */
  readonly requiredReceipt?: RequiredReceiptKind;
  readonly requiredReceiptWhen?: "definition" | "backup";
  toKernel: PayloadAdapter;
  fromKernel: PayloadAdapter;
}

interface BindingOptions {
  readonly npc?: boolean;
  readonly single?: boolean;
  readonly detached?: boolean;
  readonly requiredReceipt?: RequiredReceiptKind;
  readonly requiredReceiptWhen?: "definition" | "backup";
  readonly toKernel?: PayloadAdapter;
  readonly fromKernel?: PayloadAdapter;
}

function identityPayload(payload: unknown): unknown {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload))
    throw new Error("语义动作必须编译为明确的指令字段对象");
  return payload;
}

/** 模型协议用 null 表示没有合适肖像，领域卡面通过省略可选字段表达。 */
function npcCreateToKernel(payload: unknown): unknown {
  const value = identityPayload(payload) as Record<string, unknown>;
  if (value.portraitId !== null) return value;
  const { portraitId: _portraitId, ...rest } = value;
  return rest;
}

function npcCreateFromKernel(payload: unknown): unknown {
  const value = identityPayload(payload) as Record<string, unknown>;
  return { ...value, portraitId: value.portraitId ?? null };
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
    ...(options.requiredReceipt === undefined ? {} : { requiredReceipt: options.requiredReceipt }),
    ...(options.requiredReceiptWhen === undefined
      ? {}
      : { requiredReceiptWhen: options.requiredReceiptWhen }),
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
  bindSemanticCommand("npc.create", "npc", {
    npc: true,
    single: true,
    detached: true,
    requiredReceipt: "presence",
    toKernel: npcCreateToKernel,
    fromKernel: npcCreateFromKernel,
  }),
  bindSemanticCommand("npc.profile", "npcUpdate", { npc: true, single: true, detached: true }),
  bindSemanticCommand("npc.met", "meet", {
    npc: true,
    single: true,
    detached: true,
    requiredReceipt: "presence",
  }),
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
  bindSemanticCommand("commerce.offer", "commerce.offer", { requiredReceipt: "offer" }),
  bindSemanticCommand("commerce.withdraw", "commerce.withdraw"),
  bindSemanticCommand("commerce.service", "commerce.service"),
  bindSemanticCommand("city.rumorHeard", "rumorHeard"),
  bindSemanticCommand("logistics.route", "logistics.route"),
  bindSemanticCommand("inventory.items", "item", {
    requiredReceipt: "registration",
    requiredReceiptWhen: "definition",
  }),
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
  bindSemanticCommand("tension.tension", "tension", {
    requiredReceipt: "reinforcement",
    requiredReceiptWhen: "backup",
  }),
  bindSemanticCommand("phone.phoneContact", "phoneContact"),
  bindSemanticCommand("hacking.hack", "hack"),
  bindSemanticCommand("hacking.breach", "breach"),
  bindSemanticCommand("hacking.dive", "dive"),
  bindSemanticCommand("hacking.npcHack", "npcHack"),
  bindSemanticCommand("hacking.deckLoad", "deckLoad"),
  bindSemanticCommand("ncpd.ncpd", "ncpd"),
  bindSemanticCommand("travel.vehicle", "vehicle"),
  bindSemanticCommand("trauma.trauma", "trauma"),
  bindSemanticCommand("safehouse.itemPlace", "itemPlace", {
    requiredReceipt: "registration",
    requiredReceiptWhen: "definition",
  }),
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

const requiredReceipts = new Map(
  SEMANTIC_COMMAND_BINDINGS.flatMap(({ type, requiredReceipt }) =>
    requiredReceipt === undefined ? [] : [[type, requiredReceipt] as const],
  ),
);
const conditionalReceipts = new Map(
  SEMANTIC_COMMAND_BINDINGS.flatMap(({ type, requiredReceiptWhen }) =>
    requiredReceiptWhen === undefined ? [] : [[type, requiredReceiptWhen] as const],
  ),
);

export function requiredReceiptKind(type: string): RequiredReceiptKind | undefined {
  return requiredReceipts.get(type);
}

/** Type policy stays queryable without turning an omitted raw payload into a receipt claim. */
export function commandRequiresReceipt(command: unknown, kind: RequiredReceiptKind): boolean {
  if (typeof command !== "object" || command === null || Array.isArray(command)) return false;
  const raw = command as Record<string, unknown>;
  if (typeof raw.type !== "string" || requiredReceiptKind(raw.type) !== kind) return false;
  switch (conditionalReceipts.get(raw.type)) {
    case "definition":
      return raw.definition != null;
    case "backup":
      return BACKUP_RECEIPT_FIELDS.some((field) => raw[field] != null);
    default:
      return true;
  }
}
