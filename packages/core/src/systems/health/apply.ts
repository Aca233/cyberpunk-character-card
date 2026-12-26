import type { Draft } from "immer";
import type { ApplyOutcome, Command, SystemContext, TimeSpan } from "../../kernel/system";
import { type DamageTier, rulingFact } from "../../shared/physical";
import { cyberwareCatalog, ensureBodyRig, nativeLimbFrame } from "../cyberware";
import type { CyberwareState } from "../cyberware/schema";
import {
  availableQuickSupply,
  evaluateHealingUse,
  healingTierOf,
  type InventoryState,
} from "../inventory/schema";
import { INJURY_HEAL_MINUTES, injuryOf, injuryRecovered } from "./injuries";
import {
  BODY_PART_LABELS,
  type BodyPart,
  type CombatInjurySource,
  type Condition,
  type DamageCommand,
  type HealCommand,
  type HealthConditionCommand,
  type HealthInternal,
  type HealthState,
  type Injury,
  LIMB_LABELS,
  type Limb,
  LimbSchema,
  limbSlot,
  type WoundSlot,
} from "./schema";

type Health = Draft<HealthState>;

export { INJURY_HEAL_MINUTES } from "./injuries";
export const DAMAGE_LABELS: Readonly<Record<DamageTier, string>> = {
  graze: "擦伤",
  heavy: "重创",
  lethal: "致命伤",
};
export const CONDITION_LABELS: Readonly<Record<Condition, string>> = {
  up: "正常",
  down: "倒下",
  dying: "濒死",
  dead: "死亡",
};
export type WoundTag = "none" | "light" | "severe" | "zero";

/** 展示阶段由实际创口和失能事实决定；它不参与伤害结算。 */
export function woundSlotOf(
  state: Pick<HealthState, "condition" | "injuries" | "lostLimbs">,
): WoundSlot {
  if (state.condition !== "up") return 4;
  if (state.lostLimbs.length || state.injuries.some((i) => i.tier === "lethal")) return 3;
  if (state.injuries.some((i) => i.tier === "heavy")) return 2;
  return state.injuries.length ? 1 : 0;
}
export function woundTag(
  state: Pick<HealthState, "condition" | "injuries" | "lostLimbs">,
): WoundTag {
  const slot = woundSlotOf(state);
  return slot === 4 ? "zero" : slot === 3 ? "severe" : slot === 2 ? "light" : "none";
}
/** 固定界面的健康指示条，仅作读出，绝不反向决定人物状态。 */
export function healthDisplay(state: Pick<HealthState, "condition" | "injuries" | "lostLimbs">) {
  const marks = [100, 90, 50, 20, 0] as const;
  return { hp: marks[woundSlotOf(state)], max: 100 };
}
const ok = (...notes: string[]): ApplyOutcome => ({ ok: true, notes });
const fail = (reason: string): ApplyOutcome => ({ ok: false, reason });

function damageRulingError(
  draft: Health,
  tier: DamageTier,
  ruling: ReturnType<typeof rulingFact>,
  origin: string | null,
): string | null {
  if (!ruling) return null;
  if (ruling.harm === "none") return "现场裁决未确认受伤，不能登记伤势";
  if (origin && draft.injuries.some((injury) => injury.origin === origin))
    return "这个事件的同一处伤已经登记";
  const rank = { graze: 0, heavy: 1, lethal: 2 };
  return rank[tier] > rank[ruling.harm] ? "伤势超出现场裁决确认的范围" : null;
}

function injuryOrigin(ctx: SystemContext, part: BodyPart | null, cause: string): string | null {
  const ruling = rulingFact(ctx.facts);
  if (!ruling) return null;
  const event =
    typeof ctx.facts.settlementEventId === "string" ? ctx.facts.settlementEventId : null;
  return JSON.stringify([ruling.id, event, part, cause.trim()]);
}

function recordInjury(
  draft: Health,
  entry: {
    part: BodyPart | null;
    tier: DamageTier;
    cause: string;
    now: number;
    source?: "injury" | "combat";
    id?: string;
    origin: string | null;
    combatSource?: CombatInjurySource;
  },
): Injury {
  const id = entry.id ?? `injury-${draft.nextInjuryId++}`;
  const injury: Injury = {
    id,
    part: entry.part,
    tier: entry.tier,
    cause: entry.cause,
    at: entry.now,
    healsAt: entry.tier === "graze" ? entry.now + INJURY_HEAL_MINUTES.graze : null,
    treated: false,
    source: entry.source ?? "injury",
    origin: entry.origin,
    ...(entry.combatSource ? { combatSource: entry.combatSource } : {}),
  };
  draft.injuries.push(injury);
  if (entry.tier === "lethal") {
    draft.condition = "dying";
    draft.stabilizedBy = null;
  }
  return injury;
}

/** 伤害严重度已经过现场裁决；不再按护甲统一降档，也不扣抽象生命值。 */
export function applyDamage(
  draft: Health,
  command: DamageCommand,
  ctx: SystemContext,
): ApplyOutcome {
  if (draft.condition === "dead") return fail("角色已经死亡");
  const ruling = rulingFact(ctx.facts);
  const part = command.part ?? command.limb ?? null;
  const origin = injuryOrigin(ctx, part, command.reason);
  const rulingError = damageRulingError(draft, command.tier, ruling, origin);
  if (rulingError) return fail(rulingError);
  if (command.limb && (command.tier !== "lethal" || ruling?.limb !== true)) {
    return fail("断肢需要裁决已确认的直接断肢危险和致命损伤");
  }
  recordInjury(draft, { part, tier: command.tier, cause: command.reason, now: ctx.now, origin });
  const notes = [
    `${part ? BODY_PART_LABELS[part] : "身体"}${DAMAGE_LABELS[command.tier]}：${command.reason}`,
  ];
  const emit: Command[] = [];
  if (command.limb) {
    const limbOutcome = loseLimb(draft, command.limb, ctx);
    notes.push(limbOutcome.note);
    if (limbOutcome.emit) emit.push(...limbOutcome.emit);
  }
  return emit.length > 0 ? { ok: true, notes, emit } : ok(...notes);
}
function loseLimb(
  draft: Health,
  limb: Limb,
  ctx: SystemContext,
): { readonly note: string; readonly emit?: Command[] } {
  const cyber = ctx.read<CyberwareState>("cyberware");
  const catalog = cyberwareCatalog(ctx.data);
  const rig = ensureBodyRig(cyber, catalog);
  const nodeId = limb.replace("-", "_");
  const part = Object.values(rig.items).find(
    (item) => item.nodeId === nodeId && nativeLimbFrame(item),
  );
  if (part && part.integrity !== "destroyed" && rig.nodes[nodeId]?.tissueState !== "amputated") {
    const name = catalog.get(part.modelId)?.name ?? part.modelId;
    return {
      note: `${LIMB_LABELS[limb]}的${name}损坏，修复前失去对应能力`,
      emit: [
        {
          type: "cyberware.damage",
          id: part.modelId,
          instanceId: part.instanceId,
          broken: true,
          name,
        },
      ],
    };
  }
  if (!draft.lostLimbs.includes(limb)) draft.lostLimbs.push(limb);
  return {
    emit: [
      {
        type: "cyberware.patch",
        patch: { op: "amputate", nodeId, reason: `失去${LIMB_LABELS[limb]}` },
      },
    ],
    note: `失去${LIMB_LABELS[limb]}，对应抓握、支撑或移动能力受限，需救治并安装义肢`,
  };
}
export function applyLimb(
  draft: Health,
  command: Extract<HealthInternal, { type: "health.limb" }>,
): ApplyOutcome {
  const side = command.armSide ?? "both";
  const matches = (limb: Limb) =>
    limbSlot(limb) === command.slot && (side === "both" || limb.startsWith(`${side}-`));
  if (command.action === "remove") {
    const missing = LimbSchema.options.filter(
      (limb) => matches(limb) && !draft.lostLimbs.includes(limb),
    );
    draft.lostLimbs.push(...missing);
    return ok(...missing.map((limb) => `卸下主架后${LIMB_LABELS[limb]}缺失，需重新装配义肢`));
  }
  const fixed = draft.lostLimbs.filter(matches);
  draft.lostLimbs = draft.lostLimbs.filter((limb) => !matches(limb));
  return ok(
    ...(fixed.length
      ? [`装上${command.name ?? "义肢"}，补上${fixed.map((l) => LIMB_LABELS[l]).join("、")}`]
      : []),
  );
}
export function applyRecovery(
  draft: Health,
  command: Extract<HealthInternal, { type: "health.recovery" }>,
): ApplyOutcome {
  if (draft.recoveryUntil != null && command.until < draft.recoveryUntil) return ok();
  draft.recoveryUntil = command.until;
  draft.recoveryNote = command.note;
  return ok();
}
export function applyHit(
  draft: Health,
  command: Extract<HealthInternal, { type: "health.hit" }>,
  ctx: SystemContext,
): ApplyOutcome {
  if (draft.condition === "dead") return fail("角色已经死亡");
  if (command.injuryId && draft.injuries.some((i) => i.id === command.injuryId))
    return fail("这处伤已经登记");
  const ruling = command.source === "injury" ? undefined : rulingFact(ctx.facts);
  const origin = ruling ? injuryOrigin(ctx, command.part ?? null, command.reason) : null;
  const rulingError = damageRulingError(draft, command.tier, ruling, origin);
  if (rulingError) return fail(rulingError);
  recordInjury(draft, {
    part: command.part ?? null,
    tier: command.tier,
    cause: command.reason,
    now: ctx.now,
    source: command.source ?? "combat",
    origin,
    ...(command.injuryId ? { id: command.injuryId } : {}),
    ...(command.combatSource ? { combatSource: command.combatSource } : {}),
  });
  return ok(
    `${command.part ? BODY_PART_LABELS[command.part] : "身体"}${DAMAGE_LABELS[command.tier]}：${command.reason}`,
  );
}
export function applyCondition(
  draft: Health,
  command: HealthConditionCommand,
  ctx: SystemContext,
): ApplyOutcome {
  if (draft.condition === "dead") return fail("角色已经死亡");
  const ruling = rulingFact(ctx.facts);
  if (!ruling || ruling.condition !== command.condition)
    return fail("现场裁决未确认这一生命状态后果，不能登记倒下、濒死或死亡");
  if (draft.stabilizedBy === ruling.id)
    return fail("本轮已经稳定生命体征，不能复用获救前的旧裁决登记失能或死亡");
  if (command.condition !== "down" && ruling.harm !== "lethal")
    return fail("濒死或死亡需要现场裁决确认的致命后果");
  if (command.condition === "down" && draft.condition === "dying")
    return fail("角色仍在濒死，必须实际获救或接受医疗稳定，不能改记为普通倒下");
  if (draft.condition === command.condition) return ok();
  if (command.condition === "dead") return die(draft, command.reason);
  draft.condition = command.condition;
  return ok(`角色${CONDITION_LABELS[command.condition]}：${command.reason}`);
}
export function treatInjury(
  draft: Health,
  id: string,
  now: number,
  rulingId?: string,
): ApplyOutcome {
  const injury = injuryOf(draft, id);
  if (!injury) return fail(`找不到伤处 ${id}`);
  injury.treated = true;
  injury.deteriorated = false;
  injury.stabilizedUntil = null;
  injury.healsAt ??= now + INJURY_HEAL_MINUTES[injury.tier];
  if (
    injury.tier === "lethal" &&
    draft.condition === "dying" &&
    !draft.injuries.some((i) => i.tier === "lethal" && !i.treated)
  ) {
    draft.condition = "up";
    draft.stabilizedBy = rulingId ?? null;
  }
  return {
    ok: true,
    notes: [`已处理${injury.part ? BODY_PART_LABELS[injury.part] : "伤口"}，创口仍需恢复`],
  };
}
function atMedicalVenue(location: string | null, data: Readonly<Record<string, unknown>>): boolean {
  if (!location) return false;
  if (Array.isArray(data.ripperdocs)) {
    for (const row of data.ripperdocs) {
      if (typeof row === "object" && row !== null) {
        const r = row as { id?: unknown; location?: unknown };
        if (r.location === location || r.id === location) return true;
      }
    }
  }
  if (Array.isArray(data.locations)) {
    for (const row of data.locations) {
      if (typeof row === "object" && row !== null) {
        const r = row as { id?: unknown; name?: unknown; kind?: unknown };
        if (r.id !== location) continue;
        const text = `${String(r.id ?? "")} ${String(r.name ?? "")} ${String(r.kind ?? "")}`;
        if (/clinic|ripper|hospital|med|诊所|义体医生|医院|医务/i.test(text)) return true;
      }
    }
  }
  if (Array.isArray(data.merchantSites)) {
    for (const row of data.merchantSites) {
      if (typeof row === "object" && row !== null) {
        const r = row as { location?: unknown; kind?: unknown; services?: unknown };
        if (r.location !== location) continue;
        if (r.kind === "ripperdoc" || r.kind === "clinic" || r.kind === "med") return true;
        if (Array.isArray(r.services) && r.services.includes("medical")) return true;
      }
    }
  }
  return false;
}

function equippedHealingProfile(
  inventory: InventoryState,
  data: Readonly<Record<string, unknown>>,
): {
  readonly name: string;
  readonly tier: "light" | "heavy" | "trauma";
  readonly healPercent?: number | undefined;
} {
  const rawId = inventory.healing?.id;
  if (!rawId) return { name: "医疗针", tier: "light" };
  const objDef = inventory.objects[rawId]?.definition;
  let healPercent: number | undefined = objDef?.healPercent;
  let name = objDef?.name ?? rawId;
  if (healPercent === undefined && Array.isArray(data.items)) {
    const baseId = inventory.objects[rawId]?.baseId ?? rawId;
    for (const row of data.items) {
      if (typeof row === "object" && row !== null && (row as { id?: unknown }).id === baseId) {
        const r = row as { name?: unknown; healPercent?: unknown };
        if (typeof r.name === "string") name = r.name;
        if (typeof r.healPercent === "number") healPercent = r.healPercent;
        break;
      }
    }
  }
  const tier = healingTierOf(healPercent);
  return { name, tier, healPercent };
}

export function applyHeal(
  draft: Health,
  command: HealCommand,
  ctx: SystemContext,
  options: { readonly paidMedical?: boolean } = {},
): ApplyOutcome {
  if (draft.condition === "dead") return fail("角色已经死亡");
  if (command.source === "maxdoc") {
    const inventory = ctx.read<InventoryState>("inventory");
    if (!availableQuickSupply(inventory, "healing")) return fail("没有可用医疗针，需要实际补给");
    const med = equippedHealingProfile(inventory, ctx.data);
    const blocked = evaluateHealingUse(draft, med);
    if (blocked) return fail(blocked);
    const suppressMinutes = med.tier === "trauma" ? 240 : med.tier === "heavy" ? 180 : 120;
    draft.painSuppressed = true;
    draft.painSuppressedUntil = Math.max(draft.painSuppressedUntil ?? 0, ctx.now + suppressMinutes);
    const notes: string[] = [];
    if (med.tier === "trauma") {
      for (const inj of draft.injuries) {
        if (!inj.treated && (inj.tier === "heavy" || inj.tier === "lethal")) {
          inj.deteriorated = false;
          inj.stabilizedUntil = Math.max(inj.stabilizedUntil ?? 0, ctx.now + 8 * 60);
        }
      }
      if (draft.condition === "down") {
        draft.condition = "up";
        draft.stabilizedBy = rulingFact(ctx.facts)?.id ?? null;
      }
      notes.push(
        `注射高阶急救剂「${med.name}」：强效止痛（4 小时）并临时稳住重伤/致命出血（8 小时窗口），但深层创口仍需尽快上诊所手术`,
      );
    } else if (med.tier === "heavy") {
      for (const inj of draft.injuries) {
        if (!inj.treated && inj.tier === "heavy") {
          inj.deteriorated = false;
          inj.stabilizedUntil = Math.max(inj.stabilizedUntil ?? 0, ctx.now + 6 * 60);
        }
      }
      notes.push(
        `使用军用急救剂「${med.name}」：强力止痛（3 小时）并临时压住重伤渗血（6 小时内延缓恶化），仍需找医生清创缝合`,
      );
    } else {
      notes.push(
        `使用基础急救喷雾「${med.name}」：暂时镇痛稳住浅伤（2 小时），重伤与致命创口仍存在恶化风险`,
      );
    }
    return {
      ok: true,
      notes,
      emit: [{ type: "inventory.spend", slot: "healing" }],
    };
  }
  if (command.source === "ripperdoc") {
    if (!options.paidMedical) {
      if (ctx.facts.inCombat === true) {
        return fail("交战中无法接受诊所清创救治，请先脱离战斗或呼叫救援");
      }
      const world = ctx.read<{ location?: string | null }>("world");
      if (!atMedicalVenue(world?.location ?? null, ctx.data)) {
        return fail(
          "当前不在义体医生诊所或医疗机构，无法凭空清创救治；请前往诊所付费看伤或使用随身急救品",
        );
      }
    }
    const untreated = draft.injuries.filter((i) => !i.treated);
    const wasDisabled = draft.condition !== "up";
    if (!wasDisabled && untreated.length === 0) {
      return ok("目前没有需要医生清创处理的伤势");
    }
    const rulingId = rulingFact(ctx.facts)?.id;
    for (const injury of draft.injuries) treatInjury(draft, injury.id, ctx.now, rulingId);
    if (wasDisabled) {
      draft.condition = "up";
      draft.stabilizedBy = rulingId ?? null;
    }
    return {
      ok: true,
      notes: ["医生完成清创和稳定处理，伤口进入恢复期；断肢和损坏义体仍需专门处理"],
    };
  }
  return ok("休整为恢复提供条件；现存伤口按恢复时间愈合，重伤仍需救治");
}
export function revive(draft: Health, now: number, rulingId?: string): ApplyOutcome {
  if (draft.condition !== "dying" && draft.condition !== "down")
    return fail(`角色${CONDITION_LABELS[draft.condition]}，不需要救治`);
  for (const injury of draft.injuries)
    if (injury.tier === "lethal") treatInjury(draft, injury.id, now, rulingId);
  draft.condition = "up";
  draft.stabilizedBy = rulingId ?? null;
  const remainingHeavy = draft.injuries.filter((i) => i.tier === "heavy" && !i.treated).length;
  return {
    ok: true,
    notes: [
      remainingHeavy > 0
        ? `救援稳定了生命体征，但尚有 ${remainingHeavy} 处重创未清创，需尽快前往诊所处理`
        : "救援稳定了生命体征，具体伤势仍在恢复中",
    ],
  };
}
export function die(draft: Health, reason: string): ApplyOutcome {
  if (draft.condition === "dead") return fail("角色已经死亡");
  draft.condition = "dead";
  return { ok: true, notes: [`角色死亡：${reason}`], signals: ["health.died"] };
}
const HEAVY_DETERIORATE_MINUTES = 12 * 60;
const LETHAL_BLEEDOUT_MINUTES = 30;

/** 只有浅伤或已治疗且到了恢复时间的伤口会愈合；未清创的重伤/致命伤随时间会真实恶化或失血休克。 */
export function recoverInjuries(draft: Health, span: TimeSpan): void {
  if (draft.condition === "dead") return;
  draft.injuries = draft.injuries.filter((injury) => {
    if (!injuryRecovered(injury, span.to)) return true;
    if (injury.combatSource && injury.part !== null && injury.tier !== "graze") {
      draft.scars.push({ ...injury.combatSource, part: injury.part, at: injury.at });
    }
    return false;
  });
  for (const injury of draft.injuries) {
    if (injury.treated) continue;
    const stabilized =
      typeof injury.stabilizedUntil === "number" && span.to <= injury.stabilizedUntil;
    if (stabilized) continue;
    if (injury.tier === "heavy" && span.to - injury.at >= HEAVY_DETERIORATE_MINUTES) {
      injury.deteriorated = true;
    } else if (
      injury.tier === "lethal" &&
      span.to - injury.at >= LETHAL_BLEEDOUT_MINUTES &&
      draft.condition === "up"
    ) {
      draft.condition = "dying";
    }
  }
  if (draft.painSuppressedUntil !== null && span.to >= draft.painSuppressedUntil) {
    draft.painSuppressed = false;
    draft.painSuppressedUntil = null;
  }
  if (draft.recoveryUntil != null && span.to >= draft.recoveryUntil) {
    draft.recoveryUntil = null;
    draft.recoveryNote = null;
  }
}
