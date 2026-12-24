import {
  type BodyRig,
  CHASSIS_TYPE_LABELS,
  CYBERWARE_GRADE_LABELS,
  FOCUS_MODE_LABELS,
  INTEGRITY_STATE_LABELS,
  NETWORK_MODE_LABELS,
  PROVENANCE_LABELS,
  THERMAL_STATE_LABELS,
  THERMAL_ZONE_LABELS,
  THERMAL_ZONES,
} from "./anatomy/schema";
import { archetypeOf } from "./catalog/archetypes";
import {
  computePowerStats,
  deriveCascadeDisabledNodes,
  deriveRigHazards,
  isItemEffective,
  type ModelLookup,
} from "./telemetry";

export interface BriefingOptions {
  readonly models: ReadonlyMap<string, ModelLookup>;
  readonly humanityStageLabel?: string | undefined;
  readonly now?: number | undefined;
}

function shortAbility(text: string | undefined, max = 72): string {
  const clean = (text ?? "").trim().replace(/。$/, "");
  if (!clean) return "";
  if (clean.length <= max) return clean;
  const first = clean.split("。")[0]?.trim() ?? "";
  return first && first.length <= max ? first : `${clean.slice(0, max - 1)}…`;
}

/**
 * 编译面向 planner / narrate / extract 与前端 AI 视野透视窗的《躯体工况简报》。
 * 保证玩家与开发者在终端看到的即 AI 裁判所见的唯一事实投影。
 */
export function compileBodyBriefing(rig: BodyRig, options: BriefingOptions): string {
  const { models, humanityStageLabel, now } = options;
  const power = computePowerStats(rig);
  const cascade = deriveCascadeDisabledNodes(rig);
  const hazards = deriveRigHazards(rig, models);
  const activeProfile = rig.profiles.find((p) => p.id === rig.activeProfileId) ?? rig.profiles[0];

  const lines: string[] = [];

  // 1. 躯体概览
  lines.push(
    `[躯体概览] ${CHASSIS_TYPE_LABELS[rig.chassisType]} | 模式：${activeProfile?.name ?? "常规运行"}（${FOCUS_MODE_LABELS[activeProfile?.focusMode ?? "physical"]}）| 供电：${power.onlineDraw}/${power.maxPower}${power.offlineCount > 0 ? `（${power.offlineCount} 件休眠）` : ""} | 联网：${NETWORK_MODE_LABELS[rig.networkMode]}${rig.coolantCharges > 0 ? ` | 冷却液：${rig.coolantCharges} 次` : ""}`,
  );

  // 2. 有效能力（显式左右侧、来源与规格）
  const effectiveLines: string[] = [];
  const overtParts: string[] = [];
  let hasPainBlock = false;

  for (const item of Object.values(rig.items)) {
    const model = models.get(item.modelId);
    const arch = archetypeOf(item.archetypeId);
    const node = rig.nodes[item.nodeId];
    const nodeLabel = node?.label ?? item.nodeId;
    const name = model?.name ?? arch?.name ?? item.modelId;
    const grade = model?.grade ? CYBERWARE_GRADE_LABELS[model.grade] : null;
    const prov = item.provenance !== "factory" ? PROVENANCE_LABELS[item.provenance] : null;
    const tag = [grade, prov, item.firmware === "corp_locked" ? "公司资产锁" : null]
      .filter(Boolean)
      .join("·");
    const effective = isItemEffective(rig, item, cascade);

    const visibility = model?.visibility ?? arch?.visibility ?? "hidden";
    if (visibility === "overt") {
      overtParts.push(`${nodeLabel}外露「${name}」`);
    }

    if (effective) {
      if (arch?.interferenceGroup === "pain_override") hasPainBlock = true;
      const modsOnNode =
        item.mountId === "arm_frame"
          ? Object.values(rig.items)
              .filter(
                (sub) =>
                  sub.nodeId === item.nodeId &&
                  (sub.mountId === "weapon_mod" || sub.mountId === "forearm_weapon_bay") &&
                  isItemEffective(rig, sub, cascade),
              )
              .map((sub) => models.get(sub.modelId)?.name ?? sub.modelId)
          : [];
      if (item.mountId === "weapon_mod" || item.mountId === "forearm_weapon_bay") {
        // 附着在机械臂上的改件已在臂部行合并展示，避免重复刷屏
        if (
          Object.values(rig.items).some(
            (p) =>
              p.nodeId === item.nodeId &&
              p.mountId === "arm_frame" &&
              isItemEffective(rig, p, cascade),
          )
        ) {
          continue;
        }
      }
      const modSuffix = modsOnNode.length > 0 ? `，已装${modsOnNode.join("、")}` : "";
      const integrityNote = item.integrity === "degraded" ? "（轻损，发热偏高）" : "";
      const ability = shortAbility(model?.ability ?? arch?.summary);
      effectiveLines.push(
        `- ${nodeLabel}（${name}${tag ? `·${tag}` : ""}${modSuffix}）${integrityNote}：${ability}`,
      );
    } else {
      const reason =
        item.integrity === "disabled" || item.integrity === "destroyed"
          ? INTEGRITY_STATE_LABELS[item.integrity]
          : cascade.has(item.nodeId)
            ? "上级干线瘫痪"
            : !item.online
              ? "供电休眠(offline)"
              : "热保护降频";
      effectiveLines.push(`- ${nodeLabel}（${name}）：[不可用·${reason}]`);
    }
  }

  // 提示单侧肉眼保底抗 EMP
  const leftEye = rig.nodes.left_eye;
  const rightEye = rig.nodes.right_eye;
  if (
    leftEye &&
    rightEye &&
    (leftEye.tissueState === "organic") !== (rightEye.tissueState === "organic")
  ) {
    const organicSide = leftEye.tissueState === "organic" ? "左眼" : "右眼";
    effectiveLines.push(`- ${organicSide}保持原生肉眼（强 EMP 环境下保底视觉不致盲）`);
  }

  if (effectiveLines.length > 0) {
    lines.push("[有效能力（显式左右侧）]", ...effectiveLines);
  } else {
    lines.push("[有效能力] 纯原生肉身，未安装植入体。");
  }

  // 3. 社会可见度与物理断网影响
  const visibilityNotes: string[] = [];
  if (rig.chassisType === "fbc_heavy" || rig.chassisType === "fbc_industrial") {
    visibilityNotes.push(
      "全金属重装全身机架：自重极大（易踩裂普通楼板/难入常规载具），无法通过常规安检",
    );
  } else if (overtParts.length > 0) {
    visibilityNotes.push(`${overtParts.slice(0, 4).join("、")}，高档场所与公司安检极易重点盘查`);
  }
  if (rig.networkMode === "air_gapped") {
    visibilityNotes.push(
      "当前物理断网（air_gapped）：免疫远程黑客入侵，但无法使用智能武器网络联动与小队视野共享",
    );
  }
  if (visibilityNotes.length > 0) {
    lines.push(`[社会可见度与联网] ${visibilityNotes.join("；")}`);
  }

  // 4. 活跃风险与强制底线
  const riskLines: string[] = [];
  for (const h of hazards) {
    if (h.kind === "heat" || h.kind === "condition") continue;
    const prefix = h.severity === "critical" ? "[强制代价]" : "[风险提示]";
    riskLines.push(`- ${prefix} ${h.title}：${h.rulingHint ?? h.detail}`);
  }
  if (riskLines.length > 0) {
    lines.push("[活跃风险与强制底线]", ...riskLines);
  }

  // 5. 热区警告
  const hotZones = THERMAL_ZONES.filter((z) => rig.thermal[z] !== "normal").map(
    (z) => `${THERMAL_ZONE_LABELS[z]}[${THERMAL_STATE_LABELS[rig.thermal[z]]}]`,
  );
  if (hotZones.length > 0) {
    lines.push(`[热区警告] ${hotZones.join("；")}`);
  }

  // 6. 医疗状态（节点术后愈合）
  const healingLines = rig.conditions
    .filter((c) => c.kind === "healing")
    .map((c) => {
      if (now !== undefined && c.expiresAt !== undefined && c.expiresAt > now) {
        const daysLeft = Math.max(1, Math.ceil((c.expiresAt - now) / 1440));
        return `${c.label}（剩余约 ${daysLeft} 天），剧烈发力易致接口缝线崩裂出血`;
      }
      return c.label;
    });
  if (healingLines.length > 0) {
    lines.push(`[医疗状态] ${healingLines.join("；")}`);
  }

  // 7. 感官叙事滤镜
  const filters: string[] = [];
  if (hasPainBlock) {
    filters.push("开启痛觉阻断：受创时以冷静失真的生理读数描写，淡化肉体剧痛但可能忽视致命失血");
  }
  if (rig.chassisType === "fbc_heavy") {
    filters.push("军用重装全身壳剥离了日常触温觉，环境反馈以机械传感器读数呈现");
  }
  if (humanityStageLabel && humanityStageLabel !== "稳定") {
    filters.push(`当前神经精神处于[${humanityStageLabel}]态，感官易现抽离或轻微失真`);
  }
  if (filters.length > 0) {
    lines.push(`[感官叙事滤镜] ${filters.join("；")}`);
  }

  return lines.join("\n");
}
