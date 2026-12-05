import { projectState } from "../../game";
import type { LlmMessage } from "../../kernel/ports";
import type { LogRecord } from "../../kernel/turnlog";
import type { WorldState } from "../../kernel/world";
import { CARRY_AND_WEAPON_RULES } from "../../systems/inventory/prompt";
import { memoryRecords } from "../../systems/memory";
import { registry } from "../../systems/registry";
import { staticPlacesSection } from "../../systems/world";
import { historyTurns } from "../budget";
import { schemaDoc } from "../doc";
import {
  FastJudgeDocSchema,
  JUDGE_RECALL_CANDIDATES,
  JudgeDocSchema,
  type Memory,
} from "../stages";
import { auxiliaryContext } from "./auxiliary-context";
import {
  ALWAYS_ON_MODULE_IDS,
  activeOpening,
  boostNote,
  formatInput,
  JUDGE_TURNS,
  type NarratorPlan,
  type NarratorPrompt,
  type PromptExtras,
  recapFor,
  stageModules,
  staticBaseData,
} from "./context";
import { BASE_RULES, modulesBlock, systemMessage, userMessage } from "./layers";

/** ① 判断：辅助模型，低温稳定裁决，只输出 JSON（记忆调度 + 定性物理与社会因果裁决） */
export const JUDGE_TEMPERATURE = 0.15;

/** L1：聚焦语义边界与因果判断，字段类型与枚举由 schema 一次性声明，不在此重复。 */
export const JUDGE_STAGE = `【这一步：判断】
读玩家输入、当前状态与物理约束，完成两件事：理解意图并调度相关旧记忆；对涉及物理硬条件或实际利益冲突的行动给出定性因果裁决。按完整语义与局面判断，不凭“聊天”“赶路”等字眼排除风险。正文与记账由后续步骤完成，你不写剧情也不写指令。

【意图与台词边界】
- 动作、台词与念头分辨：引号或明确说话意图（问、说、表示、答应、回绝等）算说出口的台词；括号或“我心想”是念头，NPC 听不见；拿不准按没说出口处理并在 read 写明。
- 场外提问（ooc:true）：仅当玩家跳出角色询问设定、可行性、余额或现状；出戏提问与行动混在一起时按行动处理。

【定性因果裁决（ruling）】
- 无已知阻碍、未触及人物利益或底线的日常行动留 null，不为制造紧张临时编造威胁。
- 涉及物理硬条件（护甲/口径/断肢/接入仓/离线气隙/安防门禁/重伤疲惫）、潜入硬闯、交火，或触及 NPC 利益与底线时给出 ruling：
  1. blocked：客观违背物理或缺少硬条件（无螳螂刀弹刀、轻手枪轰重甲、无线黑气隙目标、携重武器硬闯公司大堂），outcome 写清现实如何挡回。
  2. costly：已有条件导致可说明代价（松动铁皮响动、军用冰墙反制、高压/极限义体负荷下硬拼引发过热/鼻血/排异）。无因果依据不选 costly；暴露、耗时或排异不等同中弹，harm 按实际身体伤害风险定档。
  3. possible：条件齐备或装备/义体对当前对手构成明显硬件代差（如重改佣兵对付普通街头混混），顺理成章做成，harm 写 none，不强行降格为 costly。
- 社交说服看【人物】里的诉求、忌讳、人情债与秘密，不按好感放水；一切硬件与人脉条件以【当前状态】和【装备/义体】为准。
- condition 与 npcDeaths 只记录现实因果已经确认发生的生命状态变化，不是风险预告；已有伤情明确恶化即使无新攻击也给 ruling。主角与同伴的致命事件各自独立裁决。

【加速义体（sandevistan）】
- 仅在设备可用且玩家明确要求当前开启/使用时写 true（容忍简称错字）；询问、回忆、假设、否定或处于危险都不代表同意开启。不设固定动作格、不按发动次数扣人性，按距离、耗时与负荷判断收益和反噬。

【交易确认（buy）】
- 先辨明是否存在双方同意的钱货交换、付费服务或既有服务订单操作，再核对玩家是否明确授权当前成交（买/卖/付费服务/义体操作/枪匠改造/预约动作/创伤会籍）。财物状态或归属变化本身不是交易：自行使用、丢弃、销毁、沉海、偷取或无偿赠与时 buy 写 null，按实际行为裁决；同轮另有获授权交易时只列真实交易。询价、砍价、未获同意的新条件以及【上一轮之后玩家刚刚在界面完成的操作】已结算事项写 null。多笔或多件按授权顺序逐项列数组，同款两件列两项。
- with 始终写实际交易对方稳定 id（不默认同地第一家）；商品与固定服务按代码共用报价，amount 可省略，填写时仅核对是否等于最终报价，不猜折扣；车辆不填 amount。
- 已有 offer 可引用其稳定 id 补齐已保存条款；同一交易有并列有效报价时，按玩家明确选择的价格及附带条件引用对应 offer，不能默认最新、最后或金额相同的报价。显式的新条件不得被旧报价覆盖，缺实物或必要条款须现场重展确认后再成交。
- 自由剧情付费（破译、打点、定金/尾款、定制情报）写 service:favor 或 info 与实际对方 with，serviceTarget 保留具体业务 id；玩家明确支付谈妥整数金额时填 amount。沿用 offer 时 amount 必须与其金额相同；玩家明确另谈新金额时不引用旧 offer。义体、枪匠、车辆与会籍不填 amount。
- 店内超梦用 service:bd-session，成年从业者服务用 service:adult-service，谈妥成交才填，不用 favor/info 代付；义体神经校准用 operation:calibrate 与医生 with，不用 favor/medical/info 代付（本期仍有效且未临期或已在界面完成的不重做）。
- 常规未锁定枪械配件日常装卸免费在界面完成，不填 buy；仅货架直装、拆改锁定槽、智能靶向联锁或精工固锁写 gunsmith。
- 义体分阶段订单：book 不付款、start 才交接付款、complete 完成原订单不重扣费；取消不自动装回已拆旧件。创伤小组退会与呼救不是购买（buy:null）。
- destination 仅在玩家明确先到店再交易时填写；已有路线面板出行按当前出行信息理解。`;

const JUDGE_RECALL_SNIPPET = 28;

const FAST_JUDGE_STAGE = `【这一步：日常交流判断】
理解玩家实际说出口的内容、动作与念头，调度相关旧记忆，给后续正文保留人物诉求、底线、人情债与潜台词。你不写正文，也不替玩家添加意图。
本轮已由代码初筛为平常交流；仍须结合当前状态、近期原文与场景记忆核对。只要发现实际行动、交易、人物对抗、物理限制或真实后果需要裁决，就写 needsFullJudge:true，由完整判断处理；不在这里省略或自行作出裁决。`;

/** BASE_RULES 的判断阶段摘要：只收束表述，事实、权限、因果和内容边界不变。 */
const FAST_BASE_RULES = `你在《赛博朋克 2077》夜之城文字沙盘中做判断，用简体中文与原作译名。
- 只认玩家已输入的行动、台词与意图，不替玩家决定、开口或杜撰内心；念头不当说出口，身体反应须有实际刺激。
- 后台秘密、异地事实、人物关系或传闻不自动成为玩家或其他 NPC 已知，必须有目击/通信/实际透露的来源。
- 无骰点、数值门槛或行动配额；能力、武装、防护、接口/气隙、安防、伤残疲劳按现有事实，人物有自己的诉求、底线、人情债和日程，不因交情无条件服从。
- 城市变化须有前因，条件齐备允许成功，也允许持续平静，不编造阻碍、伤害或隐患。
- 财物、伤势、神经症状、归属、时间及已传播事迹由代码记账，服从当前状态和已定因果，不创造机制点数或结算。
- 不写涉及未成年人的性内容。`;

const FAST_OUTPUT_GUIDE = `【输出格式】
只输出原生 schema 规定的一个 JSON 对象，全部字段必填；无内容用null或[]。
read用“你想……”概括真实意图（ooc时null），ooc仅纯场外提问；recall只复制可调旧记忆首段标识（稳定id，无id时完整标题），最多3条从旧到新；foes写在场对手本轮打算，无则null。
npcPulse点明被触动的既有诉求/底线/人情债与潜台词，不向玩家泄密；beat只写已有意图的事实落点与下一次决定前停笔边界。
voiceCues最多4条既有辨识线索，须含姓名，不造习惯；continuityPins最多3条必须守住的已定事实，不把念头当台词。
newNpcLikely只标可能新建或首次定型的人；needsFullJudge只在纯日常交流且无真实风险时false，动作/交易/移动/物理限制/人物对抗/伤势恶化或拿不准均true。`;

function briefRecallLine(m: Memory): string {
  const flat = m.text.replace(/\s+/g, " ").trim();
  const snippet =
    [...flat].length > JUDGE_RECALL_SNIPPET
      ? `${[...flat].slice(0, JUDGE_RECALL_SNIPPET).join("")}…`
      : flat;
  const label = m.id ? `${m.id}｜${m.title}` : m.title;
  return snippet ? `- ${label}｜${snippet}` : `- ${label}`;
}

const FULL_JUDGE_OUTPUT_GUIDE = `【输出格式】
只输出原生 schema 规定的一个 JSON 对象，全部顶层字段必填；无内容写 null 或 []，不加解释或代码块。
- read：用“你想……”概括玩家真实意图（纯场外提问写 ooc:true、read:null）；recall 最多挑 3 条可调旧记忆首段标识（从旧到新）。
- ruling：日常无阻碍写 null；仅涉物理硬条件/潜入交火/人物底线时填 kind(blocked/costly/possible)、outcome、harm 与确已发生的 condition/npcDeaths。
- buy：仅玩家明确授权当前成交时填；sandevistan 仅明确要求开启且设备可用时 true；actionIntents 仅填有输入逐字引文的用物/加速/骇入/破冰/门禁动作。
- foes/npcPulse/beat/voiceCues/continuityPins/newNpcLikely 按在场局势如实给正文留锚点，不向玩家泄密。`;
let output: string | undefined;
let judgeStaticModulesText: string | undefined;

function staticJudgeModules(): string | undefined {
  if (judgeStaticModulesText === undefined) {
    const fixed = registry.rules.filter((m) => ALWAYS_ON_MODULE_IDS.has(m.id));
    judgeStaticModulesText = modulesBlock("judge", fixed) ?? "";
  }
  return judgeStaticModulesText === "" ? undefined : judgeStaticModulesText;
}

/** L3：结构规则只由 schema 表达一次，不附带易诱导复制无关字段的固定 few-shot 样例 */
function judgeOutput(): string {
  output ??= `【输出格式】\n只输出一个 JSON 对象，不要解释，不要 markdown 代码块。顶层必需字段都要写，没有就写 null 或 []。\n${schemaDoc(JudgeDocSchema)}`;
  return output;
}

/** 判断步步长对齐后的最近原文上限与估算预算：在 3–6 轮间按 HISTORY_STRIDE 固定起点，使前情与近期原文稳定命中 KV 缓存 */
const JUDGE_HISTORY_MAX = Math.max(JUDGE_TURNS, 6);
const JUDGE_HISTORY_TOKENS = 8_000;

/** ① 判断：静态系统层 + 独立可缓存前情/步长对齐近期原文 + 本轮动态用户消息，只输出 JSON */
export function buildJudgePrompt(
  world: WorldState,
  records: readonly LogRecord[],
  plan: NarratorPlan,
  extras: PromptExtras,
  memories: readonly Memory[],
): NarratorPrompt {
  return buildJudgmentPrompt(world, records, plan, extras, memories, false);
}

/** 轻量判断使用社会/知识边界短视图；旁白仍使用完整人物卡，真实风险转完整判断。 */
export function buildFastJudgePrompt(
  world: WorldState,
  records: readonly LogRecord[],
  plan: NarratorPlan,
  extras: PromptExtras,
  memories: readonly Memory[],
): NarratorPrompt {
  return buildJudgmentPrompt(world, records, plan, extras, memories, true);
}

function buildJudgmentPrompt(
  world: WorldState,
  records: readonly LogRecord[],
  plan: NarratorPlan,
  extras: PromptExtras,
  memories: readonly Memory[],
  fast: boolean,
): NarratorPrompt {
  const opening = activeOpening(records, extras.opening);
  records = memoryRecords(world, records);
  const view = projectState(world, records, extras.data);
  const modules = stageModules(world, plan.input, extras);
  const isOoc = plan.input.mode === "ooc";
  const staticModules = isOoc || fast ? undefined : staticJudgeModules();
  const staticPlaces = isOoc || fast ? undefined : staticPlacesSection(staticBaseData(extras.data));
  const dynamicModules = fast
    ? []
    : isOoc
      ? modules
      : modules.filter((m) => !ALWAYS_ON_MODULE_IDS.has(m.id));
  const judgeHot = historyTurns(records, JUDGE_HISTORY_TOKENS, JUDGE_HISTORY_MAX);
  const recentTurns = judgeHot > 0 ? view.turns.slice(-judgeHot) : [];
  const recap = recapFor(world, records, judgeHot);
  const activeModulesText = modulesBlock("judge", dynamicModules);
  const content = userMessage({
    modules: activeModulesText,
    scene: auxiliaryContext(
      world,
      records,
      view,
      plan,
      { ...extras, opening },
      "judge",
      plan.input.text,
      false,
      undefined,
      fast,
    ),
    recall: `【可调的旧记忆】\n${memories.length > 0 ? memories.slice(0, JUDGE_RECALL_CANDIDATES).map(briefRecallLine).join("\n") : "（没有）"}`,
    input: formatInput(plan.input),
    after: [
      boostNote(view, plan, "judge"),
      plan.kind === "action" && plan.input.travel !== undefined
        ? "（说明：本次为玩家在地图路线面板确认的常规出行，路线与路费已由系统校验可通行；除非当前正被现场人物物理拦阻或交火，否则不要对路途通行本身判 blocked，ruling 写 null 即可。）"
        : undefined,
    ],
    reminder: "（只输出判断的 JSON 对象。）",
  });
  // 系统层保持 100% 静态可缓存前缀（核心守则 + 常驻模块 + 固定地点表）；
  // 【前情】与步长对齐的【最近几轮】各自拆作独立 system 前缀块（不污染 assistant 角色，避免弱模型放弃 JSON 输出），
  // 让 OpenAI / Gemini / Anthropic 都能跨多轮命中静态规则、前情与近期原文前缀缓存。
  const fastSystem = (format: string) =>
    systemMessage("judge", [FAST_BASE_RULES, FAST_JUDGE_STAGE, format]);
  const fullSystem = (format: string) => {
    const core = systemMessage("judge", [
      BASE_RULES,
      JUDGE_STAGE,
      CARRY_AND_WEAPON_RULES,
      format,
      ...(staticModules ? [staticModules] : []),
    ]);
    return staticPlaces ? `${core}\n\n${staticPlaces}` : core;
  };
  const staticRules = fast
    ? fastSystem(FAST_OUTPUT_GUIDE)
    : systemMessage("judge", [
        BASE_RULES,
        JUDGE_STAGE,
        CARRY_AND_WEAPON_RULES,
        FULL_JUDGE_OUTPUT_GUIDE,
        ...(staticModules ? [staticModules] : []),
      ]);
  const system = fast
    ? staticRules
    : staticPlaces
      ? `${staticRules}\n\n${staticPlaces}`
      : staticRules;
  const messages: LlmMessage[] = [
    {
      role: "system",
      content: system,
      schemaFallbackContent: fast
        ? fastSystem(
            `【输出格式】\n只输出一个 JSON 对象，不要解释，不要 markdown 代码块。\n${schemaDoc(FastJudgeDocSchema)}`,
          )
        : fullSystem(judgeOutput()),
    },
  ];
  if (recap) messages.push({ role: "system", content: recap, contextSource: "builtin-recap" });
  for (const [idx, turn] of recentTurns.entries()) {
    const header = idx === 0 ? "【最近几轮】\n" : "【最近几轮·续】\n";
    messages.push({
      role: "system",
      content: `${header}${formatInput(turn.input)}\n${turn.text}`,
      contextSource: "builtin-recent",
    });
  }
  messages.push({ role: "user", content });
  return {
    rules: staticRules.length + (activeModulesText?.length ?? 0),
    messages,
    modules: fast ? [] : modules.map((m) => m.id),
  };
}
