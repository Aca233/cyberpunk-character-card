import {
  type BodyCondition,
  type BodyNode,
  type BodyRig,
  INTEGRITY_STATE_LABELS,
  type InstalledItem,
  type IntegrityState,
  THERMAL_STATE_LABELS,
  THERMAL_STATES,
  THERMAL_ZONE_LABELS,
  THERMAL_ZONES,
  type ThermalState,
  type ThermalZone,
  TISSUE_STATE_LABELS,
} from "../anatomy/schema";
import { archetypeOf, type CyberwareArchetype } from "../catalog";

export interface ModelLookup {
  readonly id: string;
  readonly name: string;
  readonly ability: string;
  readonly grade?: "civilian" | "commercial" | "military" | undefined;
  readonly archetypeId?: string | undefined;
  readonly armor?: boolean | undefined;
  readonly visibility?: "hidden" | "subtle" | "overt" | undefined;
}

export interface DerivedHazard {
  readonly id: string;
  readonly kind:
    | "structural"
    | "imbalance"
    | "ground_anchor"
    | "power"
    | "interference"
    | "defect"
    | "cascade"
    | "heat"
    | "condition";
  readonly severity: "warn" | "critical";
  readonly nodeId?: string | undefined;
  readonly itemId?: string | undefined;
  readonly title: string;
  readonly detail: string;
  /** 给裁判与叙事的强制后果底线 */
  readonly rulingHint?: string | undefined;
}

const THERMAL_INDEX: Readonly<Record<ThermalState, number>> = {
  normal: 0,
  warm: 1,
  overheated: 2,
  throttled: 3,
};

export function stepThermal(current: ThermalState, delta: number): ThermalState {
  const next = Math.max(0, Math.min(THERMAL_STATES.length - 1, THERMAL_INDEX[current] + delta));
  return THERMAL_STATES[next] ?? "normal";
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
          reason = `上级节点「${parent.label}」${
            parent.tissueState === "amputated" ? "已缺损" : INTEGRITY_STATE_LABELS[parent.integrity]
          }，神经与供电干线中断`;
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

/** 判断某件已装实例在当前是否真实在线且可发挥作用 */
export function isItemEffective(
  rig: BodyRig,
  item: InstalledItem,
  cascadeDisabled = deriveCascadeDisabledNodes(rig),
): boolean {
  if (!item.online) return false;
  if (item.integrity === "disabled" || item.integrity === "destroyed") return false;
  if (cascadeDisabled.has(item.nodeId)) return false;
  const node = rig.nodes[item.nodeId];
  if (!node || node.tissueState === "amputated") return false;
  if (node.integrity === "disabled" || node.integrity === "destroyed") return false;
  if (rig.thermal[node.thermalZone] === "throttled" && item.powerDraw > 0) return false;
  return true;
}

/** 计算当前在线功耗、已装总功耗需求与供电上限 */
export function computePowerStats(rig: BodyRig) {
  let onlineDraw = 0;
  let totalDraw = 0;
  let offlineCount = 0;
  for (const item of Object.values(rig.items)) {
    if (item.integrity === "destroyed") continue;
    totalDraw += item.powerDraw;
    if (item.online) onlineDraw += item.powerDraw;
    else if (item.powerDraw > 0) offlineCount += 1;
  }
  return {
    onlineDraw,
    totalDraw,
    maxPower: rig.maxPower,
    offlineCount,
    overDemand: totalDraw > rig.maxPower,
  };
}

function hasAnchor(
  rig: BodyRig,
  anchor: "shoulder" | "torso_skeleton" | "pelvis_skeleton" | "ground_anchor",
  nodeId?: string,
): boolean {
  if (rig.chassisType !== "human") {
    // FBC 全身机架自带一体金属骨架，摆脱原生骨骼与肩/盆锚点限制（地面锚定仍看具体重装脚/腿）
    if (anchor !== "ground_anchor") return true;
    if (rig.chassisType === "fbc_heavy" || rig.chassisType === "fbc_industrial") return true;
  }
  for (const item of Object.values(rig.items)) {
    if (item.integrity === "disabled" || item.integrity === "destroyed") continue;
    const arch = archetypeOf(item.archetypeId);
    if (arch?.providesAnchor !== anchor) continue;
    if (nodeId && item.nodeId !== nodeId) continue;
    return true;
  }
  return false;
}

export interface HazardFixTarget {
  readonly nodeId: string;
  readonly mountId: string;
  readonly label: string;
}

/** 将力学承重/地面锚定隐患精确映射为可一键跳转补装的真实 (nodeId, mountId) 清单 */
export function resolveStructuralFixTargets(
  rig: BodyRig,
  hazard: Pick<DerivedHazard, "kind" | "nodeId" | "detail">,
): readonly HazardFixTarget[] {
  if (hazard.kind === "ground_anchor") {
    return [{ nodeId: "left_leg", mountId: "leg_frame", label: "去装重装锚定义腿" }];
  }
  if (hazard.kind !== "structural") return [];
  const targets: HazardFixTarget[] = [];
  const nid = hazard.nodeId;
  if (nid === "left_leg" || nid === "right_leg" || hazard.detail.includes("骨盆")) {
    if (!hasAnchor(rig, "pelvis_skeleton")) {
      targets.push({ nodeId: "pelvis", mountId: "pelvic_skeleton", label: "去装骨盆锚点" });
    }
    return targets;
  }
  if (nid === "left_arm" || nid === "right_arm") {
    if (!hasAnchor(rig, "shoulder", nid)) {
      const sideLabel = nid === "left_arm" ? "左肩" : "右肩";
      targets.push({ nodeId: nid, mountId: "shoulder_anchor", label: `去装${sideLabel}锚点` });
    }
    if (!hasAnchor(rig, "torso_skeleton")) {
      targets.push({ nodeId: "torso", mountId: "skeleton", label: "去装躯干骨骼" });
    }
    return targets;
  }
  if (!hasAnchor(rig, "torso_skeleton")) {
    targets.push({ nodeId: "torso", mountId: "skeleton", label: "去装躯干骨骼" });
  }
  return targets;
}

/**
 * 实时派生力学隐患、运行干扰、离线熔断、翻牌暗伤与局部热区警告：
 * 补齐对应骨骼强化或冷却后下一帧自动消除，杜绝“幽灵隐患”。
 */
export function deriveRigHazards(
  rig: BodyRig,
  models?: ReadonlyMap<string, ModelLookup>,
): DerivedHazard[] {
  const hazards: DerivedHazard[] = [];
  const cascade = deriveCascadeDisabledNodes(rig);
  const items = Object.values(rig.items);

  // 1. 力学双规则：上肢/下肢骨骼锚点与地面反作用力
  let leftHeavyArm: InstalledItem | undefined;
  let rightHeavyArm: InstalledItem | undefined;
  const hasGroundAnchor = hasAnchor(rig, "ground_anchor");
  let needsGroundAnchor = false;

  for (const item of items) {
    if (item.integrity === "destroyed") continue;
    const arch = archetypeOf(item.archetypeId);
    if (!arch) continue;
    const name = models?.get(item.modelId)?.name ?? arch.name;
    const node = rig.nodes[item.nodeId];
    const nodeLabel = node?.label ?? item.nodeId;

    if (arch.structuralRequirements?.includes("upper_heavy")) {
      if (item.nodeId === "left_arm") leftHeavyArm = item;
      if (item.nodeId === "right_arm") rightHeavyArm = item;
      const missing: string[] = [];
      if (!hasAnchor(rig, "shoulder", item.nodeId)) missing.push(`${nodeLabel}肩部骨骼锚点`);
      if (!hasAnchor(rig, "torso_skeleton")) missing.push("躯干骨骼强化");
      if (missing.length > 0) {
        hazards.push({
          id: `structural:${item.instanceId}`,
          kind: "structural",
          severity: "critical",
          nodeId: item.nodeId,
          itemId: item.instanceId,
          title: `${nodeLabel}缺少力学承重锚点`,
          detail: `强装重型义臂「${name}」却缺少 ${missing.join("、")}。`,
          rulingHint: `${nodeLabel}全力重击、破门或硬扛重击时最高裁为需要代价，且必伴随肩胛拉伤、脱臼或锁骨骨裂。`,
        });
      }
    }

    if (arch.structuralRequirements?.includes("lower_heavy")) {
      if (!hasAnchor(rig, "pelvis_skeleton")) {
        hazards.push({
          id: `structural:${item.instanceId}`,
          kind: "structural",
          severity: "warn",
          nodeId: item.nodeId,
          itemId: item.instanceId,
          title: `${nodeLabel}缺少骨盆锚点支撑`,
          detail: `高机动/重装义腿「${name}」缺少骨盆髋关节承力锚点。`,
          rulingHint: `高空硬着陆或极限爆发蹬踏易引发髋臼震伤与骨盆应力痛。`,
        });
      }
    }

    if (arch.structuralRequirements?.includes("ground_anchor")) {
      needsGroundAnchor = true;
    }
  }

  // 单侧重臂重心偏斜
  if (rig.chassisType === "human" && Boolean(leftHeavyArm) !== Boolean(rightHeavyArm)) {
    const heavy = leftHeavyArm ?? rightHeavyArm;
    if (heavy) {
      const nodeLabel = rig.nodes[heavy.nodeId]?.label ?? heavy.nodeId;
      hazards.push({
        id: `imbalance:${heavy.nodeId}`,
        kind: "imbalance",
        severity: "warn",
        nodeId: heavy.nodeId,
        itemId: heavy.instanceId,
        title: `单侧重臂重心偏斜（${nodeLabel}）`,
        detail: `单侧搭载重型金属义臂而对侧为轻/肉臂，长时间急行或精细平衡存在偏重牵扯。`,
      });
    }
  }

  if (needsGroundAnchor && !hasGroundAnchor) {
    hazards.push({
      id: "ground-anchor-missing",
      kind: "ground_anchor",
      severity: "warn",
      title: "缺乏地面锚定（牛顿第三定律约束）",
      detail:
        "已装重型出力臂但未装锚定腿：徒手掰装甲门、端重机枪连射时若无墙体抵背会被反作用力推退打滑。",
    });
  }

  // 2. 供电离线熔断提示
  const offlineItems = items.filter(
    (item) =>
      !item.online &&
      item.powerDraw > 0 &&
      item.integrity !== "destroyed" &&
      item.integrity !== "disabled",
  );
  if (offlineItems.length > 0) {
    const names = offlineItems
      .map(
        (item) =>
          models?.get(item.modelId)?.name ?? archetypeOf(item.archetypeId)?.name ?? item.modelId,
      )
      .join("、");
    hazards.push({
      id: "power:offline",
      kind: "power",
      severity: "warn",
      title: `${offlineItems.length} 件义体处于离线休眠`,
      detail: `供电额度 ${rig.maxPower} 限制下，${names} 当前处于 offline 休眠，需关闭其他耗电件或切换配电方案才能开启。`,
    });
  }

  // 3. 运行干扰组（物理共存但不能同时开启）
  const byInterference = new Map<string, InstalledItem[]>();
  for (const item of items) {
    if (!isItemEffective(rig, item, cascade)) continue;
    const group = archetypeOf(item.archetypeId)?.interferenceGroup;
    if (!group) continue;
    const list = byInterference.get(group) ?? [];
    list.push(item);
    byInterference.set(group, list);
  }
  for (const [group, groupItems] of byInterference) {
    if (groupItems.length < 2) continue;
    const names = groupItems
      .map((item) => models?.get(item.modelId)?.name ?? item.modelId)
      .join(" 与 ");
    hazards.push({
      id: `interference:${group}`,
      kind: "interference",
      severity: "warn",
      title: `运行信号干扰（${names}）`,
      detail: `${names} 物理共存但存在运行干扰，同一时刻只能启用其中一项，强行并发会彼此失效或报错。`,
    });
  }

  // 4. 父损子停级联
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
      title: `${node.label}级联断电瘫痪`,
      detail: reason,
    });
  }

  // 5. 局部热区警告
  for (const zone of THERMAL_ZONES) {
    const state = rig.thermal[zone];
    if (state === "normal") continue;
    hazards.push({
      id: `heat:${zone}`,
      kind: "heat",
      severity: state === "throttled" || state === "overheated" ? "critical" : "warn",
      title: `${THERMAL_ZONE_LABELS[zone]}热区[${THERMAL_STATE_LABELS[state]}]`,
      detail:
        state === "throttled"
          ? `${THERMAL_ZONE_LABELS[zone]}触发热保护降频锁死，该区耗电义体暂不可用，须降温或喷射冷却液。`
          : state === "overheated"
            ? `${THERMAL_ZONE_LABELS[zone]}严重过热，继续强行压榨将触发热保护锁死或接口灼伤。`
            : `${THERMAL_ZONE_LABELS[zone]}温度上升，连续高负载将进入过热。`,
    });
  }

  // 6. 已翻牌的二手暗伤与土法急救
  for (const item of items) {
    const name = models?.get(item.modelId)?.name ?? item.modelId;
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

  // 7. 义体节点级工况（愈合、排异、能量耗尽、自定义风险）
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

/** 脱战或时间推进后的自动降温兜底（杜绝僵尸过热标签） */
export function coolThermalZones(rig: BodyRig, elapsedMinutes: number, inCombat: boolean): boolean {
  if (inCombat || elapsedMinutes <= 0) return false;
  const steps = elapsedMinutes >= 60 ? 3 : elapsedMinutes >= 20 ? 2 : elapsedMinutes >= 5 ? 1 : 0;
  if (steps <= 0) return false;
  let changed = false;
  for (const zone of THERMAL_ZONES) {
    const prev = rig.thermal[zone];
    if (prev === "normal") continue;
    const next = stepThermal(prev, -steps);
    if (next !== prev) {
      rig.thermal[zone] = next;
      changed = true;
    }
  }
  return changed;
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
  readonly thermalZone: ThermalZone;
  readonly thermalState: ThermalState;
  readonly cascadeDisabled: boolean;
  readonly armorTier: "none" | "subdermal" | "skin" | "frame";
  readonly itemCount: number;
  readonly hazardCount: number;
  readonly spawned: boolean;
}

/** 给前端三图层解剖图（解剖替换 / 局部热力 / 部位护甲）与顶部遥测栏使用的结构化摘要 */
export function rigTelemetrySummary(rig: BodyRig, models?: ReadonlyMap<string, ModelLookup>) {
  const power = computePowerStats(rig);
  const cascade = deriveCascadeDisabledNodes(rig);
  const hazards = deriveRigHazards(rig, models);
  const activeProfile =
    rig.profiles.find((p) => p.id === rig.activeProfileId) ?? rig.profiles[0] ?? null;

  const nodeSummaries: NodeLayerSummary[] = Object.values(rig.nodes).map((node) => {
    const nodeItems = Object.values(rig.items).filter((i) => i.nodeId === node.id);
    let armorTier: NodeLayerSummary["armorTier"] = "none";
    for (const item of nodeItems) {
      if (item.integrity === "destroyed" || item.integrity === "disabled") continue;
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
      thermalZone: node.thermalZone,
      thermalState: rig.thermal[node.thermalZone],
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
    focusMode: activeProfile?.focusMode ?? "physical",
    activeProfileName: activeProfile?.name ?? "常规运行",
    power,
    thermal: rig.thermal,
    coolantCharges: rig.coolantCharges,
    hazards,
    nodes: nodeSummaries,
  };
}
