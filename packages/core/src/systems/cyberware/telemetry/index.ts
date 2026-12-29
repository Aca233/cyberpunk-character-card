import {
  type ActiveDriveKind,
  type BodyCondition,
  type BodyNode,
  type BodyRig,
  INTEGRITY_STATE_LABELS,
  type InstalledItem,
  type IntegrityState,
  TISSUE_STATE_LABELS,
} from "../anatomy/schema";
import { archetypeOf, type CyberwareArchetype } from "../catalog";

export interface ModelLookup {
  readonly id: string;
  readonly name: string;
  readonly ability: string;
  readonly grade?: "civilian" | "commercial" | "military" | undefined;
  readonly archetypeId?: string | undefined;
  readonly activeDrive?: ActiveDriveKind | undefined;
  readonly accelerator?: boolean | undefined;
  readonly armor?: boolean | undefined;
  readonly visibility?: "hidden" | "subtle" | "overt" | undefined;
}

/** 自创神经件也可以带主动功能，按钮、冷却和叙事必须按同一规格判断。 */
export function driveKindOf(archetypeId: string, model?: ModelLookup): ActiveDriveKind | null {
  return (
    model?.activeDrive ??
    archetypeOf(archetypeId)?.activeDrive ??
    (model?.accelerator ? "sandevistan" : null)
  );
}
export interface DerivedHazard {
  readonly id: string;
  readonly kind: "damage" | "defect" | "cascade" | "condition";
  readonly severity: "warn" | "critical";
  readonly nodeId?: string | undefined;
  readonly itemId?: string | undefined;
  readonly title: string;
  readonly detail: string;
}

/** 计算沿 head_brain 父子链的级联失能：父节点 disabled/destroyed/amputated 时整棵子树离线 */
export function deriveCascadeDisabledNodes(rig: BodyRig): ReadonlyMap<string, string> {
  const disabled = new Map<string, string>();
  const visiting = new Set<string>();

  const check = (nodeId: string): string | null => {
    if (disabled.has(nodeId)) return disabled.get(nodeId) ?? null;
    if (visiting.has(nodeId)) return null;
    const node = rig.nodes[nodeId];
    if (!node) return null;
    visiting.add(nodeId);
    let reason: string | null = null;
    if (node.parentNodeId) {
      const parent = rig.nodes[node.parentNodeId];
      if (parent) {
        const parentReason = check(parent.id);
        if (parentReason) {
          reason = parentReason;
        } else if (
          parent.tissueState === "amputated" ||
          parent.integrity === "disabled" ||
          parent.integrity === "destroyed"
        ) {
          reason = `上级部位「${parent.label}」${
            parent.tissueState === "amputated" ? "已缺损" : INTEGRITY_STATE_LABELS[parent.integrity]
          }，需要先修复该部位`;
        }
      }
    }
    visiting.delete(nodeId);
    if (reason) disabled.set(nodeId, reason);
    return reason;
  };

  for (const nodeId of Object.keys(rig.nodes)) {
    check(nodeId);
  }
  return disabled;
}

export const DRIVE_COOLDOWN_MINUTES = 5;
export function recentBoosts(history: readonly number[] | undefined, now: number) {
  return (history ?? []).filter((t) => t <= now && now - t < 60);
}
export function boostWarning(history: readonly number[] | undefined, now: number) {
  const uses = recentBoosts(history, now).length;
  if (uses < 2) return null;
  return `再次启动会${uses >= 3 ? "加重" : "引发"}神经反噬，生效后主驱冷却 ${DRIVE_COOLDOWN_MINUTES} 分钟`;
}

export function coolantCapacity(rig: BodyRig): number {
  let capacity = 0;
  for (const item of Object.values(rig.items)) {
    if (item.integrity !== "disabled" && item.integrity !== "destroyed")
      capacity += archetypeOf(item.archetypeId)?.coolantBonus ?? 0;
  }
  return Math.min(6, capacity);
}

export function driveCooldown(rig: BodyRig, now?: number) {
  if (rig.driveCooldownUntil === undefined) return 0;
  // 实时视图传入时钟；无时钟的静态查询依赖时间推进时清理到期标记。
  return now === undefined ? DRIVE_COOLDOWN_MINUTES : Math.max(0, rig.driveCooldownUntil - now);
}

export interface ItemAvailability {
  readonly label: "可用" | "受限" | "暂不可用" | "不可用";
  readonly usable: boolean;
  readonly reason: string | null;
}

/** 装配实例是唯一事实源。故障沿实际基座传导，不连坐同型号的另一侧。 */
export function itemAvailability(
  rig: BodyRig,
  item: InstalledItem,
  cascade = deriveCascadeDisabledNodes(rig),
  now?: number,
  model?: ModelLookup,
): ItemAvailability {
  const unavailable = (reason: string): ItemAvailability => ({
    label: "不可用",
    usable: false,
    reason,
  });
  const seen = new Set<string>();
  let current: InstalledItem | undefined = item;
  let limited: string | null = null;
  while (current) {
    if (seen.has(current.instanceId)) return unavailable("安装基座循环依赖");
    seen.add(current.instanceId);
    const node: BodyNode | undefined = rig.nodes[current.nodeId];
    if (!node || node.tissueState === "amputated") return unavailable("所在部位缺失，需重建");
    const subject = current === item ? "义体" : "安装基座";
    if (current.integrity === "destroyed") return unavailable(`${subject}报废，需更换`);
    if (current.integrity === "disabled") return unavailable(`${subject}重损，需维修`);
    if (node.integrity === "destroyed" || node.integrity === "disabled")
      return unavailable(`${node.label}${INTEGRITY_STATE_LABELS[node.integrity]}，需修复部位`);
    const upstream = cascade.get(current.nodeId);
    if (upstream) return unavailable(upstream);
    if (current.juryRigged || node.juryRigged) limited = "临时修复，避免持续高负荷使用";
    else if (current.integrity === "degraded" || node.integrity === "degraded")
      limited ??= `${node.label}轻损，出力或精度受限`;
    const parentId: string | undefined =
      node.mounts[current.mountId]?.spawnedByItemId ?? node.spawnedByItemId;
    if (!parentId) break;
    current = rig.items[parentId];
    if (!current) return unavailable("缺少安装基座");
  }
  const arch = archetypeOf(item.archetypeId);
  const minutes = driveCooldown(rig, now);
  if (minutes > 0 && driveKindOf(item.archetypeId, model))
    return {
      label: "暂不可用",
      usable: false,
      reason: now === undefined ? "主驱冷却中" : `主驱冷却中，还需 ${minutes} 分钟`,
    };
  if (rig.networkMode === "air_gapped" && arch?.controller === "deck")
    return {
      label: "受限",
      usable: true,
      reason: [limited, "已物理断网，重新联网后才能远程破解"].filter(Boolean).join("；"),
    };
  return limited
    ? { label: "受限", usable: true, reason: limited }
    : { label: "可用", usable: true, reason: null };
}

export function isItemEffective(
  rig: BodyRig,
  item: InstalledItem,
  cascade = deriveCascadeDisabledNodes(rig),
  now?: number,
): boolean {
  return itemAvailability(rig, item, cascade, now).usable;
}
/** 只有眼球主件和接管双眼的光学面甲能独立扫描；附件不替代损坏的基座。 */
export function opticalScanners(rig: BodyRig) {
  const cascade = deriveCascadeDisabledNodes(rig);
  const models = new Map<string, boolean>();
  for (const item of Object.values(rig.items)) {
    if (item.mountId !== "eyeball" && item.archetypeId !== "multi_optic_faceplate") continue;
    models.set(item.modelId, models.get(item.modelId) || isItemEffective(rig, item, cascade));
  }
  return models;
}

export function deriveRigHazards(
  rig: BodyRig,
  models?: ReadonlyMap<string, ModelLookup>,
): DerivedHazard[] {
  const hazards: DerivedHazard[] = [];
  const cascade = deriveCascadeDisabledNodes(rig);
  const items = Object.values(rig.items);

  // 上级部位损伤会影响下游。
  for (const [nodeId, reason] of cascade) {
    const node = rig.nodes[nodeId];
    if (!node) continue;
    const hasInstalled = Object.values(node.mounts).some((m) => m.installedItemIds.length > 0);
    if (!hasInstalled && node.tissueState === "organic") continue;
    hazards.push({
      id: `cascade:${nodeId}`,
      kind: "cascade",
      severity: "critical",
      nodeId,
      title: `${node.label}受上级损伤影响`,
      detail: reason,
    });
  }

  // 已翻牌的二手暗伤与土法急救
  for (const item of items) {
    const name = models?.get(item.modelId)?.name ?? item.modelId;
    if (!cascade.has(item.nodeId) && !item.juryRigged) {
      const status = itemAvailability(rig, item, cascade, undefined, models?.get(item.modelId));
      if (
        status.label === "不可用" ||
        (status.label === "受限" &&
          (item.integrity === "degraded" || rig.nodes[item.nodeId]?.integrity === "degraded"))
      ) {
        hazards.push({
          id: `damage:${item.instanceId}`,
          kind: "damage",
          severity: status.usable ? "warn" : "critical",
          nodeId: item.nodeId,
          itemId: item.instanceId,
          title: `${rig.nodes[item.nodeId]?.label ?? ""} · ${name}${status.label}`,
          detail: status.reason ?? status.label,
        });
      }
    }
    if (item.juryRigged) {
      hazards.push({
        id: `juryrig:${item.instanceId}`,
        kind: "defect",
        severity: "critical",
        nodeId: item.nodeId,
        itemId: item.instanceId,
        title: `${name}处于战地土法急救态`,
        detail: "临时短接开机逃命，伴随明显噪音、随时二次崩裂且回诊所维修费翻倍。",
      });
    }
    for (const defect of item.defects) {
      if (!defect.revealed) continue;
      hazards.push({
        id: `defect:${item.instanceId}:${defect.id}`,
        kind: "defect",
        severity: "warn",
        nodeId: item.nodeId,
        itemId: item.instanceId,
        title: `${name}存在已暴露暗伤`,
        detail: defect.description,
      });
    }
  }

  // 义体节点级工况（愈合、排异、能量耗尽、自定义风险）
  for (const cond of rig.conditions) {
    hazards.push({
      id: `cond:${cond.id}`,
      kind: "condition",
      severity: cond.severity === "severe" || cond.severity === "critical" ? "critical" : "warn",
      nodeId: cond.nodeId,
      itemId: cond.sourceItemId,
      title: cond.label,
      detail:
        cond.kind === "healing"
          ? "术后切口与人机接合端仍在愈合期，剧烈发力易致缝线崩裂出血。"
          : cond.label,
    });
  }

  return hazards;
}

/** 按游戏时间戳自动清除已到期的愈合标记 */
export function expireBodyConditions(rig: BodyRig, now: number): BodyCondition[] {
  const expired: BodyCondition[] = [];
  const kept: BodyCondition[] = [];
  for (const cond of rig.conditions) {
    if (cond.resolveBy === "auto_date" && cond.expiresAt !== undefined && cond.expiresAt <= now) {
      expired.push(cond);
    } else {
      kept.push(cond);
    }
  }
  if (expired.length > 0) {
    rig.conditions = kept;
  }
  return expired;
}

export interface NodeLayerSummary {
  readonly id: string;
  readonly label: string;
  readonly parentNodeId?: string | undefined;
  readonly tissueState: BodyNode["tissueState"];
  readonly tissueLabel: string;
  readonly integrity: IntegrityState;
  readonly cascadeDisabled: boolean;
  readonly armorTier: "none" | "subdermal" | "skin" | "frame";
  readonly itemCount: number;
  readonly hazardCount: number;
  readonly spawned: boolean;
}

/** 解剖图、诊所、创角与实际动作共用的能力摘要 */
export function rigTelemetrySummary(
  rig: BodyRig,
  models?: ReadonlyMap<string, ModelLookup>,
  now?: number,
) {
  const cascade = deriveCascadeDisabledNodes(rig);
  const hazards = deriveRigHazards(rig, models);
  const availability: Record<string, ItemAvailability> = Object.fromEntries(
    Object.values(rig.items).map((item) => [
      item.instanceId,
      itemAvailability(rig, item, cascade, now, models?.get(item.modelId)),
    ]),
  );
  const statuses = Object.values(availability);

  const nodeSummaries: NodeLayerSummary[] = Object.values(rig.nodes).map((node) => {
    const nodeItems = Object.values(rig.items).filter((i) => i.nodeId === node.id);
    let armorTier: NodeLayerSummary["armorTier"] = "none";
    for (const item of nodeItems) {
      if (!availability[item.instanceId]?.usable) continue;
      const arch: CyberwareArchetype | undefined = archetypeOf(item.archetypeId);
      const layer =
        arch?.armorLayer ?? (models?.get(item.modelId)?.armor ? "subdermal" : undefined);
      if (layer === "frame") armorTier = "frame";
      else if (layer === "skin" && armorTier !== "frame") armorTier = "skin";
      else if (layer === "subdermal" && armorTier === "none") armorTier = "subdermal";
    }
    if (node.tissueState === "fbc" && armorTier === "none") {
      armorTier =
        rig.chassisType === "fbc_heavy" || rig.chassisType === "fbc_industrial"
          ? "frame"
          : "subdermal";
    }
    return {
      id: node.id,
      label: node.label,
      parentNodeId: node.parentNodeId,
      tissueState: node.tissueState,
      tissueLabel: TISSUE_STATE_LABELS[node.tissueState],
      integrity: node.integrity,
      cascadeDisabled: cascade.has(node.id),
      armorTier,
      itemCount: nodeItems.length,
      hazardCount: hazards.filter((h) => h.nodeId === node.id).length,
      spawned: Boolean(node.spawnedByItemId),
    };
  });

  return {
    chassisType: rig.chassisType,
    networkMode: rig.networkMode,
    availability,
    usableCount: statuses.filter((status) => status.usable).length,
    limitedCount: statuses.filter((status) => status.label === "受限").length,
    cooldownMinutes: driveCooldown(rig, now),
    coolantCharges: rig.coolantCharges,
    coolantCapacity: coolantCapacity(rig),
    hazards,
    nodes: nodeSummaries,
  };
}
