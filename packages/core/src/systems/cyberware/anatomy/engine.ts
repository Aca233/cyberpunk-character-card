import { archetypeOf, type CyberwareArchetype, findMountCatalogEntry } from "../catalog";
import {
  coolantCapacity,
  type DerivedHazard,
  deriveRigHazards,
  type ModelLookup,
} from "../telemetry";
import { createFbcSubtreeNodes } from "./blueprint";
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
  readonly provenance?: Provenance | undefined;
  readonly firmware?: FirmwareState | undefined;
  readonly defects?: readonly ItemDefect[] | undefined;
  /** 仅当空间/独占冲突时明确指定需拆换的旧 instanceId 列表 */
  readonly replaceInstanceIds?: readonly string[] | undefined;
  /** FBC 全身换壳预演时选定移植的兼容模块 instanceId 列表 */
  readonly keepModularIds?: readonly string[] | undefined;
}

export interface InstallPreview {
  /** 绿灯合规 / 黄灯需确认风险/ 红灯物理硬墙冲突 */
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
  readonly addedHazards: readonly DerivedHazard[];
  readonly conversion?: ReturnType<typeof convertRigToFbc>;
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

/** 为自创/魔改义体执行物理守恒钳制（Clamp）：不得低于原型最低容积 */
export function clampByArchetype(
  archetype: CyberwareArchetype,
  requestedVolume?: number,
): { readonly volumeCost: number } {
  const volumeCost = roundVol(
    Math.max(archetype.minVolume, requestedVolume ?? archetype.defaultVolume),
  );
  return { volumeCost };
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

/** 只在拆换、战损时收紧余量，修复不会凭空补液。 */
export function clampCoolant(rig: BodyRig): void {
  rig.coolantCharges = Math.min(rig.coolantCharges, coolantCapacity(rig));
}

/** 列出可在全身换壳时由玩家选择移植到目标 FBC 机架的兼容模块。 */
export function fbcTransferableItems(
  rig: BodyRig,
  chassisType: Exclude<ChassisType, "human">,
): InstalledItem[] {
  const fbcNodes = createFbcSubtreeNodes(chassisType);
  return Object.values(rig.items).filter((item) => {
    if (isChassis(item)) return false;
    const scope = archetypeOf(item.archetypeId)?.carrierScope ?? "modular_transferable";
    if (scope !== "modular_transferable") return false;
    return Boolean(fbcNodes[item.nodeId]?.mounts[item.mountId]);
  });
}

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
  if (!node) {
    if (spec.nodeId === "tail") return reject("需先在骨盆尾椎安装机械尾");
    if (spec.nodeId === "extra_arm_l" || spec.nodeId === "extra_arm_r")
      return reject("需先在脊柱安装背部双副臂支架");
    return reject(`目标解剖节点 ${spec.nodeId} 不存在`);
  }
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
    const entry = findMountCatalogEntry(node.id, mountId)?.mount;
    return reject(
      `「${node.label}」没有「${entry?.label ?? mountId}」${entry?.spawnedHint ? `，${entry.spawnedHint}` : ""}`,
    );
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

  const { volumeCost } = clampByArchetype(archetype, spec.volumeCost);
  const exclusive = mount.kind === "exclusive" || mount.kind === "layer";
  const existing = mount.installedItemIds.flatMap((id) => {
    const item = rig.items[id];
    return item && !removedIds.has(id) ? [item] : [];
  });
  if (!exclusive && volumeCost > mount.capacity) {
    return reject(
      `「${node.label}·${mount.label}」容积不足（需 ${volumeCost} / 总容积 ${mount.capacity}）`,
    );
  }
  // 先腾出必换的同类主控，再补足确实短缺的空间，不能默认清空整个共享舱。
  const sameController = (other: InstalledItem) =>
    archetype.controller && archetypeOf(other.archetypeId)?.controller === archetype.controller;
  const blockers = exclusive ? existing : existing.filter(sameController);
  if (!exclusive) {
    const remaining = existing.filter((item) => !blockers.includes(item));
    let needed = roundVol(
      remaining.reduce((sum, item) => sum + item.volumeCost, volumeCost) - mount.capacity,
    );
    if (needed > 0) {
      for (const item of remaining.sort((a, b) => b.volumeCost - a.volumeCost)) {
        blockers.push(item);
        needed = roundVol(needed - item.volumeCost);
        if (needed <= 0) break;
      }
    }
  }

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
      exclusive || blockers.some(sameController)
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

/** 货架批量查询：只检查物理约束，可拆换的冲突件单列，不试装、不计算隐患。 */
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

/** 本地术前预演（绿可装 / 黄需留意 / 红冲突） */
export function previewInstallOnRig(
  rig: BodyRig,
  spec: InstallSpec,
  models?: ReadonlyMap<string, ModelLookup>,
): InstallPreview {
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
      reason: `未知义体原型 ${spec.archetypeId}`,
    };
  }
  const mountId = spec.mountId ?? archetype.mountId;

  // FBC 全身机架换壳专项术前预演（模拟 convertRigToFbc，准确展示换壳保留/退回情况）
  if (archetype.fbcChassis && archetype.fbcChassis !== "human") {
    const sim = JSON.parse(JSON.stringify(rig)) as BodyRig;
    const converted = convertRigToFbc(
      sim,
      archetype.fbcChassis as Exclude<ChassisType, "human">,
      new Set(spec.keepModularIds ?? []),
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
      conversion: converted,
      reason: `全身换壳：保留 ${converted.retained.length} 件，拆回 ${converted.returnedToStock.length} 件。术后需 72 小时适应新身体。`,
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
      reason: plan.reason,
    };
  }

  // 在深拷贝副本上试装，对比安装前后的提醒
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
      reason: installed.reason,
    };
  }
  const afterHazards = deriveRigHazards(sim, models).filter((h) => !beforeHazards.has(h.id));
  const isYellow = afterHazards.length > 0 || spec.provenance === "salvaged";
  return {
    light: isYellow ? "yellow" : "green",
    canInstall: true,
    nodeId: spec.nodeId,
    mountId,
    ...surgery,
    blockers: [],
    affectedChildren,
    addedHazards: afterHazards,
    reason: isYellow
      ? (afterHazards[0]?.title ?? "二手拆机件可能潜藏暗伤")
      : surgery.osseointegrationUpgrade
        ? "已具备骨整合基座，可快速接口校准换代"
        : "可直接安装",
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
  const { node, mount, surgery, fittingLimb, volumeCost, replacing } = plan;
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
    integrity: "intact",
    installedAt: now,
    defects: spec.defects ? [...spec.defects] : [],
  };
  rig.items[instanceId] = item;
  mount.installedItemIds.push(instanceId);

  // 推进节点组织态与隐式骨整合基座
  if (fittingLimb || (node.tissueState === "amputated" && nativeLimbFrame(item))) {
    node.integrity = "intact";
    delete node.juryRigged;
    node.tissueState = rig.chassisType === "human" ? "replaced" : "fbc";
  } else if (
    archetype.tissueUpgrade &&
    node.tissueState !== "fbc" &&
    !(node.tissueState === "replaced" && archetype.tissueUpgrade === "augmented")
  ) {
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
  if (!archetype.fbcChassis && surgery.healDays > 0 && now > 0) {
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

  if (archetype.coolantBonus) {
    rig.coolantCharges = Math.min(6, rig.coolantCharges + archetype.coolantBonus);
  }
  clampCoolant(rig);

  return {
    ok: true,
    instanceId,
    removed,
    surgeryTier: surgery.surgeryTier,
    healDays: surgery.healDays,
  };
}

/** 只有原生四肢的整肢主架替代了肢体，副臂、武器改件和皮下件不算。 */
export function nativeLimbFrame(item: InstalledItem) {
  const { mountId, nodeId } = item;
  const arch = archetypeOf(item.archetypeId);
  if (!arch?.setsOsseointegration || arch.mountId !== mountId) return undefined;
  const arm = mountId === "arm_frame" && (nodeId === "left_arm" || nodeId === "right_arm");
  const leg = mountId === "leg_frame" && (nodeId === "left_leg" || nodeId === "right_leg");
  if (!arm && !leg) return undefined;
  return {
    slot: arm ? "arms" : "legs",
    armSide: nodeId === "left_arm" || nodeId === "left_leg" ? "left" : "right",
  } as const;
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
    // 人类已被整肢替换的血肉不会在卸下主架时重新长出；骨整合基座仍可供重装。
    if (rig.chassisType === "human" && nativeLimbFrame(item)) {
      node.tissueState = "amputated";
      node.integrity = "destroyed";
      delete node.juryRigged;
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

  // 清除绑定该件的工况
  rig.conditions = rig.conditions.filter((c) => c.sourceItemId !== instanceId);
  clampCoolant(rig);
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
  for (const item of retained.splice(0)) {
    const targetNode = rig.nodes[item.nodeId];
    const targetMount = targetNode?.mounts[item.mountId];
    if (targetNode && targetMount) {
      rig.items[item.instanceId] = item;
      retained.push(item);
      targetMount.installedItemIds.push(item.instanceId);
      const arch = archetypeOf(item.archetypeId);
      if (arch) claimReplacedNodes(rig, item, arch);
    } else {
      returnedToStock.push(item);
    }
  }

  rig.conditions = rig.conditions.filter(
    (c) => c.kind !== "healing" && (!c.sourceItemId || rig.items[c.sourceItemId]),
  );
  if (now > 0) {
    rig.conditions.push({
      id: `fbc-remap:${now}`,
      kind: "healing",
      label: "全身换壳：神经重映射适应中（72 小时）",
      severity: "moderate",
      nodeId: "head_brain",
      resolveBy: "auto_date",
      expiresAt: now + 72 * 60,
    });
  }
  clampCoolant(rig);
  return { retained, returnedToStock };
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
  if (!patch.instanceId && !patch.modelId) return undefined;
  const matches = Object.values(rig.items).filter(
    (i) =>
      (!patch.instanceId || patch.instanceId === i.instanceId) &&
      (!patch.modelId || patch.modelId === i.modelId) &&
      (!patch.nodeId || patch.nodeId === i.nodeId),
  );
  return matches.length === 1 ? matches[0] : undefined;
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
          delete item.juryRigged;
        }
        clampCoolant(rig);
        return {
          ok: true,
          note: `义体 ${item.modelId} 状态变为 ${patch.integrity}：${patch.reason}`,
        };
      }
      if (!patch.instanceId && !patch.modelId && patch.nodeId && rig.nodes[patch.nodeId]) {
        const node = rig.nodes[patch.nodeId];
        if (node) {
          node.integrity = patch.integrity;
          clampCoolant(rig);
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
        clampCoolant(rig);
        return { ok: true, note: `修复义体 ${item.modelId}：${patch.reason}` };
      }
      if (!patch.instanceId && !patch.modelId && patch.nodeId && rig.nodes[patch.nodeId]) {
        const node = rig.nodes[patch.nodeId];
        if (node && node.integrity !== "destroyed") {
          node.integrity = patch.integrity;
          delete node.juryRigged;
          clampCoolant(rig);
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
      clampCoolant(rig);
      return {
        ok: true,
        note: `战地土法急救强启 ${item.modelId}（噪音大、易二次崩裂且回厂维修翻倍）`,
      };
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
          item.integrity = "destroyed";
          delete item.juryRigged;
        }
      }
      clampCoolant(rig);
      return {
        ok: true,
        note: `节点「${target.label}」截肢/缺失（挂载义体全部报废）：${patch.reason}`,
      };
    }
  }
}
