import { stateOf } from "../../domains";
import { projectNarrativeState } from "../../game";
import type { LogRecord } from "../../kernel/turnlog";
import type { WorldState } from "../../kernel/world";
import { NpcCardSchema, NpcStateSchema, npcNamesOf } from "../../systems/npc";
import { COMMAND_DOC_LEGEND, commandDoc } from "../doc";
import { foldEntityAlias } from "../entity-aliases";
import { type ExtractDomain, type ExtractSelection, scopedExtractWire } from "../extract-wire";
import { routeExtractDomains } from "../pipeline/router";
import { extractSpeech } from "../speech";
import { turnContext } from "../turn-context";
import { extractArtGuides } from "./art-guides";
import { auxiliaryContext } from "./auxiliary-context";
import { equipmentMentionGuide, extractCatalogData } from "./catalogs";
import {
  formatInput,
  type NarratorPlan,
  type NarratorPrompt,
  type PromptExtras,
  stageModules,
  staticBaseData,
} from "./context";
import { extractReferenceCatalog } from "./extract-catalog";
import { selectExtractFields } from "./extract-fields";
import { BOOKKEEPING_BASE, systemMessage, userMessage } from "./layers";
import { npcEquipmentReference } from "./npc-equipment";
import { extractDistrictResourcesSection } from "./world-catalog";

export const EXTRACT_TEMPERATURE = 0;

function stageRules(fields: ExtractSelection, lookup = false, ledger = false): string {
  return [
    `【按定稿同步状态】
以结算前快照为起点，只记录本轮定稿正文中已发生的结果。目录和路线只供定位，不重新定价、模拟后果或补演。已执行的界面操作已含在快照中，不重复记账。交接单只供查漏；逐项核对正文中的收支、物品、伤亡、时间地点、人员进出和承诺。每项变化附定稿逐字 evidence，不把交接单、意图、猜测或否定当作凭据。
只返回一个按域分桶的 JSON 对象。顶层 itemFlows 必填；其他无变化的字段省略（接口要求时填 null），明确清空列表才写 []。已发生但协议没有对应字段时逐项在 uncovered 报告域与原句，不能漏掉或改记模糊事实。域名：world 时地/期限/警戒，cash 现金，people 人物/关系，body 身体/义体，items 资产/拆件，combat 战斗，society 委托/消息/势力/通缉/创伤/行程/闪回/赛事/警情/心事/宿敌/住处，netspace 骇入/芯片/超梦，facts 长期事实。对象不明填 unresolved(missing_context) 并附称呼、原句与可确定的 targetKind、targetId；与玩家明确否定、消费上限或选择直接冲突填 hard_conflict。
本轮短名只用小写英文字母、数字和连字符，以字母或数字开头。新实体引用写 new:短名，已有实体沿用原 id；候选不全不代表不存在。共享索引仅供核名，不证明在场、持有、安装或成交。计划外物品与义体也要按持有人、型号和别名核对；唯一匹配复用原 id，同件只记一次。无法消歧用 unresolved(missing_context)，不造型号。时间只在 world.timeDelta 记本轮实际经过的总分钟数，短暂停顿可不推进；结束时刻由系统计算，明确抵达才改地点。`,
    "- 逐句判断主体、时态、否定和因果，区分现实与台词、传闻、回忆、比喻、模拟/游戏内事件。地点只写玩家实际停留的终点，不写途经地、方位参照物、目的地或他人的位置。",
    ledger &&
      `- ledgerReview ${lookup ? "按本次复核范围核对" : "逐个核对交接单编号"}。按同一主体和事件关联实际账目。未指定只读原账编号时，人物、物品等用 targetId 定位已有凭据的记录；现金、时钟等全局状态或无法唯一定位时 quote 直接复制该笔 evidence。没有写入则只列 skip 并说明原因，不为迎合交接单虚构变化。`,
    lookup
      ? "- 下列规则仅适用于本次指定的补查或复核项。已记账时只关联原记录，不重复提交变化。itemFlows 只列本次补交或复核的实物，无则 []。"
      : "- 通读旁白，itemFlows 只列玩家实物净增减，与 items 逐项对照并引用同一转手原句，无则 []。神态、比喻、收放已有物品不算转手；换装、消耗、改装等专用操作不重复列入。",
    fields.world === true &&
      "- 新地点写 world.newPlaces，场地警戒、增援倒计时与瘫痪硬件写 siteAlerts。",
    (fields.items || fields.society) &&
      "- 数量、剩余用量、累计到账、欠费等同一项只填一种口径。只知道增减填 Delta，明确最终总数才填终值，不把本次增减当成总数。",
    (fields.items || fields.combat) &&
      "- 缴获或拾取战利品：items.holdings 写原物品 id 和取得量，itemFlows.lootFrom 必须填 groundLoot.from 或倒地对手 id（新对手用 new:短名），由程序核销来源；同地有同款掉落但另从非商店渠道取得填 other。既有物品收放只写 placements，程序自动配平随身数；买入后立即消耗，仍需核对取得量并另填 consumptions。",
    fields.cash &&
      "- 只记真实资金转移，不把量词、用时、机会、报价或承诺当钱。cash.deltas 一句多笔也逐笔分开，引用各自金额的旁白，同句分笔各给独立 id。明确余额写 balance 并附 evidence。实物与钱分别核对；登记商店买卖同时填 itemFlows.shop 和 cash.deltas[].link（kind=shop、id 为商店、goods 列商品 id），由系统扣库存，勿再填 shopStock。委托实际到账同时更新 paid，欠款只记真实成立或清偿，诊所手术记录拆装或维修及实付或回收所得（卖旧件标 sellOld，不重复写拆件），均按对应 link 关联；无关收支分开。",
    fields.items &&
      "- items.holdings 记随身总量（含穿戴和快捷栏），常规物品用目录 id；已有独立物件转手只用 itemUpdates.holder；首次取得的独立剧情道具才用 newItems，附含原名的定稿引文；不在此创建装备型号。",
    (fields.items === true || fields.items?.includes("equipment")) &&
      "- 装备变动记 equipment 最终态；治疗品/手雷按次消耗记 supplyUses，饮食/药物/现场急救记 consumptions，改装与枪匠记 weaponMods / gunsmith，不重复另扣 holdings。",
    (fields.items === true || fields.items?.includes("parts")) &&
      "- 义体拆件的持有、状况、新增和移除分别记入 items.parts、newParts 和 removeParts。",
    fields.people &&
      "- 逐人核对当面出场，含无台词到场与重逢。已有卡在 people.presence 写 met=true；仅电话、消息、录像、回忆和他人提及时省略。区分实际位置与 lastKnownLocation。核对关系、穿着、近况和扫描；得知死讯在 records.known 标 death，引用包含人名和实际披露的完整原句，人情与仇怨用 ledgerAdd/ledgerSettle，行为芯片用 behavior。人物间新关系记 ties，标清向玩家揭露的方向并引原句。",
    fields.people === true &&
      "- 新建人物先核对内置名录和已有候选，命中街坊用 existingCard；当面出场或推动剧情者在 people.creates 依据正文补全身份、体貌、衣着、声线、台词样本、诉求、底线、肖像与装备。待补全的旧卡定型或换装用 profiles。常规装备与义体复用真实 id，磨损颜色留在 look/outfit，确有功能改装才写基础id|定制名（改装原文）。未说明的配装不填。",
    fields.people !== true &&
      fields.people?.includes("profiles") &&
      "- 既有人物装备或义体清单变动用 people.profiles，沿用真实型号 id。",
    fields.body &&
      "- 伤势、症状、义体、精神病发作/断片/压制与休整用药记在 body；仅本轮真正的新伤写 tier、part、cause，旧伤不重复建档；核准 owner、部位、侧别。死亡、断肢必须有现实中同一主体不可逆结果的完整旁白；死讯不等于本轮死亡。",
    fields.body &&
      "- 玩家义体战损按 cyberwareLive.instances 核对型号、实例和侧别，逐件写 body.bodyPatches，并引含玩家、部位和损坏结果的完整原句，不重复填 broken 或 brokenChrome。敌人的战损不得记给玩家。",
    fields.combat &&
      "- 冲突起止和敌人状态记在 combat；newFoes 补齐 npc 关联、archetype、tier、state。",
    fields.society &&
      "- society 仅记已发生的社会事件。来信与实际发出的回复、委托与实际付款、行程与实际扣费分别核对。",
    fields.netspace &&
      "- netspace 核对实际骇入、潜网、热负荷、芯片阅读/查毒/破译/插拔与超梦播放和三层扫描线索。",
    fields.facts &&
      "- facts 按 creates / updates / resolves 登记长期事实、承诺、计划、疑问或带来源的说法（只询价用 kind=report）。value.evidence 必须附 source 和 quote。高影响事实及履约引完整结果句，不得截取条件句、传闻或人物说法当事实。",
    !lookup &&
      "- sceneMemory.text 简要更新本场经过；收场才设 sceneEnd=true 并附 summary。choices 给出 2–4 个玩家可选方向（结束留空，专属特质或已装义体触发才填 source）。高风险关键时刻或重大伏笔才设 clutch / pin。",
  ]
    .filter(Boolean)
    .join("\n");
}

// 完整规则保留给静态覆盖检查；在线请求和修复一律使用本次窄协议。
const allFields: ExtractSelection = {
  world: true,
  cash: true,
  people: true,
  body: true,
  items: true,
  combat: true,
  society: true,
  netspace: true,
  facts: true,
};
export const EXTRACT_STAGE = stageRules(allFields);
type ExtractContract = ReturnType<typeof scopedExtractWire>["contract"];
const docs = new WeakMap<ExtractContract, string>();
function formatOf(contract: ExtractContract): string {
  const cached = docs.get(contract);
  if (cached) return cached;
  const format = `${COMMAND_DOC_LEGEND}\n${commandDoc("ExtractDoc", contract.schema, true)}`;
  docs.set(contract, format);
  return format;
}
export const EXTRACT_FORMAT = formatOf(scopedExtractWire(allFields).contract);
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
    readonly reopen?: readonly ExtractDomain[];
    readonly lookup?: string | undefined;
    readonly lookupOnly?: boolean;
    readonly revision?: boolean | "ledger";
  } = {},
): NarratorPrompt &
  ReturnType<typeof scopedExtractWire> & {
    readonly format: string;
    readonly compactMessages: () => NarratorPrompt["messages"];
  } {
  const context = extras.context ?? turnContext(world, records, plan.input);
  const npcs = NpcStateSchema.parse(stateOf(world, "npc")).npcs;
  const speech = routeHints.speech ?? extractSpeech(narrative, npcs);
  narrative = speech.narrative;
  const ledger = routeHints.ledger?.trim() || undefined;
  const source = [ledger, narrative].filter(Boolean).join("\n");
  // 说话人标记不属于定稿原句，但可能是固定街坊唯一的身份线索。
  const speakers = speech.lines.map((line) => line.speaker);
  const lookupText = [plan.input.text, source, ...speakers, routeHints.lookup]
    .filter(Boolean)
    .join("\n");
  const fixed = NpcCardSchema.array().safeParse(extras.data?.everydayPeople);
  const names = foldEntityAlias(lookupText);
  const newCard =
    fixed.success &&
    fixed.data.some(
      (card) =>
        !npcs[card.id] &&
        [card.id, ...npcNamesOf(card)].some((name) => {
          const alias = foldEntityAlias(name);
          return alias.length >= 2 && names.includes(alias);
        }),
    );
  const view = projectNarrativeState(world, context.promptRecords, extras.data);
  const data = extractCatalogData(world, extras.data ?? {});
  const route = routeExtractDomains(
    world,
    plan.input,
    stageModules(world, plan.input, extras, source),
    source,
    { data, newNpcLikely: newCard || speech.newSpeaker || Boolean(routeHints.newNpcLikely) },
  );
  const modules = route.modules;
  // 每个待补项均指明目标域时，只重开这些域，避免再次交付已确认的现金或物品。
  const fields: ExtractSelection =
    routeHints.revision === "ledger" && !routeHints.reopen?.length
      ? {}
      : routeHints.lookupOnly && routeHints.reopen?.length
        ? Object.fromEntries(routeHints.reopen.map((domain) => [domain, true]))
        : selectExtractFields(
            world,
            plan.input,
            route,
            speech,
            lookupText,
            !!context.flashback,
            routeHints.reopen,
          );
  const checkLedger = !!ledger && (!routeHints.lookupOnly || !!routeHints.revision);
  const wire = scopedExtractWire(fields, checkLedger, routeHints.revision);
  const format = formatOf(wire.contract);
  const active = new Set(modules.map((m) => m.id));
  if (routeHints.reopen?.includes("body")) active.add("cyberpsychosis");
  for (const id of ["factions", "trauma", "heat", "sidegigs"] as const)
    if (fields.society === true || fields.society?.includes(id)) active.add(id);
  for (const id of ["hacking", "shards", "braindance"] as const)
    if (fields.netspace === true || fields.netspace?.includes(id)) active.add(id);
  const scene = auxiliaryContext(
    world,
    records,
    view,
    plan,
    { ...extras, context },
    lookupText,
    true,
    active,
    speech.speakers,
  );
  const includeNpcGearGuide =
    !extras.plannerContext &&
    fields.people === true &&
    (route.includeNpcCreate || route.includeNpcProfile);
  const npcHint = includeNpcGearGuide
    ? npcEquipmentReference(world, extras.data, true, plan.input.text)
    : undefined;
  const rules = stageRules(fields, routeHints.lookupOnly, checkLedger);
  const detailedItems = fields.items === true || !!fields.items?.includes("equipment");
  const equipment = equipmentMentionGuide(world, extras.data ?? {}, narrative, true);
  // 两档材料只替换静态目录、城区索引和配图，不重复投影世界或重新检索快照。
  const render = (compact: boolean): Pick<NarratorPrompt, "messages" | "rules"> => {
    const staticCatalog = extractReferenceCatalog(
      staticBaseData(extras.data),
      fields,
      lookupText,
      compact,
    );
    const districtResources =
      !compact &&
      (fields.world === true || (detailedItems && fields.cash && active.has("merchant")))
        ? extractDistrictResourcesSection(world, extras.data, false)
        : undefined;
    const artGuides = extractArtGuides(source, detailedItems, fields.people === true, compact);
    const content = userMessage({
      scene: districtResources ? [...scene, districtResources] : scene,
      input: `【玩家输入】\n${formatInput(plan.input)}`,
      after: [
        extras.plannerContext
          ? `【本轮共享实体索引｜仅供核名，不作发生凭据】\n${extras.plannerContext}`
          : npcHint,
        equipment,
        ...artGuides,
        extras.decided?.length ? `【本轮操作与条件】\n${extras.decided.join("\n")}` : undefined,
        speech.attribution,
        ledger
          ? `【正文作者本轮事实交接单（只供查漏，须以定稿正文核对逐字证据）】\n${ledger
              .split("\n")
              .map((s) => s.trim())
              .filter(Boolean)
              .map((s, i) => `${i + 1}. ${s}`)
              .join("\n")}`
          : undefined,
        `【本轮定稿正文】\n${narrative}`,
      ],
      reminder: context.flashback
        ? "本轮为闪回，现实状态冻结。"
        : "只提交定稿正文相对于快照的实际变化。",
    });
    const system = systemMessage("extract", [
      BOOKKEEPING_BASE,
      rules,
      ...(staticCatalog ? [staticCatalog] : []),
    ]);
    return {
      rules: system.length,
      messages: [
        { role: "system", content: system, schemaFallbackContent: `${system}\n\n${format}` },
        { role: "user", content },
      ],
    };
  };
  return {
    ...wire,
    format,
    ...render(!!extras.compactCatalogs),
    compactMessages: () => render(true).messages,
    modules: modules.map((m) => m.id),
  };
}
