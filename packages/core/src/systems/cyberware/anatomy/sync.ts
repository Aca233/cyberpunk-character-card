import { archetypeOf } from "../catalog";
import type { ArmSide, CyberwareDef, CyberwareState } from "../schema";
import { cyberwareCategoryOf, cyberwareExclusiveGroup } from "../schema";
import { createHumanBodyRig } from "./blueprint";
import { clampCoolant, convertRigToFbc, installOnRig } from "./engine";
import type { BodyRig, ChassisType, CyberwareGrade, InstalledItem } from "./schema";

/** 从工业规格或旧稀有度推导工业规格标签（民用/商用/军用） */
export function resolveCyberwareGrade(
  def: Pick<CyberwareDef, "rarity" | "iconic" | "grade">,
): CyberwareGrade {
  if (def.grade) return def.grade;
  if (def.iconic || def.rarity === "legendary" || def.rarity === "epic") return "military";
  if (def.rarity === "rare" || def.rarity === "uncommon") return "commercial";
  return "civilian";
}

/** 为任意 CyberwareDef 解析对应的规则层原型 ID（优先读显式 archetypeId，否则按特征精准归类） */
export function resolveArchetypeId(def: CyberwareDef): string {
  if (def.archetypeId && archetypeOf(def.archetypeId)) return def.archetypeId;
  const id = def.id;
  const group = cyberwareExclusiveGroup(def);
  const cat = cyberwareCategoryOf(def);

  if (group === "fullBorg") {
    if (id.includes("dragoon")) return "fbc_heavy_chassis";
    if (id.includes("industrial")) return "fbc_industrial_chassis";
    return "fbc_gemini_chassis";
  }
  if (id === "chrome-compressor" || group === "capacityCore") return "neural_buffer_bridge";
  if (group === "cyberdeck") {
    return def.rarity === "legendary" || def.iconic ? "cyberdeck_military" : "cyberdeck_core";
  }
  if (group === "spineDrive") {
    return id.includes("berserk") ? "berserk_spine" : "sandevistan_spine";
  }
  if (id === "shoulder-anchor-brace") return "shoulder_anchor_brace";
  if (id === "pelvic-skeleton-anchor") return "pelvic_skeleton_anchor";
  if (id === "back-extra-arms-rig") return "back_extra_arms_rig";
  if (id === "tailbone-mechanical-tail") return "tailbone_appendage";
  if (id === "thermal-arm-mod" || id === "emp-arm-mod" || id === "toxin-arm-mod") {
    return "arm_weapon_element_mod";
  }
  if (id === "behavioral-faceplate") return "mimic_faceplate";
  if (id === "maelstrom-multi-optic") {
    return "multi_optic_faceplate";
  }
  if (def.behaviorChip) return "behavior_chip_socket";
  if (id.includes("braindance") || id === "bd-pleasure-overlay") return "bd_recorder_chip";
  if (
    id.includes("translator") ||
    id.includes("mood-stabilizer") ||
    id.includes("doll-sensory-tuner")
  ) {
    return "neural_translator_chip";
  }
  if (def.defenses?.includes("ice")) return "self_ice_firewall";
  if (group === "optics") {
    return def.rarity === "epic" || def.rarity === "legendary" || def.iconic
      ? "cybereye_tactical"
      : "cybereye_basic";
  }
  if (id.includes("audio")) return "audio_suite";
  if (id.includes("voice") || id.includes("vocal") || id.includes("jaw-stash"))
    return "voice_jaw_mod";
  if (id.includes("olfactory")) return "nasal_filter";
  if (group === "exoskeletonFrame") return "back_exoskeleton_frame";
  if (
    id === "titanium-bones" ||
    id === "dense-marrow" ||
    id === "epimorphic-skeleton" ||
    id === "universal-booster"
  ) {
    return "torso_skeleton_reinforce";
  }
  if (id === "shock-disperser-ribs") return "rib_blast_frame";
  if (id === "subdermal-power-cell") return "organ_power_cell";
  if (id === "newton-module") return "organ_coolant_valve";
  if (group === "painOverride") return "organ_pain_override";
  if (id === "smuggler-cavity") return "smuggler_cavity";
  if (group === "skinStealth") return "skin_stealth_weave";
  if (group === "skinArmor") {
    return id === "chrome-plating-skin" ? "skin_armor_chrome" : "subdermal_armor";
  }
  if (def.defenses?.includes("thermal") || def.defenses?.includes("surge")) {
    return "subdermal_shielding";
  }
  if (group === "armMount") {
    if (
      id.includes("prosthetic") ||
      id.includes("tech-utility") ||
      id.includes("med-arm") ||
      id.includes("utility")
    ) {
      return "cyberarm_light";
    }
    return "cyberarm_heavy";
  }
  if (group === "legDrive") {
    return id.includes("anchor") || id.includes("hydraulic")
      ? "cyberleg_anchor"
      : "cyberleg_mobility";
  }
  if (group === "footTread") return "foot_sole_mod";
  if (id.includes("holster-calf")) return "calf_holster_module";
  if (group === "intimateCore") return "intimate_rebuild";
  if (cat === "lifestyle") return "cosmetic_aux";
  if (def.slot === "hands") return "palm_interface_mod";
  if (def.slot === "circulatory") return "organ_circulatory";
  if (def.slot === "nervous") return "neural_reflex_mod";
  if (def.slot === "frontalCortex") return "neural_coprocessor";
  if (def.slot === "skeleton") return "torso_skeleton_reinforce";
  if (def.slot === "integumentary") return def.armor ? "subdermal_armor" : "cosmetic_aux";
  if (def.slot === "eyes") return "neural_coprocessor";
  return "cosmetic_aux";
}

/** 解析义体实际允许挂载的节点列表（优先读自定义 allowedNodes，否则按原型定义） */
export function resolveAllowedNodes(def: CyberwareDef): readonly string[] {
  if (def.allowedNodes && def.allowedNodes.length > 0) return def.allowedNodes;
  const arch = archetypeOf(resolveArchetypeId(def));
  return arch?.allowedNodes ?? ["torso"];
}

/** 解析义体实际挂点槽位 ID（优先读自定义 mountId，否则按原型定义） */
export function resolveMountId(def: CyberwareDef): string {
  if (def.mountId) return def.mountId;
  const arch = archetypeOf(resolveArchetypeId(def));
  return arch?.mountId ?? "aux";
}

/** 确定某型号在无显式指定时的默认目标解剖节点列表（单侧 / 双侧） */
export function resolveDefaultNodes(def: CyberwareDef, armSide?: ArmSide): readonly string[] {
  if (def.defaultNodes && def.defaultNodes.length > 0) return def.defaultNodes;
  const allowed = resolveAllowedNodes(def);
  const first = allowed[0];
  if (
    (first === "left_arm" || first === "right_arm") &&
    allowed.includes("left_arm") &&
    allowed.includes("right_arm")
  ) {
    const side = armSide ?? def.defaultArmSide ?? "both";
    if (side === "left") return ["left_arm"];
    if (side === "right") return ["right_arm"];
    return ["left_arm", "right_arm"];
  }
  if (
    (first === "left_eye" || first === "right_eye") &&
    allowed.includes("left_eye") &&
    allowed.includes("right_eye")
  ) {
    return ["left_eye", "right_eye"];
  }
  if (
    (first === "left_leg" || first === "right_leg") &&
    allowed.includes("left_leg") &&
    allowed.includes("right_leg")
  ) {
    return ["left_leg", "right_leg"];
  }
  if (first === "*") return ["torso"];
  return [first ?? "torso"];
}

/** 换壳 → 生长副臂/机械尾 → 安装派生接口的主件 → 其余组件。 */
export function cyberwareInstallRank(def: CyberwareDef | undefined): number {
  if (!def) return 4;
  const arch = archetypeOf(resolveArchetypeId(def));
  if (arch?.fbcChassis) return 0;
  if (arch?.spawnsNodes?.length) return 1;
  if (arch?.spawnsMounts?.length) return 2;
  return 3;
}

/** 明确挂点优先；只有没有任何实例记录的型号才使用目录默认侧。 */
export function expandMountedModels(
  ids: readonly string[],
  mounts?: readonly {
    readonly id: string;
    readonly nodeId: string;
    readonly mountId?: string | undefined;
  }[],
) {
  return ids.flatMap<{
    readonly id: string;
    readonly nodeId?: string | undefined;
    readonly mountId?: string | undefined;
  }>((id) => {
    const exact = mounts?.filter((entry) => entry.id === id);
    return exact?.length ? exact : [{ id }];
  });
}

/** 将一批已装义体（如开局预设、NPC 列表）编译为完整挂点制 BodyRig */
export function buildRigFromInstalled(
  installed: readonly {
    readonly id: string;
    readonly armSide?: ArmSide | undefined;
    readonly nodeId?: string | undefined;
    readonly mountId?: string | undefined;
    readonly installedAt?: number | undefined;
    readonly broken?: boolean | undefined;
  }[],
  catalog: ReadonlyMap<string, CyberwareDef>,
): BodyRig {
  const rig = createHumanBodyRig();

  // 先处理 FBC 机架换壳，确保后续组件按 FBC 节点挂入
  const fbcEntry = installed.find((entry) => {
    const def = catalog.get(entry.id);
    if (!def) return false;
    const arch = archetypeOf(resolveArchetypeId(def));
    return Boolean(arch?.fbcChassis);
  });
  if (fbcEntry) {
    const def = catalog.get(fbcEntry.id);
    const arch = def ? archetypeOf(resolveArchetypeId(def)) : undefined;
    if (arch?.fbcChassis && arch.fbcChassis !== "human") {
      convertRigToFbc(rig, arch.fbcChassis as Exclude<ChassisType, "human">, new Set(), 0);
      rig.conditions = [];
    }
  }

  // 先装主架（确保派生挂点先就位，再装子挂点改件）
  const ordered = [...installed].sort(
    (a, b) => cyberwareInstallRank(catalog.get(a.id)) - cyberwareInstallRank(catalog.get(b.id)),
  );

  for (const entry of ordered) {
    const def = catalog.get(entry.id);
    if (!def) continue;
    const archId = resolveArchetypeId(def);
    const arch = archetypeOf(archId);
    if (!arch) continue;
    if (arch.fbcChassis) {
      // 在躯干专属 chassis_frame 记录 FBC 型号实例本身，不抢占 spine_core（保留给斯安威斯坦/狂暴）
      const torso = rig.nodes.torso;
      const mount = torso?.mounts.chassis_frame;
      if (torso && mount && mount.installedItemIds.length === 0) {
        const instId = `inst:${def.id}:1`;
        rig.items[instId] = {
          instanceId: instId,
          modelId: def.id,
          archetypeId: archId,
          nodeId: "torso",
          mountId: "chassis_frame",
          provenance: "factory",
          firmware: "stock",
          volumeCost: 1,
          integrity: entry.broken ? "disabled" : "intact",
          installedAt: entry.installedAt ?? 0,
          defects: [],
        };
        mount.installedItemIds.push(instId);
        rig.coolantCharges = Math.min(
          6,
          rig.coolantCharges + (archetypeOf(archId)?.coolantBonus ?? 0),
        );
      }
      continue;
    }

    const nodes = entry.nodeId ? [entry.nodeId] : resolveDefaultNodes(def, entry.armSide);
    const preferredMount = entry.mountId ?? resolveMountId(def);
    const allowedNodes = def.allowedNodes;
    for (const nodeId of nodes) {
      const node = rig.nodes[nodeId];
      if (!node) continue;
      const mountId = preferredMount;
      const res = installOnRig(
        rig,
        {
          modelId: def.id,
          archetypeId: archId,
          nodeId,
          mountId,
          ...(allowedNodes?.length ? { allowedNodes } : {}),
          volumeCost: def.volumeCost,
        },
        0,
      );
      if (res.ok && entry.broken) {
        const item = rig.items[res.instanceId];
        if (item) {
          item.integrity = "disabled";
        }
      }
    }
  }

  clampCoolant(rig);
  return rig;
}

/** 获取或按当前已装义体惰性初始化 BodyRig（保证唯一事实源随时就绪） */
export function ensureBodyRig(
  state: Pick<CyberwareState, "installed" | "rig">,
  catalog: ReadonlyMap<string, CyberwareDef>,
): BodyRig {
  if (state.rig) return state.rig;
  return buildRigFromInstalled(state.installed, catalog);
}

/** 从 BodyRig 单向同步回 CyberwareState.installed 列表，确保下游 hacking/health/inventory 始终与挂点树一致 */
export function projectInstalledFromRig(
  rig: BodyRig,
  catalog: ReadonlyMap<string, CyberwareDef>,
): CyberwareState["installed"] {
  const byModel = new Map<string, InstalledItem[]>();
  for (const item of Object.values(rig.items)) {
    const list = byModel.get(item.modelId) ?? [];
    list.push(item);
    byModel.set(item.modelId, list);
  }
  const out: CyberwareState["installed"] = [];
  for (const [modelId, instances] of byModel) {
    const def = catalog.get(modelId);
    const first = instances[0];
    if (!first) continue;
    const slot = def?.slot ?? "integumentary";
    const hasLeft = instances.some((i) => i.nodeId === "left_arm");
    const hasRight = instances.some((i) => i.nodeId === "right_arm");
    const armSide: ArmSide | undefined =
      slot === "arms"
        ? hasLeft && hasRight
          ? "both"
          : hasLeft
            ? "left"
            : hasRight
              ? "right"
              : undefined
        : undefined;
    const allBroken = instances.every(
      (i) => i.integrity === "disabled" || i.integrity === "destroyed",
    );
    out.push({
      id: modelId,
      slot,
      ...(armSide ? { armSide } : {}),
      installedAt: first.installedAt,
      ...(allBroken ? { broken: true } : {}),
    });
  }
  return out;
}
