import { stateOf } from "../../domains";
import type { ViewContext } from "../../kernel/system";
import { RARITY_LABELS } from "../economy";
import { formatGameTime, merchantAt, WorldClockStateSchema } from "../world";
import { CYBERWARE_GRADE_LABELS } from "./anatomy/schema";
import { resolveArchetypeId, resolveCyberwareGrade, resolveDefaultNodes } from "./anatomy/sync";
import { repairCost, ripperdocList, ripperdocShelf, tradeInValue } from "./apply";
import { archetypeOf } from "./catalog/archetypes";
import { clinicMoodLabel, clinicMoodLock, prepareClinicQuotes, quoteAtClinic } from "./quote";
import {
  brokenChromeIds,
  CYBERWARE_CATEGORY_LABELS,
  CyberwareStateSchema,
  cyberwareCategoryOf,
  cyberwareExclusiveGroup,
  cyberwareExtensionZone,
  DECK_TRAIT_LABELS,
  defaultArmSideFor,
  EXCLUSIVE_GROUP_LABELS,
  SLOT_LABELS,
} from "./schema";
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
  const broken = brokenChromeIds(state);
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
    buyback: Object.fromEntries(
      installed.map((c) => {
        const def = parts.get(c.id);
        const quote = quoteAtClinic(context, {
          action: "remove",
          id: c.id,
          tradeIn: true,
        });
        return [c.id, quote.ok ? quote.quote.receive : def ? tradeInValue(def) : 0];
      }),
    ) as Readonly<Record<string, number>>,
    /** 打坏的义体修好要多少，按义体 id；没坏的不列 */
    repair: Object.fromEntries(
      installed.flatMap((c) => {
        const def = parts.get(c.id);
        if (!def || !broken.includes(c.id)) return [];
        const quote = quoteAtClinic(context, { action: "repair", id: c.id });
        const fallbackRepair = Math.max(
          100,
          Math.round((repairCost(def) * moodFactor) / 100) * 100,
        );
        return [[c.id, quote.ok ? quote.quote.total : fallbackRepair]];
      }),
    ) as Readonly<Record<string, number>>,
    shelf: ripperdocShelf(
      {
        ...doc,
        shelf: [
          ...new Set([
            ...doc.shelf,
            ...Object.keys(clinic.stock),
            ...Object.values(state.parts)
              .filter((part) => part.holder === doc.id)
              .map((part) => part.model),
          ]),
        ],
      },
      parts,
      installed,
      context.installedProbes,
    ).map((item) => {
      const category = cyberwareCategoryOf(item.def);
      const extensionZone = cyberwareExtensionZone(item.def);
      const fallbackPrice = Math.round((item.def.price * doc.priceFactor * moodFactor) / 100) * 100;
      const quoteFor = ({ armSide, replaces }: Pick<typeof item, "armSide" | "replaces">) => {
        const result = item.installed
          ? undefined
          : quoteAtClinic(context, {
              action: "install",
              id: item.def.id,
              armSide,
              replace: replaces?.id,
              tradeIn: replaces ? true : undefined,
            });
        const quote = result?.ok ? result.quote : undefined;
        return {
          armSide,
          price: quote?.price ?? fallbackPrice,
          tradeIn: quote?.tradeIn ?? 0,
          net: quote?.total ?? fallbackPrice,
          locked: result && !result.ok ? result.reason : context.lock,
          replaces: quote?.replaces?.name ?? null,
          replacesId: quote?.replaces?.id ?? null,
          replacesRarity: quote?.replaces ? (replaces?.rarity ?? null) : null,
        };
      };
      const armQuotes = item.armOptions
        ? {
            left: quoteFor(item.armOptions.left),
            right: quoteFor(item.armOptions.right),
            both: quoteFor(item.armOptions.both),
          }
        : null;
      const archId = resolveArchetypeId(item.def);
      const arch = archetypeOf(archId);
      const grade = resolveCyberwareGrade(item.def);
      return {
        id: item.def.id,
        name: item.def.name,
        slot: item.def.slot,
        slotLabel: SLOT_LABELS[item.def.slot],
        category,
        categoryLabel: CYBERWARE_CATEGORY_LABELS[category],
        extensionZone,
        archetypeId: archId,
        archetypeGroup: arch?.group ?? "cosmetic",
        allowedNodes: arch?.allowedNodes ?? ["torso"],
        defaultNodes: resolveDefaultNodes(item.def),
        mountId: arch?.mountId ?? "aux",
        powerDraw: item.def.powerDraw ?? arch?.defaultPower ?? 0,
        volumeCost: item.def.volumeCost ?? arch?.defaultVolume ?? 1,
        grade,
        gradeLabel: CYBERWARE_GRADE_LABELS[grade],
        isWeaponMod: Boolean(item.def.isWeaponMod),
        rarity: item.def.rarity,
        rarityLabel: RARITY_LABELS[item.def.rarity],
        iconic: item.def.iconic,
        humanityCost: item.def.humanityCost,
        defaultArmSide: item.def.defaultArmSide,
        capacityBonus: item.def.capacityBonus,
        safeLineBonus: item.def.safeLineBonus,
        chassisProfile: item.def.chassisProfile,
        variantGroup: item.def.variantGroup,
        variantKey: item.def.variantKey,
        exclusiveGroup: cyberwareExclusiveGroup(item.def),
        exclusiveGroupLabel: (() => {
          const g = cyberwareExclusiveGroup(item.def);
          return g ? EXCLUSIVE_GROUP_LABELS[g] : null;
        })(),
        armQuotes,
        ...(armQuotes?.[defaultArmSideFor(item.def)] ?? quoteFor(item)),
        inStock: stock(item.def.id),
        ability: item.def.ability,
        bonusText: bonusText(item.def),
        armor: item.def.armor,
        accelerator: item.def.accelerator,
        deckProfile: item.def.deckProfile,
        deckTraits: item.def.deckTraits?.map((t) => DECK_TRAIT_LABELS[t]),
        installed: item.installed,
      };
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
