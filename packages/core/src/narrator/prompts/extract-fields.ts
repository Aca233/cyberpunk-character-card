import { stateOf } from "../../domains";
import type { WorldState } from "../../kernel/world";
import type { TurnInput } from "../../schemas/turn";
import type { BraindanceState } from "../../systems/braindance/schema";
import type { CombatState } from "../../systems/combat/schema";
import type { CyberwareState } from "../../systems/cyberware/schema";
import type { HealthState } from "../../systems/health/schema";
import type { ShardsState } from "../../systems/shards/schema";
import type { TravelState } from "../../systems/travel/schema";
import type { WorldClockState } from "../../systems/world/schema";
import type { ExtractDomain, ExtractSelection, ExtractWireDoc } from "../extract-wire";
import type { ExtractRoutePlan } from "../pipeline/router";
import type { extractSpeech } from "../speech";

/** 路由只选本次发送的字段和参考资料，不判定事件已经发生。活跃状态与定稿均可独立开域。 */
export function selectExtractFields(
  world: WorldState,
  input: TurnInput,
  route: ExtractRoutePlan,
  speech: ReturnType<typeof extractSpeech>,
  text: string,
  flashback: boolean,
  reopen: readonly ExtractDomain[] = [],
): ExtractSelection {
  const modules = new Set(route.modules.map((module) => module.id));
  const has = (...ids: string[]) => ids.some((id) => modules.has(id));
  const health = stateOf<HealthState>(world, "health");
  const clock = stateOf<WorldClockState>(world, "world");
  const combat =
    has("combat") ||
    !!stateOf<CombatState>(world, "combat").active ||
    /交火|枪战|交战|战斗|火拼|对峙|停火|敌人|中弹|中枪/.test(text);
  const travel = !!input.travel || has("travel");
  // “去柜台”会激活出行模块，但不会因此需要整套载具增删与车型清单。
  const vehicles =
    !!input.travel?.vehicle ||
    stateOf<TravelState>(world, "travel").vehicles.some((vehicle) => !vehicle.abandoned) ||
    /车|摩托|载具|驾驶|引擎|油门|后备箱/.test(text);
  const trade =
    has("commerce") ||
    /订货|商店|开业|停业|柜台|货架|退货|多少钱|问价|询价|售价|开价|标价|付了|交钱|找零|花了|扣了|余额|现金|款项|入账|转给|转了|欧金|€\$/.test(
      text,
    );
  const shards = has("shards") || stateOf<ShardsState>(world, "shards").slots.length > 0;
  const bd = has("braindance") || !!stateOf<BraindanceState>(world, "braindance").active;
  const body =
    combat ||
    has("cyberware", "cyberpsychosis", "suppressant", "trauma") ||
    health.condition !== "up" ||
    health.injuries.length > 0 ||
    health.painSuppressed ||
    /受伤|伤口|伤势|创口|划伤|刺伤|擦伤|灼伤|砍伤|割伤|烫伤|摔伤|伤痕|重伤|轻伤|伤了|受创|流血|出血|失血|中枪|中弹|击中|贯穿|疼痛|包扎|治疗|救治|急救|止血|痊愈|康复|死亡|身亡|断气|毙命|死了|濒死|昏迷|失去意识|倒下|断肢|截肢|症状|休息|休整|睡|醒来|用药|服药|服下|止痛|注射/.test(
      text,
    );
  // 义体拆件与普通物品共用 items 域，但普通交付不必携带拆件建档和销毁协议。
  const parts =
    has("cyberware") ||
    Object.values(stateOf<CyberwareState>(world, "cyberware").parts).some(
      (part) => part.holder === "player",
    ) ||
    /拆件|义体部件|回收件/.test(text);
  const gunsmithActive =
    has("gunsmith") ||
    /枪匠|工坊|改装|加装|拆下|解锁|消音器|瞄准镜|制退器|智能联锁|固锁/.test(text);
  const merchantActive =
    has("merchant") || /停业|歇业|关门|开业|恢复营业|接替|顶班|订货|预订|取消订单/.test(text);
  const items =
    parts ||
    trade ||
    combat ||
    shards ||
    gunsmithActive ||
    merchantActive ||
    has("safehouse", "suppressant") ||
    route.includeCatalogLookup ||
    /物品|物件|递出|交给|交还|交付|拿走|拿到|收回|收起|放下|拾起|带走|归还|领到|丢了|失去|取出|取走|掉落|赠予|装备|卸下|穿上|脱下|背包|入手|饮用|喝下|吃掉|吞下|注射|包扎|手雷|投掷/.test(
      text,
    );

  const fields: ExtractSelection = {
    world:
      travel ||
      has("stealth", "jobs", "events") ||
      combat ||
      clock.deadlines.some((row) => row.handledAt === null) ||
      /地点|限期|期限|截止|倒计时|限时|约定|新地方|抵达|进入|走进|来到|到了/.test(text)
        ? true
        : ["time", "timeDelta", "location", "evidence"],
    people:
      route.includeNpcCreate || route.includeNpcProfile
        ? true
        : combat ||
            has("cyberware") ||
            /换装|穿上|脱下|换上|缴械|装备|外貌|递给|交给|送给|塞给|借给|收下|拿走|接过/.test(text)
          ? ["presence", "records", "profiles", "ties"]
          : ["presence", "records", "ties"],
    facts: true,
  };
  if (
    trade ||
    travel ||
    gunsmithActive ||
    has("jobs", "trauma", "safehouse", "sidegigs", "ncpd", "heat", "cyberware", "adult-services") ||
    /钱|费用|报酬|赔偿|欧元|欧币|酬金|赊账/.test(text)
  )
    fields.cash = true;
  if (items) {
    const itemFields: (keyof NonNullable<ExtractWireDoc["items"]>)[] = [
      "holdings",
      "removeHoldings",
      "equipment",
      "itemUpdates",
      "newItems",
      "placements",
      "shopStock",
      "supplyUses",
      "consumptions",
    ];
    if (gunsmithActive) itemFields.push("weaponMods", "gunsmith");
    if (merchantActive) itemFields.push("merchantOps");
    if (parts) itemFields.push("parts", "newParts", "removeParts");
    fields.items = itemFields;
  }
  if (combat) fields.combat = true;
  if (body) fields.body = true;

  const society: (keyof NonNullable<ExtractWireDoc["society"]>)[] = [];
  if (has("jobs")) society.push("jobs", "newJobs");
  if (
    input.replyTo !== undefined ||
    has("jobs") ||
    speech.lines.some((line) => line.channel === "消息") ||
    /消息|信息|短信|来信|发信|回信|回了|发给|联络|回复|通讯|手机/.test(text)
  )
    society.push("messages", "newMessages");
  if (has("factions")) society.push("factions");
  if (has("events", "heat", "ncpd") || combat) society.push("heat");
  if (has("trauma") || /创伤小组|医疗保险|会籍/.test(text)) society.push("trauma");
  if (vehicles) society.push("vehicles", "newVehicles", "removeVehicles");
  if (travel || vehicles) society.push("trips");
  if (flashback || has("flashback") || /闪回|过往|回到现在/.test(text)) society.push("character");
  if (has("sidegigs") || /拳赛|赛车|比赛|竞速/.test(text)) society.push("sidegigs");
  if (has("ncpd") || /NCPD|警情|警用频道/i.test(text)) society.push("ncpd");
  if (has("arcs")) society.push("arcs");
  if (has("nemesis") || combat || /宿敌|结仇/.test(text)) society.push("nemeses");
  if (has("safehouse")) society.push("homes");
  if (society.length) fields.society = society;

  const netspace: (keyof NonNullable<ExtractWireDoc["netspace"]>)[] = [];
  if (has("hacking")) netspace.push("hacking");
  if (shards) netspace.push("shards");
  if (bd) netspace.push("braindance");
  if (netspace.length) fields.netspace = netspace;
  for (const domain of reopen) fields[domain] = true;
  return fields;
}
