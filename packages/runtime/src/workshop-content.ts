import {
  braindances,
  chipContents,
  cyberware,
  encounters,
  factions,
  gameContent,
  gameData,
  items,
  locations,
  merchantSites,
  npcs,
  openings,
  ripperdocs,
  shops,
  vehicles,
} from "@cp/content";
import {
  customCyberwareDefs,
  customItemDefs,
  type inventoryRules,
  namespaceWorkshopPack,
  type npcRules,
  type StartCyberware,
  type WorkshopCatalogIndex,
  type WorkshopPack,
  workshopEntityPackId,
} from "@cp/core";

export const workshopCatalog: WorkshopCatalogIndex = {
  items,
  cyberware,
  vehicles,
  npcs: [...npcs, ...openings.flatMap((o) => o.npcs ?? [])],
  braindances,
  chipContents,
  shops,
  ripperdocs,
  locations,
  factions,
};

function withListings<
  T extends {
    readonly id: string;
    readonly shelf: readonly string[];
    readonly initialStock?: Readonly<Record<string, number>> | undefined;
  },
>(
  rows: readonly T[],
  listings: readonly { readonly shop: string; readonly item: string; readonly stock: number }[],
): T[] {
  return rows.map((row) => {
    const own = listings.filter((entry) => entry.shop === row.id);
    if (own.length === 0) return row;
    const shelf = [...row.shelf];
    const stock = { ...row.initialStock };
    for (const listing of own) {
      if (!shelf.includes(listing.item)) shelf.push(listing.item);
      stock[listing.item] = listing.stock;
    }
    return { ...row, shelf, initialStock: stock };
  });
}

function withRipperdocListings(
  rows: typeof ripperdocs,
  listings: readonly {
    readonly ripperdoc: string;
    readonly cyberware: string;
    readonly stock: number;
  }[],
) {
  return rows.map((row) => {
    const own = listings.filter((entry) => entry.ripperdoc === row.id);
    if (own.length === 0) return row;
    const shelf = [...row.shelf];
    const stock = { ...row.initialStock };
    for (const listing of own) {
      if (!shelf.includes(listing.cyberware)) shelf.push(listing.cyberware);
      stock[listing.cyberware] = listing.stock;
    }
    return { ...row, shelf, initialStock: stock };
  });
}

/** 每份新存档基于自己冻结的内容包快照与所选剧本建立运行时目录（并注入角色自包含自定义义体、自建武器/物品与 NPC 卡面内嵌的自建装备定义）。 */
export function workshopRuntime(
  packs: readonly WorkshopPack[],
  extraCyberware?: readonly StartCyberware[],
  extraItems?: readonly inventoryRules.ItemDef[],
  /** 建档时写进世界的 NPC 卡面（覆写卡、自建人物、模块带出的人）：身体里内嵌的自建装备/义体定义随卡面进目录 */
  extraNpcCards: readonly { body?: npcRules.NpcBodyCard | undefined }[] = [],
  /** 剧本 id（meta.opening）：提供时合并该剧本专属 NPC、关系网、时间线与个人线 */
  openingId?: string,
) {
  const scenario = openingId ? openings.find((o) => o.id === openingId) : undefined;
  const scenarioNpcs = scenario?.npcs ?? [];
  const expanded = packs.map(namespaceWorkshopPack);
  const modules = expanded.flatMap((pack) => pack.modules);
  const acquaintances = expanded.flatMap((pack) => pack.acquaintances);
  const customNpcs = expanded.flatMap((pack) => pack.npcs);
  const packItems = expanded.flatMap((pack) => pack.items);
  const existingItemIds = new Set([...items, ...packItems].map((i) => i.id));
  const snapshotItems = customItemDefs(extraItems, existingItemIds);
  const customItems = [...packItems, ...snapshotItems];
  const packCyberware = expanded.flatMap((pack) => pack.cyberware);
  const existingCwIds = new Set([...cyberware, ...packCyberware].map((c) => c.id));
  const snapshotCyberware = customCyberwareDefs(extraCyberware, existingCwIds);
  const customCyberware = [...packCyberware, ...snapshotCyberware];
  // NPC 卡面内嵌的自建武器/物品与义体定义（改写过装备的原作/自建人物）：已存在于目录的按目录为准
  const npcCards = [...scenarioNpcs, ...customNpcs, ...extraNpcCards];
  const seenItemIds = new Set(customItems.map((i) => i.id));
  for (const id of existingItemIds) seenItemIds.add(id);
  for (const def of npcCards.flatMap((c) => c.body?.itemDefs ?? [])) {
    if (seenItemIds.has(def.id) || !/^[a-z0-9-]+$/.test(def.id)) continue;
    seenItemIds.add(def.id);
    customItems.push(def);
  }
  const seenCwIds = new Set(customCyberware.map((c) => c.id));
  for (const id of existingCwIds) seenCwIds.add(id);
  for (const def of npcCards.flatMap((c) => c.body?.cyberwareDefs ?? [])) {
    if (seenCwIds.has(def.id)) continue;
    seenCwIds.add(def.id);
    customCyberware.push(def);
  }
  const customBraindances = expanded.flatMap((pack) => pack.braindances);
  const customChipContents = expanded.flatMap((pack) => pack.chipContents);
  const shopListings = expanded.flatMap((pack) => pack.shopListings);
  const ripperdocListings = expanded.flatMap((pack) => pack.ripperdocListings);
  // 「登场」的自建/工坊条目：黑市渠道流通——武器与军规件上歌舞伎黑市武器摊，
  // 杂货/衣物/补给上日本町商店街，自建义体上查尔斯·巴克斯的地下诊所（不问来路、价低不保修）。
  // 包作者显式排过上架位置的条目不再重复塞。
  const packListedItems = new Set(shopListings.map((entry) => entry.item));
  for (const item of customItems) {
    if (!item.worldSpawn || item.iconic || item.untradable || packListedItems.has(item.id)) {
      continue;
    }
    const shop =
      item.kind === "weapon" || item.kind === "grenade" || item.kind === "mod"
        ? "kabuki-arms"
        : "japantown-arcade";
    shopListings.push({ shop, item: item.id, stock: 2 });
  }
  const packListedChrome = new Set(ripperdocListings.map((entry) => entry.cyberware));
  for (const def of customCyberware) {
    if (!def.worldSpawn || def.iconic || packListedChrome.has(def.id)) continue;
    ripperdocListings.push({ ripperdoc: "charles-bucks", cyberware: def.id, stock: 2 });
  }
  const seededNpcIds = expanded.flatMap((pack) => pack.seedNpcs);
  const excludedShopItems = new Set(scenario?.excludedShopItems ?? []);
  const filteredBaseShops =
    excludedShopItems.size > 0
      ? shops.map((shop) => {
          const shelf = shop.shelf.filter((id) => !excludedShopItems.has(id));
          const initialStock = shop.initialStock
            ? Object.fromEntries(
                Object.entries(shop.initialStock).filter(([id]) => !excludedShopItems.has(id)),
              )
            : undefined;
          const supply = shop.supply?.items
            ? {
                ...shop.supply,
                items: shop.supply.items.filter((id) => !excludedShopItems.has(id)),
              }
            : shop.supply;
          return {
            ...shop,
            shelf,
            ...(initialStock ? { initialStock } : {}),
            ...(supply ? { supply } : {}),
          };
        })
      : shops;
  const mergedShops = withListings(
    filteredBaseShops,
    shopListings.map((listing) => ({
      shop: listing.shop,
      item: listing.item,
      stock: listing.stock,
    })),
  );
  const mergedRipperdocs = withRipperdocListings(ripperdocs, ripperdocListings);
  const mergedNpcMap = new Map(npcs.map((n) => [n.id, n] as const));
  if (scenario?.npcOverrides) {
    for (const [id, patch] of Object.entries(scenario.npcOverrides)) {
      const existing = mergedNpcMap.get(id);
      if (existing) mergedNpcMap.set(id, { ...existing, ...patch });
    }
  }
  for (const n of scenarioNpcs) mergedNpcMap.set(n.id, n);
  for (const n of customNpcs) mergedNpcMap.set(n.id, n);
  const mergedNpcs = [...mergedNpcMap.values()];
  // 剧本静态目录仅暴露该剧本活跃卡司与工坊人物，避免世界索引把未进档的 2077 人物写进提示词
  const scenarioCastSet =
    scenario?.cast !== undefined
      ? new Set([
          ...scenario.cast,
          ...scenarioNpcs.map((n) => n.id),
          ...customNpcs.map((n) => n.id),
          ...seededNpcIds,
        ])
      : null;
  const catalogNpcs = scenarioCastSet
    ? mergedNpcs.filter((n) => scenarioCastSet.has(n.id))
    : mergedNpcs;
  const mergedNpcTies = scenario?.npcTies
    ? scenario.replaceNpcTies
      ? [...scenario.npcTies]
      : [...(gameContent.npcTies ?? []), ...scenario.npcTies]
    : gameContent.npcTies;
  const mergedFixers = scenario?.fixers
    ? [
        ...(gameContent.fixers ?? []).filter((f) => !scenario.fixers?.some((sf) => sf.id === f.id)),
        ...scenario.fixers,
      ]
    : gameContent.fixers;
  const baseFixerTemperaments = Array.isArray(gameData.fixerTemperaments)
    ? (gameData.fixerTemperaments as readonly {
        readonly id: string;
        readonly name: string;
        readonly district: string;
        readonly preferredStyle: string;
        readonly taboo: string;
      }[])
    : [];
  const mergedFixerTemperaments = scenario?.fixerTemperaments?.length
    ? [
        ...baseFixerTemperaments.filter(
          (t) => !scenario.fixerTemperaments?.some((st) => st.id === t.id),
        ),
        ...scenario.fixerTemperaments,
      ]
    : undefined;
  // 若剧本自带个人线种子表，直接替换默认 2077 心事表，杜绝 V/杰克/艾芙琳等跨时代心事混入
  const mergedArcs = scenario?.arcs ?? gameData.arcs;
  const overriddenItems = scenario?.itemOverrides
    ? items.map((item) => {
        const patch = scenario.itemOverrides?.[item.id];
        return patch ? { ...item, ...patch } : item;
      })
    : items;
  const mergedItems = [...overriddenItems, ...customItems];
  const mergedCyberware = [...cyberware, ...customCyberware];
  const excludedBraindances = new Set(scenario?.excludedBraindances ?? []);
  const mergedBraindances = [
    ...braindances.filter((bd) => !excludedBraindances.has(bd.id)),
    ...customBraindances,
  ];
  const mergedMerchantSites =
    excludedBraindances.size > 0
      ? merchantSites.map((site) =>
          site.braindanceWorks?.length
            ? {
                ...site,
                braindanceWorks: site.braindanceWorks.filter((id) => !excludedBraindances.has(id)),
              }
            : site,
        )
      : undefined;
  const excludedEncounters = new Set(scenario?.excludedEncounters ?? []);
  const mergedEncounters =
    excludedEncounters.size > 0
      ? encounters.filter((enc) => !excludedEncounters.has(enc.id))
      : undefined;
  const mergedOpenings = (gameContent.openings ?? []).map((opening) => ({
    ...opening,
    cast: [...new Set([...(opening.cast ?? []), ...seededNpcIds])],
  }));
  const content = {
    ...gameContent,
    npcs: mergedNpcs,
    ...(mergedNpcTies ? { npcTies: mergedNpcTies } : {}),
    ...(mergedFixers ? { fixers: mergedFixers } : {}),
    items: mergedItems,
    cyberware: mergedCyberware,
    shops: mergedShops,
    ripperdocs: mergedRipperdocs,
    openings: mergedOpenings,
  };
  const data = {
    ...gameData,
    npcs: catalogNpcs,
    items: mergedItems,
    cyberware: mergedCyberware,
    shops: mergedShops,
    ripperdocs: mergedRipperdocs,
    braindances: mergedBraindances,
    chipContents: [...chipContents, ...customChipContents],
    modules,
    ...(mergedMerchantSites ? { merchantSites: mergedMerchantSites } : {}),
    ...(mergedEncounters ? { encounters: mergedEncounters } : {}),
    ...(scenario?.agendas ? { agendas: scenario.agendas } : {}),
    ...(mergedFixerTemperaments ? { fixerTemperaments: mergedFixerTemperaments } : {}),
    ...(scenario?.canonTitle ? { canonTitle: scenario.canonTitle } : {}),
    ...(scenario?.canonTimeline ? { canon: scenario.canonTimeline } : {}),
    ...(mergedArcs ? { arcs: mergedArcs } : {}),
  };
  const names = Object.fromEntries([
    ...customItems.map((item) => [item.id, item.name] as const),
    ...customCyberware.map((item) => [item.id, item.name] as const),
    ...customNpcs.map((item) => [item.id, item.name] as const),
    ...customBraindances.map((item) => [item.id, item.title] as const),
    ...customChipContents.map((item) => [item.id, item.title] as const),
  ]);
  return { content, data, modules, acquaintances, names, seededNpcIds };
}

export function requiredPackIds(
  board:
    | {
        readonly origin?: {
          readonly packId?: string | undefined;
          readonly id?: string | undefined;
        } | null;
        readonly pasts?: readonly {
          readonly packId?: string | undefined;
          readonly id?: string | undefined;
        }[];
        readonly skills?: readonly {
          readonly packId?: string | undefined;
          readonly id?: string | undefined;
        }[];
        readonly flaws?: readonly {
          readonly packId?: string | undefined;
          readonly id?: string | undefined;
        }[];
        readonly cyberware?: readonly {
          readonly packId?: string | undefined;
          readonly id: string;
        }[];
        readonly acquaintances?: readonly {
          readonly packId?: string | undefined;
          readonly id: string;
        }[];
        readonly customNpcs?: readonly {
          readonly id: string;
          readonly body?:
            | {
                readonly gear?: readonly string[] | undefined;
                readonly cyberware?: readonly string[] | undefined;
              }
            | undefined;
        }[];
        readonly npcOverrides?: readonly {
          readonly id: string;
          readonly body?:
            | {
                readonly gear?: readonly string[] | undefined;
                readonly cyberware?: readonly string[] | undefined;
              }
            | undefined;
        }[];
        readonly kit?: {
          readonly weapons?: readonly string[];
          readonly items?: readonly { readonly id: string }[];
        };
      }
    | undefined,
  replacesNpcId?: string | undefined,
): Set<string> {
  const ids = new Set<string>();
  if (replacesNpcId) {
    const packId = workshopEntityPackId(replacesNpcId);
    if (packId) ids.add(packId);
  }
  if (!board) return ids;
  const modules = [
    ...(board.origin ? [board.origin] : []),
    ...(board.pasts ?? []),
    ...(board.skills ?? []),
    ...(board.flaws ?? []),
  ];
  for (const entry of modules) if (entry.packId && entry.packId !== "local") ids.add(entry.packId);
  for (const entry of [...(board.cyberware ?? []), ...(board.acquaintances ?? [])]) {
    if (entry.packId && entry.packId !== "local") ids.add(entry.packId);
  }
  const npcCards = [...(board.customNpcs ?? []), ...(board.npcOverrides ?? [])];
  const namespacedIds = [
    ...modules.map((entry) => entry.id).filter((id): id is string => !!id),
    ...(board.cyberware ?? []).map((entry) => entry.id),
    ...(board.acquaintances ?? []).map((entry) => entry.id),
    ...npcCards.flatMap((npc) => [
      npc.id,
      ...(npc.body?.gear ?? []),
      ...(npc.body?.cyberware ?? []),
    ]),
    ...(board.kit?.weapons ?? []),
    ...(board.kit?.items ?? []).map((entry) => entry.id),
  ];
  for (const id of namespacedIds) {
    const packId = workshopEntityPackId(id);
    if (packId) ids.add(packId);
  }
  return ids;
}
