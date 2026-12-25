import { archetypeOf, type CyberwareArchetype } from "../catalog";
import {
  type DerivedHazard,
  deriveCascadeDisabledNodes,
  deriveRigHazards,
  type ModelLookup,
  stepThermal,
} from "../telemetry";
import { basePowerForChassis, createFbcSubtreeNodes } from "./blueprint";
import type {
  BodyPatch,
  BodyRig,
  ChassisType,
  FirmwareState,
  InstalledItem,
  ItemDefect,
  MountPoint,
  NetworkMode,
  Provenance,
  SurgeryTier,
} from "./schema";

export interface InstallSpec {
  readonly modelId: string;
  readonly archetypeId: string;
  readonly nodeId: string;
  readonly mountId?: string | undefined;
  /** 自创义体自定义允许挂载的节点列表（缺省回退原型 allowedNodes） */
  readonly allowedNodes?: readonly string[] | undefined;
  readonly volumeCost?: number | undefined;
  readonly powerDraw?: 0 | 1 | 2 | 3 | undefined;
  readonly provenance?: Provenance | undefined;
  readonly firmware?: FirmwareState | undefined;
  readonly defects?: readonly ItemDefect[] | undefined;
  /** 仅当空间/独占冲突时明确指定需拆换的旧 instanceId 列表 */
  readonly replaceInstanceIds?: readonly string[] | undefined;
}

export interface InstallPreview {
  /** 绿灯合规 / 黄灯可强装（含新增隐患或离线熔断）/ 红灯物理硬墙冲突 */
  readonly light: "green" | "yellow" | "red";
  readonly canInstall: boolean;
  readonly nodeId: string;
  readonly mountId: string;
  readonly surgeryTier: SurgeryTier;
  readonly healDays: number;
  /** 是否触发隐式骨整合基座降级（从大手术降为接口校准） */
  readonly osseointegrationUpgrade: boolean;
  /** 冲突需先拆下的旧件 */
  readonly blockers: readonly InstalledItem[];
  /** 若拆下旧件或整换父节点，受影响的子件 */
  readonly affectedChildren: readonly InstalledItem[];
  /** 装入后预计新增的实时隐患（力学锚点、单侧偏重、供电离线、干扰、暴露暗伤） */
  readonly addedHazards: readonly DerivedHazard[];
  /** 装入后该件是否会因供电超限进入 offline 休眠 */
  readonly willStartOffline: boolean;
  readonly nextOnlinePower: number;
  readonly nextMaxPower: number;
  readonly reason: string;
}

function roundVol(v: number): number {
  return Math.round(v * 100) / 100;
}

export function usedMountVolume(rig: BodyRig, mount: MountPoint): number {
  let sum = 0;
  for (const id of mount.installedItemIds) {
    const item = rig.items[id];
    if (item) sum += item.volumeCost;
  }
  return roundVol(sum);
}

/** 为自创/魔改义体执行物理守恒钳制（Clamp）：不得低于原型最低容积与最低供电下限 */
export function clampByArchetype(
  archetype: CyberwareArchetype,
  requestedVolume?: number,
  requestedPower?: number,
): { readonly volumeCost: number; readonly powerDraw: 0 | 1 | 2 | 3 } {
  const volumeCost = roundVol(
    Math.max(archetype.minVolume, requestedVolume ?? archetype.defaultVolume),
  );
  const rawPower = Math.max(
    archetype.minPower,
    Math.min(3, Math.round(requestedPower ?? archetype.defaultPower)),
  );
  const powerDraw = (
    rawPower === 0 || rawPower === 1 || rawPower === 2 || rawPower === 3
      ? rawPower
      : archetype.minPower
  ) as 0 | 1 | 2 | 3;
  return { volumeCost, powerDraw };
}

function collectSpawnedChildren(rig: BodyRig, rootInstanceId: string): InstalledItem[] {
  const found: InstalledItem[] = [];
  const queue = [rootInstanceId];
  const seen = new Set(queue);
  while (queue.length > 0) {
    const parentId = queue.shift();
    if (!parentId) continue;
    for (const node of Object.values(rig.nodes)) {
      if (node.spawnedByItemId === parentId) {
        for (const item of Object.values(rig.items)) {
          if (item.nodeId === node.id && !seen.has(item.instanceId)) {
            seen.add(item.instanceId);
            found.push(item);
            queue.push(item.instanceId);
          }
        }
      }
      for (const m of Object.values(node.mounts)) {
        if (m.spawnedByItemId === parentId) {
          for (const id of m.installedItemIds) {
            const item = rig.items[id];
            if (item && !seen.has(id)) {
              seen.add(id);
              found.push(item);
              queue.push(id);
            }
          }
        }
      }
    }
  }
  return found;
}

/** 确定一次安装的真实手术等级与愈合期（含四肢隐式骨整合基座降级） */
export function resolveSurgeryPlan(
  rig: BodyRig,
  nodeId: string,
  mount: MountPoint | undefined,
  archetype: CyberwareArchetype,
): {
  readonly surgeryTier: SurgeryTier;
  readonly healDays: number;
  readonly osseointegrationUpgrade: boolean;
} {
  if (mount?.operation === "modular" || archetype.surgeryTier === "modular") {
    return { surgeryTier: "modular", healDays: 0, osseointegrationUpgrade: false };
  }
  const node = rig.nodes[nodeId];
  if (archetype.setsOsseointegration && node?.hasOsseointegrationBase) {
    return { surgeryTier: "outpatient", healDays: 0, osseointegrationUpgrade: true };
  }
  if (rig.chassisType !== "human" && !archetype.fbcChassis) {
    return { surgeryTier: "modular", healDays: 0, osseointegrationUpgrade: false };
  }
  return {
    surgeryTier: archetype.surgeryTier,
    healDays: archetype.healDays,
    osseointegrationUpgrade: false,
  };
}

function nextInstanceId(rig: BodyRig, modelId: string): string {
  let seq = 1;
  while (rig.items[`inst:${modelId}:${seq}`]) seq += 1;
  return `inst:${modelId}:${seq}`;
}

function focusPriority(rig: BodyRig, item: InstalledItem): number {
  const activeProfile = rig.profiles.find((p) => p.id === rig.activeProfileId) ?? rig.profiles[0];
  const focus = activeProfile?.focusMode ?? "physical";
  if (focus === "netrunning") {
    if (item.archetypeId === "neural_cyberdeck") return 0;
    if (item.nodeId === "head_brain") return 1;
    if (item.nodeId === "left_eye" || item.nodeId === "right_eye") return 2;
    if (item.nodeId === "face_sense") return 3;
    return 4;
  }
  if (item.nodeId === "spine") return 0;
  if (item.nodeId === "left_arm" || item.nodeId === "right_arm") return 1;
  if (item.nodeId === "left_leg" || item.nodeId === "right_leg") return 2;
  if (item.nodeId === "torso") return 3;
  return 4;
}

/** 重算整具躯体的最大供电、冷却液槽与在线/离线熔断（绝不拦截安装，超限项自动 offline） */
export function rebalancePower(rig: BodyRig): void {
  let bonus = 0;
  let maxCoolant = 0;
  for (const item of Object.values(rig.items)) {
    if (item.integrity === "disabled" || item.integrity === "destroyed") continue;
    const arch = archetypeOf(item.archetypeId);
    if (arch?.powerBonus) bonus += arch.powerBonus;
    if (arch?.coolantBonus) maxCoolant += arch.coolantBonus;
  }
  rig.maxPower = basePowerForChassis(rig.chassisType) + bonus;
  if (rig.coolantCharges > maxCoolant) rig.coolantCharges = maxCoolant;

  const activeProfile = rig.profiles.find((p) => p.id === rig.activeProfileId) ?? rig.profiles[0];
  const preferredOrder = activeProfile?.enabledItemIds ?? [];
  const preferredRank = new Map(preferredOrder.map((id, i) => [id, i]));
  const hasExplicitPlan = preferredOrder.length > 0;
  const cascade = deriveCascadeDisabledNodes(rig);

  // 排序：显式配电方案优先 → 未定制时按当前专注模式（常规/潜网）优先级 → 低功耗项
  const ordered = Object.values(rig.items).sort((a, b) => {
    const ra = preferredRank.has(a.instanceId) ? (preferredRank.get(a.instanceId) ?? 0) : 9999;
    const rb = preferredRank.has(b.instanceId) ? (preferredRank.get(b.instanceId) ?? 0) : 9999;
    if (ra !== rb) return ra - rb;
    if (!hasExplicitPlan) {
      const fa = focusPriority(rig, a);
      const fb = focusPriority(rig, b);
      if (fa !== fb) return fa - fb;
    }
    if (a.online !== b.online) return a.online ? -1 : 1;
    return a.powerDraw - b.powerDraw;
  });

  let budget = rig.maxPower;
  for (const item of ordered) {
    if (
      item.integrity === "disabled" ||
      item.integrity === "destroyed" ||
      cascade.has(item.nodeId)
    ) {
      item.online = false;
      continue;
    }
    if (item.powerDraw === 0) {
      item.online = true;
      continue;
    }
    // 若当前方案已有显式勾选清单，则未在清单中且已手动关闭的件不自动唤醒
    if (hasExplicitPlan && !preferredRank.has(item.instanceId)) {
      item.online = false;
      continue;
    }
    if (budget >= item.powerDraw) {
      item.online = true;
      budget -= item.powerDraw;
    } else {
      item.online = false;
    }
  }
}

const MOUNT_LABEL_FALLBACK: Readonly<Record<string, string>> = {
  weapon_mod: "臂武元素/功能改件口",
  forearm_weapon_bay: "前臂内置武器舱",
  calf_holster_bay: "小腿内置暗格",
  sole_mod: "足底快拆接驳口",
  optic_lens: "义眼快拆镜头口",
  intimate_front: "盆底改造舱",
  intimate_mod: "盆底快拆感官模组口",
  tailbone_anchor: "尾椎锚点",
  tail_tip: "尾端功能件",
  back_frame: "背部外挂支架位",
  arm_frame: "手臂主架",
  leg_frame: "下肢主架",
  shoulder_anchor: "肩胛承力锚点",
  pelvic_skeleton: "骨盆承重骨架",
  chassis_frame: "全机械机架底盘",
};

const CHASSIS_REMOVAL_REASON = "全身义体机架不能单独拆卸，请通过全身换壳手术更换底盘";

function isChassis(item: InstalledItem): boolean {
  return item.mountId === "chassis_frame" || Boolean(archetypeOf(item.archetypeId)?.fbcChassis);
}

/** 预览与落装共用同一次物理判定；所有冲突必须在拆除任何旧件之前解决。 */
function planInstall(
  rig: BodyRig,
  spec: InstallSpec,
  archetype: CyberwareArchetype,
  mountId: string,
  models?: ReadonlyMap<string, ModelLookup>,
) {
  const node = rig.nodes[spec.nodeId];
  const mount = node?.mounts[mountId];
  const surgery = resolveSurgeryPlan(rig, spec.nodeId, mount, archetype);
  const affectedChildren: InstalledItem[] = [];
  const reject = (reason: string, blockers: readonly InstalledItem[] = []) => ({
    ok: false as const,
    reason,
    blockers,
    affectedChildren,
    surgery,
  });
  if (!node) return reject(`目标解剖节点 ${spec.nodeId} 不存在`);
  const allowed = spec.allowedNodes?.length ? spec.allowedNodes : archetype.allowedNodes;
  if (!allowed.includes("*") && !allowed.includes(node.id)) {
    return reject(`${archetype.name}不能安装在「${node.label}」`);
  }
  if (rig.chassisType !== "human" && archetype.carrierScope === "organic_only") {
    return reject(`当前已是全身义体机架（FBC），无法安装纯血肉增强件「${archetype.name}」`);
  }
  // 换壳由 convertRigToFbc 完成；这里只能在换壳后登记对应的底盘实例。
  if (
    (archetype.fbcChassis || mountId === "chassis_frame") &&
    (archetype.fbcChassis !== rig.chassisType ||
      mountId !== "chassis_frame" ||
      mount?.installedItemIds.length)
  ) {
    return reject("全身义体机架必须通过全身换壳手术安装");
  }
  const fittingLimb = node.tissueState === "amputated";
  const isLimbFrame =
    archetype.setsOsseointegration &&
    archetype.mountId === mountId &&
    (mountId === "arm_frame" || mountId === "leg_frame");
  if (fittingLimb && !isLimbFrame) {
    return reject(`「${node.label}」已截肢缺损，须先安装整肢主架后才能加装此组件`);
  }
  if (!mount) {
    const label = MOUNT_LABEL_FALLBACK[mountId] ?? mountId;
    return reject(`「${node.label}」当前没有「${label}」挂点（须先完成对应机械主架/基座改造派生）`);
  }

  const replacing = new Set(spec.replaceInstanceIds ?? []);
  const removedIds = new Set(replacing);
  for (const id of replacing) {
    const old = rig.items[id];
    if (!old) return reject(`未找到待拆换的义体实例 ${id}`);
    if (isChassis(old)) return reject(CHASSIS_REMOVAL_REASON);
    for (const child of collectSpawnedChildren(rig, id)) {
      if (!removedIds.has(child.instanceId)) affectedChildren.push(child);
      removedIds.add(child.instanceId);
    }
  }
  if (
    (node.spawnedByItemId && removedIds.has(node.spawnedByItemId)) ||
    (mount.spawnedByItemId && removedIds.has(mount.spawnedByItemId))
  ) {
    return reject(`拆换后「${node.label}·${mount.label}」将不再存在`);
  }

  const { volumeCost, powerDraw } = clampByArchetype(archetype, spec.volumeCost, spec.powerDraw);
  const exclusive = mount.kind === "exclusive" || mount.kind === "layer";
  const existing = mount.installedItemIds.flatMap((id) => {
    const item = rig.items[id];
    return item && !removedIds.has(id) ? [item] : [];
  });
  const used = roundVol(existing.reduce((sum, item) => sum + item.volumeCost, 0));
  if (!exclusive && volumeCost > mount.capacity) {
    return reject(
      `「${node.label}·${mount.label}」容积不足（需 ${volumeCost} / 总容积 ${mount.capacity}）`,
    );
  }
  const blockers = exclusive || roundVol(used + volumeCost) > mount.capacity ? existing : [];

  // 双向互斥：独立件要先拆接管者，接管者要先拆覆盖范围内的独立件或旧接管者。
  const targets = archetype.replacesNodes ?? [];
  if (targets.includes(node.id)) return reject("义体不能接管自身挂载节点");
  for (const id of [node.id, ...targets]) {
    const ownerId = rig.nodes[id]?.replacedByItemId;
    if (!ownerId || removedIds.has(ownerId)) continue;
    const owner = rig.items[ownerId];
    if (!owner) return reject(`解剖节点 ${id} 的接管义体不存在`);
    if (!blockers.includes(owner)) blockers.push(owner);
  }
  if (targets.length) {
    for (const item of Object.values(rig.items)) {
      if (targets.includes(item.nodeId) && !removedIds.has(item.instanceId)) blockers.push(item);
    }
  }
  if (blockers.length) {
    const names = blockers
      .map((b) => models?.get(b.modelId)?.name ?? archetypeOf(b.archetypeId)?.name ?? b.modelId)
      .join("、");
    if (blockers.some((b) => b.nodeId !== node.id)) {
      return reject(`「${node.label}」存在跨节点接管冲突，须先拆换 ${names}`, blockers);
    }
    return reject(
      exclusive
        ? `「${node.label}·${mount.label}」已有 ${names}，须先指定拆换`
        : `「${node.label}·${mount.label}」剩余容积不足（需 ${volumeCost} / 总容积 ${mount.capacity}），须先拆下 ${names}`,
      blockers,
    );
  }
  return {
    ok: true as const,
    node,
    mount,
    surgery,
    fittingLimb,
    volumeCost,
    powerDraw,
    replacing,
    affectedChildren,
  };
}

function claimReplacedNodes(
  rig: BodyRig,
  item: InstalledItem,
  archetype: CyberwareArchetype,
): void {
  for (const id of archetype.replacesNodes ?? []) {
    const target = rig.nodes[id];
    if (!target) continue;
    if (target.tissueState !== "fbc") target.tissueState = "replaced";
    target.replacedByItemId = item.instanceId;
  }
}

/** 货架批量查询：只检查物理约束，可拆换的冲突件单列，不试装、不计算隐患与供电。 */
export function installConstraints(
  rig: BodyRig,
  spec: InstallSpec,
): { block: string | null; blockers: readonly InstalledItem[] } {
  const archetype = archetypeOf(spec.archetypeId);
  if (!archetype) return { block: `未知义体原型 ${spec.archetypeId}`, blockers: [] };
  if (archetype.fbcChassis && archetype.fbcChassis !== "human") {
    return { block: null, blockers: [] };
  }
  const plan = planInstall(rig, spec, archetype, spec.mountId ?? archetype.mountId);
  if (plan.ok) return { block: null, blockers: [] };
  return { block: plan.blockers.length ? null : plan.reason, blockers: plan.blockers };
}

/** 毫秒级本地三色术前预演（绿合规 / 黄强装隐患 / 红物理硬墙） */
export function previewInstallOnRig(
  rig: BodyRig,
  spec: InstallSpec,
  models?: ReadonlyMap<string, ModelLookup>,
): InstallPreview {
  const currentOnlinePower = Object.values(rig.items).reduce(
    (sum: number, item: InstalledItem) => sum + (item.online ? item.powerDraw : 0),
    0,
  );
  const archetype = archetypeOf(spec.archetypeId);
  if (!archetype) {
    return {
      light: "red",
      canInstall: false,
      nodeId: spec.nodeId,
      mountId: spec.mountId ?? "",
      surgeryTier: "outpatient",
      healDays: 0,
      osseointegrationUpgrade: false,
      blockers: [],
      affectedChildren: [],
      addedHazards: [],
      willStartOffline: false,
      nextOnlinePower: currentOnlinePower,
      nextMaxPower: rig.maxPower,
      reason: `未知义体原型 ${spec.archetypeId}`,
    };
  }
  const mountId = spec.mountId ?? archetype.mountId;

  // FBC 全身机架换壳专项术前预演（模拟 convertRigToFbc，准确展示新供电上限与换壳保留/退回情况）
  if (archetype.fbcChassis && archetype.fbcChassis !== "human") {
    const sim = JSON.parse(JSON.stringify(rig)) as BodyRig;
    const converted = convertRigToFbc(
      sim,
      archetype.fbcChassis as Exclude<ChassisType, "human">,
      new Set(),
      0,
    );
    const nextOnlinePower = Object.values(sim.items).reduce(
      (sum: number, item: InstalledItem) => sum + (item.online ? item.powerDraw : 0),
      0,
    );
    return {
      light: converted.returnedToStock.length > 0 ? "yellow" : "green",
      canInstall: true,
      nodeId: "torso",
      mountId: "chassis_frame",
      surgeryTier: archetype.surgeryTier,
      healDays: archetype.healDays,
      osseointegrationUpgrade: false,
      blockers: [],
      affectedChildren: [],
      addedHazards: [],
      willStartOffline: false,
      nextOnlinePower,
      nextMaxPower: sim.maxPower,
      reason:
        converted.returnedToStock.length > 0
          ? `全身换壳手术：供电上限升至 ${sim.maxPower}，保留 ${converted.retained.length} 件兼容模块，${converted.returnedToStock.length} 件不兼容旧件将无菌拆下留包`
          : `全身换壳手术：供电上限升至 ${sim.maxPower}，四肢与躯干升级为快拆接口`,
    };
  }

  const plan = planInstall(rig, spec, archetype, mountId, models);
  const { surgery, affectedChildren } = plan;
  if (!plan.ok) {
    return {
      light: "red",
      canInstall: false,
      nodeId: spec.nodeId,
      mountId,
      ...surgery,
      blockers: plan.blockers,
      affectedChildren,
      addedHazards: [],
      willStartOffline: false,
      nextOnlinePower: currentOnlinePower,
      nextMaxPower: rig.maxPower,
      reason: plan.reason,
    };
  }

  // 在深拷贝副本上试装，精确对比前后实时隐患与供电熔断
  const beforeHazards = new Set(deriveRigHazards(rig, models).map((h) => h.id));
  const sim = JSON.parse(JSON.stringify(rig)) as BodyRig;
  const installed = installOnRig(sim, spec, 0);
  if (!installed.ok) {
    return {
      light: "red",
      canInstall: false,
      nodeId: spec.nodeId,
      mountId,
      ...surgery,
      blockers: [],
      affectedChildren,
      addedHazards: [],
      willStartOffline: false,
      nextOnlinePower: currentOnlinePower,
      nextMaxPower: rig.maxPower,
      reason: installed.reason,
    };
  }
  const afterHazards = deriveRigHazards(sim, models).filter((h) => !beforeHazards.has(h.id));
  const newItem = sim.items[installed.instanceId];
  const willStartOffline = Boolean(newItem && !newItem.online && newItem.powerDraw > 0);
  const nextOnlinePower = Object.values(sim.items).reduce(
    (sum: number, item: InstalledItem) => sum + (item.online ? item.powerDraw : 0),
    0,
  );
  const isYellow = afterHazards.length > 0 || willStartOffline || spec.provenance === "salvaged";
  return {
    light: isYellow ? "yellow" : "green",
    canInstall: true,
    nodeId: spec.nodeId,
    mountId,
    ...surgery,
    blockers: [],
    affectedChildren,
    addedHazards: afterHazards,
    willStartOffline,
    nextOnlinePower,
    nextMaxPower: sim.maxPower,
    reason: isYellow
      ? (afterHazards[0]?.title ??
        (willStartOffline ? "供电超限，装入后将默认处于离线休眠" : "黑市二手拆机件可能潜藏暗伤"))
      : surgery.osseointegrationUpgrade
        ? "已具备骨整合基座，可快速接口校准换代"
        : "物理挂点与力学/供电校验合规",
  };
}

/** 在 BodyRig 上执行装配（支持派生挂点、派生节点、跨节点整换与隐式骨整合升级） */
export function installOnRig(
  rig: BodyRig,
  spec: InstallSpec,
  now: number,
):
  | {
      readonly ok: true;
      readonly instanceId: string;
      readonly removed: readonly InstalledItem[];
      readonly surgeryTier: SurgeryTier;
      readonly healDays: number;
    }
  | { readonly ok: false; readonly reason: string } {
  const archetype = archetypeOf(spec.archetypeId);
  if (!archetype) return { ok: false, reason: `未知义体原型 ${spec.archetypeId}` };
  const mountId = spec.mountId ?? archetype.mountId;
  const plan = planInstall(rig, spec, archetype, mountId);
  if (!plan.ok) return { ok: false, reason: plan.reason };
  const { node, mount, surgery, fittingLimb, volumeCost, powerDraw, replacing } = plan;
  const removed: InstalledItem[] = [];
  for (const oldId of replacing) {
    if (!rig.items[oldId]) continue; // 被先拆的父件连带回收
    const res = removeFromRig(rig, oldId);
    if (!res.ok) return res;
    removed.push(...res.removed);
  }

  const instanceId = nextInstanceId(rig, spec.modelId);
  const item: InstalledItem = {
    instanceId,
    modelId: spec.modelId,
    archetypeId: spec.archetypeId,
    nodeId: spec.nodeId,
    mountId,
    provenance: spec.provenance ?? "factory",
    firmware: spec.firmware ?? "stock",
    volumeCost,
    powerDraw,
    online: true,
    integrity: "intact",
    installedAt: now,
    defects: spec.defects ? [...spec.defects] : [],
  };
  rig.items[instanceId] = item;
  mount.installedItemIds.push(instanceId);

  // 推进节点组织态与隐式骨整合基座
  if (fittingLimb) {
    node.integrity = "intact";
    delete node.juryRigged;
    node.tissueState = rig.chassisType === "human" ? "replaced" : "fbc";
  } else if (archetype.tissueUpgrade && node.tissueState !== "fbc") {
    node.tissueState = archetype.tissueUpgrade;
  }
  if (archetype.setsOsseointegration) {
    node.hasOsseointegrationBase = true;
  }
  if (archetype.upgradesMountToModular) {
    for (const targetMountId of archetype.upgradesMountToModular) {
      const m = node.mounts[targetMountId];
      if (m) m.operation = "modular";
    }
  }
  if (archetype.spawnsMounts) {
    for (const sm of archetype.spawnsMounts) {
      if (!node.mounts[sm.id]) {
        node.mounts[sm.id] = {
          id: sm.id,
          label: sm.label,
          kind: sm.kind,
          capacity: sm.capacity,
          operation: sm.operation,
          spawnedByItemId: instanceId,
          installedItemIds: [],
        };
      }
    }
  }
  if (archetype.spawnsNodes) {
    for (const sn of archetype.spawnsNodes) {
      if (!rig.nodes[sn.id]) {
        rig.nodes[sn.id] = {
          id: sn.id,
          label: sn.label,
          parentNodeId: sn.parentNodeId,
          tissueState: sn.tissueState,
          integrity: "intact",
          thermalZone: sn.thermalZone,
          spawnedByItemId: instanceId,
          mounts: Object.fromEntries(
            sn.mounts.map((m) => [
              m.id,
              {
                id: m.id,
                label: m.label,
                kind: m.kind,
                capacity: m.capacity,
                operation: m.operation,
                spawnedByItemId: instanceId,
                installedItemIds: [],
              },
            ]),
          ),
        };
      }
    }
  }
  claimReplacedNodes(rig, item, archetype);

  // 若有术后愈合天数，写入或合并同节点带自动清除时间戳的愈合工况（避免同节点重复堆叠）
  if (surgery.healDays > 0 && now > 0) {
    const nextExpires = now + surgery.healDays * 1440;
    const existingHeal = rig.conditions.find((c) => c.kind === "healing" && c.nodeId === node.id);
    if (existingHeal) {
      const finalExpires = Math.max(existingHeal.expiresAt ?? 0, nextExpires);
      const remainDays = Math.max(1, Math.ceil((finalExpires - now) / 1440));
      existingHeal.expiresAt = finalExpires;
      existingHeal.label = `${node.label}术后愈合中（预计 ${remainDays} 天）`;
      if (surgery.surgeryTier === "transplant") existingHeal.severity = "severe";
    } else {
      rig.conditions.push({
        id: `heal:${node.id}`,
        kind: "healing",
        label: `${node.label}术后愈合中（预计 ${surgery.healDays} 天）`,
        severity: surgery.surgeryTier === "transplant" ? "severe" : "moderate",
        nodeId: node.id,
        sourceItemId: instanceId,
        resolveBy: "auto_date",
        expiresAt: nextExpires,
      });
    }
  }

  // 将新件加入当前配电方案优先序列并重算供电熔断
  const activeProfile = rig.profiles.find((p) => p.id === rig.activeProfileId) ?? rig.profiles[0];
  if (activeProfile && !activeProfile.enabledItemIds.includes(instanceId)) {
    activeProfile.enabledItemIds.push(instanceId);
  }
  if (archetype.coolantBonus) {
    rig.coolantCharges = Math.min(6, rig.coolantCharges + archetype.coolantBonus);
  }
  rebalancePower(rig);

  return {
    ok: true,
    instanceId,
    removed,
    surgeryTier: surgery.surgeryTier,
    healDays: surgery.healDays,
  };
}

/** 拆卸一件已装义体，并递归回收其派生的子挂点与子节点、清除绑定隐患 */
export function removeFromRig(
  rig: BodyRig,
  instanceId: string,
):
  | { readonly ok: true; readonly removed: readonly InstalledItem[] }
  | { readonly ok: false; readonly reason: string } {
  const item = rig.items[instanceId];
  if (!item) return { ok: false, reason: `未找到已安装义体实例 ${instanceId}` };

  if (isChassis(item)) return { ok: false, reason: CHASSIS_REMOVAL_REASON };

  const removed: InstalledItem[] = [];
  // 先递归拆掉由该件派生的子节点/子挂点上的所有子件
  for (const child of collectSpawnedChildren(rig, instanceId)) {
    if (rig.items[child.instanceId]) {
      const sub = removeFromRig(rig, child.instanceId);
      if (sub.ok) removed.push(...sub.removed);
    }
  }

  const node = rig.nodes[item.nodeId];
  if (node) {
    const mount = node.mounts[item.mountId];
    if (mount) {
      mount.installedItemIds = mount.installedItemIds.filter((id) => id !== instanceId);
    }
    // 回收由本件派生的挂点
    for (const [mId, m] of Object.entries(node.mounts)) {
      if (m.spawnedByItemId === instanceId) delete node.mounts[mId];
    }
  }
  // 回收由本件派生的动态节点与跨节点接管标记
  for (const [nId, n] of Object.entries(rig.nodes)) {
    if (n.spawnedByItemId === instanceId) {
      delete rig.nodes[nId];
      continue;
    }
    if (n.replacedByItemId === instanceId) {
      delete n.replacedByItemId;
    }
  }

  delete rig.items[instanceId];
  removed.unshift(item);

  // 清除绑定该件的工况与配电列表
  rig.conditions = rig.conditions.filter((c) => c.sourceItemId !== instanceId);
  for (const profile of rig.profiles) {
    profile.enabledItemIds = profile.enabledItemIds.filter((id) => id !== instanceId);
  }
  rebalancePower(rig);
  return { ok: true, removed };
}

/** FBC 全身换壳三态分流：organic_only 退库、biopod_bound 随脑舱保留、modular_transferable 按需移植 */
export function convertRigToFbc(
  rig: BodyRig,
  chassisType: Exclude<ChassisType, "human">,
  keepModularIds: ReadonlySet<string>,
  now: number,
): {
  readonly retained: readonly InstalledItem[];
  readonly returnedToStock: readonly InstalledItem[];
} {
  const retained: InstalledItem[] = [];
  const returnedToStock: InstalledItem[] = [];
  const snapshotItems = Object.values(rig.items);

  for (const item of snapshotItems) {
    const arch = archetypeOf(item.archetypeId);
    const scope = arch?.carrierScope ?? "modular_transferable";
    if (isChassis(item)) {
      // 换壳只能退回旧底盘，不能作为可转移模块留在新机架上。
      returnedToStock.push(item);
    } else if (scope === "biopod_bound" && item.nodeId === "head_brain") {
      retained.push(item);
    } else if (scope === "modular_transferable" && keepModularIds.has(item.instanceId)) {
      retained.push(item);
    } else {
      returnedToStock.push(item);
    }
  }

  // 保住 head_brain 生物舱，整棵替换脖子以下所有节点
  const headBrain = rig.nodes.head_brain;
  const fbcNodes = createFbcSubtreeNodes(chassisType);
  rig.chassisType = chassisType;
  rig.nodes = {
    ...(headBrain ? { head_brain: { ...headBrain, tissueState: "fbc" } } : {}),
    ...fbcNodes,
  };

  // 清空非保留件，将保留件重新挂入新机架对应挂点
  rig.items = {};
  for (const node of Object.values(rig.nodes)) {
    for (const m of Object.values(node.mounts)) {
      m.installedItemIds = [];
    }
  }
  for (const item of retained) {
    const targetNode = rig.nodes[item.nodeId];
    const targetMount = targetNode?.mounts[item.mountId];
    if (targetNode && targetMount) {
      rig.items[item.instanceId] = item;
      targetMount.installedItemIds.push(item.instanceId);
      const arch = archetypeOf(item.archetypeId);
      if (arch) claimReplacedNodes(rig, item, arch);
    } else {
      returnedToStock.push(item);
    }
  }

  rig.conditions = rig.conditions.filter((c) => c.kind !== "healing");
  if (now > 0) {
    rig.conditions.push({
      id: `fbc-remap:${now}`,
      kind: "healing",
      label: "FBC 生物舱神经重映射适应期（预计 14 天）",
      severity: "severe",
      nodeId: "head_brain",
      resolveBy: "auto_date",
      expiresAt: now + 14 * 1440,
    });
  }
  rig.coolantCharges = chassisType === "fbc_heavy" ? 3 : chassisType === "fbc_industrial" ? 2 : 0;
  rebalancePower(rig);
  return { retained, returnedToStock };
}

export function switchPowerProfile(rig: BodyRig, profileId: string): boolean {
  const target = rig.profiles.find((p) => p.id === profileId);
  if (!target) return false;
  rig.activeProfileId = profileId;
  rebalancePower(rig);
  return true;
}

export function toggleItemOnline(
  rig: BodyRig,
  instanceId: string,
  online: boolean,
):
  | { readonly ok: true; readonly yieldedIds: readonly string[] }
  | { readonly ok: false; readonly reason: string } {
  const item = rig.items[instanceId];
  if (!item) return { ok: false, reason: `未找到已安装义体 ${instanceId}` };
  if (item.integrity === "disabled" || item.integrity === "destroyed") {
    return { ok: false, reason: "该义体已重损或报废，无法开机" };
  }
  const activeProfile = rig.profiles.find((p) => p.id === rig.activeProfileId) ?? rig.profiles[0];
  const beforeOnline = new Set(
    Object.values(rig.items)
      .filter((i) => i.online && i.powerDraw > 0)
      .map((i) => i.instanceId),
  );

  // 每次手动开关，都以当前真实在线耗电件作为基准，避免之前排队但未开机的件偷偷自动唤醒
  if (activeProfile) {
    activeProfile.enabledItemIds = [...beforeOnline];
  }

  if (online) {
    item.online = true;
    if (activeProfile) {
      activeProfile.enabledItemIds = [
        instanceId,
        ...activeProfile.enabledItemIds.filter((id) => id !== instanceId),
      ];
    }
  } else {
    item.online = false;
    if (activeProfile) {
      activeProfile.enabledItemIds = activeProfile.enabledItemIds.filter((id) => id !== instanceId);
    }
  }

  // 若玩家把所有耗电件都关掉了，不要把 enabledItemIds 留空触发自动全开
  if (!online && activeProfile && activeProfile.enabledItemIds.length === 0) {
    return { ok: true, yieldedIds: [] };
  }

  rebalancePower(rig);
  // 同步回写仍在线的耗电件，避免已让位的低优先级件下次乱跳
  if (activeProfile) {
    activeProfile.enabledItemIds = activeProfile.enabledItemIds.filter(
      (id) => rig.items[id]?.online,
    );
  }
  const yieldedIds = [...beforeOnline].filter(
    (id) => id !== instanceId && rig.items[id] && !rig.items[id]?.online,
  );
  return { ok: true, yieldedIds };
}

export function setNetworkMode(rig: BodyRig, mode: NetworkMode): void {
  rig.networkMode = mode;
}

function locatePatchItem(
  rig: BodyRig,
  patch: {
    readonly instanceId?: string | undefined;
    readonly modelId?: string | undefined;
    readonly nodeId?: string | undefined;
  },
): InstalledItem | undefined {
  if (patch.instanceId) return rig.items[patch.instanceId];
  if (patch.modelId) {
    return Object.values(rig.items).find(
      (i) => i.modelId === patch.modelId && (!patch.nodeId || i.nodeId === patch.nodeId),
    );
  }
  return undefined;
}

/** 原子应用 LLM 或战斗结算输出的 BodyPatch（校验存在性后纯函数安全落库） */
export function applyBodyPatch(
  rig: BodyRig,
  patch: BodyPatch,
): { readonly ok: true; readonly note: string } | { readonly ok: false; readonly reason: string } {
  switch (patch.op) {
    case "damagePart": {
      const item = locatePatchItem(rig, patch);
      if (item) {
        item.integrity = patch.integrity;
        if (patch.integrity === "disabled" || patch.integrity === "destroyed") {
          item.online = false;
          delete item.juryRigged;
        }
        rebalancePower(rig);
        return {
          ok: true,
          note: `义体 ${item.modelId} 状态变为 ${patch.integrity}：${patch.reason}`,
        };
      }
      if (patch.nodeId && rig.nodes[patch.nodeId]) {
        const node = rig.nodes[patch.nodeId];
        if (node) {
          node.integrity = patch.integrity;
          rebalancePower(rig);
          return {
            ok: true,
            note: `节点 ${node.label} 状态变为 ${patch.integrity}：${patch.reason}`,
          };
        }
      }
      return { ok: false, reason: "BodyPatch.damagePart 未命中真实已装义体或解剖节点" };
    }
    case "repairPart": {
      const item = locatePatchItem(rig, patch);
      if (item) {
        if (item.integrity === "destroyed") {
          return { ok: false, reason: "已彻底报废的义体无法维修，只能拆换新件" };
        }
        item.integrity = patch.integrity;
        delete item.juryRigged;
        rebalancePower(rig);
        return { ok: true, note: `修复义体 ${item.modelId}：${patch.reason}` };
      }
      if (patch.nodeId && rig.nodes[patch.nodeId]) {
        const node = rig.nodes[patch.nodeId];
        if (node && node.integrity !== "destroyed") {
          node.integrity = patch.integrity;
          delete node.juryRigged;
          rebalancePower(rig);
          return { ok: true, note: `修复节点 ${node.label}：${patch.reason}` };
        }
      }
      return { ok: false, reason: "BodyPatch.repairPart 未命中可维修目标" };
    }
    case "juryRig": {
      const item = locatePatchItem(rig, patch);
      if (item?.integrity !== "disabled") {
        return { ok: false, reason: "仅处于重损瘫痪（disabled）的义体可战地土法急救强行开机" };
      }
      item.integrity = "degraded";
      item.juryRigged = true;
      item.online = true;
      rebalancePower(rig);
      return {
        ok: true,
        note: `战地土法急救强启 ${item.modelId}（噪音大、易二次崩裂且回厂维修翻倍）`,
      };
    }
    case "addHeat": {
      const prev = rig.thermal[patch.zone];
      rig.thermal[patch.zone] = stepThermal(prev, patch.steps);
      return {
        ok: true,
        note: `${patch.zone} 热区升温至 ${rig.thermal[patch.zone]}：${patch.reason}`,
      };
    }
    case "coolZone": {
      if (patch.useCoolant) {
        if (rig.coolantCharges <= 0) {
          return { ok: false, reason: "当前没有可用的主动冷却液罐" };
        }
        rig.coolantCharges -= 1;
        rig.thermal[patch.zone] = "normal";
        return {
          ok: true,
          note: `喷射冷却液瞬间清空 ${patch.zone} 过热（伴随滚烫蒸汽与热成像暴露）`,
        };
      }
      rig.thermal[patch.zone] = stepThermal(rig.thermal[patch.zone], -1);
      return { ok: true, note: `${patch.zone} 热区回落至 ${rig.thermal[patch.zone]}` };
    }
    case "revealDefect": {
      const item = locatePatchItem(rig, patch);
      if (!item) return { ok: false, reason: "未找到对应义体实例" };
      const defect = patch.defectId
        ? item.defects.find((d) => d.id === patch.defectId)
        : item.defects.find((d) => !d.revealed);
      if (!defect) return { ok: false, reason: "该义体没有待暴露的暗伤" };
      defect.revealed = true;
      return { ok: true, note: `${item.modelId} 的黑市暗伤已暴露：${defect.description}` };
    }
    case "setNetworkMode": {
      rig.networkMode = patch.mode;
      return { ok: true, note: `联网模式切换为 ${patch.mode}：${patch.reason}` };
    }
    case "setOnline": {
      const item = locatePatchItem(rig, patch);
      if (!item) return { ok: false, reason: "未找到对应义体实例" };
      const toggled = toggleItemOnline(rig, item.instanceId, patch.online);
      return toggled.ok
        ? { ok: true, note: `${item.modelId} 切换为 ${patch.online ? "在线" : "离线"}` }
        : toggled;
    }
    case "addCondition": {
      if (!rig.conditions.some((c) => c.id === patch.condition.id)) {
        rig.conditions.push(patch.condition);
      }
      return { ok: true, note: `记录躯体工况：${patch.condition.label}` };
    }
    case "clearCondition": {
      const before = rig.conditions.length;
      rig.conditions = rig.conditions.filter((c) => c.id !== patch.conditionId);
      return rig.conditions.length < before
        ? { ok: true, note: `清除躯体工况 ${patch.conditionId}：${patch.reason}` }
        : { ok: false, reason: `不存在工况 ${patch.conditionId}` };
    }
    case "amputate": {
      const target = rig.nodes[patch.nodeId];
      if (!target) {
        return { ok: false, reason: `未找到解剖节点 ${patch.nodeId}` };
      }
      if (target.id === "head_brain") {
        return { ok: false, reason: "中枢神经节点不可截肢" };
      }
      // 收集目标节点及其所有派生子节点
      const affected = new Set<string>([target.id]);
      let expanded = true;
      while (expanded) {
        expanded = false;
        for (const n of Object.values(rig.nodes)) {
          if (n.parentNodeId && affected.has(n.parentNodeId) && !affected.has(n.id)) {
            affected.add(n.id);
            expanded = true;
          }
        }
      }
      for (const nid of affected) {
        const node = rig.nodes[nid];
        if (!node) continue;
        node.tissueState = "amputated";
        node.integrity = "destroyed";
        delete node.juryRigged;
      }
      for (const item of Object.values(rig.items)) {
        if (affected.has(item.nodeId)) {
          item.online = false;
          item.integrity = "destroyed";
          delete item.juryRigged;
        }
      }
      rebalancePower(rig);
      return {
        ok: true,
        note: `节点「${target.label}」截肢/缺失（挂载义体全部离线报废）：${patch.reason}`,
      };
    }
  }
}
