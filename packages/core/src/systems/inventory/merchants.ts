import type { Draft } from "immer";
import { stateOf } from "../../domains";
import type { WorldReadModel } from "../../kernel/query";
import type { ApplyOutcome, SystemContext } from "../../kernel/system";
import { findCityEvent } from "../city";
import { merchantOperationEvidence, merchantProvider } from "../commerce";
import type { NpcState } from "../npc";
import { merchantAt, merchantSites, type WorldClockState } from "../world";
import { itemCatalog, shopList, stockOf } from "./apply";
import type { InventoryState, ItemDef, MerchantState, Shop, ShopBusinessCommand } from "./schema";

/** 初次展开只有确定的开局货源；以后读取已保存的身份、营业状态和现货。 */
export function merchantState(
  inventory: InventoryState,
  shop: Shop,
  catalog: ReadonlyMap<string, ItemDef>,
  now: number,
): MerchantState {
  return (
    inventory.merchants[shop.id] ?? {
      definition: shop,
      initializedAt: now,
      stock: Object.fromEntries(
        shop.shelf.flatMap((id) => {
          const def = catalog.get(id);
          return def ? [[id, shop.initialStock?.[id] ?? stockOf(def)]] : [];
        }),
      ),
      open: true,
      closureReason: null,
    }
  );
}

export function ensureMerchant(
  draft: Draft<InventoryState>,
  shop: Shop,
  catalog: ReadonlyMap<string, ItemDef>,
  now: number,
): Draft<MerchantState> {
  if (!draft.merchants[shop.id])
    draft.merchants[shop.id] = merchantState(draft, shop, catalog, now);
  return draft.merchants[shop.id] as Draft<MerchantState>;
}

const savedTables = new WeakMap<object, WeakMap<object, Readonly<Record<string, unknown>>>>();
export function withMerchants(
  data: Readonly<Record<string, unknown>>,
  merchants: InventoryState["merchants"],
): Readonly<Record<string, unknown>> {
  if (Object.keys(merchants).length === 0) return data;
  let tables = savedTables.get(merchants);
  if (!tables) {
    tables = new WeakMap();
    savedTables.set(merchants, tables);
  }
  const cached = tables.get(data);
  if (cached) return cached;
  const base = shopList(data);
  const known = new Set(base.map((s) => s.id));
  const shops = [
    ...base.map((s) => merchants[s.id]?.definition ?? s),
    ...Object.values(merchants)
      .filter((m) => !known.has(m.definition.id))
      .map((m) => m.definition),
  ];
  const result = { ...data, shops };
  tables.set(data, result);
  return result;
}

export function visitMerchants(draft: Draft<InventoryState>, ctx: SystemContext): void {
  const location = ctx.read<WorldClockState>("world").location;
  if (!location || ctx.data.items === undefined) return;
  const catalog = itemCatalog(ctx.data);
  for (const shop of shopList(ctx.data)) {
    if (merchantAt(ctx.data, shop.id, shop.location, location))
      ensureMerchant(draft, shop, catalog, ctx.now);
  }
}

export function applyShopBusiness(
  draft: Draft<InventoryState>,
  command: ShopBusinessCommand,
  ctx: SystemContext,
): ApplyOutcome {
  const event = command.sourceEvent
    ? findCityEvent(ctx.read("city"), command.sourceEvent)
    : undefined;
  if (command.sourceEvent && !event) return { ok: false, reason: "经营变化引用的城市事件不存在" };
  if (!merchantOperationEvidence(ctx.facts, command.evidence, event))
    return { ok: false, reason: "营业变化缺少本轮实际证据" };
  const shop = shopList(ctx.data).find((s) => s.id === command.shop);
  if (!shop) return { ok: false, reason: "尚未登记这家经营场所" };
  if (command.action === "staff") {
    if (command.keeperNpc === undefined && command.serviceNpcs === undefined)
      return { ok: false, reason: "人员接替需要明确新人员" };
    const people = ctx.read<NpcState>("npc").npcs;
    if (
      [...(command.keeperNpc ? [command.keeperNpc] : []), ...(command.serviceNpcs ?? [])].some(
        (id) => !people[id]?.alive,
      )
    )
      return { ok: false, reason: "接替人员必须是已经登记的在世人物" };
  }
  const merchant = ensureMerchant(draft, shop, itemCatalog(ctx.data), ctx.now);
  if (command.action === "staff") {
    if (command.keeperNpc !== undefined) {
      merchant.definition.keeperNpc = command.keeperNpc;
      merchant.definition.keeper =
        ctx.read<NpcState>("npc").npcs[command.keeperNpc]?.name ?? merchant.definition.keeper;
    }
    if (command.serviceNpcs !== undefined)
      merchant.definition.serviceNpcs = [...command.serviceNpcs];
  } else {
    merchant.open = command.action === "open";
    merchant.closureReason = merchant.open ? null : command.reason;
  }
  return { ok: true, notes: [`${shop.name}：${command.reason}`] };
}

const ALWAYS_OPEN_SHOP_PATTERN =
  /24|通宵|全天|夜店|酒吧|来生|丽姿|云顶|扭扭街|汽车旅馆|旅馆|酒店|黑市|药|摊|便利|自动售货/;
const ALWAYS_OPEN_SITE_KINDS = new Set(["food", "bar", "meds"]);

function combatActiveIn(world: WorldReadModel): boolean {
  if ("kind" in world) {
    const combat = world.inputs.combat as { active?: unknown } | undefined;
    return Boolean(combat?.active);
  }
  return Boolean((stateOf(world, "combat") as { active?: unknown } | undefined)?.active);
}

/** 常规商铺营业时段：夜店/酒吧/食摊/药房/黑市通宵营业，常规日间商铺凌晨 01:00–07:00 打烊。 */
export function shopClosedByHours(
  shop: Shop,
  now: number,
  data: Readonly<Record<string, unknown>>,
): string | undefined {
  if (shop.blackMarket) return undefined;
  const siteKind = merchantSites(data).get(shop.id)?.kind;
  if (siteKind && ALWAYS_OPEN_SITE_KINDS.has(siteKind)) return undefined;
  if (ALWAYS_OPEN_SHOP_PATTERN.test(`${shop.name} ${shop.note ?? ""}`)) return undefined;
  const hour = Math.floor((((now % 1440) + 1440) % 1440) / 60);
  if (hour >= 1 && hour < 7) {
    return `${shop.name}已过夜间营业时间（01:00–07:00 打烊），请天亮后再来或转去通宵摊位/黑市`;
  }
  return undefined;
}

/** 玩家是否已知晓该人物身亡（离屏死亡在玩家得知前不视为已知） */
function isDeathKnown(
  card:
    | {
        readonly alive: boolean;
        readonly offscreenDeath?: { readonly knownAt: number | null } | null;
      }
    | undefined,
): boolean {
  return (
    card !== undefined &&
    !card.alive &&
    (card.offscreenDeath == null || card.offscreenDeath.knownAt !== null)
  );
}

/** 玩家视角的门店停业原因：若店主/店员系离屏死亡且玩家尚不知情，不泄底「已身亡」 */
export function visibleShopClosureReason(
  shop: Shop,
  merchant: Pick<MerchantState, "open" | "closureReason">,
  people: NpcState["npcs"],
): string | null {
  if (merchant.open) return null;
  const reason = merchant.closureReason;
  if (!reason) return null;
  if (reason.includes("身亡")) {
    const ids = [...(shop.keeperNpc ? [shop.keeperNpc] : []), ...shop.serviceNpcs];
    if (ids.length > 0 && !ids.some((id) => isDeathKnown(people[id]))) {
      return "店主目前不在店内，门店暂时歇业";
    }
  }
  return reason;
}

/** 店主/全部已登记店员死亡时，自动将对应门店置为暂停营业。 */
export function closeShopsOnNpcDeath(draft: Draft<InventoryState>, ctx: SystemContext): void {
  if (ctx.data.items === undefined) return;
  const people = ctx.read<NpcState>("npc").npcs;
  const catalog = itemCatalog(ctx.data);
  for (const shop of shopList(ctx.data)) {
    const ids = [...(shop.keeperNpc ? [shop.keeperNpc] : []), ...shop.serviceNpcs];
    if (ids.length === 0) continue;
    const anyRecorded = ids.some((id) => people[id] !== undefined);
    const anyAlive = ids.some((id) => people[id]?.alive !== false);
    if (anyRecorded && !anyAlive) {
      const merchant = ensureMerchant(draft, shop, catalog, ctx.now);
      if (merchant.open) {
        merchant.open = false;
        const anyDeathKnown = ids.some((id) => isDeathKnown(people[id]));
        merchant.closureReason = anyDeathKnown
          ? "店主及店员已身亡，门店暂时停业"
          : "店主目前不在店内，门店暂时歇业";
      }
    }
  }
}

/** 检查商铺当前是否可接待：交火避险、营业时段与在场已登记店主/代班店员。 */
export function shopUnavailable(
  world: WorldReadModel,
  shop: Shop,
  data: Readonly<Record<string, unknown>>,
  inCombat = false,
): string | undefined {
  if (inCombat || combatActiveIn(world)) {
    return `${shop.name}附近正在交火，店主已拉下卷帘门躲避，战火平息前暂停交易`;
  }
  const closedHours = shopClosedByHours(shop, world.time, data);
  if (closedHours) return closedHours;
  const ids = [...(shop.keeperNpc ? [shop.keeperNpc] : []), ...shop.serviceNpcs];
  if (ids.length === 0) return undefined;
  const people = (stateOf(world, "npc") as NpcState).npcs;
  if (merchantProvider(shop, people, ids, data)) return undefined;
  return `${shop.name}当前没有已登记的在场店主或代班店员，暂时不能交易`;
}
