import { stateOf } from "../../domains";
import type { RuleModule } from "../../kernel/system";
import type { WorldState } from "../../kernel/world";
import { CombatStateSchema } from "../../systems/combat";
import { HealthStateSchema } from "../../systems/health";
import { NpcStateSchema } from "../../systems/npc";
import { registry } from "../../systems/registry";
import { WorldClockStateSchema } from "../../systems/world";
import { CORE_COMMANDS } from "../core-commands";

const BODY_FACTS =
  /伤|创口|流血|出血|咳血|吐血|中弹|中枪|击中|打中|撞中|擦破|蹭破|破皮|跌倒|摔倒|跌落|摔落|淤青|青紫|红肿|血迹|鲜血|疼|痛|包扎|缝合|治疗|急救|止血|医疗|医生|诊所|痊愈|伤愈|昏迷|倒下|休克|濒死|死亡|断气|尸体|死了|死去|失去意识|断肢|截肢|骨折|断裂|碎裂|灼|烫|缺氧|窒息|抽搐|服药|吃药|用药|注射|医疗针/u;
const WEAPON_FACTS =
  /掏枪|拔枪|举枪|持枪|收枪|开枪|射击|换枪|扔枪|丢枪|枪口|拔刀|收刀|挥刀|砍|开火|扣动扳机|握住|握紧|持用|武器|手枪|步枪|霰弹|冲锋枪|左轮|机枪|战斗|交火/u;
const CASH_FACTS =
  /钱|现金|欧元|欧币|转账|账户|余额|扣款|扣除|收款|到账|报酬|酬金|酬劳|尾款|定金|订金|退款|退还|赔款|赔偿|小费|欠款|欠账|零钱|赃款|收入|付款|支付|结账/u;
const CONTACT_FACTS = /通讯|通信|电话|号码|名片|联系|好友|拉黑|删号|删掉|频道|呼叫/u;
const ACCOUNT_FACTS = /人情|承诺|答应|托付|欠|债|还清|偿还|回报|报答|帮忙|约定|约好/u;
const CLOTHING_FACTS = /换装|穿上|穿着|脱下|脱掉|外套|夹克|上衣|内衣|衬衫|裤|裙|靴|衣服|服装/u;
// 目录/穿着描写只需身份核对；实物变化不要求附近另有物名，避免漏掉“我脱了”“她递给我”。
const ITEM_CHANGE_FACTS =
  /买(?!卖)|(?<!买)卖|购买|购入|购得|购置|出售|换上|换下|换掉|换得|换来|换走|交换|换装|取得|获得|得到|得了|赠与|赠送|获赠|收到|捡|拾|缴获|抢走|抢到|夺走|偷走|窃取|搜出|拿起|拿出|拿走|拿来|取出|取走|取来|取下|掏出|摸出|拔出|递|交给|交到|交还|交出|交付|送给|还给|塞给|塞进|放进|给了|给我|给你|接过|接住|收下|归还|退还|借出|借走|借来|借给|遗失|失去|丢失|丢掉|丢弃|扔掉|扔下|扔出|投出|投掷|抛弃|损坏|摔碎|烧毁|毁掉|用掉|用完|消耗|耗尽|使用|服用|服下|服药|吃药|用药|吞下|喝下|喝掉|喝了|喝光|喝完|吃完|吃掉|吃下|吃了|注射|穿(?!着)|脱|戴(?!着)|摘下|摘掉|装备|装上|装好|装入|装到|装了|装进|装回|卸下|卸掉|拆下|拆掉|拆了|拆开|拆卸/u;
// 不过滤否定词：不再营业、没货、取消订货同样可能是需要落账的实际变化。
const SHOP_BUSINESS_FACTS =
  /营业|开张|歇业|停业|开店|关店|闭店|开门|关门|接单|售罄|卖光|断货|缺货|无货|没货|库存|人员|更替|换人|交接|接手|接替|雇佣|雇员|解雇|辞退|店员|服务员|经营者|看店|代班|值班|接班|轮班|换班|顶班|负责|照看|离场|离开|走了|死亡|死了/u;
const SHOP_ORDER_FACTS =
  /订货|订购|订单|补货|进货|供货|预订|采购|取消|撤销|交货|发货|送货|到货|断供|延期|拒收/u;
const COMPANION_FACTS = /同行|同伴|跟着|跟我|跟上|结伴|一起走|带路|离队|散伙|分别|告别/u;
const DEADLINE_FACTS =
  /约定|约好|期限|限期|截止|到期|最晚|明天|后天|下周|下个月|\d+\s*(?:小时|分钟|天后|日后|周后)/u;

export interface ExtractCommandSelection {
  readonly includeNpcCreate: boolean;
  readonly includeNpcProfile: boolean;
  readonly includeNpcBody: boolean;
  readonly catalogFacts: boolean;
  readonly tradeFacts: boolean;
  readonly requestedDomains: readonly string[];
}

/** 模块提供候选动作，再按本轮事实与持续状态收紧高体积的基础协议。 */
export function selectExtractCommands(
  world: WorldState,
  modules: readonly RuleModule[],
  text: string,
  options: ExtractCommandSelection,
): readonly string[] {
  const commands = new Set<string>([
    ...CORE_COMMANDS,
    ...modules.flatMap((module) => module.commands ?? []),
  ]);
  const forced = new Set(options.requestedDomains);
  const set = (type: string, enabled: boolean) => {
    if (enabled) commands.add(type);
    else commands.delete(type);
  };
  const combat = CombatStateSchema.safeParse(stateOf(world, "combat"));
  const inCombat = !combat.success || combat.data.active !== null;
  const health = HealthStateSchema.safeParse(stateOf(world, "health"));
  const ongoingInjury =
    !health.success || health.data.condition !== "up" || health.data.injuries.length > 0;
  const bodyFacts = inCombat || ongoingInjury || BODY_FACTS.test(text);
  const clock = WorldClockStateSchema.safeParse(stateOf(world, "world"));
  const deadlineFacts =
    !clock.success ||
    clock.data.deadlines.some((deadline) => deadline.handledAt === null) ||
    DEADLINE_FACTS.test(text);
  const npcs = NpcStateSchema.safeParse(stateOf(world, "npc"));
  const companionFacts =
    !npcs.success ||
    Object.values(npcs.data.npcs).some((npc) => npc.following) ||
    COMPANION_FACTS.test(text);
  set(
    "item",
    ITEM_CHANGE_FACTS.test(text) ||
      (options.catalogFacts &&
        (options.tradeFacts || inCombat || ongoingInjury || options.includeNpcBody)),
  );
  set("shopBusiness", commands.has("shopBusiness") && SHOP_BUSINESS_FACTS.test(text));
  set("shopOrder", commands.has("shopOrder") && SHOP_ORDER_FACTS.test(text));
  set("weaponHold", inCombat || WEAPON_FACTS.test(text));
  set("damage", bodyFacts);
  set("heal", bodyFacts);
  set("healthCondition", bodyFacts || forced.has("health"));
  set(
    "humanity",
    modules.some((module) => module.id === "cyberpsychosis"),
  );
  set("deadline", deadlineFacts);
  set("trade", options.tradeFacts);
  set("loot", CASH_FACTS.test(text));
  set("npc", options.includeNpcCreate);
  set("npcUpdate", options.includeNpcProfile);
  for (const type of [
    "npcDeath",
    "npcHurt",
    "npcHeal",
    "npcGear",
    "npcChrome",
    "npcHumanity",
    "npcScan",
  ])
    set(type, options.includeNpcBody);
  set("npcOutfit", CLOTHING_FACTS.test(text));
  set("npcCompanion", companionFacts);
  set("ledger", ACCOUNT_FACTS.test(text) || CASH_FACTS.test(text));
  set("ledgerSettle", ACCOUNT_FACTS.test(text) || CASH_FACTS.test(text));
  set("phoneContact", CONTACT_FACTS.test(text));

  // 基础七项不全属于某个规则模块；合法补域须一并恢复，避免物件/伤势/期限无路可补。
  // 只恢复本次已核验证据所请求的模块，不能把一次请求变成全领域常驻。
  if (forced.size > 0) {
    for (const type of CORE_COMMANDS) commands.add(type);
    for (const module of modules) {
      if (forced.has(module.id)) {
        for (const type of module.commands ?? []) commands.add(type);
      }
    }
  }
  return registry.commandTypes().filter((type) => commands.has(type));
}
