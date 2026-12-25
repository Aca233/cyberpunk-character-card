import { projectNarrativeState } from "../../game";
import type { LlmRequest } from "../../kernel/ports";
import { evidenceMatches } from "../../shared/evidence";
import { type ExtractShape, readExtractShape } from "../block";
import { DEFAULT_WINDOW, requestInputTokens } from "../budget";
import { NarratorStageError } from "../checkpoint";
import { responseJsonSchema } from "../doc";
import { changeSources, pendingDomain, type Unresolved } from "../extract-sources";
import type { ExtractDomain } from "../extract-wire";
import { buildExtractPrompt, EXTRACT_TEMPERATURE, estimateTokens } from "../prompts";
import { missingEntityContext } from "../prompts/auxiliary-context";
import { jsonSchema, objectOf } from "../semantic/wire-codec";
import type { extractSpeech } from "../speech";
import type { ExtractStageContext } from "./extract-context";
import {
  addUsage,
  NarratorBlockedError,
  NarratorEmptyReplyError,
  NarratorIncompleteReplyError,
  noteOnce,
} from "./types";

// 兼容端可能内联全部 $ref 并为每个对象添加 propertyOrdering（旧式 responseSchema）。
// 在原有严格协议/文字回退估算之上另取上界；不改变发送的 schema 或通用统计口径。
const expandedCosts = new WeakMap<object, number>();
function extractInputTokens(
  request: LlmRequest,
  sparse: ReturnType<typeof buildExtractPrompt>["sparseSchema"],
) {
  let cost = expandedCosts.get(sparse);
  if (cost === undefined) {
    const inline = JSON.stringify(jsonSchema(sparse), (_key, value: unknown) => {
      const node = objectOf(value);
      const props = objectOf(node?.properties);
      return props ? { ...node, propertyOrdering: Object.keys(props) } : value;
    });
    cost = Math.max(
      estimateTokens(inline),
      estimateTokens(JSON.stringify(request.responseFormat?.sparseSchema ?? {})),
    );
    expandedCosts.set(sparse, cost);
  }
  const native = requestInputTokens({
    purpose: request.purpose,
    messages: request.messages.map(({ role, content }) => ({ role, content })),
  });
  return Math.max(requestInputTokens(request), native + cost);
}

function pendingItems(shape: ExtractShape) {
  return shape.narrativeChanges.unresolved.filter((row) => row.kind === "missing_context");
}

function lookupQuery(rows: readonly Unresolved[]) {
  return rows
    .map((row) => [row.target?.id, row.reason, ...(row.evidence ?? [])].join(" "))
    .join("\n");
}

export function lookupMissingContext(ctx: ExtractStageContext, shape: ExtractShape) {
  if (shape.narrativeChanges.unresolved.some((row) => row.kind === "hard_conflict"))
    return undefined;
  const missing = pendingItems(shape);
  if (!missing.length) return undefined;
  const data = ctx.deps.data ?? {};
  const entities = missingEntityContext(
    ctx.world,
    projectNarrativeState(ctx.world, ctx.records, data),
    data,
    lookupQuery(missing),
  );
  // 缺的是契约时，即使没有可检索的实体（例如玩家突然受伤或需新建人物卡），也要走同一次补查。
  return (
    entities ??
    (missing.some((row) => row.target?.kind === "uncovered" || pendingDomain(row) === "people")
      ? JSON.stringify({ entries: [], jobs: [], deadlines: [] })
      : undefined)
  );
}

export type ExtractRetryContext =
  | { readonly kind: "lookup"; readonly context: string; readonly shape: ExtractShape }
  | {
      readonly kind: "heal";
      readonly domains?: readonly ExtractDomain[];
      readonly ledgerReview?: boolean;
      readonly failure: string;
      readonly shape: ExtractShape;
    };

function pendingError(reason: string) {
  return new NarratorStageError("extract", `已保留正文，状态待同步。${reason}`, true, "narrated");
}

/** 引文只用于把补查逐项对回原事件；主体、金额与是否真的发生仍须交结算核验。 */
function checkUncovered(
  rows: readonly Unresolved[],
  narrative: string,
  delta?: ExtractShape,
  prior?: ExtractShape,
) {
  const sources = delta && changeSources(delta.narrativeChanges, prior?.narrativeChanges);
  for (const row of rows) {
    if (row.target?.kind !== "uncovered") continue;
    const domain = pendingDomain(row);
    if (
      !domain ||
      !row.evidence?.length ||
      row.evidence.some((quote) => !evidenceMatches(narrative, quote))
    )
      throw pendingError("未覆盖事件缺少有效的变化域或定稿原句。");
    if (
      sources &&
      !delta?.narrativeChanges.unresolved.some(
        (pending) =>
          pending.kind === "missing_context" &&
          pending.target?.kind === "uncovered" &&
          pending.target.id === domain &&
          row.evidence?.every((quote) => pending.evidence?.includes(quote)),
      ) &&
      !row.evidence.every((quote) =>
        sources.some(
          (source) =>
            source.domain === domain &&
            source.evidence?.some(
              (cited) => evidenceMatches(narrative, cited) && evidenceMatches(cited, quote),
            ),
        ),
      )
    )
      throw pendingError(`补查未能核实 ${domain} 变化：${row.reason}`);
  }
}

export async function requestExtractShape(
  ctx: ExtractStageContext,
  speech: ReturnType<typeof extractSpeech>,
  retry?: ExtractRetryContext,
): Promise<ExtractShape> {
  const { deps, world, records, plan, extras, preparedData, narrative, b } = ctx;
  const correction = retry?.kind === "heal" ? retry : undefined;
  const prior = retry?.shape;
  const domains = retry?.kind === "heal" ? retry.domains : undefined;
  const missing = prior && !domains ? pendingItems(prior) : [];
  checkUncovered(missing, speech.narrative);
  const reopen = domains
    ? [...domains]
    : missing.map(pendingDomain).filter((domain) => domain !== undefined);
  const incremental = !!domains;
  if (correction && !incremental) {
    for (const { domain } of changeSources(correction.shape.narrativeChanges)) reopen.push(domain);
  }
  deps.onStage?.({
    stage: "extract",
    label: retry?.kind === "heal" ? "校正状态冲突" : "同步状态",
    detail:
      retry?.kind === "lookup"
        ? "从本轮原始存档补查对象身份和未覆盖变化"
        : correction
          ? "按结算诊断修正本轮变化"
          : "按定稿正文记录本轮实际变化",
  });
  const window = deps.auxContextWindow ?? deps.contextWindow ?? DEFAULT_WINDOW;
  const output = deps.auxMaxOutputTokens ?? Math.max(1, Math.min(16_384, Math.floor(window / 4)));
  const prompt = buildExtractPrompt(
    world,
    records,
    plan,
    {
      ...extras,
      plannerContext: preparedData.plannerContext,
      compactCatalogs: false,
      decided: preparedData.decided,
      recalled: [...preparedData.recalled, ...preparedData.expanded],
    },
    narrative,
    {
      newNpcLikely: !!preparedData.newNpcLikely || reopen.includes("people"),
      speech,
      ledger: ctx.ledger,
      reopen,
      lookup: lookupQuery(missing),
      lookupOnly: incremental || (retry?.kind === "lookup" && reopen.length === missing.length),
      revision: correction?.ledgerReview ? "ledger" : incremental,
    },
  );
  const supplement: LlmRequest["messages"][number][] = [];
  if (retry?.kind === "lookup") {
    // 增量可能引用上一包新建的对象；传短名和身份，不再次提交已确认的账目。
    const refs = retry.shape.narrativeChanges.creates.map(({ kind, localId, value }) => ({
      kind,
      id: `new:${localId}`,
      name:
        "name" in value ? value.name : "definition" in value ? value.definition.name : undefined,
    }));
    supplement.push({
      role: "user",
      content: `【同一基线补充的对象资料】${retry.context}${refs.length ? `\n本轮新增对象（只供引用）：${JSON.stringify(refs)}` : ""}\n本地目录与实体资料仍只是身份候选，不证明本轮发生、持有、安装或成交；只在定稿正文原句确有对应对象且能唯一匹配时复用 id。正文提到但未列入 Planner/共享候选的物品或义体，也须按称呼回查本地目录；不能唯一确认就继续保留 unresolved(missing_context)，不得另造型号。\n只提交以下待确认项的增量变化，不重复原账目。target.kind=uncovered 时 target.id 为本次补开的变化域，不是实体 id。逐项保留其定稿原句作为对应变化的 evidence；仍无法确认的项保留在 unresolved。\n待确认项：${JSON.stringify(missing)}`,
    });
  } else if (correction) {
    supplement.push({
      role: "user",
      content: incremental
        ? `【定向复核】${correction.failure}`
        : `【同步诊断】${correction.failure}\n以同一份正文和结算前快照按分桶格式校正原变化，保留其他已确认事项。若原文确有不可调和矛盾，将其放入 unresolved(hard_conflict)。\n原变化如下：\n${JSON.stringify(correction.shape)}`,
    });
  }
  let request: LlmRequest = {
    purpose: "aux",
    temperature: EXTRACT_TEMPERATURE,
    reasoningEffort: "minimal",
    maxOutputTokens: output,
    responseFormat: responseJsonSchema("extract", prompt.contract.schema, {
      descriptions: true,
      sparseSchema: prompt.sparseSchema,
    }),
    messages: [...prompt.messages, ...supplement],
    ...(deps.saveId ? { cacheKey: `cp:${deps.saveId}:extract:bucketed` } : {}),
  };
  let tokens = extractInputTokens(request, prompt.sparseSchema);
  if (tokens + output > window) {
    request = { ...request, messages: [...prompt.compactMessages(), ...supplement] };
    tokens = extractInputTokens(request, prompt.sparseSchema);
    noteOnce(b.notes, "辅助窗口紧张，已切换为精简目录模式");
  }
  // 连接的输出上限不是保底配额。保留完整正文、字段与证据，先释放过量的输出预留。
  if (tokens + output > window && window - tokens >= 4096) {
    request = { ...request, maxOutputTokens: window - tokens };
    noteOnce(b.notes, `辅助窗口紧张，本次同步输出上限调整为 ${window - tokens}，正文与凭据未截断`);
  } else if (tokens + output > window)
    throw pendingError(
      `同步需要 ${tokens} 输入和 ${output} 输出，超过辅助窗口 ${window}，请调整窗口或输出上限后重试。`,
    );
  const contract = { schema: prompt.contract.schema, doc: prompt.format, decode: readExtractShape };
  b.groundExtractRepair(
    request.messages
      .slice(1)
      .map((m) => m.content)
      .join("\n\n"),
  );
  try {
    const reply = await b.call(request);
    if ("blocked" in reply)
      throw new NarratorBlockedError(`状态同步被拦截，已保留正文。${reply.blocked}`);
    b.auxUsage = addUsage(b.auxUsage, reply.usage);
    if (!reply.text.trim())
      throw new NarratorEmptyReplyError("辅助模型返回空回复，已保留正文，状态待同步。");
    const result = await b.readExtract(reply.text, contract, "aux");
    if (!result) throw pendingError(b.dropped.at(-1)?.reason ?? "变化集格式有误");
    if (!retry && result.itemFlows === undefined)
      throw pendingError("辅助模型未提交实物核对清单 itemFlows（无实物转手须明确填 []）。");
    if (result.revision && !incremental) throw pendingError("本次不是定向复核，不能提交替换指令");
    if (!correction?.ledgerReview && result.ledgerReview?.some((row) => row.sourceKey))
      throw pendingError("只有复核交接单时可以使用临时原账编号。");
    if (!incremental && result.itemFlows?.some((flow) => flow.delta === 0))
      throw pendingError("实物核对清单不应包含零变化项，无实物转手须填 []。");
    checkUncovered(pendingItems(result), speech.narrative);
    if (missing.length) checkUncovered(missing, speech.narrative, result, prior);
    return result;
  } catch (error) {
    b.checkAborted();
    if (error instanceof NarratorIncompleteReplyError)
      throw pendingError(`状态同步中断。${error.message}`);
    throw error;
  }
}
