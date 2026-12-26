import { z } from "zod";
import { BdWorkSchema } from "../systems/braindance/schema";
import { CyberwareDefSchema } from "../systems/cyberware/schema";
import { ItemDefSchema } from "../systems/inventory/schema";
import { NpcCardSchema } from "../systems/npc/schema";
import { ChipContentSchema } from "../systems/shards/schema";
import { AcquaintanceSchema, BoardModuleSchema, startKitIssues } from "./board";
import { CharacterCardSchema } from "./character";

const PackIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(22)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "内容包 id 只用小写英文、数字和单个连字符");
const EntryIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(33)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "条目 id 只用小写英文、数字和单个连字符");

export const WorkshopShopListingSchema = z.object({
  shop: z.string().trim().min(1).max(80),
  item: EntryIdSchema,
  stock: z.number().int().min(0).max(1000).default(1),
});

export const WorkshopRipperdocListingSchema = z.object({
  ripperdoc: z.string().trim().min(1).max(80),
  cyberware: EntryIdSchema,
  stock: z.number().int().min(0).max(1000).default(1),
});

/** 可分享的玩家内容。实体 id 在安装到游戏时会按包名加命名空间。 */
export const WorkshopPackSchema = z
  .strictObject({
    format: z.literal("cp2077-workshop-pack").default("cp2077-workshop-pack"),
    version: z.literal(2).default(2),
    id: PackIdSchema,
    title: z.string().trim().min(1).max(40),
    author: z.string().trim().max(40).default(""),
    description: z.string().trim().max(300).default(""),
    characters: z.array(CharacterCardSchema).max(20).default([]),
    modules: z.array(BoardModuleSchema).max(200).default([]),
    acquaintances: z.array(AcquaintanceSchema).max(100).default([]),
    npcs: z.array(NpcCardSchema).max(200).default([]),
    seedNpcs: z.array(EntryIdSchema).max(200).default([]),
    items: z.array(ItemDefSchema).max(500).default([]),
    cyberware: z.array(CyberwareDefSchema).max(300).default([]),
    braindances: z.array(BdWorkSchema).max(100).default([]),
    chipContents: z.array(ChipContentSchema).max(500).default([]),
    shopListings: z.array(WorkshopShopListingSchema).max(500).default([]),
    ripperdocListings: z.array(WorkshopRipperdocListingSchema).max(300).default([]),
  })
  .superRefine((pack, ctx) => {
    const groups = [
      ["modules", pack.modules],
      ["npcs", pack.npcs],
      ["items", pack.items],
      ["cyberware", pack.cyberware],
      ["braindances", pack.braindances],
      ["chipContents", pack.chipContents],
    ] as const;
    const allIds = new Map<string, string>();
    for (const [field, entries] of groups) {
      const seen = new Set<string>();
      entries.forEach((entry, index) => {
        const id = EntryIdSchema.safeParse(entry.id);
        if (!id.success || id.data !== entry.id) {
          ctx.addIssue({
            code: "custom",
            path: [field, index, "id"],
            message: "条目 id 最多 33 位，只用小写英文、数字和连字符，不能有首尾空格",
          });
        }
        if (seen.has(entry.id)) {
          ctx.addIssue({ code: "custom", path: [field, index, "id"], message: "同类条目 id 重复" });
        }
        seen.add(entry.id);
        const previous = allIds.get(entry.id);
        if (previous) {
          ctx.addIssue({
            code: "custom",
            path: [field, index, "id"],
            message: `id 与 ${previous} 条目重复`,
          });
        } else {
          allIds.set(entry.id, field);
        }
      });
    }
    const listings = new Set<string>();
    for (const [index, listing] of pack.shopListings.entries()) {
      const key = `${listing.shop}\u0000${listing.item}`;
      if (listings.has(key)) {
        ctx.addIssue({
          code: "custom",
          path: ["shopListings", index],
          message: "同一商店货架条目重复",
        });
      }
      listings.add(key);
    }
    const clinicListings = new Set<string>();
    for (const [index, listing] of pack.ripperdocListings.entries()) {
      const key = `${listing.ripperdoc}\u0000${listing.cyberware}`;
      if (clinicListings.has(key)) {
        ctx.addIssue({
          code: "custom",
          path: ["ripperdocListings", index],
          message: "同一诊所货架条目重复",
        });
      }
      clinicListings.add(key);
    }
    const localNpcIds = new Set(pack.npcs.map((entry) => entry.id));
    const acquaintanceIds = new Set<string>();
    for (const [index, entry] of pack.acquaintances.entries()) {
      const id = EntryIdSchema.safeParse(entry.id);
      if (!id.success || id.data !== entry.id) {
        ctx.addIssue({
          code: "custom",
          path: ["acquaintances", index, "id"],
          message: "人脉 id 最多 33 位，只用小写英文、数字和连字符，不能有首尾空格",
        });
      }
      if (acquaintanceIds.has(entry.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["acquaintances", index, "id"],
          message: "人脉 id 重复",
        });
      }
      acquaintanceIds.add(entry.id);
    }
    for (const [index, id] of pack.seedNpcs.entries()) {
      if (!localNpcIds.has(id)) {
        ctx.addIssue({
          code: "custom",
          path: ["seedNpcs", index],
          message: `没有这个包内人物：${id}`,
        });
      }
    }
  });
export type WorkshopPack = z.infer<typeof WorkshopPackSchema>;

export const InstalledWorkshopPackSchema = z.object({
  pack: WorkshopPackSchema,
  enabled: z.boolean().default(true),
  installedAt: z.string().datetime(),
});
export type InstalledWorkshopPack = z.infer<typeof InstalledWorkshopPackSchema>;

export interface WorkshopCatalogIndex {
  readonly vehicles: readonly { readonly id: string }[];
  readonly items: readonly { readonly id: string; readonly kind: string }[];
  readonly cyberware: readonly { readonly id: string }[];
  readonly npcs: readonly { readonly id: string }[];
  readonly braindances: readonly { readonly id: string }[];
  readonly chipContents: readonly { readonly id: string }[];
  readonly shops: readonly { readonly id: string }[];
  readonly ripperdocs: readonly { readonly id: string }[];
  readonly locations?: readonly { readonly id: string }[];
  readonly factions?: readonly { readonly id: string }[];
}

/** 校验包内引用只指向本包条目或官方目录，避免运行时出现悬空内容。 */
export function workshopPackIssues(pack: WorkshopPack, catalog: WorkshopCatalogIndex): string[] {
  const issues: string[] = [];
  const itemKinds = new Map(catalog.items.map((item) => [item.id, item.kind]));
  for (const item of pack.items) itemKinds.set(item.id, item.kind);
  const itemIds = new Set(itemKinds.keys());
  const modIds = new Set([
    ...catalog.items.filter((item) => item.kind === "mod").map((item) => item.id),
    ...pack.items.filter((item) => item.kind === "mod").map((item) => item.id),
  ]);
  const cyberwareIds = new Set([
    ...catalog.cyberware.map((item) => item.id),
    ...pack.cyberware.map((item) => item.id),
  ]);
  const npcIds = new Set([
    ...catalog.npcs.map((item) => item.id),
    ...pack.npcs.map((item) => item.id),
  ]);
  const workIds = new Set([
    ...catalog.braindances.map((item) => item.id),
    ...pack.braindances.map((item) => item.id),
  ]);
  const contentIds = new Set([
    ...catalog.chipContents.map((item) => item.id),
    ...pack.chipContents.map((item) => item.id),
  ]);
  const shopIds = new Set(catalog.shops.map((item) => item.id));
  const ripperdocIds = new Set(catalog.ripperdocs.map((item) => item.id));
  const locationIds = catalog.locations
    ? new Set(catalog.locations.map((item) => item.id))
    : undefined;
  const factionIds = catalog.factions
    ? new Set(catalog.factions.map((item) => item.id))
    : undefined;

  const checkRefs = (
    ids: readonly string[],
    known: ReadonlySet<string>,
    label: string,
    source: string,
  ) => {
    for (const id of ids)
      if (!known.has(id)) issues.push(`${source} 引用了不存在的${label}：${id}`);
  };
  for (const item of pack.items) {
    if (item.preInstalledMods)
      checkRefs(Object.values(item.preInstalledMods), modIds, "改装件", item.name);
    if (item.chipContentId && !contentIds.has(item.chipContentId)) {
      issues.push(`${item.name} 引用了不存在的芯片资料：${item.chipContentId}`);
    }
  }
  const clothingSets = new Map<
    string,
    {
      readonly definition: NonNullable<WorkshopPack["items"][number]["clothingSetBonus"]>;
      slots: Set<string>;
    }
  >();
  for (const item of pack.items) {
    const set = item.clothingSetBonus;
    if (!set) continue;
    const previous = clothingSets.get(set.id);
    if (previous) {
      const sameSet =
        previous.definition.name === set.name &&
        JSON.stringify(previous.definition.bonuses) === JSON.stringify(set.bonuses);
      if (!sameSet) issues.push(`${item.name} 的「${set.name}」套装定义与同组其他成员不一致`);
      if (item.clothingSlot && previous.slots.has(item.clothingSlot)) {
        issues.push(`「${set.name}」套装包含重复部位：${item.clothingSlot}`);
      }
      if (item.clothingSlot) previous.slots.add(item.clothingSlot);
    } else {
      clothingSets.set(set.id, {
        definition: set,
        slots: new Set(item.clothingSlot ? [item.clothingSlot] : []),
      });
    }
  }
  for (const chrome of pack.cyberware) {
    if (chrome.price === 0) issues.push(`${chrome.name} 的义体价格必须大于 0`);
  }
  const checkNpcCard = (npc: WorkshopPack["npcs"][number]) => {
    if (factionIds && npc.faction !== "none" && !factionIds.has(npc.faction)) {
      issues.push(`${npc.name} 引用了不存在的势力：${npc.faction}`);
    }
    if (locationIds) {
      if (npc.home && !locationIds.has(npc.home)) {
        issues.push(`${npc.name} 的常驻地点不存在：${npc.home}`);
      }
      if (npc.hangouts) checkRefs(npc.hangouts, locationIds, "出没地点", npc.name);
    }
    if (npc.body) {
      const npcItemIds =
        npc.body.itemDefs && npc.body.itemDefs.length > 0
          ? new Set([...itemIds, ...npc.body.itemDefs.map((d) => d.id)])
          : itemIds;
      const npcChromeIds =
        npc.body.cyberwareDefs && npc.body.cyberwareDefs.length > 0
          ? new Set([...cyberwareIds, ...npc.body.cyberwareDefs.map((d) => d.id)])
          : cyberwareIds;
      checkRefs(npc.body.gear, npcItemIds, "物品", npc.name);
      checkRefs(npc.body.cyberware, npcChromeIds, "义体", npc.name);
    }
  };
  for (const npc of pack.npcs) checkNpcCard(npc);
  for (const card of pack.characters) {
    if (card.replacesNpcId && !npcIds.has(card.replacesNpcId)) {
      issues.push(`角色卡 ${card.name} 替代的预制人物不存在：${card.replacesNpcId}`);
    }
    if (card.board) {
      for (const issue of startKitIssues(
        card.board.kit,
        [...catalog.items, ...pack.items],
        catalog.vehicles,
      ))
        issues.push(`角色卡 ${card.name}：${issue}`);
      for (const npc of card.board.customNpcs) checkNpcCard(npc);
      for (const npc of card.board.npcOverrides) checkNpcCard(npc);
    }
  }
  for (const content of pack.chipContents) {
    if (content.braindance && !workIds.has(content.braindance)) {
      issues.push(`${content.title} 引用了不存在的超梦作品：${content.braindance}`);
    }
  }
  for (const listing of pack.shopListings) {
    if (!shopIds.has(listing.shop)) issues.push(`商店货架引用了不存在的商店：${listing.shop}`);
    if (!itemIds.has(listing.item)) issues.push(`商店货架引用了不存在的物品：${listing.item}`);
  }
  for (const listing of pack.ripperdocListings) {
    if (!ripperdocIds.has(listing.ripperdoc)) {
      issues.push(`义体诊所货架引用了不存在的诊所：${listing.ripperdoc}`);
    }
    if (!cyberwareIds.has(listing.cyberware)) {
      issues.push(`义体诊所货架引用了不存在的义体：${listing.cyberware}`);
    }
  }
  for (const acquaintance of pack.acquaintances) {
    if (npcIds.has(acquaintance.id)) continue;
    if (!acquaintance.custom)
      issues.push(`旧识 ${acquaintance.name} 必须标记为自定义，或引用已登记人物`);
  }
  return issues;
}

export function workshopEntityId(packId: string, localId: string): string {
  return `wk-${packId}--${localId}`;
}

export function workshopEntityPackId(entityId: string): string | undefined {
  return /^wk-([a-z0-9]+(?:-[a-z0-9]+)*)--[a-z0-9]/.exec(entityId)?.[1];
}

/** 复制并为运行时条目加包级命名空间，同时改写包内引用。 */
export function namespaceWorkshopPack(pack: WorkshopPack) {
  const itemIds = new Set(pack.items.map((item) => item.id));
  const modIds = new Set(pack.items.filter((item) => item.kind === "mod").map((item) => item.id));
  const cyberwareIds = new Set(pack.cyberware.map((item) => item.id));
  const npcIds = new Set(pack.npcs.map((item) => item.id));
  const workIds = new Set(pack.braindances.map((item) => item.id));
  const contentIds = new Set(pack.chipContents.map((item) => item.id));
  const moduleIds = new Set(pack.modules.map((item) => item.id));
  const clothingSetIds = new Set(
    pack.items.flatMap((item) => (item.clothingSetBonus ? [item.clothingSetBonus.id] : [])),
  );
  const itemId = (id: string) => (itemIds.has(id) ? workshopEntityId(pack.id, id) : id);
  const modId = (id: string) => (modIds.has(id) ? workshopEntityId(pack.id, id) : id);
  const chromeId = (id: string) => (cyberwareIds.has(id) ? workshopEntityId(pack.id, id) : id);
  const npcId = (id: string) => (npcIds.has(id) ? workshopEntityId(pack.id, id) : id);
  const workId = (id: string) => (workIds.has(id) ? workshopEntityId(pack.id, id) : id);
  const chipId = (id: string) => (contentIds.has(id) ? workshopEntityId(pack.id, id) : id);
  const moduleId = (id: string) => (moduleIds.has(id) ? workshopEntityId(pack.id, id) : id);
  const acquaintanceIsCatalogNpc = (entry: WorkshopPack["acquaintances"][number]) =>
    npcIds.has(entry.id) ||
    (!entry.custom && !entry.id.startsWith("custom-") && !entry.id.startsWith("wk-"));
  const acquaintanceId = (entry: WorkshopPack["acquaintances"][number]) =>
    acquaintanceIsCatalogNpc(entry) ? npcId(entry.id) : workshopEntityId(pack.id, entry.id);
  const allLocalIds = new Set([
    ...pack.modules.map((item) => item.id),
    ...pack.acquaintances
      .filter((entry) => !acquaintanceIsCatalogNpc(entry))
      .map((entry) => entry.id),
    ...pack.npcs.map((item) => item.id),
    ...pack.items.map((item) => item.id),
    ...pack.cyberware.map((item) => item.id),
    ...pack.braindances.map((item) => item.id),
    ...pack.chipContents.map((item) => item.id),
  ]);
  const relatedId = (id: string) => (allLocalIds.has(id) ? workshopEntityId(pack.id, id) : id);
  const mapItem = (entry: WorkshopPack["items"][number]) => ({
    ...entry,
    id: itemId(entry.id),
    ...(entry.chipContentId ? { chipContentId: chipId(entry.chipContentId) } : {}),
    ...(entry.preInstalledMods
      ? {
          preInstalledMods: Object.fromEntries(
            Object.entries(entry.preInstalledMods).map(([slot, id]) => [slot, modId(id)]),
          ),
        }
      : {}),
    ...(entry.clothingSetBonus
      ? {
          clothingSetBonus: {
            ...entry.clothingSetBonus,
            id: clothingSetIds.has(entry.clothingSetBonus.id)
              ? workshopEntityId(pack.id, entry.clothingSetBonus.id)
              : entry.clothingSetBonus.id,
          },
        }
      : {}),
  });
  const mapCyberware = (entry: WorkshopPack["cyberware"][number]) => ({
    ...entry,
    id: chromeId(entry.id),
    ...(cyberwareIds.has(entry.id) && entry.variantGroup
      ? { variantGroup: workshopEntityId(pack.id, entry.variantGroup) }
      : {}),
  });
  const mapNpc = (entry: WorkshopPack["npcs"][number]) => {
    const embeddedItemIds = new Set((entry.body?.itemDefs ?? []).map((item) => item.id));
    const embeddedChromeIds = new Set((entry.body?.cyberwareDefs ?? []).map((item) => item.id));
    const npcItemId = (id: string) =>
      itemIds.has(id) || embeddedItemIds.has(id) ? workshopEntityId(pack.id, id) : id;
    const npcChromeId = (id: string) =>
      cyberwareIds.has(id) || embeddedChromeIds.has(id) ? workshopEntityId(pack.id, id) : id;
    return {
      ...entry,
      id: npcId(entry.id),
      ...(npcIds.has(entry.id) ? { canon: false } : {}),
      ...(entry.body
        ? {
            body: {
              ...entry.body,
              gear: entry.body.gear.map(npcItemId),
              cyberware: entry.body.cyberware.map(npcChromeId),
              ...(entry.body.cyberwareMounts
                ? {
                    cyberwareMounts: entry.body.cyberwareMounts.map((mount) => ({
                      ...mount,
                      id: npcChromeId(mount.id),
                    })),
                  }
                : {}),
              ...(entry.body.itemDefs
                ? {
                    itemDefs: entry.body.itemDefs.map((def) => ({
                      ...mapItem(def),
                      id: npcItemId(def.id),
                    })),
                  }
                : {}),
              ...(entry.body.cyberwareDefs
                ? {
                    cyberwareDefs: entry.body.cyberwareDefs.map((def) => ({
                      ...mapCyberware(def),
                      id: npcChromeId(def.id),
                    })),
                  }
                : {}),
            },
          }
        : {}),
    };
  };
  const mapModule = (entry: WorkshopPack["modules"][number]) => ({
    ...entry,
    id: moduleId(entry.id),
    ...(moduleIds.has(entry.id) ? { custom: true, packId: pack.id, author: pack.author } : {}),
  });

  return {
    characters: pack.characters.map((card) => {
      const board = card.board;
      const modulePeople = new Map<string, string>();
      if (board) {
        for (const entry of [
          ...(board.origin ? [board.origin] : []),
          ...board.pasts,
          ...board.skills,
          ...board.flaws,
        ]) {
          if (!moduleIds.has(entry.id)) continue;
          entry.people.forEach((_, index) => {
            modulePeople.set(
              `board-${entry.id}-${index + 1}`,
              `board-${moduleId(entry.id)}-${index + 1}`,
            );
          });
        }
      }
      return {
        ...card,
        ...(card.replacesNpcId ? { replacesNpcId: npcId(card.replacesNpcId) } : {}),
        ...(board
          ? {
              board: {
                ...board,
                origin: board.origin ? mapModule(board.origin) : null,
                pasts: board.pasts.map(mapModule),
                skills: board.skills.map(mapModule),
                flaws: board.flaws.map(mapModule),
                cyberware: board.cyberware.map((entry) => {
                  const def = pack.cyberware.find((item) => item.id === entry.id);
                  return def
                    ? {
                        ...entry,
                        ...def,
                        id: chromeId(entry.id),
                        custom: true,
                        packId: pack.id,
                      }
                    : entry;
                }),
                acquaintances: board.acquaintances.map((entry) => {
                  const source = pack.acquaintances.find((item) => item.id === entry.id);
                  const isPackNpc = npcIds.has(entry.id);
                  const catalogNpc = isPackNpc || (source && acquaintanceIsCatalogNpc(source));
                  return {
                    ...entry,
                    id:
                      modulePeople.get(entry.id) ??
                      (source ? acquaintanceId(source) : npcId(entry.id)),
                    ...(catalogNpc
                      ? {
                          custom: false,
                          catalogNpc: true,
                          ...(isPackNpc ? { packId: pack.id } : {}),
                        }
                      : source
                        ? { custom: true, catalogNpc: false, packId: pack.id }
                        : {}),
                  };
                }),
                customNpcs: board.customNpcs.map(mapNpc),
                npcOverrides: board.npcOverrides.map(mapNpc),
                kit: {
                  ...board.kit,
                  weapons: board.kit.weapons.map(itemId),
                  items: board.kit.items.map((entry) => ({ ...entry, id: itemId(entry.id) })),
                  customItems: board.kit.customItems.map(mapItem),
                },
              },
            }
          : {}),
      };
    }),
    modules: pack.modules.map((entry) => ({
      ...entry,
      id: workshopEntityId(pack.id, entry.id),
      custom: true,
      packId: pack.id,
      author: pack.author,
    })),
    acquaintances: pack.acquaintances.map((entry) => ({
      ...entry,
      id: acquaintanceId(entry),
      custom: !acquaintanceIsCatalogNpc(entry),
      packId: pack.id,
      catalogNpc: acquaintanceIsCatalogNpc(entry),
    })),
    npcs: pack.npcs.map(mapNpc),
    seedNpcs: pack.seedNpcs.map(npcId),
    items: pack.items.map(mapItem),
    cyberware: pack.cyberware.map(mapCyberware),
    braindances: pack.braindances.map((entry) => ({
      ...entry,
      id: workshopEntityId(pack.id, entry.id),
    })),
    chipContents: pack.chipContents.map((entry) => ({
      ...entry,
      id: workshopEntityId(pack.id, entry.id),
      ...(entry.braindance ? { braindance: workId(entry.braindance) } : {}),
      related: entry.related.map(relatedId),
    })),
    shopListings: pack.shopListings.map((entry) => ({
      ...entry,
      item: itemId(entry.item),
    })),
    ripperdocListings: pack.ripperdocListings.map((entry) => ({
      ...entry,
      cyberware: chromeId(entry.cyberware),
    })),
  };
}

export const WorkshopCharacterExportSchema = z.object({
  format: z.literal("cp2077-character"),
  version: z.literal(1),
  character: CharacterCardSchema,
});
export type WorkshopCharacterExport = z.infer<typeof WorkshopCharacterExportSchema>;

/** 社区工坊单包体积上限（字节）：512 KB，防止滥用并适配 Cloudflare D1 单行存储 */
export const WORKSHOP_PACK_MAX_BYTES = 512 * 1024;
/** 社区工坊内容包封面图上限（字节）：180 KB（前端自动压缩为 16:9 WebP） */
export const WORKSHOP_COVER_MAX_BYTES = 180 * 1024;

export const WorkshopPackSummaryCountsSchema = z.object({
  characters: z.number().int().min(0).default(0),
  modules: z.number().int().min(0),
  acquaintances: z.number().int().min(0),
  npcs: z.number().int().min(0),
  items: z.number().int().min(0),
  weapons: z.number().int().min(0),
  cyberware: z.number().int().min(0),
  braindances: z.number().int().min(0),
  chipContents: z.number().int().min(0),
  listings: z.number().int().min(0),
});
export type WorkshopPackSummaryCounts = z.infer<typeof WorkshopPackSummaryCountsSchema>;

export function workshopPackSummary(pack: WorkshopPack): WorkshopPackSummaryCounts {
  return {
    characters: pack.characters.length,
    modules: pack.modules.length,
    acquaintances: pack.acquaintances.length,
    npcs: pack.npcs.length,
    items: pack.items.length,
    weapons: pack.items.filter((item) => item.kind === "weapon").length,
    cyberware: pack.cyberware.length,
    braindances: pack.braindances.length,
    chipContents: pack.chipContents.length,
    listings: pack.shopListings.length + pack.ripperdocListings.length,
  };
}

/** 社区创意工坊广场中单个公开内容包的目录元数据 */
export const CommunityWorkshopSummarySchema = z.object({
  id: PackIdSchema,
  title: z.string().min(1).max(40),
  author: z.string().max(40),
  description: z.string().max(300),
  summary: WorkshopPackSummaryCountsSchema,
  entryCount: z.number().int().min(0),
  byteSize: z.number().int().min(0),
  downloads: z.number().int().min(0),
  revision: z.number().int().min(1),
  coverHash: z.string().nullable().default(null),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type CommunityWorkshopSummary = z.infer<typeof CommunityWorkshopSummarySchema>;

export const CommunityWorkshopListResponseSchema = z.object({
  items: z.array(CommunityWorkshopSummarySchema),
  total: z.number().int().min(0),
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1),
  hasMore: z.boolean(),
});
export type CommunityWorkshopListResponse = z.infer<typeof CommunityWorkshopListResponseSchema>;

export const CommunityWorkshopDownloadResponseSchema = z.object({
  item: CommunityWorkshopSummarySchema,
  pack: WorkshopPackSchema,
});
export type CommunityWorkshopDownloadResponse = z.infer<
  typeof CommunityWorkshopDownloadResponseSchema
>;

export const CommunityWorkshopPublishResponseSchema = z.object({
  item: CommunityWorkshopSummarySchema,
  /** 仅首次发布时一次性返回，作者凭此密钥更新或下架该内容包 */
  editToken: z.string().min(16).optional(),
});
export type CommunityWorkshopPublishResponse = z.infer<
  typeof CommunityWorkshopPublishResponseSchema
>;
