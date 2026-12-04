import { z } from "zod";
import {
  NpcCreateBodyCyberwareDefsSchema,
  NpcCreateBodyItemDefsSchema,
  NpcCreateBodySymptomsSchema,
} from "./shared";

/** 模型语义协议的显式定义；不导入领域指令或运行时注册表。 */
export const SocietySemantics = {
  "npc.create": z
    .strictObject({
      age: z.number().int().min(0).max(200).describe("已经确立的年龄，不明时不猜").optional(),
      adult: z.boolean().describe("已经确认成年与否；成人服务前必须确立，不由职业推断").optional(),
      entity: z
        .enum(["human", "synthetic", "robot"])
        .describe("真实身份；真人、合成人与机器人不因同叫性偶而混同")
        .optional(),
      name: z.string().min(1).max(20),
      alias: z
        .string()
        .min(1)
        .max(20)
        .describe("外号或简称（如老维、蝎子、小刀）；没有或还不知道可不写")
        .optional(),
      pronoun: z.string().min(1).max(4).describe("代词：他、她、TA"),
      portraitId: z
        .string()
        .trim()
        .min(1)
        .max(120)
        .nullable()
        .describe(
          "从【NPC 可用肖像目录】选择与正文已定性别、年龄、长相最接近的图片 id；非真人或明确未成年者填 null。图片不改变职业、装备、义体或真实年龄",
        ),
      role: z
        .string()
        .min(1)
        .max(64)
        .describe("具体身份或行当，例如「漩涡帮改枪匠」「虎爪帮外围收账人」「独立情报掮客」"),
      faction: z
        .string()
        .min(1)
        .describe(
          "所属势力：势力 id（和 faction 指令一致，如 maelstrom、tyger-claws、arasaka）；无势力写 none",
        )
        .optional(),
      circle: z.enum(["fixers", "merc", "gang", "nomad", "corpo", "service", "celeb"]).optional(),
      look: z
        .string()
        .min(1)
        .max(260)
        .describe(
          "不会随换衣变的体貌：身形骨架、年龄质感、发型疤痕、纹身、外露义体或小习惯动作，至少 2–3 个具体记忆点",
        ),
      outfit: z
        .string()
        .min(1)
        .max(160)
        .describe("现在穿什么：上衣、裤鞋、徽章饰物、明面挎着的枪或工具包；别混进 look")
        .optional(),
      voice: z
        .string()
        .min(1)
        .max(240)
        .describe("说话方式：语速停顿、音色腔调、口癖黑话、社交面具与被踩痛处时的语气变化"),
      samples: z
        .array(z.string().min(1).max(150))
        .max(5)
        .describe(
          "1–3 句符合身份的示范台词，只定口吻不照搬（正文说过原话优先收录，不足按性格补齐）",
        )
        .optional(),
      want: z
        .string()
        .min(1)
        .max(220)
        .describe(
          "具体诉求或当下图谋（写明想从谁手里拿什么、要保谁或脱身什么，别只写「赚钱」「活下去」）",
        ),
      limit: z
        .string()
        .min(1)
        .max(220)
        .describe("绝不跨越的底线或逆鳞（具体到人、规矩或一碰就翻脸的事）"),
      bio: z
        .string()
        .min(1)
        .max(320)
        .describe("过往经历、性格底色与待人习惯（幕后人物资料，不直接透给玩家）")
        .optional(),
      secret: z
        .string()
        .min(1)
        .max(240)
        .describe(
          "暗中瞒着的事、私下交易或致命软肋（只给叙事模型在幕后把握，不直接透给玩家；关键/常驻人物尽量写一条）",
        )
        .optional(),
      home: z
        .string()
        .min(1)
        .describe(
          "常驻地点 id（有固定店面/据点/常混的街区地标时填表内地点 id 或当前 location；流动作战可不写）",
        )
        .optional(),
      hangouts: z
        .array(z.string().min(1))
        .max(4)
        .describe("除常驻地点外的常出没地点 id（如常去的酒吧、街区、诊所）")
        .optional(),
      body: z
        .strictObject({
          gear: z
            .array(z.string().min(1))
            .max(12)
            .describe(
              "建普通新人物时尽量给出实际衣着、随身日用品/工具或有依据的武器，不要只因可省略就留空；按用途、财力和已定事实选物品表稳定 id，和 outfit 对得上，不凭空塞重火力",
            )
            .optional(),
          cyberware: z
            .array(z.string().min(1))
            .max(14)
            .describe(
              "按夜之城常态及人物身份、生计与财力推演的义体表 id：多数新人物配 1–3 件贴合职业/生活、部位错开的常见义体；不要因不确定就默认空。只有正文确立纯肉身、排斥义体或极端拮据等情况才留空",
            )
            .optional(),
          symptoms: NpcCreateBodySymptomsSchema.optional(),
          itemDefs: NpcCreateBodyItemDefsSchema.optional(),
          cyberwareDefs: NpcCreateBodyCyberwareDefsSchema.optional(),
        })
        .describe(
          "新人物卡的建议细节：尽量填写 gear（物品表 id，含衣服、合身穿搭、日常小物/工具及有依据的武器）与 cyberware（义体表 id）；依身份、生计、财力和现场事实选型，不把可选字段理解成一律省略，也不虚构不合适的重装备",
        )
        .optional(),
      location: z.string().min(1).describe("地点 id，和 world 指令用的一致").optional(),
    })
    .describe(
      "新人物建卡：和玩家角色有实质互动（交谈、交易、冲突、人情）或推动剧情（递货、接头、对暗号、开条件）就建；被玩家定向观察、扫描、跟踪或偷听且已成为具体行动目标或线索来源的现场人物也须建卡，不要求先搭话、知道姓名或保证再次出场。name 沿用正文里可区分的称呼（例如「高个子年轻人」）；仅一笔带过的背景路人不建。look、outfit、voice、samples、want、limit、secret 与 body 要趁这一笔立完整，别建成空壳「普通人」",
    ),
  "npc.profile": z
    .strictObject({
      pronoun: z.string().min(1).max(4).describe("代词：他、她、TA").optional(),
      portraitId: z
        .string()
        .trim()
        .min(1)
        .max(120)
        .describe(
          "明确要求更换肖像，或首次定型且原卡尚无肖像时才选择目录中的图片 id；普通润色和换装不改原 portraitId",
        )
        .optional(),
      age: z.number().int().min(0).max(200).describe("已经确立的年龄，不明时不猜").optional(),
      adult: z.boolean().describe("已经确认成年与否；成人服务前必须确立，不由职业推断").optional(),
      entity: z
        .enum(["human", "synthetic", "robot"])
        .describe("真实身份；真人、合成人与机器人不因同叫性偶而混同")
        .optional(),
      alias: z
        .string()
        .min(1)
        .max(20)
        .describe("外号或简称（如老维、蝎子、小刀）；没有或还不知道可不写")
        .optional(),
      role: z
        .string()
        .min(1)
        .max(64)
        .describe("具体身份或行当，例如「漩涡帮改枪匠」「虎爪帮外围收账人」「独立情报掮客」")
        .optional(),
      faction: z.string().min(1).describe("所属势力：势力 id；不属于任何势力写 none").optional(),
      look: z
        .string()
        .min(1)
        .max(260)
        .describe(
          "不会随换衣变的体貌：身形骨架、年龄质感、发型疤痕、纹身、外露义体或小习惯动作，至少 2–3 个具体记忆点",
        )
        .optional(),
      outfit: z
        .string()
        .min(1)
        .max(160)
        .describe("现在穿什么：上衣、裤鞋、徽章饰物、明面挎着的枪或工具包；别混进 look")
        .optional(),
      voice: z
        .string()
        .min(1)
        .max(240)
        .describe("说话方式：语速停顿、音色腔调、口癖黑话、社交面具与被踩痛处时的语气变化")
        .optional(),
      samples: z
        .array(z.string().min(1).max(150))
        .max(5)
        .describe("补入的示范台词 1–3 句，只用来定口吻")
        .optional(),
      want: z
        .string()
        .min(1)
        .max(220)
        .describe(
          "具体诉求或当下图谋（写明想从谁手里拿什么、要保谁或脱身什么，别只写「赚钱」「活下去」）",
        )
        .optional(),
      limit: z
        .string()
        .min(1)
        .max(220)
        .describe("绝不跨越的底线或逆鳞（具体到人、规矩或一碰就翻脸的事）")
        .optional(),
      bio: z
        .string()
        .min(1)
        .max(320)
        .describe("过往经历、性格底色与待人习惯（幕后人物资料，不直接透给玩家）")
        .optional(),
      secret: z
        .string()
        .min(1)
        .max(240)
        .describe(
          "暗中瞒着的事、私下交易或致命软肋（只给叙事模型在幕后把握，不直接透给玩家；关键/常驻人物尽量写一条）",
        )
        .optional(),
      home: z
        .string()
        .min(1)
        .describe(
          "常驻地点 id（有固定店面/据点/常混的街区地标时填表内地点 id 或当前 location；流动作战可不写）",
        )
        .optional(),
      body: z
        .strictObject({
          gear: z
            .array(z.string().min(1))
            .max(12)
            .describe(
              "首次定型时尽量补上与身份、财力相符的衣着和日常/工作随身物；不用为了填栏硬塞武器。使用物品表稳定 id，并与 outfit 一致",
            )
            .optional(),
          cyberware: z
            .array(z.string().min(1))
            .max(14)
            .describe(
              "首次定型时按夜之城常态及人物身份、生计与财力配 1–3 件常见义体；仅正文确立纯肉身、排斥义体或极端拮据时留空，不因字段可选就默认省略",
            )
            .optional(),
          symptoms: NpcCreateBodySymptomsSchema.optional(),
          itemDefs: NpcCreateBodyItemDefsSchema.optional(),
          cyberwareDefs: NpcCreateBodyCyberwareDefsSchema.optional(),
        })
        .describe(
          "旧识首次定型时建议初始化与其身份相称的衣着、随身物与常见义体；已定型后不借此改配",
        )
        .optional(),
    })
    .describe(
      "补全或定型非原作人物卡：用于「还没定」的旧识首次正式出场，或给先前建得简略的非原作人物补写人物资料；body 只用于首次定型。定型后有真实装备变化才用 npcGear / npcChrome。原作人物不用这条",
    ),
  "npc.met": z
    .strictObject({
      location: z.string().min(1).describe("地点 id，和 world 指令用的一致").optional(),
    })
    .describe(
      "已有卡人物本轮明确来到/留在当前现场，或与玩家、同场人物当面互动时记录出场，即使地点未变也要刷新，不要求实质互动；第一次见面或换地点同样用这条。电话、短信、视频、照片、回忆和第三人提及不算现场出场。id 必须是【人物】里有卡的；没卡且符合新人物建卡条件时用 npc 建卡",
    ),
  "npc.memories": z
    .strictObject({
      text: z.string().min(1).max(120),
      source: z
        .enum(["experienced", "told", "log", "phone"])
        .describe(
          "亲历、后来被告知、本人查过的设备日志，或手机私聊记录；行为芯片断片期间不能冒充亲历",
        )
        .optional(),
      device: z.string().min(1).optional(),
      log: z.string().min(1).describe("source:log 引用本人已查阅的稳定日志 id").optional(),
    })
    .describe(
      "记下这个人和玩家角色之间值得记住的事：承诺、人情、冲突、秘密被说破；一句话。id 必须填【人物】里的目标人物 id（如 yoko-tsuru、ozob），不要给记忆条目自造 slug",
    ),
  "npc.death": z
    .strictObject({ reason: z.string().min(1).max(120) })
    .describe(
      "人物实际死亡；死了的人不会再出场。同行者需本轮独立目标裁决 npcDeaths 包含此人物 id，不能用玩家角色的 harm 代替",
    ),
  "npc.doing": z
    .strictObject({
      text: z.string().min(1).max(120),
      location: z
        .string()
        .min(1)
        .describe("可省：他这段时间去了别处时写现在在的地点 id；没挪地方不写")
        .optional(),
    })
    .describe(
      "这个人最近在做什么（换了活、搬去哪、在忙什么、和谁走得近）；一句话，只写正文里透出来的（本人说的、新闻、传闻、消息），会替换掉旧的；人换了地方时写 location",
    ),
  "npc.relation": z
    .strictObject({ text: z.string().min(1).max(120) })
    .describe(
      "关系笔记：一句话写这个人和玩家角色现在的关系（例如「信得过，但还没说过真心话」）；一起扛过事、说过真心话、背叛、被拆穿大谎这类关系真的变了才写，会替换掉旧的",
    ),
  "npc.outfit": z
    .strictObject({ text: z.string().min(1).max(160) })
    .describe(
      "有卡的人换了穿着（换上潜水服、穿了正装赴宴、衣服被打烂换了一件）：一句话写现在穿什么，会替换卡上的「现在穿」；长相不变，不写进来",
    ),
  "npc.tie": z
    .strictObject({
      a: z
        .string()
        .regex(/^[a-z0-9][a-z0-9-]*$/)
        .describe("已有卡人物 id"),
      b: z
        .string()
        .regex(/^[a-z0-9][a-z0-9-]*$/)
        .describe("已有卡人物 id"),
      aToB: z
        .string()
        .min(1)
        .max(120)
        .describe("从 a 的角度写 b 是谁，例如「老搭档，欠他一条命」「前夫」「上家，供货给他」"),
      bToA: z.string().min(1).max(120).describe("从 b 的角度写 a 是谁"),
      open: z
        .boolean()
        .describe("外人看得出来的关系写 true；暗中勾结、私情、卧底这类见不得光的写 false")
        .optional(),
      aPlayerKnown: z
        .boolean()
        .describe(
          "本轮正文中玩家亲眼确认或明确得知 aToB 这段关系时为 true；公开关系、双方见过面或模型读到幕后资料不算获知",
        )
        .optional(),
      bPlayerKnown: z
        .boolean()
        .describe(
          "本轮正文中玩家明确得知 bToA 这段关系时为 true；得知 a 的态度不代表得知 b 的想法，场外新关系为 false",
        )
        .optional(),
      evidence: z.string().min(1).meta({ hideFromModelDoc: true }).optional(),
    })
    .describe(
      "两个有卡的人之间的关系：认识、搭档、亲人、旧情、上下家、结仇；发生变化或玩家新获知时写，会替换对应方向的旧关系。公开性 open 与玩家知情分开；未知真相或未证实传闻不能标玩家已知，传闻另写 learn；和玩家角色的关系写 relation",
    ),
  "npc.ledger": z
    .strictObject({
      kind: z
        .enum(["owesYou", "youOwe", "grudge"])
        .describe(
          "owesYou 对方欠玩家角色人情，youOwe 玩家角色欠对方人情，grudge 对方记玩家角色的仇",
        ),
      text: z.string().min(1).max(120),
    })
    .describe("记一笔人情或仇：帮了大忙、救过命、替人扛了事、结下梁子；一句话写清是什么事"),
  "npc.settledLedgers": z
    .strictObject({
      entry: z.number().int().min(1).describe("【人物】里这个人的人情和仇的第几条"),
      how: z.string().min(1).max(120),
    })
    .describe("了结一笔人情或仇：还了、报了、放下了；how 一句话写怎么了结的"),
  "npc.knowledge": z
    .strictObject({
      text: z.string().min(1).max(120),
      source: z
        .enum(["seen", "self", "told", "rumor", "scan"])
        .describe(
          "seen 玩家角色亲眼看到，self 本人说的，told 别人说的，rumor 传闻、新闻，scan 扫描",
        ),
      death: z.boolean().describe("本条明确得知此人已经死亡时写 true；普通情报不写").optional(),
    })
    .describe(
      "玩家角色得知了有卡的人的一件事（身份、来历、去向、和谁有来往）：正文里真的透出来才写，一句话，写玩家角色以为的样子；对方骗人的话照骗的写，传闻照传的写。id 必须填【人物】里的目标人物 id（如 royce），不要给情报条目自造 slug",
    ),
  "npc.injuries": z
    .strictObject({
      part: z
        .enum(["head", "face", "chest", "belly", "left-arm", "right-arm", "left-leg", "right-leg"])
        .describe(
          "受伤部位（head、face、chest、belly、left-arm、right-arm、left-leg、right-leg 之一），打中哪就写哪",
        )
        .optional(),
      tier: z
        .enum(["graze", "heavy", "lethal"])
        .describe("graze 擦伤，heavy 重伤，lethal 致命；和玩家的伤害档一样"),
      reason: z.string().min(1).max(120).describe("具体怎么伤的、用了什么家伙"),
    })
    .describe(
      "有卡的人受了伤（打斗里中枪挨刀、出事故）：写明 part 部位、tier 档位和 reason 致伤经过；记入具体伤势明细；伤势已经综合装备防护与实际击中位置，不再重复减伤。致命伤需急救，死亡另写 npcDeath",
    ),
  "npc.healing": z
    .strictObject({
      how: z
        .enum(["rest", "maxdoc", "ripperdoc"])
        .describe("rest 休整了一阵，maxdoc 用了治疗品，ripperdoc 找义体医生治好了"),
      reason: z.string().min(1).max(120).optional(),
    })
    .describe(
      "有卡的人得到真实治疗：rest 仅休整不清空创口；maxdoc 缓解不适；ripperdoc 稳定伤势并开始恢复，重伤不会随切场自动好",
    ),
  "npc.gear": z
    .strictObject({
      action: z.enum(["add", "remove"]),
      item: z.string().min(1).describe("物品表里的 id"),
    })
    .describe(
      "有卡的人的装备与随身物品发生变化：拿到新武器、换穿/脱下衣服、收下或递出药剂工具等物品、丢了东西；最多 12 件。玩家角色给他买的，同时写 money 扣钱",
    ),
  "npc.cyberware": z
    .strictObject({
      action: z.enum(["install", "remove"]),
      cyberware: z.string().min(1).describe("义体表里的 id"),
    })
    .describe(
      "有卡的人装上或拆掉一件义体；最多 14 件，仅按物理互斥组约束（主接入仓限 1、脊柱加速/狂暴限 1 二者可双装、主义眼限 1、重型臂部武装限 2 可左右混搭、腿部主驱/全覆表皮主甲/全身义体 FBC/核心亲密义体各限 1，其余感官/时尚/暗格/工具等不限件数）；触发物理互斥时会换下同组最早装的那件；安装本身不自动生成神经症状。玩家角色出钱装的，同时写 money 扣钱",
    ),
  "npc.neural": z
    .strictObject({
      action: z.enum(["affect", "recover"]),
      symptomId: z.string().min(1),
      stage: z.enum(["detached", "unstable", "edge", "crisis"]).optional(),
      symptom: z.string().min(1).optional(),
      reason: z.string().min(1).max(160),
    })
    .describe(
      "记录有卡人物实际的神经症状与诱因，或恢复已有症状；symptomId 稳定不变，不能按义体数量或道德行为扣分",
    ),
  "npc.scan": z
    .strictObject({})
    .describe(
      "玩家角色用义眼扫描了有卡的人（打斗里扫描有卡敌人也写这条）：之后人物档案能看到他的身体状况、装备、显眼的义体和人性阶段",
    ),
  "npc.behavior": z
    .strictObject({
      device: z.string().min(1).describe("实际已安装的行为芯片型号 id（如 doll-behavior-chip）"),
      action: z.enum(["mode", "log", "review"]),
      mode: z
        .enum(["off", "doll", "protocol", "glitch"])
        .describe("四态切换：off 清醒、doll 玩偶托管、protocol 改装协议、glitch 芯片故障/被骇")
        .optional(),
      protocol: z
        .string()
        .min(1)
        .max(120)
        .describe("mode=protocol 时写入当前刷入的协议名或芯片（如格斗/潜行/情绪屏蔽协议）")
        .optional(),
      carrier: z.string().min(1).describe("可选：驱动该协议的外置行为协议芯片载体 id").optional(),
      log: z.string().min(1).describe("一段实际设备摘要的稳定 id；重复记录不改原文").optional(),
      text: z.string().min(1).max(240).describe("实际记录到的摘要，不写未取得的想法").optional(),
      reason: z.string().min(1).max(240).describe("可选：触发切换或故障的具体原因").optional(),
    })
    .describe(
      "已装行为芯片人物的四态切换（off/doll/protocol/glitch）、设备摘要（log）或本人查阅（review）。扭扭街等未装行为芯片的普通从业者不可启用；清醒意愿、玩偶托管反应、改装协议与本人亲历分别处理。",
    ),
  "npc.companion": z
    .strictObject({
      following: z.boolean().describe("true 开始与玩家同行；false 分开、留守或各自行动"),
      reason: z.string().min(1).max(120).describe("同行或分开的原因").optional(),
    })
    .describe(
      "标记有卡人物是否正与玩家结伴同行：仅在明确一起转场、同车出行或护送时设 following:true（同一地点短暂碰面/交易/交谈不设）；只要分开、告别、留守、任务交接完或玩家独自离开，务必设 following:false",
    ),
  "factions.faction": z
    .strictObject({
      action: z
        .enum(["stance", "join", "rank", "leave", "strike", "clearStrike", "wing", "turf"])
        .optional(),
      id: z.string().min(1),
      attitude: z.enum(["kos", "hostile", "neutral", "friendly", "family"]).optional(),
      rank: z.string().min(1).max(24).optional(),
      betrayal: z.boolean().optional(),
      sponsor: z.string().min(1).optional(),
      byNpc: z.string().min(1).optional(),
      wing: z.string().min(1).optional(),
      ruling: z.string().min(1).optional(),
      leaderNpc: z.string().min(1).optional(),
      district: z.string().min(1).optional(),
      turfChange: z.enum(["contest", "gain", "lose"]).optional(),
      rival: z.string().min(1).optional(),
      leadNpc: z.string().min(1).optional(),
      reason: z.string().min(1).max(80),
    })
    .describe(
      "势力态度、成员归属、帮规、内部派系与地盘争夺：默认 action:'stance'（改态度，须填 attitude：kos/hostile/neutral/friendly/family，一次最多变两档）；入帮/入职写 action:'join'（非敌对即可，可带 rank 与引荐人 sponsor NPC id）；晋升写 action:'rank'；退帮/叛帮写 action:'leave'（叛变加 betrayal:true）；触犯帮规记污点写 action:'strike'（满 3 笔自动除名清理门户，可带追责人 byNpc），立功销污点写 action:'clearStrike'；站队内部派系或扶持新派掌权写 action:'wing'（传 wing 和/或 ruling + 活着的 leaderNpc）；玩家主动抢地盘/打成火拼争夺写 action:'turf'（传 district、turfChange:'contest'|'gain'|'lose'，可带 rival 与关键人物 leadNpc）。reason 写凭哪件事",
    ),
  "nemesis.nemesis": z
    .strictObject({
      action: z.enum(["rise", "prep", "reveal", "end"]),
      npc: z.string().min(1).describe("人物卡 id"),
      how: z.string().min(1).max(80).optional(),
      against: z
        .enum(["guns", "blades", "brawl", "quickhack", "stealth", "talk", "tech"])
        .optional(),
      prep: z.string().min(1).max(60).optional(),
      end: z.enum(["killed", "reconciled", "gone"]).optional(),
      text: z.string().min(1).max(120).optional(),
    })
    .describe(
      "宿敌：rise 把刚打完、活着逃掉或被放走的有卡敌人升成宿敌（写 how 他是怎么输的，可以同时写 against 和 prep），prep 他回来时针对玩家的打法做了准备（against 写 guns、blades、brawl、quickhack、stealth、talk、tech 之一，prep 写准备了什么），reveal 玩家扫描或打听到了他的准备，end 了结（end 写 killed、reconciled 或 gone，text 写怎么了结的；killed 要先让他死）",
    ),
  "arcs.arc": z
    .strictObject({
      action: z.enum(["start", "tell", "join", "decline", "note", "resolve", "hear"]),
      npc: z.string().min(1).describe("人物卡 id"),
      concern: z.string().min(1).describe("【心事】里的心事 id"),
      text: z.string().min(1).max(120).optional(),
      fate: z.enum(["better", "canon", "worse"]).optional(),
      bond: z.string().min(1).max(120).optional(),
    })
    .describe(
      "心事（原作人物的个人线）：start 只记录本轮正文或本存档记录中已经成立的前因（text 写具体事实，不能仅凭交情、原作剧情或种子补发生）；前因成立后 tell 他自己向玩家提起，join 玩家答应插手，decline 玩家明说不管，note 写实质进展，resolve 写结果和 fate，hear 玩家听说或撞见场外结果",
    ),
} as const;
