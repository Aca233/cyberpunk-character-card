import { stateOf } from "../../domains";
import type { RuleModule } from "../../kernel/system";
import type { WorldState } from "../../kernel/world";
import type { TurnInput } from "../../schemas/turn";
import { ArcsStateSchema } from "../../systems/arcs";
import { CombatStateSchema, mentionsCombat } from "../../systems/combat";
import { CommerceStateSchema } from "../../systems/commerce/schema";
import {
  CyberwareStateSchema,
  cyberwareCatalog,
  cyberwareLoadProfile,
} from "../../systems/cyberware";
import { HackingStateSchema, mentionsHacking } from "../../systems/hacking";
import { HealthStateSchema } from "../../systems/health";
import { HumanityStateSchema } from "../../systems/humanity";
import { JobsStateSchema } from "../../systems/jobs";
import { NPC_UNDECIDED_PREFIX, NpcStateSchema, onStage } from "../../systems/npc";
import { PsychosisStateSchema } from "../../systems/psychosis";
import { registry } from "../../systems/registry";
import { SafehouseStateSchema } from "../../systems/safehouse";
import { TensionStateSchema } from "../../systems/tension";
import { WorldClockStateSchema } from "../../systems/world";
import { hasUnresolvedNpcRole, npcReferentText } from "./prepare-equipment";

/** 抽取的稳定核心；准常驻模块按正文和状态放进 user 层，不改变其结算权限。 */
export const EXTRACT_CORE_MODULE_IDS: ReadonlySet<string> = new Set([
  "places",
  "economy",
  "npcs",
  "notes",
  "phone",
]);

const HINTS = {
  jobs: /委托|接单|派单|任务|单子|活儿|雇主|中间人|报酬|尾款|定金|预付款|分账|分成|搭档|入伙|交差|结单|毁约|背叛|交付|赏金|合约|交货|履约|验收/,
  cyberware:
    /义体|植入|义眼|螳螂刀|猩猩手臂|单分子线|斯安威斯坦|狂暴|接入仓|克伦齐科夫|皮下甲|人造肌肉|义肢|义体医生|诊所|手术|校准|维护|拆件|装机|排异|行为芯片|玩偶芯片|扫描/,
  factions:
    /帮派|荒坂|军用科技|康陶|创伤|网监|网络监察|漩涡帮|虎爪帮|瓦伦蒂诺|六街帮|动物帮|巫毒帮|莫克斯|清道夫|乱刀会|幽冥犬|流浪者|阿德卡多|地盘|火拼|声望|宣战|帮规/,
  merchant:
    /商店|店主|店铺|货架|柜台|开门营业|关门|歇业|停业|看店|代班|值班|接班|轮班|换班|顶班|订货|补货|缺货|进货|到货|库存|买|卖|报价|交易/,
  safehouse:
    /安全屋|公寓|住处|回家|家里|房租|储藏|存放|留下|留置|放在|车里|后备箱|租房|搬家|交还|放回|收进|寄存|保管|托管物品|借住/,
  reputation:
    /名声|名号|传说|传开|事迹|风声|出名|扬名|街上传|出名|恶名|名气|响当当|街头知道|街头都在/,
  habits: /习惯|老毛病|口癖|总爱|每次都|不再|再也不|戒掉|戒烟|戒酒|烟瘾|酒瘾|养成|上瘾/,
  chronicle: /告一段落|新篇章|结局|尾声|隐退|离开夜之城|一切结束|落幕|故事结束|人生转折|尘埃落定/,
  arcs: /心事|托付|求助|私人恩怨|旧账|秘密计划|倾诉|诉苦|往事|家事|私事|敞开心扉|私人麻烦/,
  events:
    /杀人|干掉|击杀|开枪|抢劫|偷窃|破坏|砸了|报警|警察|NCPD|目击|监控|通缉|悬赏|黑入|羞辱|救人|援手|帮了|帮忙|救下|救出|偷走|窃取|侮辱|背叛|背刺|袭击|殴打/,
  cyberpsychosis:
    /过载|耳鸣|幻听|幻觉|失控|排异|解离|神经|崩溃|鼻血|色散|重影|抽搐|震颤|灼痛|脊柱发烫|记忆空白|赛博精神病|压制剂/,
  npcBody:
    /受伤|伤口|伤势|创口|流血|出血|中枪|中弹|砍伤|砸伤|擦伤|灼伤|烫伤|包扎|治疗|急救|止血|痊愈|伤愈|恢复|死亡|尸体|断气|死了|干掉|击毙|掏枪|拔枪|收枪|递给|递来|交给|拿走|拿起|抢走|夺走|卸下|换装|脱下|穿上|装备|扫描|义眼|义体|植入|手抖|失控|打伤|重伤|昏迷|倒下|摔倒|刺入|捅|掐|勒|砍|割|咬|断肢|截肢/,
  newNpc:
    /陌生|新面孔|生面孔|兜帽|另(?:外)?一(?:个|位|名|人)|新来|自报|自我介绍|叫我|人称|外号|名叫|一个男人|一个女人|一名男人|一名女人|走了过来|走进来|推门而入/,
  catalog:
    /买|卖|购|换|装|拆|掏出|拔出|拿起|递给|递来|递过|交到|塞给|给了|接过|收下|获得|得到|赠与|赠送|遗失|丢失|抢走|抢到|缴获|用掉|消耗|服用|服下|吞下|喝下|喝掉|吃掉|注射|塞进|放进|搜出|捡起|摸出|战利品|武器|枪|刀|手雷|药|针|衣|裤|靴|外套|头盔|义体|芯片|改装|配件|消音|瞄准镜|子弹|夹克/,
  travel:
    /车|驾驶|开走|乘坐|骑|地铁|轻轨|抵达|到达|前往|赶往|出发|步行|走回|走到|走去|驶入|驶出|出门|离开/,
  braindance: /超梦|头环|回放|播放|调谐|录制|片段|热成像|音轨/,
  tension: /安保|增援|支援|警报|僵持|对峙|埋伏|潜入|交火|黑冰|门禁|警戒/,
  shards: /芯片|分离|破译|解密|读写器|拷贝|烧录/,
  commerce:
    /买(?!卖)|(?<!买)卖|买卖(?:(?:已(?:经)?|终于|刚刚|刚才|就|也)\s*)?(?:成了|谈妥|谈成|谈好|谈拢|成交|成功|完成|做成|定了|敲定|落定|不做|取消|作废|告吹|破裂|停了)|做(?:了|成)?(?:一笔|这笔|笔)?买卖|购买|出售|价钱|价格|报价|成交|折扣|还价|砍价|议价|赊账|欠款|欠账|付钱|付款|支付|收款|扣款|转账|欧元|欧币|退款|到账|账单|交付|结账|消费|服务|预约|定金|订金|撤回报价/,
  gunsmith: /枪匠|改枪|改装|配件|消音|瞄准镜|枪管|弹匣|枪托|武器改造/,
  parts: /零件|拆解|拆废|回收|废料|制作|工艺|组装|修造/,
  suppressant: /压制剂|抑制剂|阻断剂|吃药|打药|注射|药片|戒断/,
  heat: /NCPD|通缉|悬赏|警方|搜捕|逮捕|消案|赎金|贿赂|保释/,
  "adult-services": /性偶|玩偶|云顶|丽姿|扭扭街|成人服务|性工作|行为芯片|安全词|芯片接管|亲密|预约/,
} as const;

const PRUNABLE_MODULE_IDS: ReadonlySet<string> = new Set([
  "factions",
  "reputation",
  "habits",
  "jobs",
  "cyberware",
  "events",
  "chronicle",
  "arcs",
  "safehouse",
  "cyberpsychosis",
  "merchant",
]);

export interface ExtractRoutePlan {
  readonly modules: readonly RuleModule[];
  readonly includeNpcCreate: boolean;
  readonly includeNpcProfile: boolean;
  readonly includeCatalogLookup: boolean;
}

/** 已发生的定向注意可把无名现场人物变成行动目标；远程材料与打算不作建卡依据。 */
function hasDirectedNpcAttention(narrative: string): boolean {
  return narrative.split(/[。！？；\n]/u).some((sentence) => {
    if (
      /电话|通话|短信|视频|影像|照片|屏幕|回忆|回想|想起|记得|据说|听说|听闻|转述|告诉|讲述|提到|提起/u.test(
        sentence,
      )
    )
      return false;
    const attention =
      /你([^。！？；\n]{0,48}?)(?:观察|打量|端详|扫描|跟踪|尾随|盯梢|偷听|窃听|听)[^，,。！？；\n]{0,24}(?:年轻人|青年|少年|少女|男人|女人|男子|女子|老者|老人|家伙|人影|那人|此人|对方|他们|她们|他俩|她俩|两人|三人)/u.exec(
        sentence,
      );
    return (
      attention !== null &&
      !/打算|准备|计划|想|试图|没能|未能|无法|没有|并未|尚未|不曾/u.test(attention[1] ?? "")
    );
  });
}

/** 陈设里的终端屏不产生电子战账目；实际终端操作与其他网络事实仍保守开放。 */
function extractMentionsHacking(text: string): boolean {
  const referents = text.replace(/[^。！？；\n]+/gu, (sentence) =>
    /终端/u.test(sentence) &&
    !/接入|连接|操作|操控|读写|读取|下载|上传|植入|控制|入侵|破解|破译|登录|登陆|输入|键盘|提交|按下|触控|运行|访问|调出|删除|修改|查询|检索|验证|打开|关闭|启动|执行|解锁/u.test(
      sentence,
    ) &&
    /(?:微亮|亮着|闪烁|广告|滚动)[^。！？；\n]{0,12}终端|终端[^。！？；\n]{0,24}(?:广告|滚动|闪烁|亮着|扫了一眼|瞥了一眼|摆在|放在)/u.test(
      sentence,
    )
      ? sentence.replace(/终端(?:屏)?/gu, "设备")
      : sentence,
  );
  return mentionsHacking(referents) || /黑入/u.test(text);
}

/** 仅按状态和定稿正文选择相关上下文，字段协议始终完整。 */
export function routeExtractDomains(
  world: WorldState,
  input: TurnInput,
  baseModules: readonly RuleModule[],
  narrative: string,
  options: {
    readonly data?: Readonly<Record<string, unknown>> | undefined;
    readonly newNpcLikely?: boolean | undefined;
  } = {},
): ExtractRoutePlan {
  const text = `${input.text}\n${narrative}`;
  const npcText = npcReferentText(world, text, options.data);
  const activeIds = new Set<string>(EXTRACT_CORE_MODULE_IDS);
  for (const module of baseModules) {
    if (module.id !== "hacking" && !PRUNABLE_MODULE_IDS.has(module.id)) activeIds.add(module.id);
  }
  for (const [id, hint] of Object.entries(HINTS)) {
    if (hint.test(text)) activeIds.add(id);
  }
  if (mentionsCombat(text)) {
    activeIds.add("combat");
    activeIds.add("events");
    activeIds.add("factions");
  }
  const hacking = HackingStateSchema.safeParse(stateOf(world, "hacking"));
  const activeHacking =
    !hacking.success ||
    hacking.data.dive !== null ||
    hacking.data.activeEffects.length > 0 ||
    hacking.data.traceAlert !== null ||
    hacking.data.breachedTargets.length > 0 ||
    hacking.data.thermal.heat > 0;
  if (activeHacking || extractMentionsHacking(text)) {
    activeIds.add("hacking");
    activeIds.add("events");
  }
  const jobs = JobsStateSchema.safeParse(stateOf(world, "jobs"));
  if (
    !jobs.success ||
    jobs.data.jobs.some((job) => job.status === "offered" || job.status === "active")
  ) {
    activeIds.add("jobs");
  }
  const arcs = ArcsStateSchema.safeParse(stateOf(world, "arcs"));
  if (
    !arcs.success ||
    Object.values(arcs.data.arcs).some((arc) =>
      Object.values(arc.concerns).some(
        (concern) => concern.onset !== null && concern.status !== "resolved",
      ),
    )
  )
    activeIds.add("arcs");
  const homes = SafehouseStateSchema.safeParse(stateOf(world, "safehouse"));
  if (!homes.success || homes.data.homes.some((home) => home.locked)) activeIds.add("safehouse");
  const cyber = CyberwareStateSchema.safeParse(stateOf(world, "cyberware"));
  if (
    !cyber.success ||
    cyber.data.debts.length > 0 ||
    Object.values(cyber.data.services).some(
      (service) => service.status !== "completed" && service.status !== "cancelled",
    )
  )
    activeIds.add("cyberware");
  const humanity = HumanityStateSchema.safeParse(stateOf(world, "humanity"));
  const psychosis = PsychosisStateSchema.safeParse(stateOf(world, "psychosis"));
  if (
    !humanity.success ||
    !psychosis.success ||
    humanity.data.symptoms.length > 0 ||
    psychosis.data.episodeScene !== null ||
    psychosis.data.blackouts.some((entry) => entry.to === null)
  ) {
    activeIds.add("cyberpsychosis");
  }
  const clock = WorldClockStateSchema.safeParse(stateOf(world, "world"));
  const health = HealthStateSchema.safeParse(stateOf(world, "health"));
  const combat = CombatStateSchema.safeParse(stateOf(world, "combat"));
  const npcs = NpcStateSchema.safeParse(stateOf(world, "npc"));
  const stage = {
    location: clock.success ? clock.data.location : null,
    sceneStartedAt: clock.success ? clock.data.sceneStartedAt : 0,
  };
  const present = npcs.success
    ? Object.values(npcs.data.npcs).filter((npc) => onStage(npc, stage))
    : [];
  const inCombat = combat.success && combat.data.active !== null;
  const tension = TensionStateSchema.safeParse(stateOf(world, "tension"));
  const site = tension.success ? tension.data.sites[stage.location ?? "unlocated"] : undefined;
  if (inCombat || site?.active || (site && site.exposure !== "hidden")) {
    activeIds.add("events");
    activeIds.add("tension");
  }
  if (cyber.success && cyber.data.installed.length > 0 && options.data) {
    const broken = new Set(health.success ? health.data.brokenChrome : []);
    const catalog = cyberwareCatalog(options.data);
    const installed = cyber.data.installed.filter((part) => !broken.has(part.id));
    const definitions = installed.flatMap((part) => {
      const definition = catalog.get(part.id);
      return definition ? [definition] : [];
    });
    const load = cyberwareLoadProfile(definitions);
    if (
      load.tier === "heavy" ||
      load.tier === "extreme" ||
      load.dualCore ||
      load.fullBorg ||
      definitions.length !== installed.length
    )
      activeIds.add("cyberpsychosis");
  }
  if (input.sandevistan === true) {
    activeIds.add("cyberware");
    activeIds.add("cyberpsychosis");
  }
  const commerce = CommerceStateSchema.safeParse(stateOf(world, "commerce"));
  if (
    commerce.success &&
    Object.values(commerce.data.sessions).some(
      (session) => session.status === "active" || session.status === "paused",
    )
  )
    activeIds.add("commerce");
  const hasUndecidedPresent = present.some(
    (npc) =>
      !npc.canon &&
      (npc.role.startsWith(NPC_UNDECIDED_PREFIX) ||
        npc.look.startsWith(NPC_UNDECIDED_PREFIX) ||
        npc.voice.startsWith(NPC_UNDECIDED_PREFIX)),
  );
  const includeNpcCreate =
    options.newNpcLikely === true ||
    !npcs.success ||
    hasUndecidedPresent ||
    hasDirectedNpcAttention(npcReferentText(world, narrative, options.data)) ||
    HINTS.newNpc.test(npcText) ||
    /物件的?(?:男人|女人|男子|女子|少年|少女|老者|青年|家伙|主人|人)/u.test(npcText) ||
    hasUnresolvedNpcRole(npcText, present);
  const includeNpcProfile = hasUndecidedPresent;
  const includeNpcBody =
    !npcs.success ||
    inCombat ||
    activeIds.has("combat") ||
    site?.active === true ||
    (site !== undefined && site.exposure !== "hidden") ||
    present.some(
      (npc) =>
        npc.vitals !== null &&
        (npc.vitals.condition !== "up" ||
          npc.vitals.injuries.length > 0 ||
          npc.vitals.symptoms.length > 0),
    ) ||
    HINTS.npcBody.test(text);

  // 未知新模块也保留，注册表顺序稳定；NPC 基础出场、关系、记忆始终可用。
  const knownIds = new Set(registry.rules.map((module) => module.id));
  const modules = [
    ...registry.rules.filter((module) => activeIds.has(module.id)),
    ...baseModules.filter((module) => !knownIds.has(module.id)),
  ];
  return {
    modules,
    includeNpcCreate,
    includeNpcProfile,
    includeCatalogLookup:
      includeNpcCreate ||
      includeNpcBody ||
      activeIds.has("cyberware") ||
      activeIds.has("gunsmith") ||
      activeIds.has("shards") ||
      HINTS.catalog.test(text),
  };
}
