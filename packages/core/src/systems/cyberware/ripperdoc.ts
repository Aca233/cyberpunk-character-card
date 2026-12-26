import { stateOf } from "../../domains";
import type { ViewContext } from "../../kernel/system";
import { RARITY_LABELS } from "../economy";
import type { NpcState } from "../npc/schema";
import { formatGameTime, merchantAt, WorldClockStateSchema } from "../world";
import { installConstraints } from "./anatomy/engine";
import { CYBERWARE_GRADE_LABELS } from "./anatomy/schema";
import {
  ensureBodyRig,
  resolveAllowedNodes,
  resolveArchetypeId,
  resolveCyberwareGrade,
  resolveDefaultNodes,
  resolveMountId,
} from "./anatomy/sync";
import { ripperdocList, tradeInValue } from "./apply";
import { archetypeOf } from "./catalog/archetypes";
import {
  clinicMoodLabel,
  clinicMoodLock,
  clinicPrices,
  modularRemoval,
  prepareClinicQuotes,
  quoteAtClinic,
  removalTerms,
} from "./quote";
import { rigTradeIn } from "./rig-ops";
import {
  CYBERWARE_CATEGORY_LABELS,
  CyberwareStateSchema,
  cyberwareCategoryOf,
  cyberwareExclusiveGroup,
  cyberwareExtensionZone,
  DECK_TRAIT_LABELS,
  EXCLUSIVE_GROUP_LABELS,
  SLOT_LABELS,
} from "./schema";
import { companionRig, planSingleInstall, providerBusy, surgeryDuration } from "./surgery";
import { bonusText } from "./view";

/** 当前地点开着的义体医生；不在诊所时是 null */
export function ripperdocView({ world, data }: ViewContext) {
  const state = CyberwareStateSchema.parse(stateOf(world, "cyberware") ?? {});
  const location = WorldClockStateSchema.parse(stateOf(world, "world")).location;
  const doc =
    location === null
      ? undefined
      : ripperdocList(data, state).find((d) => merchantAt(data, d.id, d.location, location));
  if (!doc) return null;
  const { installed, debts } = state;
  const context = prepareClinicQuotes(world, data, state, doc);
  const { clinic, catalog: parts, mood, stock } = context;
  const rig = ensureBodyRig(state, parts);
  const instances = Object.values(rig.items);
  const companions = Object.values(stateOf<NpcState | undefined>(world, "npc")?.npcs ?? {})
    .filter((npc) => npc.met && npc.following && npc.alive)
    .map((npc) => ({ id: npc.id, rig: companionRig(npc, parts) }));
  const buyback = Object.fromEntries(
    installed.map(({ id }) => {
      const def = parts.get(id);
      return [id, def ? tradeInValue(def) : 0];
    }),
  ) as Readonly<Record<string, number>>;
  const owed = debts.filter((d) => d.doc === doc.id);
  const due = owed.flatMap((d) => (d.due === null ? [] : [d.due])).sort((a, b) => a - b)[0];
  const moodFactor = mood?.factor ?? 1;
  const moodLock = clinicMoodLock(mood);
  const companionLock =
    context.lock ??
    moodLock ??
    (!clinic.equipment.includes("surgery") ? "诊所缺少可用手术设备" : null);
  return {
    id: doc.id,
    name: doc.name,
    keeperNpc: doc.keeperNpc ?? null,
    companionLock,
    note: doc.note,
    blackMarket: doc.blackMarket,
    mood: mood
      ? {
          faction: mood.faction,
          name: mood.name,
          factor: mood.factor,
          member: Boolean(mood.member),
          contested: Boolean(mood.contested),
          label: clinicMoodLabel(mood),
          lock: moodLock,
        }
      : null,
    /** 最多肯赊多少；友好或本帮医生自动开放 10,000 欧元赊账额度 */
    credit:
      doc.credit > 0
        ? doc.credit
        : mood && (mood.member || (mood.factor !== null && mood.factor < 1))
          ? 10_000
          : 0,
    creditDays: doc.creditDays ?? 7,
    /** 欠这位医生的钱 */
    debt: owed.length
      ? {
          amount: owed.reduce((sum, d) => sum + d.amount, 0),
          due: due === undefined ? "未约定期限" : formatGameTime(due),
          overdue: owed.some((d) => d.due !== null && d.due <= world.time),
        }
      : null,
    /** 卸下装着的义体时回收多少，按义体 id */
    buyback,
    /** 外科拆下保留或清理报废件按具体实例计费；出售使用上面的净回收价。 */
    removeFee: Object.fromEntries(
      instances.flatMap((item) => {
        const def = parts.get(item.modelId);
        if (!def || item.mountId === "chassis_frame") return [];
        const terms = removalTerms(def, doc, moodFactor, modularRemoval(rig, item), false);
        return [[item.instanceId, terms.fee]];
      }),
    ) as Readonly<Record<string, number>>,
    /** 维修按实例报价，不能借另一侧的完好状态掩盖损坏，报废件不可修。 */
    repair: Object.fromEntries(
      Object.values(state.rig?.items ?? {}).flatMap(({ modelId, instanceId, integrity }) => {
        if (integrity === "intact" || integrity === "destroyed") return [];
        const quote = quoteAtClinic(context, { action: "repair", id: modelId, instanceId });
        return quote.ok ? [[instanceId, quote.quote.total]] : [];
      }),
    ) as Readonly<Record<string, number>>,
    shelf: [
      ...new Set([
        ...doc.shelf,
        ...Object.keys(clinic.stock),
        ...Object.values(state.parts)
          .filter((part) => part.holder === doc.id && !part.instanceId)
          .map((part) => part.model),
      ]),
    ].flatMap((id) => {
      const def = parts.get(id);
      if (!def) return [];
      const category = cyberwareCategoryOf(def);
      const extensionZone = cyberwareExtensionZone(def);
      const price = clinicPrices(def, doc, moodFactor).fullPrice;
      const archId = resolveArchetypeId(def);
      const arch = archetypeOf(archId);
      const grade = resolveCyberwareGrade(def);
      const inStock = stock(id);
      const mountId = resolveMountId(def);
      const allowedNodes = resolveAllowedNodes(def);
      const defaultNodes = resolveDefaultNodes(def);
      const nodes = allowedNodes.includes("*")
        ? Object.keys(rig.nodes).filter((n) => rig.nodes[n]?.mounts[mountId])
        : allowedNodes.filter((n) => rig.nodes[n]);
      // 只有目标唯一且部位尚未派生的改件需要保留锁定报价；通用件不列出尚不存在的侧别。
      if (
        !nodes.length &&
        allowedNodes.length === 1 &&
        allowedNodes[0] &&
        allowedNodes[0] !== "*"
      ) {
        nodes.push(allowedNodes[0]);
      }
      const installedNodes = instances.filter((i) => i.modelId === id).map((i) => i.nodeId);
      // 逐挂点算实际冲突，不把另一侧上的同组型号当作待售旧件。标价、确认、结算均按实例折抵。
      const offers = nodes.map((nodeId) => {
        const mounted = installedNodes.includes(nodeId);
        const { block, blockers } = installConstraints(rig, {
          modelId: id,
          archetypeId: archId,
          nodeId,
          mountId,
          allowedNodes,
          volumeCost: def.volumeCost,
        });
        const replaced = mounted ? [] : blockers;
        const tradeIn = rigTradeIn(price, replaced, (model) => buyback[model] ?? 0);
        return {
          nodeId,
          tradeIn,
          net: price - tradeIn,
          locked: mounted ? null : (companionLock ?? (inStock < 1 ? "诊所暂无现货" : block)),
          replaces: replaced.map((b) => parts.get(b.modelId)?.name ?? b.modelId).join("、") || null,
          replacesId: replaced.map((b) => b.modelId).join("、") || null,
          replaceInstanceIds: replaced.map((b) => b.instanceId),
        };
      });
      const free = offers.filter((o) => !installedNodes.includes(o.nodeId));
      const preferred = free.find(
        (o) => !o.locked && !o.replaceInstanceIds.length && defaultNodes.includes(o.nodeId),
      ) ??
        free.find((o) => !o.locked && !o.replaceInstanceIds.length) ??
        free.find((o) => !o.locked) ??
        free[0] ??
        offers[0] ?? {
          nodeId: defaultNodes[0] ?? "torso",
          tradeIn: 0,
          net: price,
          locked: "当前身体没有适配挂点",
          replaces: null,
          replacesId: null,
          replaceInstanceIds: [],
        };
      return [
        {
          id: def.id,
          name: def.name,
          slot: def.slot,
          slotLabel: SLOT_LABELS[def.slot],
          category,
          categoryLabel: CYBERWARE_CATEGORY_LABELS[category],
          extensionZone,
          archetypeId: archId,
          archetypeGroup: arch?.group ?? "cosmetic",
          allowedNodes,
          defaultNodes,
          mountId,
          volumeCost: def.volumeCost ?? arch?.defaultVolume ?? 1,
          grade,
          gradeLabel: CYBERWARE_GRADE_LABELS[grade],
          isWeaponMod: Boolean(def.isWeaponMod),
          rarity: def.rarity,
          rarityLabel: RARITY_LABELS[def.rarity],
          iconic: def.iconic,
          humanityCost: def.humanityCost,
          defaultArmSide: def.defaultArmSide,
          variantGroup: def.variantGroup,
          variantKey: def.variantKey,
          exclusiveGroup: cyberwareExclusiveGroup(def),
          exclusiveGroupLabel: (() => {
            const g = cyberwareExclusiveGroup(def);
            return g ? EXCLUSIVE_GROUP_LABELS[g] : null;
          })(),
          price,
          inStock,
          offers,
          companionTargets: Object.fromEntries(
            companions.map(({ id, rig: body }) => {
              const plan = planSingleInstall(body, def, {});
              return [
                id,
                plan.ok
                  ? {
                      nodeId: plan.nodeId,
                      label: body.nodes[plan.nodeId]?.label ?? plan.nodeId,
                      locked:
                        context.provider.ok &&
                        providerBusy(
                          state,
                          context.provider.id,
                          world.time,
                          surgeryDuration(plan.tier, doc),
                        )
                          ? `${context.provider.name}在这个时段已有服务预约`
                          : null,
                    }
                  : { nodeId: null, label: null, locked: plan.reason },
              ];
            }),
          ),
          installedNodes,
          ...preferred,
          ability: def.ability,
          bonusText: bonusText(def),
          armor: def.armor,
          accelerator: def.accelerator,
          deckProfile: def.deckProfile,
          deckTraits: def.deckTraits?.map((t) => DECK_TRAIT_LABELS[t]),
          installed: installedNodes.includes(preferred.nodeId),
        },
      ];
    }),
  };
}

/** 欠义体医生的钱 */
export function ripperdocDebtsView({ world, data }: ViewContext) {
  const state = CyberwareStateSchema.parse(stateOf(world, "cyberware") ?? {});
  const docs = new Map(ripperdocList(data, state).map((doc) => [doc.id, doc]));
  return state.debts.map((d) => ({
    docId: d.doc,
    docName: d.docName,
    location: docs.get(d.doc)?.location ?? null,
    amount: d.amount,
    due: d.due === null ? "未约定期限" : formatGameTime(d.due),
    dueIn: d.due === null ? null : d.due - world.time,
    overdue: d.due !== null && d.due <= world.time,
  }));
}
