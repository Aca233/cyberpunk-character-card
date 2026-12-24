import { evidenceMatches } from "../shared/evidence";
import { NpcPortraitIdSchema } from "../shared/npc-portraits";
import {
  applyBodyPatch,
  installOnRig,
  previewInstallOnRig,
  rebalancePower,
  removeFromRig,
} from "../systems/cyberware/anatomy/engine";
import {
  ensureBodyRig,
  projectInstalledFromRig,
  resolveArchetypeId,
  resolveDefaultNodes,
} from "../systems/cyberware/anatomy/sync";
import { applyBoost, cyberwareCatalog, installedCyberwareProbes } from "../systems/cyberware/apply";
import { applyBehaviorChip } from "../systems/cyberware/behavior";
import { archetypeOf } from "../systems/cyberware/catalog";
import {
  brokenChromeIds,
  checkCyberwareInstall,
  cyberwareExclusiveGroup,
} from "../systems/cyberware/schema";
import { INJURY_HEAL_MINUTES } from "../systems/health/injuries";
import { InjurySchema } from "../systems/health/schema";
import { applySyncHumanity } from "../systems/humanity/apply";
import { SyncHumanitySchema } from "../systems/humanity/schema";
import { applyTie } from "../systems/npc/apply";
import { applyNpcBody } from "../systems/npc/body";
import {
  confirmsDeathNews,
  memoryBlocked,
  recordKnowledge,
  rememberBond,
} from "../systems/npc/memory";
import { selectNpcPortraitId } from "../systems/npc/portraits";
import { isNpcOnStage } from "../systems/npc/presence";
import {
  LEDGER_KEPT,
  NPC_UNDECIDED_PREFIX,
  type Npc,
  NpcCardSchema,
  NpcSchema,
  type NpcVitals,
  TIMELINE_KEPT,
} from "../systems/npc/schema";
import { addContact, removeContact } from "../systems/phone/apply";
import { BLACKOUTS_KEPT, DEPENDENCE_WINDOW } from "../systems/psychosis/schema";
import { foldEntityAlias } from "./entity-aliases";
import { NarrativeChangeConflictError, type NarrativeDraft, requireState } from "./narrative-draft";
import { bindNpcEquipment } from "./narrative-equipment";
import { extractSpeech } from "./speech";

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

const CANON_LOCKED_FIELDS = new Set(["role", "look", "voice", "samples", "want", "limit"]);

function hasWorkingOptics(d: NarrativeDraft): boolean {
  const cyber = d.current("cyberware");
  const catalog = cyberwareCatalog(d.data);
  const eyes = cyber.installed.filter((c) => c.slot === "eyes" && catalog.has(c.id));
  if (eyes.length === 0) return false;
  if (!cyber.rig) return eyes.some((c) => !c.broken);
  const rigItems = Object.values(cyber.rig.items);
  return eyes.some((c) => {
    if (c.broken) return false;
    const instances = rigItems.filter((item) => item.modelId === c.id);
    return instances.length === 0 || instances.some((item) => item.online);
  });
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

/** 同一个人的更新会合并，不能拿另一个字段（如换装、到场）的证据给记忆或死讯授权。 */
function recordEvidence(
  d: NarrativeDraft,
  id: string,
  field: "memories" | "known",
  narrative: string,
) {
  return d.changes.updates.flatMap(({ target, set, evidence }) => {
    if (target.kind !== "npc" || !set || !(field in set) || d.resolve("npc", target.id) !== id)
      return [];
    return evidence?.filter((quote) => evidenceMatches(narrative, quote)) ?? [];
  });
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
    const everydayParsed = NpcCardSchema.array().safeParse(d.data.everydayPeople);
    const everydayCards = everydayParsed.success ? everydayParsed.data : [];
    const wantedKeys = new Set(
      [value.name, value.alias].filter((s): s is string => Boolean(s?.trim())).map(foldEntityAlias),
    );
    const matchesIdentity = (candidate: {
      readonly name: string;
      readonly alias?: string | undefined;
    }) => {
      const own = [candidate.name, candidate.alias]
        .filter((s): s is string => Boolean(s?.trim()))
        .map(foldEntityAlias);
      return own.some((key) => wantedKeys.has(key));
    };
    const preset = existingCard
      ? requireState(
          everydayCards.find((card) => card.id === existingCard),
          `预置卡 ${id}`,
        )
      : (() => {
          const hits = everydayCards.filter(matchesIdentity);
          return hits.length === 1 ? hits[0] : undefined;
        })();
    // 确定性自动纠偏：若命中已有卡（精确 id、预置街坊 id、或唯一姓名/外号匹配），自动转为更新原卡，不炸整轮
    const existing =
      npcs[id] ??
      (preset ? npcs[preset.id] : undefined) ??
      (() => {
        const hits = Object.values(npcs).filter(matchesIdentity);
        return hits.length === 1 ? hits[0] : undefined;
      })();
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
        if (profile.pronoun && existing.pronoun === "TA") existing.pronoun = profile.pronoun;
        if (profile.role && existing.role.startsWith(NPC_UNDECIDED_PREFIX))
          existing.role = profile.role;
        if (profile.look && existing.look.startsWith(NPC_UNDECIDED_PREFIX))
          existing.look = profile.look;
        if (profile.voice && existing.voice.startsWith(NPC_UNDECIDED_PREFIX))
          existing.voice = profile.voice;
        if (profile.want && existing.want.startsWith(NPC_UNDECIDED_PREFIX))
          existing.want = profile.want;
        if (profile.limit && existing.limit.startsWith(NPC_UNDECIDED_PREFIX))
          existing.limit = profile.limit;
        if (profile.samples?.length && existing.samples.length === 0)
          existing.samples = [...profile.samples];
        if (faction !== undefined && existing.faction === "none") {
          existing.faction = d.resolveFactionId(faction, { allowNone: true });
        }
        if (profile.outfit) existing.wearing = { text: profile.outfit, at: d.time };
      }
      // 重复建卡不是换装请求，已登记清单只能由 profiles 明确变更。
      if (!existing.body) bindNpcEquipment(d, existing, gear, cyberware);
      d.notes.push(`人物 ${existing.name} 已建档，重复建卡已自动合并为更新`);
      continue;
    }
    const finalId = preset?.id ?? id;
    if (finalId !== id) d.bind("npc", localId, finalId);
    const site = location ? d.place(location) : met ? current : null;
    const normalizedFaction =
      faction !== undefined ? d.resolveFactionId(faction, { allowNone: true }) : undefined;
    const npc = NpcSchema.parse({
      id: finalId,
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
    if (!npc.body) bindNpcEquipment(d, npc, gear, cyberware);
    npcs[finalId] = npc;
  }
  let speech: ReturnType<typeof extractSpeech> | undefined;
  const clock = d.current("world");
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
      // 重申死亡事实不等于玩家得知死讯。只有下方独立的知情记录才能公开离屏死亡。
    } else if (npc.vitals?.condition === "dead") {
      npc.vitals.condition = "up";
    }
    if (npc.following && (npc.vitals?.condition === "down" || npc.vitals?.condition === "dying")) {
      npc.following = false;
      d.notes.push(`${npc.name}当前处于失能/濒死状态，暂无法随行`);
    }
    bindNpcEquipment(d, npc, gear, cyberware);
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
    if (known?.length) {
      speech ??= extractSpeech(d.narrative ?? "", d.current("npc").npcs);
      const accepted = [];
      const quotes = recordEvidence(d, id, "known", speech.narrative);
      for (const entry of known) {
        const verified = quotes.length > 0 || evidenceMatches(speech.narrative, entry.text);
        if (!verified) {
          d.notes.push(`关于${npc.name}的情报缺少本轮正文证据，未写入玩家认知`);
          continue;
        }
        const confirmed =
          entry.death === true &&
          confirmsDeathNews(
            npc,
            d.current("npc").npcs,
            speech.narrative,
            quotes.length ? quotes : [entry.text],
          );
        const issue = recordKnowledge(npc, entry, d.time, clock.scene, confirmed);
        if (issue) d.notes.push(issue);
        else accepted.push(entry);
      }
      if (accepted.length) set.known = accepted;
      else delete set.known;
    }
    if (ledgerSettle) {
      for (const item of ledgerSettle) {
        const entry = npc.ledger[item.entry - 1];
        if (!entry || entry.settledAt !== null)
          throw new NarrativeChangeConflictError(
            `${npc.name}第 ${item.entry} 条往来不存在或已经结清`,
          );
        entry.settledAt = d.time;
        entry.how = item.how;
      }
    }
    if (ledgerAdd) {
      for (const entry of ledgerAdd) {
        const dup = npc.ledger.some(
          (e) => e.settledAt === null && e.kind === entry.kind && e.text === entry.text,
        );
        if (dup && entry.amount)
          throw new NarrativeChangeConflictError(
            `${npc.name}有同一笔未结清的往来，不能重复登记金额`,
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
          const index = settled === -1 ? npc.ledger.findIndex((e) => !e.amount) : settled;
          if (index < 0)
            throw new NarrativeChangeConflictError(`${npc.name}往来已满，不能覆盖未结清的欠款`);
          npc.ledger.splice(index, 1);
        }
      }
    }
    const blockedBefore = memories?.length && memoryBlocked(npc, d.data);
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
    if (memories?.length) {
      speech ??= extractSpeech(d.narrative ?? "", d.current("npc").npcs);
      const accepted = [];
      const quotes = recordEvidence(d, id, "memories", speech.narrative);
      const remote = speech.lines.filter((line) => line.speaker === id && line.channel !== "现场");
      const onsite = npc.met && isNpcOnStage(npc, clock);
      for (const text of memories) {
        const proof = quotes.length ? quotes : [text];
        const messaged = remote.some((line) =>
          proof.some((q) => evidenceMatches(line.quote, q) || evidenceMatches(q, line.quote)),
        );
        if (
          !npc.alive ||
          blockedBefore ||
          memoryBlocked(npc, d.data) ||
          (!onsite && !messaged) ||
          (!quotes.length && !evidenceMatches(speech.narrative, text))
        ) {
          d.notes.push(`${npc.name}缺少可亲历或通信获知的正文依据，未写入共同记忆`);
          continue;
        }
        rememberBond(npc, text, {
          kind: messaged ? "message" : "onsite",
          scene: clock.scene,
          at: d.time,
        });
        accepted.push(text);
      }
      // updates 的 set 也是结算回执，未授权内容不能以“已采纳”身份流入回放。
      if (accepted.length) set.memories = accepted;
      else delete set.memories;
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
  const catalog = cyberwareCatalog(d.data);
  if (!state.rig) state.rig = ensureBodyRig(state, catalog);
  const brokenIds = broken?.map((ref) => d.resolve("cyberware", ref));
  const damaged = new Set(brokenIds ?? brokenChromeIds(state));
  const removedModels: string[] = [];
  const addedEntries: Array<{ id: string; armSide?: "left" | "right" | "both" }> = [];
  let patchApplied = false;

  for (const { id, set, evidence } of changes) {
    d.runSoft(`义体状态 ${id}`, evidence, () => {
      if (set.bodyPatch) {
        if (!state.rig) state.rig = ensureBodyRig(state, catalog);
        const res = applyBodyPatch(state.rig, set.bodyPatch);
        if (!res.ok) throw new NarrativeChangeConflictError(res.reason);
        patchApplied = true;
        if (res.note) d.notes.push(res.note);
        if (set.bodyPatch.op === "amputate") {
          const limbMap: Readonly<
            Record<string, "left-arm" | "right-arm" | "left-leg" | "right-leg">
          > = {
            left_arm: "left-arm",
            right_arm: "right-arm",
            left_leg: "left-leg",
            right_leg: "right-leg",
          };
          const limb = limbMap[set.bodyPatch.nodeId];
          if (limb) {
            const health = d.edit("health");
            if (!health.lostLimbs.includes(limb)) health.lostLimbs.push(limb);
          }
        }
        return;
      }
      let entry = state.installed.find((row) => row.id === id);
      if (set.installed === false) {
        requireState(entry, `已安装义体 ${id}`);
        if (set.boosted || set.armSide || set.broken)
          throw new NarrativeChangeConflictError(`已拆除的义体 ${id} 不能同时处于使用或损坏状态`);
        state.installed = state.installed.filter((row) => row.id !== id);
        removedModels.push(id);
        damaged.delete(id);
        if (state.behaviorChips) delete state.behaviorChips[id];
        return;
      }
      if (!entry && set.installed) {
        const { slot } = requireState(catalog.get(id), `义体 ${id}`);
        entry = { id, slot, installedAt: d.time };
        state.installed.push(entry);
        addedEntries.push({ id, ...(set.armSide ? { armSide: set.armSide } : {}) });
      }
      if (set.armSide) {
        const arm = requireState(entry, id);
        if (arm.slot !== "arms" || (arm.armSide && arm.armSide !== set.armSide))
          throw new NarrativeChangeConflictError(`义体 ${id} 不能改写已安装的侧别`);
        arm.armSide = set.armSide;
      }
      requireState(entry, `已安装义体 ${id}`);
      if (set.broken !== undefined && brokenIds && brokenIds.includes(id) !== set.broken)
        throw new NarrativeChangeConflictError(`义体 ${id} 的损坏状态矛盾`);
      if (set.broken) damaged.add(id);
      if (set.broken === false) damaged.delete(id);
      if (set.boosted) {
        if (damaged.has(id)) throw new NarrativeChangeConflictError(`义体 ${id} 同时损坏和激活`);
        const outcome = applyBoost(state, id, catalog, d.time, [...damaged]);
        if (!outcome.ok) throw new NarrativeChangeConflictError(outcome.reason);
        if (outcome.notes) d.notes.push(...outcome.notes);
        for (const emitted of outcome.emit ?? []) {
          const parsedSync = SyncHumanitySchema.safeParse(emitted);
          if (parsedSync.success) {
            const synced = applySyncHumanity(d.edit("humanity"), parsedSync.data, d.time);
            if (synced.ok && synced.notes) d.notes.push(...synced.notes);
          }
        }
        d.records.push({ type: "cyberware.boost", id });
      } else if (set.boosted === false && state.boost?.id === id) state.boost = null;
    });
  }

  if (patchApplied && state.rig) {
    state.installed = projectInstalledFromRig(state.rig, catalog);
  }

  const installed = new Set(state.installed.map((row) => row.id));
  for (const id of [...damaged]) {
    if (!installed.has(id)) {
      damaged.delete(id);
      d.notes.push(`忽略未安装义体的损坏标记 ${id}`);
    }
  }
  for (const entry of state.installed) {
    if (damaged.has(entry.id)) entry.broken = true;
    else delete entry.broken;
  }
  if (state.boost && (damaged.has(state.boost.id) || !installed.has(state.boost.id)))
    state.boost = null;

  // 增量同步到 BodyRig：保留已有热区、暗伤、愈合期、配电方案与物理断网状态
  if (state.rig) {
    for (const modelId of removedModels) {
      for (const inst of Object.values(state.rig.items)) {
        if (inst.modelId === modelId) removeFromRig(state.rig, inst.instanceId);
      }
    }
    for (const added of addedEntries) {
      const def = catalog.get(added.id);
      if (!def) continue;
      const archId = resolveArchetypeId(def);
      const arch = archetypeOf(archId);
      if (!arch) continue;
      for (const nodeId of resolveDefaultNodes(def, added.armSide)) {
        if (Object.values(state.rig.items).some((i) => i.modelId === def.id && i.nodeId === nodeId))
          continue;
        const preview = previewInstallOnRig(state.rig, {
          modelId: def.id,
          archetypeId: archId,
          nodeId,
          mountId: arch.mountId,
          volumeCost: def.volumeCost,
          powerDraw: def.powerDraw,
        });
        installOnRig(
          state.rig,
          {
            modelId: def.id,
            archetypeId: archId,
            nodeId,
            mountId: arch.mountId,
            volumeCost: def.volumeCost,
            powerDraw: def.powerDraw,
            ...(preview.blockers.length > 0
              ? { replaceInstanceIds: preview.blockers.map((b) => b.instanceId) }
              : {}),
          },
          d.time,
        );
      }
    }
    if (!patchApplied && (damaged.size > 0 || broken !== undefined)) {
      let changedIntegrity = false;
      for (const inst of Object.values(state.rig.items)) {
        const shouldBreak = damaged.has(inst.modelId);
        if (shouldBreak && inst.integrity === "intact") {
          inst.integrity = "disabled";
          inst.online = false;
          changedIntegrity = true;
        } else if (
          !shouldBreak &&
          (inst.integrity === "disabled" || inst.integrity === "destroyed")
        ) {
          inst.integrity = "intact";
          changedIntegrity = true;
        }
      }
      if (changedIntegrity) rebalancePower(state.rig);
    }
  }

  const beforeIds = d.original("cyberware").installed.map((row) => row.id);
  const afterIds = state.installed.map((row) => row.id);
  const installedChanged =
    beforeIds.length !== afterIds.length || beforeIds.some((id, idx) => afterIds[idx] !== id);
  if (installedChanged) {
    // 同组拆装全部落到草稿后再验槽位，不能因抽取顺序误拒替换，或默认挤掉另一侧。
    const probes = installedCyberwareProbes(state.installed, catalog);
    for (const probe of probes) {
      if (beforeIds.includes(probe.id)) continue;
      const checked = checkCyberwareInstall(probe, probes);
      if (!checked.ok)
        throw new NarrativeChangeConflictError(`义体 ${probe.id}：${checked.reason}`);
    }
    const fullBorgDef = state.installed
      .map((entry) => catalog.get(entry.id))
      .find((def) => def && cyberwareExclusiveGroup(def) === "fullBorg");
    if (fullBorgDef) {
      const synced = applySyncHumanity(
        d.edit("humanity"),
        {
          type: "humanity.sync",
          id: "chrome-overload",
          action: "set",
          stage: "unstable",
          symptom: `全身义体（${fullBorgDef.name}）带来持续肢体异化与感官剥离，需休养与免疫压制`,
          reason: `完成全身义体机架「${fullBorgDef.name}」改造`,
        },
        d.time,
      );
      if (synced.ok && synced.notes) d.notes.push(...synced.notes);
    } else if (d.current("humanity").symptoms.some((s) => s.id === "chrome-overload")) {
      const synced = applySyncHumanity(
        d.edit("humanity"),
        {
          type: "humanity.sync",
          id: "chrome-overload",
          action: "clear",
          reason: "解除全身义体机架后，肢体异化感回落",
        },
        d.time,
      );
      if (synced.ok && synced.notes) d.notes.push(...synced.notes);
    }
  }
}

export function applyBody(d: NarrativeDraft) {
  const [update] = d.updates("health");
  if (update) {
    const { brokenChrome, ...fields } = update.set;
    const health = d.edit("health");
    const prevLimbs = new Set(health.lostLimbs);
    Object.assign(health, fields);
    if (fields.painSuppressed === false) health.painSuppressedUntil = null;
    // 若本轮新增断肢，反向同步截肢到 BodyRig 对应节点
    const addedLimbs = health.lostLimbs.filter((l) => !prevLimbs.has(l));
    if (addedLimbs.length > 0) {
      const cyber = d.edit("cyberware");
      const catalog = cyberwareCatalog(d.data);
      if (!cyber.rig) cyber.rig = ensureBodyRig(cyber, catalog);
      const limbNodeMap: Readonly<Record<string, string>> = {
        "left-arm": "left_arm",
        "right-arm": "right_arm",
        "left-leg": "left_leg",
        "right-leg": "right_leg",
      };
      for (const limb of addedLimbs) {
        const nodeId = limbNodeMap[limb];
        if (nodeId) {
          applyBodyPatch(cyber.rig, { op: "amputate", nodeId, reason: "战斗或事故断肢同步" });
        }
      }
      cyber.installed = projectInstalledFromRig(cyber.rig, catalog);
    }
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
  for (const { set, evidence } of d.updates("psychosis")) {
    d.runSoft("赛博精神病状态", evidence, () => {
      const psy = d.edit("psychosis");
      const scene = d.current("world").scene;
      if (set.action === "episode") {
        psy.episodeScene = scene;
      } else if (set.action === "blackoutStart") {
        psy.episodeScene = scene;
        if (!psy.blackouts.some((b) => b.to === null)) {
          psy.blackouts.push({ scene, from: d.time, to: null });
          if (psy.blackouts.length > BLACKOUTS_KEPT) {
            psy.blackouts.splice(0, psy.blackouts.length - BLACKOUTS_KEPT);
          }
        }
      } else if (set.action === "blackoutEnd") {
        for (const b of psy.blackouts) {
          if (b.to === null) b.to = d.time;
        }
        psy.episodeScene = null;
      } else if (set.action === "lostControl") {
        psy.lostControl += 1;
        psy.episodeScene = scene;
      } else if (set.action === "suppressant") {
        psy.doses = psy.doses.filter((t) => d.time - t <= DEPENDENCE_WINDOW);
        psy.doses.push(d.time);
      }
    });
  }
  for (const { set, evidence } of d.updates("rest")) {
    d.runSoft("休整与药物", evidence, () => {
      const clock = d.edit("world");
      if (set.rested) {
        clock.phasesAwake = 0;
        clock.awakeMinutes = 0;
        clock.restMinutes = 0;
        clock.restUntil = d.time;
      }
      if (set.blackLace) {
        clock.blackLaceDoses = [
          ...clock.blackLaceDoses.filter((t) => d.time - t <= 7 * 1440),
          d.time,
        ];
        clock.blackLaceActiveUntil = Math.max(clock.blackLaceActiveUntil ?? 0, d.time + 240);
      }
      if (set.caffeine) {
        clock.caffeineDoses = [
          ...(clock.caffeineDoses ?? []).filter((t) => d.time - t <= 1440),
          d.time,
        ];
        clock.caffeineUntil = Math.max(clock.caffeineUntil ?? 0, d.time + 240);
      }
    });
  }
}
