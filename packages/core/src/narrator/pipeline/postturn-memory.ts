import type { Patch } from "immer";
import { stateOf } from "../../domains";
import type { LlmMessage } from "../../kernel/ports";
import type { ApplyContext, Command } from "../../kernel/system";
import type { WorldState } from "../../kernel/world";
import { MemoryStateSchema } from "../../systems/memory";
import { registry } from "../../systems/registry";
import { WorldClockStateSchema } from "../../systems/world";
import { readSceneMemory, summaryFromExtract } from "../scene-memory";
import { stripSpeechMarks } from "../speech";
import { buildSummaryPrompt, readSummary } from "../summary";
import type { PostTurnContext } from "./postturn-context";
import { addUsage, type Reply } from "./types";

/** 先预览滚动记忆，再决定关闭的场景是否需要独立摘要请求。 */
export function preparePostTurnMemory(ctx: PostTurnContext, applyCtx: ApplyContext) {
  const {
    world,
    records,
    plan,
    extras,
    extractedData,
    narrative,
    settle,
    inFlashback,
    deps,
    background,
  } = ctx;
  const { shape, settledWorld, unsettled } = extractedData;
  const before = WorldClockStateSchema.parse(stateOf(world, "world"));
  const after = WorldClockStateSchema.parse(stateOf(settledWorld, "world"));
  // 先在内存预览本轮场景记忆与抽取摘要是否合格，确定是否需要回退发起 ⑦ 整理场景摘要
  const workingMemory =
    !background && settle && !inFlashback && unsettled === undefined && shape.sceneMemory
      ? readSceneMemory(
          shape.sceneMemory,
          world,
          settledWorld,
          plan.input,
          stripSpeechMarks(narrative),
        )
      : undefined;
  const memoryPreviewWorld = workingMemory?.command
    ? registry.applyCommands(settledWorld, [workingMemory.command], applyCtx).world
    : settledWorld;
  let summarySkipNote: string | undefined;
  let mergedSummary: ReturnType<typeof summaryFromExtract> | undefined;
  let fallbackSummaryMessages: LlmMessage[] | undefined;
  let summaryRequested = false;
  if (settle && (background ? background.tasks.summary : after.scene !== before.scene)) {
    if (inFlashback) summarySkipNote = "场景摘要：闪回里不写";
    else if (unsettled !== undefined) summarySkipNote = "场景摘要：这一轮没结算干净，不写";
    else {
      const savedMemory = MemoryStateSchema.parse(stateOf(memoryPreviewWorld, "memory") ?? {});
      const alreadyArchived =
        background &&
        (savedMemory.scenes.some((scene) => scene.scene === before.scene) ||
          savedMemory.corrections[String(before.scene)] !== undefined);
      mergedSummary = alreadyArchived
        ? undefined
        : summaryFromExtract(shape.summary, memoryPreviewWorld, before.scene, before.location, {
            input: plan.input,
            narrative,
          });
      summaryRequested = !alreadyArchived && !mergedSummary?.command;
      if (summaryRequested && deps.deferOffscreen !== true) {
        fallbackSummaryMessages = buildSummaryPrompt(
          world,
          memoryPreviewWorld,
          records,
          plan.input,
          narrative,
          extras,
        );
      }
    }
  }

  return {
    before,
    after,
    workingMemory,
    summarySkipNote,
    mergedSummary,
    fallbackSummaryMessages,
    summaryRequested,
  };
}

export type PostTurnMemoryPlan = ReturnType<typeof preparePostTurnMemory>;

/** 在场外事实采纳后保存正文记忆与场景摘要，不重放前台指令。 */
export function settlePostTurnMemory(
  ctx: PostTurnContext,
  memory: PostTurnMemoryPlan,
  currentWorld: WorldState,
  summaryReply: Reply | { failed: true; error: string } | undefined,
  applyCtx: ApplyContext,
) {
  const { b, plan, narrative } = ctx;
  const { before, workingMemory, summarySkipNote, mergedSummary, fallbackSummaryMessages } = memory;
  const considered: string[] = [];
  const errors: string[] = [];
  const remaining = { summary: false };
  let blocked = false;
  // ⑦ 记忆跟随真正结算的正文保存；承诺/计划是增量锚点，不因滚动提要重写而消失。
  let ended = currentWorld;
  const memoryPatches: Patch[] = [];
  let summaryTrace: { prompt: string; reply: string } | undefined;
  const saveMemory = (command: Command): boolean => {
    const done = registry.applyCommands(ended, [command], applyCtx);
    ctx.background?.remember(done.results);
    for (const { result } of done.results) {
      if (!result.ok) considered.push(`场景记忆没记上：${result.reason}`);
    }
    ended = done.world;
    memoryPatches.push(...done.patches);
    return done.results.every(({ result }) => result.ok);
  };
  if (workingMemory !== undefined) {
    considered.push(...workingMemory.notes);
    if (workingMemory.command) saveMemory(workingMemory.command);
  }
  if (summarySkipNote !== undefined) {
    considered.push(summarySkipNote);
  } else if (mergedSummary !== undefined) {
    considered.push(...mergedSummary.notes);
    if (mergedSummary.command) {
      if (!saveMemory(mergedSummary.command)) {
        remaining.summary = true;
        errors.push("场景摘要未能保存，完整提要与记忆锚点已保留");
      }
    } else if (fallbackSummaryMessages !== undefined && summaryReply !== undefined) {
      summaryTrace = {
        prompt: fallbackSummaryMessages[fallbackSummaryMessages.length - 1]?.content ?? "",
        reply:
          "failed" in summaryReply
            ? "（辅助请求失败，未采用不完整回复）"
            : "blocked" in summaryReply
              ? `（拒答：${summaryReply.blocked}）`
              : summaryReply.text,
      };
      if ("failed" in summaryReply) {
        considered.push("场景摘要请求失败，保留完整场景提要与记忆锚点");
        remaining.summary = true;
        errors.push(`场景摘要请求失败：${summaryReply.error}；完整场景提要与记忆锚点已保留`);
      } else if ("blocked" in summaryReply) {
        considered.push(`场景摘要被辅助模型拒答：${summaryReply.blocked}`);
        remaining.summary = true;
        errors.push(`场景摘要被辅助模型拒答：${summaryReply.blocked}`);
        blocked = true;
      } else {
        b.auxUsage = addUsage(b.auxUsage, summaryReply.usage);
        const got = readSummary(summaryReply.text, ended, before.scene, before.location, {
          input: plan.input,
          narrative,
        });
        considered.push(...got.notes);
        b.stepResult(
          summaryReply.generationStepId,
          JSON.stringify(
            { accepted: got.command !== undefined, notes: got.notes, command: got.command },
            null,
            2,
          ),
          got.command !== undefined,
        );
        if (got.command) {
          if (!saveMemory(got.command)) {
            remaining.summary = true;
            errors.push("场景摘要未能保存，完整提要与记忆锚点已保留");
          }
        } else {
          remaining.summary = true;
          errors.push("场景摘要未通过质量检查，完整提要与记忆锚点已保留");
        }
      }
    }
  }

  return { world: ended, memoryPatches, considered, errors, remaining, blocked, summaryTrace };
}
