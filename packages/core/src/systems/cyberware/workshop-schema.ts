import { z } from "zod";
import {
  BodyPatchSchema,
  ChassisTypeSchema,
  FirmwareStateSchema,
  NetworkModeSchema,
  ProvenanceSchema,
  ThermalZoneSchema,
} from "./anatomy/schema";
import { CyberwareTermsSchema } from "./schema";

export const ClinicCommandSchema = z.strictObject({
  type: z.literal("cyberware.clinic"),
  doc: z.string().min(1),
  open: z.boolean().optional(),
  staff: z.array(z.string().min(1)).optional(),
  equipment: z.array(z.string().min(1)).optional(),
  reason: z.string().min(1),
  evidence: z.string().min(1),
  sourceEvent: z.string().min(1).optional(),
});
export const PartCommandSchema = z
  .strictObject({
    type: z.literal("cyberware.part"),
    action: z.enum(["record", "takeStock", "transfer", "condition"]),
    part: z.string().min(1),
    model: z.string().min(1).optional(),
    from: z.string().min(1).optional(),
    holder: z.string().min(1).optional(),
    location: z.string().min(1).optional(),
    condition: z.enum(["intact", "damaged", "scrapped"]).optional(),
    source: z.string().min(1),
    evidence: z.string().min(1),
  })
  .describe(
    "登记实际找到、赠与、转交或检测过的未安装义体实物；必须记录来源与正文证据，不用物品目录生成免费装备。已安装或进行中手术的实物不能直接转交；留置在住所、车辆或某处的实物使用 itemPlace 取回或留置，不直接改归属。",
  );
export const SupplyCommandSchema = z
  .strictObject({
    type: z.literal("cyberware.supply"),
    action: z.enum(["order", "cancel"]),
    id: z.string().min(1),
    doc: z.string().min(1).optional(),
    source: z.string().min(1),
    stock: z.record(z.string(), z.number().int().min(1)).optional(),
    route: z.array(z.string().min(1)).optional(),
    due: z.number().int().optional(),
    evidence: z.string().min(1),
  })
  .describe(
    "已确认的真实供货单；必须有供货方、货物、路线与到达时间。到货由游戏时间和物流路况本地推进，不随重访补满。",
  );
export const ServiceCommandSchema = z
  .strictObject({
    type: z.literal("cyberware.service"),
    action: z.enum(["book", "start", "complete", "interrupt", "resume", "cancel"]),
    id: z.string().min(1),
    request: CyberwareTermsSchema.optional(),
    scheduledAt: z.number().int().optional(),
    startAt: z.number().int().optional(),
    reason: z.string().min(1),
    evidence: z.string().min(1),
  })
  .describe(
    "义体服务订单：book 只预约不扣款；start 开始并实际扣款/接收实物/拆旧；complete 完成安装。interrupt/resume 按剩余游戏时间继续；cancel 保留已完成阶段及实物真实去向，不凭空退款或还原身体。",
  );
export type ClinicCommand = z.infer<typeof ClinicCommandSchema>;
export type PartCommand = z.infer<typeof PartCommandSchema>;
export type SupplyCommand = z.infer<typeof SupplyCommandSchema>;
export type ServiceCommand = z.infer<typeof ServiceCommandSchema>;
export type WorkshopCommand = ClinicCommand | PartCommand | SupplyCommand | ServiceCommand;

export const CyberwarePlaceSchema = z.strictObject({
  type: z.literal("cyberware.place"),
  part: z.string().min(1),
  action: z.enum(["leave", "take"]),
  holder: z.string().min(1),
  location: z.string().min(1).nullable(),
});
export type CyberwarePlaceCommand = z.infer<typeof CyberwarePlaceSchema>;

/** 车辆系统发出：车内留置义体实物随车更新位置。 */
export const CyberwareRelocateVehicleSchema = z.strictObject({
  type: z.literal("cyberware.relocateVehicle"),
  vehicle: z.string().min(1),
  location: z.string().min(1),
});
export type CyberwareRelocateVehicleCommand = z.infer<typeof CyberwareRelocateVehicleSchema>;

/** 诊所面板为同行同伴安装义体时发出：扣减诊所对应现货或散件库存。 */
export const CyberwareConsumeStockSchema = z.strictObject({
  type: z.literal("cyberware.consumeStock"),
  doc: z.string().min(1),
  id: z.string().min(1),
});
export type CyberwareConsumeStockCommand = z.infer<typeof CyberwareConsumeStockSchema>;

/** 毫秒级本地 BodyRig 配电/联网/散热/战地急救操作（零延迟、零 LLM 开销） */
export const RigConfigCommandSchema = z.strictObject({
  type: z.literal("cyberware.rigConfig"),
  action: z.enum([
    "switchProfile",
    "toggleOnline",
    "setNetworkMode",
    "useCoolant",
    "juryRig",
    "inspectDefects",
    "fixDefect",
    "sellPart",
  ]),
  profileId: z.string().min(1).optional(),
  instanceId: z.string().min(1).optional(),
  online: z.boolean().optional(),
  mode: NetworkModeSchema.optional(),
  zone: ThermalZoneSchema.optional(),
  doc: z.string().min(1).optional(),
  defectId: z.string().min(1).optional(),
  part: z.string().min(1).optional(),
});
export type RigConfigCommand = z.infer<typeof RigConfigCommandSchema>;

/** 挂点制精确节点安装（支持任意挂点、双侧独立、FBC 换壳三态分流、旧件保留/折抵/报废） */
export const RigInstallCommandSchema = z.strictObject({
  type: z.literal("cyberware.rigInstall"),
  doc: z.string().min(1).optional(),
  modelId: z.string().min(1),
  nodeId: z.string().min(1),
  mountId: z.string().min(1).optional(),
  part: z.string().min(1).optional(),
  replaceInstanceIds: z.array(z.string().min(1)).optional(),
  disposition: z.enum(["keep", "sell", "scrap"]).default("sell"),
  provenance: ProvenanceSchema.optional(),
  firmware: FirmwareStateSchema.optional(),
  fbcChassis: ChassisTypeSchema.optional(),
  keepModularIds: z.array(z.string().min(1)).optional(),
  credit: z.boolean().optional(),
});
export type RigInstallCommand = z.infer<typeof RigInstallCommandSchema>;

/** 挂点制精确节点拆卸（自动回收派生挂点/节点，支持保留实物/折抵卖出/报废） */
export const RigRemoveCommandSchema = z.strictObject({
  type: z.literal("cyberware.rigRemove"),
  doc: z.string().min(1).optional(),
  instanceId: z.string().min(1),
  disposition: z.enum(["keep", "sell", "scrap"]).default("keep"),
});
export type RigRemoveCommand = z.infer<typeof RigRemoveCommandSchema>;

/** 原子 BodyPatch 落库指令 */
export const RigPatchCommandSchema = z.strictObject({
  type: z.literal("cyberware.patch"),
  patch: BodyPatchSchema,
});
export type RigPatchCommand = z.infer<typeof RigPatchCommandSchema>;
