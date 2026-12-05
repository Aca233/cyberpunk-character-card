import {
  commerceRules,
  cyberwareRules,
  economyRules,
  initialOperationStates,
  inventoryRules,
  npcRules,
  worldRules,
} from "@cp/core";
import { consolidateDomainWorld, stateOf } from "../packages/core/src/domains";
import { querySnapshot } from "../packages/core/src/kernel/query";
import { applyEventCommands } from "../packages/core/src/narrator/event-settlement";
import { preparePurchases } from "../packages/core/src/narrator/merchant-settlement";

/** 同一经营者的人员与场所报价必须贯通预检和事件结算，不能在前置校验中再次冲突。 */
function merchantSettlementIssues(
  data: Readonly<Record<string, unknown>>,
  inputs: ReturnType<typeof initialOperationStates>,
  venue: string,
  person: string,
  item: string | undefined,
): string[] {
  const errors: string[] = [];
  const evidence = "经营者确认本次价格为150欧元。";
  const narrative = `${evidence}你支付了150欧元。`;
  const terms = item
    ? ({ kind: "item", action: "buy", target: item } as const)
    : ({ kind: "service", action: "service", target: "medical", service: "medical" } as const);
  const intent = item ? { item } : ({ service: "medical" } as const);
  const pairs: readonly (readonly [string, string])[] =
    person === venue
      ? [[venue, venue]]
      : [
          [person, venue],
          [venue, person],
        ];
  for (const [seller, reference] of pairs) {
    const id = "merchant-identity-150";
    const commerce = commerceRules.CommerceStateSchema.parse({
      quotes: {
        [id]: {
          ...terms,
          id,
          seller,
          price: 150,
          evidence,
          at: 720,
          expiresAt: null,
          status: "offered",
        },
      },
    });
    const economy = {
      ...economyRules.EconomyStateSchema.parse(inputs.economy),
      eddies: 100_000,
    };
    const world = consolidateDomainWorld({
      time: 720,
      slices: { ...inputs, commerce, economy },
    });
    const before = JSON.stringify(world);
    const prepared = preparePurchases(world, data, {
      ...intent,
      with: seller,
      offer: id,
      amount: 150,
    });
    const quote = prepared.purchases[0]?.quote;
    if (!quote?.ok || quote.price !== 150) {
      errors.push(`报价「${seller}」预检失败${quote && !quote.ok ? `：${quote.reason}` : ""}`);
      continue;
    }
    const settled = applyEventCommands(
      world,
      [
        {
          id: "merchant-payment",
          requires: [],
          commands: [
            {
              type: "trade",
              action: terms.action,
              ...intent,
              with: reference,
              offer: id,
              amount: 150,
              reason: "支付150欧元",
            },
          ],
        },
      ],
      { data, rng: { roll: () => 1 }, facts: { tradeNarrative: narrative } },
      prepared.purchases,
    );
    const after = economyRules.EconomyStateSchema.parse(stateOf(settled.world, "economy"));
    const used = commerceRules.CommerceStateSchema.parse(stateOf(settled.world, "commerce"));
    if (
      settled.events[0]?.status !== "applied" ||
      after.eddies !== economy.eddies - 150 ||
      used.quotes[id]?.status !== "used"
    )
      errors.push(
        `报价「${seller}」经「${reference}」结算未按150欧元单次成交：${settled.events[0]?.reason ?? "钱款或报价状态不一致"}`,
      );
    if (item) {
      const prior = inventoryRules.InventoryStateSchema.parse(inputs.inventory);
      const inventory = inventoryRules.InventoryStateSchema.parse(
        stateOf(settled.world, "inventory"),
      );
      if (inventory.backpack[item] !== (prior.backpack[item] ?? 0) + 1)
        errors.push(`报价「${seller}」未将成交物品交付一次`);
    }
    if (JSON.stringify(world) !== before) errors.push(`报价「${seller}」的预演或结算修改了原状态`);
  }
  return errors;
}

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
      errors.push(
        ...merchantSettlementIssues(data, inputs, row.id, personId, item?.id).map(
          (issue) => `${label}：${issue}`,
        ),
      );
      if (clinic) {
        const location = "place:merchant-identity";
        const original = worldRules.locationForTravel(data, row.location);
        const medicalInputs = {
          ...inputs,
          world: {
            ...worldRules.WorldClockStateSchema.parse(inputs.world),
            location,
            places: [
              {
                id: location,
                name: `${row.name}的接诊室`,
                district: original?.district ?? "沃森",
                x: original?.x ?? 0,
                y: original?.y ?? 0,
                firstSeenAt: 720,
                visitedAt: 720,
              },
            ],
          },
          npc: npcRules.NpcStateSchema.parse({
            npcs: { [personId]: { ...person, location } },
          }),
        };
        errors.push(
          ...merchantSettlementIssues(data, medicalInputs, row.id, personId, undefined).map(
            (issue) => `${label}：已登记医生在动态地点接诊时${issue}`,
          ),
        );
      }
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
