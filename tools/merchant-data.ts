import {
  cyberwareRules,
  economyRules,
  initialOperationStates,
  inventoryRules,
  npcRules,
  worldRules,
} from "@cp/core";
import { querySnapshot } from "../packages/core/src/kernel/query";

/** 经营资料必须在人物正式出场后仍能由真实报价入口唯一解析，不能只检查表内引用。 */
function merchantIdentityIssues(
  data: Readonly<Record<string, unknown>>,
  shops: readonly inventoryRules.Shop[],
  docs: readonly cyberwareRules.Ripperdoc[],
): string[] {
  const errors: string[] = [];
  const catalog = inventoryRules.itemCatalog(data);
  const namedShops = new Map<string, Set<string>>();
  const namedMerchants = new Map<string, Set<string>>();
  for (const row of [...shops, ...docs]) {
    const names = "keeper" in row ? [row.name, row.keeper] : [row.name];
    for (const name of names) {
      const ids = namedMerchants.get(name) ?? new Set<string>();
      ids.add(row.id);
      namedMerchants.set(name, ids);
      if ("keeper" in row) {
        const shopIds = namedShops.get(name) ?? new Set<string>();
        shopIds.add(row.id);
        namedShops.set(name, shopIds);
      }
    }
  }
  const venues = [
    ...docs.map((row) => ({ row, clinic: true as const, personName: row.name })),
    ...shops
      .filter((row) => row.keeperNpc || row.serviceNpcs.length > 0)
      .map((row) => ({ row, clinic: false as const, personName: row.keeper })),
  ];
  for (const { row, clinic, personName } of venues) {
    const label = `${clinic ? "义体医生" : "商店"} ${row.id} 的交易身份`;
    try {
      const item = clinic
        ? undefined
        : row.shelf
            .map((id) => catalog.get(id))
            .find(
              (item) =>
                item && (item.price ?? 0) > 0 && !item.iconic && item.rarity !== "legendary",
            );
      // 纯限量尖货店的购买资格另行裁决，不把缺少常规商品判成身份错误。
      if (!clinic && !item) continue;
      const personId = row.keeperNpc ?? row.serviceNpcs[0] ?? row.id;
      const person = npcRules.NpcSchema.parse({
        id: personId,
        name: personName,
        pronoun: "其",
        role: clinic ? "义体医生" : "店主",
        look: "经营身份校验使用的在场人员",
        voice: "确认经营身份",
        want: "提供已登记服务",
        limit: "只处理本店经营事务",
        alive: true,
        met: true,
        location: row.location,
        lastSeenAt: null,
        memories: [],
      });
      const inputs = initialOperationStates();
      inputs.world = {
        ...worldRules.WorldClockStateSchema.parse(inputs.world),
        location: row.location,
      };
      inputs.npc = npcRules.NpcStateSchema.parse({ npcs: { [personId]: person } });
      if (!clinic && item) {
        const inventory = inventoryRules.InventoryStateSchema.parse(inputs.inventory);
        // 仅在查询快照补一件现货，保留真实店铺身份；开局售罄也能校验身份解析。
        inventory.merchants[row.id] = inventoryRules.MerchantStateSchema.parse({
          definition: row,
          initializedAt: 12 * 60,
          stock: { [item.id]: 1 },
          open: true,
          closureReason: null,
        });
        inputs.inventory = inventory;
      }
      const before = JSON.stringify(inputs);
      const world = querySnapshot(12 * 60, inputs);
      for (const reference of new Set([row.id, row.name])) {
        const quote = inventoryRules.quoteTrade(
          world,
          data,
          clinic
            ? { action: "service", service: "medical", with: reference }
            : { action: "buy", item: item?.id, with: reference },
          { checkFunds: false },
        );
        const names = clinic ? namedMerchants : namedShops;
        const ambiguous = reference !== row.id && (names.get(reference)?.size ?? 0) > 1;
        if (ambiguous) {
          if (quote.ok || !quote.invalid || !/不明确|身份不唯一/.test(quote.reason))
            errors.push(`${label}：同名经营者「${reference}」必须明确拒绝歧义`);
        } else if (
          !quote.ok ||
          quote.counterparty !== row.id ||
          (clinic ? quote.party.clinic?.id : quote.party.shop?.id) !== row.id
        ) {
          errors.push(
            `${label}：无法按「${reference}」确认原经营者${quote.ok ? "" : `：${quote.reason}`}`,
          );
        }
      }
      if (JSON.stringify(inputs) !== before) errors.push(`${label}：只读报价修改了查询状态`);
    } catch (error) {
      errors.push(`${label}：${String(error)}`);
    }
  }
  return errors;
}

/** 校验开局经营资料；POI 必须能由真实地图数据解析，不能只凭前缀放行。 */
export function merchantDataIssues(data: Readonly<Record<string, unknown>>): string[] {
  const errors: string[] = [];
  const shops = inventoryRules.ShopListSchema.parse(data.shops ?? []);
  const docs = cyberwareRules.RipperdocListSchema.parse(data.ripperdocs ?? []);
  let sites: ReturnType<typeof worldRules.merchantSites>;
  try {
    sites = worldRules.merchantSites(data);
  } catch (error) {
    return [`经营场所索引：${String(error)}`];
  }
  const itemCatalog = new Map(
    inventoryRules.ItemCatalogSchema.parse(data.items ?? []).map((i) => [i.id, i]),
  );
  const chromeCatalog = new Map(
    cyberwareRules.CyberwareCatalogSchema.parse(data.cyberware ?? []).map((c) => [c.id, c]),
  );
  const merchants = new Map<string, { location: string; clinic: boolean }>();
  const checkPlace = (label: string, location: string) => {
    if (!worldRules.locationForTravel(data, location))
      errors.push(`${label}：引用了不存在的地点「${location}」`);
  };
  for (const [kind, rows] of [
    ["商店", shops],
    ["义体医生", docs],
  ] as const) {
    for (const row of rows) {
      if (merchants.has(row.id)) errors.push(`经营身份跨表重复：${row.id}`);
      merchants.set(row.id, { location: row.location, clinic: kind === "义体医生" });
      checkPlace(`${kind} ${row.id}`, row.location);
      for (const id of Object.keys(row.initialStock ?? {})) {
        if (!row.shelf.includes(id))
          errors.push(`${kind} ${row.id}：开局数量引用了货架外商品「${id}」`);
      }
    }
  }
  for (const shop of shops) {
    for (const id of [...shop.shelf, ...(shop.supply?.items ?? [])]) {
      const def = itemCatalog.get(id);
      if (!def) errors.push(`商店 ${shop.id}：引用了不存在的物品「${id}」`);
      else if (def.price === undefined || def.price <= 0)
        errors.push(`商店 ${shop.id}：货架商品「${id}」缺少有效的正向标价`);
    }
    if (!shop.supply) continue;
    for (const location of shop.supply.route) checkPlace(`商店 ${shop.id} 的供货路线`, location);
    if (
      !shop.supply.route.some((location) =>
        worldRules.merchantAt(data, shop.id, shop.location, location),
      )
    ) {
      errors.push(`商店 ${shop.id}：供货路线未经过自己的经营地点`);
    }
  }
  for (const doc of docs) {
    for (const id of doc.shelf) {
      const def = chromeCatalog.get(id);
      if (!def) errors.push(`义体医生 ${doc.id}：引用了不存在的义体「${id}」`);
      else if (def.price === undefined || def.price <= 0)
        errors.push(`义体医生 ${doc.id}：货架义体「${id}」缺少有效的正向标价`);
    }
  }
  for (const [id, merchant] of merchants) {
    const site = sites.get(id);
    if (!site) {
      errors.push(`经营者 ${id}：缺少经营场所索引`);
      continue;
    }
    if (!site.locations.includes(merchant.location))
      errors.push(`经营者 ${id}：索引遗漏自己的经营地点`);
    if ((site.kind === "ripperdoc") !== merchant.clinic)
      errors.push(`经营者 ${id}：经营类型与商家表不一致`);
  }
  for (const site of sites.values()) {
    if (!merchants.has(site.merchant)) errors.push(`经营索引 ${site.merchant}：经营者不存在`);
    for (const location of site.locations) checkPlace(`经营索引 ${site.merchant}`, location);
    for (const service of site.services) {
      if (!Object.hasOwn(economyRules.SERVICES, service))
        errors.push(`经营索引 ${site.merchant}：服务不存在「${service}」`);
    }
  }
  errors.push(...merchantIdentityIssues(data, shops, docs));
  return errors;
}
