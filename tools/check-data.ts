import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  agendas,
  apartments,
  arcs,
  boardModules,
  braindances,
  canonTimeline,
  consequences,
  cyberware,
  DEFAULT_LOADOUT,
  DEFAULT_OPENING,
  DISTRICT_CENTERS,
  encounters,
  everydayLife,
  factions,
  fixers,
  gameContent,
  gameData,
  glossary,
  homes,
  items,
  jobTemplates,
  loadouts,
  locations,
  ncpdAlerts,
  npcs,
  npcTies,
  openings,
  POI_RIPPERDOC_META,
  POI_SHOP_META,
  quickhacks,
  RADAR_ANCHORS,
  ripperdocs,
  SERVICE_POINTS,
  sampleCharacters,
  shops,
  sidegigs,
  twists,
  vehicles,
  vMaleNpcVariant,
} from "@cp/content";
import {
  arcRules,
  BASE_RULES,
  BoardModuleSchema,
  boardPeople,
  boardStart,
  braindanceRules,
  CanonTimelineSchema,
  CharacterCardSchema,
  ConsequenceTableSchema,
  contentPriceIssues,
  cyberwareRules,
  domainDefinitions,
  EXTRACT_STAGE,
  factionsRules,
  GlossarySchema,
  hackingRules,
  inventoryRules,
  jobsRules,
  loadoutText,
  NARRATE_STAGE,
  ncpdRules,
  newGameWorld,
  normalizeBoard,
  npcRules,
  pickLoadouts,
  pickStartLocation,
  projectState,
  registry,
  START_CYBERWARE_RARITIES,
  safehouseRules,
  saveCharacter,
  schemaDoc,
  sidegigRules,
  TwistCatalogSchema,
  travelRules,
  worldRules,
} from "@cp/core";
import type { z } from "zod";
import { architectureBoundaryIssues } from "./architecture-boundaries";
import { ROOT } from "./assets/manifest";
import { merchantDataIssues } from "./merchant-data";
import { protocolIntegrityIssues } from "./protocol-integrity";

/**
 * pnpm check-data：检查架构边界、content schema、跨表引用和重复 id。
 * 有本机的官方译名表（pnpm terms 生成的 data/lore/terms.json）时顺带核对名字，只提醒不算失败
 */

const errors: string[] = [];
const notes: string[] = [];
errors.push(...architectureBoundaryIssues(ROOT));
errors.push(...protocolIntegrityIssues());
{
  const byId = new Map(domainDefinitions.map((d) => [d.id, d]));
  for (const domain of domainDefinitions) {
    if (![0, 1, 2, 3].includes(domain.layer)) {
      errors.push(`领域分层：${domain.id} 的 layer(${String(domain.layer)}) 超出 0–3 范围`);
    }
    for (const dep of domain.dependsOn) {
      const target = byId.get(dep);
      if (!target) {
        errors.push(`领域分层：${domain.id} 声明了不存在的依赖 ${dep}`);
      } else if (target.layer >= domain.layer) {
        errors.push(
          `领域分层：${domain.id}(L${domain.layer}) 不得依赖同层或高层 ${target.id}(L${target.layer})`,
        );
      }
    }
  }
}

function schema(label: string, s: z.ZodType, data: unknown): void {
  const r = s.safeParse(data);
  if (!r.success) {
    for (const issue of r.error.issues.slice(0, 5)) {
      errors.push(`${label}：${issue.path.join(".") || "（整体）"} ${issue.message}`);
    }
  }
}

function unique(label: string, ids: readonly string[]): Set<string> {
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) errors.push(`${label}：id 重复「${id}」`);
    seen.add(id);
  }
  return seen;
}

function refs(
  label: string,
  wanted: readonly string[],
  have: ReadonlySet<string>,
  what: string,
): void {
  for (const id of wanted)
    if (!have.has(id)) errors.push(`${label}：引用了不存在的${what}「${id}」`);
}

// 1. 按 schema 校验
schema("物品表 items", inventoryRules.ItemCatalogSchema, items);
schema("义体表 cyberware", cyberwareRules.CyberwareCatalogSchema, cyberware);
schema("快速破解 quickhacks", hackingRules.QuickhackCatalogSchema, quickhacks);
schema("义体医生 ripperdocs", cyberwareRules.RipperdocListSchema, ripperdocs);
schema("商店 shops", inventoryRules.ShopListSchema, shops);
schema("地点 locations", worldRules.LocationCatalogSchema, locations);
schema("路上偶遇 encounters", travelRules.EncounterCatalogSchema, encounters);
schema("势力 factions", factionsRules.FactionCatalogSchema, factions);
schema("势力动向 agendas", factionsRules.AgendaCatalogSchema, agendas);
schema("NCPD 警情 ncpdAlerts", ncpdRules.AlertCatalogSchema, ncpdAlerts);
schema("开局住所 homes", safehouseRules.HomeCatalogSchema, homes);
schema("公寓 apartments", safehouseRules.ApartmentCatalogSchema, apartments);
schema("拳赛和赛车 sidegigs", sidegigRules.GigCatalogSchema, sidegigs);
schema("车型 vehicles", travelRules.VehicleCatalogSchema, vehicles);
schema("人物卡 npcs", npcRules.NpcCardSchema.strict().array(), npcs);
schema("人物卡变体 vMaleNpcVariant", npcRules.NpcCardSchema.strict(), vMaleNpcVariant);
schema("人物关系网 npcTies", npcRules.InitialNpcTieSchema.array(), npcTies);
schema("日常场所 everydayLife", npcRules.EverydayLifeSchema, everydayLife);
schema("中间人 fixers", jobsRules.FixerSchema.array(), fixers);
schema("转折素材 twists", TwistCatalogSchema, twists);
schema("后果参考表 consequences", ConsequenceTableSchema, consequences);
schema("委托模板 jobTemplates", jobsRules.JobTemplateCatalogSchema, jobTemplates);
schema("主板模块 boardModules", BoardModuleSchema.array(), boardModules);
schema("示例角色 characters", CharacterCardSchema.array(), sampleCharacters);
schema("黑话 glossary", GlossarySchema, glossary);
schema("原剧时间线 canonTimeline", CanonTimelineSchema, canonTimeline);

// 2. 重复 id
const itemIds = unique(
  "物品表",
  items.map((i) => i.id),
);
const chromeIds = unique(
  "义体表",
  cyberware.map((c) => c.id),
);
const quickhackIds = unique(
  "快速破解",
  quickhacks.map((q) => q.id),
);
const ultimateQuickhackIds = new Set(
  quickhacks.filter((q) => q.category === "ultimate").map((q) => q.id),
);
for (const item of items) {
  if (item.quickhackId !== undefined) {
    if (!quickhackIds.has(item.quickhackId)) {
      errors.push(`物品 ${item.id}：quickhackId「${item.quickhackId}」不在快速破解目录中`);
    }
    if (ultimateQuickhackIds.has(item.quickhackId)) {
      errors.push(`物品 ${item.id}：终极快速破解「${item.quickhackId}」不得作为常规市售商品芯片`);
    }
  }
}
for (const c of cyberware) {
  if (c.deckTraits !== undefined && c.slot !== "os" && c.slot !== "frontalCortex")
    errors.push(`义体 ${c.id}：只有操作系统或额叶皮质义体能带黑客硬件特化（deckTraits）`);
  if (c.deckTraits !== undefined && c.deckProfile === undefined)
    errors.push(`义体 ${c.id}：带 deckTraits 的黑客义体要写定性定位 deckProfile`);
  if (!c.archetypeId) {
    errors.push(`义体 ${c.id}：缺少 BodyRig 规则层原型 archetypeId`);
  } else {
    const arch = cyberwareRules.archetypeOf(c.archetypeId);
    if (!arch) {
      errors.push(`义体 ${c.id}：archetypeId「${c.archetypeId}」不在原型目录中`);
    } else {
      if (c.volumeCost !== undefined && c.volumeCost < arch.minVolume) {
        errors.push(
          `义体 ${c.id}：volumeCost(${c.volumeCost}) 低于原型 ${arch.id} 下限(${arch.minVolume})`,
        );
      }
    }
  }
  if (!c.grade) errors.push(`义体 ${c.id}：缺少工业规格 grade`);
  if (c.volumeCost === undefined) errors.push(`义体 ${c.id}：缺少挂点容积 volumeCost`);
  if (!c.visibility) errors.push(`义体 ${c.id}：缺少社会可见度 visibility`);
}
const locationIds = unique(
  "地点",
  locations.map((l) => l.id),
);
const vehicleIds = unique(
  "车型",
  vehicles.map((v) => v.id),
);
const fixerIds = unique(
  "中间人",
  fixers.map((f) => f.id),
);
const twistIds = unique(
  "转折素材",
  twists.map((t) => t.id),
);
unique(
  "主板模块",
  boardModules.map((m) => m.id),
);
const loadoutIds = unique(
  "行装",
  loadouts.map((l) => l.id),
);
const openingIds = unique(
  "开场",
  openings.map((o) => o.id),
);
unique(
  "义体医生",
  ripperdocs.map((d) => d.id),
);
unique(
  "商店",
  shops.map((s) => s.id),
);
unique(
  "人物卡",
  (npcs as readonly { id: string }[]).map((n) => n.id),
);
const npcChromeCatalog = cyberwareRules.cyberwareCatalog(gameData);
function npcRigHealthIssues(n: (typeof npcs)[number], prefix: string): string[] {
  if (!n.body?.cyberware.length) return [];
  const rig = npcRules.ensureNpcBodyRig(n, gameData);
  const issues: string[] = [];
  for (const item of Object.values(rig.items)) {
    const status = cyberwareRules.itemAvailability(rig, item);
    if (!status.usable)
      issues.push(
        `${prefix}：${npcChromeCatalog.get(item.modelId)?.name ?? item.modelId} 开局不可用：${status.reason}`,
      );
  }
  for (const hz of cyberwareRules.deriveRigHazards(rig, npcChromeCatalog)) {
    if (hz.kind === "cascade") {
      issues.push(`${prefix}：${hz.title}`);
    }
  }
  return issues;
}

// 人物卡的身体：原作人物都要写；装备和义体只能用物品表、义体表里有的，并满足挂点和开局可用性要求
const allNpcCards = [...npcs, vMaleNpcVariant];
for (const n of allNpcCards) {
  if (n.alias !== undefined && n.alias.trim().toLowerCase() === n.name.trim().toLowerCase()) {
    errors.push(`人物 ${n.id}：alias「${n.alias}」与 name 重复，直接省略 alias`);
  }
  if (!n.body) {
    if (n.canon) errors.push(`人物 ${n.id}：原作人物要写 body（装备、义体）`);
    continue;
  }
  refs(`人物 ${n.id} 的装备`, n.body.gear, itemIds, "物品");
  refs(`人物 ${n.id} 的义体`, n.body.cyberware, chromeIds, "义体");
  for (const problem of npcRules.bodyProblems(n.body, gameData, n.id)) {
    errors.push(`人物 ${n.id} 的身体配置：${problem}`);
  }
  errors.push(...npcRigHealthIssues(n, `人物 ${n.id} 的 BodyRig`));
}
unique(
  "委托模板",
  jobTemplates.map((t) => t.kind),
);

// 3. 跨表引用
errors.push(...merchantDataIssues(gameData));
for (const l of loadouts) {
  refs(
    `行装 ${l.id}`,
    l.gear.map((g) => g.id),
    itemIds,
    "物品",
  );
  refs(`行装 ${l.id}`, l.cyberware ?? [], chromeIds, "义体");
  refs(`行装 ${l.id}`, l.vehicles ?? [], vehicleIds, "车型");
  if (l.keywords.length === 0) errors.push(`行装 ${l.id}：没有关键词，永远选不中`);
}
for (const o of openings) {
  refs(`开场 ${o.id}`, [o.location], locationIds, "地点");
  refs(
    `开场 ${o.id}`,
    o.gear.map((g) => g.id),
    itemIds,
    "物品",
  );
  refs(`开场 ${o.id}`, o.cyberware ?? [], chromeIds, "义体");
  for (const j of o.jobs ?? []) {
    if (j.fixer) refs(`开场 ${o.id} 的委托 ${j.id}`, [j.fixer], fixerIds, "中间人");
    if (j.location) refs(`开场 ${o.id} 的委托 ${j.id}`, [j.location], locationIds, "地点");
    if (j.risk < 1 || j.risk > 5)
      errors.push(`开场 ${o.id} 的委托 ${j.id}：风险星级 ${j.risk} 不在 1–5`);
  }
}
const castIds = new Set<string>([
  ...(npcs as readonly { id: string }[]).map((n) => n.id),
  ...fixers.map((f) => f.id),
]);
const scenarioFactionIds = new Set(factions.map((f) => f.id));
const scenarioCyberwareIds = new Set(cyberware.map((c) => c.id));
const scenarioDistrictIds = new Set(Object.keys(DISTRICT_CENTERS));
const braindanceIds = new Set(braindances.map((b) => b.id));
const encounterIds = new Set(encounters.map((e) => e.id));
const baseNpcById = new Map(npcs.map((n) => [n.id, n] as const));
for (const o of openings) {
  const openingCastIds = new Set<string>([
    ...castIds,
    ...((o.npcs ?? []) as readonly { id: string }[]).map((n) => n.id),
  ]);
  if (o.cast) refs(`开场 ${o.id} 的 cast`, o.cast, openingCastIds, "人物卡或中间人");
  if (o.npcs) {
    schema(`剧本 ${o.id} 的 npcs`, npcRules.NpcCardSchema.array(), o.npcs);
    for (const n of o.npcs) {
      if (n.alias !== undefined && n.alias.trim().toLowerCase() === n.name.trim().toLowerCase()) {
        errors.push(`剧本 ${o.id} 人物 ${n.id}：alias「${n.alias}」与 name 重复，直接省略 alias`);
      }
      if (n.home) refs(`剧本 ${o.id} 人物 ${n.id} 的 home`, [n.home], locationIds, "地点");
      if (n.hangouts) {
        refs(`剧本 ${o.id} 人物 ${n.id} 的 hangouts`, n.hangouts, locationIds, "地点");
        if (new Set(n.hangouts).size !== n.hangouts.length) {
          errors.push(`剧本 ${o.id} 人物 ${n.id}：hangouts 包含重复地点`);
        }
        if (n.home && n.hangouts.includes(n.home)) {
          errors.push(`剧本 ${o.id} 人物 ${n.id}：hangouts 不应重复包含 home（${n.home}）`);
        }
      }
      if (n.faction && n.faction !== "none") {
        refs(`剧本 ${o.id} 人物 ${n.id} 的 faction`, [n.faction], scenarioFactionIds, "势力");
      }
      if (n.body?.gear) refs(`剧本 ${o.id} 人物 ${n.id} 的 gear`, n.body.gear, itemIds, "物品");
      if (n.body?.cyberware) {
        refs(
          `剧本 ${o.id} 人物 ${n.id} 的 cyberware`,
          n.body.cyberware,
          scenarioCyberwareIds,
          "义体",
        );
        for (const problem of npcRules.bodyProblems(n.body, gameData, n.id)) {
          errors.push(`剧本 ${o.id} 人物 ${n.id} 的身体配置：${problem}`);
        }
        errors.push(...npcRigHealthIssues(n, `剧本 ${o.id} 人物 ${n.id} 的 BodyRig`));
      }
    }
  }
  if (o.fixers) {
    refs(
      `剧本 ${o.id} 的 fixers`,
      o.fixers.map((f) => f.id),
      openingCastIds,
      "人物卡",
    );
  }
  if (o.npcOverrides) {
    for (const [id, patch] of Object.entries(o.npcOverrides)) {
      refs(`剧本 ${o.id} 的 npcOverrides`, [id], openingCastIds, "人物卡");
      const base = baseNpcById.get(id);
      const home = patch.home ?? base?.home;
      const hangouts = patch.hangouts ?? base?.hangouts;
      if (patch.home) refs(`剧本 ${o.id} 覆写 ${id} 的 home`, [patch.home], locationIds, "地点");
      if (patch.hangouts)
        refs(`剧本 ${o.id} 覆写 ${id} 的 hangouts`, patch.hangouts, locationIds, "地点");
      if (hangouts && new Set(hangouts).size !== hangouts.length) {
        errors.push(`剧本 ${o.id} 覆写 ${id}：hangouts 包含重复地点`);
      }
      if (home && hangouts?.includes(home)) {
        errors.push(`剧本 ${o.id} 覆写 ${id}：hangouts 不应重复包含 home（${home}）`);
      }
    }
  }
  if (o.npcTies) {
    schema(`剧本 ${o.id} 的 npcTies`, npcRules.InitialNpcTieSchema.array(), o.npcTies);
    const scenarioTiePairs = new Set<string>();
    const scenarioTieCounts = new Map<string, number>();
    for (const tie of o.npcTies) {
      refs(`剧本 ${o.id} 关系网`, [tie.a, tie.b], openingCastIds, "人物卡");
      if (tie.a === tie.b) {
        errors.push(`剧本 ${o.id} 关系网：${tie.a} 不能与自己建立关系`);
      }
      const pair = tie.a < tie.b ? `${tie.a}|${tie.b}` : `${tie.b}|${tie.a}`;
      if (scenarioTiePairs.has(pair)) {
        errors.push(`剧本 ${o.id} 关系网：重复关系边 ${tie.a} <-> ${tie.b}`);
      }
      scenarioTiePairs.add(pair);
      scenarioTieCounts.set(tie.a, (scenarioTieCounts.get(tie.a) ?? 0) + 1);
      scenarioTieCounts.set(tie.b, (scenarioTieCounts.get(tie.b) ?? 0) + 1);
    }
    for (const [id, count] of scenarioTieCounts) {
      if (count > npcRules.TIES_KEPT) {
        errors.push(
          `剧本 ${o.id} 关系网：${id} 初始关系数 ${count} 超过上限 ${npcRules.TIES_KEPT}`,
        );
      }
    }
  }
  if (o.itemOverrides) {
    refs(`剧本 ${o.id} 的 itemOverrides`, Object.keys(o.itemOverrides), itemIds, "物品");
  }
  if (o.excludedShopItems) {
    refs(`剧本 ${o.id} 的 excludedShopItems`, o.excludedShopItems, itemIds, "物品");
  }
  if (o.excludedBraindances) {
    refs(`剧本 ${o.id} 的 excludedBraindances`, o.excludedBraindances, braindanceIds, "超梦录像");
  }
  if (o.excludedEncounters) {
    refs(`剧本 ${o.id} 的 excludedEncounters`, o.excludedEncounters, encounterIds, "偶遇");
  }
  if (o.agendas) {
    schema(`剧本 ${o.id} 的 agendas`, factionsRules.AgendaCatalogSchema, o.agendas);
    unique(
      `剧本 ${o.id} 势力动向`,
      o.agendas.map((a) => a.id),
    );
    for (const a of o.agendas) {
      refs(`剧本 ${o.id} 势力动向 ${a.id} 的势力`, [a.faction], scenarioFactionIds, "势力");
      refs(`剧本 ${o.id} 势力动向 ${a.id} 的对头`, a.rivals, scenarioFactionIds, "势力");
      if (a.rivals.includes(a.faction))
        errors.push(`剧本 ${o.id} 势力动向 ${a.id}：对头里写了自己`);
      for (const d of a.districts) {
        if (!scenarioDistrictIds.has(d))
          errors.push(`剧本 ${o.id} 势力动向 ${a.id}：城区「${d}」不在 map.ts 的城区表里`);
      }
      if (a.canon.length === 0) errors.push(`剧本 ${o.id} 势力动向 ${a.id}：没写参考依据`);
    }
  }
  if (o.canonTimeline) {
    schema(`剧本 ${o.id} 的 canonTimeline`, CanonTimelineSchema, o.canonTimeline);
  }
  if (o.arcs) {
    schema(`剧本 ${o.id} 的 arcs`, arcRules.ArcCatalogSchema, o.arcs);
    for (const arc of o.arcs) {
      refs(`剧本 ${o.id} 心事 ${arc.npc}`, [arc.npc], openingCastIds, "人物卡");
      if (arc.refs.length === 0)
        errors.push(`剧本 ${o.id} 心事 ${arc.npc}：没写参考的原作集数或任务`);
      for (const c of arc.concerns) {
        if (!/原作里|本作改编/.test(c.canon))
          errors.push(`剧本 ${o.id} 心事 ${c.id}：原作结局要写「原作里……」或标本作改编`);
      }
    }
  }
  for (const j of o.jobs ?? []) {
    if (o.cast && j.fixer && !o.cast.includes(j.fixer))
      errors.push(`开场 ${o.id} 的委托 ${j.id}：中间人 ${j.fixer} 不在这个开场的 cast 里`);
  }
}
refs("defaultCast", gameContent.defaultCast ?? [], castIds, "人物卡或中间人");
for (const t of jobTemplates) refs(`委托模板 ${t.kind}`, t.twists, twistIds, "转折");
refs("默认行装 DEFAULT_LOADOUT", [DEFAULT_LOADOUT], loadoutIds, "行装");
refs("默认开场 DEFAULT_OPENING", [DEFAULT_OPENING], openingIds, "开场");

// 4. 数值范围：照策划书的价格参考表（暂定，调平衡时两边一起改）
for (const item of items) errors.push(...contentPriceIssues("item", item));
for (const chrome of cyberware) errors.push(...contentPriceIssues("cyberware", chrome));

// 5. 官方译名（本机有译名表时）
const TERMS = join(ROOT, "data", "lore", "terms.json");
if (existsSync(TERMS)) {
  const t = JSON.parse(readFileSync(TERMS, "utf8")) as {
    seeds?: Record<string, { zh: string }[]>;
    catalogs?: Record<string, { zh: string }[]>;
  };
  const official = new Set(
    [...Object.values(t.seeds ?? {}), ...Object.values(t.catalogs ?? {})].flat().map((x) => x.zh),
  );
  const names: [string, string][] = [
    ...cyberware.map((c): [string, string] => ["义体", c.name]),
    ...items.map((i): [string, string] => ["物品", i.name]),
    ...quickhacks.map((q): [string, string] => ["快速破解", q.name]),
  ];
  const off = names.filter(([, n]) => !official.has(n));
  notes.push(
    off.length === 0
      ? "义体和物品的名字都在官方译名表里"
      : `有 ${off.length} 个义体或物品的名字不在官方译名表里（自创的可以不改，详细对照跑 pnpm terms）`,
  );
} else {
  notes.push("本机没有官方译名表 data/lore/terms.json，跳过译名核对（需要时先跑 pnpm terms）");
}

// 因果规则：提示词不教模型按生命百分比、人性扣点或属性加减决定结果
{
  const texts: [string, string][] = [
    ["常驻守则", BASE_RULES],
    ["抽取", EXTRACT_STAGE],
    ["写正文", NARRATE_STAGE],
    ...consequences.map((entry): [string, string] => [
      `后果素材 ${entry.label}`,
      entry.examples.join("\n"),
    ]),
    ...twists.map((entry): [string, string] => [`局面素材 ${entry.id}`, entry.text]),
    ...registry.rules.flatMap((m): [string, string][] =>
      [m.text, m.judge, m.narrate]
        .filter((t): t is string => t !== undefined)
        .map((t) => [`规则模块 ${m.id}`, t]),
    ),
    ...registry.commandTypes().flatMap((type): [string, string][] => {
      const s = registry.commandSchema(type);
      return s ? [[`指令 ${type} 的格式说明`, schemaDoc(s)]] : [];
    }),
  ];
  for (const [where, text] of texts) {
    for (const m of text.matchAll(/(?<![\w\d])[+−](\d+)/g)) {
      errors.push(`${where}：出现了「${m[0]}」，模型说明里不应以属性或点数加减代替实际条件`);
    }
    for (const m of text.matchAll(/\d+\s?%/g)) {
      errors.push(`${where}：出现了「${m[0]}」，伤害应记录具体损伤，不按固定生命百分比结算`);
    }
  }
  notes.push("提示词与后果/局面素材检查：不包含固定伤害百分比或属性加减公式；不依赖废弃换算表");
}

// 地图和偶遇：地点都要有坐标，偶遇只能写地点表里有的城区
unique(
  "路上偶遇",
  encounters.map((e) => e.id),
);
const districts = new Set(Object.keys(DISTRICT_CENTERS));
for (const l of locations) {
  if (l.x === undefined || l.y === undefined) errors.push(`地点 ${l.id}：没有地图坐标（map.ts）`);
  if (!districts.has(l.district))
    errors.push(`地点 ${l.id}：城区「${l.district}」不在 map.ts 的城区表里`);
}
for (const e of encounters) {
  for (const d of e.districts ?? []) {
    if (!districts.has(d)) errors.push(`偶遇 ${e.id}：城区「${d}」不在 map.ts 的城区表里`);
  }
}
// 偶遇按城区扩充（M3）：每个城区至少这么多条专属的（districts 里写了它的），全城通用的不算
const LOCAL_ENCOUNTERS_MIN = 10;
for (const d of districts) {
  const local = encounters.filter((e) => e.districts?.includes(d)).length;
  if (local < LOCAL_ENCOUNTERS_MIN)
    errors.push(`偶遇：城区「${d}」专属的只有 ${local} 条，至少要 ${LOCAL_ENCOUNTERS_MIN} 条`);
}

// 势力卡：地盘只写城区表里的城区，盟友和仇敌要在势力表里
const factionIds = unique(
  "势力",
  factions.map((f) => f.id),
);
for (const f of factions) {
  for (const d of f.turf)
    if (!districts.has(d)) errors.push(`势力 ${f.id}：地盘「${d}」不在 map.ts 的城区表里`);
  refs(`势力 ${f.id} 的盟友`, f.allies, factionIds, "势力");
  refs(`势力 ${f.id} 的仇敌`, f.enemies, factionIds, "势力");
  if (f.allies.includes(f.id) || f.enemies.includes(f.id))
    errors.push(`势力 ${f.id}：关系里写了自己`);
}

// 人物卡的常在地点、常出没地点、所属势力与肖像资源完整性校验
const npcIds = new Set(npcs.map((n) => n.id));
const npcNamesSeen = new Map<string, string>();
const portraitRoot = join(ROOT, "apps", "web", "public", "media", "portraits");
for (const n of allNpcCards) {
  const isVariant = n === vMaleNpcVariant;
  if (!isVariant) {
    const key = n.name.trim().toLowerCase();
    const prev = npcNamesSeen.get(key);
    if (prev) errors.push(`人物 ${n.id} 与 ${prev} 重名「${n.name}」`);
    else npcNamesSeen.set(key, n.id);
  }
  if (n.home) refs(`人物 ${n.id} 的常在地点`, [n.home], locationIds, "地点");
  if (n.hangouts) {
    refs(`人物 ${n.id} 的常出没地点`, n.hangouts, locationIds, "地点");
    if (new Set(n.hangouts).size !== n.hangouts.length) {
      errors.push(`人物 ${n.id}：hangouts 包含重复地点`);
    }
    if (n.home && n.hangouts.includes(n.home)) {
      errors.push(`人物 ${n.id}：hangouts 不应重复包含 home（${n.home}）`);
    }
  }
  if (n.faction && n.faction !== "none")
    refs(`人物 ${n.id} 的势力`, [n.faction], factionIds, "势力");
  const portraitKey = isVariant ? "v-male" : n.id;
  if (n.canon && !existsSync(join(portraitRoot, `${portraitKey}.webp`))) {
    errors.push(`人物 ${portraitKey}：缺少静态肖像 ${portraitKey}.webp`);
  }
}
refs(
  "中间人",
  fixers.map((f) => f.id),
  npcIds,
  "人物卡",
);
// 人物关系网 npcTies：引用存在、无自指、无重复无向边、单人关系数不超 TIES_KEPT
const tiePairs = new Set<string>();
const tieCounts = new Map<string, number>();
for (const t of npcTies) {
  if (!npcIds.has(t.a)) errors.push(`人物关系 npcTies：不存在人物 ${t.a}`);
  if (!npcIds.has(t.b)) errors.push(`人物关系 npcTies：不存在人物 ${t.b}`);
  if (t.a === t.b) errors.push(`人物关系 npcTies：${t.a} 不能与自己建立关系`);
  const pair = t.a < t.b ? `${t.a}|${t.b}` : `${t.b}|${t.a}`;
  if (tiePairs.has(pair)) errors.push(`人物关系 npcTies：重复关系边 ${t.a} <-> ${t.b}`);
  tiePairs.add(pair);
  tieCounts.set(t.a, (tieCounts.get(t.a) ?? 0) + 1);
  tieCounts.set(t.b, (tieCounts.get(t.b) ?? 0) + 1);
}
for (const [id, count] of tieCounts) {
  if (count > npcRules.TIES_KEPT) {
    errors.push(`人物关系 npcTies：${id} 初始关系数 ${count} 超过上限 ${npcRules.TIES_KEPT}`);
  }
}
// 日常场所 everydayLife：地点、人物与服务方引用存在
const shopIdSet = new Set(shops.map((s) => s.id));
const ripperdocIdSet = new Set(ripperdocs.map((d) => d.id));
for (const row of everydayLife) {
  refs(`日常场所 ${row.id} 的地点`, [row.location], locationIds, "地点");
  refs(`日常场所 ${row.id} 的人物`, row.people, npcIds, "人物卡");
  for (const svc of row.services) {
    if (!npcIds.has(svc.seller) && !shopIdSet.has(svc.seller) && !ripperdocIdSet.has(svc.seller)) {
      errors.push(`日常场所 ${row.id} 服务卖方「${svc.seller}」不在人物/商店/诊所表中`);
    }
  }
}
// 商家与诊所绑定的人物卡、服务点元数据键存在性校验
const servicePointIds = new Set(SERVICE_POINTS.map((p) => p.id));
for (const [poiId, meta] of Object.entries(POI_SHOP_META)) {
  if (!servicePointIds.has(poiId))
    errors.push(`POI_SHOP_META 键「${poiId}」不在 SERVICE_POINTS 中`);
  if (meta.faction && !factionIds.has(meta.faction)) {
    errors.push(`POI_SHOP_META[${poiId}] 势力「${meta.faction}」不在势力表中`);
  }
  if (meta.keeperNpc && !npcIds.has(meta.keeperNpc)) {
    errors.push(`POI_SHOP_META[${poiId}] 店主「${meta.keeperNpc}」不在人物卡表中`);
  }
}
for (const [poiId, meta] of Object.entries(POI_RIPPERDOC_META)) {
  if (!servicePointIds.has(poiId)) {
    errors.push(`POI_RIPPERDOC_META 键「${poiId}」不在 SERVICE_POINTS 中`);
  }
  if (meta.faction && !factionIds.has(meta.faction)) {
    errors.push(`POI_RIPPERDOC_META[${poiId}] 势力「${meta.faction}」不在势力表中`);
  }
  if (meta.keeperNpc && !npcIds.has(meta.keeperNpc)) {
    errors.push(`POI_RIPPERDOC_META[${poiId}] 医生「${meta.keeperNpc}」不在人物卡表中`);
  }
  if (meta.extraLocations) {
    refs(`POI_RIPPERDOC_META[${poiId}] 附加地点`, meta.extraLocations, locationIds, "地点");
  }
}
for (const shop of shops) {
  if (shop.keeperNpc && !npcIds.has(shop.keeperNpc)) {
    errors.push(`商店 ${shop.id}：keeperNpc「${shop.keeperNpc}」不在人物卡表中`);
  }
  if (shop.serviceNpcs) refs(`商店 ${shop.id} 的 serviceNpcs`, shop.serviceNpcs, npcIds, "人物卡");
}
// 用真实主件展开解剖树，而不是手写一份不会随内容变动的挂点名单。
const variantFit = new Map<string, string>();
const mountGoods = new Map<string, Set<string>>();
const chassisIds = new Set<string>();
function expandStockedMounts(stocked: (id: string) => boolean) {
  const parents = cyberware.flatMap((def) => {
    const arch = cyberwareRules.archetypeOf(cyberwareRules.resolveArchetypeId(def));
    if (
      !stocked(def.id) ||
      def.iconic ||
      (!arch?.spawnsMounts?.length && !arch?.spawnsNodes?.length)
    )
      return [];
    return cyberwareRules.resolveAllowedNodes(def).map((nodeId) => ({ id: def.id, nodeId }));
  });
  return cyberwareRules.buildRigFromInstalled(parents, npcChromeCatalog);
}
const coverageRig = expandStockedMounts(() => true);
for (const def of cyberware) {
  const arch = cyberwareRules.archetypeOf(cyberwareRules.resolveArchetypeId(def));
  if (!arch) continue;
  const mountId = cyberwareRules.resolveMountId(def);
  const allowed = cyberwareRules.resolveAllowedNodes(def);
  if (def.variantGroup) {
    const fit = `${arch.id}:${mountId}:${allowed.join(",")}`;
    const previous = variantFit.get(def.variantGroup);
    if (previous && previous !== fit)
      errors.push(`义体 ${def.id}：与同系列变体安装位置或基座不一致`);
    variantFit.set(def.variantGroup, fit);
  }
  if (arch.fbcChassis) {
    if (!def.iconic) chassisIds.add(def.id);
    continue;
  }
  for (const nodeId of allowed.includes("*") ? Object.keys(coverageRig.nodes) : allowed) {
    const mount = coverageRig.nodes[nodeId]?.mounts[mountId];
    const key = `${nodeId}.${mountId}`;
    if (!mount) {
      errors.push(`义体 ${def.id}：声明了不存在的挂点 ${key}`);
      continue;
    }
    const spec = {
      modelId: def.id,
      archetypeId: arch.id,
      nodeId,
      mountId,
      allowedNodes: allowed,
      volumeCost: def.volumeCost,
    };
    const { block } = cyberwareRules.installConstraints(coverageRig, spec);
    if (block) {
      errors.push(`义体 ${def.id}：无法装到 ${key}：${block}`);
      continue;
    }
    if (def.iconic) continue;
    const goods = mountGoods.get(key) ?? new Set<string>();
    goods.add(def.id);
    mountGoods.set(key, goods);
  }
}
mountGoods.set("torso.chassis_frame", chassisIds);
for (const node of Object.values(coverageRig.nodes)) {
  for (const mount of Object.values(node.mounts)) {
    const key = `${node.id}.${mount.id}`;
    if (!mountGoods.get(key)?.size) errors.push(`挂点 ${key} 缺少可装配的常规义体`);
  }
}
for (const doc of ripperdocs) {
  const label = `义体诊所 ${doc.id}`;
  const shelf = unique(`${label} 的货架`, doc.shelf);
  refs(`${label} 的货架`, doc.shelf, chromeIds, "义体");
  refs(`${label} 的初始库存`, Object.keys(doc.initialStock ?? {}), shelf, "上架型号");
  const stocked = (id: string) => shelf.has(id) && (doc.initialStock?.[id] ?? 1) > 0;
  for (const [key, goods] of mountGoods) {
    if (![...goods].some(stocked)) errors.push(`${label}：${key} 没有常规现货`);
  }
  const available = expandStockedMounts(stocked);
  for (const node of Object.values(coverageRig.nodes)) {
    for (const mount of Object.values(node.mounts)) {
      if (!available.nodes[node.id]?.mounts[mount.id]) {
        errors.push(`${label}：缺少能解锁 ${node.id}.${mount.id} 的常规主件`);
      }
    }
  }
  if (doc.keeperNpc && !npcIds.has(doc.keeperNpc)) {
    errors.push(`义体诊所 ${doc.id}：keeperNpc「${doc.keeperNpc}」不在人物卡表中`);
  }
  if (doc.serviceNpcs) refs(`义体诊所 ${doc.id} 的 serviceNpcs`, doc.serviceNpcs, npcIds, "人物卡");
}

// 势力动向的种子：势力和对头要在势力表里，能争的城区要在城区表里，每条要有原作参考
unique(
  "势力动向",
  agendas.map((a) => a.id),
);
for (const a of agendas) {
  refs(`势力动向 ${a.id} 的势力`, [a.faction], factionIds, "势力");
  refs(`势力动向 ${a.id} 的对头`, a.rivals, factionIds, "势力");
  if (a.rivals.includes(a.faction)) errors.push(`势力动向 ${a.id}：对头里写了自己`);
  for (const d of a.districts)
    if (!districts.has(d)) errors.push(`势力动向 ${a.id}：城区「${d}」不在 map.ts 的城区表里`);
  if (a.canon.length === 0) errors.push(`势力动向 ${a.id}：没写参考的原作任务`);
}

// 心事的种子：人物要是原作人物卡，要写参考的原作任务；每件心事的原作结局要写原作里怎样或标本作改编
schema("心事 arcs", arcRules.ArcCatalogSchema, arcs);
const canonNpcIds = new Set(npcs.filter((n) => n.canon).map((n) => n.id));
for (const a of arcs) {
  refs(`心事 ${a.npc}`, [a.npc], canonNpcIds, "原作人物");
  if (a.refs.length === 0) errors.push(`心事 ${a.npc}：没写参考的原作任务`);
  for (const c of a.concerns) {
    if (!/原作里|本作改编/.test(c.canon))
      errors.push(`心事 ${c.id}：原作结局要写「原作里……」或标本作改编`);
  }
}

// 固定作品目录；片段时长与材料引用在 schema 中校验，不再要求小游戏答案。
schema("超梦作品 braindances", braindanceRules.BdWorkListSchema, braindances);

// NCPD 警情：只能写 NCPD 管得到的城区
unique(
  "NCPD 警情",
  ncpdAlerts.map((a) => a.id),
);
for (const a of ncpdAlerts) {
  for (const d of a.districts ?? []) {
    if (!districts.has(d)) errors.push(`NCPD 警情 ${a.id}：城区「${d}」不在 map.ts 的城区表里`);
    if (ncpdRules.ALERT_EXCLUDED_DISTRICTS.includes(d))
      errors.push(`NCPD 警情 ${a.id}：${d}NCPD 管不到`);
  }
}

// 开局住所：地点要在地点表里，每个出身最多一处，要有 default
unique(
  "开局住所",
  homes.map((h) => h.id),
);
unique(
  "开局住所的出身",
  homes.map((h) => h.origin),
);
if (!homes.some((h) => h.origin === "default"))
  errors.push("开局住所：没有 origin 为 default 的一处");
for (const h of homes) {
  if (!locations.some((l) => l.id === h.location))
    errors.push(`开局住所 ${h.id}：地点 ${h.location} 不在地点表里`);
}

// 能买的公寓：id 不和开局住所撞，地点要在地点表里，来源要标原作依据、本作改编或待核对
unique("开局住所和公寓", [...homes.map((h) => h.id), ...apartments.map((a) => a.id)]);
const apartmentLocations = new Set<string>([
  ...locationIds,
  ...SERVICE_POINTS.map((p) => `poi:${p.id}`),
]);
for (const a of apartments) {
  refs(`公寓 ${a.id}`, [a.location, ...(a.poiIds ?? [])], apartmentLocations, "地点");
  if (!/原作依据|本作改编|待核对/.test(a.source))
    errors.push(`公寓 ${a.id}：来源要标原作依据、本作改编或待核对`);
}

// 拳赛和赛车：地点要在地点表里，对手不重复，赢了拿的要比押金多，来源要标原作依据、本作改编或待核对
unique(
  "拳赛和赛车",
  sidegigs.map((g) => g.id),
);
unique(
  "拳赛和赛车的对手",
  sidegigs.map((g) => g.opponent),
);
for (const g of sidegigs) {
  refs(`拳赛和赛车 ${g.id}`, [g.location], locationIds, "地点");
  if (g.purse <= g.stake) errors.push(`拳赛和赛车 ${g.id}：奖金 ${g.purse} 不比押金 ${g.stake} 多`);
  if (!/原作依据|本作改编|待核对/.test(g.source))
    errors.push(`拳赛和赛车 ${g.id}：来源要标原作依据、本作改编或待核对`);
}
for (const kind of ["fight", "race"] as const) {
  const n = sidegigs.filter((g) => g.kind === kind).length;
  if (n < 3) notes.push(`${sidegigRules.GIG_KIND_LABELS[kind]}只有 ${n} 场，M2b 计划每种 3 场`);
}

// 隐藏信息不能进玩家投影：每个开场建一个示例世界跑 projectState，
// 键名里不能有 truth、answer、twist、secret 这类；开场委托塞一段带标记的 twist，投影里不能出现它的原文
const HIDDEN_KEY = /truth|answer|twist|secret|hidden|spoiler|solution/i;
const TWIST_MARK = "【隐藏转折探针：这段只给叙事模型看】";
let planted = 0;
for (const o of openings) {
  const baseJobs =
    o.jobs && o.jobs.length > 0
      ? o.jobs
      : [
          {
            id: "probe-twist",
            title: "匿名委托探针",
            client: "匿名客户",
            risk: 1,
            reward: 1000,
            conflict: "测试隐秘冲突",
            afterMinutes: 60,
          },
        ];
  const probe = {
    ...o,
    jobs: baseJobs.map((j) => ({ ...j, twist: `${TWIST_MARK}${j.id}` })),
  };
  planted += probe.jobs.length;
  const mergedProbeNpcMap = new Map(npcs.map((n) => [n.id, n] as const));
  if (o.npcOverrides) {
    for (const [id, patch] of Object.entries(o.npcOverrides)) {
      const existing = mergedProbeNpcMap.get(id);
      if (existing) mergedProbeNpcMap.set(id, { ...existing, ...patch });
    }
  }
  for (const n of o.npcs ?? []) mergedProbeNpcMap.set(n.id, n);
  const mergedProbeFixers = o.fixers
    ? [
        ...(gameContent.fixers ?? []).filter((f) => !o.fixers?.some((sf) => sf.id === f.id)),
        ...o.fixers,
      ]
    : gameContent.fixers;
  const mergedProbeTies = o.npcTies
    ? o.replaceNpcTies
      ? [...o.npcTies]
      : [...(gameContent.npcTies ?? []), ...o.npcTies]
    : gameContent.npcTies;
  const world = newGameWorld(
    {
      startTime: Date.UTC(2077, 9, 1, 22) / 60000,
      opening: probe.id,
      loadouts: [DEFAULT_LOADOUT],
    },
    {
      ...gameContent,
      npcs: [...mergedProbeNpcMap.values()],
      ...(mergedProbeFixers ? { fixers: mergedProbeFixers } : {}),
      ...(mergedProbeTies ? { npcTies: mergedProbeTies } : {}),
      openings: [probe],
    },
  );
  const view = projectState(world, [], gameData);
  const walk = (v: unknown, path: string): void => {
    if (Array.isArray(v)) {
      for (const [i, x] of v.entries()) walk(x, `${path}[${i}]`);
      return;
    }
    if (v === null || typeof v !== "object") return;
    for (const [k, x] of Object.entries(v)) {
      if (HIDDEN_KEY.test(k))
        errors.push(`玩家投影（开场 ${o.id}）：${path}.${k} 像是隐藏信息的字段名`);
      walk(x, `${path}.${k}`);
    }
  };
  walk(view, "state");
  if (JSON.stringify(view).includes(TWIST_MARK))
    errors.push(`玩家投影（开场 ${o.id}）：委托的隐藏转折原文进了投影`);
}
if (planted === 0) errors.push("玩家投影：没有一个开场带委托，隐藏转折的检查没覆盖到");

// 示例角色（官方预设模板）：校验主板义体、开局武器/载具、落脚点、旧识引用以及真实建档初始化
const radarAnchorIds = new Set(RADAR_ANCHORS.map((a) => a.id));
const startWeaponIds = new Set(
  items.filter((i) => i.kind === "weapon" && !i.iconic && i.rarity !== undefined).map((i) => i.id),
);
const npcNameById = new Map(npcs.map((n) => [n.id, n.name] as const));
for (const card of sampleCharacters) {
  const label = `示例角色「${card.name}」`;
  if (!card.board) {
    errors.push(`${label}：缺少主板配置 board`);
    continue;
  }
  const normalized = normalizeBoard(card.board, { cyberware });
  if (!normalized.ok) {
    errors.push(`${label}：主板义体校验失败（${normalized.error}）`);
  }
  for (const c of card.board.cyberware) {
    const def = cyberware.find((item) => item.id === c.id);
    if (def && (def.iconic || !START_CYBERWARE_RARITIES.has(def.rarity))) {
      errors.push(`${label}：开局义体「${c.id}」不在创建可用稀有度范围内`);
    }
  }
  refs(`${label}的开局武器`, card.board.kit.weapons, startWeaponIds, "可用开局武器");
  if (card.board.kit.vehicle) {
    refs(`${label}的开局载具`, [card.board.kit.vehicle], vehicleIds, "车型");
  }
  if (card.board.startLocation) {
    refs(`${label}的开局地点`, [card.board.startLocation], radarAnchorIds, "开局地图锚点");
  }
  const modulePeopleIds = new Set(boardPeople(card.board).map((p) => p.id));
  for (const a of card.board.acquaintances) {
    if (a.custom || modulePeopleIds.has(a.id)) continue;
    const canonName = npcNameById.get(a.id);
    if (!canonName) {
      errors.push(`${label}：旧识引用了不存在的人物「${a.id}」`);
    } else if (canonName !== a.name) {
      errors.push(`${label}：旧识「${a.id}」的名字是「${a.name}」，人物表里是「${canonName}」`);
    }
  }
  try {
    const matchInput = loadoutText(card);
    const start = boardStart(card);
    const startLocation =
      card.board.startLocation ?? pickStartLocation(matchInput, loadouts, "megabuilding-h10");
    newGameWorld(
      {
        startTime: Date.UTC(2077, 9, 1, 22) / 60000,
        opening: DEFAULT_OPENING,
        character: saveCharacter(card),
        loadouts: pickLoadouts(matchInput, loadouts, DEFAULT_LOADOUT),
        startLocation,
        ...(start ? { board: start } : {}),
      },
      gameContent,
    );
  } catch (error) {
    errors.push(
      `${label}：模拟建档初始化失败（${error instanceof Error ? error.message : String(error)}）`,
    );
  }
}

const counts = `物品 ${items.length}、义体 ${cyberware.length}、快速破解 ${quickhacks.length}、地点 ${locations.length}、人物 ${npcs.length}、主板模块 ${boardModules.length}、预设角色 ${sampleCharacters.length}、商店 ${shops.length}、义体医生 ${ripperdocs.length}、委托模板 ${jobTemplates.length}、偶遇 ${encounters.length}、车型 ${vehicles.length}、势力 ${factions.length}、势力动向 ${agendas.length}、心事 ${arcs.length}、超梦录像 ${braindances.length}、NCPD 警情 ${ncpdAlerts.length}、开局住所 ${homes.length}、公寓 ${apartments.length}、拳赛和赛车 ${sidegigs.length}`;
for (const n of notes) console.log(n);
if (errors.length > 0) {
  console.log(`数据检查没通过，${errors.length} 处问题（${counts}）：`);
  for (const e of errors) console.log(`  ${e}`);
  process.exitCode = 1;
} else {
  console.log(`数据检查通过：${counts}`);
}
