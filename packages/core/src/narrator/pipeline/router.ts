import type { RuleModule } from "../../kernel/system";
import type { WorldState } from "../../kernel/world";
import type { TurnInput } from "../../schemas/turn";
import { ArcsStateSchema } from "../../systems/arcs";
import { BraindanceStateSchema } from "../../systems/braindance";
import { CombatStateSchema, mentionsCombat } from "../../systems/combat";
import { CommerceStateSchema } from "../../systems/commerce/schema";
import {
  CyberwareStateSchema,
  cyberwareCatalog,
  cyberwareLoadProfile,
} from "../../systems/cyberware";
import { HackingStateSchema, mentionsHacking } from "../../systems/hacking";
import { HealthStateSchema } from "../../systems/health";
import { HeatStateSchema } from "../../systems/heat";
import { HumanityStateSchema } from "../../systems/humanity";
import { JobsStateSchema } from "../../systems/jobs";
import { NPC_UNDECIDED_PREFIX, NpcStateSchema, onStage } from "../../systems/npc";
import { PsychosisStateSchema } from "../../systems/psychosis";
import { registry } from "../../systems/registry";
import { SafehouseStateSchema } from "../../systems/safehouse";
import { StealthStateSchema } from "../../systems/stealth";
import { currentTension, TensionStateSchema } from "../../systems/tension";
import { WorldClockStateSchema } from "../../systems/world";

/** 抽取的稳定核心；准常驻模块按正文和状态放进 user 层，不改变其结算权限。 */
export const EXTRACT_CORE_MODULE_IDS: ReadonlySet<string> = new Set([
  "places",
  "economy",
  "npcs",
  "notes",
  "phone",
]);

export const NPC_CREATION_COMMANDS: ReadonlySet<string> = new Set(["npc", "npcUpdate"]);
export const NPC_BODY_COMMANDS: ReadonlySet<string> = new Set([
  "npcDeath",
  "npcHurt",
  "npcHeal",
  "npcGear",
  "npcChrome",
  "npcHumanity",
  "npcScan",
]);

const HINTS = {
  jobs: /委托|接单|派单|任务|单子|活儿|雇主|中间人|报酬|尾款|定金|预付款|分账|分成|搭档|入伙|交差|结单|毁约|背叛|交付|赏金|合约|交货|履约|验收/,
  cyberware:
    /义体|植入|义眼|螳螂刀|猩猩手臂|单分子线|斯安威斯坦|狂暴|接入仓|克伦齐科夫|皮下甲|人造肌肉|义肢|义体医生|诊所|手术|校准|维护|拆件|装机|排异|行为芯片|玩偶芯片|扫描/,
  factions:
    /帮派|荒坂|军用科技|康陶|创伤|网监|网络监察|漩涡帮|虎爪帮|瓦伦蒂诺|六街帮|动物帮|巫毒帮|莫克斯|清道夫|乱刀会|幽冥犬|流浪者|阿德卡多|地盘|火拼|声望|宣战|帮规/,
  merchant:
    /商店|店主|店铺|货架|柜台|开门营业|关门|歇业|停业|订货|补货|缺货|进货|到货|库存|买|卖|报价|交易/,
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
    /陌生|新面孔|生面孔|兜帽|摊主|店员|酒保|服务员|保安|守卫|门卫|混混|打手|掮客|线人|接头人|雇主|警员|巡警|黑客|医生|技师|司机|前台|接待|自报|自我介绍|叫我|人称|外号|名叫|一个男人|一个女人|一名男人|一名女人|走了过来|走进来|推门而入/,
  catalog:
    /买|卖|购|换|装|拆|掏出|拔出|拿起|递给|塞进|放进|搜出|捡起|摸出|战利品|武器|枪|刀|手雷|药|针|衣|裤|靴|外套|头盔|义体|芯片|改装|配件|消音|瞄准镜|子弹|夹克/,
  travel:
    /车|驾驶|开走|乘坐|骑|地铁|轻轨|抵达|到达|前往|赶往|出发|步行|走回|走到|走去|驶入|驶出|出门|离开/,
  braindance: /超梦|头环|回放|播放|调谐|录制|片段|热成像|音轨/,
  tension: /安保|增援|支援|警报|僵持|对峙|埋伏|潜入|交火|黑冰|门禁|警戒/,
  shards: /芯片|分离|破译|解密|读写器|拷贝|烧录/,
  commerce:
    /买|卖|购买|出售|价钱|价格|报价|成交|折扣|还价|砍价|议价|赊账|欠款|欠账|付钱|付款|支付|收款|退款|到账|账单|交付|结账|消费|服务|预约|定金|订金/,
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

/** 模型可申请补开的抽取模块；调用方须校验正文证据后，至多扩域重抽一次。 */
export const EXTRACT_ROUTABLE_MODULE_IDS: ReadonlySet<string> = new Set(
  registry.rules.map((module) => module.id),
);

export interface ExtractRoutePlan {
  readonly modules: readonly RuleModule[];
  readonly includeNpcCreate: boolean;
  readonly includeNpcProfile: boolean;
  readonly includeNpcBody: boolean;
  readonly includeCatalogLookup: boolean;
}

const SMALL_TALK =
  /^(?:你好[啊呀吗]?|您好|早[安啊呀]?|早上好|上午好|中午好|下午好|晚上好|晚安|好久不见|最近(?:怎么样|还好|好吗)|今天(?:怎么样|过得怎么样)|还好吗|谢谢(?:你|您)?|多谢|不用谢|不客气|我(?:还|挺)?(?:很好|不错|好)|还不错|挺好的?|嗯|好的?|是啊|是的|没事|问好|打招呼)$/;

function withoutSpeakers(text: string, names: readonly string[]): string {
  let result = text;
  for (const name of [...names].sort((a, b) => b.length - a.length)) {
    if (name.trim()) result = result.split(name).join("");
  }
  return result;
}

/** 只识别有限的寒暄，用于快判断的正向准入。 */
function smallTalk(text: string, names: readonly string[]): boolean {
  const words = withoutSpeakers(text, names)
    .replace(/^[“「『"]|[”」』"]$/g, "")
    .split(/[\s，。！？、：；,.!?:;…]+/)
    .filter(Boolean);
  return words.length > 0 && words.every((word) => SMALL_TALK.test(word));
}

/** 状态与正文共同激活抽取域；未识别事实通过 domainRequests 申请补域，不把全部领域常态塞回窗口。 */
export function routeExtractDomains(
  world: WorldState,
  input: TurnInput,
  baseModules: readonly RuleModule[],
  narrative: string,
  options: {
    readonly data?: Readonly<Record<string, unknown>> | undefined;
    readonly newNpcLikely?: boolean | undefined;
    readonly hasTradePlans?: boolean | undefined;
    readonly requestedDomains?: readonly string[] | undefined;
  } = {},
): ExtractRoutePlan {
  const text = `${input.text}\n${narrative}`;
  const activeIds = new Set<string>(EXTRACT_CORE_MODULE_IDS);
  for (const module of baseModules) {
    if (!PRUNABLE_MODULE_IDS.has(module.id)) activeIds.add(module.id);
  }
  for (const [id, hint] of Object.entries(HINTS)) {
    if (hint.test(text)) activeIds.add(id);
  }
  if (mentionsCombat(text)) {
    activeIds.add("combat");
    activeIds.add("events");
    activeIds.add("factions");
  }
  if (mentionsHacking(text)) {
    activeIds.add("hacking");
    activeIds.add("events");
  }
  if (options.hasTradePlans === true) {
    activeIds.add("cyberware");
    activeIds.add("merchant");
    activeIds.add("commerce");
  }
  const jobs = JobsStateSchema.safeParse(world.slices.jobs);
  if (
    !jobs.success ||
    jobs.data.jobs.some((job) => job.status === "offered" || job.status === "active")
  ) {
    activeIds.add("jobs");
  }
  const arcs = ArcsStateSchema.safeParse(world.slices.arcs);
  if (
    !arcs.success ||
    Object.values(arcs.data.arcs).some((arc) =>
      Object.values(arc.concerns).some(
        (concern) => concern.onset !== null && concern.status !== "resolved",
      ),
    )
  )
    activeIds.add("arcs");
  const homes = SafehouseStateSchema.safeParse(world.slices.safehouse);
  if (!homes.success || homes.data.homes.some((home) => home.locked)) activeIds.add("safehouse");
  const cyber = CyberwareStateSchema.safeParse(world.slices.cyberware);
  if (
    !cyber.success ||
    cyber.data.debts.length > 0 ||
    Object.values(cyber.data.services).some(
      (service) => service.status !== "completed" && service.status !== "cancelled",
    )
  )
    activeIds.add("cyberware");
  const humanity = HumanityStateSchema.safeParse(world.slices.humanity);
  const psychosis = PsychosisStateSchema.safeParse(world.slices.psychosis);
  if (
    !humanity.success ||
    !psychosis.success ||
    humanity.data.symptoms.length > 0 ||
    psychosis.data.episodeScene !== null ||
    psychosis.data.blackouts.some((entry) => entry.to === null)
  ) {
    activeIds.add("cyberpsychosis");
  }
  const clock = WorldClockStateSchema.safeParse(world.slices.world);
  const health = HealthStateSchema.safeParse(world.slices.health);
  const combat = CombatStateSchema.safeParse(world.slices.combat);
  const npcs = NpcStateSchema.safeParse(world.slices.npc);
  const stage = {
    location: clock.success ? clock.data.location : null,
    sceneStartedAt: clock.success ? clock.data.sceneStartedAt : 0,
  };
  const present = npcs.success
    ? Object.values(npcs.data.npcs).filter((npc) => onStage(npc, stage))
    : [];
  const inCombat = combat.success && combat.data.active !== null;
  const tension = TensionStateSchema.safeParse(world.slices.tension);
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
  const commerce = CommerceStateSchema.safeParse(world.slices.commerce);
  if (
    commerce.success &&
    Object.values(commerce.data.sessions).some(
      (session) => session.status === "active" || session.status === "paused",
    )
  )
    activeIds.add("commerce");
  for (const domain of options.requestedDomains ?? []) {
    if (EXTRACT_ROUTABLE_MODULE_IDS.has(domain)) activeIds.add(domain);
  }
  const forceNpcCommands = options.requestedDomains?.includes("npcs") === true;
  const hasUndecidedPresent = present.some((npc) => npc.role.startsWith(NPC_UNDECIDED_PREFIX));
  const includeNpcCreate =
    forceNpcCommands ||
    options.newNpcLikely === true ||
    !npcs.success ||
    hasUndecidedPresent ||
    HINTS.newNpc.test(text) ||
    (present.length === 0 && /[“「『"]/.test(narrative));
  const includeNpcProfile = hasUndecidedPresent || forceNpcCommands;
  const includeNpcBody =
    forceNpcCommands ||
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
    includeNpcBody,
    includeCatalogLookup:
      options.hasTradePlans === true ||
      includeNpcCreate ||
      includeNpcBody ||
      activeIds.has("cyberware") ||
      activeIds.has("gunsmith") ||
      activeIds.has("shards") ||
      HINTS.catalog.test(text),
  };
}

const FULL_JUDGE_HINT =
  /买|卖|付|钱|欧元|交易|下单|结账|打点|手术|义体|义眼|校准|改装|配件|租|创伤|枪|射|打|砍|揍|捅|刺|踢|推|攻击|偷袭|干掉|潜入|潜行|溜进|翻墙|撬锁|躲藏|跟踪|监控|安检|黑入|骇入|破冰|破解|接入仓|子网|内网|超梦|芯片|读取|插入|破译|解密|驾驶|开车|骑|去|前往|离开|赶往|出发|斯安威斯坦|狂暴|加速|威胁|勒索|抢|偷|砸|绑架|审讯|逼问|急救|止血|治疗|药|针|压制剂|黑蕾丝|喝|吃|拿|给|递|换|穿|脱|装|拆|放|扔|丢|搜|捡|取|躺|睡|休息|等|等待|伤|疼|痛|死|晕|耳鸣|幻听|失控|鼻血|累|疲惫|热|钥匙|门|车|任务|委托|行动|合约|答应|接受|拒绝|承诺|保证/;

/** 快路径只接收明确寒暄或引号台词；其余输入由完整判断理解，不以关键词阴性代替意图判断。 */
function isDialogueInput(input: TurnInput): boolean {
  if (smallTalk(input.text, [])) return true;
  const trimmed = input.text.trim();
  if (/^(?:“[^”]+”|「[^」]+」|『[^』]+』|"[^"\n]+")\s*[。！？.!?]?$/.test(trimmed)) return true;
  return /^(?:说|问|回答|回应)(?:道)?[：:]\s*(?:“[^”]+”|「[^」]+」|『[^』]+』|"[^"\n]+")\s*[。！？.!?]?$/.test(
    trimmed,
  );
}

export function canUseFastJudge(
  world: WorldState,
  input: TurnInput,
  data: Readonly<Record<string, unknown>> | undefined,
): boolean {
  if (input.mode === "ooc" || input.mode === "do" || input.mode === "think") return false;
  if (input.travel !== undefined || input.sandevistan === true || input.spendOk === true)
    return false;
  if (input.text.length > 240 || FULL_JUDGE_HINT.test(input.text) || !isDialogueInput(input))
    return false;

  const clock = WorldClockStateSchema.safeParse(world.slices.world);
  const tension = TensionStateSchema.safeParse(world.slices.tension);
  const stealth = StealthStateSchema.safeParse(world.slices.stealth);
  const combat = CombatStateSchema.safeParse(world.slices.combat);
  const health = HealthStateSchema.safeParse(world.slices.health);
  const hacking = HackingStateSchema.safeParse(world.slices.hacking);
  const cyber = CyberwareStateSchema.safeParse(world.slices.cyberware);
  const humanity = HumanityStateSchema.safeParse(world.slices.humanity);
  const psychosis = PsychosisStateSchema.safeParse(world.slices.psychosis);
  const jobs = JobsStateSchema.safeParse(world.slices.jobs);
  const braindance = BraindanceStateSchema.safeParse(world.slices.braindance);
  const commerce = CommerceStateSchema.safeParse(world.slices.commerce);
  const heat = HeatStateSchema.safeParse(world.slices.heat);
  const npcs = NpcStateSchema.safeParse(world.slices.npc);
  if (
    !clock.success ||
    !tension.success ||
    !stealth.success ||
    !combat.success ||
    !health.success ||
    !hacking.success ||
    !cyber.success ||
    !humanity.success ||
    !psychosis.success ||
    !jobs.success ||
    !braindance.success ||
    !commerce.success ||
    !heat.success ||
    !npcs.success
  )
    return false;

  const site = currentTension(world);
  if (
    site.active ||
    site.exposure !== "hidden" ||
    site.backupEtaMinutes !== null ||
    site.backupArrived
  )
    return false;
  if ((stealth.data.sites[clock.data.location ?? "unlocated"]?.level ?? 0) > 0) return false;
  if (combat.data.active !== null || combat.data.wounds.length > 0 || heat.data.stars > 0)
    return false;
  if (
    health.data.condition !== "up" ||
    health.data.injuries.length > 0 ||
    health.data.lostLimbs.length > 0 ||
    health.data.brokenChrome.length > 0
  )
    return false;
  if (
    hacking.data.dive !== null ||
    hacking.data.thermal.heat > 0 ||
    hacking.data.traceAlert !== null ||
    hacking.data.activeEffects.length > 0 ||
    hacking.data.breachedTargets.length > 0
  )
    return false;
  if (
    humanity.data.symptoms.length > 0 ||
    psychosis.data.episodeScene !== null ||
    psychosis.data.doses.length > 0 ||
    psychosis.data.blackouts.some((entry) => entry.to === null)
  )
    return false;
  if (
    jobs.data.jobs.some((job) => job.status === "active" || job.status === "offered") ||
    braindance.data.active !== null
  )
    return false;
  if (
    Object.values(commerce.data.sessions).some(
      (session) => session.status === "active" || session.status === "paused",
    )
  )
    return false;
  if (
    Object.values(cyber.data.services).some(
      (service) => service.status !== "completed" && service.status !== "cancelled",
    )
  )
    return false;
  if (
    clock.data.phasesAwake >= 4 ||
    (clock.data.blackLaceActiveUntil ?? -1) >= world.time ||
    (cyber.data.boost !== null && world.time - cyber.data.boost.lastAt <= 30)
  )
    return false;

  if (cyber.data.installed.length > 0) {
    if (!data) return false;
    const catalog = cyberwareCatalog(data);
    const installed = cyber.data.installed.flatMap((part) => {
      const definition = catalog.get(part.id);
      return definition ? [definition] : [];
    });
    if (installed.length !== cyber.data.installed.length) return false;
    const load = cyberwareLoadProfile(installed);
    if (load.tier === "heavy" || load.tier === "extreme" || load.dualCore || load.fullBorg)
      return false;
  }
  const stage = { location: clock.data.location, sceneStartedAt: clock.data.sceneStartedAt };
  if (
    Object.values(npcs.data.npcs).some(
      (npc) =>
        !npc.alive &&
        npc.location === clock.data.location &&
        npc.lastSeenAt !== null &&
        npc.lastSeenAt >= stage.sceneStartedAt,
    )
  ) {
    return false;
  }
  const present = Object.values(npcs.data.npcs).filter((npc) => onStage(npc, stage));
  return (
    clock.data.location !== null &&
    present.length > 0 &&
    present.every(
      (npc) =>
        npc.alive &&
        !npc.role.startsWith(NPC_UNDECIDED_PREFIX) &&
        (npc.vitals === null ||
          (npc.vitals.condition === "up" &&
            npc.vitals.injuries.length === 0 &&
            npc.vitals.symptoms.length === 0)),
    )
  );
}
