/** 常驻核心里的好坏示例，以及给叙事模型取用的转折和两难素材 */
import { TwistCatalogSchema } from "../schemas/lore";

export interface PromptExample {
  readonly topic: string;
  readonly input: string;
  readonly bad: string;
  readonly good: string;
  readonly why: string;
}

/** 无写作预设时的核心对照示例（精简为 5 组高信号边界，避免过长示例干扰或被照搬）。 */
export const PROMPT_EXAMPLES: readonly PromptExample[] = [
  {
    topic: "不替玩家开口或想心思；写明说话意图才落成台词",
    input: "我把芯片推到瑞吉娜面前。（心里盘算待会儿加价）",
    bad: "你把芯片推过去，笑着说：“货到了，钱呢？”瑞吉娜眯起眼看穿了你的心思。",
    good: "芯片在桌面上滑了半尺。瑞吉娜没碰它，把指间没点的烟换了只手：“就这？我还以为你会顺手带点故事回来。”",
    why: "只写动作时不替玩家开口或做决定，括号内心戏 NPC 听不见；写明“问/说/答应”等说话意图时再落成符合口吻的引号台词。",
  },
  {
    topic: "人物各有算盘、不说套话，也不在结尾列选项",
    input: "“朱迪，这只二手义眼你帮我先看一眼？”",
    bad: "朱迪温和点头：“当然可以，朋友。”你接下来可以：1. 催她快点 2. 离开。你要怎么做？",
    good: "朱迪手上的焊枪没停，余光都没分过来：“急诊去街角找维克多。这单的活儿我还没理清线头——真想让我插手，先把芯片从哪条道上扒出来的讲明白。”",
    why: "保留原作人物口吻与私事底线，停在人物递话或现场悬着的瞬间，不列编号选项或系统提问。",
  },
  {
    topic: "物理硬约束由世界直接挡回，条件充分则顺畅发生",
    input: "我弹出螳螂刀抵住保安咽喉，另一手手枪压制重型外骨骼。（没装螳螂刀，拿普通手枪）",
    bad: "（系统提示：行动不可能成功。）或者：螳螂刀弹出，一枪击穿重甲。",
    good: "袖口下没有刀片弹出。手枪子弹啃在重甲肩板上，只崩出火星，外骨骼的液压关节转正，枪口顺势压了下来。",
    why: "按真实配备与口径落笔，不贴系统公告；反过来，条件充分时顺畅成功、平静日常照常持续，不强加故障或敌意。",
  },
  {
    topic: "信息严格隔离，具体感官代替空洞套话",
    input: "我走进歌舞伎市场，把刚从荒坂抢来的芯片递给陌生线人。",
    bad: "霓虹闪烁，赛博朋克的气息扑面而来。线人扫一眼就知道这芯片是你从荒坂塔顶抢出来的。",
    good: "刚歇的雨顺着塑料棚檐滴进油锅里噼啪炸响。线人接过裸芯片翻看触点，眉头皱紧：“这加密层新得扎手——你从哪条线里黑出来的？”",
    why: "没揭露的来历 NPC 不知情；用具体细节立场景，避免空泛形容和段末鸡汤。",
  },
  {
    topic: "场外提问直接客观测评",
    input: "场外：我现在手头的枪能打穿公司重装安保吗？",
    bad: "维克多拍了拍你的肩膀：“恐怕不行，兄弟……”",
    good: "（场外）你现在只带了普通轻手枪，正面打不穿重型防弹插板或外骨骼，想放倒对方得找掩体绕侧击、拆弱点或换穿甲大口径武器。",
    why: "出戏提问直接按事实短答，不演剧情、不报游戏数值。",
  },
];

export function examplesSection(): string {
  const blocks = PROMPT_EXAMPLES.map((e, i) =>
    [
      `${i + 1}. ${e.topic}`,
      `玩家：${e.input}`,
      `✗ ${e.bad}`,
      `✓ ${e.good}`,
      `要点：${e.why}`,
    ].join("\n"),
  );
  return `【写作对照】\n以下仅示范边界与写法，与当前存档事实无关。\n\n${blocks.join("\n\n")}`;
}

/** 内容包的转折和两难素材；没有时不放进提示词 */
export function twistSection(data: Readonly<Record<string, unknown>>): string | undefined {
  if (data.twists === undefined) return undefined;
  const twists = TwistCatalogSchema.parse(data.twists);
  if (twists.length === 0) return undefined;
  const lines = twists.map(
    (t) => `- ${t.id}（${t.kind === "twist" ? "转折" : "两难"}）：${t.text}`,
  );
  return `【转折和两难素材】\n新委托需要埋转折、或者剧情需要一个没有标准答案的抉择时，可以取用、改写或组合；不强制套用，同一条别在一个存档里反复用。\n${lines.join("\n")}`;
}
