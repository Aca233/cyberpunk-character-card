import { projectState } from "../../game";
import type { LogRecord } from "../../kernel/turnlog";
import type { WorldState } from "../../kernel/world";
import { memoryRecords } from "../../systems/memory";
import { registry } from "../../systems/registry";
import { staticPlacesSection } from "../../systems/world";
import { COMMAND_DOC_LEGEND } from "../doc";
import {
  EXTRACT_CORE_MODULE_IDS,
  NPC_BODY_COMMANDS,
  routeExtractDomains,
} from "../pipeline/router";
import { buildTurnDeltaContract, turnDeltaDoc } from "../turn-delta";
import {
  extractCatalogData,
  extractCatalogDetails,
  extractCatalogLookup,
  worldObjectsIndexSection,
} from "./catalogs";
import {
  activeOpening,
  CORE_COMMANDS,
  formatInput,
  jobTemplatesForExtract,
  type NarratorPlan,
  type NarratorPrompt,
  type PromptExtras,
  situation,
  stageModules,
  staticBaseData,
} from "./context";
import { BOOKKEEPING_BASE, modulesBlock, systemMessage, userMessage } from "./layers";
import { npcEquipmentReference } from "./npc-equipment";

/** ④ 抽取：辅助模型，零温客观记账，只输出 JSON */
export const EXTRACT_TEMPERATURE = 0;

/** L1：只说明记账边界与因果原则；结构与枚举规则由 schema 与指令文档一次性声明。 */
export const EXTRACT_STAGE = `【这一步：抽取】
读玩家输入和定稿正文，将已经发生的事实写进 facts，并给出建议选项。正文已经定稿，你不改写，也不补剧情。按本轮 TurnDelta 格式填写语义字段；规则中提到的内部指令由代码编译，不输出 type、事件 id 或 requires。
若正文有本轮格式尚未开放的领域事实，在 domainRequests 中填写对应规则域及原句 evidence；代码补齐该域后重新抽取，不能把事实塞进不相干的域或从账目中省略。域已齐全时 domainRequests 写 []。

【只抽已经发生的事】
- 计划、打算、未兑现威胁不算；玩家台词和决定只认玩家输入，正文替玩家补写的不算。（注：中间人或熟人向玩家开口派单属于既成事实，须立刻发 jobOffer 入账为待接委托，等玩家明确答应再发 jobAccept。）
- 【本轮已定的事】中的客观阻碍、伤害上限与出行条件仍有效；正文若与之冲突，不把被阻断行动的成功或依赖其成功的收益记账，将冲突及原因写入 dropped。同轮独立发生的其他事实照常记录。
- 考虑过但未抽的写入 dropped 并说明原因；没有写 []。
- 若存在【上一轮之后已在界面完成并结算的操作】，这些事项已落盘，正文只是回述，严禁重复发 trade/item/money/cyberware/gunsmith/jobAccept/vehicle/safehouse/heal/suppressant 等指令。
- 交易询价与成交分开：对方认可的新报价发 commerce.offer 并引正文证据；仅当玩家已接受且正文实际交付才发 trade/cyberware/gunsmith，沿用实际对方、报价与旧件条件（自由服务 favor/info 若【本次交易报价】给出自定义 amount，trade 带同值 amount）。多件逐件按先后记账，不另发重复 item/money；到店购买先记实际到达。
- 照正文写实不夸大：擦碰是 graze，贯通中枪或重击是 heavy；只花钱没拿到货就不写 item gain。
- 唯有 npc 建卡或用 npcUpdate 首次定型「还没定」旧识时，按身份、势力、财力与现场表现补齐真实 body：gear 含穿着衣物、武器与随身小物；cyberware 按夜之城常态推演（多数市民、商贩、雇员、帮派与佣兵常配 1–3 件贴合身份的常见义体，按人物特点错开部位，仅正文明确无植入、信仰排斥或极端拮据才留空；扫描结果照实保留）。npcUpdate 不覆盖已定型人物的 body，后续变化用 npcChrome / npcGear。

【事实中的状态变化】
- 每轮须有一条 world：activity 写本轮主要事项；time 按正文经过写本轮结束的绝对时刻（不早于【当前状态】；未交代时按场面估算，台词里的未来约定不算已过时间）；换地点写 location。超梦 progress/scan/stop(finished) 与 commerce.service 已自动计分钟，同事件不再用 phases 重复加时；先看片、暂停聊天、再继续按真实先后分事件各自记分钟。
- 非战斗受伤写 damage，按最终实际创口定档（护甲/掩体已在前置裁决计入，不再额外降档），标明部位 part 与具体致伤经过 reason；仅当正文写明当场断肢且存在刀刃/霰弹/爆炸/重机械致命重创时写 limb。
- 已有人物、物品、义体、地点复用索引中的 id；也可填写唯一的准确中文名称，由代码解析，不猜英文 id。目录外新物件通过物品记录的 definition 与 origin 登记一次并保持同一身份。
- weaponHold 只记录本轮已确定发生的持用变化（拔出、换持、首次开火持用、收起/丢失），weapons 写结束时实际持用的完整列表（最多两件，全部收起写 []）；持用未变、仅询问假设或正文擅自替玩家换枪的不发。新获得后立即持用时，先取得再 weaponHold 并声明依赖。
- 跨地点行动里的 tension 须写 location 指向事发地点；未写时沿用本轮起点。场外提问轮次不会交给你。

【facts：事实与成功前提】
- 按实际发生顺序列事实，同一事实中的变化同成同撤；独立事实分开。人物出场、关系、记忆与独立来信不要绑在交易或战斗收益里。
- dependsOnMainAction：只有本轮主行动成功才获得的钱、物品、权限、抵达等成果写 true；失败仍发生的耗时、伤害、费用、报警或独立来款写 false。
- afterPrevious：本事实必须等前一事实成功才成立时写 true；独立事实写 false。atomicWithPrevious 仅用于与前一事实不可拆分、须共同回滚的同一件事。
- evidence 摘录这件事实的正文原句；依赖非相邻事实时，causedBy 逐字引用该前序事实的 evidence。没有前序条件写 []。
- 代码生成事件编号与实体先决条件。不要把已知失败的结果、未来打算或无证据的收益当成既成事实。
- 事后确认消息归入所确认的事实；无关消息单列事实。world 的纯时间推进可独立记录；location 代表实际抵达，须与抵达事实保持相同成功前提。

【人物出场与场景记忆】
- 实际现场互动的已有卡人物写 meet，有实质互动或推动剧情的新人物写 npc；仅被提及、远程联系、出现在屏幕照片里不记现场见面，普通背景路人无需建卡。observations 为可选备注，不影响结算。
- sceneMemory：text 更新这一场至今的简短提要（≤600 字），保留早期承诺、线索和关系变化。anchors 增记以后仍重要的 promise / plan / question / fact / report，附原文 evidence.quote 与出处（玩家行动与承诺只认 input；fact 须有正文结果证据，传闻自述用 report）。
- fact 或兑现结果涉及玩家物品/欧元净变化时写 settlement（与 changes 实际结算一致；换装不算获得，承诺不算已付）。相对日期按本轮时间写成具体日期，原文 quote 保持原样。resolve 仅在确实兑现/取消/回答后引用旧 id 并附正文结果证据。
- sceneEnd 为 true 时给 100–200 字 summary（未兑现事项仍标清，不泄露场外信息）；同时为本场有过实质来往的有卡人物每人单列独立事件写一条 memory（id 必须填该人物卡 id，已记过的同一件事不重复写）。

【建议选项与标记】
- choices：给出 2–4 个不同方向的行动或回应建议（玩家口吻，不写大段逐字台词，不带属性门槛或掷骰字眼）。角色专属路子在 source 写清来源（如“过往：荒坂前员工”“义体：螳螂刀”），义体须为当前已装，非专属省略 source。
- clutch / sceneEnd / pin 按事实触发，具体语义见下方格式声明。`;

let extractCore: string | undefined;
let extractStaticModulesText: string | undefined;

function staticExtractModules(): string | undefined {
  if (extractStaticModulesText === undefined) {
    const fixed = registry.rules.filter((m) => EXTRACT_CORE_MODULE_IDS.has(m.id));
    extractStaticModulesText =
      modulesBlock("extract", fixed, new Set(registry.commandTypes())) ?? "";
  }
  return extractStaticModulesText === "" ? undefined : extractStaticModulesText;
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
      `【输出格式】\n只输出一个符合本轮 TurnDelta 格式的 JSON 对象，不要解释，不要代码块。\n${COMMAND_DOC_LEGEND}`,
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
    readonly requestedDomains?: readonly string[];
  } = {},
): NarratorPrompt & { readonly contract: ReturnType<typeof buildTurnDeltaContract> } {
  const opening = activeOpening(records, extras.opening);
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
  const commandTypes = new Set<string>([
    ...CORE_COMMANDS,
    ...modules.flatMap((module) => module.commands ?? []),
  ]);
  if (!route.includeNpcCreate) {
    commandTypes.delete("npc");
  }
  if (!route.includeNpcProfile) commandTypes.delete("npcUpdate");
  if (!route.includeNpcBody) {
    for (const type of NPC_BODY_COMMANDS) commandTypes.delete(type);
  }
  const contract = buildTurnDeltaContract([...commandTypes]);
  const lookup = route.includeCatalogLookup
    ? extractCatalogLookup(
        world,
        view,
        data,
        `${plan.input.text}\n${narrative}\n${tradePlans ?? ""}`,
      )
    : undefined;
  const details =
    extras.includeCatalogDetails === false
      ? undefined
      : extractCatalogDetails(
          world,
          view,
          data,
          [plan.input.text, narrative, tradePlans ?? ""].join("\n"),
          modules.some((m) => m.id === "hacking"),
        );
  // 常驻抽取模块放在可缓存 system 层；只有本轮按状态动态激活的模块才放进 user 层
  const dynamicModules = modules.filter((m) => !EXTRACT_CORE_MODULE_IDS.has(m.id));
  const staticModulesText = staticExtractModules();
  const dynamicModulesText = modulesBlock(
    "extract",
    dynamicModules,
    new Set(registry.commandTypes()),
  );
  const worldObjectIndex = worldObjectsIndexSection(world);
  const npcEquipment =
    extras.includeNpcEquipment === false
      ? undefined
      : npcEquipmentReference(world, extras.data, true);
  const jobTemplates = jobTemplatesForExtract(data, `${plan.input.text}\n${narrative}`);
  const content = userMessage({
    modules: dynamicModulesText,
    scene: situation(
      world,
      records,
      view,
      plan,
      { ...extras, opening },
      "extract",
      `${plan.input.text}\n${narrative}`,
    ),
    input: `【玩家输入】\n${formatInput(plan.input)}`,
    after: [
      `【本轮 TurnDelta 格式】\n${turnDeltaDoc(contract)}`,
      lookup,
      jobTemplates,
      npcEquipment,
      worldObjectIndex,
      details,
      extras.decided?.length ? `【本轮已定的事】\n${extras.decided.join("\n")}` : undefined,
      tradePlans ? `【本轮已核对的交易条件】\n${tradePlans}` : undefined,
      `【本轮正文】\n${narrative}`,
    ],
    reminder: "（只输出抽取的 JSON 对象。）",
  });
  // 系统层只保留稳定规则与固定地点；按域协议和相关物件候选放 user，避免静态全目录挤占窗口。
  const staticData = staticBaseData(extras.data);
  const staticPlaces = staticPlacesSection(staticData);
  const staticRules = systemMessage("extract", [
    extractRules(),
    ...(staticModulesText ? [staticModulesText] : []),
  ]);
  return {
    contract,
    rules: staticRules.length + (dynamicModulesText?.length ?? 0),
    messages: [
      {
        role: "system",
        content: [staticRules, ...(staticPlaces ? [staticPlaces] : [])].join("\n\n"),
      },
      { role: "user", content },
    ],
    modules: modules.map((m) => m.id),
  };
}
