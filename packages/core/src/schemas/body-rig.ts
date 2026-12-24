import { z } from "zod";

/** 节点组织五态 */
export const TISSUE_STATES = ["organic", "augmented", "replaced", "fbc", "amputated"] as const;
export const TissueStateSchema = z.enum(TISSUE_STATES);
export type TissueState = z.infer<typeof TissueStateSchema>;

export const TISSUE_STATE_LABELS: Readonly<Record<TissueState, string>> = {
  organic: "原生血肉",
  augmented: "血肉增强",
  replaced: "机械替换",
  fbc: "全义体机架",
  amputated: "截肢缺损",
};

/** 部件与部位完好度四态 */
export const INTEGRITY_STATES = ["intact", "degraded", "disabled", "destroyed"] as const;
export const IntegrityStateSchema = z.enum(INTEGRITY_STATES);
export type IntegrityState = z.infer<typeof IntegrityStateSchema>;

export const INTEGRITY_STATE_LABELS: Readonly<Record<IntegrityState, string>> = {
  intact: "完好",
  degraded: "轻损",
  disabled: "重损瘫痪",
  destroyed: "报废",
};

/** 挂点空间类型 */
export const MOUNT_KINDS = ["exclusive", "layer", "bay", "aux"] as const;
export const MountKindSchema = z.enum(MOUNT_KINDS);
export type MountKind = z.infer<typeof MountKindSchema>;

export const MOUNT_KIND_LABELS: Readonly<Record<MountKind, string>> = {
  exclusive: "独占整换",
  layer: "解剖分层",
  bay: "容积舱室",
  aux: "微创附着",
};

/** 挂点操作方式 */
export const MOUNT_OPERATIONS = ["surgical", "modular"] as const;
export const MountOperationSchema = z.enum(MOUNT_OPERATIONS);
export type MountOperation = z.infer<typeof MountOperationSchema>;

export const MOUNT_OPERATION_LABELS: Readonly<Record<MountOperation, string>> = {
  surgical: "外科手术",
  modular: "机械快拆",
};

/** 局部热区（6 个独立分区） */
export const THERMAL_ZONES = ["core", "arm_l", "arm_r", "leg_l", "leg_r", "extra"] as const;
export const ThermalZoneSchema = z.enum(THERMAL_ZONES);
export type ThermalZone = z.infer<typeof ThermalZoneSchema>;

export const THERMAL_ZONE_LABELS: Readonly<Record<ThermalZone, string>> = {
  core: "核心躯干",
  arm_l: "左臂",
  arm_r: "右臂",
  leg_l: "左腿",
  leg_r: "右腿",
  extra: "外挂附肢",
};

/** 热区四档温度状态 */
export const THERMAL_STATES = ["normal", "warm", "overheated", "throttled"] as const;
export const ThermalStateSchema = z.enum(THERMAL_STATES);
export type ThermalState = z.infer<typeof ThermalStateSchema>;

export const THERMAL_STATE_LABELS: Readonly<Record<ThermalState, string>> = {
  normal: "正常",
  warm: "升温",
  overheated: "过热",
  throttled: "热保护降频",
};

/** 躯体机架形态 */
export const CHASSIS_TYPES = [
  "human",
  "fbc_gemini",
  "fbc_industrial",
  "fbc_heavy",
  "fbc_exotic",
] as const;
export const ChassisTypeSchema = z.enum(CHASSIS_TYPES);
export type ChassisType = z.infer<typeof ChassisTypeSchema>;

export const CHASSIS_TYPE_LABELS: Readonly<Record<ChassisType, string>> = {
  human: "原生肉身",
  fbc_gemini: "双子星拟人机架（FBC）",
  fbc_industrial: "工业工程机架（FBC）",
  fbc_heavy: "军用重装机架（FBC）",
  fbc_exotic: "非人异形机架（FBC）",
};

/** 联网状态：联网 / 物理断网 */
export const NETWORK_MODES = ["connected", "air_gapped"] as const;
export const NetworkModeSchema = z.enum(NETWORK_MODES);
export type NetworkMode = z.infer<typeof NetworkModeSchema>;

export const NETWORK_MODE_LABELS: Readonly<Record<NetworkMode, string>> = {
  connected: "常规联网",
  air_gapped: "物理断网",
};

/** 中枢主导模式 */
export const FOCUS_MODES = ["physical", "netrunning"] as const;
export const FocusModeSchema = z.enum(FOCUS_MODES);
export type FocusMode = z.infer<typeof FocusModeSchema>;

export const FOCUS_MODE_LABELS: Readonly<Record<FocusMode, string>> = {
  physical: "现实躯体主导",
  netrunning: "潜网脑机主导",
};

/** 工业规格（替代网游稀有度） */
export const CYBERWARE_GRADES = ["civilian", "commercial", "military"] as const;
export const CyberwareGradeSchema = z.enum(CYBERWARE_GRADES);
export type CyberwareGrade = z.infer<typeof CyberwareGradeSchema>;

export const CYBERWARE_GRADE_LABELS: Readonly<Record<CyberwareGrade, string>> = {
  civilian: "民用廉价",
  commercial: "商用标准",
  military: "军用特规",
};

/** 实例来源 */
export const PROVENANCES = ["factory", "salvaged", "custom_mod"] as const;
export const ProvenanceSchema = z.enum(PROVENANCES);
export type Provenance = z.infer<typeof ProvenanceSchema>;

export const PROVENANCE_LABELS: Readonly<Record<Provenance, string>> = {
  factory: "原厂件",
  salvaged: "黑市二手拆机",
  custom_mod: "地下魔改",
};

/** 固件状态 */
export const FIRMWARE_STATES = ["stock", "jailbroken", "corp_locked"] as const;
export const FirmwareStateSchema = z.enum(FIRMWARE_STATES);
export type FirmwareState = z.infer<typeof FirmwareStateSchema>;

export const FIRMWARE_STATE_LABELS: Readonly<Record<FirmwareState, string>> = {
  stock: "原厂固件（含遥测）",
  jailbroken: "越狱固件",
  corp_locked: "公司资产锁",
};

/** FBC 换壳三态分流属性 */
export const CARRIER_SCOPES = ["organic_only", "biopod_bound", "modular_transferable"] as const;
export const CarrierScopeSchema = z.enum(CARRIER_SCOPES);
export type CarrierScope = z.infer<typeof CarrierScopeSchema>;

/** 电子战三档抗性 */
export const EW_RESISTANCES = ["passive_immune", "low_elec", "high_elec"] as const;
export const EwResistanceSchema = z.enum(EW_RESISTANCES);
export type EwResistance = z.infer<typeof EwResistanceSchema>;

export const EW_RESISTANCE_LABELS: Readonly<Record<EwResistance, string>> = {
  passive_immune: "无源免疫 EMP/黑入",
  low_elec: "低电控（免疫远程黑入，吃强 EMP）",
  high_elec: "高集成（畏 EMP 与黑入，可物理断网）",
};

/** 三级外科手术档位 + 快拆 */
export const SURGERY_TIERS = ["modular", "outpatient", "major", "transplant"] as const;
export const SurgeryTierSchema = z.enum(SURGERY_TIERS);
export type SurgeryTier = z.infer<typeof SurgeryTierSchema>;

export const SURGERY_TIER_LABELS: Readonly<Record<SurgeryTier, string>> = {
  modular: "机械快拆（免手术）",
  outpatient: "门诊微创（1–2 小时）",
  major: "外科大手术（半天 + 愈合期）",
  transplant: "移植级工程（专业设施 + 神经重映射）",
};

/** 社会可见度 */
export const VISIBILITY_LEVELS = ["hidden", "subtle", "overt"] as const;
export const VisibilityLevelSchema = z.enum(VISIBILITY_LEVELS);
export type VisibilityLevel = z.infer<typeof VisibilityLevelSchema>;

/** 主动爆发主驱类型 */
export const ACTIVE_DRIVE_KINDS = ["sandevistan", "berserk"] as const;
export const ActiveDriveKindSchema = z.enum(ACTIVE_DRIVE_KINDS);
export type ActiveDriveKind = z.infer<typeof ActiveDriveKindSchema>;

export const ACTIVE_DRIVE_LABELS: Readonly<Record<ActiveDriveKind, string>> = {
  sandevistan: "斯安威斯坦",
  berserk: "狂暴",
};

/** 标准 11 解剖节点 */
export const STANDARD_NODE_IDS = [
  "head_brain",
  "left_eye",
  "right_eye",
  "face_sense",
  "spine",
  "torso",
  "left_arm",
  "right_arm",
  "pelvis",
  "left_leg",
  "right_leg",
] as const;
export type StandardNodeId = (typeof STANDARD_NODE_IDS)[number];

/** 可排雷的二手暗伤 */
export const DEFECT_TRIGGERS = [
  "on_overheat",
  "on_heavy_impact",
  "on_deep_net",
  "passive",
] as const;
export const DefectTriggerSchema = z.enum(DEFECT_TRIGGERS);
export type DefectTrigger = z.infer<typeof DefectTriggerSchema>;

export const DEFECT_TRIGGER_LABELS: Readonly<Record<DefectTrigger, string>> = {
  on_overheat: "局部过热时触发",
  on_heavy_impact: "重击/高出力冲击时触发",
  on_deep_net: "深度潜网/高负载骇入时触发",
  passive: "常驻隐患",
};

export const ItemDefectSchema = z.object({
  id: z.string().min(1),
  description: z.string().min(1).max(200),
  trigger: DefectTriggerSchema,
  revealed: z.boolean().default(false),
});
export type ItemDefect = z.infer<typeof ItemDefectSchema>;

/** 挂点定义 */
export const MountPointSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  kind: MountKindSchema,
  capacity: z.number().positive(),
  operation: MountOperationSchema,
  spawnedByItemId: z.string().min(1).optional(),
  installedItemIds: z.array(z.string().min(1)).default([]),
});
export type MountPoint = z.infer<typeof MountPointSchema>;

/** 解剖节点定义（以 head_brain 为唯一根节点） */
export const BodyNodeSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  parentNodeId: z.string().min(1).optional(),
  tissueState: TissueStateSchema,
  integrity: IntegrityStateSchema.default("intact"),
  juryRigged: z.boolean().optional(),
  hasOsseointegrationBase: z.boolean().optional(),
  thermalZone: ThermalZoneSchema,
  spawnedByItemId: z.string().min(1).optional(),
  replacedByItemId: z.string().min(1).optional(),
  mounts: z.record(z.string(), MountPointSchema).default({}),
});
export type BodyNode = z.infer<typeof BodyNodeSchema>;

/** 已安装的义体实例（三层目录的实例层） */
export const InstalledItemSchema = z.object({
  instanceId: z.string().min(1),
  modelId: z.string().min(1),
  archetypeId: z.string().min(1),
  nodeId: z.string().min(1),
  mountId: z.string().min(1),
  provenance: ProvenanceSchema.default("factory"),
  firmware: FirmwareStateSchema.default("stock"),
  volumeCost: z.number().min(0).max(10),
  powerDraw: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
  online: z.boolean().default(true),
  integrity: IntegrityStateSchema.default("intact"),
  juryRigged: z.boolean().optional(),
  installedAt: z.number().int().default(0),
  defects: z.array(ItemDefectSchema).default([]),
});
export type InstalledItem = z.infer<typeof InstalledItemSchema>;

/** 配电与中枢方案 */
export const PowerProfileSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(30),
  focusMode: FocusModeSchema.default("physical"),
  enabledItemIds: z.array(z.string().min(1)).default([]),
});
export type PowerProfile = z.infer<typeof PowerProfileSchema>;

/** 义体域自身工况（与 health / humanity 联动，不重复造轮子） */
export const BODY_CONDITION_KINDS = [
  "healing",
  "rejection",
  "energy_depleted",
  "custom_hazard",
] as const;
export const BodyConditionKindSchema = z.enum(BODY_CONDITION_KINDS);
export type BodyConditionKind = z.infer<typeof BodyConditionKindSchema>;

export const BodyConditionSchema = z.object({
  id: z.string().min(1),
  kind: BodyConditionKindSchema,
  label: z.string().min(1).max(160),
  severity: z.enum(["mild", "moderate", "severe", "critical"]).optional(),
  nodeId: z.string().min(1).optional(),
  sourceItemId: z.string().min(1).optional(),
  resolveBy: z.enum(["auto_date", "repair", "recharge", "remove_item", "treatment"]).optional(),
  expiresAt: z.number().int().optional(),
});
export type BodyCondition = z.infer<typeof BodyConditionSchema>;

/** 挂点制动态解剖树主体（玩家与同伴统一复用） */
export const BodyRigSchema = z.object({
  chassisType: ChassisTypeSchema.default("human"),
  networkMode: NetworkModeSchema.default("connected"),
  maxPower: z.number().int().min(4).max(24).default(6),
  activeProfileId: z.string().min(1).default("default"),
  profiles: z
    .array(PowerProfileSchema)
    .default([{ id: "default", name: "常规运行", focusMode: "physical", enabledItemIds: [] }]),
  nodes: z.record(z.string(), BodyNodeSchema),
  items: z.record(z.string(), InstalledItemSchema).default({}),
  thermal: z
    .object({
      core: ThermalStateSchema.default("normal"),
      arm_l: ThermalStateSchema.default("normal"),
      arm_r: ThermalStateSchema.default("normal"),
      leg_l: ThermalStateSchema.default("normal"),
      leg_r: ThermalStateSchema.default("normal"),
      extra: ThermalStateSchema.default("normal"),
    })
    .default({
      core: "normal",
      arm_l: "normal",
      arm_r: "normal",
      leg_l: "normal",
      leg_r: "normal",
      extra: "normal",
    }),
  conditions: z.array(BodyConditionSchema).default([]),
  coolantCharges: z.number().int().min(0).max(6).default(0),
});
export type BodyRig = z.infer<typeof BodyRigSchema>;

/** LLM 实战结算原子增量补丁（绝不允许覆盖整棵 BodyRig） */
export const BodyPatchSchema = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("damagePart"),
    instanceId: z.string().min(1).optional(),
    modelId: z.string().min(1).optional(),
    nodeId: z.string().min(1).optional(),
    integrity: z.enum(["degraded", "disabled", "destroyed"]),
    reason: z.string().min(1).max(160),
  }),
  z.strictObject({
    op: z.literal("repairPart"),
    instanceId: z.string().min(1).optional(),
    modelId: z.string().min(1).optional(),
    nodeId: z.string().min(1).optional(),
    integrity: z.enum(["intact", "degraded"]).default("intact"),
    reason: z.string().min(1).max(160),
  }),
  z.strictObject({
    op: z.literal("juryRig"),
    instanceId: z.string().min(1).optional(),
    modelId: z.string().min(1).optional(),
    nodeId: z.string().min(1).optional(),
    reason: z.string().min(1).max(160),
  }),
  z.strictObject({
    op: z.literal("addHeat"),
    zone: ThermalZoneSchema,
    steps: z.number().int().min(1).max(3).default(1),
    reason: z.string().min(1).max(160),
  }),
  z.strictObject({
    op: z.literal("coolZone"),
    zone: ThermalZoneSchema,
    useCoolant: z.boolean().optional(),
    reason: z.string().min(1).max(160),
  }),
  z.strictObject({
    op: z.literal("revealDefect"),
    instanceId: z.string().min(1).optional(),
    modelId: z.string().min(1).optional(),
    defectId: z.string().min(1).optional(),
    reason: z.string().min(1).max(160),
  }),
  z.strictObject({
    op: z.literal("setNetworkMode"),
    mode: NetworkModeSchema,
    reason: z.string().min(1).max(160),
  }),
  z.strictObject({
    op: z.literal("setOnline"),
    instanceId: z.string().min(1).optional(),
    modelId: z.string().min(1).optional(),
    online: z.boolean(),
    reason: z.string().min(1).max(160),
  }),
  z.strictObject({
    op: z.literal("addCondition"),
    condition: BodyConditionSchema,
  }),
  z.strictObject({
    op: z.literal("clearCondition"),
    conditionId: z.string().min(1),
    reason: z.string().min(1).max(160),
  }),
  z.strictObject({
    op: z.literal("amputate"),
    nodeId: z.string().min(1),
    reason: z.string().min(1).max(160),
  }),
]);
export type BodyPatch = z.infer<typeof BodyPatchSchema>;
