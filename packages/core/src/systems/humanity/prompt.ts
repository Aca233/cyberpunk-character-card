import type { RuleModule } from "../../kernel/system";
import type { HumanityState } from "./schema";

export const psychosisRules: RuleModule<HumanityState> = {
  id: "cyberpsychosis",
  title: "神经症状与现实压力",
  commands: ["humanity", "episode", "lostControl"],
  when: (state, input) =>
    state.symptoms.length > 0 ||
    /过载|耳鸣|幻听|失控|创伤|排异|神经|崩溃|鼻血|晕眩|义体/.test(input.text),
  judge: `- 神经症状依据实际经历与记录判断，不按装机数量、军用等级、道德选择或双中枢共存自动惩罚。生活、外观和日常感官改造不增加排异。
- 刚换壳、连续强开主驱、严重受伤或创伤才考虑具体影响，结合既有症状、药效、心理支持与调校。硬件优势与神经反噬可同时成立，主驱冷却不等于精神失控。
- 休息、治疗、调校或亲友支持可以缓解对应症状；不得替玩家选择杀人或篡改核心意图。`,
  narrate: `- 按实际诱因和已登记状态描写神经反应，失真与幻觉不等于客观事实。主驱反噬在成功爆发之后表现；不要因为多装了义体而凭空安排发病。
- 已登记的症状会持续影响感官与状态，不会因为切场凭空消失；幻觉不等于客观世界事实，他人只能对实际观察到的异常表现作出反应。
- 零负荷生活/时尚/感官/亲密义体不带来排异；在压制剂有效期内常规颤抖与失真会被暂时摁住，直到药效消退或临界状态下遭严重新刺激。`,
  text: `- 正文实际出现、加重或延续了神经排异、解离、幻听、失真、视野色散、鼻血过载等症状时，写 humanity affect 记账（系统已结算的主驱反噬、换壳症状不重复登记）：id 为稳定小写英文连字符症状标识（如 neural-overload、optic-glitch、chrome-rejection），symptom 写具体表现，stage 按严重度选 detached（轻度排异/疏离/耳鸣色散）/ unstable（明显失真/幻听/手抖易怒）/ edge（濒临崩线/严重解离）/ crisis（临界赛博精神病），reason 写具体诱因（如“创伤后的感官失真”“受伤后持续幻听”）。
- 已有症状经医生调校、拆减过载义体、充分休整或亲友锚定后在正文确实缓解时，写 humanity recover 并引用该症状 id（仅吃压制剂不写 recover，压制剂走 suppressant）。
- 同一症状加重时复用原 id 提高 stage；不要因为“不扣抽象人性点数”就漏记正文已经写出的真实神经排异症状。
- episode 只能在已有 unstable 及以上症状并出现具体新诱因时触发（本轮先用 humanity affect 登记 unstable/edge/crisis 再同轮写 episode 亦可），event 标识这次刺激，不能重复记同一事件。lostControl 只写已发生的短暂动作失误，不替玩家做核心选择。
- 处于压制剂药效时普通发作会被代码挡回；仅已确认 crisis 症状受严重新刺激时可突破。`,
};
