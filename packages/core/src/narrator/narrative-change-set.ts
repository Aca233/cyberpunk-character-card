import { stateOf } from "../domains";
import { equalDomainValue } from "../domains/values";
import type { Rng } from "../kernel/ports";
import type { ActionRecord } from "../kernel/turnlog";
import type { WorldState } from "../kernel/world";
import type { TurnInput } from "../schemas/turn";
import { applyFlashback, tickFlashback } from "../systems/character/flashback";
import { PAST_FACTS_MAX } from "../systems/character/schema";
import type { CombatState } from "../systems/combat/schema";
import type { CyberwareState } from "../systems/cyberware/schema";
import type { FactionsState } from "../systems/factions/schema";
import type { HealthState } from "../systems/health/schema";
import type { HumanityState } from "../systems/humanity/schema";
import type { InventoryState } from "../systems/inventory/schema";
import type { JobsState } from "../systems/jobs/schema";
import { MemoryAnchorSchema } from "../systems/memory/schema";
import type { NpcState } from "../systems/npc/schema";
import { registry } from "../systems/registry";
import { homeAt } from "../systems/safehouse/apply";
import type { SafehouseState } from "../systems/safehouse/schema";
import { endScene } from "../systems/world/apply";
import { createPlace, markVisit, resolveLocation } from "../systems/world/places";
import type { WorldClockState } from "../systems/world/schema";
import type { ItemFlow } from "./extract-wire";
import { applyAssets } from "./narrative-assets";
import { verifySettlement } from "./narrative-coverage";
import {
  NarrativeChangeConflictError,
  NarrativeDraft,
  requireState,
  scoped,
  WorldTimeConflict,
} from "./narrative-draft";
import { bindExistingEquipment } from "./narrative-equipment";
import { verifyEvidence, verifyFactEvidence } from "./narrative-evidence";
import { applyNarrativeLoot } from "./narrative-loot";
import { applyNetspace } from "./narrative-netspace";
import {
  applyBody,
  applyNpcScans,
  applyPeople,
  syncFollowingAfterTravel,
} from "./narrative-people";
import { NarrativeChangeSetSchema } from "./narrative-schema";
import { applyCombat, applySociety } from "./narrative-society";

export { NarrativeChangeConflictError } from "./narrative-draft";
export {
  type NarrativeChangeSet,
  NarrativeChangeSetSchema,
  type NarrativeChangeTarget,
} from "./narrative-schema";

export interface ApplyNarrativeChangeSetOptions {
  readonly turnId?: string | undefined;
  readonly saveId?: string | undefined;
  readonly baseVersion?: number | undefined;
  readonly rng?: Rng;
  readonly data?: Readonly<Record<string, unknown>> | undefined;
  readonly input?: TurnInput | undefined;
  readonly sceneEnd?: boolean | undefined;
  readonly narrative?: string | undefined;
  readonly itemFlows?: readonly ItemFlow[] | undefined;
  readonly uiActions?: readonly ActionRecord[];
}

function bindEntities(d: NarrativeDraft) {
  for (const { localId, value } of d.creates("npc")) {
    if (value.existingCard) d.bind("npc", localId, value.existingCard);
  }
  for (const { localId, value } of d.creates("place")) {
    const clock = d.edit("world");
    const previous = clock.location;
    const visits = new Map(clock.places.map((p) => [p.id, p.visitedAt]));
    const result = createPlace(clock, value, d.data, d.time);
    if (!result.ok) throw new NarrativeChangeConflictError(result.reason);
    const id = requireState(clock.location, value.name);
    const place = clock.places.find((p) => p.id === id);
    if (place) place.visitedAt = visits.get(id) ?? null;
    d.bind("place", localId, id);
    clock.location = previous;
  }
}

function flashback(d: NarrativeDraft, sceneEnd: boolean) {
  const character = d.edit("character");
  const [update] = d.updates("character");
  if (!character.flashback && !update) return false;
  if (
    sceneEnd ||
    d.changes.updates.some((row) => row.target.kind !== "character") ||
    d.changes.creates.length ||
    d.changes.removals.length ||
    d.changes.facts.length ||
    d.changes.unresolved.length
  )
    throw new NarrativeChangeConflictError("闪回只能记录过往，不能同时改写现实状态");
  const { flashback: action, pastFact } = update?.set ?? {};
  if (action) {
    const command =
      action === "end"
        ? {
            type: "flashback" as const,
            action: "end" as const,
            ...(pastFact ? { fact: pastFact } : {}),
          }
        : { type: "flashback" as const, action: "start" as const, past: action };
    const result = applyFlashback(character, command, d.time);
    if (!result.ok) throw new NarrativeChangeConflictError(result.reason);
    d.records.push(command);
  }
  if (action !== "end") {
    const { past } = requireState(character.flashback, "进行中的闪回");
    if (pastFact) {
      character.pastFacts.push({ past, text: pastFact });
      character.pastFacts = character.pastFacts.slice(-PAST_FACTS_MAX);
    }
    tickFlashback(character);
  }
  return true;
}

function applyWorld(d: NarrativeDraft) {
  const clock = d.edit("world");
  for (const { set } of d.updates("world", () => d.base.time)) {
    if (set.time !== undefined) {
      if (set.time < d.base.time) throw new WorldTimeConflict("现实时间不能倒退");
      if (!Number.isFinite(new Date(set.time * 60_000).getTime()))
        throw new WorldTimeConflict("本轮结束时刻超出游戏日历范围");
      d.time = set.time;
    }
    for (const { id } of d.creates("place")) {
      const place = clock.places.find((p) => p.id === id);
      if (place && !d.original("world").places.some((p) => p.id === id)) place.firstSeenAt = d.time;
    }
    if (set.location) {
      const result = resolveLocation(clock, d.place(set.location), d.data, d.time);
      if (!result.ok) throw new NarrativeChangeConflictError(result.reason);
      clock.location = result.id;
      markVisit(clock, result.id, d.time);
    }
  }
  for (const { id, value } of d.creates("deadline")) {
    clock.deadlines.push({ ...value, id, handledAt: null });
  }
  for (const { id, set, optional } of d.updates("deadline")) {
    optional("world", `期限更新 ${id}`, (candidate) => {
      const entry = requireState(
        candidate.deadlines.find((row) => row.id === id),
        `期限 ${id}`,
      );
      if (set.due !== undefined) entry.due = set.due;
      if (set.handled !== undefined) entry.handledAt = set.handled ? d.time : null;
    });
  }
  for (const { id, set, evidence } of d.updates("site")) {
    d.runSoft(`场地警戒 ${id}`, evidence, () => {
      const sites = d.edit("stealth").sites;
      const location = d.place(id);
      const prev = sites[location] ?? { level: 0, peak: 0 };
      const level = set.alert ?? prev.level;
      const disabled = new Set(prev.disabledEnemyChrome ?? []);
      if (set.disableChrome) disabled.add(set.disableChrome);
      if (set.repairChrome) disabled.delete(set.repairChrome);
      const next: (typeof sites)[string] = {
        ...prev,
        level,
        peak: Math.max(prev.peak, level),
        updatedAt: d.time,
        ...(disabled.size > 0 ? { disabledEnemyChrome: [...disabled] } : {}),
      };
      if (disabled.size === 0) delete next.disabledEnemyChrome;
      if (set.cancelBackup) {
        next.backupEtaMinutes = null;
        next.backupCause = null;
        next.backupArrived = false;
      } else {
        if (set.backupEtaMinutes !== undefined) next.backupEtaMinutes = set.backupEtaMinutes;
        if (set.backupCause !== undefined) next.backupCause = set.backupCause;
        if (set.backupArrived !== undefined) {
          next.backupArrived = set.backupArrived;
          if (set.backupArrived) next.backupEtaMinutes = 0;
        }
      }
      sites[location] = next;
    });
  }
}

function applyCash(d: NarrativeDraft, input?: TurnInput) {
  for (const { set } of d.updates("economy", () => d.original("economy").eddies)) {
    const economy = d.edit("economy");
    const balance = requireState(set.eddies, "现金余额");
    const limit = input?.text.match(
      /(?:消费上限|花费上限|预算上限|最多(?:只)?(?:花|付|出|给)|(?:花费|付款|支付)(?:不能|不得|不)超过)\s*[：:]?\s*(?:€\$|\$)?\s*(\d[\d,]*)/,
    );
    if (limit?.[1]) {
      const cap = Number(limit[1].replaceAll(",", ""));
      const spent = Math.max(economy.eddies - balance, d.expenses);
      if (spent > cap)
        throw new NarrativeChangeConflictError(`正文支出 ${spent} 超过玩家明确上限 ${cap}`);
    }
    economy.eddies = balance;
    if (balance !== d.original("economy").eddies)
      d.notes.push(`现金 ${d.original("economy").eddies} → ${balance} 欧元`);
  }
}

function applyFacts(d: NarrativeDraft, input?: TurnInput) {
  const rows = d.changes.facts;
  if (!rows.length) return;
  const { anchors } = d.edit("memory");
  const { scene, location: place } = d.edit("world");
  const written = new Set<string>();
  for (const row of rows) {
    const id = d.resolve("fact", row.action === "create" ? `new:${row.localId}` : row.id);
    if (written.has(id)) throw new NarrativeChangeConflictError(`事实 ${id} 出现多个最终版本`);
    written.add(id);
    const previous = anchors[id];
    const evidence = row.value.evidence;
    if (!evidence) throw new NarrativeChangeConflictError(`事实 ${id} 缺少来源与原文引文`);
    const confirmed =
      row.action === "resolve" ||
      (row.action === "create" ? row.value.kind : previous?.kind) === "fact";
    if (confirmed && evidence.source === "input")
      throw new NarrativeChangeConflictError(`事实 ${id} 不能仅凭输入意图确认发生或兑现`);
    verifyFactEvidence(
      id,
      evidence.quote,
      (evidence.source === "input" ? input?.text : d.narrative) ?? "",
      confirmed,
      row.value.text,
      row.action === "resolve",
    );
    if (row.action !== "create") {
      requireState(previous, `事实 ${id}`);
      if (row.action === "resolve" && (previous?.kind === "fact" || previous?.kind === "report"))
        throw new NarrativeChangeConflictError(`事实 ${id} 不是可核销的待办`);
      if (previous?.resolution) throw new NarrativeChangeConflictError(`事实 ${id} 已核销`);
    } else if (previous) throw new NarrativeChangeConflictError(`事实 ${id} 已存在`);
    if (row.action === "resolve") {
      if (
        (previous?.kind === "question" && row.value.outcome === "fulfilled") ||
        (previous?.kind !== "question" && row.value.outcome === "answered")
      ) {
        throw new NarrativeChangeConflictError(`事实 ${id} 的核销结果与原待办类型不符`);
      }
      requireState(previous, id).resolution = { ...row.value, evidence, at: d.time, scene };
    } else {
      const people = row.value.people
        ? [...new Set(row.value.people.map((ref) => d.personOrPlayer(ref)))]
        : (previous?.people ?? []);
      const keywords = row.value.keywords ?? previous?.keywords ?? [];
      anchors[id] = MemoryAnchorSchema.parse({
        ...previous,
        ...row.value,
        scene,
        place,
        at: d.time,
        resolution: null,
        id,
        people,
        keywords,
        evidence,
      });
    }
    d.records.push({ type: "narrative.fact", ...row, id });
  }
}

/** 按 turnId 派生的确定性伪随机数：保证断点恢复重演与首轮结算结果完全一致，同时避免永远抽到第 1 项。 */
function seededRng(seedText: string): Rng {
  let state = 2_166_136_261;
  for (let i = 0; i < seedText.length; i += 1) {
    state = Math.imul(state ^ seedText.charCodeAt(i), 16_777_619);
  }
  state >>>= 0;
  return {
    roll(sides: number): number {
      const n = Math.max(1, Math.floor(sides));
      state = (state + 0x6d2b79f5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      const u = ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
      return Math.floor(u * n) + 1;
    },
  };
}

/** 对比提交前后状态，派生应触发的跨系统纯确定性联动信号。 */
function derivePostCommitSignals(
  before: WorldState,
  after: WorldState,
  sceneEnd: boolean,
): string[] {
  const signals: string[] = [];
  const beforeWorld = stateOf<WorldClockState>(before, "world");
  const afterWorld = stateOf<WorldClockState>(after, "world");
  if (afterWorld.location !== null && afterWorld.location !== beforeWorld.location) {
    signals.push("world.arrived");
  }
  const beforeNpcs = stateOf<NpcState>(before, "npc").npcs;
  const afterNpcs = stateOf<NpcState>(after, "npc").npcs;
  if (
    Object.entries(afterNpcs).some(([id, npc]) => !npc.alive && beforeNpcs[id]?.alive !== false)
  ) {
    signals.push("npc.died");
  }
  const beforeHealth = stateOf<HealthState>(before, "health");
  const afterHealth = stateOf<HealthState>(after, "health");
  if (beforeHealth.condition !== "dead" && afterHealth.condition === "dead") {
    signals.push("health.died");
  }
  const beforeHumanity = stateOf<HumanityState>(before, "humanity");
  const afterHumanity = stateOf<HumanityState>(after, "humanity");
  if (!equalDomainValue(beforeHumanity.symptoms, afterHumanity.symptoms)) {
    signals.push("humanity.changed");
  }
  const beforeCombat = stateOf<CombatState>(before, "combat");
  const afterCombat = stateOf<CombatState>(after, "combat");
  if (beforeCombat.active === null && afterCombat.active !== null) {
    signals.push("combat.start");
  }
  if (beforeCombat.active !== null && afterCombat.active === null) {
    signals.push("combat.end");
  }
  const beforeFactions = stateOf<FactionsState>(before, "factions");
  const afterFactions = stateOf<FactionsState>(after, "factions");
  if (!equalDomainValue(beforeFactions.stances, afterFactions.stances)) {
    signals.push("factions.changed");
  }
  const beforeJobs = stateOf<JobsState>(before, "jobs").jobs;
  const afterJobs = stateOf<JobsState>(after, "jobs").jobs;
  const openBefore = new Set(
    beforeJobs
      .filter((job) => job.status === "offered" || job.status === "active")
      .map((job) => job.id),
  );
  if (
    afterJobs.some(
      (job) => openBefore.has(job.id) && job.status !== "offered" && job.status !== "active",
    )
  ) {
    signals.push("job.ended");
  }
  const beforeInv = stateOf<InventoryState>(before, "inventory");
  const afterInv = stateOf<InventoryState>(after, "inventory");
  if (
    !equalDomainValue(beforeInv.backpack, afterInv.backpack) ||
    !equalDomainValue(beforeInv.objects, afterInv.objects)
  ) {
    signals.push("inventory.changed");
  }
  if (!equalDomainValue(beforeInv.claimedQuickhacks, afterInv.claimedQuickhacks)) {
    signals.push("inventory.quickhack");
  }
  const beforeCyber = stateOf<CyberwareState>(before, "cyberware");
  const afterCyber = stateOf<CyberwareState>(after, "cyberware");
  if (
    !equalDomainValue(beforeCyber.installed, afterCyber.installed) ||
    !equalDomainValue(beforeCyber.rig, afterCyber.rig)
  ) {
    signals.push("cyberware.changed");
  }
  if (sceneEnd) {
    signals.push("scene.end");
  }
  return signals;
}

export function applyNarrativeChangeSet(
  world: WorldState,
  raw: unknown,
  options: ApplyNarrativeChangeSetOptions,
) {
  const parsed = NarrativeChangeSetSchema.safeParse(raw);
  if (!parsed.success)
    throw new NarrativeChangeConflictError(`正文变化格式无效：${parsed.error.message}`);
  const changes = parsed.data;
  const turnId = options.turnId ?? JSON.stringify([options.saveId, options.baseVersion]);
  const rng = options.rng ?? seededRng(turnId);
  const d = new NarrativeDraft(world, changes, options.data ?? {}, turnId, options.narrative);
  for (const entry of changes.unresolved) {
    if (entry.kind !== "unmodeled_detail")
      throw new NarrativeChangeConflictError(`${entry.target?.id ?? "正文"}：${entry.reason}`);
    d.notes.push(`未建模细节（未入账）：${entry.reason}`);
  }
  scoped(["world", "people"], () => bindEntities(d));
  scoped(["items", "people"], () => bindExistingEquipment(d));
  d.groupUpdates();
  const departedFrom = d.original("world").location;
  const isFlashback = flashback(d, !!options.sceneEnd);
  if (!isFlashback) {
    verifyEvidence(d);
    scoped(["world"], () => applyWorld(d));
    scoped(["cash"], () => applyCash(d, options.input));
    const { explicitlyMoved, pendingScans } = scoped(["people"], () => applyPeople(d));
    scoped(["body"], () => applyBody(d));
    scoped(["people"], () => applyNpcScans(d, pendingScans));
    syncFollowingAfterTravel(d, departedFrom, explicitlyMoved);
    scoped(["combat", "items"], () => {
      applyCombat(d, rng);
      applyNarrativeLoot(d, options.itemFlows ?? [], rng);
    });
    scoped(["items", "society"], () => applyAssets(d));
    scoped(["society", "combat"], () => applySociety(d, options.input));
    scoped(["netspace"], () => applyNetspace(d));
    verifySettlement(d, options.uiActions ?? [], rng, options.itemFlows);
    scoped(["facts"], () => applyFacts(d, options.input));
    if (options.sceneEnd) {
      endScene(d.edit("world"), d.time);
      d.records.push({ type: "world.endScene" });
    }
  }
  for (const row of changes.creates)
    d.records.push({ type: "narrative.create", ...row, id: d.localIds[row.localId] });
  for (const row of changes.removals) d.records.push({ type: "narrative.remove", ...row });
  const committed = d.commit();
  let settledWorld = committed.world;
  const settledPatches = [...committed.patches];
  if (!isFlashback) {
    const signals = derivePostCommitSignals(world, settledWorld, Boolean(options.sceneEnd));
    if (
      changes.updates.some(
        ({ target, set }) => target.kind === "rest" && set && "rested" in set && set.rested,
      )
    ) {
      signals.push("rest");
    }
    const timeAdvanced = settledWorld.time > world.time;
    if (signals.length > 0 || timeAdvanced) {
      const inCombat = stateOf<CombatState>(settledWorld, "combat").active !== null;
      const currentLocation = stateOf<WorldClockState>(settledWorld, "world").location;
      const homes = stateOf<SafehouseState>(settledWorld, "safehouse").homes;
      // 本轮终点不是过去整段时间的躲藏地点。仅原地、全程非战斗且前后可用的同一住所可累计。
      const hideout =
        currentLocation === departedFrom &&
        !changes.creates.some((row) => row.kind === "trip" || row.kind === "foe") &&
        !inCombat &&
        d.original("combat").active === null &&
        homes.some(
          (home) =>
            !home.locked &&
            homeAt(home, currentLocation, d.data) &&
            d
              .original("safehouse")
              .homes.some(
                (previous) =>
                  previous.id === home.id &&
                  !previous.locked &&
                  homeAt(previous, departedFrom, d.data),
              ),
        );
      const applyCtx = {
        rng,
        ...(options.data ? { data: options.data } : {}),
        facts: {
          narrativeTravelSynced: true,
          inCombat,
          hideout,
          ...(departedFrom !== null ? { actionStartLocation: departedFrom } : {}),
        },
      };
      for (const signal of signals) {
        const reacted = registry.signal(settledWorld, signal, applyCtx);
        settledWorld = reacted.world;
        settledPatches.push(...reacted.patches);
      }
      if (timeAdvanced) {
        const ticked = registry.advancePassiveClocks(settledWorld, world.time, applyCtx);
        settledWorld = ticked.world;
        settledPatches.push(...ticked.patches);
      }
    }
  }
  return {
    world: settledWorld,
    patches: settledPatches,
    records: d.records,
    notes: d.notes,
    localIds: d.localIds,
    unresolved: changes.unresolved,
  };
}
export type AppliedNarrativeChangeSet = ReturnType<typeof applyNarrativeChangeSet>;
