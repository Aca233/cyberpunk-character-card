import type { Draft } from "immer";
import type { ApplyOutcome, Command, SystemContext } from "../../kernel/system";
import { EconomyStateSchema } from "../economy";
import { shopMood } from "../inventory";
import { merchantAt, type WorldClockState } from "../world";
import {
  applyBodyPatch,
  convertRigToFbc,
  installOnRig,
  removeFromRig,
  setNetworkMode,
  switchPowerProfile,
  toggleItemOnline,
} from "./anatomy/engine";
import type { ChassisType, ItemDefect } from "./anatomy/schema";
import { ensureBodyRig, projectInstalledFromRig, resolveArchetypeId } from "./anatomy/sync";
import { cyberwareCatalog, ripperdocList, tradeInValue } from "./apply";
import { archetypeOf } from "./catalog/archetypes";
import {
  clinicMoodLock,
  clinicProvider,
  DoctorRosterSchema,
  visibleClinicClosureReason,
} from "./quote";
import type { CyberwareState } from "./schema";
import { serviceWorld } from "./service";
import { actualStock, clinicState, ensureClinic, partId } from "./stock";
import type {
  RigConfigCommand,
  RigInstallCommand,
  RigPatchCommand,
  RigRemoveCommand,
} from "./workshop-schema";

const INSPECT_DEFECT_FEE = 500;
const FIX_DEFECT_RATE = 0.15;

/** 按黑市二手来源生成确定性可排雷暗伤（零 LLM 延迟，触发一次后翻牌可治） */
function salvagedDefectsFor(modelId: string, name: string): ItemDefect[] {
  const hash = [...modelId].reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) % 997, 7);
  const templates: readonly {
    readonly trigger: ItemDefect["trigger"];
    readonly description: string;
  }[] = [
    {
      trigger: "on_overheat",
      description: `${name}二手接口焊点老化：局部过热时易触发瞬间断电或跳电刺痛`,
    },
    {
      trigger: "on_heavy_impact",
      description: `${name}液压/承力阀有隐裂：遭重击或全力爆发时易卡滞降级`,
    },
    {
      trigger: "on_deep_net",
      description: `${name}残留旧主固件日志：深度潜网或高负载骇入时易泄漏信号或触发追踪`,
    },
  ];
  const pick = templates[hash % templates.length] ?? templates[0];
  if (!pick) return [];
  return [
    {
      id: `salvaged:${modelId}:1`,
      trigger: pick.trigger,
      description: pick.description,
      revealed: false,
    },
  ];
}

export function applyRigConfig(
  draft: Draft<CyberwareState>,
  command: RigConfigCommand,
  ctx: SystemContext,
): ApplyOutcome {
  const catalog = cyberwareCatalog(ctx.data);
  if (!draft.rig) draft.rig = ensureBodyRig(draft, catalog);
  const rig = draft.rig;

  switch (command.action) {
    case "switchProfile": {
      if (!command.profileId || !switchPowerProfile(rig, command.profileId)) {
        return { ok: false, reason: `未找到配电方案 ${command.profileId ?? ""}` };
      }
      const active = rig.profiles.find((p) => p.id === rig.activeProfileId);
      return {
        ok: true,
        notes: [`切换配电方案为「${active?.name ?? command.profileId}」`],
        signals: ["cyberware.changed"],
      };
    }
    case "toggleOnline": {
      if (!command.instanceId || command.online === undefined) {
        return { ok: false, reason: "缺少目标义体实例或开关状态" };
      }
      const res = toggleItemOnline(rig, command.instanceId, command.online);
      if (!res.ok) return res;
      const item = rig.items[command.instanceId];
      const name = item ? (catalog.get(item.modelId)?.name ?? item.modelId) : command.instanceId;
      const yieldedNames = res.yieldedIds
        .map((id) => {
          const y = rig.items[id];
          return y ? (catalog.get(y.modelId)?.name ?? y.modelId) : id;
        })
        .filter(Boolean);
      const yieldHint =
        item?.online && yieldedNames.length > 0
          ? `（供电已满，自动休眠：${yieldedNames.join("、")}）`
          : "";
      return {
        ok: true,
        notes: [`${name}已切换为${item?.online ? "在线运行" : "离线休眠"}${yieldHint}`],
        signals: ["cyberware.changed"],
      };
    }
    case "setNetworkMode": {
      if (!command.mode) return { ok: false, reason: "缺少联网模式参数" };
      setNetworkMode(rig, command.mode);
      return {
        ok: true,
        notes: [
          command.mode === "air_gapped"
            ? "已切换为物理断网（air_gapped）：免疫远程黑入，同时断开智能武器网络联动"
            : "已恢复常规联网模式",
        ],
        signals: ["cyberware.changed"],
      };
    }
    case "useCoolant": {
      if (!command.zone) return { ok: false, reason: "缺少目标热区" };
      const res = applyBodyPatch(rig, {
        op: "coolZone",
        zone: command.zone,
        useCoolant: true,
        reason: "玩家主动喷射冷却液泄热",
      });
      if (!res.ok) return res;
      return { ok: true, notes: [res.note], signals: ["cyberware.changed"] };
    }
    case "juryRig": {
      if (!command.instanceId) return { ok: false, reason: "缺少目标义体实例" };
      const res = applyBodyPatch(rig, {
        op: "juryRig",
        instanceId: command.instanceId,
        reason: "战地土法急救临时开机",
      });
      if (!res.ok) return res;
      draft.installed = projectInstalledFromRig(rig, catalog);
      return { ok: true, notes: [res.note], signals: ["cyberware.changed"] };
    }
    case "inspectDefects": {
      if (!command.instanceId || !command.doc)
        return { ok: false, reason: "缺少诊所或义体实例参数" };
      const item = rig.items[command.instanceId];
      if (!item) return { ok: false, reason: "未找到该已装义体实例" };
      const doc = ripperdocList(ctx.data, draft).find((d) => d.id === command.doc);
      if (!doc) return { ok: false, reason: `未找到诊所 ${command.doc}` };
      const location = ctx.read<WorldClockState>("world").location;
      if (!merchantAt(ctx.data, doc.id, doc.location, location)) {
        return { ok: false, reason: `当前不在${doc.name}的诊所` };
      }
      const eddies = EconomyStateSchema.parse(ctx.read("economy")).eddies;
      if (eddies < INSPECT_DEFECT_FEE) {
        return { ok: false, reason: `欧元不够：拆机排雷检测需要 ${INSPECT_DEFECT_FEE} 欧元` };
      }
      let revealed = 0;
      for (const defect of item.defects) {
        if (!defect.revealed) {
          defect.revealed = true;
          revealed += 1;
        }
      }
      const name = catalog.get(item.modelId)?.name ?? item.modelId;
      return {
        ok: true,
        emit: [
          { type: "money", delta: -INSPECT_DEFECT_FEE, reason: `${doc.name}拆机排雷：${name}` },
        ],
        notes: [
          revealed > 0
            ? `${doc.name}拆机检出「${name}」存在 ${revealed} 处暗伤，现可对症根治`
            : `${doc.name}完成「${name}」拆机检测，未发现隐藏暗伤`,
        ],
        advanceTo: ctx.now + 30,
        signals: ["cyberware.changed"],
      };
    }
    case "fixDefect": {
      if (!command.instanceId || !command.doc || !command.defectId) {
        return { ok: false, reason: "缺少诊所、义体实例或暗伤 ID" };
      }
      const item = rig.items[command.instanceId];
      if (!item) return { ok: false, reason: "未找到该已装义体实例" };
      const idx = item.defects.findIndex((d) => d.id === command.defectId && d.revealed);
      if (idx < 0) return { ok: false, reason: "未找到已暴露的对应暗伤（须先拆机检测或暴露）" };
      const doc = ripperdocList(ctx.data, draft).find((d) => d.id === command.doc);
      if (!doc) return { ok: false, reason: `未找到诊所 ${command.doc}` };
      const location = ctx.read<WorldClockState>("world").location;
      if (!merchantAt(ctx.data, doc.id, doc.location, location)) {
        return { ok: false, reason: `当前不在${doc.name}的诊所` };
      }
      const def = catalog.get(item.modelId);
      const fee = Math.max(500, Math.round(((def?.price ?? 8000) * FIX_DEFECT_RATE) / 100) * 100);
      const eddies = EconomyStateSchema.parse(ctx.read("economy")).eddies;
      if (eddies < fee) return { ok: false, reason: `欧元不够：根治暗伤需要 ${fee} 欧元` };
      const [fixed] = item.defects.splice(idx, 1);
      return {
        ok: true,
        emit: [
          {
            type: "money",
            delta: -fee,
            reason: `${doc.name}根治义体暗伤：${def?.name ?? item.modelId}`,
          },
        ],
        notes: [
          `${doc.name}已根治「${def?.name ?? item.modelId}」的暗伤（${fixed?.description ?? ""}）`,
        ],
        advanceTo: ctx.now + 60,
        signals: ["cyberware.changed"],
      };
    }
    case "sellPart": {
      if (!command.part || !command.doc) {
        return { ok: false, reason: "缺少诊所或自带零件 ID" };
      }
      const part = draft.parts[command.part];
      if (part?.holder !== "player") {
        return { ok: false, reason: "随身自带零件库中未找到该义体零件" };
      }
      if (part.condition === "scrapped") {
        return { ok: false, reason: "该零件已彻底报废，诊所不予收购" };
      }
      const doc = ripperdocList(ctx.data, draft).find((d) => d.id === command.doc);
      if (!doc) return { ok: false, reason: `未找到诊所 ${command.doc}` };
      const location = ctx.read<WorldClockState>("world").location;
      if (!merchantAt(ctx.data, doc.id, doc.location, location)) {
        return { ok: false, reason: `当前不在${doc.name}的诊所` };
      }
      const def = catalog.get(part.model);
      if (!def) return { ok: false, reason: `未登记义体型号 ${part.model}` };
      const baseBuyback = tradeInValue(def);
      const receive =
        part.condition === "intact"
          ? baseBuyback
          : Math.max(100, Math.round((baseBuyback * 0.4) / 100) * 100);
      part.holder = doc.id;
      part.location = doc.location;
      const ensured = ensureClinic(draft, doc, ctx.now);
      ensured.revision += 1;
      return {
        ok: true,
        emit: [
          {
            type: "money",
            delta: receive,
            reason: `${doc.name}收购自带义体零件：${def.name}`,
          },
        ],
        notes: [`已将自带零件「${def.name}」折价卖给${doc.name}（+${receive} 欧元）`],
        signals: ["cyberware.changed"],
      };
    }
  }
}

export function applyRigInstall(
  draft: Draft<CyberwareState>,
  command: RigInstallCommand,
  ctx: SystemContext,
): ApplyOutcome {
  const catalog = cyberwareCatalog(ctx.data);
  if (!draft.rig) draft.rig = ensureBodyRig(draft, catalog);
  const rig = draft.rig;

  const ownedPart = command.part ? draft.parts[command.part] : undefined;
  const modelId = ownedPart ? ownedPart.model : command.modelId;
  const def = catalog.get(modelId);
  if (!def) return { ok: false, reason: `义体目录中不存在 ${modelId}` };
  if (command.part && (ownedPart?.holder !== "player" || ownedPart.condition !== "intact")) {
    return { ok: false, reason: "指定的自带义体零件不可用或已损坏" };
  }

  const archId = resolveArchetypeId(def);
  const arch = archetypeOf(archId);
  if (!arch) return { ok: false, reason: `未知义体原型 ${archId}` };
  const node = rig.nodes[command.nodeId];
  const mountId = command.mountId ?? arch.mountId;
  const mount = node?.mounts[mountId];
  const isModularSelfInstall =
    Boolean(command.part) && (mount?.operation === "modular" || arch.surgeryTier === "modular");

  const emit: Command[] = [];
  const notes: string[] = [];
  let surgeryMinutes = 0;
  let provenance = command.provenance ?? "factory";
  let firmware = command.firmware ?? "stock";

  if (!isModularSelfInstall) {
    if (!command.doc) return { ok: false, reason: "外科手术安装需要在义体医生诊所进行" };
    const doc = ripperdocList(ctx.data, draft).find((d) => d.id === command.doc);
    if (!doc) return { ok: false, reason: `未找到义体医生 ${command.doc}` };
    const world = serviceWorld(draft, ctx);
    const location = ctx.read<WorldClockState>("world").location;
    if (!merchantAt(ctx.data, doc.id, doc.location, location)) {
      return { ok: false, reason: `当前不在${doc.name}的诊所` };
    }
    if ((ctx.read("combat") as { active?: unknown } | undefined)?.active) {
      return { ok: false, reason: `${doc.name}诊所附近正在交火，无法手术` };
    }
    const clinic = clinicState(draft, doc, ctx.now);
    const roster = DoctorRosterSchema.parse(ctx.read("npc") ?? {}).npcs;
    if (!clinic.open) {
      return {
        ok: false,
        reason: `诊所暂停服务：${visibleClinicClosureReason(doc, clinic, roster) ?? "暂未开诊"}`,
      };
    }
    const provider = clinicProvider(doc, roster, clinic.staff, ctx.data);
    if (!provider.ok) return provider;
    const mood = shopMood(world, ctx.data, doc);
    const moodLock = clinicMoodLock(mood);
    if (moodLock) return { ok: false, reason: moodLock };
    const moodFactor = mood?.factor ?? 1;

    if (!command.part && actualStock(draft, doc, def.id, ctx.now, ctx.data) < 1) {
      return { ok: false, reason: `${doc.name}没有「${def.name}」的现货` };
    }

    const fullPrice = Math.round((def.price * doc.priceFactor * moodFactor) / 100) * 100;
    const servicePrice = Math.round((fullPrice * doc.serviceRate) / 100) * 100;
    const basePrice = command.part ? servicePrice : fullPrice;

    // 核算拆换旧件折抵
    let tradeIn = 0;
    if (command.disposition === "sell" && command.replaceInstanceIds?.length) {
      for (const oldId of command.replaceInstanceIds) {
        const oldInst = rig.items[oldId];
        const oldDef = oldInst ? catalog.get(oldInst.modelId) : undefined;
        if (oldDef) tradeIn += tradeInValue(oldDef);
      }
    }
    tradeIn = Math.min(basePrice, tradeIn);
    const net = Math.max(0, basePrice - tradeIn);
    const eddies = EconomyStateSchema.parse(ctx.read("economy")).eddies;

    // 友好关系/本帮解锁合理赊账额度
    const relationCredit =
      doc.credit > 0
        ? doc.credit
        : mood && (mood.member || (mood.factor !== null && mood.factor < 1))
          ? 10_000
          : 0;
    const docDebts = draft.debts.filter((d) => d.doc === doc.id);
    const debtAmount = docDebts.reduce((s, d) => s + d.amount, 0);
    const overdue = docDebts.some((d) => d.due !== null && d.due <= ctx.now);

    let cash = net;
    let credit = 0;
    if (net > eddies) {
      if (
        !command.credit ||
        relationCredit <= 0 ||
        overdue ||
        net - eddies + debtAmount > relationCredit
      ) {
        return {
          ok: false,
          reason: `欧元不够：安装${def.name}应付 ${net} 欧元，当前余额 ${eddies}`,
        };
      }
      cash = eddies;
      credit = net - eddies;
    }

    if (doc.blackMarket && !command.part && !command.provenance) {
      provenance = "salvaged";
      firmware = "jailbroken";
    }

    // FBC 换壳专项三态分流
    if (arch.fbcChassis && arch.fbcChassis !== "human") {
      const keepSet = new Set(command.keepModularIds ?? []);
      const converted = convertRigToFbc(
        rig,
        arch.fbcChassis as Exclude<ChassisType, "human">,
        keepSet,
        ctx.now,
      );
      for (const ret of converted.returnedToStock) {
        const pid = partId(draft, ret.modelId);
        draft.parts[pid] = {
          id: pid,
          model: ret.modelId,
          holder: "player",
          location: null,
          condition:
            ret.integrity === "destroyed"
              ? "scrapped"
              : ret.integrity === "intact"
                ? "intact"
                : "damaged",
          source: `FBC 换壳拆下留存`,
          at: ctx.now,
        };
      }
      const torso = rig.nodes.torso;
      const chassisMount = torso?.mounts.chassis_frame;
      if (torso && chassisMount) {
        const instId = `inst:${def.id}:${ctx.now}`;
        rig.items[instId] = {
          instanceId: instId,
          modelId: def.id,
          archetypeId: archId,
          nodeId: "torso",
          mountId: "chassis_frame",
          provenance,
          firmware,
          volumeCost: 1,
          powerDraw: 0,
          online: true,
          integrity: "intact",
          installedAt: ctx.now,
          defects: provenance === "salvaged" ? salvagedDefectsFor(def.id, def.name) : [],
        };
        chassisMount.installedItemIds = [instId];
      }
      surgeryMinutes = 480;
      notes.push(
        `完成全身机架换壳「${def.name}」：保留 ${converted.retained.length} 件兼容件，退回 ${converted.returnedToStock.length} 件旧件至背包`,
      );
    } else {
      const defects = provenance === "salvaged" ? salvagedDefectsFor(def.id, def.name) : [];
      const res = installOnRig(
        rig,
        {
          modelId: def.id,
          archetypeId: archId,
          nodeId: command.nodeId,
          mountId,
          volumeCost: def.volumeCost,
          powerDraw: def.powerDraw,
          provenance,
          firmware,
          defects,
          replaceInstanceIds: command.replaceInstanceIds,
        },
        ctx.now,
      );
      if (!res.ok) return res;
      for (const old of res.removed) {
        if (command.disposition === "keep") {
          const pid = partId(draft, old.modelId);
          draft.parts[pid] = {
            id: pid,
            model: old.modelId,
            holder: "player",
            location: null,
            condition: old.integrity === "intact" ? "intact" : "damaged",
            source: `${doc.name}诊所无菌拆下保留`,
            at: ctx.now,
          };
        }
      }
      surgeryMinutes =
        res.surgeryTier === "modular"
          ? 15
          : res.surgeryTier === "outpatient"
            ? doc.serviceMinutes.install
            : 180;
      notes.push(
        `${doc.name}在「${rig.nodes[command.nodeId]?.label ?? command.nodeId}」装上${def.name}${
          res.healDays > 0 ? `（预计愈合 ${res.healDays} 天）` : ""
        }`,
      );
    }

    // 扣库存与款项
    if (!command.part) {
      const ensured = ensureClinic(draft, doc, ctx.now);
      if ((ensured.stock[def.id] ?? 0) > 0) {
        ensured.stock[def.id] = (ensured.stock[def.id] ?? 1) - 1;
        ensured.revision += 1;
      }
    } else if (ownedPart) {
      ownedPart.holder = "installed";
      ownedPart.location = null;
    }
    if (cash > 0) emit.push({ type: "money", delta: -cash, reason: `${doc.name}：${def.name}` });
    if (credit > 0) {
      const due = doc.creditDays !== null ? ctx.now + doc.creditDays * 1440 : ctx.now + 7 * 1440;
      emit.push({
        type: "cyberware.debt",
        action: "add",
        doc: doc.id,
        docName: doc.name,
        amount: credit,
        item: def.name,
        due,
      });
    }
  } else {
    // 快拆件免手术现场直接安装
    const res = installOnRig(
      rig,
      {
        modelId: def.id,
        archetypeId: archId,
        nodeId: command.nodeId,
        mountId,
        volumeCost: def.volumeCost,
        powerDraw: def.powerDraw,
        provenance,
        firmware,
        replaceInstanceIds: command.replaceInstanceIds,
      },
      ctx.now,
    );
    if (!res.ok) return res;
    if (ownedPart) {
      ownedPart.holder = "installed";
      ownedPart.location = null;
    }
    for (const old of res.removed) {
      const pid = partId(draft, old.modelId);
      draft.parts[pid] = {
        id: pid,
        model: old.modelId,
        holder: "player",
        location: null,
        condition: old.integrity === "intact" ? "intact" : "damaged",
        source: "快拆换下保留",
        at: ctx.now,
      };
    }
    notes.push(`快拆装入「${rig.nodes[command.nodeId]?.label ?? command.nodeId}」：${def.name}`);
  }

  // 同步回 installed 列表与断肢状态
  draft.installed = projectInstalledFromRig(rig, catalog);
  if (command.nodeId === "left_arm" || command.nodeId === "right_arm") {
    emit.push({
      type: "health.limb",
      action: "fit",
      slot: "arms",
      armSide: command.nodeId === "left_arm" ? "left" : "right",
      name: def.name,
    });
  } else if (command.nodeId === "left_leg" || command.nodeId === "right_leg") {
    emit.push({ type: "health.limb", action: "fit", slot: "legs", name: def.name });
  }

  return {
    ok: true,
    emit,
    notes,
    ...(surgeryMinutes > 0 ? { advanceTo: ctx.now + surgeryMinutes } : {}),
    signals: ["cyberware.changed"],
  };
}

export function applyRigRemove(
  draft: Draft<CyberwareState>,
  command: RigRemoveCommand,
  ctx: SystemContext,
): ApplyOutcome {
  const catalog = cyberwareCatalog(ctx.data);
  if (!draft.rig) draft.rig = ensureBodyRig(draft, catalog);
  const rig = draft.rig;
  const target = rig.items[command.instanceId];
  if (!target) return { ok: false, reason: `未找到已安装义体实例 ${command.instanceId}` };

  const node = rig.nodes[target.nodeId];
  const mount = node?.mounts[target.mountId];
  const isModular = mount?.operation === "modular";

  let docName = "快拆自卸";
  let receive = 0;
  let surgeryMinutes = 0;

  if (!isModular) {
    if (!command.doc) return { ok: false, reason: "外科义体拆卸须在义体医生诊所进行" };
    const doc = ripperdocList(ctx.data, draft).find((d) => d.id === command.doc);
    if (!doc) return { ok: false, reason: `未找到诊所 ${command.doc}` };
    const location = ctx.read<WorldClockState>("world").location;
    if (!merchantAt(ctx.data, doc.id, doc.location, location)) {
      return { ok: false, reason: `当前不在${doc.name}的诊所` };
    }
    docName = doc.name;
    surgeryMinutes = doc.serviceMinutes.remove;
  }

  const res = removeFromRig(rig, command.instanceId);
  if (!res.ok) return res;

  const emit: Command[] = [];
  for (const old of res.removed) {
    const def = catalog.get(old.modelId);
    const isMain = old.instanceId === command.instanceId;
    if (isMain && command.disposition === "sell" && !isModular) {
      if (def) receive += tradeInValue(def);
    } else if (command.disposition !== "scrap" || !isMain) {
      const pid = partId(draft, old.modelId);
      draft.parts[pid] = {
        id: pid,
        model: old.modelId,
        holder: "player",
        location: null,
        condition:
          old.integrity === "destroyed"
            ? "scrapped"
            : old.integrity === "intact"
              ? "intact"
              : "damaged",
        source: isModular ? "快拆取下" : `${docName}无菌拆下保留`,
        at: ctx.now,
      };
    }
  }
  if (receive > 0) {
    const def = catalog.get(target.modelId);
    emit.push({
      type: "money",
      delta: receive,
      reason: `${docName}回收${def?.name ?? target.modelId}`,
    });
  }

  draft.installed = projectInstalledFromRig(rig, catalog);
  const name = catalog.get(target.modelId)?.name ?? target.modelId;
  return {
    ok: true,
    emit,
    notes: [
      `已从「${node?.label ?? target.nodeId}」拆下${name}${
        res.removed.length > 1 ? `（联动取下 ${res.removed.length - 1} 件附属改件并收入背包）` : ""
      }`,
    ],
    ...(surgeryMinutes > 0 ? { advanceTo: ctx.now + surgeryMinutes } : {}),
    signals: ["cyberware.changed"],
  };
}

export function applyRigPatch(
  draft: Draft<CyberwareState>,
  command: RigPatchCommand,
  ctx: SystemContext,
): ApplyOutcome {
  const catalog = cyberwareCatalog(ctx.data);
  if (!draft.rig) draft.rig = ensureBodyRig(draft, catalog);
  const res = applyBodyPatch(draft.rig, command.patch);
  if (!res.ok) return res;
  draft.installed = projectInstalledFromRig(draft.rig, catalog);
  return { ok: true, notes: [res.note], signals: ["cyberware.changed"] };
}
