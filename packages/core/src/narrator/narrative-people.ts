import { evidenceMatches } from "../shared/evidence";
import { ITEM_ART } from "../shared/item-art";
import { NpcPortraitIdSchema } from "../shared/npc-portraits";
import { cyberwareCatalog } from "../systems/cyberware/apply";
import { applyBehaviorChip } from "../systems/cyberware/behavior";
import {
  brokenChromeIds,
  type CyberwareDef,
  CyberwareDefSchema,
  type CyberwareSlot,
  checkCyberwareInstall,
  cyberwareLoadProfile,
  SLOT_LABELS,
} from "../systems/cyberware/schema";
import { INJURY_HEAL_MINUTES } from "../systems/health/injuries";
import { InjurySchema } from "../systems/health/schema";
import { applySyncHumanity } from "../systems/humanity/apply";
import { itemCatalog } from "../systems/inventory/apply";
import { type ClothingSlot, type ItemDef, ItemDefSchema } from "../systems/inventory/schema";
import { applyTie } from "../systems/npc/apply";
import { applyNpcBody, CHROME_COMMON_ALIASES, ITEM_COMMON_ALIASES } from "../systems/npc/body";
import {
  confirmsDeathNews,
  memoryBlocked,
  recordKnowledge,
  rememberBond,
} from "../systems/npc/memory";
import { selectNpcPortraitId } from "../systems/npc/portraits";
import { isNpcOnStage } from "../systems/npc/presence";
import {
  LEDGER_KEPT,
  NPC_CHROME_MAX,
  NPC_GEAR_MAX,
  NPC_UNDECIDED_PREFIX,
  type Npc,
  NpcCardSchema,
  NpcSchema,
  type NpcVitals,
  TIMELINE_KEPT,
} from "../systems/npc/schema";
import { addContact, removeContact } from "../systems/phone/apply";
import { BLACKOUTS_KEPT, DEPENDENCE_WINDOW } from "../systems/psychosis/schema";
import { catalogNameAliases, foldEntityAlias } from "./entity-aliases";
import { NarrativeChangeConflictError, type NarrativeDraft, requireState } from "./narrative-draft";
import { extractSpeech } from "./speech";

function vitals(npc: Npc): NpcVitals {
  npc.vitals ??= {
    condition: npc.alive ? "up" : "dead",
    nextInjuryId: 1,
    hurtAt: null,
    scannedAt: null,
    injuries: [],
    symptoms: [],
  };
  return npc.vitals;
}

/**
 * 将「双侧老旧民用重型搬运金属臂（高扭矩、响应偏慢、肘部液压管外露）」拆成干净的短名称与完整说明，
 * 避免把括号说明硬塞进标题并被截断，同时让卡片底部能力栏显示真实正文细节而非泛用占位句。
 */
function parseCustomEntry(
  raw: string,
  fallbackAbility: string,
): { readonly name: string; readonly ability: string } {
  const cleaned = raw.trim().replace(/\s+/g, " ");
  let name = cleaned;
  let detail = "";
  const parenMatch = /^([^（(]+?)\s*[（(](.+?)[）)]?\s*$/.exec(cleaned);
  if (parenMatch?.[1] && parenMatch[2]) {
    name = parenMatch[1].trim();
    detail = parenMatch[2]
      .trim()
      .replace(/[）)]+$/, "")
      .trim();
  } else {
    const colonMatch = /^([^：:—–-]+?)\s*(?:[：:]|——|—|\s+-\s+)\s*(.+)$/.exec(cleaned);
    if (colonMatch?.[1] && colonMatch[2] && [...colonMatch[1].trim()].length <= 24) {
      name = colonMatch[1].trim();
      detail = colonMatch[2].trim();
    }
  }
  const chars = [...name];
  if (chars.length > 24) {
    const overflow = chars.slice(24).join("").trim();
    name = `${chars.slice(0, 23).join("").trim()}…`;
    if (!detail && overflow) detail = cleaned;
  }
  const ability = detail ? (/[。！？.]$/.test(detail) ? detail : `${detail}。`) : fallbackAbility;
  return { name: name || cleaned.slice(0, 24), ability };
}

function inferCustomCyberwareArt(name: string, slot: CyberwareSlot): string {
  switch (slot) {
    case "arms":
      if (/螳螂|刀|刃/.test(name)) return "cyberArt.mantisBlades";
      if (/单分子|线|鞭/.test(name)) return "cyberArt.monowire";
      if (/发射器|炮|弹/.test(name)) return "cyberArt.projectileLaunchSystem";
      return "cyberArt.gorillaArms";
    case "legs":
      if (/踝|脚踝/.test(name)) return "cyberArt.fortifiedAnkles";
      if (/冲刺|加速|疾跑/.test(name)) return "cyberArt.jenkinsTendons";
      return "cyberArt.reinforcedTendons";
    case "nervous":
      if (/反射|调谐/.test(name)) return "cyberArt.reflexTuner";
      if (/突触/.test(name)) return "cyberArt.synapticAccelerator";
      return "cyberArt.kerenzikov";
    case "eyes":
      return "cyberArt.kiroshiMk1";
    case "os":
      if (/斯安威斯坦/.test(name)) return "cyberArt.dynalarSandevistan";
      if (/狂暴/.test(name)) return "cyberArt.mooreBerserk";
      return "cyberArt.militechParaline";
    case "frontalCortex":
      if (/内存|ram/i.test(name)) return "cyberArt.ramUpgrade";
      return "cyberArt.mechatronicCore";
    case "circulatory":
      if (/肺|呼吸/.test(name)) return "cyberArt.synLungs";
      if (/血|泵/.test(name)) return "cyberArt.bloodPump";
      if (/心/.test(name)) return "cyberArt.secondHeart";
      return "cyberArt.biomonitor";
    case "integumentary":
      if (/火|热/.test(name)) return "cyberArt.fireproofCoating";
      if (/电|绝缘|接地/.test(name)) return "cyberArt.groundingPlating";
      if (/隐|迷彩/.test(name)) return "cyberArt.opticalCamo";
      return "cyberArt.subdermalArmor";
    case "skeleton":
      if (/关节|液压/.test(name)) return "cyberArt.bionicJoints";
      return "cyberArt.titaniumBones";
    case "hands":
      if (/弹道|协处理器/.test(name)) return "cyberArt.ballisticCoprocessor";
      return "cyberArt.smartLink";
  }
}

function stableSlugHash(text: string): string {
  let h = 2_166_136_261;
  for (let i = 0; i < text.length; i += 1) {
    h = Math.imul(h ^ text.charCodeAt(i), 16_777_619);
  }
  return (h >>> 0).toString(36);
}

function inferCustomCyberwareSlot(name: string): CyberwareSlot {
  if (/义眼|光学|视网膜|瞳|目镜|面甲|岐路司/.test(name)) return "eyes";
  if (/接入仓|斯安威斯坦|狂暴|操作系统|\bOS\b/i.test(name)) return "os";
  if (/额叶|脑|皮质|突触|记忆|行为芯片|玩偶芯片|自我.?ICE|黑冰/i.test(name)) return "frontalCortex";
  if (/手掌|掌心|智能连接|弹道协处理器|纹身/.test(name)) return "hands";
  if (/臂|肘|腕|螳螂|猩猩|单分子|发射器|拳|指虎/.test(name)) return "arms";
  if (/腿|膝|踝|脚|足|小腿|大腿|肌腱|跟腱/.test(name)) return "legs";
  if (/脊|骨|关节|骨架|钛|韧带|肌肉/.test(name)) return "skeleton";
  if (/心|肺|血|肾|肾上腺|生物监测|循环|泵/.test(name)) return "circulatory";
  if (/皮|甲|镀层|肤|表皮|防弹|防火|绝缘|护甲/.test(name)) return "integumentary";
  return "nervous";
}

/** 拆分「基础id|定制名（特性说明）」魔改写法；不含合法竖线前缀时返回 undefined。 */
function splitTemplateOverride(
  raw: string,
): { readonly baseRef: string; readonly customText: string } | undefined {
  const pipeIdx = raw.indexOf("|");
  if (pipeIdx <= 0) return undefined;
  const baseRef = raw.slice(0, pipeIdx).trim();
  const customText = raw.slice(pipeIdx + 1).trim();
  if (!baseRef || !customText) return undefined;
  return { baseRef, customText };
}

/** 精确 id → 原文/去括号短名折叠全名 → 常见口语别名 → 官方全名与末段简称最长唯一子串命中。 */
function matchCatalogCyberware(
  raw: string,
  catalog: ReadonlyMap<string, CyberwareDef>,
  existingCustom: readonly CyberwareDef[],
): CyberwareDef | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const direct = catalog.get(trimmed);
  if (direct) return direct;
  const shortName = parseCustomEntry(trimmed, "").name;
  const keys = [...new Set([foldEntityAlias(trimmed), foldEntityAlias(shortName)].filter(Boolean))];
  for (const def of existingCustom) {
    if (def.id === trimmed || keys.includes(foldEntityAlias(def.name))) return def;
  }
  for (const def of catalog.values()) {
    if (keys.includes(foldEntityAlias(def.name))) return def;
  }
  for (const key of keys) {
    const aliasId = CHROME_COMMON_ALIASES[key];
    if (aliasId) {
      const aliased = catalog.get(aliasId);
      if (aliased) return aliased;
    }
  }
  // 最长官方中文名或唯一末段简称子串命中（>= 3 字，避免短词误伤）
  let best: CyberwareDef | undefined;
  let bestLen = 0;
  let tied = false;
  const probe = foldEntityAlias(shortName) || foldEntityAlias(trimmed);
  for (const def of catalog.values()) {
    for (const alias of catalogNameAliases(def.name)) {
      const defFold = foldEntityAlias(alias);
      if (defFold.length < 3 || !probe.includes(defFold)) continue;
      if (defFold.length > bestLen) {
        best = def;
        bestLen = defFold.length;
        tied = false;
      } else if (defFold.length === bestLen && best && best.id !== def.id) {
        tied = true;
      }
    }
  }
  return tied ? undefined : best;
}

/** 同上：支持精确 id、去括号短名、口语别名及官方全名/唯一简称归位，优先复用游戏已有物品。 */
function matchCatalogItem(
  raw: string,
  catalog: ReadonlyMap<string, ItemDef>,
  existingCustom: readonly ItemDef[],
): ItemDef | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const direct = catalog.get(trimmed);
  if (direct) return direct;
  const shortName = parseCustomEntry(trimmed, "").name;
  const keys = [...new Set([foldEntityAlias(trimmed), foldEntityAlias(shortName)].filter(Boolean))];
  for (const def of existingCustom) {
    if (def.id === trimmed || keys.includes(foldEntityAlias(def.name))) return def;
  }
  for (const def of catalog.values()) {
    if (keys.includes(foldEntityAlias(def.name))) return def;
  }
  for (const key of keys) {
    const aliasId = ITEM_COMMON_ALIASES[key];
    if (aliasId) {
      const aliased = catalog.get(aliasId);
      if (aliased) return aliased;
    }
  }
  let best: ItemDef | undefined;
  let bestLen = 0;
  let tied = false;
  const probe = foldEntityAlias(shortName) || foldEntityAlias(trimmed);
  for (const def of catalog.values()) {
    for (const alias of catalogNameAliases(def.name)) {
      const defFold = foldEntityAlias(alias);
      if (defFold.length < 3 || !probe.includes(defFold)) continue;
      if (defFold.length > bestLen) {
        best = def;
        bestLen = defFold.length;
        tied = false;
      } else if (defFold.length === bestLen && best && best.id !== def.id) {
        tied = true;
      }
    }
  }
  return tied ? undefined : best;
}

/** 根据纯自建物品名称补齐真实品类、武器类型、服装槽位与基础防护，避免步枪变手枪、防弹衣变杂物。 */
function buildCustomNpcItemDef(customId: string, name: string, ability: string): ItemDef {
  const text = `${name} ${ability}`;
  const weaponType = /智能|追踪|自导/.test(text)
    ? ("smart" as const)
    : /技术|电磁|充能|穿墙/.test(text)
      ? ("tech" as const)
      : ("power" as const);
  let candidate: Record<string, unknown>;
  if (/狙击枪|狙击步枪/.test(name)) {
    candidate = {
      id: customId,
      name,
      kind: "weapon",
      category: "sniperRifle",
      weaponType,
      ability,
    };
  } else if (/精准步枪|精确射手/.test(name)) {
    candidate = {
      id: customId,
      name,
      kind: "weapon",
      category: "precisionRifle",
      weaponType,
      ability,
    };
  } else if (/冲锋枪|\bSMG\b/i.test(name)) {
    candidate = { id: customId, name, kind: "weapon", category: "smg", weaponType, ability };
  } else if (/霰弹枪|喷子|双管/.test(name)) {
    candidate = { id: customId, name, kind: "weapon", category: "shotgun", weaponType, ability };
  } else if (/轻机枪|重机枪|机枪/.test(name)) {
    candidate = { id: customId, name, kind: "weapon", category: "lmg", weaponType, ability };
  } else if (/突击步枪|步枪|卡宾枪/.test(name)) {
    candidate = {
      id: customId,
      name,
      kind: "weapon",
      category: "assaultRifle",
      weaponType,
      ability,
    };
  } else if (/左轮/.test(name)) {
    candidate = { id: customId, name, kind: "weapon", category: "revolver", weaponType, ability };
  } else if (/枪/.test(name)) {
    candidate = { id: customId, name, kind: "weapon", category: "pistol", weaponType, ability };
  } else if (/刀|剑|刃|匕首|斧/.test(name)) {
    candidate = { id: customId, name, kind: "weapon", category: "blade", ability };
  } else if (/棍|锤|指虎|拳套|撬棍|钢管|扳手/.test(name)) {
    candidate = { id: customId, name, kind: "weapon", category: "blunt", ability };
  } else if (/手雷|手榴弹|闪光弹|烟雾弹|震撼弹|EMP弹/i.test(name)) {
    candidate = { id: customId, name, kind: "grenade", charges: 1, ability };
  } else if (/医疗针|急救针|止痛针|治疗针|倾力治|复而康/.test(name)) {
    candidate = { id: customId, name, kind: "healing", charges: 1, healPercent: 30, ability };
  } else if (
    /夹克|风衣|大衣|外套|马甲|背心|护甲|战甲|西装|制服|工装|外褂|礼裙|长袍|围裙|T恤|衬衫|内衬|潜网服|作战服|裤|靴|鞋|头盔|帽|头巾|头套|墨镜|眼镜|护目镜|面罩|面甲/.test(
      name,
    )
  ) {
    let clothingSlot: ClothingSlot = "outer";
    if (/头盔|帽|头巾|头套|头环/.test(name)) clothingSlot = "head";
    else if (/墨镜|眼镜|护目镜|面罩|面甲|目镜/.test(name)) clothingSlot = "face";
    else if (/T恤|衬衫|针织|内衬|潜网服|紧身作战服|背心内/.test(name)) clothingSlot = "inner";
    else if (/裤/.test(name)) clothingSlot = "legs";
    else if (/靴|鞋/.test(name)) clothingSlot = "feet";
    const armored = /防弹|防刺|装甲|战甲|陶瓷板|防暴|凯夫拉|重甲/.test(text);
    const protection = armored
      ? {
          level: /重型|重甲|战甲|陶瓷/.test(text) ? ("heavy" as const) : ("ballistic" as const),
          coverage: [
            clothingSlot === "head" || clothingSlot === "face"
              ? ("head" as const)
              : clothingSlot === "legs" || clothingSlot === "feet"
                ? ("limbs" as const)
                : ("torso" as const),
          ],
        }
      : undefined;
    candidate = {
      id: customId,
      name,
      kind: "clothing",
      clothingSlot,
      ...(protection ? { protection } : {}),
      ability,
    };
  } else {
    candidate = { id: customId, name, kind: "misc", ability };
  }
  const parsed = ItemDefSchema.safeParse(candidate);
  return parsed.success
    ? parsed.data
    : ItemDefSchema.parse({ id: customId, name, kind: "misc", ability });
}

/** 补齐纯自建定制义体的关键战术字段（接入仓/自我ICE/防护/加速/智能连接），避免扫描与黑客判定失效。 */
function buildCustomNpcCyberwareDef(
  customId: string,
  name: string,
  ability: string,
  rawText: string,
): CyberwareDef {
  const slot = inferCustomCyberwareSlot(rawText);
  const full = `${name} ${ability} ${rawText}`;
  const defenses: ("ice" | "surge" | "thermal")[] = [];
  if (/自我.?ICE|个人.?ICE|黑冰|反侵入/i.test(full)) defenses.push("ice");
  if (/接地|抗电|绝缘|防电涌/.test(full)) defenses.push("surge");
  if (/防火|隔热|散热镀层/.test(full)) defenses.push("thermal");
  const isDeck = slot === "os" && /接入仓|潜网|黑客|快速破解|RAM/i.test(full);
  const isAccel = slot === "os" && /斯安威斯坦|加速/.test(full);
  const isSmartLink = slot === "hands" && /智能连接|智能联锁|自导/.test(full);
  return CyberwareDefSchema.parse({
    id: customId,
    name,
    slot,
    rarity: "common",
    price: 1500,
    humanityCost: 2,
    ability,
    armor: slot === "integumentary" && /甲|护甲|防弹|镀层/.test(full),
    ...(isDeck ? { deckTraits: [], deckProfile: ability.slice(0, 60) } : {}),
    ...(isAccel ? { accelerator: true } : {}),
    ...(isSmartLink ? { smartLink: true } : {}),
    ...(defenses.length > 0 ? { defenses } : {}),
    art: inferCustomCyberwareArt(rawText, slot),
  });
}

function body(d: NarrativeDraft, npc: Npc, gear?: string[], chrome?: string[]) {
  if (!gear && !chrome) return;
  npc.body ??= { gear: [], cyberware: [] };
  if (gear) {
    const catalog = itemCatalog(d.data);
    const customItems: ItemDef[] = [...(npc.body.itemDefs ?? [])];
    const resolvedGear: string[] = [];
    for (const ref of gear) {
      if (resolvedGear.length >= NPC_GEAR_MAX) break;
      const trimmed = ref.trim();
      if (!trimmed) continue;
      let resolvedId: string | undefined;
      const override = splitTemplateOverride(trimmed);
      if (override) {
        const baseDef = matchCatalogItem(override.baseRef, catalog, customItems);
        const { name: gearName, ability: gearAbility } = parseCustomEntry(
          override.customText,
          baseDef?.ability ?? "基于常规型号改装的随身物品。",
        );
        const customId = `npc-gear-${stableSlugHash(`${npc.id}:${gearName}`)}`;
        const inheritedArt = baseDef ? (baseDef.art ?? ITEM_ART[baseDef.id]) : undefined;
        const def = baseDef
          ? ItemDefSchema.parse({
              ...baseDef,
              id: customId,
              name: gearName,
              ability: gearAbility,
              ...(inheritedArt ? { art: inheritedArt } : {}),
              iconic: undefined,
            })
          : buildCustomNpcItemDef(customId, gearName, gearAbility);
        const existingIdx = customItems.findIndex((row) => row.id === def.id);
        if (existingIdx < 0) customItems.push(def);
        else customItems[existingIdx] = def;
        resolvedId = def.id;
      } else {
        try {
          const candidate = d.resolve("item", trimmed);
          if (
            d.original("inventory").objects[candidate] ||
            [...d.creates("item")].some((row) => row.id === candidate) ||
            catalog.get(candidate)
          ) {
            resolvedId = candidate;
          }
        } catch {
          // 交由下方中文匹配与自建兜底
        }
        if (!resolvedId) {
          const hit = matchCatalogItem(trimmed, catalog, customItems);
          if (hit) {
            resolvedId = hit.id;
          } else {
            const customId = `npc-gear-${stableSlugHash(`${npc.id}:${trimmed}`)}`;
            const { name: gearName, ability: gearAbility } = parseCustomEntry(
              trimmed,
              "随身携带的定制物品。",
            );
            const def = buildCustomNpcItemDef(customId, gearName, gearAbility);
            if (!customItems.some((row) => row.id === def.id)) customItems.push(def);
            resolvedId = def.id;
          }
        }
      }
      if (!resolvedGear.includes(resolvedId)) resolvedGear.push(resolvedId);
    }
    npc.body.gear = resolvedGear;
    const usedGear = new Set(resolvedGear);
    const keptCustomItems = customItems.filter((row) => usedGear.has(row.id));
    if (keptCustomItems.length > 0) npc.body.itemDefs = keptCustomItems;
    else delete npc.body.itemDefs;
  }
  if (chrome) {
    const catalog = cyberwareCatalog(d.data);
    const customChrome: CyberwareDef[] = [...(npc.body.cyberwareDefs ?? [])];
    const resolvedChrome: string[] = [];
    const placed: CyberwareDef[] = [];
    for (const raw of chrome) {
      if (resolvedChrome.length >= NPC_CHROME_MAX) break;
      const trimmed = raw.trim();
      if (!trimmed) continue;
      let def: CyberwareDef | undefined;
      const override = splitTemplateOverride(trimmed);
      if (override) {
        const baseDef = matchCatalogCyberware(override.baseRef, catalog, customChrome);
        const fallbackSlot = baseDef?.slot ?? inferCustomCyberwareSlot(override.customText);
        const { name: chromeName, ability: chromeAbility } = parseCustomEntry(
          override.customText,
          baseDef?.ability ?? `${SLOT_LABELS[fallbackSlot]}定制改装植入体。`,
        );
        const customId = `npc-chrome-${stableSlugHash(`${npc.id}:${chromeName}`)}`;
        const inheritedArt = baseDef
          ? (baseDef.art ??
            ITEM_ART[baseDef.id] ??
            inferCustomCyberwareArt(baseDef.name, baseDef.slot))
          : undefined;
        def = baseDef
          ? CyberwareDefSchema.parse({
              ...baseDef,
              id: customId,
              name: chromeName,
              ability: chromeAbility,
              ...(inheritedArt ? { art: inheritedArt } : {}),
              iconic: undefined,
            })
          : buildCustomNpcCyberwareDef(customId, chromeName, chromeAbility, override.customText);
        const existingIdx = customChrome.findIndex((row) => row.id === def?.id);
        if (existingIdx < 0) customChrome.push(def);
        else customChrome[existingIdx] = def;
      } else {
        def = matchCatalogCyberware(trimmed, catalog, customChrome);
        if (!def) {
          const slot = inferCustomCyberwareSlot(trimmed);
          const { name: chromeName, ability: chromeAbility } = parseCustomEntry(
            trimmed,
            `${SLOT_LABELS[slot]}民用或定制改装植入体。`,
          );
          const customId = `npc-chrome-${stableSlugHash(`${npc.id}:${chromeName}`)}`;
          def = buildCustomNpcCyberwareDef(customId, chromeName, chromeAbility, trimmed);
          const existingIdx = customChrome.findIndex((row) => row.id === def?.id);
          if (existingIdx < 0) customChrome.push(def);
          else customChrome[existingIdx] = def;
        }
      }
      if (resolvedChrome.includes(def.id)) continue;
      const check = checkCyberwareInstall(def, placed);
      if (!check.ok) {
        d.degradeToFact(`${npc.name}义体`, `${def.name}（${check.reason}）`);
        continue;
      }
      placed.push(def);
      resolvedChrome.push(def.id);
    }
    npc.body.cyberware = resolvedChrome;
    const usedChrome = new Set(resolvedChrome);
    const keptCustomChrome = customChrome.filter((row) => usedChrome.has(row.id));
    if (keptCustomChrome.length > 0) npc.body.cyberwareDefs = keptCustomChrome;
    else delete npc.body.cyberwareDefs;
    for (const [device, state] of Object.entries(npc.behaviorChips ?? {})) {
      if (!resolvedChrome.includes(device) && state.mode !== "off") {
        state.mode = "off";
        state.protocol = null;
        state.since = d.time;
        if (state.lastControl && state.lastControl.to === null) state.lastControl.to = d.time;
      }
    }
  }
}

const CANON_LOCKED_FIELDS = new Set(["role", "look", "voice", "samples", "want", "limit"]);

function hasWorkingOptics(d: NarrativeDraft): boolean {
  const installed = d.current("cyberware").installed;
  const catalog = cyberwareCatalog(d.data);
  const eyes = installed.filter((c) => c.slot === "eyes" && catalog.has(c.id));
  return eyes.length > 0 && eyes.some((c) => !c.broken);
}

export function applyNpcScans(d: NarrativeDraft, npcIds: readonly string[]) {
  if (npcIds.length === 0) return;
  for (const id of npcIds) {
    const npc = d.person(id);
    if (!npc.alive) continue;
    if (!hasWorkingOptics(d)) {
      d.notes.push(`当前没有完好的光学义眼，略过对 ${npc.name} 的义眼扫描`);
      continue;
    }
    const result = applyNpcBody(npc, { type: "npcScan", id: npc.id }, d.time, d.data);
    if (!result.ok) throw new NarrativeChangeConflictError(result.reason);
    if (result.notes) d.notes.push(...result.notes);
  }
}

/** 同一个人的更新会合并，不能拿另一个字段（如换装、到场）的证据给记忆或死讯授权。 */
function recordEvidence(
  d: NarrativeDraft,
  id: string,
  field: "memories" | "known",
  narrative: string,
) {
  return d.changes.updates.flatMap(({ target, set, evidence }) => {
    if (target.kind !== "npc" || !set || !(field in set) || d.resolve("npc", target.id) !== id)
      return [];
    return evidence?.filter((quote) => evidenceMatches(narrative, quote)) ?? [];
  });
}

export function applyPeople(d: NarrativeDraft) {
  const current = d.edit("world").location;
  for (const { localId, id, value, evidence } of d.creates("npc")) {
    const {
      existingCard,
      location,
      met = false,
      gear,
      cyberware,
      portraitId,
      faction,
      ...profile
    } = value;
    const { npcs } = d.edit("npc");
    const everydayParsed = NpcCardSchema.array().safeParse(d.data.everydayPeople);
    const everydayCards = everydayParsed.success ? everydayParsed.data : [];
    const wantedKeys = new Set(
      [value.name, value.alias].filter((s): s is string => Boolean(s?.trim())).map(foldEntityAlias),
    );
    const matchesIdentity = (candidate: {
      readonly name: string;
      readonly alias?: string | undefined;
    }) => {
      const own = [candidate.name, candidate.alias]
        .filter((s): s is string => Boolean(s?.trim()))
        .map(foldEntityAlias);
      return own.some((key) => wantedKeys.has(key));
    };
    const preset = existingCard
      ? requireState(
          everydayCards.find((card) => card.id === existingCard),
          `预置卡 ${id}`,
        )
      : (() => {
          const hits = everydayCards.filter(matchesIdentity);
          return hits.length === 1 ? hits[0] : undefined;
        })();
    // 确定性自动纠偏：若命中已有卡（精确 id、预置街坊 id、或唯一姓名/外号匹配），自动转为更新原卡，不炸整轮
    const existing =
      npcs[id] ??
      (preset ? npcs[preset.id] : undefined) ??
      (() => {
        const hits = Object.values(npcs).filter(matchesIdentity);
        return hits.length === 1 ? hits[0] : undefined;
      })();
    if (existing) {
      d.bind("npc", localId, existing.id);
      if (met && existing.alive) {
        existing.met = true;
        existing.lastSeenAt = d.time;
        existing.location = location ? d.place(location) : current;
        existing.lastKnownLocation = existing.location;
      } else if (location) {
        d.runSoft(`人物位置 ${existing.name}`, evidence, () => {
          existing.location = d.place(location);
        });
      }
      if (!existing.canon) {
        if (profile.role && existing.role.startsWith(NPC_UNDECIDED_PREFIX))
          existing.role = profile.role;
        if (profile.look && existing.look.startsWith(NPC_UNDECIDED_PREFIX))
          existing.look = profile.look;
        if (profile.voice && existing.voice.startsWith(NPC_UNDECIDED_PREFIX))
          existing.voice = profile.voice;
        if (profile.outfit) existing.wearing = { text: profile.outfit, at: d.time };
      }
      body(d, existing, gear, cyberware);
      d.notes.push(`人物 ${existing.name} 已建档，重复建卡已自动合并为更新`);
      continue;
    }
    const finalId = preset?.id ?? id;
    if (finalId !== id) d.bind("npc", localId, finalId);
    const site = location ? d.place(location) : met ? current : null;
    const normalizedFaction =
      faction !== undefined ? d.resolveFactionId(faction, { allowNone: true }) : undefined;
    const npc = NpcSchema.parse({
      id: finalId,
      pronoun: "TA",
      role: `${NPC_UNDECIDED_PREFIX}身份`,
      look: `${NPC_UNDECIDED_PREFIX}外貌`,
      voice: `${NPC_UNDECIDED_PREFIX}声线`,
      want: `${NPC_UNDECIDED_PREFIX}诉求`,
      limit: `${NPC_UNDECIDED_PREFIX}底线`,
      ...profile,
      ...(normalizedFaction !== undefined ? { faction: normalizedFaction } : {}),
      ...preset,
      alive: true,
      met,
      location: site,
      lastKnownLocation: met ? site : null,
      lastSeenAt: met ? d.time : null,
      memories: [],
    });
    const choice = NpcPortraitIdSchema.safeParse(portraitId);
    const portrait =
      npc.portraitId ??
      (choice.success ? choice.data : selectNpcPortraitId(npc, Object.values(npcs)));
    if (portrait) npc.portraitId = portrait;
    body(d, npc, gear, cyberware);
    npcs[finalId] = npc;
  }
  let speech: ReturnType<typeof extractSpeech> | undefined;
  const clock = d.current("world");
  const explicitlyMoved = new Set<string>();
  const pendingScans: string[] = [];
  for (const { id, set } of d.updates("npc")) {
    const npc = d.person(id);
    const wasAlive = npc.alive;
    const {
      gear,
      cyberware,
      contact,
      memories,
      known,
      relation,
      wearing,
      doing,
      knownDoing,
      condition,
      location,
      lastKnownLocation,
      met,
      scanned,
      ledgerAdd,
      ledgerSettle,
      behavior,
      ...fields
    } = set;
    if (!wasAlive) {
      if (fields.alive === true || (condition !== undefined && condition !== "dead")) {
        throw new NarrativeChangeConflictError(`${npc.name} 已经死亡，不能复活`);
      }
      if (fields.following === true) {
        throw new NarrativeChangeConflictError(`${npc.name} 已经死亡，不能随行`);
      }
    }
    const safeFields = npc.canon
      ? Object.fromEntries(
          Object.entries(fields).filter(([key]) => {
            if (!CANON_LOCKED_FIELDS.has(key)) return true;
            d.notes.push(`保留了原作人物 ${npc.name} 的核心档案字段（${key}）`);
            return false;
          }),
        )
      : fields;
    Object.assign(npc, safeFields);
    if (condition) {
      if (set.alive !== undefined && set.alive === (condition === "dead"))
        throw new NarrativeChangeConflictError(`人物 ${id} 的生死与身体状态矛盾`);
      vitals(npc).condition = condition;
      npc.alive = condition !== "dead";
    }
    if (!npc.alive) {
      npc.following = false;
      if (npc.vitals) npc.vitals.condition = "dead";
      // 重申死亡事实不等于玩家得知死讯。只有下方独立的知情记录才能公开离屏死亡。
    } else if (npc.vitals?.condition === "dead") {
      npc.vitals.condition = "up";
    }
    body(d, npc, gear, cyberware);
    // 卡上的 met 记录是否曾经见过；本轮未见面也保留以前的记录。
    const seen = wasAlive && (met || (set.following && npc.alive));
    if (location) {
      npc.location = d.place(location);
      explicitlyMoved.add(npc.id);
    } else if (seen) {
      npc.location = current;
    }
    if (seen) {
      npc.met = true;
      npc.lastSeenAt = d.time;
      npc.lastKnownLocation = npc.location;
    }
    if (lastKnownLocation) npc.lastKnownLocation = d.place(lastKnownLocation);
    if (relation) npc.relation = { text: relation, at: d.time };
    if (wearing) npc.wearing = { text: wearing, at: d.time };
    if (doing && npc.alive) {
      if (npc.doing?.text !== doing) {
        npc.doing = { text: doing, at: d.time };
        npc.timeline.push({ text: doing, at: d.time });
        if (npc.timeline.length > TIMELINE_KEPT) {
          npc.timeline.splice(0, npc.timeline.length - TIMELINE_KEPT);
        }
      }
    }
    if (knownDoing) npc.knownDoing = { text: knownDoing, at: d.time };
    if (known?.length) {
      speech ??= extractSpeech(d.narrative ?? "", d.current("npc").npcs);
      const accepted = [];
      const quotes = recordEvidence(d, id, "known", speech.narrative);
      for (const entry of known) {
        const verified = quotes.length > 0 || evidenceMatches(speech.narrative, entry.text);
        if (!verified) {
          d.notes.push(`关于${npc.name}的情报缺少本轮正文证据，未写入玩家认知`);
          continue;
        }
        const confirmed =
          entry.death === true &&
          confirmsDeathNews(
            npc,
            d.current("npc").npcs,
            speech.narrative,
            quotes.length ? quotes : [entry.text],
          );
        const issue = recordKnowledge(npc, entry, d.time, clock.scene, confirmed);
        if (issue) d.notes.push(issue);
        else accepted.push(entry);
      }
      if (accepted.length) set.known = accepted;
      else delete set.known;
    }
    if (ledgerSettle) {
      for (const item of ledgerSettle) {
        const entry = npc.ledger[item.entry - 1];
        if (!entry) {
          d.degradeToFact(`${npc.name}人情了结`, `未定位到第 ${item.entry} 条记录：${item.how}`);
          continue;
        }
        if (entry.settledAt !== null) continue;
        entry.settledAt = d.time;
        entry.how = item.how;
      }
    }
    if (ledgerAdd) {
      for (const entry of ledgerAdd) {
        const dup = npc.ledger.some(
          (e) => e.settledAt === null && e.kind === entry.kind && e.text === entry.text,
        );
        if (dup) continue;
        npc.ledger.push({
          kind: entry.kind,
          text: entry.text,
          ...(entry.amount !== undefined ? { amount: entry.amount } : {}),
          at: d.time,
          settledAt: null,
        });
        while (npc.ledger.length > LEDGER_KEPT) {
          const settled = npc.ledger.findIndex((e) => e.settledAt !== null);
          npc.ledger.splice(settled === -1 ? 0 : settled, 1);
        }
      }
    }
    const blockedBefore = memories?.length && memoryBlocked(npc, d.data);
    if (behavior && npc.alive) {
      const states = npc.behaviorChips ?? {};
      for (const step of behavior) {
        const result = applyBehaviorChip(
          states,
          npc.body?.cyberware ?? [],
          step,
          cyberwareCatalog(d.data),
          d.time,
        );
        if (!result.ok) {
          d.degradeToFact(`${npc.name}行为芯片`, result.reason);
        }
      }
      npc.behaviorChips = states;
    }
    if (memories?.length) {
      speech ??= extractSpeech(d.narrative ?? "", d.current("npc").npcs);
      const accepted = [];
      const quotes = recordEvidence(d, id, "memories", speech.narrative);
      const remote = speech.lines.filter((line) => line.speaker === id && line.channel !== "现场");
      const onsite = npc.met && isNpcOnStage(npc, clock);
      for (const text of memories) {
        const proof = quotes.length ? quotes : [text];
        const messaged = remote.some((line) =>
          proof.some((q) => evidenceMatches(line.quote, q) || evidenceMatches(q, line.quote)),
        );
        if (
          !npc.alive ||
          blockedBefore ||
          memoryBlocked(npc, d.data) ||
          (!onsite && !messaged) ||
          (!quotes.length && !evidenceMatches(speech.narrative, text))
        ) {
          d.notes.push(`${npc.name}缺少可亲历或通信获知的正文依据，未写入共同记忆`);
          continue;
        }
        rememberBond(npc, text, {
          kind: messaged ? "message" : "onsite",
          scene: clock.scene,
          at: d.time,
        });
        accepted.push(text);
      }
      // updates 的 set 也是结算回执，未授权内容不能以“已采纳”身份流入回放。
      if (accepted.length) set.memories = accepted;
      else delete set.memories;
    }
    if (scanned && npc.alive) {
      pendingScans.push(npc.id);
    }
    if (contact === "connected") addContact(d.edit("phone"), id, npc.name, "exchange", d.time);
    if (contact === "blocked") removeContact(d.edit("phone"), id, npc.name, d.time);
  }
  for (const { value, evidence } of d.creates("tie")) {
    d.runSoft(`人物关系 ${value.a}-${value.b}`, evidence, () => {
      const a = d.person(value.a).id;
      const b = d.person(value.b).id;
      const quote =
        evidence
          ?.map((line) => line.trim())
          .find(
            (line) => line !== "" && (d.narrative === undefined || d.narrative.includes(line)),
          ) ?? evidence?.find((line) => line.trim() !== "")?.trim();
      const baseCmd = {
        type: "tie" as const,
        a,
        b,
        aToB: value.aToB,
        bToA: value.bToA,
        open: value.open ?? true,
        aPlayerKnown: value.aPlayerKnown ?? false,
        bPlayerKnown: value.bPlayerKnown ?? false,
        ...(quote ? { evidence: quote } : {}),
      };
      const facts = d.narrative !== undefined ? { tradeNarrative: d.narrative } : {};
      let res = applyTie(d.edit("npc"), baseCmd, d.time, facts);
      // 若仅因缺少逐字证据而不允许标为玩家已知，自动降级为幕后关系保存，不阻断整轮
      if (!res.ok && (baseCmd.aPlayerKnown || baseCmd.bPlayerKnown)) {
        res = applyTie(
          d.edit("npc"),
          { ...baseCmd, aPlayerKnown: false, bPlayerKnown: false },
          d.time,
          facts,
        );
        if (res.ok) {
          d.notes.push(`人物关系 ${a}-${b} 缺少逐字证据，已暂按幕后关系保存`);
        }
      }
      if (!res.ok) throw new NarrativeChangeConflictError(res.reason);
    });
  }
  return { explicitlyMoved, pendingScans };
}

/** 玩家本轮转场时，同步未显式指定位置的随行同伴，并将昏迷/濒死同伴留在原地。 */
export function syncFollowingAfterTravel(
  d: NarrativeDraft,
  departedFrom: string | null,
  explicitlyMoved: ReadonlySet<string>,
) {
  const destination = d.edit("world").location;
  if (destination === null || destination === departedFrom) return;
  const { npcs } = d.edit("npc");
  for (const person of Object.values(npcs)) {
    if (!person.alive) continue;
    if (person.following) {
      if (person.vitals?.condition === "down" || person.vitals?.condition === "dying") {
        person.following = false;
        if (departedFrom !== null && person.location === null) person.location = departedFrom;
        continue;
      }
      if (explicitlyMoved.has(person.id)) continue;
      person.location = destination;
      person.lastKnownLocation = destination;
      person.lastSeenAt = d.time;
      continue;
    }
    if (departedFrom !== null && person.met && !explicitlyMoved.has(person.id)) {
      if (person.location === null) person.location = departedFrom;
      if (person.lastKnownLocation === null) {
        person.lastKnownLocation = person.location ?? departedFrom;
      }
    }
  }
}

function findInjury(d: NarrativeDraft, id: string, owner?: string) {
  if (owner !== undefined) {
    const ownerId = d.personOrPlayer(owner);
    const list =
      ownerId === "player" ? d.edit("health").injuries : d.person(ownerId).vitals?.injuries;
    const index = list ? list.findIndex((row) => row.id === id) : -1;
    if (!list || index < 0) throw new NarrativeChangeConflictError(`无法定位伤口 ${id}`);
    return { list, index, entry: requireState(list[index], id) };
  }
  const lists = [
    d.edit("health").injuries,
    ...Object.values(d.edit("npc").npcs).flatMap((npc) =>
      npc.vitals ? [npc.vitals.injuries] : [],
    ),
  ];
  const matches = lists.filter((list) => list.some((row) => row.id === id));
  if (matches.length !== 1) throw new NarrativeChangeConflictError(`无法唯一定位伤口 ${id}`);
  const list = requireState(matches[0], id);
  const index = list.findIndex((row) => row.id === id);
  return { list, index, entry: requireState(list[index], id) };
}

function applyChrome(d: NarrativeDraft, broken?: string[]) {
  const changes = [...d.updates("cyberware")];
  if (!changes.length && !broken) return;
  const state = d.edit("cyberware");
  const damaged = new Set(broken ?? brokenChromeIds(state));
  for (const { id, set, evidence } of changes) {
    d.runSoft(`义体状态 ${id}`, evidence, () => {
      let entry = state.installed.find((row) => row.id === id);
      if (set.installed === false) {
        requireState(entry, `已安装义体 ${id}`);
        if (set.boosted || set.armSide || set.broken)
          throw new NarrativeChangeConflictError(`已拆除的义体 ${id} 不能同时处于使用或损坏状态`);
        state.installed = state.installed.filter((row) => row.id !== id);
        damaged.delete(id);
        if (state.behaviorChips) delete state.behaviorChips[id];
        return;
      }
      if (!entry && set.installed) {
        const { slot } = requireState(cyberwareCatalog(d.data).get(id), `义体 ${id}`);
        entry = { id, slot, installedAt: d.time };
        state.installed.push(entry);
      }
      if (set.armSide) requireState(entry, id).armSide = set.armSide;
      requireState(entry, `已安装义体 ${id}`);
      if (set.broken !== undefined && broken && broken.includes(id) !== set.broken)
        throw new NarrativeChangeConflictError(`义体 ${id} 的损坏状态矛盾`);
      if (set.broken) damaged.add(id);
      if (set.broken === false) damaged.delete(id);
      if (set.boosted) {
        if (damaged.has(id)) throw new NarrativeChangeConflictError(`义体 ${id} 同时损坏和激活`);
        state.boost = { id, lastAt: d.time };
        d.records.push({ type: "cyberware.boost", id });
      } else if (set.boosted === false && state.boost?.id === id) state.boost = null;
    });
  }
  const installed = new Set(state.installed.map((row) => row.id));
  for (const id of [...damaged]) {
    if (!installed.has(id)) {
      damaged.delete(id);
      d.notes.push(`忽略未安装义体的损坏标记 ${id}`);
    }
  }
  for (const entry of state.installed) {
    if (damaged.has(entry.id)) entry.broken = true;
    else delete entry.broken;
  }
  if (state.boost && (damaged.has(state.boost.id) || !installed.has(state.boost.id)))
    state.boost = null;
  const beforeIds = d.original("cyberware").installed.map((row) => row.id);
  const afterIds = state.installed.map((row) => row.id);
  const installedChanged =
    beforeIds.length !== afterIds.length || beforeIds.some((id, idx) => afterIds[idx] !== id);
  if (installedChanged) {
    const catalog = cyberwareCatalog(d.data);
    const activeDefs = state.installed.flatMap((entry) => {
      const def = catalog.get(entry.id);
      return def ? [entry.armSide ? { ...def, armSide: entry.armSide } : def] : [];
    });
    const loadProfile = cyberwareLoadProfile(activeDefs);
    if (loadProfile.tier === "extreme" || loadProfile.overloaded || loadProfile.fullBorg !== null) {
      const synced = applySyncHumanity(
        d.edit("humanity"),
        {
          type: "humanity.sync",
          id: "chrome-overload",
          action: "set",
          stage: loadProfile.tier === "extreme" ? "edge" : "unstable",
          symptom:
            loadProfile.fullBorg !== null
              ? `全身义体（${loadProfile.fullBorg}）带来持续肢体异化与神经高压，需休养与压制`
              : `神经承载超线（${loadProfile.activeLoadScore}/${loadProfile.safeCap}），出现耳鸣、情绪抽离与偶尔感官失真`,
          reason: `义体变更后神经负荷进入${loadProfile.label}`,
        },
        d.time,
      );
      if (synced.ok && synced.notes) d.notes.push(...synced.notes);
    } else if (d.current("humanity").symptoms.some((s) => s.id === "chrome-overload")) {
      const synced = applySyncHumanity(
        d.edit("humanity"),
        {
          type: "humanity.sync",
          id: "chrome-overload",
          action: "clear",
          reason: "卸下高压义体后，神经承载回落到安全范围",
        },
        d.time,
      );
      if (synced.ok && synced.notes) d.notes.push(...synced.notes);
    }
  }
}

export function applyBody(d: NarrativeDraft) {
  const [update] = d.updates("health");
  if (update) {
    const { brokenChrome, ...fields } = update.set;
    const health = d.edit("health");
    Object.assign(health, fields);
    if (fields.painSuppressed === false) health.painSuppressedUntil = null;
  }
  applyChrome(d, update?.set.brokenChrome);
  for (const { id, localId, value, evidence } of d.creates("injury")) {
    d.runSoft(`新增伤情 ${id}`, evidence, () => {
      const { owner = "player", ...fields } = value;
      const ownerId = d.personOrPlayer(owner);
      const npc = ownerId === "player" ? undefined : d.person(ownerId);
      if (!fields.tier) {
        d.changes.facts.push({
          action: "create",
          localId,
          value: {
            kind: "fact",
            people: [ownerId],
            text: `${npc?.name ?? "玩家"}受伤：${fields.cause}`.slice(0, 140),
            evidence: { source: "narrative", quote: fields.cause },
          },
        });
        d.bind("fact", localId, id);
        return;
      }
      const injury = InjurySchema.parse({
        ...fields,
        id,
        at: d.time,
        ...(fields.tier === "graze" && fields.healsAt === undefined
          ? { healsAt: d.time + INJURY_HEAL_MINUTES.graze }
          : {}),
      });
      if (npc) {
        const { source, combatSource, ...wound } = injury;
        const state = vitals(npc);
        state.hurtAt = d.time;
        state.injuries.push(wound);
        const seqMatch = /^ni(\d+)$/.exec(wound.id);
        if (seqMatch?.[1]) {
          state.nextInjuryId = Math.max(state.nextInjuryId, Number(seqMatch[1]) + 1);
        }
        if (wound.tier === "lethal" && state.condition !== "dead") state.condition = "dying";
      } else d.edit("health").injuries.push(injury);
    });
  }
  for (const { id, set, evidence } of d.updates("injury")) {
    d.runSoft(`伤口更新 ${id}`, evidence, () => {
      const { owner, ...fields } = set;
      Object.assign(findInjury(d, id, owner).entry, fields);
    });
  }
  for (const { id, value, evidence } of d.creates("symptom")) {
    d.runSoft(`神经症状 ${id}`, evidence, () => {
      const { owner = "player", ...fields } = value;
      const ownerId = d.personOrPlayer(owner);
      if (ownerId === "player") {
        d.edit("humanity").symptoms.push({ ...fields, id, at: d.time });
      } else {
        const state = vitals(d.person(ownerId));
        const existing = state.symptoms.findIndex((s) => s.id === id);
        const entry = { ...fields, id, at: d.time };
        if (existing < 0) state.symptoms.push(entry);
        else state.symptoms[existing] = entry;
      }
    });
  }
  for (const { target, owner, evidence } of d.changes.removals) {
    if (target.kind === "injury") {
      d.runSoft(`移除伤口 ${target.id}`, evidence, () => {
        const { list, index } = findInjury(d, d.resolve("injury", target.id), owner);
        list.splice(index, 1);
      });
    }
    if (target.kind === "symptom") {
      d.runSoft(`移除症状 ${target.id}`, evidence, () => {
        const id = d.resolve("symptom", target.id);
        if (owner !== undefined) {
          const ownerId = d.personOrPlayer(owner);
          const list =
            ownerId === "player" ? d.edit("humanity").symptoms : d.person(ownerId).vitals?.symptoms;
          const index = list ? list.findIndex((row) => row.id === id) : -1;
          if (!list || index < 0) throw new NarrativeChangeConflictError(`无法定位症状 ${id}`);
          list.splice(index, 1);
        } else {
          const lists = [
            d.edit("humanity").symptoms,
            ...Object.values(d.edit("npc").npcs).flatMap((npc) =>
              npc.vitals ? [npc.vitals.symptoms] : [],
            ),
          ];
          const matches = lists.filter((list) => list.some((row) => row.id === id));
          if (matches.length !== 1)
            throw new NarrativeChangeConflictError(`无法唯一定位症状 ${id}`);
          const list = requireState(matches[0], id);
          const index = list.findIndex((row) => row.id === id);
          list.splice(index, 1);
        }
      });
    }
  }
  for (const { set, evidence } of d.updates("psychosis")) {
    d.runSoft("赛博精神病状态", evidence, () => {
      const psy = d.edit("psychosis");
      const scene = d.current("world").scene;
      if (set.action === "episode") {
        psy.episodeScene = scene;
      } else if (set.action === "blackoutStart") {
        psy.episodeScene = scene;
        if (!psy.blackouts.some((b) => b.to === null)) {
          psy.blackouts.push({ scene, from: d.time, to: null });
          if (psy.blackouts.length > BLACKOUTS_KEPT) {
            psy.blackouts.splice(0, psy.blackouts.length - BLACKOUTS_KEPT);
          }
        }
      } else if (set.action === "blackoutEnd") {
        for (const b of psy.blackouts) {
          if (b.to === null) b.to = d.time;
        }
        psy.episodeScene = null;
      } else if (set.action === "lostControl") {
        psy.lostControl += 1;
        psy.episodeScene = scene;
      } else if (set.action === "suppressant") {
        psy.doses = psy.doses.filter((t) => d.time - t <= DEPENDENCE_WINDOW);
        psy.doses.push(d.time);
      }
    });
  }
  for (const { set, evidence } of d.updates("rest")) {
    d.runSoft("休整与药物", evidence, () => {
      const clock = d.edit("world");
      if (set.rested) {
        clock.phasesAwake = 0;
        clock.awakeMinutes = 0;
        clock.restMinutes = 0;
        clock.restUntil = d.time;
      }
      if (set.blackLace) {
        clock.blackLaceDoses = [
          ...clock.blackLaceDoses.filter((t) => d.time - t <= 7 * 1440),
          d.time,
        ];
        clock.blackLaceActiveUntil = Math.max(clock.blackLaceActiveUntil ?? 0, d.time + 240);
      }
      if (set.caffeine) {
        clock.caffeineDoses = [
          ...(clock.caffeineDoses ?? []).filter((t) => d.time - t <= 1440),
          d.time,
        ];
        clock.caffeineUntil = Math.max(clock.caffeineUntil ?? 0, d.time + 240);
      }
    });
  }
}
