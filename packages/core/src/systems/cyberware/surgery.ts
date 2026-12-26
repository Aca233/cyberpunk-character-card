import type { Command } from "../../kernel/system";
import type { HealthInternal } from "../health/schema";
import type { SyncHumanity } from "../humanity/schema";
import type { Npc } from "../npc/schema";
import { installConstraints, nativeLimbFrame, resolveSurgeryPlan } from "./anatomy/engine";
import type { BodyRig, InstalledItem, SurgeryTier } from "./anatomy/schema";
import {
  buildRigFromInstalled,
  expandMountedModels,
  resolveAllowedNodes,
  resolveArchetypeId,
  resolveDefaultNodes,
  resolveMountId,
} from "./anatomy/sync";
import { archetypeOf } from "./catalog";
import type { CyberwareDef, CyberwareState, CyberwareTerms, Ripperdoc } from "./schema";

/** 同伴的术前报价与下单使用同一棵解剖树，不能借用玩家自己的基座。 */
export function companionRig(
  npc: Pick<Npc, "rig" | "body">,
  catalog: ReadonlyMap<string, CyberwareDef>,
) {
  if (npc.rig) return npc.rig;
  const definitions = new Map(catalog);
  for (const custom of npc.body?.cyberwareDefs ?? []) {
    if (!definitions.has(custom.id)) definitions.set(custom.id, custom);
  }
  return buildRigFromInstalled(
    expandMountedModels(npc.body?.cyberware ?? [], npc.body?.cyberwareMounts),
    definitions,
  );
}

/** 同步装配完成后的实际肢体状态，原位换件不产生虚假的缺肢。 */
export function limbChanges(
  rig: BodyRig,
  removed: readonly InstalledItem[],
  installed?: InstalledItem,
  name?: string,
): Command[] {
  const changes: HealthInternal[] = [];
  for (const item of removed) {
    const limb = nativeLimbFrame(item);
    if (limb && rig.nodes[item.nodeId]?.tissueState === "amputated")
      changes.push({ type: "health.limb", action: "remove", ...limb });
  }
  const fitted = installed && nativeLimbFrame(installed);
  if (fitted) changes.push({ type: "health.limb", action: "fit", ...fitted, name });
  return changes;
}

/** 服务占用半开区间，允许无耗时交易和相邻排期。 */
export function providerBusy(
  state: CyberwareState,
  provider: string,
  start: number,
  minutes: number,
  except?: string,
): boolean {
  return (
    minutes > 0 &&
    Object.values(state.services).some(
      (s) =>
        s.id !== except &&
        s.provider === provider &&
        (s.status === "booked" || s.status === "active") &&
        s.scheduledAt < start + minutes &&
        s.endsAt > start,
    )
  );
}

export function majorAftercare(name: string, endsAt: number) {
  return {
    type: "health.recovery",
    until: endsAt + 12 * 60,
    note: `刚完成${name}侵入式安装，12 小时内手术切口与神经接口仍在适应期`,
  } satisfies HealthInternal;
}

export function surgeryDuration(tier: SurgeryTier, doc: Ripperdoc): number {
  switch (tier) {
    case "modular":
      return 15;
    case "outpatient":
      return doc.serviceMinutes.install;
    case "major":
      return 180;
    case "transplant":
      return 480;
  }
}

/** 交易每次只交付一件实物。先按明确位置校验，否则优先同型号的默认空位，不挤走未授权的旧件。 */
export function planSingleInstall(
  rig: BodyRig,
  def: CyberwareDef,
  { nodeId, armSide, replace }: Pick<CyberwareTerms, "nodeId" | "armSide" | "replace">,
) {
  const reject = (reason: string) => ({ ok: false as const, reason });
  const archetypeId = resolveArchetypeId(def);
  const arch = archetypeOf(archetypeId);
  if (!arch) return reject(`未知义体原型 ${archetypeId}`);
  const mountId = resolveMountId(def);
  const allowedNodes = resolveAllowedNodes(def);
  const items = Object.values(rig.items);
  const old = replace ? items.filter((i) => i.modelId === replace) : [];
  if (replace && old.length !== 1) return reject("请在已装列表中选择具体挂点拆换");
  const previous = old[0];
  if (armSide === "both") return reject("一件实物只能安装在一侧，双侧请分别购买和安装");
  const arm = armSide ? `${armSide}_arm` : undefined;
  const requested = nodeId ?? arm ?? previous?.nodeId;
  if ((arm && requested !== arm) || (previous && previous.nodeId !== requested))
    return reject("指定换件或手术侧别与目标部位不符");
  const allowed = allowedNodes.includes("*") ? Object.keys(rig.nodes) : allowedNodes;
  const candidates = requested ? [requested] : new Set([...resolveDefaultNodes(def), ...allowed]);
  let issue: string | undefined;
  for (const target of candidates) {
    if (!allowed.includes(target)) continue;
    if (items.some((i) => i.nodeId === target && i.modelId === def.id)) {
      issue ??= `${rig.nodes[target]?.label ?? target}已经装着${def.name}`;
      continue;
    }
    const spec = {
      modelId: def.id,
      archetypeId,
      nodeId: target,
      mountId,
      allowedNodes,
      volumeCost: def.volumeCost,
    };
    const { block, blockers } = installConstraints(rig, spec);
    if (block) {
      issue ??= block;
      continue;
    }
    if (previous && !blockers.some((item) => item.instanceId === previous.instanceId))
      return reject("指定换下的旧件不是此挂点的冲突件，不能折抵或拆除");
    if (blockers.some((i) => i.instanceId !== previous?.instanceId)) {
      issue ??= `「${rig.nodes[target]?.label ?? target}」有其他组件占用，请在挂点界面确认拆换`;
      continue;
    }
    const mount = rig.nodes[target]?.mounts[mountId];
    return {
      ok: true as const,
      nodeId: target,
      tier: resolveSurgeryPlan(rig, target, mount, arch).surgeryTier,
    };
  }
  return reject(issue ?? `${def.name}不适配指定部位`);
}

export function fbcRecoveryNote(name: string): string {
  return `刚完成全身义体（${name}）换壳手术，72 小时内处于神经排异适应期，剧烈对抗易发失调与幻视`;
}

export function fbcSymptom(name: string): SyncHumanity {
  return {
    type: "humanity.sync",
    id: "chrome-overload",
    action: "set",
    stage: "unstable",
    symptom: `全身义体（${name}）带来持续肢体异化与感官剥离，需休养与压制`,
    reason: `完成全身义体机架「${name}」改造`,
  };
}

/** 完成换壳后从手术结束时刻起算适应期，新机架同时补齐四肢。 */
export function fbcAftercare(name: string, endsAt: number): Command[] {
  return [
    { type: "health.recovery", until: endsAt + 72 * 60, note: fbcRecoveryNote(name) },
    fbcSymptom(name),
    { type: "health.limb", action: "fit", slot: "arms", armSide: "both", name },
    { type: "health.limb", action: "fit", slot: "legs", armSide: "both", name },
  ] satisfies (HealthInternal | SyncHumanity)[];
}
