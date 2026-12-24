import type { RuleModule } from "../../kernel/system";
import { CYBERWARE_GRADE_LABELS } from "./anatomy/schema";
import { resolveArchetypeId, resolveCyberwareGrade } from "./anatomy/sync";
import { cyberwareCatalog } from "./apply";
import { archetypeOf } from "./catalog";
import { type CyberwareState, SLOT_LABELS } from "./schema";

export const cyberwareRules: RuleModule<CyberwareState> = {
  id: "cyberware",
  title: "义体",
  commands: [
    "cyberware",
    "cyberware.clinic",
    "cyberware.part",
    "cyberware.service",
    "cyberware.supply",
    "cyberware.behavior",
  ],
  when: () => true,
  judge: `- 【当前状态】里的《躯体工况简报》是角色全身挂点制义体的唯一物理事实：
  1. **在线与休眠红线**：标注 \`[不可用·供电休眠(offline)]\`、重损（\`disabled/destroyed\`）或父节点级联断电的义体**完全失效**，绝不可当作可用能力；只有标明在线的义体才真正生效，并严格区分左右侧（如仅左臂装螳螂刀时右臂不能伸刀）。
  2. **硬件代差与义眼先手**：在线的中高规（商用/军用特规）战斗义体与 FBC 机架面对街头混混与常规轻武器应干脆碾压或明显压制，不强行凑五五开；在线义眼扫描按型号兑现真实先手与弱点优势。
  3. **力学承重与局部热区底线**：《躯体工况简报》列出的「缺失肩部/骨盆承力锚点」「缺乏地面锚定」「局部过热/降频」「术后愈合期」属于硬物理约束——未补齐锚点却全力爆发重击/破门最高裁为需要代价且必伴脱臼拉伤/缝线崩裂；过热热区继续连开必触发降频或跳电。
  4. **物理断网与战地强启**：处于 \`air_gapped\` 物理断网时免疫远程网络黑入，但同时失去智能武器网络联动与视野共享；经 \`juryRigged\` 土法强启的损坏件随时可能冒烟熄火。
- 读到行为芯片协议或买下未安装实物都不会启用身体接管；玩家与 NPC 均可在义体医生处安装 doll-behavior-chip。行为芯片统一四态（off 清醒 / doll 玩偶托管 / protocol 改装协议 / glitch 故障被骇）：改装协议提供真实动作/表现条件，高强度或长时间运行可能引发自我抽离类神经症状且易遭敌方黑客干扰。`,
  narrate: `- 把《躯体工况简报》里的硬件代差与物理工况写实写硬：在线军用/商用重器收拾街头杂兵干脆利落；在线义眼扫描在 HUD 给出具体植入体、弱点与盲区读数。
- 触发缺锚硬发力、局部热区过热、连开斯安威斯坦/狂暴、二手暗伤或未服压制剂的神经排异时，如实写出肩胛/脊柱剧痛、接口灼烫冒烟、视野色散、跳电卡滞或情绪抽离等具体生理与机械反馈。
- 买卖实物、手术预约/实施与行为芯片状态一律按【当前状态】与【本轮操作与条件】自然衔接，不重复收费或凭空生效。`,
  text: `- 【当前状态】里的《躯体工况简报》是角色身上真实在线的挂点制义体能力；标注 offline 休眠或损毁的部件不可用。
- cyberware：buy 只买下实物；install 购买并安装，或 part 指定自己实际持有的零件；remove 拆下；repair 修复已损坏的装机或自带件；repay 还清指定医生欠款。doc、id 和授权时间来自共同报价，不写任意 price，不另发 money/trade 重复收费。议价引用双方已确认的 offer。
- 满位必须指定 replace；拆卸或替换必须明确 disposition:keep（旧件带走）、sell（出售回诊所）、scrap（报废），不能自行选最早旧件或出售。tradeIn:true 也是出售旧件授权，不能与 keep/scrap 同写。未安装实物记录在「未安装义体」里，不能当作身体能力。
- 战斗或行动中若发生义体三级战损（degraded/disabled/destroyed）、局部热区升温/冷却、断肢（amputate）、二手暗伤暴露（revealDefect）或战地急救（juryRig），在 body.bodyPatches 中发对应原子增量同步到挂点树。
- 预约与复杂手术使用 cyberware.service：book 只预约；start 才付款并交接实物/拆旧；complete 按原结束时刻完成。中断只在真实事件发生时 interrupt，resume 继续剩余时间，cancel 保留已付款和实际实物去向，不自动退款或复原身体。开始、继续和取消须有玩家意图，不能靠抽取擅自替玩家接受手术。
- cyberware.part 记录有来源的捡拾、赠与、转交和检测：从诊所批量现货实际取走用 takeStock 并写 from 诊所，扣同一库存；已有独立实物用 transfer，不能 record 复制同一件。已安装或进行中手术的实物不能直接拿走；取消/中断后仍须实际交回。
- cyberware.clinic 只记真实营业、人员、设备变化；cyberware.supply 只登记已确认供货方、物件、路线和到达时刻，正常到货由本地时间结算。未到货不能先卖，重访不补满，封路只影响途经的订单。
- 缺钱且玩家明确接受欠款才写 credit:true；多笔欠款合计不超过医生实际信用额度。只有约定期限才生成到期事项，不自行统一七天。
- 玩家本人已安装的行为芯片用 cyberware.behavior 切换四态：mode 写 off / doll / protocol（须写 protocol 协议名）/ glitch；log 记非清醒态下设备留下的摘要，review 记清醒态下本人查阅。NPC 对应 npcBehavior。`,
};

const cyberwareRenderCache = new WeakMap<object, Map<boolean, string>>();

/** 义体表：和物品表一样放在系统提示词末尾，按部位分组 */
export function cyberwareSection(
  data: Readonly<Record<string, unknown>>,
  includeAbilities = true,
): string | undefined {
  const raw = data.cyberware;
  if (typeof raw === "object" && raw !== null) {
    const hit = cyberwareRenderCache.get(raw)?.get(includeAbilities);
    if (hit !== undefined) return hit;
  }
  const parts = [...cyberwareCatalog(data).values()];
  if (parts.length === 0) return undefined;
  const groups = new Map<string, string[]>();
  for (const p of parts) {
    const group = SLOT_LABELS[p.slot];
    if (includeAbilities) {
      const arch = archetypeOf(resolveArchetypeId(p));
      const grade = CYBERWARE_GRADE_LABELS[resolveCyberwareGrade(p)];
      const power = p.powerDraw ?? arch?.defaultPower ?? 0;
      const notes = [grade, power > 0 ? `⚡${power}` : "无源", p.iconic ? "不朽" : String(p.price)];
      groups.set(group, [
        ...(groups.get(group) ?? []),
        `- ${p.id} ${p.name}｜${notes.join("｜")}：${p.ability}`,
      ]);
    } else {
      groups.set(group, [...(groups.get(group) ?? []), `${p.id} ${p.name}`]);
    }
  }
  const body = includeAbilities
    ? [...groups].map(([group, lines]) => `${group}\n${lines.join("\n")}`).join("\n")
    : [...groups].map(([group, entries]) => `${group}：${entries.join("、")}`).join("\n");
  const rendered = `【义体表】
cyberware 指令的 id 只能用下面这些，正文里用名称。
${
  includeAbilities
    ? "每行是：id 名称｜工业规格｜功耗｜参考价（欧元）：能力。这是设备目录，不代表眼前诊所有货；成交以指定医生的货架与已确认报价为准，不能按标签或参考价直接生成交易。"
    : "以下按部位以「id 名称」列出完整目录索引；本轮相关义体的详细能力与报价另列在用户消息与交易条件里。这是设备目录，不代表眼前诊所有货；成交以指定医生的货架与已确认报价为准。"
}
${body}`;
  if (typeof raw === "object" && raw !== null) {
    let byMode = cyberwareRenderCache.get(raw);
    if (!byMode) {
      byMode = new Map();
      cyberwareRenderCache.set(raw, byMode);
    }
    byMode.set(includeAbilities, rendered);
  }
  return rendered;
}
