import { stateOf } from "../domains";
import type { Rng } from "../kernel/ports";
import { evidenceMatches } from "../shared/evidence";
import { applyCyberware, cyberwareCatalog, ripperdocList } from "../systems/cyberware/apply";
import { quoteCyberware } from "../systems/cyberware/quote";
import { CyberwareStateSchema, defaultArmSideFor } from "../systems/cyberware/schema";
import { bindRigPart } from "../systems/cyberware/stock";
import { applyLimb, applyRecovery } from "../systems/health/apply";
import { HealthInternalSchemas } from "../systems/health/schema";
import { shopList } from "../systems/inventory/apply";
import { merchantAt, merchantSites } from "../systems/world";
import { locationCatalog } from "../systems/world/schema";
import { equipmentAliases, equipmentMentions } from "./equipment-names";
import { NarrativeChangeConflictError, type NarrativeDraft } from "./narrative-draft";
import { amountOf, currency, travelSentences } from "./narrative-evidence";

/** 地点变更缺少玩家实际抵达的定稿依据；手动继续时仅针对该条 location 复核。 */
export class TravelEvidenceConflictError extends NarrativeChangeConflictError {
  constructor(
    readonly location: string,
    message: string,
  ) {
    super(message);
  }
}

const movementVerb =
  /抵达|到达|来到|回到|走进|进入|返回|赶到|驶入|走到|走回|走下|下楼|搬到|搬进|出现在|穿过|下车|下到|站在|落脚|坐在|坐进|坐回|落座|躺进|躺上|踏入|踏进|踏上|登上|跟进|钻进|钻入|跃入|身处|已在|已经在|就在|人在|到了|进了|进到|进门|进屋|进店|推开|推门|拐进|拐入|拐到|拐回|转进|转入|转回|绕进|绕到|折回|迈进|跨进|跨入|跨过|走入|步入|闯进|跑进|冲进|杀进|杀回|逃进|逃回|溜进|溜回|摸进|摸回|赶回|潜入|闪进|退进|退回|退入|退到|撤回|撤到|撤进|上了|上到/u;
const thirdPartyBridge =
  /看(?:着|到|见)|目送|盯(?:着|住)|望(?:着|向)|听(?:见|到)|以为|记得|想到|想起|等(?:着|待)|派(?:人|他|她|对方)|叫(?:人|他|她|对方)|让(?:人|他|她|对方)|催(?:人|他|她|对方)|劝(?:人|他|她|对方)|逼(?:人|他|她|对方)/u;
const thirdPartySubjectPrefix =
  /^(?:他|她|它|他们|她们|对方|众人|那人|男人|女人|家伙|老头|女孩|男孩)/u;
const vehicleArrival =
  /(?:车|出租车|德拉曼|摩托|浮空车|载具).{0,14}(?:停在|停靠在|停下|停稳|刹停|煞停|开到|驶到|驶入|(?:把|将)你(?:送到|载到)|送你到)/u;
const ownerLocativeSuffix =
  /^(?:的)?(?:诊所|地下室|手术室|工作室|办公室|店|摊|那儿?|这儿?|这边|这里|门前|门口|门后|楼下)/u;

function hasDirectMovementInClause(clause: string, fromIndex = 0): boolean {
  const tail = clause.slice(fromIndex);
  const verb = movementVerb.exec(tail);
  if (!verb) return false;
  return !thirdPartyBridge.test(tail.slice(0, verb.index));
}

function hasPlayerArrivalInClauses(clauses: readonly string[]): boolean {
  let playerSubject = false;
  for (const clause of clauses) {
    if (vehicleArrival.test(clause)) return true;
    const actorPattern = /(?:你|玩家)/gu;
    let sawActor = false;
    let lastActorIndex = -1;
    for (let actor = actorPattern.exec(clause); actor !== null; actor = actorPattern.exec(clause)) {
      sawActor = true;
      lastActorIndex = actor.index + actor[0].length;
      if (hasDirectMovementInClause(clause, lastActorIndex)) return true;
    }
    if (sawActor) {
      // 若本分句以使役/目送他人作结，不把玩家主语延续到下一分句；观察景物（如“你看着招牌，推门走进……”）仍可延续。
      const afterActor = clause.slice(lastActorIndex);
      playerSubject = !/(?:目送|派|叫|让|催|劝|逼)(?:人|他|她|对方|.{1,4})/u.test(afterActor);
      continue;
    }
    if (playerSubject) {
      if (thirdPartySubjectPrefix.test(clause)) {
        playerSubject = false;
        continue;
      }
      if (hasDirectMovementInClause(clause)) return true;
    }
  }
  return false;
}

function sameMerchantSite(
  data: Readonly<Record<string, unknown>>,
  from: string | null,
  to: string | null,
): boolean {
  if (!from || !to || from === to) return false;
  for (const site of merchantSites(data).values()) {
    if (site.locations.includes(from) && site.locations.includes(to)) return true;
  }
  return false;
}

type Cash = { line: string; delta: number };

/** 逐笔认领本轮已核实的现金，不允许两张委托/两笔清偿引用同一次到账。 */
function verifyAccounts(d: NarrativeDraft, clauses: string[], cash: Cash[]) {
  const available = [...cash];
  const debts = clauses.filter(
    (line) =>
      currency.test(line) &&
      /(?:你|玩家)(?:还|仍|又|尚|现在)?(?:欠|赊)|给你赊|欠了?你/u.test(line) &&
      !/还清|偿还|结清|还给/u.test(line),
  );
  const claim = (delta: number, label: string, match: (line: string) => boolean) => {
    const index = available.findIndex((entry) => entry.delta === delta && match(entry.line));
    if (index < 0)
      throw new NarrativeChangeConflictError(
        `${label} ${Math.abs(delta)} 欧元没有对应的本轮现金${delta > 0 ? "收入" : "支出"}`,
      );
    available.splice(index, 1);
  };
  const jobs = d.original("jobs").jobs;
  const reward = /报酬|尾款|委托款|酬金|任务款|赏金|奖金|定金|预付款/u;
  const open = jobs.filter((j) => j.status === "active" || j.status === "offered");
  for (const job of d.current("jobs").jobs) {
    const old = jobs.find((j) => j.id === job.id);
    if (old === job) continue;
    const paid = job.paid ?? 0;
    const increment = paid - (old?.paid ?? 0);
    if (increment < 0 || (job.paymentTotal !== null && paid > job.paymentTotal))
      throw new NarrativeChangeConflictError(`委托「${job.title}」累计到账倒退或超过约定总额`);
    if (
      old &&
      (old.status === "active" || old.status === "offered") &&
      (job.status === "clean" || job.status === "flawed") &&
      d.narrative !== undefined &&
      !clauses.some(
        (line) =>
          (line.includes(job.title) ||
            (open.length === 1 && /委托|任务|单子|这单|雇主/u.test(line))) &&
          /结单|交差|完成|达成|做完|验收|收尾|办妥|结清|交付/u.test(line),
      )
    )
      throw new NarrativeChangeConflictError(`委托「${job.title}」缺少实际完成的定稿依据`);
    if (!increment) continue;
    const namesJob = (line: string) =>
      line.includes(job.title) ||
      (reward.test(line) &&
        !jobs.some((j) => j.id !== job.id && line.includes(j.title)) &&
        (open.length <= 1 || clauses.some((s) => s.includes(job.title))));
    claim(increment, `委托「${job.title}」到账`, namesJob);
  }
  for (const row of d.changes.updates) {
    const { target, set } = row;
    if (target.kind !== "npc" || !set || !("ledgerSettle" in set || "ledgerAdd" in set)) continue;
    const person = d.person(target.id);
    const names = [person.name, person.alias].filter((s): s is string => !!s);
    const refers = (line: string) => names.some((name) => line.includes(name));
    for (const settled of set.ledgerSettle ?? []) {
      const debt = d.original("npc").npcs[person.id]?.ledger[settled.entry - 1];
      if (!debt?.amount || debt.kind === "grudge") continue;
      if (clauses.some((line) => refers(line) && /免除|免掉|一笔勾销|不用还|抵清/u.test(line)))
        continue;
      claim(
        debt.kind === "youOwe" ? -debt.amount : debt.amount,
        `${person.name}的欠款结清`,
        (line) => refers(line) && /付|转|还|结清/u.test(line),
      );
    }
    for (const debt of set.ledgerAdd ?? []) {
      if (!debt.amount || debt.kind === "grudge") continue;
      const found = debts.findIndex((line) => {
        const match = currency.exec(line);
        const raw = match?.[1] ?? match?.[2];
        return (
          !!raw &&
          amountOf(raw) === debt.amount &&
          refers(line) &&
          (debt.kind === "youOwe"
            ? /(?:你|玩家)(?:还|仍|又|尚|现在)?(?:欠|赊)|给你赊/u.test(line)
            : /欠(?:了)?你/u.test(line))
        );
      });
      if (found < 0)
        throw new NarrativeChangeConflictError(
          `${person.name}的新增欠款缺少同一主体、方向及金额的定稿依据`,
        );
      debts.splice(found, 1);
    }
  }
  if (debts.length)
    throw new NarrativeChangeConflictError(`定稿欠款未入账：${debts[0]?.slice(0, 60)}`);
  for (const entry of available) {
    if (
      entry.delta > 0 &&
      reward.test(entry.line) &&
      (open.length === 1 || jobs.some((j) => entry.line.includes(j.title)))
    )
      throw new NarrativeChangeConflictError("定稿已收到委托款，缺少对应委托的累计到账");
  }
}

/** 只反查可定位到既有地点的实际抵达；离开、指路、路过与约定都不是到达。 */
function verifyTravel(d: NarrativeDraft, clauses: string[], ledger: string[]) {
  const movement =
    /(?:你|玩家)(?:们)?(?:已经|终于|随后|直接|乘车|步行|开车|坐车|顺利)?(?:抵达|到达|来到|回到|走进|进入|返回|赶到|驶入)了?/u;
  const arrivals = clauses.filter((line) => movement.test(line));
  const clock = d.current("world");
  const originLocation = d.original("world").location;
  const moved =
    clock.location !== originLocation && !sameMerchantSite(d.data, originLocation, clock.location);
  if (
    !moved &&
    !arrivals.length &&
    !ledger.some((s) => /^(?:玩家)?(?:抵达|到达|移动至|地点变更)/u.test(s))
  )
    return;
  const places = [...clock.places, ...locationCatalog(d.data).values()];
  const destination = places.find((p) => p.id === clock.location);
  const placeVariants = (name: string): string[] => {
    const noParen = name.replace(/[（(][^）)]*[）)]/gu, "").trim();
    const bare = noParen.replace(/^[^·\-—\s]{1,8}[·\-—]\s*/u, "").trim();
    const noDe = bare.replace(/的/gu, "");
    const tail = bare.includes("的") ? (bare.split("的").at(-1)?.trim() ?? "") : "";
    const variants = new Set([name, noParen, bare, noDe, tail].filter((v) => v.length >= 2));
    return [...variants];
  };
  const matchesPlace = (text: string, name: string) =>
    placeVariants(name).some(
      (variant) =>
        evidenceMatches(text, variant) || evidenceMatches(text.replace(/的/gu, ""), variant),
    );
  if (moved && d.narrative !== undefined) {
    const sentences = travelSentences(d.narrative);
    const travelFlat = sentences.flat();
    const newlyCreatedPlace = [...d.creates("place")].find((row) => row.id === clock.location);
    const worldMoveEvidence = d.changes.updates
      .filter((row) => row.target.kind === "world" && row.set && "location" in row.set)
      .flatMap((row) => row.evidence ?? []);
    const subName =
      destination && "sub" in destination && typeof destination.sub === "string"
        ? destination.sub
        : undefined;
    const destinationShops = shopList(d.data).filter((s) =>
      merchantAt(d.data, s.id, s.location, clock.location),
    );
    const destinationDocs = ripperdocList(d.data, d.current("cyberware")).filter((r) =>
      merchantAt(d.data, r.id, r.location, clock.location),
    );
    const ownerNames = new Set<string>();
    if (destination?.name.includes("的")) {
      const owner = destination.name.split("的")[0]?.trim();
      if (owner && owner.length >= 2) ownerNames.add(owner);
    }
    const npcs = d.current("npc").npcs;
    for (const doc of destinationDocs) {
      if (doc.name.length >= 2) ownerNames.add(doc.name);
      if (doc.id === "viktor") ownerNames.add("老维");
      const keeper = doc.keeperNpc ? npcs[doc.keeperNpc] : undefined;
      if (keeper?.name && keeper.name.length >= 2) ownerNames.add(keeper.name);
      if (keeper?.alias && keeper.alias.length >= 2) ownerNames.add(keeper.alias);
    }
    const hitsOwnerLocative = (text: string) =>
      [...ownerNames].some((owner) => {
        let from = 0;
        while (true) {
          const idx = text.indexOf(owner, from);
          if (idx < 0) return false;
          if (ownerLocativeSuffix.test(text.slice(idx + owner.length))) return true;
          from = idx + owner.length;
        }
      });
    const hitsDestination = (text: string) =>
      !!destination &&
      (matchesPlace(text, destination.name) ||
        (!!subName && matchesPlace(text, subName)) ||
        destinationShops.some((s) => matchesPlace(text, s.name)) ||
        hitsOwnerLocative(text));
    // 若地点名仅出现在“看着/目送/叫他……”之后，视为观察或指使他人而非玩家本人抵达。
    const directDestination = (clause: string) =>
      hitsDestination(clause.split(thirdPartyBridge)[0] ?? "");
    const windowSlice = (index: number) => travelFlat.slice(Math.max(0, index - 3), index + 1);
    const matchedIndices = travelFlat.flatMap((_, index) => {
      const slice = windowSlice(index);
      const text = slice.join(" ");
      return movement.test(text) || hasPlayerArrivalInClauses(slice) ? [index] : [];
    });
    const lines = matchedIndices.map((index) => windowSlice(index).join(" "));
    const hasArrival = lines.length > 0;
    const windowMatched = matchedIndices.some((index) =>
      windowSlice(index).some(directDestination),
    );
    // 处理主语在句首、中间夹多个动作分句的长单句抵达（如“你下了车，……，终于推开了诊所的门”）。
    const longSentenceMatched =
      !!destination &&
      sentences.some((sentence) => {
        if (!hasPlayerArrivalInClauses(sentence)) return false;
        return sentence.some((clause) => directDestination(clause) && movementVerb.test(clause));
      });
    const matched =
      !!destination &&
      (windowMatched ||
        longSentenceMatched ||
        (!!newlyCreatedPlace &&
          hasArrival &&
          (clauses.some(hitsDestination) ||
            worldMoveEvidence.some((q) =>
              lines.some((line) => evidenceMatches(q, line) || evidenceMatches(line, q)),
            ))));
    if (!matched)
      throw new TravelEvidenceConflictError(
        clock.location ?? "",
        `地点 ${clock.location} 缺少玩家实际抵达该处的定稿依据`,
      );
  }
  const last = arrivals.at(-1);
  if (last) {
    const suffix = last.split(movement).at(-1) ?? "";
    const hits = places.filter((p) => suffix.startsWith(p.name));
    if (hits.length && !hits.some((p) => p.id === clock.location))
      throw new NarrativeChangeConflictError(`定稿已抵达${hits[0]?.name}，未同步对应位置`);
  }
  if (!moved) {
    const localSites = [
      ...shopList(d.data)
        .filter((s) => s.location === clock.location)
        .map((s) => s.name),
      ...ripperdocList(d.data, d.current("cyberware"))
        .filter((r) => r.location === clock.location)
        .map((r) => r.name),
    ];
    const otherPlaces = places.filter((p) => p.id !== clock.location);
    if (
      ledger.some((line) => {
        if (!/^(?:玩家)?(?:抵达|到达|移动至|地点变更)/u.test(line)) return false;
        if (
          destination &&
          (line.includes(destination.name) || matchesPlace(line, destination.name))
        )
          return false;
        if (localSites.some((site) => line.includes(site))) return false;
        return otherPlaces.some((p) => line.includes(p.name)) || !localSites.length;
      })
    )
      throw new NarrativeChangeConflictError("交接单有未核实的地点变更");
  }
}

/** 侧别、可替换物、净价均由原始诊所报价决定，不从面板默认侧别或模型估价推算。 */
function verifyChrome(d: NarrativeDraft, clauses: string[], cash: Cash[], rng: Rng) {
  const before = d.original("cyberware");
  const after = d.current("cyberware");
  if (d.narrative === undefined) return;
  const surgery = clauses.filter(
    (line) =>
      /装上|安装|植入|换上|换成|换下|替换|拆下|卸下|摘除|拆除|移除|切除|换掉|取出/u.test(line) &&
      /你|玩家/u.test(line),
  );
  if (!surgery.length && before === after) return;
  const incoming = after.installed.filter(
    (item) => !before.installed.some((old) => old.id === item.id),
  );
  const removed = before.installed.filter(
    (old) => !after.installed.some((item) => item.id === old.id),
  );
  const catalog = cyberwareCatalog(d.data);
  for (const line of surgery) {
    const result =
      /(?:你|玩家)(?:的)?(?:左|右|双)?(?:手臂|臂|手)?(?:已经|刚刚)?(?:装上|换上|换成|安装了|植入了)|(?:为你|给你)(?:装上|换上|植入了|安装了)/u.exec(
        line,
      );
    if (!result) continue;
    const hits = equipmentMentions(
      line.slice(result.index + result[0].length),
      [],
      catalog.values(),
    );
    const [model] = hits;
    if (hits.length === 1 && model && !after.installed.some((row) => row.id === model.id))
      throw new NarrativeChangeConflictError(`玩家已经装上${model.name}，未同步对应义体`);
  }
  if (!incoming.length && !removed.length) return;
  for (const item of [...incoming, ...removed]) {
    const model = catalog.get(item.id);
    const line =
      model &&
      surgery.find(
        (line) =>
          equipmentAliases("cyberware", model).some((name) => evidenceMatches(line, name)) &&
          (incoming.includes(item)
            ? /装上|安装|植入|换上|换成|替换/u
            : /换下|换成|替换|拆下|卸下|摘除|拆除|移除|切除|换掉|取出/u
          ).test(line),
      );
    if (!line) throw new NarrativeChangeConflictError(`义体 ${item.id} 缺少玩家实际拆装的定稿依据`);
    const side = /左(?:臂|手)/u.test(line)
      ? "left"
      : /右(?:臂|手)/u.test(line)
        ? "right"
        : /双(?:臂|手)/u.test(line)
          ? "both"
          : undefined;
    if (item.slot === "arms") {
      if (side && item.armSide && side !== item.armSide)
        throw new NarrativeChangeConflictError(`义体 ${item.id} 侧别与定稿不符`);
      if (!item.armSide && incoming.includes(item)) {
        item.armSide = side ?? defaultArmSideFor(model);
      }
    }
  }
  const [target] = incoming;
  if (!target || !cash.some((e) => e.delta < 0)) return;
  const docs = ripperdocList(d.data, before).filter((doc) =>
    merchantAt(d.data, doc.id, doc.location, d.original("world").location),
  );
  const [doc] = docs;
  if (!doc) return;
  if (docs.length !== 1 || incoming.length !== 1 || removed.length > 1)
    throw new NarrativeChangeConflictError("诊所交易未能逐笔对应拆装对象和金额");
  const [old] = removed;
  const sale = clauses.some((line) => /折抵|抵价|卖掉|折价|回收旧件|以旧换新/u.test(line));
  const command = {
    type: "cyberware",
    action: "install",
    reason: "定稿诊所交易核销",
    doc: doc.id,
    id: target.id,
    armSide: target.armSide,
    ...(old ? { replace: old.id, disposition: sale ? ("sell" as const) : ("keep" as const) } : {}),
  } as const;
  const result = quoteCyberware(d.base, d.data, command);
  if (!result.ok) throw new NarrativeChangeConflictError(result.reason);
  if (result.quote.blocked || !cash.some((e) => -e.delta === result.quote.total))
    throw new NarrativeChangeConflictError(
      `诊所实际应付 ${result.quote.total} 欧元，报价与本轮交付不符`,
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
  const preview = CyberwareStateSchema.parse(before);
  const applied = applyCyberware(preview, command, {
    data: d.data,
    now: d.base.time,
    rng,
    facts: {},
    read: <T>(id: string) => stateOf<T>(d.base, id),
  });
  if (!applied.ok) throw new NarrativeChangeConflictError(applied.reason);
  const chrome = d.edit("cyberware");
  chrome.services = preview.services;
  chrome.clinics = preview.clinics;
  chrome.parts = preview.parts;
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

export function verifyDependencies(
  d: NarrativeDraft,
  clauses: string[],
  ledger: string[],
  cash: Cash[],
  rng: Rng,
) {
  verifyAccounts(d, clauses, cash);
  verifyTravel(d, clauses, ledger);
  verifyChrome(d, clauses, cash, rng);
}
