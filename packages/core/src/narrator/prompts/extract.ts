import { stateOf } from "../../domains";
import { projectState } from "../../game";
import type { LogRecord } from "../../kernel/turnlog";
import type { WorldState } from "../../kernel/world";
import { NpcStateSchema } from "../../systems/npc/schema";
import { extractWireContract } from "../block";
import { COMMAND_DOC_LEGEND, commandDoc } from "../doc";
import { routeExtractDomains } from "../pipeline/router";
import { extractSpeech } from "../speech";
import { turnContext } from "../turn-context";
import { extractArtGuides } from "./art-guides";
import { auxiliaryContext } from "./auxiliary-context";
import { extractCatalogData } from "./catalogs";
import {
  formatInput,
  type NarratorPlan,
  type NarratorPrompt,
  type PromptExtras,
  stageModules,
  staticBaseData,
} from "./context";
import { BOOKKEEPING_BASE, systemMessage, userMessage } from "./layers";
import { npcEquipmentReference } from "./npc-equipment";
import { extractDistrictResourcesSection, extractStaticWorldCatalog } from "./world-catalog";

export const EXTRACT_TEMPERATURE = 0;

export const EXTRACT_STAGE = `【按定稿同步状态】
以结算前快照为起点，只记录定稿正文中已经发生的结果。成败、实付价格、交付、身体和关系变化均以正文为准。目录和路线只供定位，禁止重新定价、模拟后果或补演。已结算的界面操作已含在快照中，只记之后发生的变化。玩家明确的否定、消费上限或选择与实际结果直接冲突时，列入 unresolved(hard_conflict) 并附原句。
- 只返回一个 JSON 对象，按变化域分桶（world、cash、people、body、items、combat、society、netspace、facts、unresolved）与回合元信息（sceneMemory、sceneEnd、summary、choices、clutch、pin、dropped）。若附有【正文作者本轮事实交接单】，优先按其快速核对硬变化（时间/地点/金钱/人员进出/物品伤势），但人物外貌、穿着、声线、台词样本、诉求底线与逐字证据仍须完整读取【本轮定稿正文】补全。无变化的域直接省略（接口要求提供时填 null），明确清空列表才写 []。evidence 为正文片段数组；时间以游戏分钟为单位，短暂停顿可不推进时间。
- 本轮短名（localId、idTag 及 cash.deltas[].id）只用小写英文字母、数字和连字符，以字母或数字开头。引用本轮新增实体时写 new:短名，已有实体沿用快照或系统层目录中的原始 id（严禁给【内置人物名录】/【全量物品目录】/【义体目录】/【夜之城基础目录】里已有的实体重造新 id；命中街坊卡时填 existingCard）。
- 现金与实物分别登记：现金记在 cash（实付在 deltas 写负数 delta，明确写出余额时只填 balance，计入自由服务、路费和委托实收；金额与余额矛盾时列入 hard_conflict）。随身总件数记在 items.holdings（含穿戴和快捷栏，常规物品直接用【物品目录】id），独立/剧情特殊物品才用 items.newItems（并填实 kind、ability、art 与 origin），装备变动记 items.equipment 最终态。
- 逐人核对本轮当面出场（含无台词到场与互动）：已有卡在 people.presence 写 met=true（熟人重逢也要刷新，并顺手更新实质性的 relation、wearing、doing）；新建人物先核对【内置人物名录】确认确为新角色再写 people.creates（met=true）；转场/离场写明 location 并区分 lastKnownLocation。仅电话、消息、录像、回忆和他人提及时省略 met。新建当面出场或推动剧情的人物须立丰满：据定稿正文填实 pronoun、role、faction（对照【夜之城基础目录】势力表，无势力填 none）、look（2–3 个体貌特征）、outfit（当前衣着）、voice 与 samples（1–3 句口吻/原话）、want/limit（具体诉求与底线）、portraitId（成年真人对照【NPC 可用肖像目录】选）以及 gear/cyberware（**常规装备与义体必须优先填系统层目录中的真实 id**，磨损/旧化/颜色等外观描写留 look/outfit 不自建；基于官方型号的独特魔改按「基础id|定制名（特性）」写；仅目录确无对应型号的独有物/特种民用义体才按「简短名称（特性）」自建）；已有卡若标有「待补全」且本轮已照面或展现细节，须用 people.profiles 一次补全定型。本轮得知某人已死在 people.records.known 条目加 death=true；义眼扫描在 people.presence 写 scanned=true；人情/欠款/仇怨记 people.records 的 ledgerAdd / ledgerSettle（entry 为快照 1 起序号）；行为芯片写 people.records.behavior 数组；装备/义体清单变动记 people.profiles；人物间新关系记 people.ties（正文已向玩家揭露的方向务必把 aPlayerKnown/bPlayerKnown 设为 true 并摘录原句 evidence）。
- 伤势、神经症状、赛博精神病（body.psychosis：发作/断片/压制剂/失控）与休整用药（body.rest）记在 body（newInjuries 务必填齐 tier、part、cause；injuries/removeInjuries、newSymptoms/removeSymptoms 属 NPC 或多人同名编号时填 owner 消歧）。冲突起止与场上敌人记在 combat（newFoes 补齐 npc 关联、archetype、tier、state）。委托、来信/实发回复、势力态度与入帮/违纪（society.factions）、通缉与悬赏（society.heat）、创伤、载具/行程、闪回（society.character.flashback）、拳赛/赛车（society.sidegigs）、NCPD 警情（society.ncpd）、个人心事（society.arcs）、宿敌（society.nemeses）、住处购租缴租（society.homes）记在 society。电子战骇入/潜网/热负荷（netspace.hacking）、芯片阅读与查毒破译插拔（netspace.shards）、超梦播放与三层扫描线索（netspace.braindance）记在 netspace。新地点记 world.newPlaces，场地警戒/增援倒计时/瘫痪硬件记 world.siteAlerts，明确抵达才改 world.location。
- facts 按 creates / updates / resolves 登记长期事实、承诺、计划、疑问或带来源的说法（只询价用 kind=report），依据写在 value.evidence（含 source 和 quote）。人物说法、提议和未发生打算不能当事实。提交前核对所有已发生的收支、物品去向、身体变化和最终地点。
- sceneMemory.text 简要更新本场经过；收场才设 sceneEnd=true 并附 summary；choices 给出 2–4 个玩家下一步可选方向（结束时留空；source 仅角色专属特质或已装义体触发时写「类别：名称」，普通选项省略/置 null）；高风险关键时刻或需置顶的重大伏笔才设 clutch / pin，其余省略。`;

export const EXTRACT_FORMAT = `${COMMAND_DOC_LEGEND}\n${commandDoc("ExtractDoc", extractWireContract.schema, true)}`;
export function extractRules(staticCatalog?: string): string {
  return systemMessage("extract", [
    BOOKKEEPING_BASE,
    EXTRACT_STAGE,
    ...(staticCatalog ? [staticCatalog] : []),
    EXTRACT_FORMAT,
  ]);
}

/** ④ 抽取：辅助模型读局面、玩家输入和定稿的正文，只输出 JSON */
export function buildExtractPrompt(
  world: WorldState,
  records: readonly LogRecord[],
  plan: NarratorPlan,
  extras: PromptExtras,
  narrative: string,
  routeHints: {
    readonly newNpcLikely?: boolean;
    readonly speech?: ReturnType<typeof extractSpeech>;
    readonly ledger?: string | undefined;
  } = {},
): NarratorPrompt & { readonly contract: typeof extractWireContract } {
  const context = extras.context ?? turnContext(world, records, plan.input);
  const speech =
    routeHints.speech ?? extractSpeech(narrative, NpcStateSchema.parse(stateOf(world, "npc")).npcs);
  narrative = speech.narrative;
  const ledger = routeHints.ledger?.trim() || undefined;
  const lookupText = ledger
    ? `${plan.input.text}\n${ledger}\n${narrative}`
    : `${plan.input.text}\n${narrative}`;
  const view = projectState(world, context.promptRecords, extras.data);
  const data = extractCatalogData(world, extras.data ?? {});
  const route = routeExtractDomains(
    world,
    plan.input,
    stageModules(world, plan.input, extras, narrative),
    ledger ? `${ledger}\n${narrative}` : narrative,
    { data, newNpcLikely: speech.newSpeaker || Boolean(routeHints.newNpcLikely) },
  );
  const modules = route.modules;
  // 路由只决定补充哪些只读材料，所有回合使用同一个可写协议。
  const scene = auxiliaryContext(
    world,
    records,
    view,
    plan,
    { ...extras, context },
    lookupText,
    true,
    new Set(modules.map((m) => m.id)),
    speech.speakers,
  );
  const includeNpcGearGuide = route.includeNpcCreate || route.includeNpcProfile;
  const staticCatalog = extras.compactCatalogs
    ? undefined
    : extractStaticWorldCatalog(staticBaseData(extras.data));
  const districtResources = extractDistrictResourcesSection(
    world,
    extras.data,
    includeNpcGearGuide,
  );
  const compactNpcHint =
    extras.compactCatalogs && includeNpcGearGuide
      ? npcEquipmentReference(world, extras.data, true)
      : undefined;
  const artGuides = extractArtGuides(
    ledger ? `${ledger}\n${narrative}` : narrative,
    route.includeCatalogLookup,
    includeNpcGearGuide,
    extras.compactCatalogs,
  );
  const content = userMessage({
    scene: districtResources ? [...scene, districtResources] : scene,
    input: `【玩家输入】\n${formatInput(plan.input)}`,
    after: [
      compactNpcHint,
      ...artGuides,
      extras.decided?.length ? `【本轮操作与条件】\n${extras.decided.join("\n")}` : undefined,
      speech.attribution,
      ledger
        ? `【正文作者本轮事实交接单（优先据此查表映射，再以定稿正文核对逐字证据与遗漏）】\n${ledger}`
        : undefined,
      `【本轮定稿正文】\n${narrative}`,
    ],
    reminder: context.flashback
      ? "本轮为闪回，现实状态冻结。"
      : "只提交定稿正文相对于快照的实际变化。",
  });
  const system = systemMessage("extract", [
    BOOKKEEPING_BASE,
    EXTRACT_STAGE,
    ...(staticCatalog ? [staticCatalog] : []),
  ]);
  return {
    contract: extractWireContract,
    rules: system.length,
    messages: [
      { role: "system", content: system, schemaFallbackContent: extractRules(staticCatalog) },
      { role: "user", content },
    ],
    modules: modules.map((m) => m.id),
  };
}
