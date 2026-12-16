import { NpcPortraitIdSchema } from "../shared/npc-portraits";
import { cyberwareCatalog } from "../systems/cyberware/apply";
import { applyBehaviorChip } from "../systems/cyberware/behavior";
import { type CyberwareDef, checkCyberwareInstall } from "../systems/cyberware/schema";
import { INJURY_HEAL_MINUTES } from "../systems/health/injuries";
import { InjurySchema } from "../systems/health/schema";
import { itemCatalog } from "../systems/inventory/apply";
import { applyTie } from "../systems/npc/apply";
import { applyNpcBody } from "../systems/npc/body";
import { selectNpcPortraitId } from "../systems/npc/portraits";
import {
  KNOWN_KEPT,
  LEDGER_KEPT,
  MEMORY_KEPT,
  NPC_UNDECIDED_PREFIX,
  type Npc,
  NpcCardSchema,
  NpcSchema,
  type NpcVitals,
  TIMELINE_KEPT,
} from "../systems/npc/schema";
import { addContact, removeContact } from "../systems/phone/apply";
import { NarrativeChangeConflictError, type NarrativeDraft, requireState } from "./narrative-draft";

function vitals(npc: Npc): NpcVitals {
  npc.vitals ??= {
    condition: npc.alive ? "up" : "dead",
    nextInjuryId: 1,
    hurtAt: null,
    scannedAt: null,
    injuries: [],
    symptoms: [],
  };
  return npc.vitals;
}

function body(d: NarrativeDraft, npc: Npc, gear?: string[], chrome?: string[]) {
  if (!gear && !chrome) return;
  npc.body ??= { gear: [], cyberware: [] };
  if (gear) {
    const catalog = itemCatalog(d.data);
    const resolvedGear: string[] = [];
    const unknownGear: string[] = [];
    for (const ref of gear) {
      let id: string;
      try {
        id = d.resolve("item", ref);
      } catch {
        unknownGear.push(ref);
        continue;
      }
      if (
        !d.original("inventory").objects[id] &&
        ![...d.creates("item")].some((row) => row.id === id) &&
        !catalog.get(id)
      ) {
        unknownGear.push(ref);
        continue;
      }
      if (!resolvedGear.includes(id)) resolvedGear.push(id);
    }
    if (unknownGear.length > 0) {
      d.degradeToFact(`${npc.name}随身物件`, `保留目录外随身物描述：${unknownGear.join("、")}`);
    }
    npc.body.gear = resolvedGear;
  }
  if (chrome) {
    const catalog = cyberwareCatalog(d.data);
    const resolvedChrome: string[] = [];
    const placed: CyberwareDef[] = [];
    for (const id of chrome) {
      if (resolvedChrome.includes(id)) continue;
      const def = catalog.get(id);
      if (!def) {
        d.degradeToFact(`${npc.name}义体`, `目录外义体：${id}`);
        continue;
      }
      const check = checkCyberwareInstall(def, placed);
      if (!check.ok) {
        d.degradeToFact(`${npc.name}义体`, `${def.name}（${check.reason}）`);
        continue;
      }
      placed.push(def);
      resolvedChrome.push(def.id);
    }
    npc.body.cyberware = resolvedChrome;
    for (const [device, state] of Object.entries(npc.behaviorChips ?? {})) {
      if (!resolvedChrome.includes(device) && state.mode !== "off") {
        state.mode = "off";
        state.protocol = null;
        state.since = d.time;
        if (state.lastControl && state.lastControl.to === null) state.lastControl.to = d.time;
      }
    }
  }
}

const CANON_LOCKED_FIELDS = new Set(["role", "look", "voice", "samples", "want", "limit"]);

function hasWorkingOptics(d: NarrativeDraft): boolean {
  const installed = d.current("cyberware").installed;
  const broken = d.current("health").brokenChrome;
  const catalog = cyberwareCatalog(d.data);
  const eyes = installed.filter((c) => c.slot === "eyes" && catalog.has(c.id));
  return eyes.length > 0 && eyes.some((c) => !broken.includes(c.id));
}

export function applyNpcScans(d: NarrativeDraft, npcIds: readonly string[]) {
  if (npcIds.length === 0) return;
  for (const id of npcIds) {
    const npc = d.person(id);
    if (!npc.alive) continue;
    if (!hasWorkingOptics(d)) {
      d.notes.push(`当前没有完好的光学义眼，略过对 ${npc.name} 的义眼扫描`);
      continue;
    }
    const result = applyNpcBody(npc, { type: "npcScan", id: npc.id }, d.time, d.data);
    if (!result.ok) throw new NarrativeChangeConflictError(result.reason);
    if (result.notes) d.notes.push(...result.notes);
  }
}

export function applyPeople(d: NarrativeDraft) {
  const current = d.edit("world").location;
  for (const { localId, id, value, evidence } of d.creates("npc")) {
    const {
      existingCard,
      location,
      met = false,
      gear,
      cyberware,
      portraitId,
      faction,
      ...profile
    } = value;
    const { npcs } = d.edit("npc");
    // 确定性自动纠偏：若命中已有卡（重复建卡），自动转为更新原卡，不炸整轮
    const existing =
      npcs[id] ??
      Object.values(npcs).find(
        (candidate) =>
          candidate.name === value.name &&
          (value.alias === undefined || candidate.alias === value.alias),
      );
    if (existing) {
      d.bind("npc", localId, existing.id);
      if (met && existing.alive) {
        existing.met = true;
        existing.lastSeenAt = d.time;
        existing.location = location ? d.place(location) : current;
        existing.lastKnownLocation = existing.location;
      } else if (location) {
        d.runSoft(`人物位置 ${existing.name}`, evidence, () => {
          existing.location = d.place(location);
        });
      }
      if (!existing.canon) {
        if (profile.role && existing.role.startsWith(NPC_UNDECIDED_PREFIX))
          existing.role = profile.role;
        if (profile.look && existing.look.startsWith(NPC_UNDECIDED_PREFIX))
          existing.look = profile.look;
        if (profile.voice && existing.voice.startsWith(NPC_UNDECIDED_PREFIX))
          existing.voice = profile.voice;
        if (profile.outfit) existing.wearing = { text: profile.outfit, at: d.time };
      }
      body(d, existing, gear, cyberware);
      d.notes.push(`人物 ${existing.name} 已建档，重复建卡已自动合并为更新`);
      continue;
    }
    const preset = existingCard
      ? requireState(
          NpcCardSchema.array()
            .parse(d.data.everydayPeople)
            .find((card) => card.id === existingCard),
          `预置卡 ${id}`,
        )
      : undefined;
    const site = location ? d.place(location) : met ? current : null;
    const normalizedFaction =
      faction !== undefined ? d.resolveFactionId(faction, { allowNone: true }) : undefined;
    const npc = NpcSchema.parse({
      id,
      pronoun: "TA",
      role: `${NPC_UNDECIDED_PREFIX}身份`,
      look: `${NPC_UNDECIDED_PREFIX}外貌`,
      voice: `${NPC_UNDECIDED_PREFIX}声线`,
      want: `${NPC_UNDECIDED_PREFIX}诉求`,
      limit: `${NPC_UNDECIDED_PREFIX}底线`,
      ...profile,
      ...(normalizedFaction !== undefined ? { faction: normalizedFaction } : {}),
      ...preset,
      alive: true,
      met,
      location: site,
      lastKnownLocation: met ? site : null,
      lastSeenAt: met ? d.time : null,
      memories: [],
    });
    const choice = NpcPortraitIdSchema.safeParse(portraitId);
    const portrait =
      npc.portraitId ??
      (choice.success ? choice.data : selectNpcPortraitId(npc, Object.values(npcs)));
    if (portrait) npc.portraitId = portrait;
    body(d, npc, gear, cyberware);
    npcs[id] = npc;
  }
  const explicitlyMoved = new Set<string>();
  const pendingScans: string[] = [];
  for (const { id, set } of d.updates("npc")) {
    const npc = d.person(id);
    const wasAlive = npc.alive;
    const {
      gear,
      cyberware,
      contact,
      memories,
      known,
      relation,
      wearing,
      doing,
      knownDoing,
      condition,
      location,
      lastKnownLocation,
      met,
      scanned,
      ledgerAdd,
      ledgerSettle,
      behavior,
      ...fields
    } = set;
    if (!wasAlive) {
      if (fields.alive === true || (condition !== undefined && condition !== "dead")) {
        throw new NarrativeChangeConflictError(`${npc.name} 已经死亡，不能复活`);
      }
      if (fields.following === true) {
        throw new NarrativeChangeConflictError(`${npc.name} 已经死亡，不能随行`);
      }
    }
    const safeFields = npc.canon
      ? Object.fromEntries(
          Object.entries(fields).filter(([key]) => {
            if (!CANON_LOCKED_FIELDS.has(key)) return true;
            d.notes.push(`保留了原作人物 ${npc.name} 的核心档案字段（${key}）`);
            return false;
          }),
        )
      : fields;
    Object.assign(npc, safeFields);
    if (condition) {
      if (set.alive !== undefined && set.alive === (condition === "dead"))
        throw new NarrativeChangeConflictError(`人物 ${id} 的生死与身体状态矛盾`);
      vitals(npc).condition = condition;
      npc.alive = condition !== "dead";
    }
    if (!npc.alive) {
      npc.following = false;
      if (npc.vitals) npc.vitals.condition = "dead";
      // 正文确认已死时，同步揭露先前的离屏死讯，避免人物档案永远显示活着。
      if (
        (set.alive === false || condition === "dead") &&
        npc.offscreenDeath &&
        npc.offscreenDeath.knownAt === null
      ) {
        npc.offscreenDeath.knownAt = d.time;
      }
    } else if (npc.vitals?.condition === "dead") {
      npc.vitals.condition = "up";
    }
    body(d, npc, gear, cyberware);
    // 卡上的 met 记录是否曾经见过；本轮未见面也保留以前的记录。
    const seen = wasAlive && (met || (set.following && npc.alive));
    if (location) {
      npc.location = d.place(location);
      explicitlyMoved.add(npc.id);
    } else if (seen) {
      npc.location = current;
    }
    if (seen) {
      npc.met = true;
      npc.lastSeenAt = d.time;
      npc.lastKnownLocation = npc.location;
    }
    if (lastKnownLocation) npc.lastKnownLocation = d.place(lastKnownLocation);
    if (relation) npc.relation = { text: relation, at: d.time };
    if (wearing) npc.wearing = { text: wearing, at: d.time };
    if (doing && npc.alive) {
      if (npc.doing?.text !== doing) {
        npc.doing = { text: doing, at: d.time };
        npc.timeline.push({ text: doing, at: d.time });
        if (npc.timeline.length > TIMELINE_KEPT) {
          npc.timeline.splice(0, npc.timeline.length - TIMELINE_KEPT);
        }
      }
    }
    if (knownDoing) npc.knownDoing = { text: knownDoing, at: d.time };
    if (memories) {
      const merged = [...npc.memories];
      for (const m of memories) {
        if (!merged.includes(m)) merged.push(m);
      }
      npc.memories = merged.slice(-MEMORY_KEPT);
    }
    if (known) {
      for (const entry of known) {
        if (entry.death === true && npc.offscreenDeath && npc.offscreenDeath.knownAt === null) {
          npc.offscreenDeath.knownAt = d.time;
        }
        if (!npc.known.some((k) => k.text === entry.text)) {
          npc.known.push({ text: entry.text, source: entry.source, at: d.time });
        }
      }
      if (npc.known.length > KNOWN_KEPT) npc.known.splice(0, npc.known.length - KNOWN_KEPT);
    }
    if (ledgerSettle) {
      for (const item of ledgerSettle) {
        const entry = npc.ledger[item.entry - 1];
        if (!entry) {
          d.degradeToFact(`${npc.name}人情了结`, `未定位到第 ${item.entry} 条记录：${item.how}`);
          continue;
        }
        if (entry.settledAt !== null) continue;
        entry.settledAt = d.time;
        entry.how = item.how;
      }
    }
    if (ledgerAdd) {
      for (const entry of ledgerAdd) {
        const dup = npc.ledger.some(
          (e) => e.settledAt === null && e.kind === entry.kind && e.text === entry.text,
        );
        if (dup) continue;
        npc.ledger.push({
          kind: entry.kind,
          text: entry.text,
          ...(entry.amount !== undefined ? { amount: entry.amount } : {}),
          at: d.time,
          settledAt: null,
        });
        while (npc.ledger.length > LEDGER_KEPT) {
          const settled = npc.ledger.findIndex((e) => e.settledAt !== null);
          npc.ledger.splice(settled === -1 ? 0 : settled, 1);
        }
      }
    }
    if (behavior && npc.alive) {
      const states = npc.behaviorChips ?? {};
      for (const step of behavior) {
        const result = applyBehaviorChip(
          states,
          npc.body?.cyberware ?? [],
          step,
          cyberwareCatalog(d.data),
          d.time,
        );
        if (!result.ok) {
          d.degradeToFact(`${npc.name}行为芯片`, result.reason);
        }
      }
      npc.behaviorChips = states;
    }
    if (scanned && npc.alive) {
      pendingScans.push(npc.id);
    }
    if (contact === "connected") addContact(d.edit("phone"), id, npc.name, "exchange", d.time);
    if (contact === "blocked") removeContact(d.edit("phone"), id, npc.name, d.time);
  }
  for (const { value, evidence } of d.creates("tie")) {
    d.runSoft(`人物关系 ${value.a}-${value.b}`, evidence, () => {
      const a = d.person(value.a).id;
      const b = d.person(value.b).id;
      const quote =
        evidence
          ?.map((line) => line.trim())
          .find(
            (line) => line !== "" && (d.narrative === undefined || d.narrative.includes(line)),
          ) ?? evidence?.find((line) => line.trim() !== "")?.trim();
      const baseCmd = {
        type: "tie" as const,
        a,
        b,
        aToB: value.aToB,
        bToA: value.bToA,
        open: value.open ?? true,
        aPlayerKnown: value.aPlayerKnown ?? false,
        bPlayerKnown: value.bPlayerKnown ?? false,
        ...(quote ? { evidence: quote } : {}),
      };
      const facts = d.narrative !== undefined ? { tradeNarrative: d.narrative } : {};
      let res = applyTie(d.edit("npc"), baseCmd, d.time, facts);
      // 若仅因缺少逐字证据而不允许标为玩家已知，自动降级为幕后关系保存，不阻断整轮
      if (!res.ok && (baseCmd.aPlayerKnown || baseCmd.bPlayerKnown)) {
        res = applyTie(
          d.edit("npc"),
          { ...baseCmd, aPlayerKnown: false, bPlayerKnown: false },
          d.time,
          facts,
        );
        if (res.ok) {
          d.notes.push(`人物关系 ${a}-${b} 缺少逐字证据，已暂按幕后关系保存`);
        }
      }
      if (!res.ok) throw new NarrativeChangeConflictError(res.reason);
    });
  }
  return { explicitlyMoved, pendingScans };
}

/** 玩家本轮转场时，同步未显式指定位置的随行同伴，并将昏迷/濒死同伴留在原地。 */
export function syncFollowingAfterTravel(
  d: NarrativeDraft,
  departedFrom: string | null,
  explicitlyMoved: ReadonlySet<string>,
) {
  const destination = d.edit("world").location;
  if (destination === null || destination === departedFrom) return;
  const { npcs } = d.edit("npc");
  for (const person of Object.values(npcs)) {
    if (!person.alive) continue;
    if (person.following) {
      if (person.vitals?.condition === "down" || person.vitals?.condition === "dying") {
        person.following = false;
        if (departedFrom !== null && person.location === null) person.location = departedFrom;
        continue;
      }
      if (explicitlyMoved.has(person.id)) continue;
      person.location = destination;
      person.lastKnownLocation = destination;
      person.lastSeenAt = d.time;
      continue;
    }
    if (departedFrom !== null && person.met && !explicitlyMoved.has(person.id)) {
      if (person.location === null) person.location = departedFrom;
      if (person.lastKnownLocation === null) {
        person.lastKnownLocation = person.location ?? departedFrom;
      }
    }
  }
}

function findInjury(d: NarrativeDraft, id: string, owner?: string) {
  if (owner !== undefined) {
    const ownerId = d.personOrPlayer(owner);
    const list =
      ownerId === "player" ? d.edit("health").injuries : d.person(ownerId).vitals?.injuries;
    const index = list ? list.findIndex((row) => row.id === id) : -1;
    if (!list || index < 0) throw new NarrativeChangeConflictError(`无法定位伤口 ${id}`);
    return { list, index, entry: requireState(list[index], id) };
  }
  const lists = [
    d.edit("health").injuries,
    ...Object.values(d.edit("npc").npcs).flatMap((npc) =>
      npc.vitals ? [npc.vitals.injuries] : [],
    ),
  ];
  const matches = lists.filter((list) => list.some((row) => row.id === id));
  if (matches.length !== 1) throw new NarrativeChangeConflictError(`无法唯一定位伤口 ${id}`);
  const list = requireState(matches[0], id);
  const index = list.findIndex((row) => row.id === id);
  return { list, index, entry: requireState(list[index], id) };
}

function applyChrome(d: NarrativeDraft, broken?: string[]) {
  const changes = [...d.updates("cyberware")];
  if (!changes.length && !broken) return;
  const state = d.edit("cyberware");
  const health = d.edit("health");
  const damaged = new Set(broken ?? health.brokenChrome);
  for (const { id, set, evidence } of changes) {
    d.runSoft(`义体状态 ${id}`, evidence, () => {
      let entry = state.installed.find((row) => row.id === id);
      if (set.installed === false) {
        requireState(entry, `已安装义体 ${id}`);
        if (set.boosted || set.armSide || set.broken)
          throw new NarrativeChangeConflictError(`已拆除的义体 ${id} 不能同时处于使用或损坏状态`);
        state.installed = state.installed.filter((row) => row.id !== id);
        damaged.delete(id);
        if (state.behaviorChips) delete state.behaviorChips[id];
        return;
      }
      if (!entry && set.installed) {
        const { slot } = requireState(cyberwareCatalog(d.data).get(id), `义体 ${id}`);
        entry = { id, slot, installedAt: d.time };
        state.installed.push(entry);
      }
      if (set.armSide) requireState(entry, id).armSide = set.armSide;
      requireState(entry, `已安装义体 ${id}`);
      if (set.broken !== undefined && broken && broken.includes(id) !== set.broken)
        throw new NarrativeChangeConflictError(`义体 ${id} 的损坏状态矛盾`);
      if (set.broken) damaged.add(id);
      if (set.broken === false) damaged.delete(id);
      if (set.boosted) {
        if (damaged.has(id)) throw new NarrativeChangeConflictError(`义体 ${id} 同时损坏和激活`);
        state.boost = { id, lastAt: d.time };
        d.records.push({ type: "cyberware.boost", id });
      } else if (set.boosted === false && state.boost?.id === id) state.boost = null;
    });
  }
  const installed = new Set(state.installed.map((row) => row.id));
  for (const id of [...damaged]) {
    if (!installed.has(id)) {
      damaged.delete(id);
      d.notes.push(`忽略未安装义体的损坏标记 ${id}`);
    }
  }
  health.brokenChrome = [...damaged];
  if (state.boost && (damaged.has(state.boost.id) || !installed.has(state.boost.id)))
    state.boost = null;
}

export function applyBody(d: NarrativeDraft) {
  const [update] = d.updates("health");
  if (update) {
    const { brokenChrome, ...fields } = update.set;
    const health = d.edit("health");
    Object.assign(health, fields);
    if (fields.painSuppressed === false) health.painSuppressedUntil = null;
  }
  applyChrome(d, update?.set.brokenChrome);
  for (const { id, localId, value, evidence } of d.creates("injury")) {
    d.runSoft(`新增伤情 ${id}`, evidence, () => {
      const { owner = "player", ...fields } = value;
      const ownerId = d.personOrPlayer(owner);
      const npc = ownerId === "player" ? undefined : d.person(ownerId);
      if (!fields.tier) {
        d.changes.facts.push({
          action: "create",
          localId,
          value: {
            kind: "fact",
            people: [ownerId],
            text: `${npc?.name ?? "玩家"}受伤：${fields.cause}`.slice(0, 140),
            evidence: { source: "narrative", quote: fields.cause },
          },
        });
        d.bind("fact", localId, id);
        return;
      }
      const injury = InjurySchema.parse({
        ...fields,
        id,
        at: d.time,
        ...(fields.tier === "graze" && fields.healsAt === undefined
          ? { healsAt: d.time + INJURY_HEAL_MINUTES.graze }
          : {}),
      });
      if (npc) {
        const { source, combatSource, ...wound } = injury;
        const state = vitals(npc);
        state.hurtAt = d.time;
        state.injuries.push(wound);
        const seqMatch = /^ni(\d+)$/.exec(wound.id);
        if (seqMatch?.[1]) {
          state.nextInjuryId = Math.max(state.nextInjuryId, Number(seqMatch[1]) + 1);
        }
        if (wound.tier === "lethal" && state.condition !== "dead") state.condition = "dying";
      } else d.edit("health").injuries.push(injury);
    });
  }
  for (const { id, set, evidence } of d.updates("injury")) {
    d.runSoft(`伤口更新 ${id}`, evidence, () => {
      const { owner, ...fields } = set;
      Object.assign(findInjury(d, id, owner).entry, fields);
    });
  }
  for (const { id, value, evidence } of d.creates("symptom")) {
    d.runSoft(`神经症状 ${id}`, evidence, () => {
      const { owner = "player", ...fields } = value;
      const ownerId = d.personOrPlayer(owner);
      if (ownerId === "player") {
        d.edit("humanity").symptoms.push({ ...fields, id, at: d.time });
      } else {
        const state = vitals(d.person(ownerId));
        const existing = state.symptoms.findIndex((s) => s.id === id);
        const entry = { ...fields, id, at: d.time };
        if (existing < 0) state.symptoms.push(entry);
        else state.symptoms[existing] = entry;
      }
    });
  }
  for (const { target, owner, evidence } of d.changes.removals) {
    if (target.kind === "injury") {
      d.runSoft(`移除伤口 ${target.id}`, evidence, () => {
        const { list, index } = findInjury(d, d.resolve("injury", target.id), owner);
        list.splice(index, 1);
      });
    }
    if (target.kind === "symptom") {
      d.runSoft(`移除症状 ${target.id}`, evidence, () => {
        const id = d.resolve("symptom", target.id);
        if (owner !== undefined) {
          const ownerId = d.personOrPlayer(owner);
          const list =
            ownerId === "player" ? d.edit("humanity").symptoms : d.person(ownerId).vitals?.symptoms;
          const index = list ? list.findIndex((row) => row.id === id) : -1;
          if (!list || index < 0) throw new NarrativeChangeConflictError(`无法定位症状 ${id}`);
          list.splice(index, 1);
        } else {
          const lists = [
            d.edit("humanity").symptoms,
            ...Object.values(d.edit("npc").npcs).flatMap((npc) =>
              npc.vitals ? [npc.vitals.symptoms] : [],
            ),
          ];
          const matches = lists.filter((list) => list.some((row) => row.id === id));
          if (matches.length !== 1)
            throw new NarrativeChangeConflictError(`无法唯一定位症状 ${id}`);
          const list = requireState(matches[0], id);
          const index = list.findIndex((row) => row.id === id);
          list.splice(index, 1);
        }
      });
    }
  }
}
