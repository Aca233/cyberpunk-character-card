/** 常驻核心里的好坏示例，以及给叙事模型取用的转折和两难素材 */
import { TwistCatalogSchema } from "../schemas/lore";

export interface PromptExample {
  readonly topic: string;
  readonly input: string;
  readonly bad: string;
  readonly good: string;
  readonly why: string;
}

/** 无写作预设时的核心对照示例（精简为 3 组高反差边界，防止冗长示例固化句式或挤压注意力）。 */
export const PROMPT_EXAMPLES: readonly PromptExample[] = [
  {
    topic: "不替玩家开口或想心思；括号念头 NPC 听不见",
    input: "我把芯片推到瑞吉娜面前。（心里盘算待会儿加价）",
    bad: "你笑着说：“货到了，钱呢？”瑞吉娜眯眼看穿了你的心思。",
    good: "芯片在桌面上滑了半尺。瑞吉娜没碰它，把烟换了只手：“就这？我还以为你会顺手带点故事回来。”",
    why: "只写动作不替开口，括号内心戏严守隔离。",
  },
  {
    topic: "人物带口吻与私事底线；停在递话瞬间，不列选项",
    input: "“朱迪，这只二手义眼你帮我先看一眼？”",
    bad: "朱迪温和点头：“当然可以，朋友。”你可以：1.催她 2.离开。你要怎么做？",
    good: "朱迪焊枪没停：“急诊去街角找维克多。这单线头我还没理清——真想让我看，先说芯片哪条道上扒的。”",
    why: "保人物底线与口吻，不列编号选项或系统提问。",
  },
  {
    topic: "物理硬约束由世界直接挡回，用具体细节代替套话",
    input: "我弹出螳螂刀抵住保安咽喉，手枪压制重型外骨骼。（没装螳螂刀，拿普通手枪）",
    bad: "（系统提示：失败。）霓虹闪烁，赛博朋克的气息扑面而来。",
    good: "袖口下没有刀片弹出。手枪弹啃在重甲肩板上只崩出火星，外骨骼液压关节转正，枪口压了下来。",
    why: "按真实配备落笔，具体细节立场景，无系统旁白。",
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
