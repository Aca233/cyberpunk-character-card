import { NpcPortraitIdSchema } from "../shared/npc-portraits";
import { cyberwareCatalog } from "../systems/cyberware/apply";
import { InjurySchema } from "../systems/health/schema";
import { itemCatalog } from "../systems/inventory/apply";
import { selectNpcPortraitId } from "../systems/npc/portraits";
import {
  KNOWN_KEPT,
  MEMORY_KEPT,
  NPC_UNDECIDED_PREFIX,
  type Npc,
  NpcCardSchema,
  NpcSchema,
  type NpcVitals,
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
  if (gear)
    npc.body.gear = gear.map((ref) => {
      const id = d.resolve("item", ref);
      if (
        !d.original("inventory").objects[id] &&
        ![...d.creates("item")].some((row) => row.id === id)
      )
        requireState(itemCatalog(d.data).get(id), `物品 ${id}`);
      return id;
    });
  if (chrome)
    npc.body.cyberware = chrome.map(
      (id) => requireState(cyberwareCatalog(d.data).get(id), `义体 ${id}`).id,
    );
}

export function applyPeople(d: NarrativeDraft) {
  const current = d.edit("world").location;
  for (const { id, value } of d.creates("npc")) {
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
    if (npcs[id]) throw new NarrativeChangeConflictError(`人物 ${id} 已存在，应更新原人物`);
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
  for (const { id, set } of d.updates("npc")) {
    const npc = d.person(id);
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
      ...fields
    } = set;
    Object.assign(npc, fields);
    body(d, npc, gear, cyberware);
    // 卡上的 met 记录是否曾经见过；本轮未见面也保留以前的记录。
    const seen = met || set.following;
    if (location) npc.location = d.place(location);
    else if (seen) npc.location = current;
    if (seen) {
      npc.met = true;
      npc.lastSeenAt = d.time;
      npc.lastKnownLocation = npc.location;
    }
    if (lastKnownLocation) npc.lastKnownLocation = d.place(lastKnownLocation);
    if (relation) npc.relation = { text: relation, at: d.time };
    if (wearing) npc.wearing = { text: wearing, at: d.time };
    if (doing) npc.doing = { text: doing, at: d.time };
    if (knownDoing) npc.knownDoing = { text: knownDoing, at: d.time };
    if (memories) npc.memories = [...npc.memories, ...memories].slice(-MEMORY_KEPT);
    if (known)
      npc.known = [...npc.known, ...known.map((entry) => ({ ...entry, at: d.time }))].slice(
        -KNOWN_KEPT,
      );
    if (condition) {
      if (set.alive !== undefined && set.alive === (condition === "dead"))
        throw new NarrativeChangeConflictError(`人物 ${id} 的生死与身体状态矛盾`);
      vitals(npc).condition = condition;
      npc.alive = condition !== "dead";
    }
    if (!npc.alive) {
      npc.following = false;
      if (npc.vitals) npc.vitals.condition = "dead";
    } else if (npc.vitals?.condition === "dead") npc.vitals.condition = "up";
    if (contact === "connected") addContact(d.edit("phone"), id, npc.name, "exchange", d.time);
    if (contact === "blocked") removeContact(d.edit("phone"), id, npc.name, d.time);
  }
}

function findInjury(d: NarrativeDraft, id: string) {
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
  for (const { id, set } of changes) {
    let entry = state.installed.find((row) => row.id === id);
    if (set.installed === false) {
      requireState(entry, `已安装义体 ${id}`);
      if (set.boosted || set.armSide || set.broken)
        throw new NarrativeChangeConflictError(`已拆除的义体 ${id} 不能同时处于使用或损坏状态`);
      state.installed = state.installed.filter((row) => row.id !== id);
      damaged.delete(id);
      if (state.behaviorChips) delete state.behaviorChips[id];
      continue;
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
  }
  const installed = new Set(state.installed.map((row) => row.id));
  for (const id of damaged)
    if (!installed.has(id)) throw new NarrativeChangeConflictError(`损坏列表引用未安装义体 ${id}`);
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
  for (const { id, localId, value } of d.creates("injury")) {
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
      continue;
    }
    const injury = InjurySchema.parse({ ...fields, id, at: d.time });
    if (npc) {
      const { source, combatSource, ...wound } = injury;
      const state = vitals(npc);
      state.hurtAt = d.time;
      state.injuries.push(wound);
    } else d.edit("health").injuries.push(injury);
  }
  for (const { id, set } of d.updates("injury")) Object.assign(findInjury(d, id).entry, set);
  for (const { id, value } of d.creates("symptom"))
    d.edit("humanity").symptoms.push({ ...value, id, at: d.time });
  for (const { target } of d.changes.removals) {
    if (target.kind === "injury") {
      const { list, index } = findInjury(d, d.resolve("injury", target.id));
      list.splice(index, 1);
    }
    if (target.kind === "symptom") {
      const { symptoms } = d.edit("humanity");
      const id = d.resolve("symptom", target.id);
      const index = symptoms.findIndex((row) => row.id === id);
      if (index < 0) throw new NarrativeChangeConflictError(`找不到症状 ${id}`);
      symptoms.splice(index, 1);
    }
  }
}
