import type { Draft } from "immer";
import type { ApplyOutcome, Command, SystemContext } from "../../kernel/system";
import { EconomyStateSchema, MONEY_CAP } from "../economy";
import {
  applyBodyPatch,
  convertRigToFbc,
  installConstraints,
  installOnRig,
  removeFromRig,
  resolveSurgeryPlan,
  setNetworkMode,
  switchPowerProfile,
  toggleItemOnline,
} from "./anatomy/engine";
import { BodyRigSchema, type InstalledItem, type ItemDefect } from "./anatomy/schema";
import {
  ensureBodyRig,
  projectInstalledFromRig,
  resolveAllowedNodes,
  resolveArchetypeId,
  resolveMountId,
} from "./anatomy/sync";
import { applyDebt, cyberwareCatalog, ripperdocList, tradeInValue } from "./apply";
import { archetypeOf } from "./catalog/archetypes";
import { clinicMoodLock, prepareClinicQuotes } from "./quote";
import { type CyberwarePart, type CyberwareState, type Ripperdoc, TRADE_IN_RATE } from "./schema";
import { serviceWorld } from "./service";
import { bindRigPart, ensureClinic, releaseRigPart, takeClinicPart } from "./stock";
import { fbcAftercare } from "./surgery";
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

/** UI 和成交共用；只计算授权替换的实例，不按型号合并左右件，也不计连带拆件。 */
export function rigTradeIn(
  price: number,
  replaced: readonly InstalledItem[],
  valueOfModel: (modelId: string) => number,
): number {
  const seen = new Set<string>();
  let total = 0;
  for (const item of replaced) {
    if (
      seen.has(item.instanceId) ||
      item.integrity === "destroyed" ||
      item.mountId === "chassis_frame" ||
      archetypeOf(item.archetypeId)?.fbcChassis
    )
      continue;
    seen.add(item.instanceId);
    total += valueOfModel(item.modelId);
  }
  return Math.min(price, total);
}

/** 散件先按整百向下计算完好回收价，再将损坏件折价；无回收价值的零件不收购。 */
export function rigPartBuyback(price: number, condition: CyberwarePart["condition"]): number {
  const base = Math.floor((price * TRADE_IN_RATE) / 100) * 100;
  if (condition === "scrapped" || base <= 0) return 0;
  return condition === "intact" ? base : Math.max(100, Math.round((base * 0.4) / 100) * 100);
}

/** 复用诊所报价的地点、营业、医生、交火和关系校验。纯回收不占手术台。 */
function rigClinic(
  draft: Draft<CyberwareState>,
  docId: string,
  ctx: SystemContext,
  minutes: number | ((doc: Ripperdoc) => number),
) {
  const doc = ripperdocList(ctx.data, draft).find((d) => d.id === docId);
  if (!doc) return { ok: false as const, reason: `未找到诊所 ${docId}` };
  const { clinic, lock, provider, mood } = prepareClinicQuotes(
    serviceWorld(draft, ctx),
    ctx.data,
    draft,
    doc,
  );
  const reason = lock ?? clinicMoodLock(mood);
  if (reason) return { ok: false as const, reason };
  if (!provider.ok) return provider;
  const duration = typeof minutes === "number" ? minutes : minutes(doc);
  if (duration > 0) {
    if (!clinic.equipment.includes("surgery"))
      return { ok: false as const, reason: "诊所缺少可用手术设备" };
    if (
      Object.values(draft.services).some(
        (service) =>
          service.provider === provider.id &&
          (service.status === "booked" || service.status === "active") &&
          service.scheduledAt < ctx.now + duration &&
          service.endsAt > ctx.now,
      )
    )
      return { ok: false as const, reason: `${provider.name}在这个时段已有服务预约` };
  }
  return { ok: true as const, doc, mood, duration };
}

function sellToClinic(
  draft: Draft<CyberwareState>,
  part: CyberwarePart,
  doc: Ripperdoc,
  now: number,
) {
  part.holder = doc.id;
  part.location = doc.location;
  ensureClinic(draft, doc, now).revision += 1;
}

/** 连带卸下的子件没有出售或报废授权，必须退回；已毁件仅清理，不进可售库存。 */
function settleRemoved(
  draft: Draft<CyberwareState>,
  removed: readonly InstalledItem[],
  authorized: ReadonlySet<string>,
  disposition: RigRemoveCommand["disposition"],
  doc: Ripperdoc | undefined,
  now: number,
  source: string,
) {
  for (const item of removed) {
    const part = releaseRigPart(draft, item, now, source);
    if (!authorized.has(item.instanceId) || part.condition === "scrapped") continue;
    if (disposition === "sell" && doc) sellToClinic(draft, part, doc, now);
    else if (disposition === "scrap") {
      part.holder = "scrapped";
      part.condition = "scrapped";
    }
  }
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
      const visit = rigClinic(draft, command.doc, ctx, 30);
      if (!visit.ok) return visit;
      const { doc } = visit;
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
      const visit = rigClinic(draft, command.doc, ctx, 60);
      if (!visit.ok) return visit;
      const { doc } = visit;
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
      if (part?.holder !== "player" || part.location !== null) {
        return { ok: false, reason: "随身自带零件库中未找到该义体零件" };
      }
      if (part.condition === "scrapped") {
        return { ok: false, reason: "该零件已彻底报废，诊所不予收购" };
      }
      const visit = rigClinic(draft, command.doc, ctx, 0);
      if (!visit.ok) return visit;
      const { doc } = visit;
      const def = catalog.get(part.model);
      if (!def) return { ok: false, reason: `未登记义体型号 ${part.model}` };
      const receive = rigPartBuyback(def.price, part.condition);
      if (receive <= 0 || receive > MONEY_CAP)
        return { ok: false, reason: "该零件没有可结算的回收报价" };
      sellToClinic(draft, part, doc, ctx.now);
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
  const def = catalog.get(command.modelId);
  if (!def) return { ok: false, reason: `义体目录中不存在 ${command.modelId}` };
  const ownedPart = command.part ? draft.parts[command.part] : undefined;
  if (
    command.part &&
    (ownedPart?.holder !== "player" ||
      ownedPart.condition !== "intact" ||
      ownedPart.location !== null ||
      ownedPart.model !== def.id)
  ) {
    return { ok: false, reason: "指定的自带义体零件不在身上、型号不符或已损坏" };
  }
  const archId = resolveArchetypeId(def);
  const arch = archetypeOf(archId);
  if (!arch) return { ok: false, reason: `未知义体原型 ${archId}` };
  const mountId = resolveMountId(def);
  if (command.mountId && command.mountId !== mountId) {
    return { ok: false, reason: `指定挂点与${def.name}的实际挂点不符` };
  }

  // 先在独立的机体上取得真实拆装结果，付款、供货校验通过后才一起交付。
  const rig = BodyRigSchema.parse(ensureBodyRig(draft, catalog));
  const node = rig.nodes[command.nodeId];
  const mount = node?.mounts[mountId];
  const chassis = arch.fbcChassis && arch.fbcChassis !== "human" ? arch.fbcChassis : undefined;
  const tier = resolveSurgeryPlan(rig, command.nodeId, mount, arch).surgeryTier;
  const selfInstall = !chassis && Boolean(ownedPart) && tier === "modular";
  if (!selfInstall && !command.doc)
    return { ok: false, reason: "外科手术或购买义体需要在义体医生诊所进行" };
  const visit = command.doc
    ? rigClinic(draft, command.doc, ctx, (doc) => {
        if (chassis) return 480;
        if (selfInstall) return 0;
        return tier === "modular" ? 15 : tier === "outpatient" ? doc.serviceMinutes.install : 180;
      })
    : undefined;
  if (visit && !visit.ok) return visit;
  const doc = visit?.doc;
  const surgeryMinutes = visit?.duration ?? 0;
  const emit: Command[] = [];
  const notes: string[] = [];
  const salvaged = doc?.blackMarket && !ownedPart && !command.provenance;
  const provenance = salvaged ? "salvaged" : (command.provenance ?? "factory");
  const firmware = salvaged ? "jailbroken" : (command.firmware ?? "stock");
  const defects = provenance === "salvaged" ? salvagedDefectsFor(def.id, def.name) : [];
  const authorized = new Set(chassis ? [] : command.replaceInstanceIds);
  let instanceId: string;
  let removed: readonly InstalledItem[];
  if (chassis) {
    if (command.nodeId !== "torso" || mountId !== "chassis_frame")
      return { ok: false, reason: "全身换壳必须装入躯干底盘" };
    const endsAt = ctx.now + surgeryMinutes;
    const converted = convertRigToFbc(rig, chassis, new Set(command.keepModularIds), endsAt);
    removed = converted.returnedToStock;
    const chassisMount = rig.nodes.torso?.mounts.chassis_frame;
    if (!chassisMount) return { ok: false, reason: "新机架缺少躯干底盘挂点" };
    instanceId = `inst:${def.id}:${endsAt}`;
    rig.items[instanceId] = {
      instanceId,
      modelId: def.id,
      archetypeId: archId,
      nodeId: "torso",
      mountId,
      provenance,
      firmware,
      volumeCost: 1,
      powerDraw: 0,
      online: true,
      integrity: "intact",
      installedAt: endsAt,
      defects,
    };
    chassisMount.installedItemIds = [instanceId];
    emit.push(...fbcAftercare(def.name, endsAt));
    notes.push(
      `完成全身机架换壳「${def.name}」：保留 ${converted.retained.length} 件兼容件，退回 ${removed.length} 件旧件至背包`,
    );
  } else {
    const spec = {
      modelId: def.id,
      archetypeId: archId,
      nodeId: command.nodeId,
      mountId,
      allowedNodes: resolveAllowedNodes(def),
      volumeCost: def.volumeCost,
      powerDraw: def.powerDraw,
      provenance,
      firmware,
      defects,
    };
    if (authorized.size) {
      const preview = installConstraints(rig, spec);
      const conflicts = new Set(preview.blockers.map((item) => item.instanceId));
      if ([...authorized].some((id) => !conflicts.has(id))) {
        return { ok: false, reason: "待换件与当前挂点的实际冲突不符，请重新确认手术" };
      }
    }
    const result = installOnRig(rig, { ...spec, replaceInstanceIds: [...authorized] }, ctx.now);
    if (!result.ok) return result;
    instanceId = result.instanceId;
    removed = result.removed;
    notes.push(
      selfInstall
        ? `快拆装入「${node?.label ?? command.nodeId}」：${def.name}`
        : `${doc?.name}在「${node?.label ?? command.nodeId}」装上${def.name}${result.healDays > 0 ? `（预计愈合 ${result.healDays} 天）` : ""}`,
    );
  }

  const installed = rig.items[instanceId];
  if (!installed) return { ok: false, reason: "手术未生成已装义体实例" };
  const disposition = chassis || selfInstall ? "keep" : command.disposition;
  let physical = ownedPart;
  if (doc && !selfInstall) {
    const mood = visit?.mood;
    const moodFactor = mood?.factor ?? 1;
    const fullPrice = Math.round((def.price * doc.priceFactor * moodFactor) / 100) * 100;
    const servicePrice = Math.round((fullPrice * doc.serviceRate) / 100) * 100;
    const basePrice = command.part ? servicePrice : fullPrice;

    const replaced = removed.filter((item) => authorized.has(item.instanceId));
    const tradeIn =
      disposition === "sell"
        ? rigTradeIn(basePrice, replaced, (id) => {
            const old = catalog.get(id);
            return old ? tradeInValue(old) : 0;
          })
        : 0;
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

    if (cash > MONEY_CAP)
      return { ok: false, reason: `本次现金超过单笔 ${MONEY_CAP} 欧元的结算范围` };
    physical ??= takeClinicPart(draft, doc, def.id, ctx);
    if (!physical) return { ok: false, reason: `${doc.name}没有「${def.name}」的现货` };
    if (cash > 0) emit.push({ type: "money", delta: -cash, reason: `${doc.name}：${def.name}` });
    if (credit > 0) {
      const due = doc.creditDays !== null ? ctx.now + doc.creditDays * 1440 : ctx.now + 7 * 1440;
      const debt = applyDebt(
        draft,
        {
          type: "cyberware.debt",
          action: "add",
          doc: doc.id,
          docName: doc.name,
          amount: credit,
          item: def.name,
          due,
        },
        ctx,
      );
      if (!debt.ok) return debt;
      emit.push(...(debt.emit ?? []));
      notes.push(...(debt.notes ?? []));
    }
  }
  if (!physical) return { ok: false, reason: "缺少可交付的义体实物" };
  settleRemoved(
    draft,
    removed,
    authorized,
    disposition,
    doc,
    ctx.now,
    chassis ? "FBC 换壳拆下留存" : selfInstall ? "快拆换下保留" : `${doc?.name}诊所拆换`,
  );
  bindRigPart(physical, installed);
  draft.rig = rig;
  draft.installed = projectInstalledFromRig(rig, catalog);
  const isArm =
    mountId === "arm_frame" &&
    (installed.nodeId === "left_arm" || installed.nodeId === "right_arm");
  const isLeg =
    mountId === "leg_frame" &&
    (installed.nodeId === "left_leg" || installed.nodeId === "right_leg");
  if (arch.setsOsseointegration && arch.mountId === mountId && (isArm || isLeg)) {
    emit.push({
      type: "health.limb",
      action: "fit",
      slot: isArm ? "arms" : "legs",
      armSide:
        installed.nodeId === "left_arm" || installed.nodeId === "left_leg" ? "left" : "right",
      name: def.name,
    });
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
  const rig = ensureBodyRig(draft, catalog);
  const target = rig.items[command.instanceId];
  if (!target) return { ok: false, reason: `未找到已安装义体实例 ${command.instanceId}` };
  const node = rig.nodes[target.nodeId];
  const isModular = node?.mounts[target.mountId]?.operation === "modular";
  const selling = command.disposition === "sell";
  if (selling && target.integrity === "destroyed")
    return { ok: false, reason: "义体已彻底报废，不能出售，请选择拆下清理" };
  if ((!isModular || selling) && !command.doc)
    return { ok: false, reason: "外科拆卸或出售义体须在义体医生诊所进行" };
  const visit = command.doc
    ? rigClinic(draft, command.doc, ctx, (doc) => (isModular ? 0 : doc.serviceMinutes.remove))
    : undefined;
  if (visit && !visit.ok) return visit;
  const doc = visit?.doc;
  const def = catalog.get(target.modelId);
  const name = def?.name ?? target.modelId;
  const receive = selling && def ? tradeInValue(def) : 0;
  if (selling && (receive <= 0 || receive > MONEY_CAP))
    return { ok: false, reason: "该义体没有可结算的回收报价" };
  const res = removeFromRig(rig, command.instanceId);
  if (!res.ok) return res;
  settleRemoved(
    draft,
    res.removed,
    new Set([command.instanceId]),
    command.disposition,
    doc,
    ctx.now,
    doc ? `${doc.name}诊所拆下` : "快拆取下",
  );
  const emit: Command[] = [];
  if (receive > 0 && doc)
    emit.push({ type: "money", delta: receive, reason: `${doc.name}回收${name}` });
  draft.rig = rig;
  draft.installed = projectInstalledFromRig(rig, catalog);
  const surgeryMinutes = visit?.duration ?? 0;
  return {
    ok: true,
    emit,
    notes: [
      `已从「${node?.label ?? target.nodeId}」拆下${name}${receive ? `（回收 +${receive} 欧元）` : ""}${
        res.removed.length > 1 ? `（联动拆下 ${res.removed.length - 1} 件附属改件）` : ""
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
