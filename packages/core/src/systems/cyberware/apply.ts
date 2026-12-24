import type { Draft } from "immer";
import type { ApplyOutcome, Command, SystemContext } from "../../kernel/system";
import type { WorldClockState } from "../world";
import {
  convertRigToFbc,
  installOnRig,
  previewInstallOnRig,
  rebalancePower,
  removeFromRig,
} from "./anatomy/engine";
import type { ChassisType } from "./anatomy/schema";
import {
  ensureBodyRig,
  projectInstalledFromRig,
  resolveArchetypeId,
  resolveDefaultNodes,
} from "./anatomy/sync";
import { stopBehaviorChip } from "./behavior";
import { archetypeOf } from "./catalog/archetypes";
import { quoteCyberware } from "./quote";
import {
  ARM_SIDE_LABELS,
  type ArmSide,
  CyberwareCatalogSchema,
  type CyberwareCommand,
  type CyberwareDef,
  type CyberwareState,
  checkCyberwareInstall,
  cyberwareConflicts,
  cyberwareExclusiveGroup,
  defaultArmSideFor,
  type ExclusiveProbe,
  REPAIR_RATE,
  type Ripperdoc,
  type RipperdocDebtCommand,
  RipperdocListSchema,
  resolveArmSides,
  SLOT_LABELS,
  TRADE_IN_RATE,
} from "./schema";
import { beginService, finishService, serviceWorld } from "./service";
import { isItemEffective, stepThermal } from "./telemetry";

const catalogs = new WeakMap<object, ReadonlyMap<string, CyberwareDef>>();

/** 读取并校验义体表；没有义体表时是空表 */
export function cyberwareCatalog(
  data: Readonly<Record<string, unknown>>,
): ReadonlyMap<string, CyberwareDef> {
  const raw = data.cyberware;
  if (typeof raw !== "object" || raw === null) return new Map();
  const cached = catalogs.get(raw);
  if (cached) return cached;
  const catalog = new Map<string, CyberwareDef>();
  for (const part of CyberwareCatalogSchema.parse(raw)) {
    if (catalog.has(part.id)) throw new Error(`义体表里的 id 重复：${part.id}`);
    catalog.set(part.id, part);
  }
  catalogs.set(raw, catalog);
  return catalog;
}

const doctorLists = new WeakMap<object, readonly Ripperdoc[]>();

/** 读取并校验义体医生表；没有时是空表 */
export function ripperdocList(
  data: Readonly<Record<string, unknown>>,
  state?: Pick<CyberwareState, "clinics">,
): readonly Ripperdoc[] {
  if (state) {
    const rows = new Map(ripperdocList(data).map((doc) => [doc.id, doc]));
    for (const clinic of Object.values(state.clinics))
      rows.set(clinic.definition.id, clinic.definition);
    return [...rows.values()];
  }
  const raw = data.ripperdocs;
  if (typeof raw !== "object" || raw === null) return [];
  const cached = doctorLists.get(raw);
  if (cached) return cached;
  const list = RipperdocListSchema.parse(raw);
  doctorLists.set(raw, list);
  return list;
}

/** 修好一件打坏的义体：参考价的三成，舍到百位，最少 100 */
export function repairCost(def: CyberwareDef): number {
  return Math.max(100, Math.round((def.price * REPAIR_RATE) / 100) * 100);
}

export function tradeInValue(def: CyberwareDef): number {
  return Math.floor((def.price * TRADE_IN_RATE) / 100) * 100;
}

type InstalledParts = readonly { readonly id: string; readonly armSide?: ArmSide | undefined }[];

function installedDefinitions(
  installed: InstalledParts,
  catalog: ReadonlyMap<string, CyberwareDef>,
) {
  return installed.flatMap((c) => {
    const def = catalog.get(c.id);
    return def ? [{ ...def, armSide: c.armSide }] : [];
  });
}

/** 拆件前确定两臂归属，避免移除一件后把剩下的单臂重新解释成双臂。 */
export function installedCyberwareProbes(
  installed: InstalledParts,
  catalog: ReadonlyMap<string, CyberwareDef>,
) {
  const probes = installedDefinitions(installed, catalog);
  const sides = resolveArmSides(probes);
  for (const probe of probes) probe.armSide = sides.get(probe.id);
  return probes;
}

/** 手臂只能换下与手术侧别重叠的组件，不能仅凭同属 arms 槽回收另一侧。 */
export function replacementFor<T extends ExclusiveProbe>(
  candidate: ExclusiveProbe,
  installed: readonly T[],
  id: string,
): T | undefined {
  const group = cyberwareExclusiveGroup(candidate);
  if (group === "armMount") {
    const conflict = cyberwareConflicts(candidate, installed);
    return conflict.ok ? undefined : conflict.blockers.find((old) => old.id === id);
  }
  const old = installed.find((item) => item.id === id);
  if (!old) return undefined;
  const previous = cyberwareExclusiveGroup(old);
  const compatible =
    old.slot === candidate.slot ||
    (group !== null && previous === group) ||
    (group === "capacityCore" && (previous === "cyberdeck" || previous === "spineDrive")) ||
    ((group === "cyberdeck" || group === "spineDrive") && previous === "capacityCore");
  return compatible ? old : undefined;
}

/** 货架只提议当前侧别唯一需换下的旧件；成交必须明确指定，不替玩家授权。 */
export function ripperdocShelf(
  doc: Ripperdoc,
  catalog: ReadonlyMap<string, CyberwareDef>,
  installed: InstalledParts,
  probes = installedCyberwareProbes(installed, catalog),
) {
  return doc.shelf.flatMap((id) => {
    const def = catalog.get(id);
    if (!def) return [];
    const alreadyInstalled = installed.some((c) => c.id === id);
    const option = (armSide?: ArmSide) => {
      const candidate = armSide ? { ...def, armSide } : def;
      const conflict = cyberwareConflicts(candidate, probes);
      const replaces =
        alreadyInstalled || conflict.ok || (armSide && conflict.blockers.length > 1)
          ? null
          : (conflict.blockers[0] ?? null);
      return { armSide, replaces };
    };
    const armOptions =
      !alreadyInstalled && cyberwareExclusiveGroup(def) === "armMount"
        ? { left: option("left"), right: option("right"), both: option("both") }
        : null;
    return [
      {
        def,
        installed: alreadyInstalled,
        armOptions,
        ...(armOptions?.[defaultArmSideFor(def)] ?? option()),
      },
    ];
  });
}

export interface Purchase {
  readonly price: number;
  /** 身上现有的欧元 */
  readonly eddies: number;
  readonly event?: string | undefined;
  readonly replace?: string | undefined;
  readonly part?: string | undefined;
  readonly armSide?: ArmSide | undefined;
}

/** 装上一件义体；支持精确解剖节点/挂点装配（开局建档/重放）与传统兼容路径。 */
export function install(
  draft: Draft<CyberwareState>,
  id: string,
  catalog: ReadonlyMap<string, CyberwareDef>,
  now: number,
  purchase?: Purchase,
  explicitArmSide?: ArmSide,
  explicitNodeId?: string,
  explicitMountId?: string,
): ApplyOutcome {
  const def = catalog.get(id);
  if (!def) return { ok: false, reason: `义体表里没有 ${id}` };

  // 挂点制精确节点开局装配路径（支持左右独立/双侧同款/衍生节点与子挂点改件）
  if (explicitNodeId && !purchase) {
    if (!draft.rig) draft.rig = ensureBodyRig(draft, catalog);
    const rig = draft.rig;
    const archId = resolveArchetypeId(def);
    const arch = archetypeOf(archId);
    const emit: Command[] = [];
    if (arch?.fbcChassis && arch.fbcChassis !== "human") {
      convertRigToFbc(rig, arch.fbcChassis as Exclude<ChassisType, "human">, new Set(), 0);
      const torso = rig.nodes.torso;
      const chassisMount = torso?.mounts.chassis_frame;
      if (torso && chassisMount) {
        const instId = `inst:${def.id}:${now}`;
        rig.items[instId] = {
          instanceId: instId,
          modelId: def.id,
          archetypeId: archId,
          nodeId: "torso",
          mountId: "chassis_frame",
          provenance: "factory",
          firmware: "stock",
          volumeCost: 1,
          powerDraw: 0,
          online: true,
          integrity: "intact",
          installedAt: now,
          defects: [],
        };
        chassisMount.installedItemIds = [instId];
      }
    } else if (arch) {
      const mountId = explicitMountId ?? arch.mountId;
      const preview = previewInstallOnRig(
        rig,
        {
          modelId: def.id,
          archetypeId: archId,
          nodeId: explicitNodeId,
          mountId,
          volumeCost: def.volumeCost,
          powerDraw: def.powerDraw,
        },
        catalog,
      );
      const res = installOnRig(
        rig,
        {
          modelId: def.id,
          archetypeId: archId,
          nodeId: explicitNodeId,
          mountId,
          volumeCost: def.volumeCost,
          powerDraw: def.powerDraw,
          ...(preview.blockers.length > 0
            ? { replaceInstanceIds: preview.blockers.map((b) => b.instanceId) }
            : {}),
        },
        0,
      );
      if (!res.ok) return { ok: false, reason: res.reason };
    }
    rebalancePower(rig);
    draft.installed = projectInstalledFromRig(rig, catalog);
    const key = `body:${id}:${explicitNodeId}:${now}`;
    draft.parts[key] = {
      id: key,
      model: id,
      holder: "installed",
      location: null,
      condition: "intact",
      source: "初始已安装义体",
      at: now,
    };
    const nodeLabel = rig.nodes[explicitNodeId]?.label ?? explicitNodeId;
    if (def.slot === "arms" || def.slot === "legs") {
      const side: ArmSide | undefined =
        explicitNodeId === "left_arm"
          ? "left"
          : explicitNodeId === "right_arm"
            ? "right"
            : undefined;
      emit.push({
        type: "health.limb",
        action: "fit",
        slot: def.slot,
        ...(side ? { armSide: side } : {}),
        name: def.name,
      });
    }
    return {
      ok: true,
      notes: [`${nodeLabel}装上${def.name}`],
      emit,
      signals: ["cyberware.changed"],
    };
  }

  const targetGroup = cyberwareExclusiveGroup(def);
  const armSide =
    targetGroup === "armMount"
      ? (explicitArmSide ?? purchase?.armSide ?? (purchase ? defaultArmSideFor(def) : undefined))
      : undefined;
  if (draft.installed.some((c) => c.id === id)) {
    return { ok: false, reason: `${def.name}已经装着了` };
  }
  if (purchase && purchase.price > purchase.eddies) {
    return {
      ok: false,
      reason: `欧元不够：${def.name}要 ${purchase.price}，身上只有 ${purchase.eddies}`,
    };
  }
  const notes: string[] = [];
  const candidate = armSide ? { ...def, armSide } : def;
  // 创角可按顺序装两件未标侧别的手臂；手术拆换前则必须先固定原来的归属。
  const installed = purchase
    ? installedCyberwareProbes(draft.installed, catalog)
    : installedDefinitions(draft.installed, catalog);
  const old = purchase?.replace
    ? replacementFor(candidate, installed, purchase.replace)
    : undefined;
  if (purchase?.replace && !old)
    return { ok: false, reason: "指定换下的义体与目标义体的部位、侧别或互斥组不符" };
  const remainingProbes = old ? installed.filter((c) => c.id !== old.id) : installed;
  const check = checkCyberwareInstall(candidate, remainingProbes);
  if (!check.ok) {
    return { ok: false, reason: check.reason };
  }
  const resolvedArmSide = resolveArmSides([...remainingProbes, candidate]).get(id);
  const emit: Command[] = [];
  if (old) {
    const removed = remove(draft, old.id, catalog, now);
    if (!removed.ok) return removed;
    notes.push(`换下${old.name}`);
  }
  draft.installed.push({
    id,
    slot: def.slot,
    ...(armSide ? { armSide } : {}),
    installedAt: now,
  });
  // 增量同步到 BodyRig（保留已有热区、暗伤、配电方案、断网、愈合期与自定义节点分布，不再整棵重建）
  // 开局预设预装件（purchase 为空）属于角色原本就已长好的义体，不触发新手术愈合期
  const surgeryNow = purchase ? now : 0;
  if (!draft.rig) draft.rig = ensureBodyRig(draft, catalog);
  const rig = draft.rig;
  const archId = resolveArchetypeId(def);
  const arch = archetypeOf(archId);
  if (arch?.fbcChassis && arch.fbcChassis !== "human") {
    convertRigToFbc(rig, arch.fbcChassis as Exclude<ChassisType, "human">, new Set(), surgeryNow);
    const torso = rig.nodes.torso;
    const chassisMount = torso?.mounts.chassis_frame;
    if (torso && chassisMount) {
      const instId = `inst:${def.id}:${now}`;
      rig.items[instId] = {
        instanceId: instId,
        modelId: def.id,
        archetypeId: archId,
        nodeId: "torso",
        mountId: "chassis_frame",
        provenance: "factory",
        firmware: "stock",
        volumeCost: 1,
        powerDraw: 0,
        online: true,
        integrity: "intact",
        installedAt: now,
        defects: [],
      };
      chassisMount.installedItemIds = [instId];
    }
  } else if (arch) {
    const targetNodes = resolveDefaultNodes(def, resolvedArmSide ?? armSide);
    for (const nodeId of targetNodes) {
      const alreadyOnNode = Object.values(rig.items).some(
        (item) => item.modelId === def.id && item.nodeId === nodeId,
      );
      if (alreadyOnNode) continue;
      const preview = previewInstallOnRig(rig, {
        modelId: def.id,
        archetypeId: archId,
        nodeId,
        mountId: arch.mountId,
        volumeCost: def.volumeCost,
        powerDraw: def.powerDraw,
      });
      installOnRig(
        rig,
        {
          modelId: def.id,
          archetypeId: archId,
          nodeId,
          mountId: arch.mountId,
          volumeCost: def.volumeCost,
          powerDraw: def.powerDraw,
          ...(preview.blockers.length > 0
            ? { replaceInstanceIds: preview.blockers.map((b) => b.instanceId) }
            : {}),
        },
        surgeryNow,
      );
    }
  }
  const physical = purchase?.part ? draft.parts[purchase.part] : undefined;
  if (physical) {
    physical.holder = "installed";
    physical.location = null;
  } else {
    const key = `body:${id}:${now}`;
    draft.parts[key] = {
      id: key,
      model: id,
      holder: "installed",
      location: null,
      condition: "intact",
      source: "初始已安装义体",
      at: now,
    };
  }
  const sideNote = armSide ? `（${ARM_SIDE_LABELS[armSide]}）` : "";
  notes.push(`${SLOT_LABELS[def.slot]}装上${def.name}${sideNote}`);
  if (def.slot === "arms" || def.slot === "legs") {
    emit.push({
      type: "health.limb",
      action: "fit",
      slot: def.slot,
      ...(resolvedArmSide ? { armSide: resolvedArmSide } : {}),
      name: def.name,
    });
  }
  if (purchase && purchase.price > 0) {
    emit.push({
      type: "money",
      delta: -purchase.price,
      reason: `安装义体：${def.name}`,
      ...(purchase.event ? { event: purchase.event } : {}),
    });
  }
  return { ok: true, notes, emit, signals: ["cyberware.changed"] };
}

export function remove(
  draft: Draft<CyberwareState>,
  id: string,
  catalog: ReadonlyMap<string, CyberwareDef>,
  now: number,
): ApplyOutcome {
  const removed = catalog.get(id);
  const name = removed?.name ?? id;
  const i = draft.installed.findIndex((c) => c.id === id);
  if (i < 0) return { ok: false, reason: `没有装着${name}` };
  if (removed && cyberwareExclusiveGroup(removed) === "armMount") {
    const sides = resolveArmSides(installedDefinitions(draft.installed, catalog));
    for (const entry of draft.installed) {
      const side = sides.get(entry.id);
      if (side) entry.armSide = side;
    }
  }
  draft.installed.splice(i, 1);
  if (draft.rig) {
    // 增量从 BodyRig 拆除对应型号实例，保留其他节点全部动态工况
    const toRemove = Object.values(draft.rig.items)
      .filter((item) => item.modelId === id)
      .map((item) => item.instanceId);
    for (const instId of toRemove) {
      removeFromRig(draft.rig, instId);
    }
  }
  const control = draft.behaviorChips?.[id];
  if (control && control.mode !== "off") {
    stopBehaviorChip(control, catalog.get(id), now);
  }
  for (const part of Object.values(draft.parts)) {
    if (part.holder === "installed" && part.model === id) part.holder = "player";
  }
  return {
    ok: true,
    notes: [`卸下${name}`],
    signals: ["cyberware.changed"],
  };
}

const BOOST_STRAIN_WINDOW = 60;

/** 开启可用主动爆发主驱（斯安威斯坦 / 狂暴）：同时推高核心热区，短时间连开触发反噬 */
export function applyBoost(
  draft: Draft<CyberwareState>,
  id: string,
  catalog: ReadonlyMap<string, CyberwareDef>,
  now: number,
  broken: readonly string[],
): ApplyOutcome {
  const def = catalog.get(id);
  const arch = def ? archetypeOf(resolveArchetypeId(def)) : undefined;
  const driveKind =
    def?.activeDrive ?? arch?.activeDrive ?? (def?.accelerator ? "sandevistan" : null);
  if (!def || !driveKind)
    return { ok: false, reason: `${def?.name ?? id}不是可主动开启的主驱义体` };
  if (!draft.installed.some((c) => c.id === id))
    return { ok: false, reason: `没有装着${def.name}` };
  if (broken.includes(id)) return { ok: false, reason: `${def.name}打坏了，修好前开不了` };
  if (!draft.rig) draft.rig = ensureBodyRig(draft, catalog);
  const rig = draft.rig;
  const rigInstances = Object.values(rig.items).filter((i) => i.modelId === id);
  if (rigInstances.length > 0 && !rigInstances.some((i) => isItemEffective(rig, i))) {
    const first = rigInstances[0];
    const node = first ? rig.nodes[first.nodeId] : undefined;
    if (first && !first.online) {
      return { ok: false, reason: `${def.name}当前处于供电休眠状态，请先在义体终端切换上线` };
    }
    if (node && rig.thermal[node.thermalZone] === "throttled") {
      return { ok: false, reason: `${def.name}所在热区处于热保护降频，须冷却后才能再次开启` };
    }
    return { ok: false, reason: `${def.name}当前不可用（受损或上级干线瘫痪）` };
  }
  rig.thermal.core = stepThermal(rig.thermal.core, 1);
  const prevRecent = (draft.boost?.recentAt ?? (draft.boost ? [draft.boost.lastAt] : [])).filter(
    (t) => now - t < BOOST_STRAIN_WINDOW && t <= now,
  );
  const recentAt = [...prevRecent, now];
  draft.boost = { id, lastAt: now, recentAt };
  if (recentAt.length >= 3) {
    if (driveKind === "berserk") {
      return {
        ok: true,
        notes: [
          `一小时内第 ${recentAt.length} 次强开${def.name}：肾上腺素与痛觉阻断反扑，肌肉痉挛、眼前发黑且核心热区升温`,
        ],
        emit: [
          {
            type: "humanity.sync",
            id: "berserk-crash",
            action: "set",
            stage: recentAt.length >= 4 ? "edge" : "unstable",
            symptom: "短时间内连续压榨狂暴中枢，出现脱力、肌肉震颤与暴躁失控前兆",
            reason: `短时间内连续开启${def.name}`,
          },
        ],
      };
    }
    return {
      ok: true,
      notes: [
        `一小时内第 ${recentAt.length} 次强开${def.name}：神经回路剧烈发烫，鼻血、耳鸣与视野重影袭来`,
      ],
      emit: [
        {
          type: "humanity.sync",
          id: "sandevistan-burn",
          action: "set",
          stage: recentAt.length >= 4 ? "edge" : "unstable",
          symptom: "短时间内连续压榨神经加速，出现鼻血、耳鸣与感官抽帧",
          reason: `短时间内连续开启${def.name}`,
        },
      ],
    };
  }
  if (recentAt.length === 2) {
    return {
      ok: true,
      notes: [
        `开启${def.name}（短时间内再次超频，${driveKind === "berserk" ? "胸口发烫、脉搏狂跳" : "太阳穴发烫、神经发紧"}，继续连开易诱发反噬）`,
      ],
    };
  }
  return {
    ok: true,
    notes: [
      driveKind === "berserk"
        ? `开启${def.name}；进入狂暴近战压制与痛觉阻断，期间无法精细举枪瞄准`
        : `开启${def.name}；持续使用的实际反应按设备、身体状态与现场条件记录`,
    ],
  };
}

/** 模型的 cyberware 指令 */
export function applyCyberware(
  draft: Draft<CyberwareState>,
  command: CyberwareCommand,
  ctx: SystemContext,
): ApplyOutcome {
  if (command.event !== undefined && draft.settled.includes(command.event))
    return { ok: false, reason: "这个义体交易事件已经结算过" };
  const result = quoteCyberware(serviceWorld(draft, ctx), ctx.data, command);
  if (!result.ok) return result;
  const q = result.quote;
  if (q.blocked) return { ok: false, reason: q.blocked };
  if (command.action === "repay") {
    const paid = applyDebt(
      draft,
      { type: "cyberware.debt", action: "repay", doc: q.doc, docName: q.docName },
      ctx,
    );
    if (!paid.ok) return paid;
    if (command.event) draft.settled.push(command.event);
    return {
      ...paid,
      emit: [...(paid.emit ?? []), { type: "money", delta: -q.cash, reason: "还清义体欠款" }],
    };
  }
  let sequence = 1;
  while (draft.services[`service:${q.doc}:${sequence}`]) sequence += 1;
  const id = `service:${q.doc}:${sequence}`;
  const begun = beginService(draft, command, q, ctx, id);
  if (!begun.ok) return begun;
  const done = command.action === "buy" ? { ok: true as const } : finishService(draft, id, ctx);
  if (!done.ok) return done;
  if (command.event) draft.settled.push(command.event);
  return {
    ...done,
    emit: [...(begun.emit ?? []), ...("emit" in done ? (done.emit ?? []) : [])],
    notes: [...(begun.notes ?? []), ...("notes" in done ? (done.notes ?? []) : [])],
  };
}

/** 赊账和还钱：赊账记一条期限，还清时把期限标成办完 */
export function applyDebt(
  draft: Draft<CyberwareState>,
  command: RipperdocDebtCommand,
  ctx: SystemContext,
): ApplyOutcome {
  const now = ctx.now;
  if (command.action === "repay") {
    const debts = draft.debts.filter((d) => d.doc === command.doc);
    if (!debts.length) return { ok: false, reason: `不欠${command.docName}的钱` };
    draft.debts = draft.debts.filter((d) => d.doc !== command.doc);
    return {
      ok: true,
      notes: [`还清欠${command.docName}的 ${debts.reduce((sum, d) => sum + d.amount, 0)} 欧元`],
      emit: debts.flatMap((debt) => {
        const deadline = ctx
          .read<WorldClockState>("world")
          .deadlines.find((d) => d.id === debt.deadline);
        return deadline?.handledAt === null
          ? [{ type: "deadline", action: "handle", id: deadline.id }]
          : [];
      }),
    };
  }
  if (command.amount === undefined) return { ok: false, reason: "赊账要写金额" };
  const due = command.due ?? null;
  const deadline =
    due === null ? null : `ripperdoc-debt-${command.doc}-${now}-${draft.debts.length + 1}`;
  draft.debts.push({
    doc: command.doc,
    docName: command.docName,
    amount: command.amount,
    due,
    deadline,
  });
  return {
    ok: true,
    notes: [
      `向${command.docName}赊了 ${command.amount} 欧元${due === null ? "，未约定还款期限" : `，于游戏分钟 ${due} 前归还`}`,
    ],
    emit:
      due === null
        ? []
        : [
            {
              type: "deadline",
              action: "add",
              id: deadline,
              label: `还${command.docName} ${command.amount} 欧元${command.item ? `（${command.item}的尾款）` : ""}`,
              due,
            },
          ],
  };
}
