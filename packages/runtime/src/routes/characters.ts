import {
  boardModules,
  cyberware,
  factions,
  items,
  loadouts,
  locations,
  npcs,
  openings,
  quickhacks,
  vehicles,
  vMaleNpcVariant,
} from "@cp/content";
import {
  BoardSchema,
  BoardSlotSchema,
  CharacterCardSchema,
  type Clock,
  CyberwareGenerateRequestSchema,
  cyberwareRules,
  EquipmentGenerateRequestSchema,
  EquipmentSetGenerateRequestSchema,
  generateCyberwareDraft,
  generateEquipmentDraft,
  generateEquipmentSetDraft,
  interpretModule,
  interpretNpc,
  type LlmClient,
  normalizeBoard,
  npcRules,
  pruneAcquaintances,
  START_CYBERWARE_RARITIES,
  startKitIssues,
  workshopEntityPackId,
} from "@cp/core";
import { type Context, Hono } from "hono";
import { z } from "zod";
import type { CharacterStore } from "../characters";
import { AbortedError, UpstreamError } from "../providers/http";
import { randomHex } from "../random";
import type { WorkshopStore } from "../workshop";
import { requiredPackIds, workshopRuntime } from "../workshop-content";

async function readCard(c: Context, workshop?: WorkshopStore) {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return { ok: false as const, error: "请求体不是合法的 JSON" };
  }
  const parsed = CharacterCardSchema.safeParse(raw);
  if (parsed.success) {
    if (!parsed.data.board) return { ok: true as const, card: parsed.data };
    const required = requiredPackIds(parsed.data.board, parsed.data.replacesNpcId);
    const packs = ((await workshop?.list()) ?? [])
      .filter((entry) => entry.enabled || required.has(entry.pack.id))
      .map((entry) => entry.pack);
    const runtime = workshopRuntime(packs);
    const scenarioNpcs = openings.flatMap((o) => o.npcs ?? []);
    // 按内容表重算开局义体快照并校验部位容量，再检查角色卡结构。
    // 允许所有剧本的人物；进入具体剧本时再次核对实际卡司。
    const board = pruneAcquaintances(parsed.data.board, [
      ...(runtime.content.npcs ?? npcs),
      ...scenarioNpcs,
    ]);
    const issues = startKitIssues(
      board.kit,
      runtime.content.items ?? items,
      runtime.content.vehicles ?? vehicles,
    );
    for (const a of parsed.data.board.acquaintances)
      if (!board.acquaintances.some((n) => n.id === a.id))
        issues.push(`旧识不存在：${a.name}（${a.id}）`);
    if (issues.length) return { ok: false as const, error: issues.join("；") };
    const fixed = normalizeBoard(board, { cyberware: runtime.content.cyberware ?? cyberware });
    if (!fixed.ok) return { ok: false as const, error: fixed.error };
    return readCardAgain({ ...parsed.data, board: fixed.board });
  }
  return issuesOf(parsed.error);
}

function readCardAgain(raw: unknown) {
  const parsed = CharacterCardSchema.safeParse(raw);
  return parsed.success ? { ok: true as const, card: parsed.data } : issuesOf(parsed.error);
}

function issuesOf(error: z.ZodError) {
  return {
    ok: false as const,
    error: error.issues
      .map((i) => (i.path.length > 0 ? `${i.path.join(".")}：${i.message}` : i.message))
      .join("；"),
  };
}

const InterpretSchema = z.object({
  slot: BoardSlotSchema,
  text: z.string().trim().min(4, "多写几句再交给模型解读").max(600, "设定最多 600 字"),
  board: BoardSchema.optional(),
});

const InterpretNpcRouteSchema = z.object({
  text: z.string().trim().min(3, "多写几个字再交给 AI 生成").max(600, "描述最多 600 字"),
  existing: npcRules.NpcCardSchema.partial().optional(),
  preserveSpoilers: z.boolean().optional(),
});

/** 模块库里用过的标签：解读时让模型尽量沿用，方便分类筛选与检定判断 */
const KNOWN_TAGS = [...new Set(boardModules.flatMap((m) => m.tags))];

/** /api/characters：角色卡的列表、新建、修改、删除；示例角色只读 */
function mapCyberwareOffer(def: (typeof cyberware)[number], packId: string | undefined) {
  const category = cyberwareRules.cyberwareCategoryOf(def);
  const exclusiveGroup = cyberwareRules.cyberwareExclusiveGroup(def);
  const archetypeId = cyberwareRules.resolveArchetypeId(def);
  const arch = cyberwareRules.archetypeOf(archetypeId);
  const grade = cyberwareRules.resolveCyberwareGrade(def);
  const volumeCost = def.volumeCost ?? arch?.minVolume ?? 1;
  return {
    id: def.id,
    name: def.name,
    slot: def.slot,
    slotLabel: cyberwareRules.SLOT_LABELS[def.slot],
    category,
    categoryLabel: cyberwareRules.CYBERWARE_CATEGORY_LABELS[category],
    rarity: def.rarity,
    ...(def.iconic ? { iconic: true } : {}),
    humanityCost: def.humanityCost,
    ...(def.deckProfile !== undefined ? { deckProfile: def.deckProfile } : {}),
    ...(def.deckTraits !== undefined
      ? {
          deckTraits: def.deckTraits.map((t) => cyberwareRules.DECK_TRAIT_LABELS[t]),
        }
      : {}),
    ...(def.armor ? { armor: true } : {}),
    ...(def.accelerator ? { accelerator: true } : {}),
    ...(def.activeDrive ? { activeDrive: def.activeDrive } : {}),
    archetypeId,
    ...(def.mountId ? { mountId: def.mountId } : {}),
    ...(def.allowedNodes?.length ? { allowedNodes: def.allowedNodes } : {}),
    grade,
    gradeLabel: cyberwareRules.CYBERWARE_GRADE_LABELS[grade],
    volumeCost,
    ...(def.visibility ? { visibility: def.visibility } : {}),
    ...(def.defaultArmSide ? { defaultArmSide: def.defaultArmSide } : {}),
    ...(def.variantGroup ? { variantGroup: def.variantGroup } : {}),
    ...(def.variantKey ? { variantKey: def.variantKey } : {}),
    ...(def.smartLink ? { smartLink: true } : {}),
    ...(def.carryBonus !== undefined ? { carryBonus: def.carryBonus } : {}),
    ...(def.defenses ? { defenses: def.defenses } : {}),
    ...(def.art ? { art: def.art } : {}),
    ...(def.customImage ? { customImage: def.customImage } : {}),
    ...(def.worldSpawn !== undefined ? { worldSpawn: def.worldSpawn } : {}),
    ...(exclusiveGroup ? { exclusiveGroup } : {}),
    ability: def.ability,
    ...(packId ? { custom: true, packId } : {}),
  };
}

export function characterRoutes(
  store: CharacterStore,
  clock: Clock,
  llm: LlmClient,
  workshop?: WorkshopStore,
): Hono {
  const app = new Hono();
  app.get("/", async (c) => c.json(await store.scan()));
  app.get("/:id/raw", async (c) => {
    const text = await store.raw(c.req.param("id"));
    return text === undefined ? c.json({ error: "没有这个角色" }, 404) : c.json({ text });
  });
  // 主板要用的表：模块库、创建时能装的义体与开局武器/载具；要放在 /:id 前面
  app.get("/board", async (c) => {
    const packs = ((await workshop?.list()) ?? [])
      .filter((entry) => entry.enabled)
      .map((entry) => entry.pack);
    const runtime = workshopRuntime(packs);
    const allItems = runtime.content.items ?? items;
    const allCyberware = runtime.content.cyberware ?? cyberware;
    const allNpcs = runtime.content.npcs ?? npcs;
    const scenarioMeta = new Map<string, { readonly id: string; readonly title: string }>();
    const rosterNpcMap = new Map(allNpcs.map((n) => [n.id, n] as const));
    for (const o of openings) {
      if (o.hidden || !o.npcs) continue;
      for (const n of o.npcs) {
        if (!rosterNpcMap.has(n.id)) {
          rosterNpcMap.set(n.id, n);
          scenarioMeta.set(n.id, { id: o.id, title: o.title });
        }
      }
    }
    const rosterNpcs = [...rosterNpcMap.values()];
    const allVehicles = runtime.content.vehicles ?? vehicles;
    const customPackId = workshopEntityPackId;
    return c.json({
      modules: [...boardModules, ...runtime.modules],
      acquaintances: runtime.acquaintances,
      // 捏人能选的 2077 预制人物与剧本人物：只给名片上公开的几项，秘密不下发；附带装备/义体件数供角色档案库展示
      npcs: rosterNpcs.map((n) => {
        const sc = scenarioMeta.get(n.id);
        return {
          id: n.id,
          name: n.name,
          ...(n.alias ? { alias: n.alias } : {}),
          pronoun: n.pronoun,
          ...(n.portraitId ? { portraitId: n.portraitId } : {}),
          role: n.role,
          look: n.look,
          ...(n.faction && n.faction !== "none" ? { faction: n.faction } : {}),
          circle: npcRules.inferNpcCircle(n),
          gearCount: n.body?.gear.length ?? 0,
          cyberwareCount: n.body?.cyberware.length ?? 0,
          ...(sc ? { scenario: sc.id, scenarioTitle: sc.title } : {}),
          ...(customPackId(n.id) ? { packId: customPackId(n.id) } : {}),
        };
      }),
      cyberware: allCyberware.flatMap((def) =>
        def.iconic || !START_CYBERWARE_RARITIES.has(def.rarity)
          ? []
          : [mapCyberwareOffer(def, customPackId(def.id))],
      ),
      // 供自建/修改 NPC 挑选的全量义体目录（与角色创建同构，包含传说与不朽，不受玩家开局稀有度限制）
      npcCyberware: allCyberware.map((def) => mapCyberwareOffer(def, customPackId(def.id))),
      weapons: allItems.flatMap((def) => {
        if (def.kind !== "weapon") return [];
        return [
          {
            id: def.id,
            name: def.name,
            ...(def.category ? { category: def.category } : {}),
            ...(def.weaponType ? { weaponType: def.weaponType } : {}),
            rarity: def.rarity ?? "common",
            ...(def.iconic ? { iconic: true } : {}),
            ...(def.price !== undefined ? { price: def.price } : {}),
            ...(def.art ? { art: def.art } : {}),
            ...(def.customImage ? { customImage: def.customImage } : {}),
            ability: def.ability ?? "",
            ...(customPackId(def.id) ? { custom: true, packId: customPackId(def.id) } : {}),
          },
        ];
      }),
      items: allItems.flatMap((def) => {
        if (def.kind === "weapon") return [];
        return [
          {
            id: def.id,
            name: def.name,
            kind: def.kind,
            rarity: def.rarity ?? "common",
            ...(def.iconic ? { iconic: true } : {}),
            ...(def.price !== undefined ? { price: def.price } : {}),
            ...(def.charges !== undefined ? { charges: def.charges } : {}),
            ...(def.healPercent !== undefined ? { healPercent: def.healPercent } : {}),
            ...(def.suppressant ? { suppressant: true } : {}),
            ...(def.clothingSlot ? { clothingSlot: def.clothingSlot } : {}),
            ...(def.clothingStyle ? { clothingStyle: def.clothingStyle } : {}),
            ...(def.clothingSetBonus ? { clothingSetBonus: def.clothingSetBonus } : {}),
            ...(def.modSlot ? { modSlot: def.modSlot } : {}),
            ...(def.modFits ? { modFits: def.modFits } : {}),
            ...(def.art ? { art: def.art } : {}),
            ...(def.customImage ? { customImage: def.customImage } : {}),
            ability: def.ability ?? "",
            ...(customPackId(def.id) ? { custom: true, packId: customPackId(def.id) } : {}),
          },
        ];
      }),
      vehicles: allVehicles.map((v) => ({
        id: v.id,
        name: v.name,
        maker: v.maker,
        class: v.class,
        seats: v.seats,
        ...(v.note ? { note: v.note } : {}),
      })),
      factions: factions.map((f) => ({
        id: f.id,
        name: f.name,
        kind: f.kind,
      })),
      locations: locations.map((l) => ({
        id: l.id,
        name: l.name,
        district: l.district,
      })),
      // 出身自带的开局行装（和建档时 pickLoadouts 用的同一张表），建卡界面据此透明展示家底和自带义体
      loadouts,
      names: Object.fromEntries([
        ...allItems.map((i) => [i.id, i.name] as const),
        ...allVehicles.map((v) => [v.id, v.name] as const),
        ...quickhacks.map((q) => [q.id, q.name] as const),
        ...allCyberware.map((c) => [c.id, c.name] as const),
      ]),
    });
  });
  // 按需拉取单个预制/工坊 NPC 完整卡面（仅玩家点开「编辑人物卡」或切换变体时请求，平时浏览保持防剧透）
  app.get("/board/npcs/:npcId", async (c) => {
    const npcId = c.req.param("npcId");
    if (npcId === "v" && c.req.query("variant") === "male") {
      return c.json({ npc: vMaleNpcVariant });
    }
    const packs = ((await workshop?.list()) ?? [])
      .filter((entry) => entry.enabled)
      .map((entry) => entry.pack);
    const runtime = workshopRuntime(packs);
    const allNpcs = [...(runtime.content.npcs ?? npcs), ...openings.flatMap((o) => o.npcs ?? [])];
    const found = allNpcs.find((n) => n.id === npcId);
    if (!found) return c.json({ error: `找不到人物 ${npcId}` }, 404);
    return c.json({ npc: found });
  });
  // 自写模块交给辅助模型解读；不进回合日志，结果由玩家确认后才插上
  app.post("/interpret", async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ error: "请求体不是合法的 JSON" }, 400);
    }
    const input = InterpretSchema.safeParse(raw);
    if (!input.success) return c.json({ error: issuesOf(input.error).error }, 400);
    const id = `custom-${randomHex(4)}`;
    try {
      const result = await interpretModule(
        llm,
        { ...input.data, knownTags: KNOWN_TAGS },
        id,
        c.req.raw.signal,
      );
      return result.ok ? c.json(result.reading) : c.json({ error: result.error }, 502);
    } catch (error) {
      if (error instanceof AbortedError) return c.json({ error: "已停止解读" }, 400);
      if (error instanceof UpstreamError) return c.json({ error: error.message }, 502);
      throw error;
    }
  });
  // 一句话生成或局部润色 NPC 人物卡；走辅助模型，不进回合日志
  app.post("/interpret-npc", async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ error: "请求体不是合法的 JSON" }, 400);
    }
    const input = InterpretNpcRouteSchema.safeParse(raw);
    if (!input.success) return c.json({ error: issuesOf(input.error).error }, 400);
    const id = input.data.existing?.id || `custom-npc-${randomHex(4)}`;
    try {
      const result = await interpretNpc(
        llm,
        {
          text: input.data.text,
          existing: input.data.existing,
          preserveSpoilers: input.data.preserveSpoilers,
          factions: factions.map((f) => ({ id: f.id, name: f.name })),
          locations: locations.map((l) => ({ id: l.id, name: l.name, district: l.district })),
        },
        id,
        c.req.raw.signal,
      );
      return result.ok ? c.json({ npc: result.npc }) : c.json({ error: result.error }, 502);
    } catch (error) {
      if (error instanceof AbortedError) return c.json({ error: "已停止生成" }, 400);
      if (error instanceof UpstreamError) return c.json({ error: error.message }, 502);
      throw error;
    }
  });
  // 创角自建装备：按灵感生成可继续编辑的单件草稿，不写入角色卡或本地自创库
  app.post("/generate-equipment", async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ error: "请求体不是合法的 JSON" }, 400);
    }
    const input = EquipmentGenerateRequestSchema.safeParse(raw);
    if (!input.success)
      return c.json({ error: input.error.issues[0]?.message ?? "生成参数不合法" }, 400);
    try {
      const result = await generateEquipmentDraft(llm, input.data, c.req.raw.signal);
      if (!result.ok) {
        return c.json(
          { error: result.error, blocked: Boolean(result.blocked) },
          result.blocked ? 422 : 400,
        );
      }
      return c.json({ item: result.item });
    } catch (error) {
      if (error instanceof AbortedError) return c.json({ error: "已停止装备生成" }, 408);
      if (error instanceof UpstreamError) return c.json({ error: error.message }, 502);
      return c.json({ error: error instanceof Error ? error.message : "装备生成失败" }, 500);
    }
  });
  app.post("/generate-cyberware", async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ error: "请求体不是合法的 JSON" }, 400);
    }
    const input = CyberwareGenerateRequestSchema.safeParse(raw);
    if (!input.success)
      return c.json({ error: input.error.issues[0]?.message ?? "生成参数不合法" }, 400);
    try {
      const result = await generateCyberwareDraft(llm, input.data, c.req.raw.signal);
      if (!result.ok) {
        return c.json(
          { error: result.error, blocked: Boolean(result.blocked) },
          result.blocked ? 422 : 400,
        );
      }
      return c.json({ cyberware: result.cyberware });
    } catch (error) {
      if (error instanceof AbortedError) return c.json({ error: "已停止义体生成" }, 408);
      if (error instanceof UpstreamError) return c.json({ error: error.message }, 502);
      return c.json({ error: error instanceof Error ? error.message : "义体生成失败" }, 500);
    }
  });
  app.post("/generate-equipment-set", async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ error: "请求体不是合法的 JSON" }, 400);
    }
    const input = EquipmentSetGenerateRequestSchema.safeParse(raw);
    if (!input.success)
      return c.json({ error: input.error.issues[0]?.message ?? "生成参数不合法" }, 400);
    try {
      const result = await generateEquipmentSetDraft(llm, input.data, c.req.raw.signal);
      if (!result.ok) {
        return c.json(
          { error: result.error, blocked: Boolean(result.blocked) },
          result.blocked ? 422 : 400,
        );
      }
      return c.json({ items: result.items });
    } catch (error) {
      if (error instanceof AbortedError) return c.json({ error: "已停止套装生成" }, 408);
      if (error instanceof UpstreamError) return c.json({ error: error.message }, 502);
      return c.json({ error: error instanceof Error ? error.message : "套装生成失败" }, 500);
    }
  });
  app.post("/", async (c) => {
    const read = await readCard(c, workshop);
    if (!read.ok) return c.json({ error: read.error }, 400);
    return c.json({ character: await store.save(undefined, read.card, clock.now()) }, 201);
  });
  app.put("/:id", async (c) => {
    const id = c.req.param("id");
    const existing = await store.get(id);
    if (!existing) return c.json({ error: "没有这个角色" }, 404);
    if (existing.sample) return c.json({ error: "示例角色不能改，可以复制一份再改" }, 409);
    const read = await readCard(c, workshop);
    if (!read.ok) return c.json({ error: read.error }, 400);
    return c.json({ character: await store.save(id, read.card, clock.now()) });
  });
  app.delete("/:id", async (c) => {
    const id = c.req.param("id");
    const existing = await store.get(id);
    if (existing?.sample) return c.json({ error: "示例角色不能删" }, 409);
    return (await store.remove(id)) ? c.json({ ok: true }) : c.json({ error: "没有这个角色" }, 404);
  });
  return app;
}
