import { z } from "zod";
import { stateOf } from "../domains";
import { effectiveTurns, type LogRecord } from "../kernel/turnlog";
import type { WorldState } from "../kernel/world";
import { CityStateSchema } from "../systems/city";
import { combatRumorPublicFacts } from "../systems/combat";
import { CyberwareStateSchema, ripperdocList } from "../systems/cyberware";
import { FactionsStateSchema } from "../systems/factions";
import { InventoryStateSchema } from "../systems/inventory";
import { JobsStateSchema } from "../systems/jobs";
import { memoryRecords } from "../systems/memory";
import { NpcStateSchema } from "../systems/npc";
import { projectedThreads, ThreadCauseSchema } from "../systems/threads";
import { locationCatalog, WorldClockStateSchema, withSavedPlaces } from "../systems/world";
import { evidenceMatches } from "./evidence";

export const OffscreenCauseSchema = ThreadCauseSchema.describe(
  "source 引用共享世界脉动中的稳定来源 id；evidence 逐字引用该来源的事实片段，不能自编前因",
);

export type OffscreenCause = z.infer<typeof OffscreenCauseSchema>;

export interface WorldPulseFact {
  readonly id: string;
  readonly text: string;
  readonly layer: "world" | "public" | "private" | "player";
  /** 私人事实只由明确参与者掌握，不因模型读到就全城知道。 */
  readonly knowers: readonly string[];
  readonly district?: string;
  readonly spreading?: boolean;
}

export interface OffscreenWorldPulse {
  readonly facts: readonly WorldPulseFact[];
  readonly livingActors: readonly string[];
  readonly actorDistricts: Readonly<Record<string, string>>;
  readonly text: string;
}

export const OFFSCREEN_CAUSAL_RULES = `【共同事实与知情契约】
- 两路读取相同【共享世界脉动】；世界事实、公开版本、人物私人知情、玩家已确认互不等同。当前硬状态优先，过期正文不能复活死者、恢复已丢资产、重结委托或重复发奖。
- 每项局势、人物反应、关系、伤亡、新委托或主动联系填写 causes:[{source,evidence}]，引用脉动来源的逐字片段。日常生活可引用人物自身诉求/近况，动机仍由你判断；有前因不等于必有报复或变故，无合适变化就留空。
- 公开版本只能依据 public 来源或明确知情者主动披露；private 仅列出的知情人掌握，world 幕后真相没有默认传播者。player 是玩家亲历/已确认，也不等于所有 NPC 都知道。
- 私信/来电引用 private/world/player 来源时，发送者必须是该来源列明的知情人；有传播范围的公开风声仅到该城区，别区人物不能越区凭空听说。传闻仍是传闻。自己的隐情可主动告诉玩家，不能替他人泄密。
- 宏观与人物并行，本批另一通道尚未采纳的新结果不作前因；矛盾条目会被拒收并记原因。不得为这些反应改玩家现金、伤势或已有委托结算。`;

/** 两路共用、由批次预算约束的事实底稿；只读所有者，不另建事件账本。 */
export function buildOffscreenWorldPulse(
  world: WorldState,
  records: readonly LogRecord[] = [],
  data: Readonly<Record<string, unknown>> = {},
  through = Number.POSITIVE_INFINITY,
  track?: "macro" | "social",
): OffscreenWorldPulse {
  const facts: WorldPulseFact[] = [];
  const add = (
    id: string,
    text: string,
    layer: WorldPulseFact["layer"],
    knowers: readonly (string | null | undefined)[] = [],
    district?: string,
    spreading?: boolean,
  ) => {
    facts.push({
      id,
      text,
      layer,
      knowers: [...new Set(knowers.filter((id): id is string => Boolean(id)))],
      ...(district ? { district } : {}),
      ...(spreading === undefined ? {} : { spreading }),
    });
  };
  const city = CityStateSchema.parse(stateOf(world, "city") ?? {});
  const npcs = NpcStateSchema.parse(stateOf(world, "npc")).npcs;
  const cyberware = CyberwareStateSchema.parse(stateOf(world, "cyberware"));
  const places = locationCatalog(withSavedPlaces(data, world));
  const actorDistricts = Object.fromEntries(
    Object.values(npcs).flatMap((npc) => {
      const district = npc.location ? places.get(npc.location)?.district : undefined;
      return district ? [[npc.id, district]] : [];
    }),
  );
  const jobState = JobsStateSchema.parse(stateOf(world, "jobs"));
  const jobs = jobState.jobs;
  // 未结/欠款和最近收场均留足账目，避免“做完”被误当成“全部到账”。
  const important = jobs.filter(
    (job) =>
      ["active", "offered", "expired"].includes(job.status) ||
      (job.paymentTotal !== null && (job.paid ?? 0) < job.paymentTotal) ||
      job.crew.some((member) => member.status === "shorted"),
  );
  const since = track
    ? (city[track].lastAt ?? world.time)
    : Math.min(city.macro.lastAt ?? world.time, city.social.lastAt ?? world.time);
  const recentlyPaid = jobs.filter((job) => job.receipts.some((receipt) => receipt.at >= since));
  const selected = new Map(
    [...jobs.slice(-12), ...important, ...recentlyPaid].map((job) => [job.id, job]),
  );
  const relevantNpcs = new Set<string>();
  for (const job of selected.values()) {
    const knowers = [job.fixer, job.asker, ...job.crew.map((member) => member.npc)];
    for (const id of knowers) if (id) relevantNpcs.add(id);
    add(
      `job:${job.id}`,
      `${job.title}；状态 ${job.status}；雇主 ${job.client}；冲突 ${job.conflict}；结局 ${job.summary ?? "尚未收场"}；累计实收 ${job.paid ?? 0}；应付总额 ${job.paymentTotal ?? "未确定"}；待收 ${job.paymentTotal === null ? "未确定" : Math.max(0, job.paymentTotal - (job.paid ?? 0))}；玩家净得 ${job.settlement?.playerNet ?? "尚未结算"}；队员 ${job.crew.map((member) => `${member.npc} ${member.name} ${member.status}，约定${member.cutPercent}%，实收${member.paid ?? 0}`).join("；") || "无"}；已登记收款凭证 ${job.receipts.map((receipt) => `${receipt.receipt}@${receipt.at} 实收${receipt.paid}`).join("、") || "无"}`,
      "world",
    );
    add(
      `job-payer:${job.id}`,
      `${job.title}；状态 ${job.status}；约定报酬 ${job.paymentTotal ?? job.reward}；已支付 ${job.paid ?? 0}；结局 ${job.summary ?? "尚未收场"}`,
      "private",
      [job.fixer, job.asker],
    );
    for (const member of job.crew) {
      add(
        `job-crew:${job.id}:${member.npc}`,
        `${job.title}；搭档 ${member.name}；约定分成 ${member.cutPercent}%；本人实收 ${member.paid ?? 0}；本人结算状态 ${member.status}`,
        "private",
        [member.npc],
      );
    }
  }
  const creditors = new Map(ripperdocList(data, cyberware).map((doc) => [doc.id, doc]));
  const debtAccounts = new Map<string, typeof cyberware.debts>();
  for (const debt of cyberware.debts) {
    const account = debtAccounts.get(debt.doc) ?? [];
    account.push(debt);
    debtAccounts.set(debt.doc, account);
  }
  for (const [id, debts] of [...debtAccounts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const definition = creditors.get(id);
    // 账主是明确登记的债权医生；其他当班人员、同行和势力成员不自动掌握私账。
    const creditor =
      definition?.keeperNpc ??
      ((definition?.serviceNpcs.length ?? 0) === 0 && npcs[id] ? id : undefined);
    if (creditor && npcs[creditor]) relevantNpcs.add(creditor);
    const entries = [...debts].sort(
      (a, b) =>
        (a.due ?? Number.POSITIVE_INFINITY) - (b.due ?? Number.POSITIVE_INFINITY) ||
        a.amount - b.amount ||
        (a.deadline ?? "").localeCompare(b.deadline ?? ""),
    );
    add(
      `clinic-debt:${id}`,
      `${definition?.name ?? debts[0]?.docName ?? id}的玩家欠款；尚欠总额 ${debts.reduce((sum, debt) => sum + debt.amount, 0)} 欧元；${entries.map((debt) => `${debt.amount} 欧元，${debt.due === null ? "未约定还款期限，不能声称逾期" : `到期 ${debt.due}，${debt.due <= world.time ? "已到期未还" : "尚未到期"}`}，期限记录 ${debt.deadline ?? "无"}`).join("；")}`,
      "private",
      creditor && npcs[creditor] ? [creditor] : [],
    );
  }
  const threads = projectedThreads(world);
  for (const thread of [...threads.threads, ...threads.closed.slice(-4)]) {
    if (thread.owner) relevantNpcs.add(thread.owner);
    add(
      `thread:${thread.id}`,
      `${thread.title}；状态 ${thread.status}；主人 ${thread.owner ?? "无"}；目标 ${thread.want}；阶段 ${thread.stage}；真实事实 ${thread.body}；到期 ${thread.dueAt}；已核验前因 ${thread.causes.map((cause) => `${cause.source}「${cause.evidence}」`).join("；") || "未登记"}`,
      "world",
    );
    if (thread.owner)
      add(
        `thread-intent:${thread.id}`,
        `${thread.title}；主事者 ${thread.owner}；本人目标 ${thread.want}`,
        "private",
        [thread.owner],
      );
    for (const [index, step] of thread.steps.entries()) {
      if (step.kind !== "move" || !step.news) continue;
      add(
        `thread-public:${thread.id}:${step.at}:${index}`,
        `${thread.title}：${step.news}；${step.told ? "玩家已听说" : "玩家尚未听说"}`,
        "public",
      );
    }
  }
  for (const rumor of city.rumors.slice(-8)) {
    add(
      `rumor:${rumor.id}`,
      `街上传闻：${rumor.text}`,
      "public",
      [],
      rumor.reach === "city" ? undefined : rumor.district,
    );
  }
  for (const rumor of combatRumorPublicFacts(world)) {
    add(
      rumor.id,
      `${rumor.text}；${rumor.spreading ? "仍在传播" : "仅为已到本区的旧说法，不再新增扩散"}`,
      "public",
      [],
      rumor.district,
      rumor.spreading,
    );
  }
  for (const bulletin of city.bulletins.slice(-4)) {
    add(`bulletin:${bulletin.id}`, `${bulletin.title}：${bulletin.text}`, "public");
  }
  const selectedNpcs = new Map(
    [
      ...Object.values(npcs)
        .filter((npc) => npc.alive)
        .sort((a, b) => (a.doing?.at ?? -1) - (b.doing?.at ?? -1))
        .slice(0, 12),
      ...Object.values(npcs)
        .filter((npc) => npc.met || !npc.alive)
        .slice(-12),
      ...Object.values(npcs).filter((npc) => relevantNpcs.has(npc.id)),
    ].map((npc) => [npc.id, npc]),
  );
  for (const npc of selectedNpcs.values()) {
    add(
      `npc:${npc.id}`,
      `${npc.name}；${npc.alive ? "在世" : "已死"}；势力 ${npc.faction}；诉求 ${npc.want}；底线 ${npc.limit}；实际地点 ${npc.location ?? "未知"}；近况 ${npc.doing?.text ?? "暂无"}${npc.crisis ? `；危机 ${npc.crisis}` : ""}${npc.offscreenDeath ? `；场外死因 ${npc.offscreenDeath.cause}` : ""}`,
      "private",
      [npc.id],
    );
    if (npc.secret)
      add(`npc-secret:${npc.id}`, `${npc.name}的私人秘密：${npc.secret}`, "private", [npc.id]);
    for (const tie of npc.ties) {
      if (!npcs[tie.id]) continue;
      add(
        `npc-tie:${npc.id}:${tie.id}`,
        `${npc.name}眼中的${npcs[tie.id]?.name}：${tie.text}；${tie.open ? "对外公开的看法" : "本人私下看法，对方未必知道"}`,
        tie.open ? "public" : "private",
        [npc.id],
      );
    }
    const known = [npc.knownDoing?.text, ...npc.known.slice(-2).map((fact) => fact.text)].filter(
      Boolean,
    );
    if (known.length)
      add(`player-npc:${npc.id}`, `${npc.name}；玩家已确认：${known.join("；")}`, "player");
  }
  for (const fixer of Object.values(jobState.fixers)) {
    add(
      `fixer:${fixer.id}`,
      `${fixer.name}；已登记中间人，可按自身业务联系玩家或提供工作`,
      "private",
      [fixer.id],
    );
  }
  const inventory = InventoryStateSchema.parse(stateOf(world, "inventory"));
  for (const [id, merchant] of Object.entries(inventory.merchants)) {
    const knowers = [merchant.definition.keeperNpc, ...merchant.definition.serviceNpcs];
    add(
      `merchant:${id}`,
      `${merchant.definition.name}；地点 ${merchant.definition.location}；${merchant.open ? "营业" : "停业"}；经营原因 ${merchant.closureReason ?? "无变动"}`,
      "private",
      knowers,
    );
    add(
      `merchant-public:${id}`,
      `${merchant.definition.name}；地点 ${merchant.definition.location}；${merchant.open ? "营业" : "停业"}`,
      "public",
    );
  }
  for (const order of Object.values(inventory.supplyOrders).filter((order) =>
    ["pending", "delayed"].includes(order.status),
  )) {
    const shop = inventory.merchants[order.shop]?.definition;
    add(
      `supply:${order.id}`,
      `${order.shop}供货 ${order.item}×${order.quantity}；状态 ${order.status}；${order.delayReason ?? "未记录受阻"}；路径 ${order.route.join(" → ")}`,
      "private",
      [shop?.keeperNpc, ...(shop?.serviceNpcs ?? [])],
    );
  }
  for (const [id, clinic] of Object.entries(cyberware.clinics)) {
    add(
      `clinic:${id}`,
      `${clinic.definition.name}；${clinic.open ? "营业" : "停业"}；原因 ${clinic.reason}；人员 ${clinic.staff.join("、") || "无登记"}`,
      "private",
      clinic.staff,
    );
    add(
      `clinic-public:${id}`,
      `${clinic.definition.name}；地点 ${clinic.definition.location}；${clinic.open ? "营业" : "停业"}`,
      "public",
    );
  }
  for (const supply of Object.values(cyberware.supplies).filter((supply) =>
    ["pending", "blocked"].includes(supply.status),
  )) {
    add(
      `clinic-supply:${supply.id}`,
      `${supply.doc}供货；状态 ${supply.status}；原因 ${supply.reason}；路径 ${supply.route.join(" → ")}`,
      "private",
      cyberware.clinics[supply.doc]?.staff ?? [],
    );
  }
  const factions = FactionsStateSchema.parse(stateOf(world, "factions"));
  for (const [id, stance] of Object.entries(factions.stances)) {
    add(
      `faction:${id}`,
      `${id}对玩家 ${stance.attitude}；已成立原因 ${stance.reason}`,
      "world",
      Object.values(npcs)
        .filter((npc) => npc.faction === id)
        .map((npc) => npc.id),
    );
  }
  const clock = WorldClockStateSchema.parse(stateOf(world, "world"));
  for (const deadline of clock.deadlines.filter((deadline) => deadline.handledAt === null)) {
    add(
      `deadline:${deadline.id}`,
      `${deadline.label}；到期 ${deadline.due}；${deadline.due <= world.time ? "已到期" : "尚未到期"}`,
      "player",
    );
  }
  // 单轨只带自己未处理的历史，不能借另一轨暂停后的较小游标再次发出旧材料。
  const processedThrough = track
    ? city[track].processedThrough
    : Math.min(city.macro.processedThrough, city.social.processedThrough);
  // 未处理原因必须从最早完整回合进入分批预算，不能用“最近几轮”截断推进游标。
  for (const turn of effectiveTurns(memoryRecords(world, records)).filter(
    (turn) => turn.seq > processedThrough && turn.seq <= through && !turn.ooc && !turn.unsettled,
  )) {
    for (const [index, raw] of turn.commands.entries()) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const command = raw as Record<string, unknown>;
      const type = String(command.type);
      const isLegacySignal =
        (type === "nemesis" && command.action === "rise") ||
        /^(?:jobEnd|jobPayment|npcDeath|npcHurt|faction|combat|breach|hack|shopBusiness|thread)$/u.test(
          type,
        );
      let isNarrativeSignal = false;
      const narrativeKnowers: unknown[] = [];
      if (type === "narrative.update") {
        const target = command.target as
          | { readonly kind?: string; readonly id?: unknown }
          | undefined;
        const set = (command.set ?? {}) as Record<string, unknown>;
        if (
          target?.kind === "npc" &&
          (set.alive === false ||
            set.condition !== undefined ||
            set.relation !== undefined ||
            set.contact !== undefined ||
            set.ledgerAdd !== undefined ||
            set.ledgerSettle !== undefined)
        ) {
          isNarrativeSignal = true;
          narrativeKnowers.push(target.id);
        } else if (
          target?.kind === "job" ||
          target?.kind === "faction" ||
          target?.kind === "combat" ||
          target?.kind === "foe" ||
          target?.kind === "heat" ||
          target?.kind === "site"
        ) {
          isNarrativeSignal = true;
        }
      } else if (type === "narrative.create") {
        const kind = String(command.kind ?? "");
        const value = (command.value ?? {}) as Record<string, unknown>;
        if (kind === "injury" || kind === "foe" || kind === "job" || kind === "tie") {
          isNarrativeSignal = true;
          narrativeKnowers.push(value.owner, value.npc, value.fixer, value.a, value.b);
        }
      }
      if (!isLegacySignal && !isNarrativeSignal) continue;
      const knowers = [
        type.startsWith("npc") ? command.id : undefined,
        command.npc,
        command.with,
        command.by,
        ...narrativeKnowers,
      ].filter(
        (id): id is string =>
          typeof id === "string" && (npcs[id] !== undefined || jobState.fixers[id] !== undefined),
      );
      add(`turn:${turn.seq}:${index}`, JSON.stringify(command), "player", knowers);
    }
  }
  const labels = {
    world: "世界幕后事实",
    public: "公开版本（非保证真相）",
    private: "人物私人知情",
    player: "玩家已确认",
  };
  return {
    facts,
    actorDistricts,
    livingActors: [
      ...new Set([
        ...Object.values(npcs)
          .filter((npc) => npc.alive)
          .map((npc) => npc.id),
        ...Object.keys(jobState.fixers).filter((id) => npcs[id]?.alive !== false),
      ]),
    ],
    text: `【共享世界脉动】\n当前游戏分钟 ${world.time}；以下为共同底稿，不代表本批都要推进。\n${facts.map((fact) => `- ${fact.id}［${labels[fact.layer]}${fact.district ? `；传播范围 ${fact.district}` : ""}；知情人 ${fact.knowers.join("、") || "未登记"}］${fact.text}`).join("\n") || "（没有已登记事实，不制造重大变化）"}`,
  };
}

/** 归一化核对前因引文（兼容标点/全半角/空格差异），不再因改一个标点静默丢弃整条世界事件。 */
export function offscreenCauseProblem(
  raw: unknown,
  pulse: OffscreenWorldPulse,
  audience?: {
    readonly actor?: string;
    readonly public?: boolean;
    readonly publicBy?: string;
    readonly participants?: readonly string[];
  },
): string | undefined {
  const parsed = z.array(OffscreenCauseSchema).min(1).max(4).safeParse(raw);
  if (!parsed.success) return "缺少 1–4 项有效 causes 来源与有效事实引文";
  if (audience?.publicBy && !pulse.livingActors.includes(audience.publicBy))
    return `披露者 ${audience.publicBy} 不是已登记在世人物`;
  for (const cause of parsed.data) {
    const fact = pulse.facts.find((fact) => fact.id === cause.source);
    if (!fact || !evidenceMatches(fact.text, cause.evidence))
      return `来源 ${cause.source} 不存在或 evidence 与该事实原文不匹配`;
    if (audience?.public && fact.spreading === false)
      return `来源 ${cause.source} 仅为已到本区的旧传闻，不能据此继续扩散`;
    const allowCitywide =
      fact.id.startsWith("city:") || fact.id.startsWith("bulletin:") || Boolean(audience?.publicBy);
    if (
      fact.district &&
      !allowCitywide &&
      audience?.actor &&
      pulse.actorDistricts[audience.actor] !== fact.district
    )
      return `${audience.actor} 不在来源 ${cause.source} 已传播到的 ${fact.district}`;
    if (
      fact.district &&
      !allowCitywide &&
      audience?.participants &&
      !audience.participants.some((id) => pulse.actorDistricts[id] === fact.district)
    )
      return `参与者不在来源 ${cause.source} 已传播到的 ${fact.district}`;
    if (
      audience?.public &&
      fact.layer !== "public" &&
      (!audience.publicBy || !fact.knowers.includes(audience.publicBy))
    )
      return `来源 ${cause.source} 尚未公开，也没有明确知情披露者`;
    if (audience?.actor && fact.layer !== "public" && !fact.knowers.includes(audience.actor))
      return `${audience.actor} 没有来源 ${cause.source} 的知情路径`;
    if (
      audience?.participants &&
      fact.layer !== "public" &&
      !audience.participants.some((id) => fact.knowers.includes(id))
    )
      return `参与者没有来源 ${cause.source} 的知情路径`;
  }
  return undefined;
}
