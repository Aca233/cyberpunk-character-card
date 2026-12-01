import type { RuleModule } from "../../kernel/system";
import type { HeatState } from "./schema";

export const eventRules: RuleModule<HeatState> = {
  id: "events",
  title: "事件",
  commands: ["event"],
  when: () => true,
  judge: `- 杀人、公开动手、偷东西、砸东西的警方响应要区分对象、声学动静、是否遮面与城区：在太平洲、恶土或低安保帮派地盘内火并清剿帮派分子，只要没波及无辜平民，NCPD 通常不管或迟缓应付；在市政中心、威斯特布鲁克等高安区公开动武、伤害无辜平民、使用爆炸物或袭击 NCPD/企业安保才会迅速引来重装警力并录入通缉档案。街头布控与案底由代码推导，不用你算。`,
  narrate: `- 动武/犯罪时写清对象身份、有无路人目击、是否使用消音/爆炸物以及是否有人报警，无人目击就写无人看见。`,
  text: `- 角色杀人、公开动手、偷东西、砸东西时写一条汇总 event，只报告发生了什么：kind、victim（帮派分子/雇佣兵/武装打手/清道夫/乱刀会等写 "gang"，明确无辜平民才写 "civilian"，企业安保写 "corp"，NCPD/暴恐/创伤小组写 "ncpd"）、target、看见的无辜旁观人数 witnesses（不把敌对交火成员算成目击者）、是不是在闹市公开场合 public；使用消音器/无声暗杀加 silenced: true，使用手雷/炸药加 explosive: true；确实有人报了警才加 reportedTo: "ncpd"。警方布控与通缉案底由代码推导，不要自己算。
- 【严禁按人头或按回合重复刷条】：同一场持续多回合的火并或清剿，不要每回合都重复发 publicViolence / kill；只在首次公开闹大、正式报警或事态明显升级（例如伤及无辜平民、袭击赶来的 NCPD）时写一条汇总 event，严禁每人拆条或连回合重复报。
- 【无线快速破解不轻易发 publicHack】：近距对敌方义体或局部设备放常规快速破解对路人不可见，不要发 publicHack；仅在公开瘫痪大片公共设施/警用网络或触发网络监察/NCPD 警报时才写 publicHack。
- 暗巷/仓库/帮派据点内没有无辜路人看见且没报警的清剿帮派：witnesses 写 0、public 写 false；事后有人报警再补一条带 reportedTo 的 event。`,
};

export const heatRules: RuleModule<HeatState> = {
  id: "heat",
  title: "警方布控与通缉案底",
  commands: ["heat", "bounty"],
  when: (state) =>
    state.stars >= 1 ||
    (state.warrants ?? []).some((w) => w.clearedAt === null) ||
    (state.bounties ?? []).some((b) => b.resolvedAt === null),
  judge: `- 警务分为「街头实时布控（巡警协查/警车追捕/特警封锁/暴恐清剿/网监锁定）」与「警务库在逃通缉案底（治安轻案/刑事重案/特大重罪）」。
- 躲藏和安全屋只能让街头实时布控撤警，不能洗白刑事重案与袭警案底；身背露脸在逃案底若未遮面进入高安区、坐轻轨过闸机或被巡警扫脸，会重新拉响追捕。
- 现场贿赂仅适用于巡警协查与普通追捕（特警封锁、暴恐清剿与杀警重案不能贿赂）；被捕后果按布控与案底实际兑现。`,
  narrate: `- 【当前状态】区分「警方现场布控」与「在逃通缉档案」：巡警协查阶段路上可能遭盘查；警车追捕/特警封锁阶段主干道设卡、常去地点蹲守；暴恐清剿空降武装浮空车且创伤小组拒飞；网监锁定则监听联网接入仓与公共终端。
- 若仅剩在逃通缉档案而街面已撤警，只要玩家遮蔽面部（或走低安区暗巷）就能避开人脸比对；一旦露脸通过高安区闸机或被认出，巡警会立即重新拉响追捕。`,
  text: `- 【当前状态】里的「警方现场布控」会随时间隐匿或在安全屋连续躲藏满 6 小时逐步降级撤警；「在逃通缉档案」里，治安轻案可缴罚金或躲过 7 天转为冷案，刑事重案与特大重罪不会靠睡觉消失。
- 现场贿赂巡警谈成了写 heat action:"bribe"（特警封锁/暴恐清剿及杀警重案不可贿赂）；被摄像头或盘查看见但没犯新事写 heat action:"seen"（若身背露脸在逃案底且未遮面会自动重新拉响出警）。
- 通过缴罚金、关系压案或黑客入侵警务库抹除在逃通缉记录时，写 heat action:"clearWarrant"，填 how（fine 缴轻案罚金 / fixer 高价压案，不含特大重罪 / hack 黑入警务库删档）与 warrantId（只有一条时可省）。
- 被捕时：治安轻案缴纳罚金（trade service fine，付不起记期限）；重案拘留并没收随身非法武器，正文里事先写清。
- 悬赏：重大暴力案由代码挂悬赏，不随时间消失，贿赂和删警务档案都消不掉。无赏金猎人时可在合适时机先 npc 建卡再写 bounty hunter；剧情摆平/顶罪/假死/避风头写 bounty resolve。`,
};
