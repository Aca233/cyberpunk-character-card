import type { Draft } from "immer";
import type { SystemContext } from "../../kernel/system";
import { merchantAt, type WorldClockState } from "../world";
import { ripperdocList } from "./apply";
import {
  type ClinicState,
  type CyberwareState,
  CyberwareStateSchema,
  type Ripperdoc,
} from "./schema";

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

export function actualStock(
  state: CyberwareState,
  doc: Ripperdoc,
  model: string,
  now: number,
  data: Readonly<Record<string, unknown>> = {},
  stock = clinicState(state, doc, now).stock,
) {
  const loose = Object.values(state.parts).filter(
    (part) =>
      part.model === model &&
      part.holder === doc.id &&
      part.condition === "intact" &&
      (part.location === null || merchantAt(data, doc.id, doc.location, part.location)),
  ).length;
  return (stock[model] ?? 0) + loose;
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
  for (const clinic of Object.values(normalized.clinics))
    definitions.set(clinic.definition.id, clinic.definition);
  const next = {
    ...data,
    ripperdocs: [...definitions.values()],
  };
  byData.set(data, next);
  return next;
}
