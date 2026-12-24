import type { BodyNode, BodyRig, ChassisType, MountPoint } from "./schema";

function mount(
  id: string,
  label: string,
  kind: MountPoint["kind"],
  capacity: number,
  operation: MountPoint["operation"],
): MountPoint {
  return { id, label, kind, capacity, operation, installedItemIds: [] };
}

function mountsOf(list: readonly MountPoint[]): Record<string, MountPoint> {
  return Object.fromEntries(list.map((m) => [m.id, m]));
}

/** 生成标准 11 节点人类解剖树（head_brain 居根，双侧全部独立实体装配） */
export function createHumanNodes(): Record<string, BodyNode> {
  const nodes: readonly BodyNode[] = [
    {
      id: "head_brain",
      label: "大脑 / 神经中枢",
      tissueState: "organic",
      integrity: "intact",
      thermalZone: "core",
      mounts: mountsOf([
        mount("neural_hub", "颅内神经总线舱", "bay", 4, "surgical"),
        mount("chip_slots", "脑机芯片快拆插槽", "bay", 3, "modular"),
        mount("aux", "微创附着位", "aux", 1, "surgical"),
      ]),
    },
    {
      id: "left_eye",
      label: "左眼",
      parentNodeId: "head_brain",
      tissueState: "organic",
      integrity: "intact",
      thermalZone: "core",
      mounts: mountsOf([
        mount("eyeball", "左眼球位", "exclusive", 1, "surgical"),
        mount("aux", "微创附着位", "aux", 0.5, "surgical"),
      ]),
    },
    {
      id: "right_eye",
      label: "右眼",
      parentNodeId: "head_brain",
      tissueState: "organic",
      integrity: "intact",
      thermalZone: "core",
      mounts: mountsOf([
        mount("eyeball", "右眼球位", "exclusive", 1, "surgical"),
        mount("aux", "微创附着位", "aux", 0.5, "surgical"),
      ]),
    },
    {
      id: "face_sense",
      label: "耳颌面容",
      parentNodeId: "head_brain",
      tissueState: "organic",
      integrity: "intact",
      thermalZone: "core",
      mounts: mountsOf([
        mount("ears", "耳部听觉位", "exclusive", 1, "surgical"),
        mount("jaw_voice", "下颌/声带位", "bay", 2, "surgical"),
        mount("nasal", "鼻腔嗅觉位", "exclusive", 1, "surgical"),
        mount("aux", "微创附着位", "aux", 1, "surgical"),
      ]),
    },
    {
      id: "spine",
      label: "脊柱与中枢干线",
      parentNodeId: "head_brain",
      tissueState: "organic",
      integrity: "intact",
      thermalZone: "core",
      mounts: mountsOf([
        mount("spine_core", "脊柱主驱干线", "exclusive", 1, "surgical"),
        mount("back_frame", "背部外挂支架位", "exclusive", 1, "surgical"),
        mount("aux", "微创附着位", "aux", 1, "surgical"),
      ]),
    },
    {
      id: "torso",
      label: "躯干脏器与骨骼外壳",
      parentNodeId: "spine",
      tissueState: "organic",
      integrity: "intact",
      thermalZone: "core",
      mounts: mountsOf([
        mount("skeleton", "躯干骨骼强化层", "layer", 1, "surgical"),
        mount("organs_bay", "胸腹脏器模块舱", "bay", 4, "surgical"),
        mount("rib_frame", "肋骨防爆架", "exclusive", 1, "surgical"),
        mount("subdermal", "皮下防护层", "bay", 2, "surgical"),
        mount("skin", "表皮覆层", "layer", 1, "surgical"),
        mount("aux", "微创附着位", "aux", 2, "surgical"),
      ]),
    },
    {
      id: "left_arm",
      label: "左上肢",
      parentNodeId: "torso",
      tissueState: "organic",
      integrity: "intact",
      thermalZone: "arm_l",
      mounts: mountsOf([
        mount("shoulder_anchor", "左肩承力锚点", "layer", 1, "surgical"),
        mount("arm_frame", "左臂主架", "exclusive", 1, "surgical"),
        mount("palm_interface", "左手掌接口舱", "bay", 2, "surgical"),
        mount("subdermal", "左臂皮下层", "layer", 1, "surgical"),
        mount("skin", "左臂表皮层", "layer", 1, "surgical"),
        mount("aux", "微创附着位", "aux", 1, "surgical"),
      ]),
    },
    {
      id: "right_arm",
      label: "右上肢",
      parentNodeId: "torso",
      tissueState: "organic",
      integrity: "intact",
      thermalZone: "arm_r",
      mounts: mountsOf([
        mount("shoulder_anchor", "右肩承力锚点", "layer", 1, "surgical"),
        mount("arm_frame", "右臂主架", "exclusive", 1, "surgical"),
        mount("palm_interface", "右手掌接口舱", "bay", 2, "surgical"),
        mount("subdermal", "右臂皮下层", "layer", 1, "surgical"),
        mount("skin", "右臂表皮层", "layer", 1, "surgical"),
        mount("aux", "微创附着位", "aux", 1, "surgical"),
      ]),
    },
    {
      id: "pelvis",
      label: "骨盆枢纽",
      parentNodeId: "spine",
      tissueState: "organic",
      integrity: "intact",
      thermalZone: "core",
      mounts: mountsOf([
        mount("pelvic_skeleton", "骨盆承力锚点", "layer", 1, "surgical"),
        mount("intimate_front", "盆底改造舱", "bay", 2, "surgical"),
        mount("tailbone_anchor", "尾椎锚点", "exclusive", 1, "surgical"),
        mount("subdermal", "骨盆皮下层", "layer", 1, "surgical"),
        mount("skin", "骨盆表皮层", "layer", 1, "surgical"),
        mount("aux", "微创附着位", "aux", 1, "surgical"),
      ]),
    },
    {
      id: "left_leg",
      label: "左下肢",
      parentNodeId: "pelvis",
      tissueState: "organic",
      integrity: "intact",
      thermalZone: "leg_l",
      mounts: mountsOf([
        mount("leg_frame", "左腿主架", "exclusive", 1, "surgical"),
        mount("foot_sole", "左足底改造舱", "bay", 1.5, "surgical"),
        mount("subdermal", "左腿皮下层", "layer", 1, "surgical"),
        mount("skin", "左腿表皮层", "layer", 1, "surgical"),
        mount("aux", "微创附着位", "aux", 1, "surgical"),
      ]),
    },
    {
      id: "right_leg",
      label: "右下肢",
      parentNodeId: "pelvis",
      tissueState: "organic",
      integrity: "intact",
      thermalZone: "leg_r",
      mounts: mountsOf([
        mount("leg_frame", "右腿主架", "exclusive", 1, "surgical"),
        mount("foot_sole", "右足底改造舱", "bay", 1.5, "surgical"),
        mount("subdermal", "右腿皮下层", "layer", 1, "surgical"),
        mount("skin", "右腿表皮层", "layer", 1, "surgical"),
        mount("aux", "微创附着位", "aux", 1, "surgical"),
      ]),
    },
  ];
  return Object.fromEntries(nodes.map((n) => [n.id, n]));
}

/** 创建默认空白人类 BodyRig */
export function createHumanBodyRig(): BodyRig {
  return {
    chassisType: "human",
    networkMode: "connected",
    maxPower: 6,
    activeProfileId: "default",
    profiles: [
      { id: "default", name: "常规运行", focusMode: "physical", enabledItemIds: [] },
      { id: "netrun", name: "潜网模式", focusMode: "netrunning", enabledItemIds: [] },
    ],
    nodes: createHumanNodes(),
    items: {},
    thermal: {
      core: "normal",
      arm_l: "normal",
      arm_r: "normal",
      leg_l: "normal",
      leg_r: "normal",
      extra: "normal",
    },
    conditions: [],
    coolantCharges: 0,
  };
}

/** 生成 FBC 全身机架的脖子以下新节点蓝图（head_brain 生物舱稳坐树根不动） */
export function createFbcSubtreeNodes(
  chassisType: Exclude<ChassisType, "human">,
): Record<string, BodyNode> {
  const base = createHumanNodes();
  const isHeavy = chassisType === "fbc_heavy" || chassisType === "fbc_industrial";
  const out: Record<string, BodyNode> = {};
  for (const [id, node] of Object.entries(base)) {
    if (id === "head_brain") continue;
    const isLimb =
      id === "left_arm" || id === "right_arm" || id === "left_leg" || id === "right_leg";
    const nextMounts: Record<string, MountPoint> = {};
    for (const [mId, m] of Object.entries(node.mounts)) {
      nextMounts[mId] = {
        ...m,
        // FBC 机架下大部分腔室与接口转为模块化快拆，且躯干模块舱扩容
        operation: mId === "spine_core" ? "surgical" : "modular",
        capacity: id === "torso" && mId === "organs_bay" ? (isHeavy ? 6 : 5) : m.capacity,
      };
    }
    if (id === "torso") {
      nextMounts.chassis_frame = mount(
        "chassis_frame",
        "全机械机架底盘",
        "exclusive",
        1,
        "surgical",
      );
    }
    if (id === "left_arm" || id === "right_arm") {
      nextMounts.forearm_weapon_bay = mount(
        "forearm_weapon_bay",
        "前臂内置武器舱",
        "bay",
        2,
        "modular",
      );
      nextMounts.weapon_mod = mount("weapon_mod", "臂武元素/功能改件口", "bay", 1, "modular");
    }
    if (id === "left_leg" || id === "right_leg") {
      nextMounts.calf_holster_bay = mount("calf_holster_bay", "小腿内置暗格", "bay", 1, "modular");
      nextMounts.sole_mod = mount("sole_mod", "足底快拆接驳口", "bay", 1, "modular");
    }
    out[id] = {
      ...node,
      tissueState: "fbc",
      hasOsseointegrationBase: isLimb ? true : undefined,
      mounts: nextMounts,
    };
  }
  return out;
}

export function basePowerForChassis(chassisType: ChassisType): number {
  return chassisType === "human" ? 6 : 12;
}
