import { z } from "zod";
import { stateOf } from "../../domains";
import { type Command, defineAction } from "../../kernel/system";
import type { WorldState } from "../../kernel/world";
import { EconomyStateSchema } from "../economy";
import { shopMood } from "../inventory";
import { NPC_CHROME_MAX } from "../npc/schema";
import { merchantAt, WorldClockStateSchema } from "../world";
import {
  ChassisTypeSchema,
  FirmwareStateSchema,
  NetworkModeSchema,
  ProvenanceSchema,
  ThermalZoneSchema,
} from "./anatomy/schema";
import { cyberwareCatalog, ripperdocList } from "./apply";
import {
  clinicMoodLock,
  clinicProvider,
  DoctorRosterSchema,
  quoteCyberware,
  visibleClinicClosureReason,
} from "./quote";
import {
  ArmSideSchema,
  type CyberwareCommand,
  CyberwareStateSchema,
  checkCyberwareInstall,
  cyberwareConflicts,
  cyberwareExclusiveGroup,
} from "./schema";
import { actualStock, clinicState } from "./stock";

/** 在义体医生那里买一件装上；物理互斥时只替换已确认的旧件；credit 是钱不够时赊账；传 forNpc 时直接给同行同伴安装 */
export const BuyCyberwareActionSchema = z.strictObject({
  type: z.literal("buyCyberware"),
  doc: z.string().min(1).max(100),
  id: z.string().min(1).max(64),
  armSide: ArmSideSchema.optional(),
  replace: z.string().min(1).max(64).optional(),
  disposition: z.enum(["sell", "keep"]).optional(),
  credit: z.boolean().optional(),
  forNpc: z.string().min(1).max(64).optional(),
});

/** 请义体医生卸下一件（可选折价回收或保留实物进背包；支持同行同伴） */
export const RemoveCyberwareActionSchema = z.strictObject({
  type: z.literal("removeCyberware"),
  doc: z.string().min(1).max(100),
  id: z.string().min(1).max(64),
  disposition: z.enum(["sell", "keep"]).optional(),
  forNpc: z.string().min(1).max(64).optional(),
});

/** 毫秒级本地 BodyRig 配电/联网/散热/战地急救/拆机排雷操作 */
export const RigConfigActionSchema = z.strictObject({
  type: z.literal("cyberwareRigConfig"),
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
  profileId: z.string().min(1).max(64).optional(),
  instanceId: z.string().min(1).max(120).optional(),
  online: z.boolean().optional(),
  mode: NetworkModeSchema.optional(),
  zone: ThermalZoneSchema.optional(),
  doc: z.string().min(1).max(100).optional(),
  defectId: z.string().min(1).max(120).optional(),
  part: z.string().min(1).max(120).optional(),
});

/** 挂点制精确节点安装（诊所手术台或自带快拆件） */
export const RigInstallActionSchema = z.strictObject({
  type: z.literal("cyberwareRigInstall"),
  doc: z.string().min(1).max(100).optional(),
  modelId: z.string().min(1).max(64),
  nodeId: z.string().min(1).max(64),
  mountId: z.string().min(1).max(64).optional(),
  part: z.string().min(1).max(120).optional(),
  replaceInstanceIds: z.array(z.string().min(1).max(120)).optional(),
  disposition: z.enum(["keep", "sell", "scrap"]).default("sell"),
  provenance: ProvenanceSchema.optional(),
  firmware: FirmwareStateSchema.optional(),
  fbcChassis: ChassisTypeSchema.optional(),
  keepModularIds: z.array(z.string().min(1).max(120)).optional(),
  credit: z.boolean().optional(),
});

/** 挂点制精确节点拆卸（支持保留实物/折抵回收/报废） */
export const RigRemoveActionSchema = z.strictObject({
  type: z.literal("cyberwareRigRemove"),
  doc: z.string().min(1).max(100).optional(),
  instanceId: z.string().min(1).max(120),
  disposition: z.enum(["keep", "sell", "scrap"]).default("keep"),
});

/** 还清欠义体医生的钱 */
export const RepayRipperdocActionSchema = z.strictObject({
  type: z.literal("repayRipperdoc"),
  doc: z.string().min(1).max(100),
});

/** 请义体医生修好一件打坏的义体 */
export const RepairCyberwareActionSchema = z.strictObject({
  type: z.literal("repairCyberware"),
  instanceId: z.string().min(1).max(120).optional(),
  doc: z.string().min(1).max(100),
  id: z.string().min(1).max(64),
});

type RipperdocAction =
  | z.infer<typeof BuyCyberwareActionSchema>
  | z.infer<typeof RemoveCyberwareActionSchema>
  | z.infer<typeof RepayRipperdocActionSchema>
  | z.infer<typeof RepairCyberwareActionSchema>;

const CompanionChromeProbeSchema = z
  .object({
    npcs: z
      .record(
        z.string(),
        z.object({
          id: z.string(),
          name: z.string(),
          alive: z.boolean().default(true),
          met: z.boolean().default(false),
          following: z.boolean().default(false),
          vitals: z
            .object({
              condition: z.string().optional(),
            })
            .nullable()
            .optional(),
          body: z
            .object({
              cyberware: z.array(z.string()).default([]),
            })
            .optional(),
        }),
      )
      .default({}),
  })
  .catch({ npcs: {} });

/** 校验同伴在诊所接受手术的共同前提：诊所存在、非交火、在场营业、有手术台与医生、未拒诊、同伴健康同行 */
function checkCompanionClinic(
  world: WorldState,
  docId: string,
  npcId: string,
  data: Readonly<Record<string, unknown>>,
  state: ReturnType<typeof CyberwareStateSchema.parse>,
) {
  const doc = ripperdocList(data, state).find((d) => d.id === docId);
  if (!doc) return { ok: false as const, reason: `没有叫 ${docId} 的义体医生` };
  if ((stateOf(world, "combat") as { active?: unknown } | undefined)?.active) {
    return {
      ok: false as const,
      reason: `${doc.name}诊所附近正在交火，医生已锁门避险，请先脱离战斗`,
    };
  }
  const location = WorldClockStateSchema.parse(stateOf(world, "world")).location;
  if (location === null || !merchantAt(data, doc.id, doc.location, location)) {
    return { ok: false as const, reason: `当前不在${doc.name}，无法为同伴操作义体手术` };
  }
  const clinic = clinicState(state, doc, world.time);
  const roster = DoctorRosterSchema.parse(stateOf(world, "npc") ?? {}).npcs;
  if (!clinic.open) {
    return {
      ok: false as const,
      reason: `诊所暂停服务：${visibleClinicClosureReason(doc, clinic, roster) ?? "暂未开诊"}`,
    };
  }
  if (!clinic.equipment.includes("surgery")) {
    return { ok: false as const, reason: `${doc.name}当前缺少可用手术设备` };
  }
  const provider = clinicProvider(doc, roster, clinic.staff, data);
  if (!provider.ok) return { ok: false as const, reason: provider.reason };
  const mood = shopMood(world, data, doc);
  const lock = clinicMoodLock(mood);
  if (lock) return { ok: false as const, reason: lock };
  const npc = CompanionChromeProbeSchema.parse(stateOf(world, "npc") ?? {}).npcs[npcId];
  if (!npc?.met || !npc.alive) return { ok: false as const, reason: "找不到这位在场的同伴" };
  if (!npc.following) {
    return { ok: false as const, reason: `${npc.name}当前没有与你同行，先结伴同行再安排手术` };
  }
  if (npc.vitals?.condition === "down" || npc.vitals?.condition === "dying") {
    return {
      ok: false as const,
      reason: `${npc.name}目前处于${npc.vitals.condition === "dying" ? "濒死" : "昏迷失能"}状态，请先急救稳定伤势再做义体手术`,
    };
  }
  return { ok: true as const, doc, mood, npc };
}

/** 现有按钮确认框已经展示将出售的旧件；转换为与正文相同的交易指令。 */
function ripperdocCommands(
  world: WorldState,
  action: RipperdocAction,
  data: Readonly<Record<string, unknown>>,
): Command[] | string {
  let command: CyberwareCommand;
  if (action.type === "buyCyberware") {
    const state = CyberwareStateSchema.parse(stateOf(world, "cyberware"));
    if (action.forNpc) {
      const checked = checkCompanionClinic(world, action.doc, action.forNpc, data, state);
      if (!checked.ok) return checked.reason;
      const { doc, mood, npc } = checked;
      const stock = clinicState(state, doc, world.time).stock;
      const shelf = [
        ...new Set([
          ...doc.shelf,
          ...Object.keys(stock),
          ...Object.values(state.parts)
            .filter((part) => part.holder === doc.id)
            .map((part) => part.model),
        ]),
      ];
      const chrome = npc.body?.cyberware ?? [];
      if (chrome.includes(action.id)) return `${npc.name}已经装了这件义体`;
      if (!shelf.includes(action.id)) return `${doc.name}的货架上没有这件义体`;
      if (actualStock(state, doc, action.id, world.time, data) < 1) {
        return `${doc.name}的这件义体现货售罄，无法为同伴安装`;
      }
      const catalog = cyberwareCatalog(data);
      const def = catalog.get(action.id);
      if (!def) return `义体表里没有 ${action.id}`;
      const installedDefs = chrome.flatMap((c) => {
        const d = catalog.get(c);
        return d ? [d] : [];
      });
      const conflict = cyberwareConflicts(def, installedDefs);
      const removedIds = conflict.ok ? [] : conflict.blockers.map((b) => b.id);
      const removedSet = new Set(removedIds);
      const kept = removedIds.length === 0 ? chrome : chrome.filter((c) => !removedSet.has(c));
      const keptDefs = installedDefs.filter((d) => !removedSet.has(d.id));
      const postCheck = checkCyberwareInstall(def, keptDefs);
      if (!postCheck.ok) return `${npc.name}无法安装${def.name}：${postCheck.reason}`;
      if (kept.length >= NPC_CHROME_MAX) {
        return `${npc.name}的义体槽已达上限（最多 ${NPC_CHROME_MAX} 件）`;
      }
      const price = Math.round((def.price * doc.priceFactor * (mood?.factor ?? 1)) / 100) * 100;
      const eddies = EconomyStateSchema.parse(stateOf(world, "economy")).eddies;
      if (eddies < price) {
        return `欧元不够：为${npc.name}安装${def.name}需要 ${price.toLocaleString("en-US")} 欧元`;
      }
      const targetGroup = cyberwareExclusiveGroup(def);
      const surgeryMinutes =
        targetGroup === "fullBorg"
          ? 480
          : targetGroup === "spineDrive" ||
              targetGroup === "armMount" ||
              targetGroup === "capacityCore" ||
              def.slot === "legs"
            ? 180
            : doc.serviceMinutes.install;
      const out: Command[] = [];
      if (price > 0) {
        out.push({
          type: "money",
          delta: -price,
          reason: `在${doc.name}为同行同伴${npc.name}安装${def.name}`,
        });
      }
      out.push({ type: "cyberware.consumeStock", doc: doc.id, id: action.id });
      out.push({ type: "npcChrome", id: npc.id, action: "install", cyberware: action.id });
      out.push({
        type: "world.rest",
        mode: "none",
        minutes: surgeryMinutes,
        reason: `在${doc.name}陪同${npc.name}完成${def.name}安装手术`,
      });
      return out;
    }
    const doc = ripperdocList(data, state).find((d) => d.id === action.doc);
    if (!doc) return `没有叫 ${action.doc} 的义体医生`;
    const stock = clinicState(state, doc, world.time).stock;
    const shelf = [
      ...new Set([
        ...doc.shelf,
        ...Object.keys(stock),
        ...Object.values(state.parts)
          .filter((part) => part.holder === doc.id)
          .map((part) => part.model),
      ]),
    ];
    if (!shelf.includes(action.id)) return `${doc.name}的货架上没有这件`;
    const disp = action.disposition ?? "sell";
    command = {
      type: "cyberware",
      action: "install",
      doc: action.doc,
      id: action.id,
      ...(action.armSide ? { armSide: action.armSide } : {}),
      ...(action.replace
        ? {
            replace: action.replace,
            disposition: disp,
            ...(disp === "sell" ? { tradeIn: true } : {}),
          }
        : {}),
      credit: action.credit,
      reason: "玩家确认诊所货架的安装条件",
    };
  } else if (action.type === "removeCyberware") {
    if (action.forNpc) {
      const state = CyberwareStateSchema.parse(stateOf(world, "cyberware"));
      const checked = checkCompanionClinic(world, action.doc, action.forNpc, data, state);
      if (!checked.ok) return checked.reason;
      const { doc, npc } = checked;
      const chrome = npc.body?.cyberware ?? [];
      if (!chrome.includes(action.id)) return `${npc.name}没有装着这件义体`;
      const def = cyberwareCatalog(data).get(action.id);
      return [
        { type: "npcChrome", id: npc.id, action: "remove", cyberware: action.id },
        {
          type: "world.rest",
          mode: "none",
          minutes: doc.serviceMinutes.remove,
          reason: `在${doc.name}陪同${npc.name}拆除${def?.name ?? "义体"}`,
        },
      ];
    }
    const disp = action.disposition ?? "sell";
    command = {
      type: "cyberware",
      action: "remove",
      doc: action.doc,
      id: action.id,
      disposition: disp,
      ...(disp === "sell" ? { tradeIn: true } : {}),
      reason: disp === "keep" ? "玩家选择拆下并保留旧件实物" : "玩家选择卸下并按显示条件回收",
    };
  } else if (action.type === "repairCyberware") {
    command = {
      type: "cyberware",
      action: "repair",
      doc: action.doc,
      id: action.id,
      ...(action.instanceId ? { instanceId: action.instanceId } : {}),
      reason: "玩家选择按显示报价维修",
    };
  } else {
    command = { type: "cyberware", action: "repay", doc: action.doc, reason: "玩家选择还清欠款" };
  }
  const result = quoteCyberware(world, data, command);
  if (!result.ok) return result.reason;
  if (result.quote.blocked) return result.quote.blocked;
  return [command];
}
/** 义体医生的操作：买、卸、还账与修；统一由操作入口结算 */
export const cyberwareActions = {
  buyCyberware: defineAction({
    schema: BuyCyberwareActionSchema,
    commands: (action, { world, data }) => ripperdocCommands(world, action, data),
  }),
  removeCyberware: defineAction({
    schema: RemoveCyberwareActionSchema,
    commands: (action, { world, data }) => ripperdocCommands(world, action, data),
  }),
  repayRipperdoc: defineAction({
    schema: RepayRipperdocActionSchema,
    commands: (action, { world, data }) => ripperdocCommands(world, action, data),
  }),
  repairCyberware: defineAction({
    schema: RepairCyberwareActionSchema,
    commands: (action, { world, data }) => ripperdocCommands(world, action, data),
  }),
  cyberwareRigConfig: defineAction({
    schema: RigConfigActionSchema,
    commands: (action) => [{ ...action, type: "cyberware.rigConfig" as const }],
  }),
  cyberwareRigInstall: defineAction({
    schema: RigInstallActionSchema,
    commands: (action) => [{ ...action, type: "cyberware.rigInstall" as const }],
  }),
  cyberwareRigRemove: defineAction({
    schema: RigRemoveActionSchema,
    commands: (action) => [{ ...action, type: "cyberware.rigRemove" as const }],
  }),
};
