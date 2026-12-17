import type { RuleModule } from "../../kernel/system";
import type { InventoryState } from "./schema";

/** 正文共用的物品事实约束；不规定文风，也不要求玩家额外点装备按钮。 */
export const CARRY_AND_WEAPON_RULES = `【随身、持用与负担】
- 随身武器不等于正握在手：未换枪时延续【当前状态】持用，不代玩家自动选枪；消音、穿甲、智能联锁与改装只属于实际使用的那一把武器。
- 拔枪、换持、装弹与长枪双手握持按现场距离、掩护与伤势自然处理；留在家、车或别处的物件须先取回。
- 携带负担以【当前状态】分档为准，只在攀爬、潜行、追逐等机动动作中体现，日常对话休息不受罚、不自动致伤。`;

const WORDS = /零件|拆解|拆成零件|升级武器/;

export const partsRules: RuleModule<InventoryState> = {
  id: "parts",
  title: "零件",
  commands: ["parts"],
  when: (state, input) => input.mode !== "ooc" && (state.parts > 0 || WORDS.test(input.text)),
  text: `- 剧情里搜刮到、拆了场景里的设备、别人送的零件写 parts（正数），剧情里花掉写负数，零件不够时整条不生效。
- 【当前状态】武器括号里写着"升到某档"的武器按那一档写手感和威力。`,
};
