import { projectState } from "../../game";
import type { RuleModule } from "../../kernel/system";
import type { LogRecord } from "../../kernel/turnlog";
import type { WorldState } from "../../kernel/world";
import { ITEM_ART_GUIDE } from "../../shared/item-art";
import { memoryRecords } from "../../systems/memory";
import { NPC_PORTRAIT_CATALOG } from "../../systems/npc/portrait-catalog";
import { registry } from "../../systems/registry";
import { COMMAND_DOC_LEGEND } from "../doc";
import type { PreparedPurchase } from "../merchant-settlement";
import { routeExtractDomains } from "../pipeline/router";
import { buildTurnDeltaContract, turnDeltaFactsDoc, turnDeltaMetadataDoc } from "../turn-delta";
import { auxiliaryContext } from "./auxiliary-context";
import { extractCatalogData } from "./catalogs";
import {
  CORE_COMMANDS,
  formatInput,
  jobTemplatesForExtract,
  type NarratorPlan,
  type NarratorPrompt,
  type PromptExtras,
  stageModules,
} from "./context";
import { BOOKKEEPING_BASE, modulesBlock, systemMessage, userMessage } from "./layers";
import { npcEquipmentReference } from "./npc-equipment";

/** ④ 抽取：辅助模型，零温客观记账，只输出 JSON */
export const EXTRACT_TEMPERATURE = 0;

const EXTRACT_REQUEST_STAGE = `【这一步：抽取记账】
将本轮定稿正文中【已经发生】的事实写成简体中文 TurnDelta JSON，直接输出，不做推演复盘或说明。
- 玩家行动/台词/答应仅认【玩家输入】；计划、报价、威胁、正文代写均不算已发生。后台秘密/传闻/文件说法不等于角色已知。
- 【结算前快照】已含界面完成的操作，勿重复记账；遵守【本轮已定的事】的预检阻断，冲突项写 dropped，独立事实照记。
- facts 按发生顺序排列，每项仅填本轮有变化的领域容器（未变领域与可选字段直接省略或写 null，勿生成全空项）；evidence 与领域容器同级，摘录对应正文原句。纯环境描写归 sceneMemory。普通现实回合须有 facts[].world.advance（activity 与绝对结束时刻 time ≥ 快照时间，换地写 location；超梦/服务自动计时不重复加时）。
- 已有实体复用 id 或唯一准确中文名，不猜英文 id；缺领域填 domainRequests（领域+正文原句），无则 []。
- 依赖字段 causedBy/afterPrevious/atomicWithPrevious/dependsOnMainAction 如无特殊因果可省略（默认 []/false，常见先后依赖由代码自动推导）。`;

const METADATA_GUIDE = `【附加元数据】未变可省略或写 null，空列表写 []：
- cashSettlement：仅核对正文未落盘玩家净收支 delta 与逐笔证据，无收支写 null（balanceAfter 仅正文明示余额时填）。
- actionOutcomes：有【动作预检索引】时逐项回执 executed/notExecuted、count 与正文证据；无预检写 []。
- choices：2–4 条玩家口吻、不同方向的简短行动建议（无骰点/门槛；source 仅填角色已有过往/已装义体）；死亡/结局写 []。
- sceneMemory：text 更新本场简短提要；anchors 仅增记新重要事实/承诺/计划/问题（附 evidence），resolve 仅勾销确实兑现/取消/回答的旧锚点。
- sceneEnd（仅收场/换地/跳时 true，附 100–200 字 summary）、clutch、pin、dropped 按实填写。`;

const WEAK_MODEL_SKELETON = `【输出结构速览】（仅写有变化的领域，没变化的直接省略；不加代码块或解释）
{"facts":[{"evidence":"正文原句","world":{"advance":[{"activity":"talk","time":485}]}},{"evidence":"另一句正文","npcs":[{"id":"已有id或姓名","met":{"location":"地点id"}}]}],"cashSettlement":null,"actionOutcomes":[],"domainRequests":[],"choices":[{"text":"行动建议1"},{"text":"行动建议2"}],"sceneMemory":{"text":"本场至今简短提要","anchors":[],"resolve":[]},"sceneEnd":false,"pin":false,"clutch":false,"dropped":[]}`;

export const EXTRACT_STAGE = `${EXTRACT_REQUEST_STAGE}\n\n${METADATA_GUIDE}`;

let extractCore: string | undefined;

/** 抽取只核验落账，完整叙事/战术规则仍由前两阶段持有；未知规则域保留原文。 */
const EXTRACT_SEMANTICS: Readonly<Record<string, string>> = {
  places:
    "location仅实际抵达，旧地复用、新地中文名+城区，跨街区sub；deadlines仅已约定的到期绝对分钟。",
  economy:
    "授权且交付才成交，对方沿共同报价；询价/承诺不扣钱。钱货/固定服务仅inventory.transactions一笔结，不重复items/loot；amount可省略，普通交易填写时须等于最终报价，仅favor/info可按约定自定义。economy.loot仅拾款/额外小费用；委托款走jobs。",
  npcs: "旧卡沿npcs[].id；本轮明确来到/留在当前现场即独立met并附location，不要求实质互动；远程/回忆/提及不算现场。memories/relation/ledger/settledLedgers/knowledge仅新增，结人情沿原序号；knowledge留来源，确知死讯才death:true。ties公开/双向知情独立。伤势/治疗/死亡/装备/义体/神经/同行/分开按实变，切场不复原；同伴死亡须本轮已定因果确认。",
  phone:
    "messages仅实到来信≤2条；from真实活发件人且符合其知情。job仅待接委托，先offers后消息；封禁优先，旧消息不复权，replyTo沿原编号，未接来电用意未知。战斗/潜入/闪回仅相关消息。",
  notes: "note仅新明确伏笔/后续打算，每轮1–2条，同id更新；兑现/收束/作废才noteDone。",
  "adult-services":
    "服务消费走 inventory.transactions；实际会话进度走 commerce.service。行为芯片四态与协议按实际切换；doll 断片过程不进本人 memory，清醒后确实被告知或查阅日志才 known。付款不自动开芯片。",
  factions:
    "只记组织实际获知的大事，态度每次最多变两档；私人交情另记人物。入职/晋升/脱离/违约/站队/地盘各按事实；政变须真实活领袖，不能凭空易主；自动对头联动不重复写。",
  commerce:
    "对方明确给出的有效报价即使玩家尚未接受也记offer，evidence引正文完整价格及附带条件；并列选项各存独立id，报价顺序不表示取代，只有正文明确撤回才withdraw。成交引用玩家选定条件对应的offer。服务报价 service 写执行类型、target 保留具体业务 id，成交 serviceTarget 沿 target。正文展示目录外待售实物（含枪匠货架直装 mod）时用 offer.definition+origin 登记对方持有，报价不发玩家物品也不扣款。未知且无人物卡的现场服务者通过offer.party登记真实name与当前location，seller用独立稳定身份，不把地点当交易对方。正文前已核验并当轮成交的同条件报价不重复新建offer，成交沿原报价/旧件条件，勿重记钱货。service仅现场体验实际开始/暂停/恢复/完成/退出。",
  city: "rumorHeard 只在玩家本轮确实听到对应编号的新传闻时记，幕后存在或已知不重记。",
  logistics: "route 只记真实封路/恢复，写具体地点与证据；正常到货代码按供货单推进，不手动补库存。",
  merchant:
    "营业、人员更替和订货/取消须已发生且店方确认，附证据；重访不重置库存，stock:0 就是无货。供货到货后付款，不预扣订金或生成债务；死亡离场者不能本人营业。",
  gunsmith:
    "枪匠报价及成交绑定实际 weapon 和配件 target；install 的 source/slot/lock、detach 的 slot、convert 的 conversion/必要 slot 沿共同报价，换下旧件 replace 返还背包。日常未锁配件装卸免费；不另发钱货或重复交易。",
  health:
    "injuries 按最终创口（graze擦伤/heavy重击贯通/lethal致命）及 part/reason，limb仅明确的真实断肢重创；战斗伤不另记普通 injury。healthCondition 仅已定裁决确认 down/dying/dead，风险/昏迷/时间不证明死亡，濒死/死亡须 lethal；普通治疗不自动痊愈或恢复生命状态。",
  reputation:
    "只记录确被外人获知传播的具体事迹，稳定 id 同事更新；knownBy/reach/district 写真实传播范围，私事与无人察觉的潜行不生成名声。",
  habits: "habit 只提议本轮反复形成的新习惯，每场最多1条；玩家确认后才生效，旧提议不重复。",
  flashback:
    "flashback 只用已有可回忆过往；闪回不推进现实或记现实账，仅 flashback 字段，结束事实不得违背现档。",
  stealth:
    "alert 只记指定地点实际察觉/搜索升级或停火/排误降低，默认起点；离开切场不归零、不转移到目的地，不抹除死伤/录像/已发警报。",
  combat:
    "combat 按实情 start/foe/wound/end/loot/treat/rumor/footage/avenger；foe 引现场 id，down/dead/fled 分清。wound 写来源武器/部位/最终伤档，不另重复普通伤或黑客裁决伤；同伴沿用原卡伤亡/同行字段。loot 只取实际地点既有随身物，拾取不另 items gain。treat 按伤口 id 一次收费且仍需恢复，不再 medical 付费。start 警戒与杀敌势力联动由代码完成；end 如实写目击/摄像/真相。",
  jobs: "offers具体派单即待接，多单异id；未接受也记，勿取消旧单。accepted仅玩家答应；notes/crew记实质进展/实际分工分成。outcomes结束一次，paid当时实收、paymentTotal最终应付含尾款；payments仅后续本次新增到账，独立receipt，同款复用。代码分账，仅明确克扣才crewPayouts，不另loot/money。",
  cyberware:
    "buy买实物/install安装/remove拆卸/repair维修/repay还债/calibrate校准各走对应字段，统一报价不重复钱货；满位指定 replace，旧件去向 keep/sell/scrap 须授权，tradeIn 即出售同意。未装零件不授能力。service book不付钱、start才交钱拆旧、complete按原订单完成；中断/恢复/取消保留实付与实物，不擅自退款复原。part 实物不复制，takeStock扣真库存；clinic/supply只记真实变更与已确认供货，正常到货由代码。credit须明确接受欠款和实际额度。行为芯片按真实切态/log/review。",
  events:
    "event 记实际发生且可目击的杀人/暴力/盗窃/破坏/骇入/羞辱/背叛/救助，witnesses/cameras/gang 如实；热度由代码推导，不从危机或切场自动报警。",
  heat: "heat/bounty 只记真实摆平/追查变化与明确悬赏处置，不猜金额或因镜头切换清除案底。",
  tension:
    "tension 写事发地点；新援须真实呼叫、响应者、路线和 backupCause，实际到达才 backupArrived；取消/修复须已发生，离开不迁移损坏或增援。",
  hacking:
    "hack 用实际完好接入仓、已插程序、目标及真实链路/破冰立足点；气隙不可无线，普通仓不获得黑墙原型能力。热度/过载伤由代码计，不重复 injury。npcHack 用真实有仓且能行动的施术者，伤害按独立裁决不重复 wound，不按程序自动生精神症状。breach 同一网络复用名称，仅记本次新权限；deckLoad获取与插拔分开，交易已获取不重复，战斗/潜网不插拔。dive 真实接入/深入/断开，切镜不退出，目标边界不自动连黑墙。",
  ncpd: "ncpd clear 须真正到指定地点完成现场处置；同城区/听闻不算。失败放弃用 drop；赏金/势力联动代码结算不重复写，实际公开暴力仍记 event。",
  travel:
    "路线面板已落盘的时间/路费/地点不重记；自由输入抵达用 world，time不早于真实到达。取车再开走按顺序移动或用 vehicle drive 同步终点和车内物；明确成交的出售/有偿回收用 vehicle sell，vehicle 写名下具体车辆 id；沉海、烧毁或撞毁用 wreck，弃置用 abandon，两者均无回款；修车须人在车旁，弃车保留原地实物；车辆价格、卖车回款及路费代码结算。",
  trauma:
    "会籍购入/续费/升级/退会须明确授权，统一报价不重复付钱；有效期不降级，到期不自动续费。rescue须真实医护到达稳定 down/dying 且满足已存资格，待命/承诺不算救援。",
  safehouse:
    "itemPlace 只记明确留置/取回及真实位置，where 必须表达带类型的容器身份：home:<住所id>、vehicle:<车辆id>、place:<地点id>，人物用人物id；住所内的架子/柜子写 note，不用子位置名或裸地点 id 代替容器。当前位置住处/场景可省略 where；穿戴物留下代码自动脱下；现场新实物须 definition/origin。home只记实际获得/失去住处；复合回家拿取再出门同轮全记。",
  suppressant:
    "suppressant 须背包有且本轮真实吞服/注射；仅压症状，不删除诱因或记 recover，耐药依赖由代码结算。",
  cyberpsychosis:
    "neural记实际症状，稳定 id 加重复用，detached轻度/unstable明显/edge濒临/crisis临界；真实治疗休息支持才 recover，压制药不算。episode须已有unstable以上及新刺激，event不重复；lostControl只记已发生失误不替玩家核心选择，药效突破须crisis严重新刺激。",
  sidegigs:
    "报名/胜负/退出按实际与前置裁决；车须真在赛场且可用，奖金押金代码结算不重发 money；赢过不再赛，输后等一天。",
  chronicle:
    "chronicle只在实质阶段收尾/处境大变时记已发生履历，第三人称过去时，不重复或泄露未知秘密。",
  nemesis:
    "rise须有卡活敌逃走/战后24小时放走且确实结仇，最多2个；prep基于玩家真实常用打法，实际获知才reveal。end按真实死亡/和解/退场，不另编场外报复，传播名声另记。",
  arcs: "arc start须本存档实际前因；种子/原作分支不等于事实。具备吐露条件且正文确说起才tell，每人同时1件；答应join、拒绝decline、进展note、真实结局resolve，实际听到未知场外结局才hear，不能泄露未来。",
  threads:
    "thread只记玩家实际插手：关键推动push/拖住stall/彻底搅黄derail；只议论不算。threadTold仅原记录标未知且本轮确实听到新公开进展，幕后事实/已知不重记。",
  shards:
    "芯片拿到不自动读取插槽。chip define固定内容，read/inspect/decrypt/equip/unequip/copy按真实设备权限；信用片本金不可复制，实际收片先登记，再decrypt提款及payouts分账，同款不另loot。行为协议需完好行为芯片，插拔自动切态；文档只是记录方说法，媒体只引用真实资源。",
  braindance:
    "作品复用id，新作品define固定原片三层，不能随猜测改片；play接入/恢复，progress新片写text/旧片replay，scan仅编辑模式已看片段，record须真有录制器，stop分暂停/退出/看完。场馆消费另inventory.transactions；progress/scan/finished代码计时，同事不再world重复分钟；媒体不造链接。",
};

function extractModuleGuide(module: RuleModule, commands: ReadonlySet<string>): string | undefined {
  const guide = EXTRACT_SEMANTICS[module.id];
  if (guide === undefined)
    return modulesBlock("extract", [module], new Set(registry.commandTypes()));
  // messages 是事实的常驻字段；phoneContact 关闭也不能省掉消息和频道边界。
  if (module.id !== "phone" && module.commands?.every((command) => !commands.has(command)))
    return undefined;
  return `${module.id}: ${guide}${module.id === "phone" && commands.has("phoneContact") ? "仅明确交换/转交直联号码或拉黑删号才phoneContact，见面/交易/熟识不建频道；来信自动入录不重复add。" : ""}`;
}

function npcCreationGuide(commands: ReadonlySet<string>): string | undefined {
  if (!commands.has("npc") && !commands.has("npcUpdate")) return undefined;
  return "【首次建卡与定型】\n实质互动、推动剧情，或被玩家定向观察/扫描/跟踪/偷听而成为具体行动目标或线索来源的现场人物须 create（不要求先搭话或知道姓名，无名沿用正文称呼；背景路人不建）；非原作未定型旧识首次正式出场用 profile 一次补齐（canon 不 profile，已定型 body 不覆盖）。写 look/outfit/voice/1–3句 samples/具体 want/limit（关键人物带后台 secret，不自动 knowledge）；body 尽量落实与身份、财力相称的衣着/随身物和 1–3 件常见义体，不要因字段可选而默认留空；只有正文明确纯肉身、排斥植入或极端拮据才不配义体，普通路人也不统一塞枪或重装。";
}

function holdingGuide(commands: ReadonlySet<string>): string | undefined {
  return commands.has("weaponHold")
    ? "【持用核验】\nholding只记实际变化，weapons为结束时仍持用的完整列表，全收起[]；停火/切场不清空，询问/假设/正文擅换不发。新取得后持用须先取得再持用并写依赖。"
    : undefined;
}

/** ④ 抽取不变的几层：L0、L1、L3（schema 与指令紧凑文档，不再附带易误导边角场景的固定样例）；启动时校验指令覆盖完整 */
export function extractRules(): string {
  if (extractCore === undefined) {
    const documented = new Set<string>([
      ...CORE_COMMANDS,
      ...registry.rules.flatMap((m) => m.commands ?? []),
    ]);
    const missing = registry.commandTypes().filter((t) => !documented.has(t));
    if (missing.length > 0) throw new Error(`这些指令没有写进任何规则模块：${missing.join("、")}`);
    extractCore = [
      BOOKKEEPING_BASE,
      EXTRACT_STAGE,
      ITEM_ART_GUIDE,
      `【输出格式】\n只输出一个符合本轮 TurnDelta 格式的 JSON 对象，不要解释，不要代码块。\n${COMMAND_DOC_LEGEND}`,
      `【固定元数据格式】\n${turnDeltaMetadataDoc()}\n完整根对象还须包含 user 消息中的 facts 字段。`,
    ].join("\n\n");
  }
  return extractCore;
}

/** ④ 抽取：辅助模型读局面、玩家输入和定稿的正文，只输出 JSON */
export function buildExtractPrompt(
  world: WorldState,
  records: readonly LogRecord[],
  plan: NarratorPlan,
  extras: PromptExtras,
  narrative: string,
  tradePlans?: string,
  routeHints: {
    readonly newNpcLikely?: boolean;
    readonly hasTradePlans?: boolean;
    readonly purchases?: readonly PreparedPurchase[];
    readonly hackingAction?: boolean;
    readonly requestedDomains?: readonly string[];
  } = {},
): NarratorPrompt & { readonly contract: ReturnType<typeof buildTurnDeltaContract> } {
  records = memoryRecords(world, records);
  const view = projectState(world, records, extras.data);
  const data = extractCatalogData(world, extras.data ?? {});
  const route = routeExtractDomains(
    world,
    plan.input,
    stageModules(world, plan.input, extras, narrative),
    narrative,
    { data, ...routeHints },
  );
  const modules = route.modules;
  const contract = buildTurnDeltaContract(route.commandTypes);
  const commands = new Set(route.commandTypes);
  const activeGuides = modules
    .map((module) => extractModuleGuide(module, commands))
    .filter((guide): guide is string => guide !== undefined);
  const npcEquipment =
    extras.includeNpcEquipment === false || (!route.includeNpcCreate && !route.includeNpcProfile)
      ? undefined
      : npcEquipmentReference(world, extras.data, true);
  const jobTemplates = jobTemplatesForExtract(data, `${plan.input.text}\n${narrative}`);
  const scene = auxiliaryContext(
    world,
    records,
    view,
    plan,
    extras,
    "extract",
    `${plan.input.text}\n${narrative}\n${tradePlans ?? ""}`,
    route.includeNpcCreate || route.includeNpcProfile,
    commands,
  );
  const creationGuide = npcCreationGuide(commands);
  const weaponGuide = holdingGuide(commands);
  const updateConditions = [activeGuides.join("\n"), creationGuide, weaponGuide]
    .filter(Boolean)
    .join("\n\n");
  const delivery = `【提交本轮更新】\n直接输出本轮 JSON 对象（不要前言、思考复盘或代码块）。未变领域直接省略，普通现实回合须含 world.advance。`;
  // 只替换格式说明槽；原生与纯 JSON 分支共享同一份规则、正文、账本和消息位置。
  const renderContent = (format: string) =>
    userMessage({
      modules: updateConditions ? `【本批适用更新条件】\n${updateConditions}` : undefined,
      scene,
      input: `【玩家输入】\n${formatInput(plan.input)}`,
      after: [
        format,
        jobTemplates,
        npcEquipment,
        extras.decided?.length ? `【本轮已定的事】\n${extras.decided.join("\n")}` : undefined,
        tradePlans ? `【本轮已核对的交易条件】\n${tradePlans}` : undefined,
        `【本轮定稿正文】\n${narrative}`,
      ],
      reminder: delivery,
    });
  const systemParts = [
    EXTRACT_REQUEST_STAGE,
    METADATA_GUIDE,
    ...(commands.has("item") || commands.has("itemPlace") || commands.has("commerce.offer")
      ? [ITEM_ART_GUIDE]
      : []),
    ...(route.includeNpcCreate || route.includeNpcProfile ? [NPC_PORTRAIT_CATALOG] : []),
  ];
  const renderSystem = (format?: string) =>
    systemMessage("extract", [...systemParts, ...(format ? [format] : [])]);
  const staticRules = renderSystem();
  const fallbackFormat = `${WEAK_MODEL_SKELETON}\n\n【固定元数据格式】\n${COMMAND_DOC_LEGEND}\n${turnDeltaMetadataDoc()}`;
  const fallbackUserFormat = `【本轮事实字段】（未发生变化的领域和可选字段直接省略）\n${turnDeltaFactsDoc(contract)}`;
  // Native schema declares the field tree; the fallback slot retains its full document.
  const content = renderContent("");
  return {
    contract,
    rules: staticRules.length,
    messages: [
      {
        role: "system",
        content: staticRules,
        schemaFallbackContent: renderSystem(fallbackFormat),
      },
      {
        role: "user",
        content,
        schemaFallbackContent: renderContent(fallbackUserFormat),
      },
    ],
    modules: modules.map((m) => m.id),
  };
}
