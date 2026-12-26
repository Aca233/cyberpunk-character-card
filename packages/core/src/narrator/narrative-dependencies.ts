import { stateOf } from "../domains";
import type { Rng } from "../kernel/ports";
import { applyCyberware, ripperdocList } from "../systems/cyberware/apply";
import { quoteCyberware } from "../systems/cyberware/quote";
import { type CyberwareCommand, CyberwareStateSchema } from "../systems/cyberware/schema";
import { serviceWorld } from "../systems/cyberware/service";
import { bindRigPart } from "../systems/cyberware/stock";
import { applyLimb, applyRecovery } from "../systems/health/apply";
import { HealthInternalSchemas } from "../systems/health/schema";
import { merchantAt } from "../systems/world";
import { NarrativeChangeConflictError, type NarrativeDraft, scoped } from "./narrative-draft";
import type { CashLink } from "./narrative-schema";

export type CashEntry = { delta: number; link?: CashLink | undefined };

/** 关联只认结构化 id；同一笔收支不能同时给两张委托、欠款或手术单核销。 */
function verifyAccounts(d: NarrativeDraft, cash: CashEntry[]) {
  scoped(["society", "world", "cash"], () => {
    const trips = [...d.creates("trip")];
    if (!trips.length) return;
    let location = d.original("world").location;
    let elapsed = 0;
    const fares: number[] = [];
    for (const { value } of trips) {
      if (d.place(value.from) !== location)
        throw new NarrativeChangeConflictError("行程起点与实际出发地点或上一段终点不符");
      location = d.place(value.to);
      elapsed += value.minutes;
      if (value.cost > 0) fares.push(value.cost);
    }
    if (location !== d.current("world").location)
      throw new NarrativeChangeConflictError("行程终点与实际到达地点不符");
    if (elapsed > d.time - d.base.time)
      throw new NarrativeChangeConflictError("行程耗时超过本轮实际经过时间");
    const payments = cash.filter((row) => !row.link && row.delta < 0).map((row) => -row.delta);
    if (!payments.includes(fares.reduce((sum, value) => sum + value, 0))) {
      for (const fare of fares) {
        const index = payments.indexOf(fare);
        if (index < 0)
          throw new NarrativeChangeConflictError(`行程缺少 ${fare} 欧元对应的独立车费支出`);
        payments.splice(index, 1);
      }
    }
  });
  const jobs = d.original("jobs").jobs;
  const credited = new Map<string, number>();
  const debts = new Map<string, number[]>();
  const fees = new Map<string, number>();
  for (const { link, delta } of cash) {
    if (!link) continue;
    if (link.kind === "job") {
      const id = d.resolve("job", link.id);
      if (delta <= 0) throw new NarrativeChangeConflictError("委托到账必须是正数");
      credited.set(id, (credited.get(id) ?? 0) + delta);
    } else if (link.kind === "debt") {
      const id = d.person(link.id).id;
      const entries = debts.get(id) ?? [];
      entries.push(delta);
      debts.set(id, entries);
    } else if (link.kind === "gunsmith") {
      if (delta >= 0) throw new NarrativeChangeConflictError("枪匠服务费必须记支出");
      fees.set(link.id, (fees.get(link.id) ?? 0) - delta);
    }
  }
  scoped(["cash", "society"], () => {
    for (const job of d.current("jobs").jobs) {
      const old = jobs.find((j) => j.id === job.id);
      if (old === job && !credited.has(job.id)) continue;
      const paid = job.paid ?? 0;
      const increment = paid - (old?.paid ?? 0);
      if (increment < 0 || (job.paymentTotal !== null && paid > job.paymentTotal))
        throw new NarrativeChangeConflictError(`委托「${job.title}」累计到账倒退或超过约定总额`);
      if (increment !== (credited.get(job.id) ?? 0))
        throw new NarrativeChangeConflictError(
          `委托「${job.title}」到账 ${increment} 与 cash.link 委托收入不符`,
        );
      credited.delete(job.id);
    }
    if (credited.size) throw new NarrativeChangeConflictError("委托收入没有对应委托");
  });
  scoped(["cash", "people"], () => {
    for (const row of d.changes.updates) {
      if (row.target.kind !== "npc" || !row.set || !("ledgerSettle" in row.set)) continue;
      const person = d.person(row.target.id);
      const entries = debts.get(person.id) ?? [];
      for (const settled of row.set.ledgerSettle ?? []) {
        const debt = d.original("npc").npcs[person.id]?.ledger[settled.entry - 1];
        if (!debt?.amount || debt.kind === "grudge" || settled.nonCash) continue;
        const idx = entries.indexOf(debt.kind === "youOwe" ? -debt.amount : debt.amount);
        if (idx < 0)
          throw new NarrativeChangeConflictError(
            `${person.name}的欠款结清缺少同额、同方向的 cash.link`,
          );
        entries.splice(idx, 1);
      }
    }
    if ([...debts.values()].some((entries) => entries.length))
      throw new NarrativeChangeConflictError("偿债收支没有对应往来");
  });
  scoped(["cash", "items"], () => {
    for (const { shop, amount } of d.smithFees) fees.set(shop, (fees.get(shop) ?? 0) - amount);
    if ([...fees.values()].some((amount) => amount !== 0))
      throw new NarrativeChangeConflictError("枪匠服务报价与对应 cash.link 支出不符");
  });
}

/** 诊所、实付和旧件去向来自模型；实际挂点、价格、库存与完工时刻来自领域规则。 */
function verifyChrome(d: NarrativeDraft, cash: CashEntry[], rng: Rng) {
  const before = d.original("cyberware");
  const after = d.current("cyberware");
  const payments = cash.filter((e) => e.link?.kind === "clinic");
  if (!payments.length) return;
  const incoming = after.installed.filter(
    (item) => !before.installed.some((old) => old.id === item.id),
  );
  const removed = before.installed.filter(
    (item) => !after.installed.some((old) => old.id === item.id),
  );
  const [target] = incoming;
  const [old] = removed;
  const [payment] = payments;
  const clock = d.current("world");
  const doc = ripperdocList(d.data, before).find(
    (doc) =>
      doc.id === payment?.link?.id && merchantAt(d.data, doc.id, doc.location, clock.location),
  );
  if (!doc || payments.length !== 1 || !payment || incoming.length > 1 || removed.length > 1)
    throw new NarrativeChangeConflictError("诊所交易未能逐笔对应在场诊所、拆装对象和金额");
  const sale = payment.link?.sellOld;
  if (sale && !old) throw new NarrativeChangeConflictError("没有可回收的替换旧件");
  const common = { type: "cyberware", reason: "定稿诊所交易核销", doc: doc.id } as const;
  const disposition = sale ? "sell" : "keep";
  let command: CyberwareCommand;
  if (target) {
    command = {
      ...common,
      action: "install",
      id: target.id,
      armSide: target.armSide,
      ...(old ? { replace: old.id, disposition } : {}),
    };
  } else if (old) {
    command = { ...common, action: "remove", id: old.id, disposition };
  } else {
    const repaired = Object.values(before.rig?.items ?? {}).filter(
      (part) =>
        part.integrity !== "intact" && after.rig?.items[part.instanceId]?.integrity === "intact",
    );
    const [part] = repaired;
    if (!part || repaired.length !== 1)
      throw new NarrativeChangeConflictError("诊所维修须对应唯一修复的在身实例");
    command = { ...common, action: "repair", id: part.modelId, instanceId: part.instanceId };
  }
  // 同轮抵达也能办理；手术从本轮起始时刻报价，不能先把结束时间当作起点。
  const preview = CyberwareStateSchema.parse(before);
  const context = {
    data: d.data,
    now: d.base.time,
    rng,
    facts: {},
    read: <T>(id: string) => (id === "world" ? (clock as T) : stateOf<T>(d.base, id)),
  };
  const result = quoteCyberware(serviceWorld(preview, context), d.data, command);
  if (!result.ok) throw new NarrativeChangeConflictError(result.reason);
  if (result.quote.blocked) throw new NarrativeChangeConflictError(result.quote.blocked);
  const net = result.quote.receive - result.quote.cash;
  if (payment.delta !== net)
    throw new NarrativeChangeConflictError(
      `诊所实际${net < 0 ? "应付" : "应收"} ${Math.abs(net)} 欧元，报价与本轮交付不符`,
    );
  // 与按钮同一领域实现派生旧件去向、库存、服务及术后恢复；不再执行其 money 或重复推进时钟。
  if (d.time < result.quote.endsAt)
    throw new NarrativeChangeConflictError(
      `手术结束时间早于诊所要求的 ${result.quote.endsAt}，不能提前交付`,
    );
  if (
    d.changes.creates.some((r) => r.kind === "part") ||
    [...d.changes.updates, ...d.changes.removals].some((r) => r.target.kind === "part")
  )
    throw new NarrativeChangeConflictError("诊所已按服务单处理实物，不可重复处置零件");
  const applied = applyCyberware(preview, command, context);
  if (!applied.ok) throw new NarrativeChangeConflictError(applied.reason);
  const chrome = d.edit("cyberware");
  chrome.services = preview.services;
  chrome.clinics = preview.clinics;
  chrome.parts = preview.parts;
  if (target) {
    const installed = preview.installed.find((row) => row.id === target.id);
    if (!installed || installed.armSide !== target.armSide)
      throw new NarrativeChangeConflictError("实际安装的义体或侧别与定稿不一致");
    // 诊所预演可能按完工时刻生成不同的实例 id。保留正文同轮战损，只将服务实物绑定到真实挂点。
    const actual = Object.values(chrome.rig?.items ?? {}).filter(
      (item) => item.modelId === target.id,
    );
    for (const part of Object.values(chrome.parts)) {
      if (part.holder !== "installed" || part.model !== target.id || !part.instanceId) continue;
      const expected = preview.rig?.items[part.instanceId];
      if (!expected) throw new NarrativeChangeConflictError("诊所交付的实物缺少挂载实例");
      const match = actual.find(
        (item) => item.nodeId === expected.nodeId && item.mountId === expected.mountId,
      );
      if (!match) throw new NarrativeChangeConflictError("诊所交付的实物与定稿挂点不符");
      bindRigPart(part, match);
      match.installedAt = expected.installedAt;
    }
    target.installedAt = installed.installedAt;
  }
  for (const emitted of applied.emit ?? []) {
    const parsedLimb = HealthInternalSchemas["health.limb"].safeParse(emitted);
    if (parsedLimb.success) {
      applyLimb(d.edit("health"), parsedLimb.data);
      continue;
    }
    if (
      emitted.type !== "health.recovery" ||
      typeof emitted.until !== "number" ||
      typeof emitted.note !== "string"
    )
      continue;
    const recovery = applyRecovery(d.edit("health"), {
      type: "health.recovery",
      until: emitted.until,
      note: emitted.note,
    });
    if (!recovery.ok) throw new NarrativeChangeConflictError(recovery.reason);
  }
}

export function verifyDependencies(d: NarrativeDraft, cash: CashEntry[], rng: Rng) {
  scoped(["cash"], () => verifyAccounts(d, cash));
  scoped(["body", "cash", "world", "items"], () => verifyChrome(d, cash, rng));
}
