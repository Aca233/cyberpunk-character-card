import type { BodyPatch, BodyRig, InstalledItem } from "../schemas/body-rig";
import { evidenceMatches } from "../shared/evidence";
import {
  applyBodyPatch,
  convertRigToFbc,
  installOnRig,
  removeFromRig,
} from "../systems/cyberware/anatomy/engine";
import {
  cyberwareInstallRank,
  ensureBodyRig,
  projectInstalledFromRig,
  resolveArchetypeId,
  resolveDefaultNodes,
  resolveMountId,
} from "../systems/cyberware/anatomy/sync";
import { applyBoost, cyberwareCatalog } from "../systems/cyberware/apply";
import { archetypeOf } from "../systems/cyberware/catalog";
import {
  type ArmSide,
  brokenChromeIds,
  type CyberwareDef,
  type CyberwareState,
  cyberwareExclusiveGroup,
} from "../systems/cyberware/schema";
import { bindRigPart, partId, releaseRigPart } from "../systems/cyberware/stock";
import { fbcSymptom, limbChanges } from "../systems/cyberware/surgery";
import { isItemEffective } from "../systems/cyberware/telemetry";
import { applyLimb } from "../systems/health/apply";
import { HealthInternalSchemas, type Limb } from "../systems/health/schema";
import { applySyncHumanity } from "../systems/humanity/apply";
import { SyncHumanitySchema } from "../systems/humanity/schema";
import { NarrativeChangeConflictError, type NarrativeDraft, requireState } from "./narrative-draft";
import { requireNarration } from "./narrative-evidence";

const limbNodes: Record<Limb, string> = {
  "left-arm": "left_arm",
  "right-arm": "right_arm",
  "left-leg": "left_leg",
  "right-leg": "right_leg",
};

/** 型号、侧别和实例同时给出时必须指向同一件。找不到型号不能降级成整个节点受损。 */
function patchInstance(rig: BodyRig, patch: BodyPatch): InstalledItem | undefined {
  const instanceId = "instanceId" in patch && patch.instanceId;
  const modelId = "modelId" in patch && patch.modelId;
  const nodeId = "nodeId" in patch && patch.nodeId;
  if (!instanceId && !modelId) return undefined;
  const matches = Object.values(rig.items).filter(
    (item) =>
      (!instanceId || item.instanceId === instanceId) &&
      (!modelId || item.modelId === modelId) &&
      (!nodeId || item.nodeId === nodeId),
  );
  if (matches.length !== 1)
    throw new NarrativeChangeConflictError(
      `无法唯一定位已装义体 ${instanceId || modelId}，请核对实例与节点 ${nodeId || "（未指定）"}`,
    );
  return matches[0];
}

function fitModel(
  state: CyberwareState,
  def: CyberwareDef,
  side: ArmSide | undefined,
  now: number,
) {
  const rig = requireState(state.rig, "玩家挂点树");
  const archetypeId = resolveArchetypeId(def);
  const arch = requireState(archetypeOf(archetypeId), `义体原型 ${archetypeId}`);
  if (arch.fbcChassis && arch.fbcChassis !== "human") {
    const conversion = convertRigToFbc(rig, arch.fbcChassis, new Set(), now);
    if (conversion.returnedToStock.length)
      throw new NarrativeChangeConflictError("全身换壳需先明确旧件去向，不能自动卸下其他义体");
  }
  for (const nodeId of resolveDefaultNodes(def, side)) {
    const result = installOnRig(
      rig,
      {
        modelId: def.id,
        archetypeId,
        nodeId,
        mountId: resolveMountId(def),
        allowedNodes: def.allowedNodes,
        volumeCost: def.volumeCost,
      },
      now,
    );
    if (!result.ok) throw new NarrativeChangeConflictError(`安装 ${def.id}：${result.reason}`);
    const item = requireState(rig.items[result.instanceId], `义体实例 ${result.instanceId}`);
    const id = partId(state, def.id);
    const part = {
      id,
      model: def.id,
      holder: "installed",
      location: null,
      condition: "intact" as const,
      source: "正文装入",
      at: now,
    };
    bindRigPart(part, item);
    state.parts[id] = part;
  }
}

/** 先拆装，再按实例落工况，最后从真实挂点树投影。整机摘要只处理本轮显式变化。 */
export function applyChrome(
  d: NarrativeDraft,
  broken: string[] | undefined,
  healthEvidence: string[],
  addedLimbs: Limb[],
) {
  const changes = [...d.updates("cyberware")];
  if (!changes.length && !broken && !addedLimbs.length) return;
  const state = d.edit("cyberware");
  const catalog = cyberwareCatalog(d.data);
  state.rig ??= ensureBodyRig(state, catalog);
  const rig = state.rig;
  const previousItems = Object.values(rig.items);
  const mounted = new Set(previousItems.map((item) => item.instanceId));
  const removed = new Set(changes.filter(({ set }) => set.installed === false).map(({ id }) => id));
  for (const { id, set } of changes) {
    if (set.installed !== false) continue;
    requireState(
      state.installed.find((entry) => entry.id === id),
      `已安装义体 ${id}`,
    );
    if (set.boosted || set.armSide || set.broken)
      throw new NarrativeChangeConflictError(`已拆除的义体 ${id} 不能同时处于使用或损坏状态`);
    const instances = Object.values(rig.items).filter((item) => item.modelId === id);
    for (const item of instances) {
      if (!rig.items[item.instanceId]) continue;
      const result = removeFromRig(rig, item.instanceId);
      if (!result.ok) throw new NarrativeChangeConflictError(`拆除 ${id}：${result.reason}`);
      if (result.removed.some((child) => !removed.has(child.modelId)))
        throw new NarrativeChangeConflictError(`拆除 ${id} 会连带拆下未指定的子件`);
      for (const old of result.removed) releaseRigPart(state, old, d.time, "正文拆下");
    }
    if (state.behaviorChips) delete state.behaviorChips[id];
  }
  const installOrder = [...changes].sort(
    (a, b) => cyberwareInstallRank(catalog.get(a.id)) - cyberwareInstallRank(catalog.get(b.id)),
  );
  for (const { id, set } of installOrder) {
    if (set.installed === false || (!set.installed && !set.armSide)) continue;
    const entry = state.installed.find((row) => row.id === id);
    const def = requireState(catalog.get(id), `义体 ${id}`);
    if (set.armSide && (def.slot !== "arms" || (entry?.armSide && entry.armSide !== set.armSide)))
      throw new NarrativeChangeConflictError(`义体 ${id} 不能改写已安装的侧别`);
    if (!entry && set.installed) fitModel(state, def, set.armSide, d.time);
    else requireState(entry, `已安装义体 ${id}`);
  }

  const integrityWrites = new Map<string, string>();
  const patchedModels = new Set<string>();
  const applyPatch = (patch: BodyPatch, evidence: string[]) => {
    const item = patchInstance(rig, patch);
    const nodeId = item?.nodeId ?? ("nodeId" in patch ? patch.nodeId : undefined);
    if (
      patch.op === "damagePart" ||
      patch.op === "repairPart" ||
      patch.op === "amputate" ||
      patch.op === "juryRig"
    ) {
      const node = requireState(nodeId, "挂点工况节点");
      if (!Object.hasOwn(rig.nodes, node))
        throw new NarrativeChangeConflictError(`未知解剖节点 ${node}`);
      requireNarration(d, evidence, `挂点 ${node}`);
      const key = item?.instanceId ?? `node:${node}`;
      const value = "integrity" in patch ? `${patch.op}:${patch.integrity}` : patch.op;
      const previous = integrityWrites.get(key);
      if (previous && previous !== value)
        throw new NarrativeChangeConflictError(`${key} 工况变化相互矛盾`);
      if (previous) return;
      integrityWrites.set(key, value);
      if (item) patchedModels.add(item.modelId);
    }
    const res = applyBodyPatch(rig, patch);
    if (!res.ok) throw new NarrativeChangeConflictError(res.reason);
    if (res.note) d.notes.push(res.note);
    if (patch.op === "amputate") {
      const limb = (Object.keys(limbNodes) as Limb[]).find((l) => limbNodes[l] === patch.nodeId);
      const health = d.edit("health");
      if (limb && !health.lostLimbs.includes(limb)) health.lostLimbs.push(limb);
      for (const inst of Object.values(rig.items))
        if (rig.nodes[inst.nodeId]?.tissueState === "amputated") patchedModels.add(inst.modelId);
    }
  };
  for (const limb of addedLimbs)
    applyPatch(
      { op: "amputate", nodeId: limbNodes[limb], reason: "战斗或事故断肢同步" },
      healthEvidence,
    );
  for (const { set, evidence } of changes) {
    if (!set.bodyPatch) continue;
    if (!evidence.length || evidence.some((q) => !evidenceMatches(d.narrative ?? "", q)))
      throw new NarrativeChangeConflictError("挂点工况变化缺少定稿原句");
    applyPatch(set.bodyPatch, evidence);
  }

  const requested = new Map<string, { broken: boolean; evidence: string[] }>();
  const brokenIds = broken && new Set(broken.map((ref) => d.resolve("cyberware", ref)));
  if (brokenIds) {
    for (const id of new Set([...brokenIds, ...brokenChromeIds(state)])) {
      if (!removed.has(id))
        requested.set(id, { broken: brokenIds.has(id), evidence: healthEvidence });
    }
  }
  for (const { id, set, evidence } of changes) {
    if (set.installed === false || set.broken === undefined) continue;
    if (brokenIds && brokenIds.has(id) !== set.broken)
      throw new NarrativeChangeConflictError(`义体 ${id} 的损坏状态矛盾`);
    requested.set(id, { broken: set.broken, evidence });
  }
  for (const [id, request] of requested) {
    const instances = Object.values(rig.items).filter((i) => i.modelId === id);
    const item = requireState(instances[0], `已安装义体 ${id}`);
    const allBroken = instances.every(
      (i) => i.integrity === "disabled" || i.integrity === "destroyed",
    );
    if (request.broken === allBroken) continue;
    if (patchedModels.has(id) || instances.length !== 1)
      throw new NarrativeChangeConflictError(
        `义体 ${id} 损坏摘要与实例不符，请逐件指定 bodyPatches`,
      );
    const target = { instanceId: item.instanceId, reason: "正文义体状态同步" };
    applyPatch(
      request.broken
        ? { ...target, op: "damagePart", integrity: "disabled" }
        : { ...target, op: "repairPart", integrity: "intact" },
      request.evidence,
    );
  }
  state.installed = projectInstalledFromRig(rig, catalog);
  // 叙事直接拆装也须以实际挂点实例为准，避免主架已卸下而身体仍能正常行走。
  const missing = previousItems.filter((item) => !rig.items[item.instanceId]);
  const changesToLimbs = limbChanges(rig, missing);
  for (const item of Object.values(rig.items)) {
    if (!mounted.has(item.instanceId))
      changesToLimbs.push(...limbChanges(rig, [], item, catalog.get(item.modelId)?.name));
  }
  for (const event of changesToLimbs) {
    const result = applyLimb(d.edit("health"), HealthInternalSchemas["health.limb"].parse(event));
    if (!result.ok) throw new NarrativeChangeConflictError(result.reason);
    if (result.notes) d.notes.push(...result.notes);
  }
  // 关闭仅结束当前开启状态，历史负荷由 applyBoost 独立维护。
  if (
    state.boost &&
    !Object.values(rig.items).some((i) => i.modelId === state.boost?.id && isItemEffective(rig, i))
  )
    state.boost = null;
  let driveStarted = false;
  for (const { id, set } of changes) {
    if (set.installed === false) continue;
    if (set.armSide || set.installed || set.boosted !== undefined) {
      const entry = requireState(
        state.installed.find((row) => row.id === id),
        `已安装义体 ${id}`,
      );
      if (set.armSide && entry.armSide !== set.armSide)
        throw new NarrativeChangeConflictError(`义体 ${id} 的挂点与侧别不符`);
    }
    if (set.boosted === false && state.boost?.id === id) state.boost = null;
    if (!set.boosted) continue;
    if (driveStarted) throw new NarrativeChangeConflictError("同一行动不能重复登记主驱启动");
    driveStarted = true;
    const outcome = applyBoost(state, id, catalog, d.time, brokenChromeIds(state));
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
  }

  const beforeIds = d.original("cyberware").installed.map((row) => row.id);
  const afterIds = state.installed.map((row) => row.id);
  const installedChanged =
    beforeIds.length !== afterIds.length || beforeIds.some((id, idx) => afterIds[idx] !== id);
  if (installedChanged) {
    // fitModel 已逐件按真实挂点校验，不能再用全身型号分组拦截异侧或副臂。
    // 只有实际换壳会新增感官剥离。已适应机架后再加装普通件，不重新发病。
    const newChassis = state.installed
      .filter((entry) => !beforeIds.includes(entry.id))
      .map((entry) => catalog.get(entry.id))
      .find((def) => def && cyberwareExclusiveGroup(def) === "fullBorg");
    if (newChassis) {
      const synced = applySyncHumanity(d.edit("humanity"), fbcSymptom(newChassis.name), d.time);
      if (synced.ok && synced.notes) d.notes.push(...synced.notes);
    }
  }
}
