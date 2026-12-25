import {
  acquireProgram,
  applyDiveStep,
  effectiveHeatAt,
  findProgram,
  networkAccess,
  quickhackCatalog,
  syncPlayerDeck,
  thermalConditions,
  wornThermalRelief,
} from "../systems/hacking/apply";
import {
  ACTIVE_HACK_KEEP,
  BREACH_KEEP,
  BREACHED_TARGET_KEEP,
  THERMAL_MAX_HEAT,
} from "../systems/hacking/schema";
import { applyShard, chipContentCatalog, heldChipDefinition } from "../systems/shards/apply";
import { NEURAL_CHIP_SLOTS } from "../systems/shards/schema";
import { NarrativeChangeConflictError, type NarrativeDraft } from "./narrative-draft";

function applyHacking(d: NarrativeDraft) {
  const here = d.current("world").location;
  for (const { set, evidence } of d.updates("hacking")) {
    d.runSoft("电子战骇入", evidence, () => {
      const state = d.edit("hacking");
      const catalog = quickhackCatalog(d.data);
      const hardware = syncPlayerDeck(state, d.current("cyberware"), d.data);
      const inCombat = !!d.current("combat").active;
      if (set.breaches?.length || set.footholds?.length || set.effects?.length) {
        const access = networkAccess(hardware);
        if (!access.ok) throw new NarrativeChangeConflictError(access.reason);
      }
      if (set.breaches) {
        for (const b of set.breaches) {
          const existing = state.breachedNetworks.find(
            (n) => n.name === b.network && n.location === here,
          );
          if (existing) {
            for (const g of b.gains) {
              if (!existing.gains.includes(g)) existing.gains.push(g);
            }
            existing.at = d.time;
          } else {
            state.breachedNetworks.push({
              name: b.network,
              location: here,
              at: d.time,
              gains: [...new Set(b.gains)],
            });
            if (state.breachedNetworks.length > BREACH_KEEP) {
              state.breachedNetworks.splice(0, state.breachedNetworks.length - BREACH_KEEP);
            }
          }
        }
      }
      if (set.footholds) {
        for (const f of set.footholds) {
          const npcId = f.npc ? d.resolvePersonId(f.npc) : undefined;
          const dup = state.breachedTargets.some(
            (row) =>
              row.location === here &&
              (npcId !== undefined ? row.npc === npcId : row.target === f.target),
          );
          if (!dup) {
            state.breachedTargets.push({
              target: f.target,
              ...(npcId ? { npc: npcId } : {}),
              location: here,
              at: d.time,
              ...(f.via ? { via: f.via } : {}),
            });
            if (state.breachedTargets.length > BREACHED_TARGET_KEEP) {
              state.breachedTargets.splice(0, state.breachedTargets.length - BREACHED_TARGET_KEEP);
            }
          }
        }
      }
      if (set.effects) {
        for (const eff of set.effects) {
          const def = catalog.get(eff.program);
          const npcId = eff.npc ? d.resolvePersonId(eff.npc) : undefined;
          state.activeEffects.push({
            program: def?.id ?? eff.program,
            label: eff.label ?? def?.name ?? eff.program,
            category: def?.category ?? null,
            target: eff.target,
            ...(npcId ? { npc: npcId } : {}),
            location: here,
            at: d.time,
            effect: eff.effect,
          });
          if (state.activeEffects.length > ACTIVE_HACK_KEEP) {
            state.activeEffects.splice(0, state.activeEffects.length - ACTIVE_HACK_KEEP);
          }
        }
      }
      if (set.heatDelta) {
        // 与操作入口一致：先结算至当前时刻的自然散热，再叠加本次负荷。零变化保留散热余量。
        const relief = wornThermalRelief(d.data, d.current("inventory"));
        const cooling = thermalConditions(hardware, state.dive !== null, relief);
        const before = effectiveHeatAt(state.thermal, d.time, cooling);
        state.thermal.heat = Math.max(0, Math.min(THERMAL_MAX_HEAT, before + set.heatDelta));
        state.thermal.updatedAt = d.time;
      }
      if (set.dive) {
        const { action, chair, guard, note } = set.dive;
        const outcome = applyDiveStep(
          state,
          { action, chair, guard, reason: note },
          { hardware, now: d.time, inCombat, npcs: d.current("npc").npcs },
        );
        if (!outcome.ok) throw new NarrativeChangeConflictError(outcome.reason);
      }
      if (set.traceAlert) {
        if (!set.traceAlert.active) {
          state.traceAlert = null;
        } else {
          state.traceAlert = {
            at: state.traceAlert?.at ?? d.time,
            location: here,
            target: set.traceAlert.target ?? state.traceAlert?.target ?? "未知追踪源",
            ...(set.traceAlert.exposed !== undefined ? { exposed: set.traceAlert.exposed } : {}),
          };
        }
      }
      if (set.acquirePrograms) {
        for (const progId of set.acquirePrograms) {
          const def = findProgram(catalog, progId);
          if (!def) throw new NarrativeChangeConflictError(`快速破解程序目录里没有「${progId}」`);
          acquireProgram(state, def.id, hardware?.slots ?? 0, inCombat);
        }
      }
    });
  }
}

function applyShards(d: NarrativeDraft) {
  const here = d.current("world").location;
  for (const { set, evidence } of d.updates("shards")) {
    d.runSoft("芯片资料", evidence, () => {
      const state = d.edit("shards");
      for (const read of set.reads ?? []) {
        const res = applyShard(
          state,
          {
            type: "shard",
            contentId: read.contentId,
            partId: read.partId,
            ...(read.carrier ? { carrier: read.carrier } : {}),
            category: read.category ?? "intel",
            kind: read.kind ?? "data",
            title: read.title,
            ...(read.from ? { from: read.from } : {}),
            text: read.text,
            related: read.related ?? [],
          },
          d.time,
          here,
        );
        if (!res.ok) throw new NarrativeChangeConflictError(res.reason);
      }
      const catalog = chipContentCatalog(d.data, state);
      const inv = d.current("inventory");
      for (const op of set.carriers ?? []) {
        const carrier = op.carrier;
        if (op.action === "inspect") {
          if (!state.inspected.includes(carrier)) state.inspected.push(carrier);
        } else if (op.action === "cleanse") {
          if (!state.cleansed.includes(carrier)) state.cleansed.push(carrier);
        } else if (op.action === "drain") {
          if (!state.drained.includes(carrier)) state.drained.push(carrier);
        } else if (op.action === "decrypt") {
          const def = heldChipDefinition(inv, d.data, carrier);
          const content = def?.chipContentId ? catalog.get(def.chipContentId) : undefined;
          const partIds =
            op.parts && op.parts.length > 0
              ? op.parts
              : (content?.parts.filter((p) => p.encrypted).map((p) => p.id) ?? []);
          const current = new Set(state.unlocked[carrier] ?? []);
          for (const pid of partIds) current.add(pid);
          if (current.size > 0) state.unlocked[carrier] = [...current];
        } else if (op.action === "equip") {
          const def = heldChipDefinition(inv, d.data, carrier);
          const contentId = def?.chipContentId ?? carrier;
          if (!state.slots.some((s) => s.carrier === carrier)) {
            if (state.slots.length >= NEURAL_CHIP_SLOTS) {
              throw new NarrativeChangeConflictError(
                `个人神经槽已满（最多 ${NEURAL_CHIP_SLOTS} 枚），无法再插入 ${carrier}`,
              );
            }
            state.slots.push({ carrier, contentId, at: d.time });
          }
        } else if (op.action === "unequip") {
          state.slots = state.slots.filter((s) => s.carrier !== carrier);
        }
      }
    });
  }
}

function applyBraindance(d: NarrativeDraft) {
  const here = d.current("world").location;
  for (const { set, evidence } of d.updates("braindance")) {
    d.runSoft("超梦体验", evidence, () => {
      const state = d.edit("braindance");
      const action = set.action;
      if (!action) return;
      if (action === "play") {
        const work = set.work ?? state.active?.work ?? `bd-${d.time}`;
        const mode = set.mode ?? state.active?.mode ?? "immerse";
        const source = set.carrier
          ? {
              kind: "carrier" as const,
              carrier: set.carrier,
              device: set.device ?? "bd-portable-player",
            }
          : {
              kind: "venue" as const,
              venue: set.venue ?? here ?? "venue",
            };
        if (state.active && state.active.work === work) {
          state.active.mode = mode;
          state.active.status = "playing";
        } else {
          state.active = {
            id: `bd-${work}-${d.time}`,
            work,
            mode,
            source,
            location: here,
            startedAt: d.time,
            position: 0,
            watchedMinutes: 0,
            elapsed: 0,
            status: "playing",
          };
        }
        return;
      }
      if (action === "progress") {
        const work = set.work ?? state.active?.work;
        if (work && set.passage && set.passageText) {
          state.passages[work] ??= {};
          state.passages[work][set.passage] ??= set.passageText;
        }
        if (state.active) {
          state.active.status = "playing";
          state.active.watchedMinutes += Math.max(1, d.time - d.base.time);
          state.active.position += Math.max(1, d.time - d.base.time);
        }
        return;
      }
      if (action === "scan") {
        const work = set.work ?? state.active?.work;
        if (work && set.layer && set.finding) {
          const detail = set.detail ?? `scan-${d.time}-${state.discoveries.length + 1}`;
          const dup = state.discoveries.some(
            (row) => row.work === work && (row.detail === detail || row.finding === set.finding),
          );
          if (!dup) {
            state.discoveries.push({
              work,
              detail,
              layer: set.layer,
              finding: set.finding,
              at: d.time,
            });
          }
        }
        return;
      }
      if (action === "pause") {
        if (state.active) state.active.status = "paused";
        return;
      }
      if (action === "exit" || action === "finish") {
        if (state.active) {
          state.history.push({
            ...state.active,
            outcome: action === "finish" ? "finished" : "exited",
            at: d.time,
          });
          state.active = null;
        }
        return;
      }
      if (action === "record") {
        const workId = set.work ?? `raw-bd-${d.time}`;
        if (!state.works[workId]) {
          const title = set.title ?? `现场超梦原片 ${workId}`;
          const synopsis = set.passageText?.slice(0, 200) ?? title;
          state.works[workId] = {
            id: workId,
            title,
            tier: "raw",
            recorder: d.current("character").name ?? "玩家",
            synopsis,
            durationMinutes: 5,
            ...(here ? { location: here } : {}),
            passages: [
              {
                id: "p1",
                label: "现场原片",
                minutes: 5,
                outline: synopsis,
              },
            ],
            details: [],
          };
          if (set.passageText) {
            state.passages[workId] = { p1: set.passageText };
          }
        }
      }
    });
  }
}

export function applyNetspace(d: NarrativeDraft) {
  applyHacking(d);
  applyShards(d);
  applyBraindance(d);
}
