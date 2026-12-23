import type { LlmMessage } from "../../kernel/ports";
import { schemaDoc } from "../doc";
import { type PlannerEntityKind, PlannerResultSchema } from "../stages";

/** Planner 的边界：提名候选和检索意图，不裁决发生了什么。 */
export const PLANNER_STAGE = [
  "你是本轮上下文规划器，只为后续模型阶段提出候选和检索意图。",
  "结合现场、近期对话和已执行操作理解指代与省略，例如接续上一轮的提议；不要把愿望、假设、问句、计划、威胁、转述或条件句改写成已经发生的事件。",
  "不得输出剧情结论、状态变化、命令、结算、授权或因果裁决；候选命中只代表可检索对象，不代表对象已出现、已互动、已持有或已改变状态。",
  "entityReferences 仅引用随请求提供的候选池 ID。候选池 facts 是当前已知背景，只可帮助辨认对象和场景，不是本轮输入证据，也不能据此断言本轮发生变化。候选池没有可靠且唯一的对象时 resolution=unresolved、candidateIds=[]，用原文称呼和简短 unresolvedReason 描述线索；不得编造 ID。",
  "输入明确提及的疑似新人物放入 possibleNewPeople，引用玩家原句并说明待核对线索；不能据此认定人物已经进入场景、建档、说话或行动。",
  "物品和义体按输入里的具体称呼提出检索。未知型号、代号或类别不得猜补为目录产品；标为 unresolved，不生成规格、能力或来源。",
  "memoryQueries 只在输入明确依赖过去关系、承诺、经历或线索时提出短查询；不要虚构记忆内容。sceneNeeds 用短检索词描述场景可能需要的人物职业、配装类别、地点或前文提及的商品；即使输入没点名，也可据前情提出这类查询，不宣称其存在。",
  "简短输出 JSON，四个数组无需求时填 []，每条 evidence 从本轮玩家输入逐字摘录（可引用指代词），mention 必须在该引文内，candidate 只列一个 ID。",
].join("\n");

export const PLANNER_FORMAT = schemaDoc(PlannerResultSchema);

export interface PlannerPromptInput {
  readonly playerInput: string;
  readonly scene: string;
  /** 仅放调用方已核对的候选资料；规划器只能引用其中的 ID。 */
  readonly knownCandidates?: readonly {
    readonly kind: PlannerEntityKind;
    readonly id: string;
    readonly name: string;
    readonly aliases?: readonly string[];
    readonly facts?: readonly string[];
  }[];
  /** 可选的记忆标题/索引词，不含待规划器推断的剧情结论。 */
  readonly memoryIndex?: readonly string[];
}

/** 仅构造 Planner 输入，不调用模型，也不改变现有判定/叙事/抽取协议。 */
export function buildPlannerPrompt(input: PlannerPromptInput): readonly LlmMessage[] {
  const candidates = input.knownCandidates ?? [];
  const memoryIndex = input.memoryIndex ?? [];
  const user = [
    input.scene,
    "【可核对的既有对象候选；只能引用这些 ID，不可从名称自行造 ID】",
    JSON.stringify(candidates),
    "【可检索记忆索引；仅用于提出查询，不代表相关记忆已经核实】",
    JSON.stringify(memoryIndex),
    "【玩家原始输入】",
    input.playerInput,
  ].join("\n");
  return [
    {
      role: "system",
      content: PLANNER_STAGE,
      schemaFallbackContent: `${PLANNER_STAGE}\n\n${PLANNER_FORMAT}`,
    },
    { role: "user", content: user },
  ];
}
