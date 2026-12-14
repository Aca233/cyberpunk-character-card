import { stateOf } from "../../domains";
import type { Command } from "../../kernel/system";
import type { DeferredWorldTasks, LogRecord, TurnRecord } from "../../kernel/turnlog";
import type { WorldState } from "../../kernel/world";
import { TurnInputSchema } from "../../schemas/turn";
import { CityStateSchema } from "../../systems/city";
import { withWorldObjects } from "../../systems/inventory/apply";
import { InventoryStateSchema } from "../../systems/inventory/schema";
import { PhoneStateSchema } from "../../systems/phone";
import { emptyExtract } from "../block";
import { offscreenSkipReason } from "../offscreen";
import { TurnBuilder } from "./builder";
import type { PostTurnContext, PostTurnResult } from "./postturn-context";
import { preparePostTurnMemory, settlePostTurnMemory } from "./postturn-memory";
import { settlePostTurnOffscreen } from "./postturn-offscreen-apply";
import { preparePostTurnOffscreen } from "./postturn-offscreen-plan";
import { requestPostTurnSupplements } from "./postturn-supplements";
import { addUsage, type NarratorDeps, ZERO_USAGE } from "./types";

export type { PostTurnContext, PostTurnResult } from "./postturn-context";

/** ⑥ 场外演化（宏观 + 社交）与 ⑦ 场景记忆/摘要收尾；支持 deferOffscreen 延迟到后台异步执行 */
export async function runPostTurnStage(ctx: PostTurnContext): Promise<PostTurnResult> {
  const { deps, extractedData, inFlashback } = ctx;
  if (!ctx.settle || inFlashback) {
    return {
      world: extractedData.settledWorld,
      offscreenPatches: [],
      memoryPatches: [],
      considered: extractedData.considered,
      offscreenTrace: undefined,
      offscreenSkip: inFlashback ? "闪回中，现实暂停" : "场外提问",
      summaryTrace: undefined,
      remaining: { macro: false, social: false, summary: false, offscreenEvery: null },
      errors: [],
      blocked: false,
    };
  }
  const applyCtx = {
    rng: deps.rng,
    facts: { ...extractedData.facts },
    ...(deps.data ? { data: deps.data } : {}),
  };
  const memory = preparePostTurnMemory(ctx, applyCtx);
  const offscreen = preparePostTurnOffscreen(ctx, applyCtx);
  const replies = await requestPostTurnSupplements(ctx, offscreen, memory);
  const offscreenResult = await settlePostTurnOffscreen(ctx, offscreen, replies, applyCtx);
  const memoryResult = settlePostTurnMemory(
    ctx,
    memory,
    offscreenResult.currentWorld,
    replies.summaryReply,
    applyCtx,
  );
  const considered = [
    ...extractedData.considered,
    ...offscreenResult.considered,
    ...memoryResult.considered,
  ];
  const errors = [...offscreenResult.errors, ...memoryResult.errors];
  const remaining = { ...offscreenResult.remaining, summary: memoryResult.remaining.summary };
  const { macroRequested, socialRequested, every, dead, offscreenCapacityReason } = offscreen;
  const { summaryRequested, before, after } = memory;
  const { offscreenTrace } = offscreenResult;
  const cityAfter = CityStateSchema.parse(stateOf(offscreenResult.currentWorld, "city") ?? {});
  const retrying = cityAfter.macro.retryAt !== null || cityAfter.social.retryAt !== null;
  const offscreenSkip =
    deps.deferOffscreen === true && (macroRequested || socialRequested)
      ? "场外推演已转入后台异步执行"
      : (offscreenCapacityReason ??
        (offscreenTrace === undefined
          ? offscreenSkipReason({
              closed: after.scene !== before.scene,
              flashback: inFlashback,
              unsettled: extractedData.unsettled !== undefined,
              dead,
              every,
              retrying,
            })
          : undefined));

  return {
    world: memoryResult.world,
    offscreenPatches: offscreenResult.offscreenPatches,
    memoryPatches: memoryResult.memoryPatches,
    considered,
    offscreenTrace,
    offscreenSkip,
    summaryTrace: memoryResult.summaryTrace,
    ...(deps.deferOffscreen === true &&
    (macroRequested || socialRequested || summaryRequested || remaining.summary)
      ? {
          background: {
            macro: macroRequested,
            social: socialRequested,
            summary: summaryRequested || remaining.summary,
            offscreenEvery: every ?? null,
          },
        }
      : {}),
    remaining,
    errors,
    blocked: offscreenResult.blocked || memoryResult.blocked,
  };
}

/** 只运行提交后的网络补充，不重复应用正文指令、现金或滚动记忆。 */
export async function runDeferredWorldTasks(
  deps: NarratorDeps,
  context: {
    readonly source: TurnRecord;
    readonly beforeSource: WorldState;
    readonly world: WorldState;
    readonly records: readonly LogRecord[];
    readonly tasks: DeferredWorldTasks;
    readonly latest: TurnRecord;
    readonly beforeLatest: WorldState;
  },
) {
  const { source, beforeSource, world, records, tasks, latest, beforeLatest } = context;
  const input = TurnInputSchema.parse(source.input);
  deps = {
    ...deps,
    data: withWorldObjects(
      deps.data ?? {},
      InventoryStateSchema.parse(stateOf(world, "inventory")).objects,
    ),
  };
  const b = new TurnBuilder(deps);
  const phoneBefore = PhoneStateSchema.parse(stateOf(beforeLatest, "phone"));
  const phone = PhoneStateSchema.parse(stateOf(world, "phone"));
  const messagesSent =
    phone.messages.filter((message) => message.id >= phoneBefore.nextId && message.sender === "npc")
      .length + phone.calls.filter((call) => call.id >= phoneBefore.nextCall).length;
  const post = await runPostTurnStage({
    deps: { ...deps, deferOffscreen: false, offscreen: tasks.offscreenEvery },
    world: beforeSource,
    records: records.slice(0, source.seq),
    plan: { kind: "action", input },
    extras: { data: deps.data, startTime: deps.startTime },
    extractedData: {
      shape: emptyExtract(),
      accepted: latest.commands.filter(
        (command): command is Command =>
          typeof command === "object" &&
          command !== null &&
          "type" in command &&
          typeof command.type === "string",
      ),
      settledWorld: world,
      facts: {},
      unsettled: undefined,
      considered: [],
    },
    narrative: source.text,
    settle: true,
    inFlashback: false,
    b,
    background: {
      tasks,
      before: beforeLatest,
      records: records.slice(0, latest.seq),
      narrative: latest.text,
      messagesSent,
    },
  });
  return {
    ...post,
    generationSteps: b.generationSteps,
    usage: addUsage(addUsage(ZERO_USAGE, b.auxUsage), b.repairUsage),
  };
}
