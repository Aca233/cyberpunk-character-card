import { stateOf } from "../../domains";
import type { PlayerView } from "../../game";
import type { WorldState } from "../../kernel/world";
import { CombatStateSchema } from "../../systems/combat";
import { CyberwareStateSchema, cyberwareCatalog, ripperdocList } from "../../systems/cyberware";
import {
  CATEGORY_LABELS,
  HACK_LOAD_LABELS,
  mentionsHacking,
  quickhackCatalog,
} from "../../systems/hacking";
import { HackingStateSchema } from "../../systems/hacking/schema";
import {
  formatWeaponWithMods,
  InventoryStateSchema,
  itemCatalog,
  shopList,
  summarizeAbility,
  withMerchants,
  withWorldObjects,
} from "../../systems/inventory";
import { NpcStateSchema, onStage } from "../../systems/npc";
import { WorldClockStateSchema } from "../../systems/world";
import { catalogNameAliases, foldEntityAlias } from "../entity-aliases";

/**
 * 已登记到世界的独立物件/自定义改装物件简要索引（放在用户消息侧，避免污染系统层的静态物品基表缓存）。
 */
export function worldObjectsIndexSection(world: WorldState): string | undefined {
  const objects = InventoryStateSchema.parse(stateOf(world, "inventory")).objects;
  const entries = Object.entries(objects).filter(([id]) => !id.startsWith("wpn:"));
  if (entries.length === 0) return undefined;
  const lines = entries
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, obj]) => {
      const def = obj.definition;
      const holder =
        obj.holder === "player"
          ? "玩家持有"
          : obj.holder.startsWith("shop:")
            ? `商店 ${obj.holder.slice(5)} 在库`
            : obj.holder.startsWith("npc:")
              ? `人物 ${obj.holder.slice(4)} 持有`
              : `存放于 ${obj.location ?? obj.holder}`;
      return `- ${id} ${def.name}（${holder}；来源：${obj.origin}）`;
    });
  return `【本存档已登记的独立物件索引】（复用同一 id，禁止重复新建）\n${lines.join("\n")}`;
}

/** 索引与详情都合入世界里实际登记的独立物件，交给 NPC 后也保留同一身份。 */
export function extractCatalogData(
  world: WorldState,
  data: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  return withWorldObjects(data, InventoryStateSchema.parse(stateOf(world, "inventory")).objects);
}

/** 匹配只负责展开长说明；同时支持按全名或末段常用短名（如「莱克星顿」「螳螂刀」）命中目录项。 */
function mentioned(text: string, ...names: readonly (string | undefined)[]): boolean {
  return names.some(
    (name) =>
      name &&
      catalogNameAliases(name).some((alias) => {
        const key = foldEntityAlias(alias);
        return key.length >= 2 && text.includes(key);
      }),
  );
}

/** 物件索引与能力说明共享相关性，不让无能力长文的物件从 ID 候选中消失。 */
function relevantCatalog(
  world: WorldState,
  view: PlayerView,
  data: Readonly<Record<string, unknown>>,
  text: string,
) {
  const query = foldEntityAlias(text);
  const inventory = InventoryStateSchema.parse(stateOf(world, "inventory"));
  const itemIds = new Set(Object.keys(view.inventory.details));
  for (const detail of Object.values(view.inventory.details)) {
    if (detail.baseId) itemIds.add(detail.baseId);
  }
  for (const mods of Object.values(view.inventory.mods)) {
    for (const mod of mods) itemIds.add(mod.id);
  }
  const chromeIds = new Set(view.cyberware.map((c) => c.id));
  const clock = WorldClockStateSchema.parse(stateOf(world, "world"));
  const stage = { location: clock.location, sceneStartedAt: clock.sceneStartedAt };
  for (const npc of Object.values(NpcStateSchema.parse(stateOf(world, "npc")).npcs)) {
    if (!onStage(npc, stage) && !mentioned(query, npc.id, npc.name, npc.alias)) continue;
    for (const id of npc.body?.gear ?? []) itemIds.add(id);
    for (const id of npc.body?.cyberware ?? []) chromeIds.add(id);
  }

  const combat = CombatStateSchema.safeParse(stateOf(world, "combat"));
  if (combat.success) {
    const collectLoot = (
      ids: readonly string[],
      specs: Readonly<
        Record<
          string,
          {
            readonly weaponState?:
              | {
                  readonly baseId: string;
                  readonly mods: Readonly<Record<string, string | undefined>>;
                }
              | undefined;
          }
        >
      >,
    ) => {
      for (const id of ids) {
        itemIds.add(id);
        const ws = specs[id]?.weaponState;
        if (ws) {
          itemIds.add(ws.baseId);
          for (const modId of Object.values(ws.mods)) {
            if (modId) itemIds.add(modId);
          }
        }
      }
    };
    for (const foe of combat.data.active?.foes ?? []) {
      collectLoot(foe.carry, foe.carrySpecs);
    }
    for (const left of combat.data.groundLoot) {
      if (left.location === clock.location) collectLoot(left.items, left.itemSpecs);
    }
  }

  const catalog = itemCatalog(extractCatalogData(world, data));
  const chrome = cyberwareCatalog(data);
  for (const item of catalog.values()) {
    if (mentioned(query, item.id, item.name)) itemIds.add(item.id);
  }
  for (const part of chrome.values()) {
    if (mentioned(query, part.id, part.name)) chromeIds.add(part.id);
  }
  for (const id of itemIds) {
    const baseId = inventory.objects[id]?.baseId;
    if (baseId) itemIds.add(baseId);
    const ws = inventory.objects[id]?.weaponState;
    if (ws) {
      itemIds.add(ws.baseId);
      for (const modId of Object.values(ws.mods)) {
        if (modId) itemIds.add(modId);
      }
    }
    const def = catalog.get(id);
    if (def?.preInstalledMods) {
      for (const modId of Object.values(def.preInstalledMods)) {
        if (modId) itemIds.add(modId);
      }
    }
  }

  return { inventory, catalog, chrome, itemIds, chromeIds, clock, query };
}

/** 本轮候选只列 ID 与名字；商家相关库存使用已落盘现货，不把缺货目录当作持有事实。 */
export function extractCatalogLookup(
  world: WorldState,
  view: PlayerView,
  data: Readonly<Record<string, unknown>>,
  text: string,
  hackingActive = false,
): string | undefined {
  const { inventory, catalog, chrome, itemIds, chromeIds, clock, query } = relevantCatalog(
    world,
    view,
    data,
    text,
  );
  const cyber = CyberwareStateSchema.parse(stateOf(world, "cyberware"));
  for (const shop of shopList(withMerchants(data, inventory.merchants))) {
    if (shop.location !== clock.location && !mentioned(query, shop.id, shop.name, shop.keeper))
      continue;
    const stock = inventory.merchants[shop.id]?.stock;
    for (const id of stock
      ? Object.keys(stock).filter((id) => (stock[id] ?? 0) > 0)
      : shop.shelf.filter((id) => (shop.initialStock?.[id] ?? 1) > 0))
      itemIds.add(id);
  }
  for (const doc of ripperdocList(data, cyber)) {
    if (doc.location !== clock.location && !mentioned(query, doc.id, doc.name)) continue;
    const stock = cyber.clinics[doc.id]?.stock;
    for (const id of stock
      ? Object.keys(stock).filter((id) => (stock[id] ?? 0) > 0)
      : doc.shelf.filter((id) => (doc.initialStock?.[id] ?? 1) > 0))
      chromeIds.add(id);
  }
  // 货架上带预装配件或实例状态的武器同样保留其基础型号与全部配件身份。
  for (const id of itemIds) {
    const baseId = inventory.objects[id]?.baseId;
    if (baseId) itemIds.add(baseId);
    const ws = inventory.objects[id]?.weaponState;
    if (ws) {
      itemIds.add(ws.baseId);
      for (const mod of Object.values(ws.mods)) if (mod) itemIds.add(mod);
    }
    for (const mod of Object.values(catalog.get(id)?.preInstalledMods ?? {}))
      if (mod) itemIds.add(mod);
  }
  const sections: string[] = [];
  if (itemIds.size > 0) {
    const lines = [...itemIds].sort().map((id) => {
      const name = catalog.get(id)?.name;
      const base = inventory.objects[id]?.weaponState?.baseId ?? inventory.objects[id]?.baseId;
      return `- ${id}${name ? ` ${name}` : ""}${base ? `（基础型号 ${base}）` : ""}`;
    });
    sections.push(
      `【本轮物件候选索引】（名字相同须按已有身份核对，不凭名字认定持有）\n${lines.join("\n")}`,
    );
  }
  if (chromeIds.size > 0) {
    sections.push(
      `【本轮义体候选索引】\n${[...chromeIds]
        .sort()
        .map((id) => `- ${id}${chrome.get(id)?.name ? ` ${chrome.get(id)?.name}` : ""}`)
        .join("\n")}`,
    );
  }
  const hacking = HackingStateSchema.safeParse(stateOf(world, "hacking") ?? {});
  if (
    hackingActive ||
    (hacking.success && (hacking.data.dive !== null || hacking.data.thermal.heat > 0)) ||
    mentionsHacking(text)
  ) {
    const programs = [...quickhackCatalog(data).values()].map(
      (hack) => `- ${hack.id} ${hack.name}`,
    );
    if (programs.length > 0) sections.push(`【快速破解程序候选索引】\n${programs.join("\n")}`);
  }
  return sections.length > 0 ? sections.join("\n\n") : undefined;
}

/** 抽取不负责创作：只按简短摘要展开随身、战利品、在场人物提及或本轮明确谈及物件的能力；未提及的整店货架不展开。 */
export function extractCatalogDetails(
  world: WorldState,
  view: PlayerView,
  data: Readonly<Record<string, unknown>>,
  text: string,
  hackingActive = false,
): string | undefined {
  const { inventory, catalog, chrome, itemIds, chromeIds } = relevantCatalog(
    world,
    view,
    data,
    text,
  );

  const details: string[] = [];
  for (const item of catalog.values()) {
    const obj = inventory.objects[item.id];
    const ws = obj?.weaponState;
    const displayName = ws ? formatWeaponWithMods(item.name, ws, catalog) : item.name;
    const isRelevant = itemIds.has(item.id);
    if (!isRelevant) continue;
    if (obj?.kind === "customized" && ws) {
      const baseDef = catalog.get(ws.baseId);
      if (baseDef && item.ability === baseDef.ability && itemIds.has(ws.baseId)) {
        details.push(`- ${item.id} ${displayName}（基于 ${ws.baseId}）`);
        continue;
      }
    }
    const summary = summarizeAbility(item.ability, 48);
    if (summary) {
      details.push(`- ${item.id} ${displayName}：${summary}`);
    }
  }
  for (const part of chrome.values()) {
    if (chromeIds.has(part.id)) {
      const summary = summarizeAbility(part.ability, 48);
      if (summary) details.push(`- ${part.id} ${part.name}：${summary}`);
    }
  }
  const sections: string[] = [];
  if (details.length > 0) sections.push(`【本轮相关物件能力】\n${details.join("\n")}`);
  const hacking = HackingStateSchema.safeParse(stateOf(world, "hacking") ?? {});
  const hackRelevant =
    hackingActive ||
    (hacking.success && (hacking.data.dive !== null || hacking.data.thermal.heat > 0)) ||
    mentionsHacking(text);
  if (hackRelevant) {
    const qLines = [...quickhackCatalog(data).values()].map((q) => {
      const tags = [
        CATEGORY_LABELS[q.category],
        HACK_LOAD_LABELS[q.load],
        ...(q.requiresFoothold ? ["需先破冰建立足点"] : []),
      ].join("/");
      const req = q.targetRequirement ? `［接口前提：${q.targetRequirement}］` : "";
      return `- ${q.id} ${q.name}（${tags}）${req}：${q.effect}`;
    });
    if (qLines.length > 0) {
      sections.push(
        `【快速破解程序芯片目录（供 hack / deckLoad / npcHack 对照）】\n${qLines.join("\n")}`,
      );
    }
  }
  return sections.length > 0 ? sections.join("\n\n") : undefined;
}
