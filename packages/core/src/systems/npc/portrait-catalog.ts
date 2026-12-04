import { NPC_PORTRAIT_POOL } from "./portraits";

/** 每次生成请求只注入一份静态目录，人物卡中仅记录选中的 id。 */
export const NPC_PORTRAIT_CATALOG = [
  "【NPC 可用肖像目录】",
  "为新建成年真人选择与已经确立的性别、年龄和外貌最接近的 portraitId；非真人、明确未成年者填 null。没有完全相符的图时保留人物既定事实，选择最接近的肖像。已有 portraitId 在普通补全、换装与润色时保持原值，只有明确要求更换肖像才改选。",
  "下列 id 内的职业词只是素材标签，图片不决定人物职业、服装装备或义体；不得为贴图改写这些事实。图片年龄只表示视觉年龄，不替人物确定真实年龄或成年事实。",
  ...NPC_PORTRAIT_POOL.map(
    ({ id, pronoun, age, look }) =>
      `- ${id}｜${pronoun}｜外观约${age}岁｜${look.replace(/^\d+岁的成年[男女]性，/, "")}`,
  ),
].join("\n");
