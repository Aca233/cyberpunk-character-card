import type { ApplyOutcome } from "../../kernel/system";
import type { DamageTier } from "../../shared/physical";
import {
  archetypeOf,
  type BodyRig,
  BodyRigSchema,
  buildRigFromInstalled,
  CHASSIS_TYPE_LABELS,
  CYBERWARE_GRADE_LABELS,
  type CyberwareDef,
  clampCoolant,
  convertRigToFbc,
  cyberwareCatalog,
  deriveRigHazards,
  INTEGRITY_STATE_LABELS,
  installConstraints,
  installOnRig,
  isItemEffective,
  itemAvailability,
  NETWORK_MODE_LABELS,
  expandMountedModels as npcCyberwareEntries,
  removeFromRig,
  resolveArchetypeId,
  resolveCyberwareGrade,
  resolveDefaultNodes,
  resolveMountId,
  SLOT_LABELS,
} from "../cyberware";
import { RARITY_LABELS, type Rarity } from "../economy";
import { BODY_PART_LABELS, type BodyPart, INJURY_HEAL_MINUTES } from "../health";
import { neuralDisplay, neuralStage, STAGE_LABELS } from "../humanity";
import {
  CLOTHING_SLOT_LABELS,
  type ClothingSlot,
  defaultInstanceStateFromDef,
  formatWeaponWithMods,
  ITEM_KIND_LABELS,
  type ItemArtView,
  type ItemDef,
  type ItemKind,
  itemArtView,
  itemCatalog,
  itemEffectTags,
  MOD_SLOT_LABELS,
  PROTECTION_COVERAGE_LABELS,
  PROTECTION_LEVEL_LABELS,
  rarityOf,
  summarizeGearEffects,
  WEAPON_CATEGORY_LABELS,
  WEAPON_TYPE_LABELS,
  type WeaponInstanceState,
  WeaponInstanceStateSchema,
} from "../inventory";
import {
  NPC_CHROME_MAX,
  NPC_GEAR_MAX,
  type Npc,
  type NpcBodyCard,
  type NpcChrome,
  type NpcCondition,
  type NpcCyberwareMount,
  type NpcFieldAid,
  type NpcGear,
  type NpcHeal,
  type NpcHumanity,
  type NpcHurt,
  type NpcInjury,
  type NpcRigSummary,
  type NpcScan,
  type NpcVitals,
} from "./schema";

type Data = Readonly<Record<string, unknown>>;
function objectHolder(data: Data, id: string): string | undefined {
  const objects = data.worldObjects as Record<string, { holder?: unknown }> | undefined;
  const holder = objects?.[id]?.holder;
  return typeof holder === "string" ? holder : undefined;
}

function worldObjectWeaponState(data: Data, id: string): WeaponInstanceState | undefined {
  const objects = data.worldObjects as Record<string, { weaponState?: unknown }> | undefined;
  const parsed = WeaponInstanceStateSchema.safeParse(objects?.[id]?.weaponState);
  return parsed.success ? parsed.data : undefined;
}

export const NPC_DAMAGE_LABELS: Readonly<Record<DamageTier, string>> = {
  graze: "擦伤",
  heavy: "重伤",
  lethal: "致命伤",
};
const DAMAGE_ORDER: Readonly<Record<DamageTier, number>> = {
  lethal: 3,
  heavy: 2,
  graze: 1,
};

const PART_HINTS: readonly (readonly [BodyPart, RegExp])[] = [
  ["left-arm", /左(臂|手|腕|肘|前臂|手掌)/],
  ["right-arm", /右(臂|手|腕|肘|前臂|手掌)/],
  ["left-leg", /左(腿|脚|膝|踝|大腿|小腿)/],
  ["right-leg", /右(腿|脚|膝|踝|大腿|小腿)/],
  ["head", /头|颅|脑|后脑|太阳穴|额角/],
  ["face", /脸|面|眼|耳|鼻|嘴|腮|下巴|眉/],
  ["belly", /腹|肚|胃|肋|腰|脾/],
  ["chest", /胸|心口|背|脊|锁骨|肩/],
];

/** 模型没填 part 时，按致伤描述里的解剖词兜底归位；匹配不到返回 null */
function inferBodyPart(reason: string): BodyPart | null {
  for (const [part, pattern] of PART_HINTS) {
    if (pattern.test(reason)) return part;
  }
  return null;
}

export const EMPTY_NPC_BODY: NpcBodyCard = { gear: [], cyberware: [] };
export type FilledBody = NpcBodyCard;

/** 没写身体时补成空武装与空义体 */
export function filledBody(body: NpcBodyCard | undefined): FilledBody {
  const b = body ?? EMPTY_NPC_BODY;
  return {
    ...b,
    gear: [...b.gear],
    cyberware: [...b.cyberware],
  };
}

export type NpcChromeLoadout = Pick<NpcBodyCard, "cyberware" | "cyberwareMounts">;

type NpcChromeEntry = {
  readonly id: string;
  readonly nodeId?: string | undefined;
  readonly mountId?: string | undefined;
};

export { npcCyberwareEntries };

/** 装备台与运行时共用同一投影，保留同型号的不同实例。 */
export function npcChromeLoadout(
  entries: readonly NpcChromeEntry[],
  previousRig?: BodyRig,
): NpcChromeLoadout {
  const cyberware = [...new Set(entries.map((entry) => entry.id))];
  const cyberwareMounts = entries.flatMap<NpcCyberwareMount>(({ id, nodeId, mountId }) => {
    if (nodeId) return [{ id, nodeId, ...(mountId ? { mountId } : {}) }];
    // 给单侧默认预设补装同款另一侧时，必须把原来的隐式实例一并显式化。
    if (!previousRig || !entries.some((e) => e.id === id && e.nodeId)) return [];
    return Object.values(previousRig.items).flatMap((item) =>
      item.modelId === id ? [{ id, nodeId: item.nodeId, mountId: item.mountId }] : [],
    );
  });
  return { cyberware, ...(cyberwareMounts.length ? { cyberwareMounts } : {}) };
}

export function projectNpcCyberwareFromRig(rig: BodyRig): string[] {
  return [...new Set(Object.values(rig.items).map((item) => item.modelId))];
}

/** 获取或按人物卡的实际装配惰性构建 NPC 的 BodyRig。 */
export function ensureNpcBodyRig(npc: Pick<Npc, "body" | "rig">, data: Data): BodyRig {
  if (npc.rig) return npc.rig;
  const body = filledBody(npc.body);
  const catalog = cyberwareCatalog(withNpcBodyDefs(data, body));
  return buildRigFromInstalled(npcCyberwareEntries(body.cyberware, body.cyberwareMounts), catalog);
}

/** 生成用于提示词、义眼扫描快照与前端展示的紧凑 BodyRig 工况摘要 */
export function summarizeNpcRig(
  rig: BodyRig,
  catalog: ReadonlyMap<string, CyberwareDef>,
): NpcRigSummary {
  const items = Object.values(rig.items);
  const damagedCount = items.filter((i) => i.integrity !== "intact").length;
  const hazards = deriveRigHazards(rig, catalog);
  return {
    chassisType: rig.chassisType,
    chassisLabel: CHASSIS_TYPE_LABELS[rig.chassisType],
    networkMode: rig.networkMode,
    networkLabel: NETWORK_MODE_LABELS[rig.networkMode],
    usableCount: items.filter((i) => isItemEffective(rig, i)).length,
    itemCount: items.length,
    damagedCount,
    hazardCount: hazards.length,
    hazards: hazards.slice(0, 4).map((h) => h.title),
  };
}

/** 将人物卡自身携带的定制物品/义体定义并入查询目录，确保扫描视图、装备栏与提示词均能完整呈现。 */
function withNpcBodyDefs(data: Data, body: NpcBodyCard): Data {
  const extraItems = body.itemDefs;
  const extraChrome = body.cyberwareDefs;
  if (!extraItems?.length && !extraChrome?.length) return data;
  const next: Record<string, unknown> = { ...data };
  if (extraItems?.length) {
    const baseItems = Array.isArray(data.items) ? (data.items as readonly ItemDef[]) : [];
    const known = new Set(baseItems.map((row) => row.id));
    next.items = [...baseItems, ...extraItems.filter((row) => !known.has(row.id))];
  }
  if (extraChrome?.length) {
    const baseChrome = Array.isArray(data.cyberware)
      ? (data.cyberware as readonly CyberwareDef[])
      : [];
    const known = new Set(baseChrome.map((row) => row.id));
    next.cyberware = [...baseChrome, ...extraChrome.filter((row) => !known.has(row.id))];
  }
  return next;
}

/** 常见义体中文口语/简称 → 官方目录 id（供 npc.body 与抽取结算共用，优先复用游戏已有义体） */
export const CHROME_COMMON_ALIASES: Readonly<Record<string, string>> = {
  kiroshi: "kiroshi-mk1",
  kiroshimk1: "kiroshi-mk1",
  岐路司: "kiroshi-mk1",
  岐路司义眼: "kiroshi-mk1",
  岐路司光学义眼: "kiroshi-mk1",
  岐路司光学义眼mk1: "kiroshi-mk1",
  岐路司义眼1型: "kiroshi-mk1",
  岐路司义眼mk1: "kiroshi-mk1",
  基础义眼: "kiroshi-mk1",
  普通义眼: "kiroshi-mk1",
  光学义眼: "kiroshi-mk1",
  义眼: "kiroshi-mk1",
  岐路司mk2: "kiroshi-mk2",
  岐路司义眼mk2: "kiroshi-mk2",
  生物监测器: "biomonitor",
  生物监测: "biomonitor",
  合成肺: "syn-lungs",
  合成肺叶: "syn-lungs",
  义肢手臂: "prosthetic-arms",
  通用义肢: "prosthetic-arms",
  机械臂: "prosthetic-arms",
  义臂: "prosthetic-arms",
  义肢腿: "prosthetic-legs",
  义腿: "prosthetic-legs",
  机械腿: "prosthetic-legs",
  猩猩臂: "gorilla-arms",
  猩猩手臂: "gorilla-arms",
  螳螂刀: "mantis-blades",
  单分子线: "monowire",
  射弹发射系统: "projectile-launch-system",
  军用科技平行线: "militech-paraline",
  平行线接入仓: "militech-paraline",
  基础接入仓: "militech-paraline",
  普通接入仓: "militech-paraline",
  网络接入仓: "militech-paraline",
  接入仓: "militech-paraline",
  冬月接入仓: "fuyutsuki-deck",
  自我ice: "self-ice",
  个人ice: "self-ice",
  自卫黑冰: "self-ice",
  皮下护甲: "subdermal-armor",
  皮下甲: "subdermal-armor",
  接地镀层: "grounding-plating",
  防火涂层: "fireproof-coating",
  防火镀层: "fireproof-coating",
  智能连接: "smart-link",
  智能手掌连接: "smart-link",
  弹道协处理器: "ballistic-coprocessor",
  反射调谐器: "reflex-tuner",
  克伦齐科夫: "kerenzikov",
  斯安威斯坦: "dynalar-sandevistan",
  钛金骨骼: "titanium-bones",
  强化肌腱: "reinforced-tendons",
  踝部加固: "fortified-ankles",
  工业脊柱架: "cargo-spine-frame",
  负重脊柱架: "cargo-spine-frame",
  工程诊断接口: "tech-diagnostic-palm",
  行为芯片: "doll-behavior-chip",
  玩偶芯片: "doll-behavior-chip",
};

/** 常见物品/武器/服装中文口语 → 官方目录 id（仅作归位兜底，目标须存在于当前目录） */
export const ITEM_COMMON_ALIASES: Readonly<Record<string, string>> = {
  手枪: "unity",
  普通手枪: "unity",
  自动手枪: "unity",
  廉价手枪: "unity",
  统一: "unity",
  莱克星顿: "lexington",
  左轮: "nova",
  左轮手枪: "nova",
  冲锋枪: "saratoga",
  突击步枪: "copperhead",
  步枪: "copperhead",
  霰弹枪: "crusher",
  战术刀: "knife",
  匕首: "knife",
  武士刀: "katana",
  棒球棍: "baseball-bat",
  电警棍: "baton",
  警棍: "baton",
  皮夹克: "street-jacket",
  街头夹克: "street-jacket",
  机车夹克: "street-jacket",
  公司西装: "corpo-suit",
  西装: "corpo-suit",
  工装: "techie-coverall",
  技师工装: "techie-coverall",
  保安制服: "security-uniform",
  防弹背心: "ncpd-patrol-vest",
  战术背心: "ncpd-patrol-vest",
  围裙: "work-apron",
  长风衣: "long-trenchcoat",
  风衣: "long-trenchcoat",
  潜网服: "netrunner-suit",
  印花t恤: "street-tee",
  战术头盔: "tactical-helmet",
  墨镜: "mirror-shades",
  防毒面罩: "respirator-mask",
  倾力治: "maxdoc",
  医疗针: "maxdoc",
  急救针: "maxdoc",
  复而康: "bounce-back",
  破片手雷: "frag-grenade",
  手雷: "frag-grenade",
  烟雾弹: "smoke-grenade",
  闪光弹: "flashbang",
  工具包: "tool-kit",
  维修工具包: "tool-kit",
  急救包: "med-kit",
  加密终端: "holo-phone",
};

/** 运行期对模型写的 body 做温和解析与清理：支持按中文名回退、剔除表外或超格的项，不因单项笔误丢整张卡 */
export function sanitizeNpcBody(
  body: NpcBodyCard,
  data: Data,
  notes: string[],
  npcId?: string,
): NpcBodyCard {
  const effectiveData = withNpcBodyDefs(data, body);
  const hasItemCatalog = Array.isArray(effectiveData.items);
  const items = hasItemCatalog ? itemCatalog(effectiveData) : null;
  const normalizeKey = (value: string) =>
    value
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[\s\p{P}·•・]/gu, "");
  const itemByName = items
    ? new Map([...items.values()].map((def) => [normalizeKey(def.name), def.id]))
    : null;

  const gear: string[] = [];
  const droppedGear: string[] = [];
  for (const raw of body.gear) {
    if (gear.length >= NPC_GEAR_MAX) break;
    let id = raw;
    if (items && !items.has(id)) {
      const normalized = normalizeKey(raw);
      const aliasTarget = ITEM_COMMON_ALIASES[normalized];
      const hit =
        itemByName?.get(normalized) ??
        (aliasTarget && items.has(aliasTarget) ? aliasTarget : undefined);
      if (hit) id = hit;
      else {
        droppedGear.push(raw);
        continue;
      }
    }
    const holder = objectHolder(data, id);
    if (holder !== undefined && holder !== npcId) {
      notes.push(`物件 ${id} 当前属于 ${holder}，先实际转交，不能在人物卡中复制`);
      continue;
    }
    if (!gear.includes(id)) gear.push(id);
  }
  if (droppedGear.length > 0) {
    notes.push(`略去物品表外装备：${droppedGear.join("、")}`);
  }

  const hasChromeCatalog = Array.isArray(effectiveData.cyberware);
  const chrome = hasChromeCatalog ? cyberwareCatalog(effectiveData) : null;
  const chromeByName = chrome
    ? new Map([...chrome.values()].map((def) => [normalizeKey(def.name), def.id]))
    : null;

  const resolved = new Map<string, string>();
  const droppedChrome: string[] = [];
  for (const raw of body.cyberware) {
    if (resolved.size >= NPC_CHROME_MAX) break;
    let id = raw;
    if (chrome && !chrome.has(id)) {
      const normalized = normalizeKey(raw);
      const aliasTarget = CHROME_COMMON_ALIASES[normalized];
      const hit =
        chromeByName?.get(normalized) ??
        (aliasTarget && chrome.has(aliasTarget) ? aliasTarget : undefined);
      if (hit) id = hit;
      else {
        droppedChrome.push(raw);
        continue;
      }
    }
    resolved.set(raw, id);
  }
  const { cyberwareMounts, ...base } = body;
  const mounts = cyberwareMounts?.flatMap((m) => {
    const id = resolved.get(m.id);
    return id ? [{ ...m, id }] : [];
  });
  const ids = [...new Set(resolved.values())];
  const loadout = fitNpcChrome(ids, mounts, chrome, (reason) => droppedChrome.push(reason));
  if (droppedChrome.length > 0) {
    notes.push(`略去无效或挂点冲突义体：${droppedChrome.join("、")}`);
  }

  return { ...base, gear, ...loadout };
}

/** 模型建卡或改写整套装备时，保留未换型号的实例，按实际挂点整批试装后再报告冲突。 */
export function fitNpcChrome(
  ids: readonly string[],
  mounts: readonly NpcCyberwareMount[] | undefined,
  chrome: ReadonlyMap<string, CyberwareDef> | null,
  report: (reason: string) => void,
): NpcChromeLoadout {
  let entries = npcCyberwareEntries(ids, mounts);
  while (chrome && entries.length) {
    const failures = npcMountProblems(entries, chrome);
    if (!failures.size) break;
    for (const reason of failures.values()) report(reason);
    entries = entries.filter((entry) => !failures.has(entry.id));
  }
  return npcChromeLoadout(entries);
}

/** 卡上写的物品和义体 id 是不是都在表里；返回问题列表 */
export function bodyProblems(body: NpcBodyCard | undefined, data: Data, npcId?: string): string[] {
  if (!body) return [];
  const effectiveData = withNpcBodyDefs(data, body);
  const problems: string[] = [];
  if (body.gear.length > 0) {
    const items = itemCatalog(effectiveData);
    for (const id of body.gear) {
      if (!items.has(id)) problems.push(`物品表里没有「${id}」`);
      const holder = objectHolder(effectiveData, id);
      if (holder !== undefined && holder !== npcId)
        problems.push(`独立物件 ${id} 属于 ${holder}，不能给人物重复配置`);
    }
  }
  if (body.cyberware.length > 0) {
    const chrome = cyberwareCatalog(effectiveData);
    for (const id of body.cyberware) if (!chrome.has(id)) problems.push(`义体表里没有「${id}」`);
    problems.push(...slotProblems(body.cyberware, chrome, body.cyberwareMounts));
  }
  return problems;
}

/** 校验与初始化复用同一装配顺序；逐实例反查最终挂点，捕获被面板接管、回退或挤掉的组件。 */
function npcMountProblems(
  entries: readonly NpcChromeEntry[],
  chrome: ReadonlyMap<string, CyberwareDef>,
): Map<string, string> {
  const problems = new Map<string, string>();
  const rig = buildRigFromInstalled(entries, chrome);
  const items = Object.values(rig.items);
  for (const entry of entries) {
    const def = chrome.get(entry.id);
    if (!def) continue;
    const arch = archetypeOf(resolveArchetypeId(def));
    if (rig.chassisType !== "human" && arch?.carrierScope === "organic_only") {
      problems.set(def.id, `${def.name}：全身机架无法安装纯血肉增强件`);
      continue;
    }
    const mountId = resolveMountId(def);
    if (entry.mountId && entry.mountId !== mountId) {
      problems.set(def.id, `${def.name}：指定挂点 ${entry.mountId} 与型号挂点 ${mountId} 不符`);
      continue;
    }
    const nodes = entry.nodeId ? [entry.nodeId] : resolveDefaultNodes(def);
    for (const nodeId of nodes) {
      const node = rig.nodes[nodeId];
      if (
        node?.replacedByItemId ||
        !items.some((i) => i.modelId === def.id && i.nodeId === nodeId && i.mountId === mountId)
      ) {
        problems.set(
          def.id,
          `${def.name}（${node?.label ?? nodeId}）：挂点 ${mountId} 不存在、冲突或已被接管`,
        );
        break;
      }
    }
  }
  return problems;
}

export function slotProblems(
  ids: readonly string[],
  chrome: ReadonlyMap<string, CyberwareDef>,
  mounts?: readonly NpcCyberwareMount[],
): string[] {
  return [...npcMountProblems(npcCyberwareEntries(ids, mounts), chrome).values()];
}

/** 根据实际创口和治疗期计算此刻状况；显示条不参与结算。 */
export function currentVitals(
  npc: Pick<Npc, "body" | "vitals"> & Partial<Pick<Npc, "alive">>,
  _data: Data,
  now: number,
): NpcVitals & { readonly hp: number; readonly max: number; readonly humanity: number } {
  const v: NpcVitals = npc.vitals ?? {
    condition: "up",
    nextInjuryId: 1,
    hurtAt: null,
    scannedAt: null,
    injuries: [],
    symptoms: (npc.body?.symptoms ?? []).map((s) => ({ ...s, at: now })),
  };
  const injuries = v.injuries.filter((i) => i.healsAt === null || now < i.healsAt);
  const condition = npc.alive === false ? "dead" : v.condition;
  const hp =
    condition !== "up"
      ? 0
      : injuries.some((i) => i.tier === "lethal")
        ? 20
        : injuries.some((i) => i.tier === "heavy")
          ? 50
          : injuries.length
            ? 90
            : 100;
  return {
    ...v,
    condition,
    injuries,
    symptoms: [...v.symptoms],
    hp,
    max: 100,
    humanity: neuralDisplay(v),
  };
}
export function woundLabel(v: Pick<NpcVitals, "condition" | "injuries">): string {
  if (v.condition === "dead") return "死亡";
  if (v.condition === "dying") return "濒死，需急救";
  if (v.condition === "down") return "倒下";
  if (v.injuries.some((i) => i.tier === "lethal")) return "重创，恢复中";
  if (v.injuries.some((i) => i.tier === "heavy")) return "重伤";
  return v.injuries.length ? "擦伤" : "没受伤";
}
function settle(npc: Npc, data: Data, now: number): { body: FilledBody; v: NpcVitals } {
  const body = filledBody(npc.body);
  const { hp: _hp, max: _max, humanity: _humanity, ...v } = currentVitals(npc, data, now);
  npc.body = body;
  npc.vitals = v;
  return { body, v };
}

/** 交战同步昏迷或苏醒事实，不臆造创口，也不覆盖尚未救治的濒死。 */
export function applyNpcCondition(
  npc: Npc,
  command: NpcCondition,
  now: number,
  data: Data,
): ApplyOutcome {
  if (!npc.alive) return { ok: false, reason: `${npc.name} 已经死亡` };
  const { v } = settle(npc, data, now);
  if (
    command.condition === "up" &&
    (v.condition === "dying" || v.injuries.some((i) => i.tier === "lethal" && !i.treated))
  ) {
    return { ok: false, reason: "致命伤尚未稳定，不能仅靠状态切换恢复行动" };
  }
  if (!(command.condition === "down" && v.condition === "dying")) v.condition = command.condition;
  return { ok: true, notes: [`${npc.name}：${command.reason}`] };
}

export type NpcBodyCommand = NpcHurt | NpcHeal | NpcGear | NpcChrome | NpcHumanity | NpcScan;

export function applyNpcBody(
  npc: Npc,
  command: NpcBodyCommand | NpcFieldAid,
  now: number,
  data: Data,
): ApplyOutcome {
  switch (command.type) {
    case "npcHurt": {
      const { v } = settle(npc, data, now);
      if (v.condition === "dead") return { ok: false, reason: `${npc.name} 已经死亡` };
      const part = command.part ?? inferBodyPart(command.reason);
      v.injuries.push({
        id: `ni${v.nextInjuryId++}`,
        part,
        tier: command.tier,
        cause: command.reason,
        at: now,
        treated: false,
        healsAt: command.tier === "graze" ? now + INJURY_HEAL_MINUTES.graze : null,
      });
      v.hurtAt = now;
      if (command.tier === "lethal") v.condition = "dying";
      return {
        ok: true,
        notes: [
          `${npc.name} ${part ? BODY_PART_LABELS[part] : "身体"}${NPC_DAMAGE_LABELS[command.tier]}：${command.reason}`,
        ],
      };
    }
    case "npc.fieldAid":
    case "npcHeal": {
      const { v } = settle(npc, data, now);
      if (v.condition === "dead") return { ok: false, reason: `${npc.name} 已经死亡` };
      if (command.type === "npcHeal" && command.how === "rest") {
        return {
          ok: true,
          notes: [`${npc.name} 休整中，具体创口仍需恢复`],
        };
      }
      if (command.type === "npc.fieldAid" || command.how === "maxdoc") {
        const treated = v.injuries.find(
          (i) =>
            !i.treated &&
            (command.type === "npc.fieldAid"
              ? i.id === command.injury && i.tier === command.tier
              : i.tier === "graze"),
        );
        if (!treated && command.type === "npc.fieldAid")
          return { ok: false, reason: `${npc.name}的目标伤口已不可处理` };
        if (treated) {
          treated.treated = true;
          treated.healsAt ??= now + INJURY_HEAL_MINUTES[treated.tier];
        }
        const hasUntreatedLethal = v.injuries.some((i) => !i.treated && i.tier === "lethal");
        if (v.condition === "down" && !hasUntreatedLethal) {
          v.condition = "up";
        }
        return {
          ok: true,
          notes: [
            treated
              ? `${npc.name} 已现场处理伤口并缓解疼痛，仍需时间恢复`
              : `${npc.name} 已应急用药缓解疼痛，具体创口仍需进一步处理与恢复`,
          ],
        };
      }
      for (const injury of v.injuries) {
        injury.treated = true;
        injury.healsAt ??= now + INJURY_HEAL_MINUTES[injury.tier];
      }
      v.condition = "up";
      return { ok: true, notes: [`${npc.name} 已接受稳定与清创处理，具体伤处进入恢复期`] };
    }
    case "npcGear": {
      const { body } = settle(npc, data, now);
      const effectiveData = withNpcBodyDefs(data, body);
      const items = itemCatalog(effectiveData);
      const def = items.get(command.item);
      if (!def) return { ok: false, reason: `物品表里没有「${command.item}」` };
      const ws =
        worldObjectWeaponState(effectiveData, command.item) ?? defaultInstanceStateFromDef(def);
      const displayName = ws ? formatWeaponWithMods(def.name, ws, items) : def.name;
      const has = body.gear.includes(command.item);
      if (command.action === "add") {
        if (!npc.alive) return { ok: false, reason: `${npc.name}已经死亡，不能添加装备` };
        const holder = objectHolder(data, command.item);
        if (holder !== undefined && holder !== npc.id)
          return {
            ok: false,
            reason: `独立物件当前属于 ${holder}；先用 item lose recipient:${npc.id} 实际转交`,
          };
        if (has) return { ok: true };
        if (body.gear.length >= NPC_GEAR_MAX) {
          return {
            ok: false,
            reason: `${npc.name} 的装备栏满了（最多 ${NPC_GEAR_MAX} 件），先 remove 一件`,
          };
        }
        npc.body = { ...body, gear: [...body.gear, command.item] };
        return { ok: true, notes: npc.met ? [`${npc.name} 拿上了 ${displayName}`] : [] };
      }
      if (!has) return { ok: false, reason: `${npc.name} 的装备栏里没有 ${displayName}` };
      npc.body = { ...body, gear: body.gear.filter((g) => g !== command.item) };
      return { ok: true, notes: npc.met ? [`${npc.name} 不再带着 ${displayName}`] : [] };
    }
    case "npcChrome": {
      const body = filledBody(npc.body);
      const catalog = cyberwareCatalog(withNpcBodyDefs(data, body));
      const def = catalog.get(command.cyberware);
      if (!def) return { ok: false, reason: `义体表里没有「${command.cyberware}」` };
      const mountId = resolveMountId(def);
      if (command.mountId && command.mountId !== mountId) {
        return { ok: false, reason: `${def.name} 的挂点应为 ${mountId}` };
      }
      // 多侧装配必须整批成功，失败不能留下已换掉的第一侧或子件。
      const rig = npc.rig ? BodyRigSchema.parse(npc.rig) : ensureNpcBodyRig(npc, data);
      const matches = Object.values(rig.items).filter(
        (item) => item.modelId === def.id && (!command.nodeId || command.nodeId === item.nodeId),
      );
      const removedModelIds = new Set<string>();
      if (command.action === "install") {
        if (matches.length) return { ok: true };
        const archId = resolveArchetypeId(def);
        const arch = archetypeOf(archId);
        if (arch?.fbcChassis && arch.fbcChassis !== "human") {
          if (command.nodeId && command.nodeId !== "torso") {
            return { ok: false, reason: "全身机架只能挂载在躯干底盘" };
          }
          const converted = convertRigToFbc(rig, arch.fbcChassis, new Set(), now);
          for (const old of converted.returnedToStock) removedModelIds.add(old.modelId);
          const mount = rig.nodes.torso?.mounts.chassis_frame;
          if (!mount) return { ok: false, reason: "换壳失败：缺少躯干机架挂点" };
          const instId = `inst:${def.id}:${now}`;
          rig.items[instId] = {
            instanceId: instId,
            modelId: def.id,
            archetypeId: archId,
            nodeId: "torso",
            mountId: "chassis_frame",
            provenance: "factory",
            firmware: "stock",
            volumeCost: 1,
            integrity: "intact",
            installedAt: now,
            defects: [],
          };
          mount.installedItemIds = [instId];
          rig.coolantCharges = Math.min(
            6,
            rig.coolantCharges + (archetypeOf(archId)?.coolantBonus ?? 0),
          );
        } else {
          const nodes = command.nodeId ? [command.nodeId] : resolveDefaultNodes(def);
          for (const nodeId of nodes) {
            const spec = {
              modelId: def.id,
              archetypeId: archId,
              nodeId,
              mountId,
              allowedNodes: def.allowedNodes,
              volumeCost: def.volumeCost,
            };
            const { block, blockers } = installConstraints(rig, spec);
            if (block) return { ok: false, reason: `${npc.name} 无法安装 ${def.name}：${block}` };
            const res = installOnRig(
              rig,
              { ...spec, replaceInstanceIds: blockers.map((b) => b.instanceId) },
              now,
            );
            if (!res.ok) {
              return { ok: false, reason: `${npc.name} 无法安装 ${def.name}：${res.reason}` };
            }
            for (const old of res.removed) removedModelIds.add(old.modelId);
          }
        }
      } else {
        if (!matches.length) return { ok: false, reason: `${npc.name} 没装指定的 ${def.name}` };
        for (const item of matches) {
          const res = removeFromRig(rig, item.instanceId);
          if (!res.ok) return res;
        }
      }
      clampCoolant(rig);
      const loadout = npcChromeLoadout(
        Object.values(rig.items).map(({ modelId, nodeId, mountId }) => ({
          id: modelId,
          nodeId,
          mountId,
        })),
      );
      if (
        loadout.cyberware.length > NPC_CHROME_MAX ||
        (loadout.cyberwareMounts?.length ?? 0) > NPC_CHROME_MAX * 2
      ) {
        return { ok: false, reason: `${npc.name}的义体装配已达上限` };
      }
      settle(npc, data, now);
      npc.rig = rig;
      const { cyberwareMounts: _previous, ...rest } = body;
      npc.body = { ...rest, ...loadout };
      const swapped = [...removedModelIds].map((id) => catalog.get(id)?.name ?? id).join("、");
      const verb = command.action === "install" ? "装上了" : "拆掉了";
      for (const [device, state] of Object.entries(npc.behaviorChips ?? {})) {
        if (!npc.body?.cyberware.includes(device) && state.mode !== "off") {
          state.mode = "off";
          state.protocol = null;
          state.since = now;
          if (state.lastControl && state.lastControl.to === null) state.lastControl.to = now;
        }
      }
      const swapNote = swapped ? `，换下了 ${swapped}` : "";
      return {
        ok: true,
        signals: ["npc.chromeChanged"],
        notes: npc.met ? [`${npc.name} ${verb} ${def.name}${swapNote}`] : [],
      };
    }
    case "npcHumanity": {
      const { v } = settle(npc, data, now);
      const i = v.symptoms.findIndex((s) => s.id === command.symptomId);
      if (command.action === "recover") {
        if (i < 0) return { ok: false, reason: `没有症状 ${command.symptomId}` };
        v.symptoms.splice(i, 1);
      } else {
        if (!command.stage || !command.symptom) return { ok: false, reason: "需要实际症状与阶段" };
        const entry = {
          id: command.symptomId,
          stage: command.stage,
          description: command.symptom,
          cause: command.reason,
          at: now,
        };
        if (i < 0) v.symptoms.push(entry);
        else v.symptoms[i] = entry;
      }
      return { ok: true };
    }
    case "npcScan": {
      const { body, v } = settle(npc, data, now);
      const effectiveData = withNpcBodyDefs(data, body);
      const catalog = cyberwareCatalog(effectiveData);
      const rig = ensureNpcBodyRig(npc, effectiveData);
      const rigSummary = summarizeNpcRig(rig, catalog);
      const alreadyScanned = v.scannedAt !== null;
      const tactical = scanTacticalProfile({ ...npc, rig }, effectiveData, now);
      v.scannedAt = now;
      v.scannedSnapshot = {
        cyberware: projectNpcCyberwareFromRig(rig),
        gear: [...body.gear],
        humanityStage: STAGE_LABELS[neuralStage(v)],
        threat: tactical.threat,
        threatLabel: tactical.threatLabel,
        netStatus: tactical.netStatus,
        netLabel: tactical.netLabel,
        tips: [...tactical.tips],
        rigSummary,
      };
      if (alreadyScanned) {
        return {
          ok: true,
          notes: [`重新用义眼扫描了 ${npc.name}，已刷新其最新义体与威胁快照`],
        };
      }
      return {
        ok: true,
        notes: [
          `用义眼扫描了 ${npc.name}：威胁「${tactical.threatLabel}」；${tactical.netLabel}${tactical.summaryBits.length > 0 ? `；${tactical.summaryBits.join("；")}` : ""}`,
        ],
      };
    }
  }
}

export interface GearDetail extends ItemArtView {
  readonly id: string;
  readonly baseId?: string;
  readonly name: string;
  readonly kind: ItemKind;
  readonly subLabel: string;
  readonly clothingSlot?: ClothingSlot;
  readonly rarity: Rarity | null;
  readonly rarityLabel: string | null;
  readonly iconic: boolean;
  readonly ability: string | null;
  readonly effectTags: readonly string[];
}

const CLOTHING_SLOT_ORDER: Readonly<Record<ClothingSlot, number>> = {
  head: 0,
  face: 1,
  outer: 2,
  inner: 3,
  legs: 4,
  feet: 5,
};

function gearSubLabel(def: ItemDef | undefined): string {
  if (!def) return "未登记物品";
  if (def.kind === "weapon") {
    return [
      def.weaponType ? WEAPON_TYPE_LABELS[def.weaponType] : null,
      def.category ? WEAPON_CATEGORY_LABELS[def.category] : null,
    ]
      .filter(Boolean)
      .join("");
  }
  if (def.kind === "clothing" && def.clothingSlot) return CLOTHING_SLOT_LABELS[def.clothingSlot];
  if (def.kind === "mod" && def.modSlot) return `改装 · ${MOD_SLOT_LABELS[def.modSlot]}`;
  if (def.braindanceDevice?.playback) {
    return (def.braindanceDevice.analysis.length ?? 0) > 0 ? "超梦编辑头环" : "超梦花环";
  }
  if (def.chipDevice) return def.chipDevice === "reader-writer" ? "隔离读写器" : "芯片阅读器";
  if (def.chipContentId || def.chipStorage) return def.chipContentId ? "神经芯片" : "空白芯片";
  return ITEM_KIND_LABELS[def.kind];
}

function gearDetails(ids: readonly string[], data: Data): GearDetail[] {
  if (ids.length === 0) return [];
  const items = itemCatalog(data);
  return ids.map((id) => {
    const def = items.get(id);
    const ws =
      worldObjectWeaponState(data, id) ?? (def ? defaultInstanceStateFromDef(def) : undefined);
    const baseDef = def ?? (ws ? items.get(ws.baseId) : undefined);
    const baseName = baseDef?.name ?? id;
    const name = ws ? formatWeaponWithMods(baseName, ws, items) : baseName;
    const rarity =
      baseDef && (baseDef.rarity || baseDef.kind === "weapon") ? rarityOf(baseDef) : null;
    return {
      id,
      ...(ws && ws.baseId !== id ? { baseId: ws.baseId } : {}),
      name,
      kind: baseDef?.kind ?? "misc",
      ...itemArtView(baseDef),
      subLabel: gearSubLabel(baseDef),
      ...(baseDef?.kind === "clothing" && baseDef.clothingSlot
        ? { clothingSlot: baseDef.clothingSlot }
        : {}),
      rarity,
      rarityLabel: baseDef?.iconic ? "不朽" : rarity ? RARITY_LABELS[rarity] : null,
      iconic: Boolean(baseDef?.iconic),
      ability: baseDef?.ability ?? null,
      effectTags: baseDef ? itemEffectTags(baseDef) : [],
    };
  });
}

function npcGearEffects(ids: readonly string[], data: Data) {
  const items = itemCatalog(data);
  const clothing: Partial<Record<ClothingSlot, string>> = {};
  const backpack: Record<string, number> = {};
  for (const id of ids) {
    const def = items.get(id);
    if (def?.kind === "clothing" && def.clothingSlot && !clothing[def.clothingSlot]) {
      clothing[def.clothingSlot] = id;
    } else {
      backpack[id] = (backpack[id] ?? 0) + 1;
    }
  }
  return summarizeGearEffects({ clothing, backpack, objects: {} }, items);
}

function armorSummaryFromProtection(
  protection: Readonly<
    Partial<Record<"head" | "torso" | "limbs", "light" | "ballistic" | "heavy">>
  >,
): string[] {
  const result: string[] = [];
  for (const part of ["head", "torso", "limbs"] as const) {
    const level = protection[part];
    if (level) result.push(`${PROTECTION_COVERAGE_LABELS[part]}${PROTECTION_LEVEL_LABELS[level]}`);
  }
  return result;
}

/** 一件义体的稳定标识、名字、部位、效果说明与 BodyRig 工况字段 */
export interface ChromeDetail {
  readonly id: string;
  readonly name: string;
  readonly slot: string;
  readonly slotId?: CyberwareDef["slot"] | undefined;
  readonly ability: string;
  readonly netTag?: "deck" | "selfIce";
  readonly art?: string | undefined;
  readonly customImage?: string | undefined;
  readonly archetypeId?: string | undefined;
  readonly grade?: CyberwareDef["grade"] | undefined;
  readonly gradeLabel?: string | undefined;
  readonly statuses?: string[] | undefined;
  readonly online?: boolean | undefined;
  readonly integrity?: "intact" | "degraded" | "disabled" | "destroyed" | undefined;
  readonly integrityLabel?: string | undefined;
  readonly nodes?: readonly string[] | undefined;
}

/**
 * 义体不再只是一串名字（用户 2026-11-02："npc的义体是不是太简单了，只有一个文字描述"）：
 * 叙事模型和扫描面板都拿到部位、效果说明与 BodyRig 挂点/工况信息
 */
export function chromeDetails(ids: readonly string[], data: Data, rig?: BodyRig): ChromeDetail[] {
  if (ids.length === 0) return [];
  const catalog = cyberwareCatalog(data);
  return ids.map((id) => {
    const def = catalog.get(id);
    if (!def) return { id, name: id, slot: "", ability: "" };
    const netTag = def.defenses?.includes("ice")
      ? ("selfIce" as const)
      : def.slot === "os" && def.deckTraits !== undefined
        ? ("deck" as const)
        : undefined;
    const archId = resolveArchetypeId(def);
    const grade = resolveCyberwareGrade(def);
    const rigItems = rig ? Object.values(rig.items).filter((item) => item.modelId === id) : [];
    const statuses = rig
      ? rigItems.map((item) => ({
          node: rig.nodes[item.nodeId]?.label ?? item.nodeId,
          ...itemAvailability(rig, item),
        }))
      : [];
    const anyOnline = statuses.length ? statuses.some((status) => status.usable) : undefined;
    const worstIntegrity =
      rigItems.length > 0
        ? rigItems.some((i) => i.integrity === "destroyed")
          ? "destroyed"
          : rigItems.some((i) => i.integrity === "disabled")
            ? "disabled"
            : rigItems.some((i) => i.integrity === "degraded")
              ? "degraded"
              : "intact"
        : undefined;
    return {
      id,
      name: def.name,
      slot: SLOT_LABELS[def.slot],
      slotId: def.slot,
      ability: def.ability,
      ...(netTag ? { netTag } : {}),
      ...(def.art ? { art: def.art } : {}),
      ...(def.customImage ? { customImage: def.customImage } : {}),
      archetypeId: archId,
      grade,
      gradeLabel: CYBERWARE_GRADE_LABELS[grade],
      statuses: statuses.map(
        (status) => `${status.node}·${status.label}${status.reason ? `（${status.reason}）` : ""}`,
      ),
      ...(anyOnline !== undefined ? { online: anyOnline } : {}),
      ...(worstIntegrity !== undefined
        ? { integrity: worstIntegrity, integrityLabel: INTEGRITY_STATE_LABELS[worstIntegrity] }
        : {}),
      ...(rigItems.length > 0
        ? { nodes: rigItems.map((i) => rig?.nodes[i.nodeId]?.label ?? i.nodeId) }
        : {}),
    };
  });
}

function chromeText(list: readonly ChromeDetail[], stage?: "narrate" | "extract"): string {
  if (list.length === 0) return "没有";
  if (stage === "extract") {
    return list.map((c) => `${c.name}[${c.id}]`).join("、");
  }
  return list
    .map((c) => {
      const where = c.statuses?.join("、") || c.slot;
      return c.ability && c.online !== false
        ? `${c.name}（${where}：${c.ability.replace(/。$/, "")}）`
        : `${c.name}（${where}）`;
    })
    .join("、");
}

/** 一条具象伤势的投影结构 */
export interface NpcInjuryView {
  readonly id: string;
  readonly part: BodyPart | null;
  readonly partLabel: string;
  readonly tier: DamageTier;
  readonly tierLabel: string;
  readonly cause: string;
  readonly at: number;
  readonly treated: boolean;
}

function projectInjuries(injuries: readonly NpcInjury[]): NpcInjuryView[] {
  return [...injuries]
    .sort((a, b) => DAMAGE_ORDER[b.tier] - DAMAGE_ORDER[a.tier] || b.at - a.at)
    .map((inj) => ({
      id: inj.id,
      part: inj.part,
      partLabel: inj.part ? BODY_PART_LABELS[inj.part] : "躯干",
      tier: inj.tier,
      tierLabel: NPC_DAMAGE_LABELS[inj.tier],
      cause: inj.cause,
      at: inj.at,
      treated: inj.treated,
    }));
}

function injurySummaryText(injuries: readonly NpcInjuryView[]): string {
  return injuries
    .map((i) => `${i.partLabel}${i.tierLabel}：${i.cause}${i.treated ? "（已处理）" : ""}`)
    .join("；");
}

/** 完整卡上的一行身体：定性伤势与具体创口、衣着/武器/随身物品、义体（按阶段给完整描写/硬条件摘要/ID）、BodyRig 工况、人性阶段 */
export function bodyLine(
  npc: Pick<Npc, "body" | "vitals" | "rig">,
  data: Data,
  now: number,
  stage?: "narrate" | "extract",
): string {
  const body = filledBody(npc.body);
  const effectiveData = withNpcBodyDefs(data, body);
  const v = currentVitals(npc, effectiveData, now);
  const injuries = projectInjuries(v.injuries);
  const woundText =
    injuries.length > 0 ? `${woundLabel(v)}（${injurySummaryText(injuries)}）` : woundLabel(v);
  const details = gearDetails(body.gear, effectiveData);
  const clothing = details
    .filter((item) => item.kind === "clothing")
    .sort(
      (a, b) =>
        (a.clothingSlot ? CLOTHING_SLOT_ORDER[a.clothingSlot] : 9) -
        (b.clothingSlot ? CLOTHING_SLOT_ORDER[b.clothingSlot] : 9),
    );
  const weapons = details.filter((item) => item.kind === "weapon");
  const belongings = details.filter((item) => item.kind !== "clothing" && item.kind !== "weapon");
  const gearEffects = npcGearEffects(body.gear, effectiveData);
  const rig =
    body.cyberware.length > 0 || npc.rig ? ensureNpcBodyRig(npc, effectiveData) : undefined;
  const chrome = chromeDetails(rig ? projectNpcCyberwareFromRig(rig) : [], effectiveData, rig);
  const segments = [`身体状态：${woundText}`];
  if (clothing.length > 0) {
    segments.push(`衣着：${clothing.map((item) => `${item.name}（${item.subLabel}）`).join("、")}`);
  }
  if (gearEffects.badges.length > 0) {
    segments.push(`着装防护与效果：${gearEffects.badges.join("、")}`);
  }
  segments.push(`武装：${weapons.length ? weapons.map((item) => item.name).join("、") : "无"}`);
  if (belongings.length > 0) {
    segments.push(`随身物品：${belongings.map((item) => item.name).join("、")}`);
  }
  segments.push(`义体：${chromeText(chrome, stage)}`);
  if (rig) {
    const summary = summarizeNpcRig(rig, cyberwareCatalog(effectiveData));
    const rigBits: string[] = [];
    if (summary.chassisType !== "human") rigBits.push(summary.chassisLabel);
    if (summary.networkMode === "air_gapped") rigBits.push("物理断网");
    if (summary.usableCount < summary.itemCount)
      rigBits.push(`可用 ${summary.usableCount}/${summary.itemCount}`);
    if (summary.damagedCount > 0) rigBits.push(`战损:${summary.damagedCount}处`);
    if (rigBits.length > 0) segments.push(`躯体工况：${rigBits.join(" · ")}`);
  }
  segments.push(`人性状态：${STAGE_LABELS[neuralStage(v)]}`);
  return segments.join("；");
}

/** 一行人物里带的伤势：没受伤不写 */
export function woundNote(
  npc: Pick<Npc, "body" | "vitals">,
  data: Data,
  now: number,
): string | undefined {
  if (!npc.vitals) return undefined;
  const v = currentVitals(npc, data, now);
  if (v.condition === "up" && v.injuries.length === 0) return undefined;
  const injuries = projectInjuries(v.injuries);
  const head = injuries[0];
  if (head) {
    return `${woundLabel(v)}（${head.partLabel}${head.tierLabel}：${head.cause}${injuries.length > 1 ? ` 等 ${injuries.length} 处` : ""}）`;
  }
  return woundLabel(v);
}

export type ScanNetStatus = "unchromed" | "open" | "selfIce" | "netrunner";

export interface ScanTacticalProfile {
  readonly threat: "low" | "even" | "high";
  readonly threatLabel: string;
  readonly netStatus: ScanNetStatus;
  readonly netLabel: string;
  readonly summaryBits: readonly string[];
  readonly tips: readonly string[];
}

/** 基于 NPC 真实义体、BodyRig 工况、随身武装与伤势，生成可供义眼扫描展示与战术判断的定性情报（零骰、无虚拟数值） */
export function scanTacticalProfile(
  npc: Pick<Npc, "body" | "vitals" | "rig">,
  data: Data,
  now: number,
): ScanTacticalProfile {
  const body = filledBody(npc.body);
  const effectiveData = withNpcBodyDefs(data, body);
  const v = currentVitals(npc, effectiveData, now);
  const catalog = cyberwareCatalog(effectiveData);
  const rig = ensureNpcBodyRig(npc, effectiveData);
  const rigSummary = summarizeNpcRig(rig, catalog);
  const installed = projectNpcCyberwareFromRig(rig);
  const chromeDefs = installed
    .filter((id) =>
      Object.values(rig.items).some((i) => i.modelId === id && isItemEffective(rig, i)),
    )
    .map((id) => catalog.get(id))
    .filter((d): d is NonNullable<typeof d> => d !== undefined);
  const chrome = chromeDetails(installed, effectiveData, rig);
  const details = gearDetails(body.gear, effectiveData);
  const gearEffects = npcGearEffects(body.gear, effectiveData);
  const weapons = details.filter((item) => item.kind === "weapon");
  const injuries = projectInjuries(v.injuries);

  const hasDeck = chrome.some((c) => c.netTag === "deck");
  const hasSelfIce = chrome.some((c) => c.netTag === "selfIce");
  const hasArmor = chromeDefs.some((d) => d.armor);
  const hasHeavyGearArmor =
    gearEffects.protection.torso === "heavy" || gearEffects.protection.head === "heavy";
  const hasBallisticGearArmor =
    gearEffects.protection.torso === "ballistic" || gearEffects.protection.head === "ballistic";
  const hasAccel = chromeDefs.some((d) => d.accelerator || d.activeDrive === "sandevistan");
  const armWeapon = chromeDefs.find((d) => {
    const arch = resolveArchetypeId(d);
    return arch === "cyberarm_heavy" || arch === "forearm_weapon_module";
  });
  const hasArmWeapon = Boolean(armWeapon);
  const hasBehaviorChip = chromeDefs.some((d) => d.behaviorChip);
  const isHeavyFbc = rig.chassisType === "fbc_heavy" || rig.chassisType === "fbc_industrial";
  const highGradeChrome = chromeDefs.filter(
    (d) => d.iconic || d.rarity === "legendary" || d.rarity === "epic" || d.grade === "military",
  );
  const hasHeavyWeapon = weapons.some(
    (w) =>
      w.subLabel.includes("步枪") ||
      w.subLabel.includes("霰弹") ||
      w.subLabel.includes("狙击") ||
      w.subLabel.includes("机枪") ||
      w.iconic,
  );

  // 1. 骇入链路判断
  let netStatus: ScanNetStatus;
  let netLabel: string;
  if (chrome.length === 0) {
    netStatus = "unchromed";
    netLabel = "无植入体（无线快速破解不可锁定）";
  } else if (rig.networkMode === "air_gapped") {
    netStatus = "selfIce";
    netLabel = "物理断网（air_gapped，免疫远程黑入，需物理压制）";
  } else if (hasDeck) {
    netStatus = "netrunner";
    netLabel = hasSelfIce
      ? "敌方网络黑客（含接入仓与自我 ICE，强骇易遭反制）"
      : "敌方网络黑客（装有接入仓，小心远程反骇）";
  } else if (hasSelfIce) {
    netStatus = "selfIce";
    netLabel = "已装自我 ICE（常规无线快速破解易被首轮拦截）";
  } else {
    netStatus = "open";
    netLabel = "无自我 ICE（可直接无线快速破解其义体）";
  }

  // 2. 威胁定级
  let threat: "low" | "even" | "high" = "low";
  let threatLabel = "常规目标";
  if (
    v.condition === "dying" ||
    v.condition === "dead" ||
    injuries.some((i) => i.tier === "lethal")
  ) {
    threat = "low";
    threatLabel = "重创失能";
  } else if (
    isHeavyFbc ||
    hasAccel ||
    highGradeChrome.length >= 2 ||
    ((hasArmor || hasHeavyGearArmor) && (hasArmWeapon || hasHeavyWeapon || hasDeck)) ||
    chrome.length >= 5
  ) {
    threat = "high";
    threatLabel = "高危改装";
  } else if (
    chrome.length >= 2 ||
    hasArmor ||
    hasHeavyGearArmor ||
    hasBallisticGearArmor ||
    hasDeck ||
    hasArmWeapon ||
    hasHeavyWeapon ||
    weapons.length >= 1
  ) {
    threat = "even";
    threatLabel = "持械实战";
  }

  // 3. 简洁摘要 & 实战战术提示
  const summaryBits: string[] = [];
  const tips: string[] = [];

  if (chrome.length === 0) {
    summaryBits.push("未检出义体");
    tips.push("纯肉体目标：无法无线快速破解，近身压制与常规枪械均无义体护甲阻拦");
  } else {
    const names = chrome.slice(0, 3).map((c) => c.name);
    summaryBits.push(
      `检出 ${chrome.length} 件义体（${names.join("、")}${chrome.length > 3 ? "等" : ""}）`,
    );
  }
  if (isHeavyFbc) {
    tips.push(`${rigSummary.chassisLabel}：全金属重装机架，常规轻武器正面极难击穿`);
  }
  if (rig.networkMode === "air_gapped") {
    tips.push("目标已物理断网：无线快速破解无效，但对方也失去智能武器网络联动");
  }
  if (rigSummary.damagedCount > 0) {
    summaryBits.push(`${rigSummary.damagedCount} 处义体战损`);
  }
  if (rigSummary.usableCount < rigSummary.itemCount)
    summaryBits.push(`${rigSummary.itemCount - rigSummary.usableCount} 件义体不可用`);

  if (hasAccel) {
    const accelName = chromeDefs.find((d) => d.accelerator)?.name ?? "神经加速义体";
    tips.push(`装有${accelName}：正面先手爆发极高，建议抢攻、伏击或先用义体过热/干扰压制`);
  }
  if (hasArmor) {
    const armorName = chromeDefs.find((d) => d.armor)?.name ?? "护甲义体";
    tips.push(
      `带${armorName}：常规轻口径手枪正面难破防，优先用技术武器、大口径、近战或瞄准无甲弱点`,
    );
  }
  const wornArmorParts = (["head", "torso", "limbs"] as const).flatMap((part) => {
    const level = gearEffects.protection[part];
    return level === "heavy" || level === "ballistic"
      ? [`${PROTECTION_COVERAGE_LABELS[part]}${PROTECTION_LEVEL_LABELS[level]}`]
      : [];
  });
  if (wornArmorParts.length > 0) {
    summaryBits.push(`穿戴护甲：${wornArmorParts.join("、")}`);
    tips.push(
      hasHeavyGearArmor
        ? `身穿重型护甲（${wornArmorParts.join("、")}）：普通枪弹正面难击穿，优先用穿甲/技术武器、大口径或瞄准无甲缝隙`
        : `穿有防弹护具（${wornArmorParts.join("、")}）：正面抗弹较强，建议点射未防护部位或用破甲火力压制`,
    );
  }
  if (hasArmWeapon) {
    const armName = armWeapon?.name ?? "内置手臂武装";
    tips.push(`隐蔽武装${armName}：哪怕空手也有贴身致命输出，别放松近距戒备`);
  }
  if (hasDeck) {
    tips.push("持有网络接入仓：交火或僵持时可能远程过热/锁死你的义体，优先断视线或先手解决");
  } else if (netStatus === "open") {
    tips.push("义体无自我 ICE 防护：若有接入仓可直接无线锁义眼、卡武器或烧毁硬件");
  } else if (netStatus === "selfIce") {
    tips.push("带自我 ICE：初次无线骇入会被拦截，需靠高阶接入仓强破或改走物理压制");
  }
  if (hasBehaviorChip) {
    tips.push("植入了行为芯片：可能处于托管/改装协议状态，也易受敌方黑客远程干扰");
  }
  if (weapons.length > 0) {
    summaryBits.push(`随身武装：${weapons.map((w) => w.name).join("、")}`);
  }
  const untreated = injuries.filter((i) => !i.treated);
  if (untreated.length > 0) {
    const head = untreated[0];
    if (head) {
      summaryBits.push(`${head.partLabel}${head.tierLabel}未愈`);
      tips.push(
        `可趁伤势发难：${head.partLabel}${head.tierLabel}（${head.cause}）会影响其闪避与发力`,
      );
    }
  }
  const stage = neuralStage(v);
  if (stage === "unstable" || stage === "edge" || stage === "crisis") {
    tips.push(
      `神经稳态偏低（${STAGE_LABELS[stage]}）：情绪与判断易受刺激波动，交涉或施压时可针对施压`,
    );
  }

  return {
    threat,
    threatLabel,
    netStatus,
    netLabel,
    summaryBits,
    tips: tips.slice(0, 4),
  };
}

/** 玩家视图里的身体：见过的人看伤势（含具体创口）、装备；扫描过的看实际义体配置、战术评估与精神/人性稳定度，不展示游戏数值 */
export interface NpcBodyView {
  readonly wound: string;
  readonly injuries: readonly NpcInjuryView[];
  readonly gear: readonly GearDetail[];
  readonly armorSummary: readonly string[];
  readonly gearBadges: readonly string[];
  readonly scan: {
    readonly chrome: readonly ChromeDetail[];
    readonly humanityStage: string;
    readonly threat: "low" | "even" | "high";
    readonly threatLabel: string;
    readonly netStatus: ScanNetStatus;
    readonly netLabel: string;
    readonly tips: readonly string[];
    readonly rigSummary: NpcRigSummary | null;
    readonly at: number;
  } | null;
}

export function bodyView(
  npc: Pick<Npc, "body" | "vitals" | "rig"> & Partial<Pick<Npc, "alive">>,
  data: Data,
  now: number,
): NpcBodyView {
  const body = filledBody(npc.body);
  const effectiveData = withNpcBodyDefs(data, body);
  const v = currentVitals(npc, effectiveData, now);
  const gearEffects = npcGearEffects(body.gear, effectiveData);
  const view: NpcBodyView = {
    wound: woundLabel(v),
    injuries: projectInjuries(v.injuries),
    gear: gearDetails(body.gear, effectiveData),
    armorSummary: armorSummaryFromProtection(gearEffects.protection),
    gearBadges: gearEffects.badges,
    scan: null,
  };
  if (v.scannedAt === null) return view;
  const catalog = cyberwareCatalog(effectiveData);
  const rig = ensureNpcBodyRig(npc, effectiveData);
  const snap = v.scannedSnapshot;
  if (snap) {
    return {
      ...view,
      scan: {
        chrome: chromeDetails(snap.cyberware, effectiveData, rig),
        humanityStage: snap.humanityStage,
        threat: snap.threat,
        threatLabel: snap.threatLabel,
        netStatus: snap.netStatus,
        netLabel: snap.netLabel,
        tips: snap.tips,
        rigSummary: snap.rigSummary ?? summarizeNpcRig(rig, catalog),
        at: v.scannedAt,
      },
    };
  }
  const tactical = scanTacticalProfile({ ...npc, rig }, effectiveData, now);
  return {
    ...view,
    scan: {
      chrome: chromeDetails(projectNpcCyberwareFromRig(rig), effectiveData, rig),
      humanityStage: STAGE_LABELS[neuralStage(v)],
      threat: tactical.threat,
      threatLabel: tactical.threatLabel,
      netStatus: tactical.netStatus,
      netLabel: tactical.netLabel,
      tips: tactical.tips,
      rigSummary: summarizeNpcRig(rig, catalog),
      at: v.scannedAt,
    },
  };
}
