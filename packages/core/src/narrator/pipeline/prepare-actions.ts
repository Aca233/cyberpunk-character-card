import { stateOf } from "../../domains";
import { CommerceStateSchema } from "../../systems/commerce/schema";
import { sandevistanOf } from "../../systems/cyberware";
import { type PlannedTrip, tripText } from "../../systems/travel";
import { pendingUiActions } from "../../ui-actions";
import { ActionIntentsSchema } from "../action-preflight";
import { NarratorStageError } from "../checkpoint";
import { evidenceMatches } from "../evidence";
import { preparePurchases } from "../merchant-settlement";
import { buildIdLookup, normalizeBuyIds } from "../normalize-ids";
import { hardHackBlockReason, type NarratorPlan } from "../prompts";
import {
  type CounterHackRuling,
  CounterHackRulingSchema,
  counterHackText,
  type JudgeRuling,
  JudgeRulingSchema,
  type JudgeShape,
  rulingText,
  type TransactionIntent,
  TransactionIntentSchema,
} from "../stages";
import type { ValidationEntry } from "../validation";
import { preflightActions, preflightTravel } from "./preflight-stage";
import type { PrepareStageContext } from "./prepare-types";

const FOES_CHARS = 160;
const RULING_CHARS = 200;
const FLASHBACK_REASON = "闪回里不推进时间、不记账";
const OOC_REASON = "场外提问不改状态";

/** 校验判断协议后只读预演；此阶段不能提交资源或世界变化。 */
export async function validatePreparedActions(
  ctx: PrepareStageContext,
  judge: JudgeShape,
  ooc: boolean,
) {
  const { deps, world, plan, inFlashback, b } = ctx;
  const activeBoost = sandevistanOf(world, deps.data ?? {});
  const read =
    !ooc && typeof judge.read === "string" && judge.read.trim() !== ""
      ? judge.read.trim()
      : undefined;

  const judgeEntries: ValidationEntry[] = [];
  if (!ooc && !inFlashback) {
    if (judge.ruling !== undefined && judge.ruling !== null)
      judgeEntries.push({ key: "ruling", raw: judge.ruling, schema: JudgeRulingSchema });
    if (judge.counterHack !== undefined && judge.counterHack !== null)
      judgeEntries.push({
        key: "counterHack",
        raw: judge.counterHack,
        schema: CounterHackRulingSchema,
      });
    if (judge.buy !== undefined && judge.buy !== null) {
      const normalized = normalizeBuyIds(judge.buy, buildIdLookup(world, deps.data ?? {}));
      b.notes.push(...normalized.notes);
      judgeEntries.push({ key: "buy", raw: normalized.value, schema: TransactionIntentSchema });
    }
    if (judge.actionIntents !== undefined)
      judgeEntries.push({
        key: "actionIntents",
        raw: judge.actionIntents,
        schema: ActionIntentsSchema,
      });
  }
  const judged = await b.validateBatch("judge", judgeEntries);
  const invalidJudgeFields = judgeEntries.filter((entry) => !judged.has(entry.key));
  if (invalidJudgeFields.length > 0)
    throw new NarratorStageError(
      "judge",
      `① 判断字段格式错误（${invalidJudgeFields.map((entry) => entry.key).join("、")}）：行动条件或交易信息经有限修复仍不符合协议，尚未推进剧情或修改状态。请检查辅助模型的结构化输出支持与输出上限后手动重试。`,
      true,
    );

  const actionIntents = ActionIntentsSchema.parse(judged.get("actionIntents") ?? []);
  if (actionIntents.some((intent) => !evidenceMatches(plan.input.text, intent.evidence)))
    throw new NarratorStageError(
      "judge",
      "① 动作意图的授权依据不是玩家输入的逐字引文，未推进剧情或修改状态",
      true,
    );
  const actionPreflight =
    plan.kind === "action" && !ooc && !inFlashback
      ? preflightActions(world, deps.data ?? {}, plan.input.text, actionIntents)
      : [];
  // 界面按钮授予启动权限，仍须等定稿回执确认实际执行；与同轮文字启动共用一项预检。
  if (
    plan.kind === "action" &&
    !ooc &&
    !inFlashback &&
    plan.input.sandevistan === true &&
    !actionPreflight.some((row) => row.intent.kind === "boost")
  )
    actionPreflight.push(
      ...preflightActions(world, deps.data ?? {}, plan.input.text, [
        { kind: "boost", evidence: plan.input.text },
      ]),
    );
  const sandevistanBoosted =
    activeBoost !== null &&
    actionPreflight.some((row) => row.intent.kind === "boost" && row.status === "ready");
  const live: NarratorPlan =
    sandevistanBoosted && plan.kind === "action" && plan.input.sandevistan !== true
      ? { ...plan, input: { ...plan.input, sandevistan: true } }
      : plan;

  let rulingSpec: JudgeRuling | undefined;
  if (judge.ruling !== undefined && judge.ruling !== null) {
    if (ooc || inFlashback) {
      b.drop("ruling", judge.ruling, ooc ? OOC_REASON : FLASHBACK_REASON, "rules");
    } else {
      rulingSpec = judged.get("ruling") as JudgeRuling;
    }
  }
  if (plan.kind === "action" && !ooc && !inFlashback && rulingSpec?.kind !== "blocked") {
    const hackBlock = hardHackBlockReason(
      world,
      deps.data,
      [plan.input.text, read ?? ""].join("\n"),
    );
    if (hackBlock) {
      rulingSpec = {
        ...rulingSpec,
        kind: "blocked",
        outcome: [rulingSpec?.outcome, hackBlock].filter(Boolean).join("；").slice(0, RULING_CHARS),
        harm: rulingSpec?.harm ?? "none",
        reason: [rulingSpec?.reason, hackBlock].filter(Boolean).join("；").slice(0, RULING_CHARS),
      };
    }
  }
  let counterHackSpec: CounterHackRuling | undefined;
  if (judge.counterHack !== undefined && judge.counterHack !== null) {
    if (ooc || inFlashback) {
      b.drop("counterHack", judge.counterHack, ooc ? OOC_REASON : FLASHBACK_REASON, "rules");
    } else {
      counterHackSpec = judged.get("counterHack") as CounterHackRuling;
    }
  }

  return {
    activeBoost,
    read,
    judged,
    actionIntents,
    actionPreflight,
    sandevistanBoosted,
    live,
    rulingSpec,
    counterHackSpec,
  };
}

export type PreparedActionValidation = Awaited<ReturnType<typeof validatePreparedActions>>;

/** 报价、出行与失败锚点作为一组准备事实；大额确认在正文拼装前返回。 */
export function prepareTurnFacts(
  ctx: PrepareStageContext,
  judge: JudgeShape,
  ooc: boolean,
  actions: PreparedActionValidation,
) {
  const { deps, world, records, plan, inFlashback, b } = ctx;
  const { activeBoost, judged, actionIntents, actionPreflight, counterHackSpec } = actions;
  let { rulingSpec } = actions;
  // ② 核验条件与拼装上下文
  const decided: string[] = [];
  for (const row of actionPreflight)
    decided.push(
      `【本轮动作前置预演：${row.status === "blocked" ? "未通过" : row.status === "conditional" ? "条件尚待现场确认" : "资源条件可结算"}】玩家原句「${row.intent.evidence}」：${row.reason}。仅预演，没有实际消耗；只能按此对象与次数叙述，失败项不能写成成功，条件未明不能擅自补成已通过。`,
    );
  if (actionPreflight.length > 0)
    decided.push(
      `【动作预检索引（抽取逐项回执 actionOutcomes）】${JSON.stringify(actionPreflight.map((row, index) => ({ index, intent: row.intent, status: row.status })))}`,
    );
  if (ooc) decided.push("场外提问：跳出角色，用一两句话直接回答，不推进剧情");
  if (
    plan.kind === "action" &&
    !ooc &&
    !inFlashback &&
    activeBoost === null &&
    (plan.input.sandevistan === true ||
      actionIntents.some(
        (intent) => intent.kind === "boost" && plan.input.text.includes(intent.evidence),
      ))
  ) {
    decided.push(
      "【加速义体未启动】当前没有已安装且完好的加速义体，不能写成开启了斯安威斯坦或获得加速效果；其余行动仍按正常身体与装备条件判断。",
    );
  }
  if (!ooc && !inFlashback) {
    const uiActions = pendingUiActions(records);
    if (uiActions.length > 0) {
      decided.push(
        `【刚完成的界面操作（已结算，须自然写进本轮正文，严禁重复扣款/发货）】${uiActions.map((a) => a.summary).join("；")}`,
      );
    }
  }
  if (counterHackSpec) decided.push(counterHackText(counterHackSpec));

  let trip: PlannedTrip | undefined;
  let quoteWorld = world;
  let travelFailure: string | undefined;
  if (plan.kind === "action" && plan.input.travel !== undefined && !ooc && !inFlashback) {
    const entryBlock = actionPreflight.find(
      (row) =>
        row.intent.kind === "enter" &&
        row.intent.location === plan.input.travel?.to &&
        row.status === "blocked",
    );
    const planned = entryBlock
      ? { ok: false as const, reason: entryBlock.reason }
      : preflightTravel(world, deps.data ?? {}, plan.input.travel, {
          rng: deps.rng,
          factor: deps.encounters ?? 1,
        });
    if (planned.ok) {
      trip = planned.trip;
      quoteWorld = planned.world;
      decided.push(tripText(planned.trip));
    } else {
      travelFailure = planned.reason;
      b.notes.push(`出行没成：${planned.reason}`);
      decided.push(
        `【本次出行不能成立】${planned.reason}；尚未抵达，不能写成已到达或按抵达后的条件成交。`,
      );
      if (rulingSpec?.kind !== "blocked") {
        rulingSpec = {
          ...rulingSpec,
          kind: "blocked",
          outcome: [rulingSpec?.outcome, `本次出行不能成立：${planned.reason}`]
            .filter(Boolean)
            .join("；")
            .slice(0, RULING_CHARS),
          harm: rulingSpec?.harm ?? "none",
          reason: [rulingSpec?.reason, planned.reason]
            .filter(Boolean)
            .join("；")
            .slice(0, RULING_CHARS),
        };
      }
    }
  }
  if (rulingSpec) decided.push(rulingText(rulingSpec));
  const buy = judged.get("buy") as TransactionIntent | undefined;
  const prepareStep = b.beginStep(
    "prepare",
    "② 核验条件与拼装上下文",
    JSON.stringify({ input: plan.input, buy }),
  );
  deps.onStage?.({
    stage: "prepare",
    label: "② 核验条件与拼装上下文",
    detail: buy ? "核对交易报价与库存" : "裁剪记忆、规则与设定资料",
  });
  const prepared = preparePurchases(
    quoteWorld,
    deps.data ?? {},
    buy,
    travelFailure ? { blockedJourney: travelFailure } : {},
  );
  const invalid = prepared.purchases.flatMap(({ quote }) =>
    !quote.ok && quote.invalid && !quote.recoverable ? [quote.reason] : [],
  );
  if (invalid.length > 0) {
    const error = new NarratorStageError(
      "judge",
      `交易信息校验失败：${invalid.join("；")}。本轮未生成剧情、未扣款，也未推进存档。`,
      true,
    );
    b.failStep(prepareStep, error);
    throw error;
  }
  const confirmation = prepared.confirmation;
  const needsConfirmSpend = Boolean(
    confirmation &&
      ((deps.approvedSpend !== undefined && deps.approvedSpend !== confirmation.quoteKey) ||
        (prepared.spend &&
          !(plan.input.spendOk === true && deps.approvedSpend === confirmation.quoteKey))),
  );
  for (const { proposal, quote, journey } of prepared.purchases) {
    if (journey) decided.push(`【成交前出行】${journey}`);
    if (!quote.ok && quote.recoverable) {
      const target =
        proposal.serviceTarget ??
        proposal.service ??
        proposal.mod ??
        proposal.cyberware ??
        proposal.item ??
        proposal.weapon;
      const quotes = Object.values(
        CommerceStateSchema.parse(stateOf(quoteWorld, "commerce") ?? {}).quotes,
      ).filter((offer) =>
        proposal.offer
          ? offer.id === proposal.offer
          : offer.seller === proposal.with && offer.target === target,
      );
      decided.push(
        `【本笔交易只补全原报价，暂不成交】${quote.reason}。这是既有报价的内部登记缺项，不能写成人物拒售、另收手续费用或付款通道故障。若原卖方在现场重新展示实物并确认缺失条款，本笔只沿原 id、原价、原有效期和全部已知条件补发 commerce.offer；目录外实物须同时登记完整 definition 与真实 origin，自由服务须补 service 执行类型，枪匠须确认实际 weapon/source/slot/lock 等条件。不得猜原来未知的条件、另创替代报价、先扣款或先安装；其他已核验的交易仍各按自己的授权办理。原购买请求：${JSON.stringify(proposal)}；原报价记录（包括历史承诺原文，不能据此冒充本轮证据）：${JSON.stringify(quotes)}。补全的 evidence 必须引用本轮重新展示并确认原价与条件的正文。`,
      );
      continue;
    }
    decided.push(
      quote.ok
        ? `【本次交易报价】${proposal.destination ? `以实际到达 ${proposal.destination} 为前提；` : ""}${quote.detail}。这一条只对应一件或一次服务；玩家本轮已明确付款或同意交付时当轮爽快收款推进，不得另改交易对象、价钱或旧件处理，也不要编造额外转账通道故障拖延成交。`
        : `【本次交易尚不能成立】${quote.reason}。只承接其中由现场事实证实的障碍；内部记账缺项不转化为剧情手续。未解决前不能先写成已付款、拿货或安装。`,
    );
  }
  const extractDecided = [...decided];
  // 判断阶段的剧情预测早于交易预检；条件被否决后不能再当成既定事实注入正文。
  const tradeBlocked = prepared.purchases.some(({ quote }) => !quote.ok);
  const foes =
    !ooc && typeof judge.foes === "string" && judge.foes.trim() !== ""
      ? judge.foes.trim().slice(0, FOES_CHARS)
      : undefined;
  if (foes)
    decided.push(`对手这一轮的打算（对手不会只等着挨打；按局面写进对手的行动，可以改）：${foes}`);
  const npcPulse =
    !ooc &&
    !inFlashback &&
    !tradeBlocked &&
    typeof judge.npcPulse === "string" &&
    judge.npcPulse.trim() !== ""
      ? judge.npcPulse.trim().slice(0, 220)
      : undefined;
  if (npcPulse) {
    decided.push(
      `【人物潜台词便笺（幕后导演参考：自然融入对方神态、停顿、话外音与反应中，切勿直接说破隐藏秘密）】${npcPulse}`,
    );
  }
  if (!ooc && !inFlashback) {
    const beat = tradeBlocked ? undefined : judge.beat?.trim().slice(0, 180);
    if (beat) decided.push(`【本轮回应落点（保留玩家后续决定）】${beat}`);
    const voiceCues = (judge.voiceCues ?? [])
      .map((cue) => cue.trim().slice(0, 120))
      .filter(Boolean)
      .slice(0, 4);
    if (voiceCues.length > 0) decided.push(`【本轮人物辨识线索】${voiceCues.join("；")}`);
    const continuityPins = (tradeBlocked ? [] : (judge.continuityPins ?? []))
      .map((pin) => pin.trim().slice(0, 160))
      .filter(Boolean)
      .slice(0, 3);
    if (continuityPins.length > 0)
      decided.push(`【本轮连续性核对（只核对已有事实）】${continuityPins.join("；")}`);
  }
  const newNpcLikely = !ooc && !inFlashback && judge.newNpcLikely === true;
  const ruling = rulingSpec
    ? `${rulingSpec.outcome}（${rulingSpec.reason}）`.slice(0, RULING_CHARS)
    : undefined;

  return {
    kind: "facts" as const,
    data: {
      decided,
      extractDecided,
      trip,
      rulingSpec,
      ruling,
      newNpcLikely,
      prepared,
      confirmation,
      needsConfirmSpend,
      prepareStep,
    },
  };
}

export type PreparedTurnFacts = Extract<
  ReturnType<typeof prepareTurnFacts>,
  { kind: "facts" }
>["data"];
