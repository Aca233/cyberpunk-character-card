import { stateOf } from "../../domains";
import { projectState } from "../../game";
import type { LogRecord } from "../../kernel/turnlog";
import type { WorldState } from "../../kernel/world";
import { NpcStateSchema } from "../../systems/npc/schema";
import { narrativeContract } from "../block";
import { COMMAND_DOC_LEGEND, commandDoc } from "../doc";
import { routeExtractDomains } from "../pipeline/router";
import { extractSpeech } from "../speech";
import { turnContext } from "../turn-context";
import { extractArtGuides } from "./art-guides";
import { auxiliaryContext } from "./auxiliary-context";
import { extractCatalogData } from "./catalogs";
import {
  formatInput,
  type NarratorPlan,
  type NarratorPrompt,
  type PromptExtras,
  stageModules,
} from "./context";
import { BOOKKEEPING_BASE, systemMessage, userMessage } from "./layers";

export const EXTRACT_TEMPERATURE = 0;

export const EXTRACT_STAGE = `【按定稿同步状态】
以结算前快照为起点，只记录定稿正文中已经发生的结果。成败、实付价格、交付、身体和关系变化均以正文为准。目录和路线只供定位，禁止重新定价、模拟后果或补演。已结算的界面操作已含在快照中，只记之后发生的变化。玩家明确的否定、消费上限或选择与实际结果直接冲突时，列入 hard_conflict 并附原句。
- 只返回一个 JSON 对象。根字段 narrativeChanges 内必须有 updates、creates、removals、facts、unresolved 五个数组，单条也用数组，无变化填 []。可选字段无内容时省略，接口要求提供时填 null。明确清空集合才写空数组。
- updates 每项用 target.kind 和 target.id 定位实体，变化字段放入 set 或 delta。正文给出最终值用 set，只说明增减用 delta，每个字段择一种写法。每笔独立增减用不同 id，同一事项只记一次。evidence 为正文片段组成的字符串数组。时间以游戏分钟为单位，短暂停顿可以不推进时间。
- 本轮短名（localId 和 updates 每项的 id）只用小写英文字母、数字和连字符，以字母或数字开头。引用本轮新增实体时写 new:短名，已有实体沿用快照中的原始 id。
- 现金与实物分别登记。现金的 target.kind 为 economy，target.id 为 player。实付写负数 delta.eddies，明确写出余额时只填 set.eddies。计入自由服务、路费和委托实收。金额与余额互相矛盾且没有其他收支时列入 hard_conflict。净变化为零时，有后续意义的经过仍可记入 facts。holding 以物品 id 记玩家随身总数量，包括穿戴和快捷栏。独立物品用 item 的 holder 记去向，创建时填写当下持有人，交给玩家即自动入包。装备变动只写最终装备。
- 逐人核对本轮当面出场，包括无台词的到场、留在现场和当面互动。已有卡用原 id 在 updates 写 npc 的 set.met=true，即使以前见过、地点没变或同时更新了关系与记忆也要刷新。新建人物在 creates 写 value.met=true。转场或离场时写明人物自己的最终 location，区分后台位置与玩家最后确认地点。仅电话、消息、录像、回忆和他人提及时省略 met。
- creates 新实体以 localId 为本轮短名，其他字段可用 new:短名 引用。复用已有身份，明确抵达才改 world/world 的 location。新地点登记 name 和 in 所属城区。新人物只填正文已给出的身份、外貌、声线和随身物。实际来信建 message，主动发信标 sender=player。回复按钮只指定目标，正文确认已发出才更新该 message 的 reply，草稿和未发送内容不记。行程如有完整时间与费用可另存 trip，车辆随行时记车辆的最终位置。受伤建 injury，包扎更新 treated，痊愈才移除伤口。闪回仅可更新 character 的 flashback、pastFact。
- facts 每项用 action=create 和 localId 新增长期事实、承诺、计划、疑问或带来源的说法。只询价时用 value.kind=report，把报价和条件放在 value.text。更新或兑现时用 action=update 或 resolve，沿用原 id。事实依据写在 value.evidence 对象中，含 source 和 quote。没有专用字段的状态按已知粒度记录，避免杜撰数值。unresolved 只列直接矛盾、关键对象无法定位或需要定性保存的细节。人物说法、提议和输入意图不能当成已发生的变化。提交前核对所有已发生的收支、物品去向、身体变化和最终地点。
- sceneMemory、sceneEnd、summary、choices 与 narrativeChanges 同级。sceneMemory.text 简要更新本场经过。收场才设 sceneEnd 并附 summary。choices 给出 2–4 个玩家可以选择的不同方向，结束时可留空。`;

export const EXTRACT_FORMAT = `${COMMAND_DOC_LEGEND}\n${commandDoc("NarrativeExtract", narrativeContract.schema, true)}`;
export function extractRules(): string {
  return systemMessage("extract", [BOOKKEEPING_BASE, EXTRACT_STAGE, EXTRACT_FORMAT]);
}

/** ④ 抽取：辅助模型读局面、玩家输入和定稿的正文，只输出 JSON */
export function buildExtractPrompt(
  world: WorldState,
  records: readonly LogRecord[],
  plan: NarratorPlan,
  extras: PromptExtras,
  narrative: string,
  routeHints: {
    readonly newNpcLikely?: boolean;
    readonly speech?: ReturnType<typeof extractSpeech>;
  } = {},
): NarratorPrompt & { readonly contract: typeof narrativeContract } {
  const context = extras.context ?? turnContext(world, records, plan.input);
  const speech =
    routeHints.speech ?? extractSpeech(narrative, NpcStateSchema.parse(stateOf(world, "npc")).npcs);
  narrative = speech.narrative;
  const view = projectState(world, context.promptRecords, extras.data);
  const data = extractCatalogData(world, extras.data ?? {});
  const route = routeExtractDomains(
    world,
    plan.input,
    stageModules(world, plan.input, extras, narrative),
    narrative,
    { data, newNpcLikely: speech.newSpeaker || Boolean(routeHints.newNpcLikely) },
  );
  const modules = route.modules;
  // 路由只决定补充哪些只读材料，所有回合使用同一个可写协议。
  const scene = auxiliaryContext(
    world,
    records,
    view,
    plan,
    { ...extras, context },
    `${plan.input.text}\n${narrative}`,
    true,
    new Set(modules.map((m) => m.id)),
    speech.speakers,
  );
  const artGuides = extractArtGuides(
    narrative,
    route.includeCatalogLookup,
    route.includeNpcCreate || route.includeNpcProfile,
    extras.compactCatalogs,
  );
  const content = userMessage({
    scene,
    input: `【玩家输入】\n${formatInput(plan.input)}`,
    after: [
      ...artGuides,
      extras.decided?.length ? `【本轮操作与条件】\n${extras.decided.join("\n")}` : undefined,
      speech.attribution,
      `【本轮定稿正文】\n${narrative}`,
    ],
    reminder: context.flashback
      ? "本轮为闪回，现实状态冻结。"
      : "只提交定稿正文相对于快照的实际变化。",
  });
  const system = systemMessage("extract", [BOOKKEEPING_BASE, EXTRACT_STAGE]);
  return {
    contract: narrativeContract,
    rules: system.length,
    messages: [
      { role: "system", content: system, schemaFallbackContent: extractRules() },
      { role: "user", content },
    ],
    modules: modules.map((m) => m.id),
  };
}
