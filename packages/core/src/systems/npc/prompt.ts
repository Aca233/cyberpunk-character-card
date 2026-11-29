import type { RuleModule } from "../../kernel/system";
import { behaviorChipLines, cyberwareCatalog } from "../cyberware";
import { currentOutfit } from "./apply";
import { bodyLine, scanTacticalProfile, woundNote } from "./body";
import {
  KNOWN_SOURCE_LABELS,
  type LedgerKind,
  NO_FACTION,
  NO_FACTION_LABEL,
  NPC_UNDECIDED_PREFIX,
  type Npc,
  type NpcState,
} from "./schema";

/** 不在场的人最多列这么多个，最近出场的优先 */
export const OFFSTAGE_LISTED = 20;

/** 本轮输入点到、但上面几组都没列出来的人：最多再补这么多个 */
export const POINTED_LISTED = 8;

/**
 * 一个人在正文里可能被叫的名字：全名、名字的每一段（朱迪·阿尔瓦雷兹 → 朱迪、阿尔瓦雷兹）、外号。
 * 不足两个字的不算，免得短名字在长文里到处误命中。
 */
export function npcNamesOf(n: Pick<Npc, "name" | "alias">): string[] {
  const parts = n.name.split(/[·・\s]/);
  return [...new Set([n.name, ...parts, n.alias ?? ""])].filter((s) => [...s].length >= 2);
}

/** 这段文字里提到了哪些有卡人物 */
export function mentionedNpcs(text: string, npcs: readonly Npc[]): Npc[] {
  const input = text.trim();
  if (!input) return [];
  return npcs.filter((n) => npcNamesOf(n).some((name) => input.includes(name)));
}

/** 人物卡上人情和仇的写法；给模型看，所以写「玩家角色」，不写「你」 */
const LEDGER_CARD_LABELS: Readonly<Record<LedgerKind, string>> = {
  owesYou: "欠玩家角色人情",
  youOwe: "玩家角色欠的人情",
  grudge: "记玩家角色的仇",
};

export const npcRules: RuleModule<NpcState> = {
  id: "npcs",
  title: "人物",
  commands: [
    "npc",
    "npcUpdate",
    "meet",
    "memory",
    "npcDeath",
    "doing",
    "relation",
    "npcOutfit",
    "tie",
    "ledger",
    "ledgerSettle",
    "learn",
    "npcHurt",
    "npcHeal",
    "npcGear",
    "npcChrome",
    "npcHumanity",
    "npcScan",
    "npcCompanion",
  ],
  when: () => true,
  judge: `- 对话、说服、谈判、套话看对方当下处境、利益诉求、底线、人情债与实际筹码：触到底线或没有足以打动对方的条件就不会答应，不靠数值公式决定。
- 人物未卸防前藏着的核心秘密只有你知道，可用于判断对方会不会说漏嘴或顺水推舟，不直接写进玩家可见摘要。
- 有卡的人能做什么看卡上的体格、装备、义体与伤势：重伤或残缺做不了剧烈动作，没装接入仓的人破不了子网，倒下了什么也做不了。
- 标了「同行中」的人正跟玩家一起行动：其装备、义体、专长与伤势是现场真实的协同条件，玩家对其下达调度或分工按其实际能力、状态与立场裁决；关系紧张或拿对方当炮灰时对方会拒绝或翻脸。
- 按每个人自己的防护、位置与已发生后果分别判断生死；只有确认同行者本轮已经遭遇不可挽回的致命后果，才将其人物 id 记入 ruling.npcDeaths。主角的 harm 只写主角风险，不因同伴出事而提高。
- 死了的人不再出场。`,
  narrate: `- 每轮的【人物】里列着已有人物卡的人：在场的带完整的卡，不在场的只有一行。诉求、底线和秘密是幕后设定，玩家只能知道有实际来源或已揭露的内容。
- 演人物时照卡上的说话方式和样本写，口吻前后一致；样本只是参考，不照搬原句。对方对你冷热如何看卡上的态度、关系、人情与仇怨，能不能谈成看诉求和底线。
- 写人物的样子照卡上的「长相」和「现在穿」：长相不会变，穿着只在正文里真的换了衣服时才变，前后一致，不要每次见面换一身。
- 人物后面括号里的「势力」带着这个组织现在对玩家的态度：没打过交道的成员先按组织的态度对待玩家（敌对的提防、盘问、找茬，见面就打的直接动手，友好的给方便、递消息，自己人当兄弟）；打过交道的按两人过往交情，但仍会顾忌组织的立场，当着同伙的面更要表态。言谈和细节里自然带出自己是哪家的人：帮派的颜色和黑话、公司的工牌和腔调、警察的警徽。
- 要写新人物之前，先看【人物】里「这一带的老面孔」、「不在场」和「本轮点到的人」有没有合适的能用；同一个酒保、总被撞见的混混、上次放走的人可以反复出现，优先让他们重新出场，不要另起炉灶。
- 会再出现、或者推动剧情的配角（递货的、接头的、要玩家角色跟着走的、开口谈条件的），让他在正文里自报名字或外号，或者由旁人叫出来；擦肩而过的路人不用起名。
- 重要新人物或尚未定型的旧识首次正式出场时，身份、外貌、穿着、随身装备、义体与说话方式应互相一致；夜之城人物通常带有符合身份与财力的常见基础或专业义体（纯肉身属少数特例），按这个人的工作、财力和行事方式自然呈现，不套职业模板，不为介绍人物而额外安排动作或秘密揭露；后续沿用已经确立的事实。
- 【帮派与公司据点的常态电子战编组】：虎爪帮、漩涡帮、巫毒帮、幽冥犬与所有公司安保/高危委托据点绝不是全员裸奔的纯枪手靶子——设计据点守卫、交火小队或幕后看场时，应自然包含本地子网防火墙、配「自我 ICE」或接地/防火镀层的头目与重装打手，以及至少 1 名坐镇监控室/暗处或随队联线的敌方网络黑客（配接入仓），让黑客玩法真正遇到破冰、反追踪与黑客对垒。
- 承诺、人情、冲突这类以后会被提起的事，让人物记着、以后提起。死了的人不再出场，也不会发消息。
- 人物有自己的日子，不是为玩家角色存在的：见面时先带着他自己的事来（刚碰上的麻烦、心情、手上正忙的活），会主动提起「最近」和「这段时间的经历」里的事，会提起「共同记忆」里的旧事、翻旧账、兑现或追问承诺；有自己的事要忙时会拒绝、改约、让玩家等，不随叫随到。交情与信任要看得出变化：熟了说话更随便、开玩笑、说点心里话，生分了客气、冷淡、话少。
- 标了「同行中」的人正跟玩家角色一起行动（搭档干活、护送、同行转场）：照其性格、装备与伤势自然参与掩护、配合、吐槽或分工；失手吃亏或受伤算在对方自己身上，不替玩家做决定；若谈崩、有急事或分道扬镳则分开各自行动。
- 人物之间也认识：卡上的「认识的人」只说明关系，不是共享消息的网络。熟人出事后，先看他是否亲历、接到通信或听见传闻，以及消息何时能到；没有来源就仍不知道，可以主动打听。收到的说法可能滞后或有误，不自动等于幕后真相；标了「暗地里」的关系不当着外人提。
- 卡上的「最近」是这个人在屏幕外的近况，后续行动须接续已有进展。时间大段跳过时，有前因的离屏事件可以继续发展；只有新闻、传闻、通信或本人告知确实到达时，才进入玩家的知情范围，不替玩家做事。
- 卡上的「玩家角色知道」是玩家角色已经知道的这个人的事；角色只按这些和亲眼看到的说话行事，没打听过的身份、来历、秘密不能写成角色知道。
- 卡上的「身体状态」写着这个人的伤势、装备、义体与人性状态：照着真实装备和伤势写他的本事与极限。人性状态只有你知道，不直接报术语；开始下滑时只从言行里透出征兆（手抖、说话变冷、嗑药、对义体着魔），严重时甚至失控。`,
  /** 判断阶段：已有的 NPC 列表只保留事实核对，不再打印冗长的建卡指导与纯演出文案 */
  text: `- 【人物】里列出的所有人（在场、老面孔、不在场、本轮点到的人）都已有卡：出场或换地点写 meet（附当前 location），**严禁对已有卡人物再发 npc 建卡**（撞 id 会导致整组事件作废）。
- 所有修改已有卡的指令（meet / npcUpdate / memory / learn / doing / relation / ledger / npcHurt 等），其 id **必须填目标人物卡本身的 id**（如 royce、yoko-tsuru），禁止自造事件 slug；不同人物的 memory/learn 拆成独立事件组。
- 新人物仅在有实质互动或推动剧情（交谈、交易、递货、接头、冲突、开条件）时当场用 npc 建卡（没名字先用正文称呼如「兜帽男」），背景路人不建卡；人物离开当前现场去往别处时用 doing 更新动向与 location。
- 用 npc 建卡须立丰满：faction 填势力 id（无写 none）；look 写 2–3 个不变体貌记忆点，outfit 写当前衣着装备（换装才发 npcOutfit）；voice 与 samples 写口吻和 1–3 句示范台词；want/limit 具体到人/钱/规矩，常驻/关键人物补 secret（仅幕后，勿同步发 learn）；body 按身份财力从【物品表】/【义体表】选真实衣着装备与 1–3 件常见义体（帮派头目/公司特勤/重装打手配 self-ice、接地/防火镀层；据点敌方黑客配对应接入仓与 self-ice；明确无植入才留空）。
- 非原作人物标有「档案未定型」或长相/说话「还没定」时，首次正式出场用 npcUpdate 一次定型（含 body）；已定型人物装备义体只用 npcGear / npcChrome 增减；原作人物（canon）不发 npcUpdate。
- 人物无好感数值，按实际事件记账：值得记住的承诺/帮忙/冲突写 memory；欠/结人情与仇怨写 ledger（了结用 ledgerSettle 填编号）；实质关系变化写 relation；正文透出的近况/动向写 doing；两人间新揭示或变化的关系写 tie（暗地关系 open:false）；大到组织会知晓的杀/救/羞辱同步发 faction。
- 知情边界：learn 只记玩家通过亲历/听闻/传闻/扫描新获知的事（卡上已有的不重记）；明确听说或发现死讯才加 death:true，不能仅因本轮提及就公开离屏死亡。角色间关系不自动共享消息。
- 伤势与生死：受伤写 npcHurt（重伤需医疗与恢复，不随切场自愈），治疗写 npcHeal，死亡写 npcDeath（同行者死亡须经本轮 npcDeaths 确认）；交战中已登记敌人倒下/死亡/逃走另发 combat foe；玩家扫描人物写 npcScan。
- 装备与同行：NPC 获得/丢失武器衣物发 npcGear（商店买卖由 trade 自动入店库存，不给店主另发 npcGear），装拆义体发 npcChrome（玩家出钱买装备/分账同步发 money）。仅明确结伴同行/护送/同车转场时写 npcCompanion（following:true），一旦分开、留守或告别须发 following:false。
- 神经症状：出现实际症状发 npcHumanity affect，真实缓解发 recover 引用 symptomId；已死人物不再出场或发消息。`,
};

export const adultServicesRules: RuleModule<NpcState> = {
  id: "adult-services",
  title: "夜之城色情生态与行为芯片",
  commands: ["npcBehavior"],
  when: (state, input) =>
    /性偶|玩偶|云顶|丽姿|莫克斯|扭扭街|成人|性工作|行为芯片|安全词|芯片接管|亲密|预约|\bR18\b/i.test(
      input.text,
    ) ||
    Object.values(state.npcs).some(
      (person) =>
        person.met &&
        (/性偶|性工作|玩偶|成人服务|超梦/.test(person.role) || person.behaviorChips !== undefined),
    ),
  judge: `- 成人服务只发生在已明确成年的参与者之间；夜之城分三层生态：扭扭街（清醒肉身性偶，无行为芯片，靠本人真实反应与口头谈价）、丽姿酒吧（莫克斯帮护持的感官超梦夜店，主打定制超梦与地下室调校，不搞强制玩偶托管）、云顶（H8 虎爪帮控制的玩偶屋，前台扫神经网络匹配，包厢内靠行为芯片托管且受虎爪帮保安与黑客控制）。
- 行为芯片（doll-behavior-chip）统一四态（off 清醒 / doll 玩偶托管 / protocol 改装协议 / glitch 故障被骇）：没有装芯片的人不会被接管；玩偶托管只利用前台/现场实际取得的数据，不读心；安全词可随时打断托管退回 off。
- 付款、芯片托管反应与本人清醒意愿彼此独立；本人拒绝、改约或中止须按实际发生处理。改装协议（如武术、礼仪、伪装等）在激活时提供真实动作/表现条件，高强度或长时间运行可能引发自我抽离类神经症状，且容易遭敌方黑客远程干扰。`,
  narrate: `- 区分三层场所气质与本人清醒度：扭扭街直白烟火气、丽姿霓虹迷幻且有人情护短、云顶精致梦幻却带着商业监控与记忆断层的凉意。普通聊天、消费、熟客来往与私人亲密都可平静收场，不强塞任务、危机或好感奖励。
- 明确区分清醒本人（off）与玩偶托管（doll）：托管切回 off 时若芯片无事后回忆，本人对托管期间的对话与细节断片；本人查过设备日志只知道日志文字，不等于恢复亲历感受。`,
  text: `- 店内服务消费直接走 trade（service:adult-service 或 bd-session），需要跟踪正在进行的体验时用 commerce.service（start/pause/resume/finish/exit）。询价不扣款，付款不自动切换芯片模式。
- 真实芯片操作写 npcBehavior（NPC）或 cyberware.behavior（玩家）：mode 填 off / doll / protocol（须写 protocol 协议名）/ glitch。安全词或中途打断托管切回 off；托管中设备确实留下摘要才 log，清醒后本人实际查阅才 review。
- 处于 doll 断片态时，禁止把托管过程记入本人 memory；恢复清醒后只有通过 source:"told" 或已查阅的 source:"log" 才进入本人所知。`,
};

export interface Stage {
  /** 玩家角色所在的地点 id */
  readonly location: string | null;
  /** 当前场景开始的游戏时间；这一场里出过场的人算在场 */
  readonly sceneStartedAt: number;
  /** 地点 id 所在的城区；查不到是 undefined。不传就不分「这一带的老面孔」 */
  readonly districtOf?: ((location: string) => string | undefined) | undefined;
  /** 内容数据（物品表、义体表）和此刻的游戏时间；都传了才写「身体」和伤势 */
  readonly data?: Readonly<Record<string, unknown>> | undefined;
  readonly now?: number | undefined;
  readonly input?: string | undefined;
  /** 补列已有卡人物时检索的文本；未提供时只检索玩家输入。 */
  readonly mentionText?: string | undefined;
  /** 当前提示词阶段；非 extract 时不输出指令名 */
  readonly stage?: "judge" | "narrate" | "extract" | undefined;
  /**
   * 势力 id 换成「名字，对玩家什么态度」：
   * 由组合层按势力表和势力态度给，人物系统不引势力系统；不传只写 id
   */
  readonly factionOf?: ((faction: string, npcId?: string) => string | undefined) | undefined;
}

/** 「这一带的老面孔」最多列这么多个，见过的、最近出场的优先 */
export const LOCALS_LISTED = 8;

export function onStage(npc: Npc, stage: Stage): boolean {
  if (!npc.alive) return false;
  if (npc.following) return true;
  if (stage.location !== null && npc.location !== null && npc.location !== stage.location) {
    return false;
  }
  if (stage.location !== null && npc.location === stage.location) return true;
  // 只有玩家或人物地点未知时，才按本场最近一次见面时间回退判断
  if (stage.location !== null && npc.location === null) return false;
  return npc.lastSeenAt !== null && npc.lastSeenAt >= stage.sceneStartedAt;
}

/** 所属势力（用户 2026-10-31："npc加个所属势力 没有就填无"）：写势力 id，模型写 faction 指令时对得上 */
function factionNote(npc: Npc, stage: Stage): string {
  const detail = stage.factionOf?.(npc.faction, npc.id);
  if (npc.faction === NO_FACTION) {
    return detail ? `势力${NO_FACTION_LABEL}（${detail}）` : `势力${NO_FACTION_LABEL}`;
  }
  return detail ? `势力 ${npc.faction}（${detail}）` : `势力 ${npc.faction}`;
}

function label(npc: Npc, stage: Stage): string {
  return `${npc.name}${npc.alias ? `（外号${npc.alias}）` : ""}［${npc.id}，${npc.pronoun}，${factionNote(npc, stage)}］`;
}

/**
 * 卡上的「认识的人」（用户 2026-10-31："npc也有自己的生活，也有认识的npc"）：名字、id、一句关系，
 * 关系不是获知渠道；死亡是幕后世界事实，不能自动算作这个 NPC 或玩家已知。
 */
function tiesNote(npc: Npc, npcs: NpcState["npcs"]): string | undefined {
  if (npc.ties.length === 0) return undefined;
  return npc.ties
    .map((t) => {
      const other = npcs[t.id];
      const name = other?.name ?? t.id;
      const marks = [
        ...(other && !other.alive ? ["幕后事实：已死；此人是否获知须看已有目击或消息来源"] : []),
        ...(t.open ? [] : ["暗地里"]),
      ];
      return `${name}［${t.id}］：${t.text}${marks.length > 0 ? `（${marks.join("，")}）` : ""}`;
    })
    .join("；");
}

/** 卡上的长相和现在穿的；没有穿着（旧卡衣着还写在 look 里）时照旧写一行「外貌」 */
function appearanceLines(npc: Npc): string[] {
  const wearing = currentOutfit(npc);
  return wearing === undefined
    ? [`  外貌：${npc.look}`]
    : [`  长相：${npc.look}`, `  现在穿：${wearing}`];
}

/** 用纯事实概括不在场人物与玩家的当前关系，不依赖任何好感数字 */
export function relationBrief(npc: Pick<Npc, "relation" | "ledger" | "memories">): string {
  const parts: string[] = [];
  if (npc.relation?.text) parts.push(npc.relation.text);
  const open = npc.ledger.filter((e) => e.settledAt === null);
  const owesYou = open.filter((e) => e.kind === "owesYou").length;
  const youOwe = open.filter((e) => e.kind === "youOwe").length;
  const grudges = open.filter((e) => e.kind === "grudge").length;
  if (grudges > 0) parts.push(`记仇 ${grudges} 笔`);
  if (owesYou > 0) parts.push(`欠玩家人情 ${owesYou} 笔`);
  if (youOwe > 0) parts.push(`玩家欠他人情 ${youOwe} 笔`);
  if (parts.length === 0 && npc.memories.length > 0) {
    parts.push(`共同经历 ${npc.memories.length} 件`);
  }
  return parts.length > 0 ? parts.join("，") : "交情尚浅";
}

function fullCard(npc: Npc, stage: Stage, npcs: NpcState["npcs"] = {}): string {
  const isExtract = stage.stage === "extract";
  const isJudge = stage.stage === "judge";
  const isNarrate = !isExtract && !isJudge;
  const unfinalized =
    !npc.canon &&
    (npc.look.startsWith(NPC_UNDECIDED_PREFIX) || npc.voice.startsWith(NPC_UNDECIDED_PREFIX));
  const unfinalizedHeader =
    isExtract && unfinalized ? "；【档案未定型：需 npcUpdate 补全外貌、代词、口吻与 body】" : "";

  const lines = [
    `- ${label(npc, stage)} ${npc.role}${npc.following ? "；【同行中】" : ""}${npc.met ? "" : "；还没见过玩家角色"}${unfinalizedHeader}`,
  ];

  // 正文阶段给完整演出卡（长相、说话、台词样本、生平底色）；判断与抽取只保留当前穿着供裁决与换装核对
  if (isNarrate) {
    // 长相和穿着分两行（用户定的，2026-11-02："长相 + 当前穿着"）；旧卡没拆时只有一行外貌
    lines.push(...appearanceLines(npc), `  说话：${npc.voice}`);
    if (npc.samples.length > 0) {
      lines.push(`  样本：${npc.samples.map((s) => `「${s}」`).join(" ")}`);
    }
    if (npc.bio) {
      lines.push(`  生平与底色（幕后人物资料，不等于玩家已知）：${npc.bio}`);
    }
  } else if (isExtract) {
    const wearing = currentOutfit(npc);
    if (wearing !== undefined) lines.push(`  现在穿：${wearing}`);
  }

  // 诉求、底线、中间人做派供正文演戏与判断裁决/潜台词便笺使用；抽取只记已发生事实，不需要幕后动机
  if (!isExtract) {
    lines.push(`  诉求：${npc.want}`, `  底线：${npc.limit}`);
    if (Array.isArray(stage.data?.fixerTemperaments)) {
      const alias = npc.id === "mr-hands" ? "hands" : npc.id;
      const temp = (
        stage.data.fixerTemperaments as readonly {
          readonly id: string;
          readonly preferredStyle: string;
          readonly taboo: string;
        }[]
      ).find((t) => t.id === npc.id || t.id === alias);
      if (temp) {
        lines.push(`  中间人做派：偏好「${temp.preferredStyle}」；忌讳「${temp.taboo}」`);
      }
    }
  }

  if (npc.age !== undefined || npc.adult !== undefined || npc.entity !== undefined) {
    lines.push(
      `  已定身份事实：${npc.age !== undefined ? `${npc.age} 岁；` : ""}${npc.adult === true ? "已确认成年；" : npc.adult === false ? "未成年；" : ""}${npc.entity === "human" ? "真人" : npc.entity === "synthetic" ? "合成人" : npc.entity === "robot" ? "机器人" : "实体身份未补定"}。这些事实不代表玩家已全部获知。`,
    );
  }

  // 幕后秘密仅提供给判断（潜台词/泄密裁决）与正文（人物演出）；抽取阶段隐藏，彻底杜绝把未揭露秘密错记为玩家已知
  if (!isExtract && npc.secret) {
    lines.push(
      `  幕后秘密（仅幕后参考，不等于玩家或其他 NPC 已知；无目击/证据/对方主动吐露绝不公开）：${npc.secret}`,
    );
  }

  if (stage.data !== undefined && stage.now !== undefined) {
    lines.push(`  ${bodyLine(npc, stage.data, stage.now, stage.stage)}`);
    if (npc.vitals?.scannedAt !== undefined && npc.vitals.scannedAt !== null) {
      if (isExtract) {
        lines.push("  【玩家已用义眼扫描此人】");
      } else {
        const tactical = scanTacticalProfile(npc, stage.data, stage.now);
        lines.push(
          `  【玩家已用义眼扫描此人】玩家已掌握其植入体配置、威胁档次（${tactical.threatLabel}）与骇入条件（${tactical.netLabel}）${tactical.tips.length > 0 ? `；实战情报：${tactical.tips.join("；")}` : ""}。玩家针对这些已扫出的义体、护甲弱点、旧伤或无 ICE 缺口采取行动、骇入或交涉施压时，直接享有确切情报与先手优势。`,
        );
      }
    }
    lines.push(
      ...behaviorChipLines(
        npc.body?.cyberware ?? [],
        npc.behaviorChips,
        cyberwareCatalog(stage.data),
        stage.input,
      ).map((line) => `  ${line}`),
    );
  }
  if (npc.relation) lines.push(`  关系：${npc.relation.text}`);
  const ties = tiesNote(npc, npcs);
  if (ties) lines.push(`  认识的人：${ties}`);
  if (npc.known.length > 0) {
    lines.push(
      `  玩家角色知道：${npc.known.map((k) => `${k.text}（${KNOWN_SOURCE_LABELS[k.source]}）`).join("；")}`,
    );
  }
  const open = npc.ledger.map((e, i) => ({ e, n: i + 1 })).filter(({ e }) => e.settledAt === null);
  if (open.length > 0) {
    lines.push(
      `  人情和仇：${open.map(({ e, n }) => `${n}. ${LEDGER_CARD_LABELS[e.kind]}：${e.text}`).join("；")}`,
    );
  }
  if (npc.memories.length > 0) lines.push(`  共同记忆：${npc.memories.join("；")}`);
  if (npc.doing) lines.push(`  最近：${npc.doing.text}`);
  if (isNarrate) {
    const earlier = npc.timeline.slice(0, -1).map((t) => t.text);
    if (npc.past || earlier.length > 0) {
      lines.push(
        `  这段时间的经历：${[...(npc.past ? [npc.past.text] : []), ...earlier].join("；")}`,
      );
    }
  }
  return lines.join("\n");
}

function oneLine(npc: Npc, stage: Stage): string {
  if (!npc.alive) {
    const off = npc.offscreenDeath;
    if (off !== null && off.knownAt === null) {
      const tail =
        stage.stage === "extract"
          ? "正文里让玩家听说死讯或发现死亡时写 learn（death:true）"
          : "在玩家亲耳听说或亲眼撞见之前，不要写成玩家角色已知";
      return `- ${label(npc, stage)} ${npc.role}；在玩家没看着的地方死了（${off.cause}），玩家角色还不知道；${tail}`;
    }
    return `- ${label(npc, stage)} ${npc.role}；已死`;
  }
  const unfinalized =
    !npc.canon &&
    (npc.look.startsWith(NPC_UNDECIDED_PREFIX) || npc.voice.startsWith(NPC_UNDECIDED_PREFIX));
  const unfinalizedTag = !unfinalized
    ? ""
    : stage.stage === "extract"
      ? "；【档案未定型：正式出场时需 npcUpdate 补全外貌、代词、口吻与 body】"
      : "；【外貌与说话口吻尚未定型，首次照面时按身份与经历自然定下来】";
  if (!npc.met) {
    return `- ${label(npc, stage)} ${npc.role}；还没见过${npc.location ? `，常在 ${npc.location}` : ""}${unfinalizedTag}`;
  }
  const wound =
    stage.data !== undefined && stage.now !== undefined
      ? woundNote(npc, stage.data, stage.now)
      : undefined;
  const hurt = wound ? `；${wound}` : "";
  const doing = npc.doing ? `；最近：${npc.doing.text}` : "";
  return `- ${label(npc, stage)} ${npc.role}；关系：${relationBrief(npc)}${npc.location ? `，最后在 ${npc.location}` : ""}${hurt}${doing}${unfinalizedTag}`;
}

/** 玩家角色所在的城区；不在地点表里、或者没传 districtOf 时是 undefined */
function stageDistrict(stage: Stage): string | undefined {
  if (stage.location === null || !stage.districtOf) return undefined;
  return stage.districtOf(stage.location);
}

/** 不在场、活着、常在或最后出现在这个城区的人：写新人物前先看能不能用他们 */
export function localFaces(state: NpcState, stage: Stage): Npc[] {
  const district = stageDistrict(stage);
  if (district === undefined || !stage.districtOf) return [];
  const districtOf = stage.districtOf;
  return Object.values(state.npcs)
    .filter((n) => n.alive && !onStage(n, stage))
    .filter((n) => {
      const places = [n.location ?? n.home, ...(n.hangouts ?? [])];
      return places.some(
        (where) => where !== null && where !== undefined && districtOf(where) === district,
      );
    })
    .sort((a, b) => Number(b.met) - Number(a.met) || (b.lastSeenAt ?? -1) - (a.lastSeenAt ?? -1))
    .slice(0, LOCALS_LISTED);
}

/** 给模型看的【人物】：在场的人带完整的卡，这一带的老面孔和其余的人每人一行 */
export function castSection(state: NpcState, stage: Stage): string {
  const all = Object.values(state.npcs);
  if (all.length === 0) return "还没有人物卡。";
  const here = all.filter((n) => onStage(n, stage));
  const locals = localFaces(state, stage);
  const localIds = new Set(locals.map((n) => n.id));
  const away = all
    .filter((n) => !onStage(n, stage) && !localIds.has(n.id))
    .sort((a, b) => (b.lastSeenAt ?? -1) - (a.lastSeenAt ?? -1))
    .slice(0, OFFSTAGE_LISTED);
  // 输入或定稿正文里点到的人补列出来：卡池很大时不在场的人会被截断，漏列会让模型给已有卡的人另建卡，
  // 建卡撞 id 让整场事件连坐回滚（用户 2026-11-28："事件 jackie-holo-call 未生效：已经有 id 为 jackie 的人物卡"）
  const listed = new Set([...here, ...locals, ...away].map((n) => n.id));
  const pointed = mentionedNpcs(stage.mentionText ?? stage.input ?? "", all)
    .filter((n) => !listed.has(n.id))
    .slice(0, POINTED_LISTED);
  const line = (n: Npc) => oneLine(n, stage);
  const parts: string[] = [];
  parts.push(
    here.length > 0
      ? `在场：\n${here.map((n) => fullCard(n, stage, state.npcs)).join("\n")}`
      : "在场：没有有卡的人。",
  );
  if (locals.length > 0) {
    parts.push(
      `这一带（${stageDistrict(stage)}）的老面孔，要写新人物前先看能不能让他们出场：\n${locals.map(line).join("\n")}`,
    );
  }
  if (away.length > 0) parts.push(`不在场：\n${away.map(line).join("\n")}`);
  if (pointed.length > 0) {
    parts.push(
      `本轮点到的人（都已有卡，出场写 meet，不要再 npc 建卡）：\n${pointed.map(line).join("\n")}`,
    );
  }
  return parts.join("\n");
}
