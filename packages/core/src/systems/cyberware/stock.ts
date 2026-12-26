import type { Draft } from "immer";
import type { SystemContext } from "../../kernel/system";
import type { Npc } from "../npc/schema";
import { merchantAt, type WorldClockState } from "../world";
import type { InstalledItem } from "./anatomy/schema";
import { ripperdocList } from "./apply";
import {
  type ClinicState,
  type CyberwareDef,
  type CyberwarePart,
  type CyberwareState,
  CyberwareStateSchema,
  type Ripperdoc,
} from "./schema";
import { companionRig } from "./surgery";

/** 未单独指定人员时，诊所 ID 同时作为默认医生的人物身份。 */
export function initialClinicStaff(doc: Ripperdoc): string[] {
  return [
    ...(doc.keeperNpc ? [doc.keeperNpc] : doc.serviceNpcs.length ? [] : [doc.id]),
    ...doc.serviceNpcs,
  ];
}

/** 初始与当前登记人员可引用诊所身份；实际接诊仍只检查当前 staff。 */
export function clinicIdentityIds(
  doc: Ripperdoc,
  state: Pick<CyberwareState, "clinics">,
): string[] {
  return [...new Set([...initialClinicStaff(doc), ...(state.clinics[doc.id]?.staff ?? [])])];
}

export function initialClinic(doc: Ripperdoc, now: number): ClinicState {
  return {
    definition: doc,
    stock: { ...Object.fromEntries(doc.shelf.map((id) => [id, 1])), ...doc.initialStock },
    initializedAt: now,
    revision: 0,
    open: true,
    reason: "初始经营状态",
    staff: initialClinicStaff(doc),
    equipment: [...doc.equipment],
  };
}

export function clinicState(state: CyberwareState, doc: Ripperdoc, now: number): ClinicState {
  return state.clinics[doc.id] ?? initialClinic(doc, now);
}

export function ensureClinic(draft: Draft<CyberwareState>, doc: Ripperdoc, now: number) {
  draft.clinics[doc.id] ??= initialClinic(doc, now);
  return draft.clinics[doc.id] as Draft<ClinicState>;
}

export function visitClinics(draft: Draft<CyberwareState>, ctx: SystemContext) {
  const location = ctx.read<WorldClockState>("world").location;
  for (const doc of ripperdocList(ctx.data)) {
    if (merchantAt(ctx.data, doc.id, doc.location, location)) ensureClinic(draft, doc, ctx.now);
  }
}

/** 未安装实物保留独立身份；同型号批量现货在交付时才分出一件。 */
export function partId(state: CyberwareState, model: string): string {
  let i = 1;
  while (state.parts[`chrome:${model}:${i}`]) i += 1;
  return `chrome:${model}:${i}`;
}

/** 同款可分别安装在不同节点，实物随具体实例流转。 */
export function bindRigPart(part: CyberwarePart, item: InstalledItem) {
  part.holder = "installed";
  part.location = null;
  part.instanceId = item.instanceId;
}

/** 其它途径改变人物装配时，实物仍归本人，不能残留旧挂点或转移给玩家。 */
export function syncCompanionParts(
  state: CyberwareState,
  npc: Pick<Npc, "id" | "body" | "rig">,
  catalog: ReadonlyMap<string, CyberwareDef>,
) {
  const bound = Object.values(state.parts).filter((p) => p.holder === npc.id && p.companionNode);
  if (!bound.length) return;
  const items = Object.values(companionRig(npc, catalog).items);
  for (const part of bound) {
    const item = items.find(
      (item) => item.nodeId === part.companionNode && item.modelId === part.model,
    );
    if (item) part.instanceId = item.instanceId;
    else {
      delete part.instanceId;
      delete part.companionNode;
    }
  }
}

/** 每个拆下的实例只交还一件实物，保留原 id。开局预装件可能只有节点标识或尚无实物记录。 */
export function releaseRigPart(
  draft: Draft<CyberwareState>,
  item: InstalledItem,
  now: number,
  source: string,
  companion?: string,
): CyberwarePart {
  const installed = Object.values(draft.parts).filter(
    (part) =>
      part.holder === (companion ?? "installed") &&
      part.model === item.modelId &&
      (!companion || part.companionNode === item.nodeId),
  );
  const original =
    installed.find((part) => companion || part.instanceId === item.instanceId) ??
    installed.find(
      (part) => !part.instanceId && part.id.startsWith(`body:${item.modelId}:${item.nodeId}:`),
    ) ??
    installed.find(
      (part) =>
        !part.instanceId &&
        (!part.id.startsWith(`body:${item.modelId}:`) ||
          part.id === `body:${item.modelId}:${part.at}`),
    );
  const id = original?.id ?? partId(draft, item.modelId);
  const part: CyberwarePart = {
    id,
    model: item.modelId,
    holder: item.integrity === "destroyed" ? "scrapped" : "player",
    location: null,
    condition:
      item.integrity === "destroyed"
        ? "scrapped"
        : item.integrity === "intact"
          ? "intact"
          : "damaged",
    source,
    at: now,
  };
  draft.parts[id] = part;
  return part;
}

function clinicParts(
  state: CyberwareState,
  doc: Ripperdoc,
  model: string,
  data: Readonly<Record<string, unknown>>,
) {
  return Object.values(state.parts).filter(
    (part) =>
      part.model === model &&
      part.holder === doc.id &&
      !part.instanceId &&
      part.condition === "intact" &&
      (part.location === null || merchantAt(data, doc.id, doc.location, part.location)),
  );
}

/** 与现货报价使用同一筛选条件。先交付独立实物，没有散件时才从批量库存分出一件。 */
export function takeClinicPart(
  draft: Draft<CyberwareState>,
  doc: Ripperdoc,
  model: string,
  ctx: SystemContext,
): CyberwarePart | undefined {
  const [existing] = clinicParts(draft, doc, model, ctx.data);
  const count = clinicState(draft, doc, ctx.now).stock[model] ?? 0;
  if (!existing && count < 1) return undefined;
  const clinic = ensureClinic(draft, doc, ctx.now);
  clinic.revision += 1;
  if (existing) {
    existing.holder = "player";
    existing.location = null;
    return existing;
  }
  clinic.stock[model] = count - 1;
  const id = partId(draft, model);
  const part: CyberwarePart = {
    id,
    model,
    holder: "player",
    location: null,
    condition: "intact",
    source: `${doc.name}已交付现货`,
    at: ctx.now,
  };
  draft.parts[id] = part;
  return part;
}

export function actualStock(
  state: CyberwareState,
  doc: Ripperdoc,
  model: string,
  now: number,
  data: Readonly<Record<string, unknown>> = {},
  stock = clinicState(state, doc, now).stock,
) {
  return (stock[model] ?? 0) + clinicParts(state, doc, model, data).length;
}

const definitionData = new WeakMap<
  CyberwareState,
  WeakMap<object, Readonly<Record<string, unknown>>>
>();

/** Only saved catalog definitions extend static data. Operational facts use explicit application queries. */
export function withClinicDefinitions(
  state: CyberwareState,
  data: Readonly<Record<string, unknown>>,
) {
  let byData = definitionData.get(state);
  if (!byData) {
    byData = new WeakMap();
    definitionData.set(state, byData);
  }
  const cached = byData.get(data);
  if (cached) return cached;
  const normalized = CyberwareStateSchema.parse(state);
  const definitions = new Map(ripperdocList(data).map((doc) => [doc.id, doc]));
  for (const { definition } of Object.values(normalized.clinics)) {
    const current = definitions.get(definition.id);
    // 保留存档中的经营条款；静态供货表仅用于下一次周期补货。
    definitions.set(
      definition.id,
      current
        ? {
            ...definition,
            shelf: current.shelf,
            initialStock: current.initialStock,
          }
        : definition,
    );
  }
  const next = {
    ...data,
    ripperdocs: [...definitions.values()],
  };
  byData.set(data, next);
  return next;
}
