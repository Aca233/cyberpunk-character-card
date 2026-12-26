import type { Draft } from "immer";
import type { ApplyOutcome, Command, TimeSpan } from "../../kernel/system";
import { formatGameTime } from "../world";
import type {
  CrewRepaid,
  Job,
  JobAccept,
  JobCrew,
  JobCrewStatus,
  JobEnd,
  JobNote,
  JobOffer,
  JobOutcome,
  JobPayment,
  JobStatus,
  JobsState,
  SeedFixer,
} from "./schema";

const fail = (reason: string): ApplyOutcome => ({ ok: false, reason });

export const JOB_CREW_STATUS_LABELS: Readonly<Record<JobCrewStatus, string>> = {
  joined: "已入伙",
  paid: "已分账",
  shorted: "被克扣",
  left: "已离队",
};

export const JOB_OUTCOME_LABELS: Readonly<Record<JobOutcome, string>> = {
  clean: "干净完成",
  flawed: "带瑕疵完成",
  abandoned: "放弃",
  failed: "失败",
  betrayed: "背叛雇主",
};

export const JOB_STATUS_LABELS: Readonly<Record<JobStatus, string>> = {
  offered: "待接",
  active: "进行中",
  expired: "已过期",
  ...JOB_OUTCOME_LABELS,
};

/** 派单人所属势力的态度：见面就打和敌对的不派单 */
export function fixerBlocked(attitude: string | undefined): boolean {
  return attitude === "kos" || attitude === "hostile";
}

export function isOpen(job: Pick<Job, "status">): boolean {
  return job.status === "offered" || job.status === "active";
}

/** 期限以当前约定和游戏时钟为准，不用上一次推进留下的标记做展示。 */
export function isJobOverdue(job: Pick<Job, "status" | "due">, now: number): boolean {
  return isOpen(job) && job.due !== null && job.due <= now;
}

/** 回应只对原期限有效；改期本身不一定推进时钟。 */
export function syncJobDeadline(job: Job, now: number, previousDue = job.due): void {
  if (!isOpen(job)) return;
  const due = isJobOverdue(job, now);
  if (!due || previousDue !== job.due) job.dueHandled = false;
  job.overdue = job.status === "active" && due;
  if (job.status === "offered" && due) {
    job.status = "expired";
    job.closedAt = job.due;
  }
}

export function hasOutstandingPayment(job: Pick<Job, "paid" | "paymentTotal">): boolean {
  return job.paymentTotal !== null && (job.paid ?? 0) < job.paymentTotal;
}

export function seedFixer(draft: Draft<JobsState>, command: SeedFixer): ApplyOutcome {
  if (draft.fixers[command.id]) return fail(`中间人 ${command.id} 已经存在`);
  draft.fixers[command.id] = { id: command.id, name: command.name };
  return { ok: true };
}

/** 派单人的人物卡：查势力态度、自动登记中间人用 */
export interface FixerCard {
  readonly name: string;
  readonly alive: boolean;
  /** 派单人所属势力的 id 与态度；不属于势力表里的势力时没有 */
  readonly faction?:
    | {
        readonly id?: string;
        readonly name: string;
        readonly attitude: string;
        readonly member?: boolean;
      }
    | undefined;
}

/** 中间人信用与黑名单校验：背叛过该中间人或连续搞砸多单则拒绝继续派新单 */
export function fixerReputationBlock(
  jobs: readonly Job[],
  fixerId: string,
  fixerName: string,
): string | undefined {
  const history = jobs.filter((j) => j.fixer === fixerId);
  if (history.some((j) => j.status === "betrayed")) {
    return `${fixerName}记得你曾临阵背叛雇主、坏了夜之城中间人的规矩，已把你拉入黑名单，拒绝再派新单`;
  }
  const closed = history
    .filter((j) => j.status === "clean" || j.status === "flawed" || j.status === "failed")
    .sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0));
  const recentFailed = closed.slice(0, 2);
  if (recentFailed.length >= 2 && recentFailed.every((j) => j.status === "failed")) {
    return `${fixerName}见你接连搞砸委托彻底失去信任，暂时不再给你派单`;
  }
  return undefined;
}

export type EnsureFixerResult =
  | {
      readonly ok: true;
      readonly fixer: { readonly id: string; readonly name: string };
      readonly notes: readonly string[];
    }
  | { readonly ok: false; readonly reason: string };

/**
 * 统一的中间人身份解析、资格校验与自动登记（指令结算 offerJob 与叙事变化集 applyJobs 共用）：
 * - fixer 尚未在 draft.fixers 登记时，按同 id 查询已有活人物卡并在通过资格校验后补充登记；
 * - 统一校验存活、所属势力敌对/见面就打，以及背叛/连败信誉黑名单。
 */
export function ensureJobFixer(
  draft: Draft<JobsState>,
  fixerId: string,
  cardOf: (id: string) => FixerCard | undefined,
): EnsureFixerResult {
  const existing = Object.hasOwn(draft.fixers, fixerId) ? draft.fixers[fixerId] : undefined;
  const card = cardOf(existing?.id ?? fixerId);
  if (!existing && !card) {
    return {
      ok: false,
      reason: `没有中间人 ${fixerId}：先用 npc 给派单的人建卡（role 写中间人），再在 fixer 写这张卡的 id`,
    };
  }
  const id = existing?.id ?? fixerId;
  const name = existing?.name ?? card?.name ?? fixerId;
  if (card && !card.alive) return { ok: false, reason: `${card.name}已经死了，不能派单` };
  const side = card?.faction;
  if (side !== undefined && fixerBlocked(side.attitude)) {
    return {
      ok: false,
      reason: `${name}是${side.name}的人，${side.name}现在和玩家结了仇，不会给玩家派单`,
    };
  }
  const repBlock = fixerReputationBlock(draft.jobs as readonly Job[], id, name);
  if (repBlock) return { ok: false, reason: repBlock };
  const notes: string[] = [];
  let fixer = existing;
  if (!fixer) {
    fixer = { id, name };
    draft.fixers[id] = fixer;
    notes.push(`登记中间人：${name}`);
  }
  return { ok: true, fixer, notes };
}

/**
 * cardOf：按 id 查人物卡，没有卡是 undefined。
 * fixer 还没登记、但有同 id 的活人物卡时，在这里登记成中间人（用户定的，2026-10-30："llm 也要能生成中间人"）：
 * 模型先用 npc 建卡、再在 jobOffer 写 fixer 就行；旧存档里有卡没登记的罗格、和歌子等也走这条路
 */
export function offerJob(
  draft: Draft<JobsState>,
  command: JobOffer,
  now: number,
  cardOf: (id: string) => FixerCard | undefined,
): ApplyOutcome {
  if (draft.jobs.some((j) => j.id === command.id)) return fail(`委托 ${command.id} 已经存在`);
  if (command.due !== undefined && command.due <= now) {
    return fail(`期限必须晚于现在（${formatGameTime(now)}）`);
  }
  const notes: string[] = [];
  let fixerId = command.fixer;
  if (fixerId !== undefined) {
    const ensured = ensureJobFixer(draft, fixerId, cardOf);
    if (!ensured.ok) return fail(ensured.reason);
    fixerId = ensured.fixer.id;
    notes.push(...ensured.notes);
  }
  draft.jobs.push({
    id: command.id,
    title: command.title,
    kind: command.kind ?? null,
    fixer: fixerId ?? null,
    // 托事人与约定持续记在档案里；关系后果依据实际交往单独记录
    asker: fixerId === undefined ? (command.asker ?? null) : null,
    client: command.client,
    location: command.location ?? null,
    risk: command.risk,
    reward: command.reward,
    due: command.due ?? null,
    conflict: command.conflict,
    twist: command.twist ?? null,
    notes: [],
    status: "offered",
    offeredAt: now,
    acceptedAt: null,
    closedAt: null,
    overdue: false,
    dueHandled: false,
    paid: null,
    paymentTotal: null,
    paymentHeld: 0,
    receipts: [],
    summary: null,
    crew: [],
    settlement: null,
  });
  return {
    ok: true,
    notes: [...notes, `新委托：${command.title}（${command.reward} 欧元）`],
  };
}

function find(draft: Draft<JobsState>, id: string): Draft<Job> | undefined {
  return draft.jobs.find((j) => j.id === id);
}

export function acceptJob(draft: Draft<JobsState>, command: JobAccept, now: number): ApplyOutcome {
  const job = find(draft, command.id);
  if (!job) return fail(`没有委托 ${command.id}`);
  if (job.status !== "offered") {
    return fail(`委托 ${job.title} 现在是「${JOB_STATUS_LABELS[job.status]}」，不能再接`);
  }
  if (isJobOverdue(job, now)) return fail(`委托 ${job.title} 已到期，不能再接`);
  job.status = "active";
  job.acceptedAt = now;
  return { ok: true, notes: [`接下委托：${job.title}`] };
}

export function noteJob(draft: Draft<JobsState>, command: JobNote): ApplyOutcome {
  const job = find(draft, command.id);
  if (!job) return fail(`没有委托 ${command.id}`);
  if (!isOpen(job)) return fail(`委托 ${job.title} 已经结束`);
  job.notes.push(command.note);
  if (job.overdue) job.dueHandled = true;
  return { ok: true };
}

/** 合伙搭档的人物卡核验信息 */
export interface CrewCandidate {
  readonly name: string;
  readonly alive: boolean;
  readonly met: boolean;
  readonly hasGrudge: boolean;
}

const JOB_CREW_MAX = 6;
const JOB_CREW_CUT_TOTAL_MAX = 90;

/** 委托小队入伙或离队：校验人物存活、已结识、无未解死仇且总分成不超 90% */
export function crewJob(
  draft: Draft<JobsState>,
  command: JobCrew,
  candidateOf: (id: string) => CrewCandidate | undefined,
): ApplyOutcome {
  const job = find(draft, command.id);
  if (!job) return fail(`没有委托 ${command.id}`);
  if (!isOpen(job)) return fail(`委托 ${job.title} 已经结束，不能调整小队成员`);
  if (!job.crew) job.crew = [];

  if (command.action === "leave") {
    const member = job.crew.find((m) => m.npc === command.npc && m.status === "joined");
    if (!member) return fail(`${command.npc} 当前不在委托「${job.title}」小队中`);
    member.status = "left";
    return { ok: true, notes: [`${member.name} 退出委托「${job.title}」小队`] };
  }

  const person = candidateOf(command.npc);
  if (!person) return fail(`没有人物 ${command.npc}，请先建卡再安排入伙`);
  if (!person.alive) return fail(`${person.name}已经死了，无法入伙`);
  if (!person.met) return fail(`尚未结识 ${person.name}，先在剧情里碰面谈妥再入伙`);
  if (person.hasGrudge) return fail(`${person.name}对玩家还记着未解的仇，不会合伙干活`);

  const cutPercent = command.cutPercent ?? 0;
  const role = command.role ?? "搭档";
  const existing = job.crew.find((m) => m.npc === command.npc);
  const otherCut = job.crew
    .filter((m) => m.status === "joined" && m.npc !== command.npc)
    .reduce((sum, m) => sum + m.cutPercent, 0);
  if (otherCut + cutPercent > JOB_CREW_CUT_TOTAL_MAX) {
    return fail(
      `小队总分成比例不能超过 ${JOB_CREW_CUT_TOTAL_MAX}%（当前其余成员已占 ${otherCut}%）`,
    );
  }

  if (existing) {
    existing.name = person.name;
    existing.role = role;
    existing.cutPercent = cutPercent;
    existing.status = "joined";
    existing.paid = null;
  } else {
    if (job.crew.length >= JOB_CREW_MAX) {
      return fail(`单笔委托小队最多登记 ${JOB_CREW_MAX} 名搭档`);
    }
    job.crew.push({
      npc: command.npc,
      name: person.name,
      role,
      cutPercent,
      paid: null,
      status: "joined",
    });
  }

  const cutText = cutPercent > 0 ? `，约定分成 ${cutPercent}%` : "（义气帮忙，不分账）";
  return {
    ok: true,
    notes: [`${person.name} 入伙委托「${job.title}」：${role}${cutText}`],
  };
}

export function repayCrew(draft: Draft<JobsState>, command: CrewRepaid): ApplyOutcome {
  const job = find(draft, command.job);
  const member = job?.crew.find((m) => m.npc === command.npc);
  if (!job?.settlement || !member || member.status !== "shorted")
    return fail("本单没有待补的搭档分成，不能再次扣款");
  const due = Math.floor(((job.paid ?? 0) * member.cutPercent) / 100);
  if (due - (member.paid ?? 0) !== command.amount)
    return fail("欠分成金额已变化，请核实委托与人物账本");
  member.paid = due;
  member.status = hasOutstandingPayment(job) ? "joined" : "paid";
  job.settlement.playerNet = (job.settlement.playerNet ?? 0) - command.amount;
  return { ok: true };
}

/** 单笔到账只分配本次新增应得分成，累计舍入与一次性付款保持一致。 */
function recordPayment(
  job: Draft<Job>,
  command: Omit<JobPayment, "type" | "id">,
  now: number,
): ApplyOutcome {
  const duplicate = job.receipts.find((r) => r.receipt === command.receipt);
  if (duplicate) {
    if (
      duplicate.paid !== command.paid ||
      (command.crewPayouts ?? []).some(
        (p) => duplicate.crewPayouts.find((recorded) => recorded.npc === p.npc)?.paid !== p.paid,
      )
    )
      return fail(`到账凭证 ${command.receipt} 已登记，不能用同一凭证改写金额或分账`);
    return { ok: true, notes: [`委托「${job.title}」这笔到账已经登记，未重复收款`] };
  }
  const paid = command.paid;
  const previousPaid = job.paid ?? 0;
  const cumulativePaid = previousPaid + paid;
  const paymentTotal = command.paymentTotal ?? job.paymentTotal ?? cumulativePaid;
  if (paymentTotal < cumulativePaid)
    return fail(
      `本单累计到账将为 ${cumulativePaid} 欧元，超过约定总报酬 ${paymentTotal} 欧元；若确实另有加价，明确填写新的 paymentTotal`,
    );
  const notes = [`委托到账：${job.title}，本次 ${paid} 欧元（${command.summary}）`];
  const emit: Command[] = [];
  const overrides = new Map((command.crewPayouts ?? []).map((p) => [p.npc, p.paid] as const));
  if (overrides.size !== (command.crewPayouts?.length ?? 0))
    return fail("同一搭档不能重复登记实付分成");
  const joined = job.crew.filter((member) => member.status !== "left");
  if ([...overrides.keys()].some((npc) => !joined.some((member) => member.npc === npc)))
    return fail("实付分成只能指定本单仍在小队中的搭档");
  const plannedCrewPaid = joined.reduce(
    (total, member) =>
      total +
      (overrides.get(member.npc) ??
        Math.floor((cumulativePaid * member.cutPercent) / 100) -
          Math.floor((previousPaid * member.cutPercent) / 100)),
    0,
  );
  const totalCut = joined.reduce((sum, member) => sum + member.cutPercent, 0);
  const expectedCrewTotal = joined.reduce(
    (sum, member) => sum + Math.floor((cumulativePaid * member.cutPercent) / 100),
    0,
  );
  const held =
    cumulativePaid < paymentTotal
      ? cumulativePaid - expectedCrewTotal - Math.floor((cumulativePaid * (100 - totalCut)) / 100)
      : 0;
  const distributable = paid + job.paymentHeld - held;
  if (plannedCrewPaid > distributable)
    return fail(`搭档实付分成合计 ${plannedCrewPaid} 欧元，超过本次可分配的 ${distributable} 欧元`);

  job.paid = cumulativePaid;
  job.paymentTotal = paymentTotal;
  job.paymentHeld = held;

  let totalCrewPaid = 0;
  const splitParts: string[] = [];
  const crewPayouts: { npc: string; paid: number }[] = [];
  for (const member of joined) {
    const cumulativeExpected = Math.floor((cumulativePaid * member.cutPercent) / 100);
    const expected = cumulativeExpected - Math.floor((previousPaid * member.cutPercent) / 100);
    const hasOverride = overrides.has(member.npc);
    const actual = hasOverride ? (overrides.get(member.npc) ?? 0) : paid > 0 ? expected : 0;
    const previousDebt = Math.max(0, cumulativeExpected - expected - (member.paid ?? 0));
    if (paid > 0) member.paid = (member.paid ?? 0) + actual;
    const debt = Math.max(0, cumulativeExpected - (member.paid ?? 0));
    if (debt !== previousDebt)
      emit.push({
        type: "npc.crewBalance",
        id: member.npc,
        job: job.id,
        title: job.title,
        amount: debt,
      });
    totalCrewPaid += actual;
    crewPayouts.push({ npc: member.npc, paid: actual });

    if (debt > previousDebt) {
      const owe = debt - previousDebt;
      splitParts.push(`${member.name}实分 ${actual} €（少给 ${owe} €）`);
      emit.push({
        type: "memory",
        id: member.npc,
        text: `合伙完成委托「${job.title}」时被少分了 ${owe} 欧元分成`.slice(0, 120),
      });
    } else {
      if (actual > 0) splitParts.push(`${member.name} ${actual} €（${member.cutPercent}%）`);
    }
    if ((member.paid ?? 0) < cumulativeExpected) member.status = "shorted";
    else if (hasOutstandingPayment(job)) member.status = "joined";
    else member.status = "paid";
  }

  const playerNet = distributable - totalCrewPaid;
  if (playerNet > 0) {
    const moneyReason =
      totalCrewPaid > 0
        ? `委托净报酬：${job.title}（总 ${paid} €，搭档分成 ${totalCrewPaid} €）`
        : `委托报酬：${job.title}`;
    emit.push({
      type: "money",
      delta: playerNet,
      reason: moneyReason,
      event: `job-payment:${JSON.stringify([job.id, command.receipt])}`,
    });
  }
  if (splitParts.length > 0) {
    notes.push(`小队分账：${splitParts.join("、")}；玩家净到手 ${playerNet} 欧元`);
  }

  job.settlement = {
    humanity: job.settlement?.humanity ?? null,
    playerNet: (job.settlement?.playerNet ?? 0) + playerNet,
  };
  job.receipts.push({
    receipt: command.receipt,
    at: now,
    paid,
    crewPayouts,
    summary: command.summary,
  });
  if (hasOutstandingPayment(job)) notes.push(`委托待收尾款：${paymentTotal - cumulativePaid} 欧元`);
  return { ok: true, notes, emit };
}

/** 结果只关闭一次，收款与分账独立记账；背叛雇主自动记仇与恶化势力态度，高危干净收尾沉淀外界声名。 */
export function endJob(
  draft: Draft<JobsState>,
  command: JobEnd,
  now: number,
  cardOf?: (id: string) => FixerCard | undefined,
): ApplyOutcome {
  const job = find(draft, command.id);
  if (!job) return fail(`没有委托 ${command.id}`);
  if (!isOpen(job))
    return fail(`委托 ${job.title} 已经结束，后续到账请写 jobPayment，不能重复结单`);
  const ownerId = job.fixer ?? job.asker;
  const ownerCard = ownerId && cardOf ? cardOf(ownerId) : undefined;
  const paid = command.paid ?? 0;
  if (
    ownerCard &&
    !ownerCard.alive &&
    paid > 0 &&
    !/新雇主|代付|预付|现场|接手/.test(command.summary)
  ) {
    return fail(
      `派单人${ownerCard.name}已经身亡，尾款去向未明，不能凭空由原派单人自动打款结单（若确由新雇主或现场拿到报酬请在 summary 说明）`,
    );
  }
  const paymentTotal =
    command.paymentTotal ??
    (command.outcome === "clean" || command.outcome === "flawed"
      ? Math.max(job.reward, paid)
      : paid);
  const result = recordPayment(
    job,
    {
      receipt: "completion",
      paid,
      paymentTotal,
      crewPayouts: command.crewPayouts,
      summary: command.summary,
    },
    now,
  );
  if (!result.ok) return result;
  if (job.status === "offered" && command.outcome !== "abandoned")
    job.acceptedAt = job.acceptedAt ?? now;
  job.status = command.outcome;
  job.closedAt = now;
  job.summary = command.summary;

  const extraEmit: Command[] = [];
  const extraNotes: string[] = [];
  if (command.outcome === "betrayed" && ownerId && ownerCard) {
    extraEmit.push(
      {
        type: "ledger",
        id: ownerId,
        kind: "grudge",
        text: `在委托「${job.title}」中背叛雇主：${command.summary}`.slice(0, 120),
      },
      {
        type: "memory",
        id: ownerId,
        text: `接下「${job.title}」后临阵背叛雇主，彻底坏了信誉`.slice(0, 120),
      },
    );
    extraNotes.push(`${ownerCard.name}已记下你的背叛并拉黑，不再派单`);
    const side = ownerCard.faction;
    if (side?.id) {
      const nextAtt =
        side.attitude === "family"
          ? "friendly"
          : side.attitude === "friendly"
            ? "neutral"
            : side.attitude === "neutral"
              ? "hostile"
              : side.attitude === "hostile"
                ? "kos"
                : null;
      if (nextAtt) {
        extraEmit.push({
          type: "faction",
          action: "stance",
          id: side.id,
          attitude: nextAtt,
          reason: `在委托「${job.title}」中背叛了${ownerCard.name}`,
        });
      }
    }
  } else if (command.outcome === "clean" && job.risk >= 3) {
    extraEmit.push({
      type: "character.deed",
      id: `job:${job.id}:clean`,
      summary: `干脆利落办妥高危委托「${job.title}」`,
      knownBy: ["中间人圈", "佣兵圈", ...(ownerCard ? [ownerCard.name] : [])],
      reach: job.risk >= 4 ? "district" : "local",
    });
  }

  return {
    ok: true,
    notes: [
      `委托${JOB_OUTCOME_LABELS[command.outcome]}：${job.title}`,
      ...(result.notes ?? []),
      ...extraNotes,
    ],
    emit: [...(result.emit ?? []), ...extraEmit],
    signals: ["job.ended"],
  };
}

export function payJob(draft: Draft<JobsState>, command: JobPayment, now: number): ApplyOutcome {
  const job = find(draft, command.id);
  if (!job) return fail(`没有委托 ${command.id}`);
  if (isOpen(job) || job.status === "expired")
    return fail(`委托 ${job.title} 尚未结单，结单当时到账写 jobEnd`);
  if (command.receipt === "completion")
    return fail("completion 为结单到账的保留凭证，后续每笔到账请使用独立 receipt");
  return recordPayment(job, command, now);
}

/** 时间推进只记自然逾期；是否有人接走、雇主如何回应必须有实际事件。 */
export function tickJobs(draft: Draft<JobsState>, span: TimeSpan): void {
  for (const job of draft.jobs) syncJobDeadline(job, span.to);
}
