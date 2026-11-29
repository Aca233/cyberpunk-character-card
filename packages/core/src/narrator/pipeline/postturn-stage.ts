import type { Patch } from "immer";
import type { LlmMessage } from "../../kernel/ports";
import type { AppliedCommand, Command } from "../../kernel/system";
import type { DeferredWorldTasks, LogRecord, TurnRecord } from "../../kernel/turnlog";
import type { WorldState } from "../../kernel/world";
import { TurnInputSchema } from "../../schemas/turn";
import { CityStateSchema, OFFSCREEN_SCENES } from "../../systems/city";
import { HealthStateSchema } from "../../systems/health";
import { withWorldObjects } from "../../systems/inventory/apply";
import { InventoryStateSchema } from "../../systems/inventory/schema";
import { MemoryStateSchema } from "../../systems/memory";
import { MESSAGES_PER_TURN, PhoneStateSchema } from "../../systems/phone";
import { registry } from "../../systems/registry";
import { WorldClockStateSchema } from "../../systems/world";
import type { ExtractedCheckpointData } from "../checkpoint";
import { responseJsonSchema } from "../doc";
import {
  currentTurnSeq,
  MacroOffscreenDocSchema,
  nextRetrySeq,
  OFFSCREEN_TEMPERATURE,
  offscreenSkipReason,
  prepareMacroOffscreenBatch,
  prepareSocialOffscreenBatch,
  presentNpcs,
  readMacroOffscreen,
  readSocialOffscreen,
  SocialOffscreenDocSchema,
  trackOffscreenDue,
} from "../offscreen";
import type { NarratorPlan, PromptExtras } from "../prompts";
import { readSceneMemory, summaryFromExtract } from "../scene-memory";
import { buildSummaryPrompt, readSummary, SUMMARY_TEMPERATURE, SummaryDocSchema } from "../summary";
import { TurnBuilder } from "./builder";
import { addUsage, type NarratorDeps, type Reply, ZERO_USAGE } from "./types";

export interface PostTurnContext {
  readonly deps: NarratorDeps;
  readonly world: WorldState;
  readonly records: readonly LogRecord[];
  readonly plan: NarratorPlan;
  readonly extras: PromptExtras;
  readonly extractedData: Pick<
    ExtractedCheckpointData,
    "shape" | "accepted" | "settledWorld" | "facts" | "unsettled" | "considered"
  >;
  readonly narrative: string;
  readonly settle: boolean;
  readonly inFlashback: boolean;
  readonly b: TurnBuilder;
  /** 后台始终基于最新状态重算；当前正文只传一次，历史前缀不包含这条正文。 */
  readonly background?: {
    readonly tasks: DeferredWorldTasks;
    readonly before: WorldState;
    readonly records: readonly LogRecord[];
    readonly narrative: string;
    readonly messagesSent: number;
  };
}

export interface PostTurnResult {
  readonly world: WorldState;
  readonly offscreenPatches: readonly Patch[];
  readonly memoryPatches: readonly Patch[];
  readonly considered: readonly string[];
  readonly offscreenTrace: { readonly prompt: string; readonly reply: string } | undefined;
  readonly offscreenSkip: string | undefined;
  readonly summaryTrace: { readonly prompt: string; readonly reply: string } | undefined;
  readonly background?: DeferredWorldTasks;
  readonly remaining: DeferredWorldTasks;
  readonly errors: readonly string[];
  readonly blocked: boolean;
}

/** ⑥ 场外演化（宏观 + 社交）与 ⑦ 场景记忆/摘要收尾；支持 deferOffscreen 延迟到后台异步执行 */
export async function runPostTurnStage(ctx: PostTurnContext): Promise<PostTurnResult> {
  const { deps, world, records, plan, extras, extractedData, narrative, settle, inFlashback, b } =
    ctx;
  const { shape, accepted, settledWorld, facts: savedFacts, unsettled } = extractedData;
  const background = ctx.background;
  const offscreenRecords = background?.records ?? records;
  const offscreenNarrative = background?.narrative ?? narrative;
  const offscreenBefore = background?.before ?? world;
  const errors: string[] = [];
  let blocked = false;
  const considered = [...extractedData.considered];
  const applyCtx = {
    rng: deps.rng,
    facts: { ...savedFacts },
    ...(deps.data ? { data: deps.data } : {}),
  };
  const before = WorldClockStateSchema.parse(world.slices.world);
  const after = WorldClockStateSchema.parse(settledWorld.slices.world);

  const dead = HealthStateSchema.parse(settledWorld.slices.health).condition === "dead";
  let currentWorld = settledWorld;
  const offscreenPatches: Patch[] = [];
  let offscreenTrace: { prompt: string; reply: string } | undefined;
  let offscreenCapacityReason: string | undefined;
  const every = deps.offscreen === undefined ? OFFSCREEN_SCENES : deps.offscreen;
  const offscreenEligible =
    settle && !inFlashback && !dead && unsettled === undefined && every !== null;
  const dueOpts = { every: every ?? OFFSCREEN_SCENES, records: offscreenRecords, accepted };
  const cursor = CityStateSchema.parse(settledWorld.slices.city ?? {});
  const hasPendingTrack = (track: "macro" | "social") =>
    cursor[track].backlog || cursor[track].processedThrough < currentTurnSeq(offscreenRecords);
  const macroRequested =
    offscreenEligible &&
    (background
      ? background.tasks.macro && hasPendingTrack("macro")
      : trackOffscreenDue(world, settledWorld, { track: "macro", ...dueOpts }));
  const socialRequested =
    offscreenEligible &&
    (background
      ? background.tasks.social && hasPendingTrack("social")
      : trackOffscreenDue(world, settledWorld, { track: "social", ...dueOpts }));
  const macroDue = deps.deferOffscreen !== true && macroRequested;
  const socialDue = deps.deferOffscreen !== true && socialRequested;
  const remaining = { macro: false, social: false, summary: false, offscreenEvery: every ?? null };

  // 先在内存预览本轮场景记忆与抽取摘要是否合格，确定是否需要回退发起 ⑦ 整理场景摘要
  const workingMemory =
    !background && settle && !inFlashback && unsettled === undefined
      ? readSceneMemory(shape.sceneMemory, world, settledWorld, plan.input, narrative)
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
      const savedMemory = MemoryStateSchema.parse(memoryPreviewWorld.slices.memory ?? {});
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

  const present =
    macroDue || socialDue ? presentNpcs(offscreenBefore, settledWorld) : new Set<string>();
  let macroBatch: ReturnType<typeof prepareMacroOffscreenBatch> | undefined;
  let socialBatch: ReturnType<typeof prepareSocialOffscreenBatch> | undefined;

  if (macroDue || socialDue) {
    const capacity = {
      contextWindow: deps.auxContextWindow ?? 32_000,
      ...(deps.auxMaxOutputTokens === undefined
        ? {}
        : { maxOutputTokens: deps.auxMaxOutputTokens }),
    };
    macroBatch = macroDue
      ? prepareMacroOffscreenBatch(
          settledWorld,
          offscreenRecords,
          extras,
          offscreenNarrative,
          capacity,
        )
      : undefined;
    socialBatch = socialDue
      ? prepareSocialOffscreenBatch(
          settledWorld,
          offscreenRecords,
          extras,
          offscreenNarrative,
          present,
          capacity,
        )
      : undefined;
    const blockedReasons: string[] = [];
    const blockedTracks: ("macro" | "social")[] = [];
    if (macroBatch?.kind === "blocked") {
      blockedReasons.push(macroBatch.reason);
      blockedTracks.push("macro");
      considered.push(macroBatch.reason);
      errors.push(macroBatch.reason);
      remaining.macro = true;
    }
    if (socialBatch?.kind === "blocked") {
      blockedReasons.push(socialBatch.reason);
      blockedTracks.push("social");
      considered.push(socialBatch.reason);
      errors.push(socialBatch.reason);
      remaining.social = true;
    }
    if (blockedTracks.length > 0) {
      const blockedRetrySeq = nextRetrySeq(offscreenRecords);
      const backoff = registry.applyCommands(
        currentWorld,
        blockedTracks.map((track) => ({
          type: "city.failed" as const,
          track,
          retrySeq: blockedRetrySeq,
        })),
        applyCtx,
      );
      currentWorld = backoff.world;
      offscreenPatches.push(...backoff.patches);
    }
    if (
      blockedReasons.length > 0 &&
      macroBatch?.kind !== "ready" &&
      socialBatch?.kind !== "ready"
    ) {
      offscreenCapacityReason = blockedReasons.join("；");
    }
  }

  const macroReady = macroBatch?.kind === "ready";
  const socialReady = socialBatch?.kind === "ready";
  const summaryReady = fallbackSummaryMessages !== undefined;
  let summaryReply: Reply | { failed: true } | undefined;

  if (macroReady || socialReady || summaryReady) {
    if ((macroReady || socialReady) && summaryReady) {
      deps.onStage?.({
        stage: "offscreen",
        label: "⑥+⑦ 场外演化与场景摘要",
        detail: "并行推演世界局势并归档本场摘要",
      });
    } else if (macroReady || socialReady) {
      deps.onStage?.({
        stage: "offscreen",
        label: "⑥ 场外世界推演",
        detail:
          macroReady && socialReady
            ? "并行推演宏观局势与人物社交"
            : macroReady
              ? "推演城中局势、新闻与商家经营"
              : "推演人物近况、关系与私信",
      });
    } else {
      deps.onStage?.({
        stage: "summary",
        label: "⑦ 整理场景摘要",
        detail: "归档本场记忆与锚点",
      });
    }

    const [macroReply, socialReply, resolvedSummaryReply] = await Promise.all([
      macroBatch?.kind === "ready"
        ? b.supplement({
            purpose: "aux",
            temperature: OFFSCREEN_TEMPERATURE,
            maxOutputTokens: macroBatch.maxOutputTokens,
            messages: macroBatch.messages,
            responseFormat: responseJsonSchema("offscreen_macro", MacroOffscreenDocSchema),
            ...(deps.saveId ? { cacheKey: `cp:${deps.saveId}:offscreen-macro` } : {}),
          })
        : Promise.resolve(undefined),
      socialBatch?.kind === "ready"
        ? b.supplement({
            purpose: "aux",
            temperature: OFFSCREEN_TEMPERATURE,
            maxOutputTokens: socialBatch.maxOutputTokens,
            messages: socialBatch.messages,
            responseFormat: responseJsonSchema("offscreen_social", SocialOffscreenDocSchema),
            ...(deps.saveId ? { cacheKey: `cp:${deps.saveId}:offscreen-social` } : {}),
          })
        : Promise.resolve(undefined),
      fallbackSummaryMessages !== undefined
        ? b.supplement({
            purpose: "aux",
            temperature: SUMMARY_TEMPERATURE,
            messages: fallbackSummaryMessages,
            responseFormat: responseJsonSchema("summary", SummaryDocSchema),
            ...(deps.saveId ? { cacheKey: `cp:${deps.saveId}:summary` } : {}),
          })
        : Promise.resolve(undefined),
    ]);
    summaryReply = resolvedSummaryReply;

    if (macroReady || socialReady) {
      const tracePrompts: string[] = [];
      const traceReplies: string[] = [];
      const formatReplyText = (reply: Reply | { failed: true }) =>
        "failed" in reply
          ? "（辅助请求失败，未采用不完整回复）"
          : "blocked" in reply
            ? `（拒答：${reply.blocked}）`
            : reply.text;

      const recordOffscreenResults = (results: readonly AppliedCommand[]) => {
        for (const { command, result } of results) {
          if (!result.ok) {
            considered.push(`场外推演：${command.type} 未生效（已跳过）：${result.reason}`);
            continue;
          }
          if (command.type === "phone.receive" || command.type === "character.deed") {
            b.notes.push(...result.notes);
          } else {
            const c = command as {
              type: string;
              id?: string;
              title?: string;
              text?: string;
            };
            if (c.type === "city.event") considered.push(`场外推演：动静 ${c.id}「${c.title}」`);
            else if (c.type === "npc.offscreenDoing")
              considered.push(`场外推演：${c.id} 最近 ${c.text}`);
            else if (c.type === "city.rumor") considered.push(`场外推演：传闻「${c.text}」`);
            else if (c.type === "city.bulletin") considered.push(`场外推演：快讯「${c.title}」`);
            else if (c.type === "npc.past") considered.push(`场外推演：${c.id} 的经历压成摘要`);
            else if (c.type === "threadTold") considered.push(`场外推演：快讯播了局势 ${c.id}`);
            else if (c.type === "jobOffer")
              considered.push(`场外推演：新委托 ${c.id}「${c.title}」`);
            else if (c.type.startsWith("thread.") && c.id)
              considered.push(`场外推演：局势 ${c.id}（${c.type}）${c.text ?? ""}`);
            considered.push(...result.notes.map((n) => `场外推演：${n}`));
          }
        }
      };

      const retrySeq = nextRetrySeq(offscreenRecords);

      if (macroBatch?.kind === "ready" && macroReply !== undefined) {
        tracePrompts.push(
          `【通道 A：宏观局势推演】\n${macroBatch.messages[macroBatch.messages.length - 1]?.content ?? ""}`,
        );
        traceReplies.push(`【通道 A：宏观局势推演】\n${formatReplyText(macroReply)}`);
        let macroCommands: Command[] | undefined;
        if ("failed" in macroReply) {
          considered.push("宏观局势推演请求失败，保留待处理事项");
          errors.push("宏观局势推演请求失败，待处理事实已保留");
        } else if ("blocked" in macroReply) {
          considered.push(`宏观局势推演被辅助模型拒答：${macroReply.blocked}`);
          errors.push(`宏观局势推演被辅助模型拒答：${macroReply.blocked}`);
          blocked = true;
        } else {
          b.auxUsage = addUsage(b.auxUsage, macroReply.usage);
          let parsed = readMacroOffscreen(macroReply.text, currentWorld, {
            data: extras.data ?? {},
          });
          if (!parsed.ok && parsed.fatal) {
            const fixed = await b.repair(
              "offscreen-macro",
              `下面的宏观世界推演结果解析失败（${parsed.fatal}）。修成一个包含 situations 数组的 JSON 对象，不补充原文没有的事实。`,
              macroReply.text,
            );
            if (fixed !== undefined) {
              const second = readMacroOffscreen(JSON.stringify(fixed), currentWorld, {
                data: extras.data ?? {},
              });
              if (second.ok) {
                parsed = second;
                considered.push("宏观局势推演格式已自动修复");
              }
            }
          }
          considered.push(...parsed.notes);
          b.stepResult(
            macroReply.generationStepId,
            JSON.stringify(
              {
                accepted: parsed.ok,
                notes: parsed.notes,
                commands: parsed.ok ? parsed.commands : [],
              },
              null,
              2,
            ),
            parsed.ok,
          );
          b.repairResult(
            "offscreen-macro",
            parsed.ok ? "宏观推演修复通过校验，已采用" : "宏观推演修复未通过校验，保留待处理事项",
            parsed.ok,
          );
          if (parsed.ok) macroCommands = parsed.commands;
        }
        if (macroCommands !== undefined) {
          const appliedMacro = registry.applyCommands(
            currentWorld,
            [
              ...macroCommands,
              ...(macroBatch.backlog ? [] : [{ type: "thread.remind" }]),
              {
                type: "city.ran",
                track: "macro",
                through: macroBatch.through,
                backlog: macroBatch.backlog,
              },
            ],
            applyCtx,
          );
          currentWorld = appliedMacro.world;
          offscreenPatches.push(...appliedMacro.patches);
          recordOffscreenResults(appliedMacro.results);
          if ("generationStepId" in macroReply && !("blocked" in macroReply))
            b.stepResult(
              macroReply.generationStepId,
              JSON.stringify(appliedMacro.results, null, 2),
            );
          if (macroBatch.backlog) {
            remaining.macro = true;
            considered.push(`宏观局势推演已处理至回合 ${macroBatch.through}，剩余积压保留到下一批`);
          }
        } else {
          remaining.macro = true;
          if (!errors.some((message) => message.startsWith("宏观"))) {
            errors.push("宏观局势推演未通过校验，待处理事实已保留");
          }
          const failedMacro = registry.applyCommands(
            currentWorld,
            [{ type: "city.failed", track: "macro", retrySeq }],
            applyCtx,
          );
          currentWorld = failedMacro.world;
          offscreenPatches.push(...failedMacro.patches);
          considered.push("宏观局势推演未完成，已进入独立重试间隔");
        }
      }

      if (socialBatch?.kind === "ready" && socialReply !== undefined) {
        tracePrompts.push(
          `【通道 B：人物社交推演】\n${socialBatch.messages[socialBatch.messages.length - 1]?.content ?? ""}`,
        );
        traceReplies.push(`【通道 B：人物社交推演】\n${formatReplyText(socialReply)}`);
        let socialCommands: Command[] | undefined;
        const sent =
          background?.messagesSent ??
          accepted.filter((c) => c.type === "phone.receive" || c.type === "phone.call").length;
        if ("failed" in socialReply) {
          considered.push("人物社交推演请求失败，保留待处理事项");
          errors.push("人物社交推演请求失败，待处理事实已保留");
        } else if ("blocked" in socialReply) {
          considered.push(`人物社交推演被辅助模型拒答：${socialReply.blocked}`);
          errors.push(`人物社交推演被辅助模型拒答：${socialReply.blocked}`);
          blocked = true;
        } else {
          b.auxUsage = addUsage(b.auxUsage, socialReply.usage);
          let parsed = readSocialOffscreen(socialReply.text, currentWorld, {
            present,
            messages: Math.max(0, MESSAGES_PER_TURN - sent),
            data: extras.data ?? {},
          });
          if (!parsed.ok && parsed.fatal) {
            const fixed = await b.repair(
              "offscreen-social",
              `下面的人物社交推演结果解析失败（${parsed.fatal}）。修成一个包含 npcs 与 messages 数组的 JSON 对象，不补充原文没有的事实。`,
              socialReply.text,
            );
            if (fixed !== undefined) {
              const second = readSocialOffscreen(JSON.stringify(fixed), currentWorld, {
                present,
                messages: Math.max(0, MESSAGES_PER_TURN - sent),
                data: extras.data ?? {},
              });
              if (second.ok) {
                parsed = second;
                considered.push("人物社交推演格式已自动修复");
              }
            }
          }
          considered.push(...parsed.notes);
          b.stepResult(
            socialReply.generationStepId,
            JSON.stringify(
              {
                accepted: parsed.ok,
                notes: parsed.notes,
                commands: parsed.ok ? parsed.commands : [],
              },
              null,
              2,
            ),
            parsed.ok,
          );
          b.repairResult(
            "offscreen-social",
            parsed.ok ? "人物推演修复通过校验，已采用" : "人物推演修复未通过校验，保留待处理事项",
            parsed.ok,
          );
          if (parsed.ok) socialCommands = parsed.commands;
        }
        if (socialCommands !== undefined) {
          const appliedSocial = registry.applyCommands(
            currentWorld,
            [
              ...socialCommands,
              {
                type: "city.ran",
                track: "social",
                through: socialBatch.through,
                backlog: socialBatch.backlog,
              },
            ],
            applyCtx,
          );
          currentWorld = appliedSocial.world;
          offscreenPatches.push(...appliedSocial.patches);
          recordOffscreenResults(appliedSocial.results);
          if ("generationStepId" in socialReply && !("blocked" in socialReply))
            b.stepResult(
              socialReply.generationStepId,
              JSON.stringify(appliedSocial.results, null, 2),
            );
          if (socialBatch.backlog) {
            remaining.social = true;
            considered.push(
              `人物社交推演已处理至回合 ${socialBatch.through}，剩余积压保留到下一批`,
            );
          }
        } else {
          remaining.social = true;
          if (!errors.some((message) => message.startsWith("人物"))) {
            errors.push("人物社交推演未通过校验，待处理事实已保留");
          }
          const failedSocial = registry.applyCommands(
            currentWorld,
            [{ type: "city.failed", track: "social", retrySeq }],
            applyCtx,
          );
          currentWorld = failedSocial.world;
          offscreenPatches.push(...failedSocial.patches);
          considered.push("人物社交推演未完成，已进入独立重试间隔");
        }
      }

      if (tracePrompts.length > 0) {
        offscreenTrace = {
          prompt: tracePrompts.join("\n\n---\n\n"),
          reply: traceReplies.join("\n\n---\n\n"),
        };
      }
    }
  }

  const cityAfter = CityStateSchema.parse(currentWorld.slices.city ?? {});
  const retrying = cityAfter.macro.retryAt !== null || cityAfter.social.retryAt !== null;
  const offscreenSkip =
    deps.deferOffscreen === true && (macroRequested || socialRequested)
      ? "场外推演已转入后台异步执行"
      : (offscreenCapacityReason ??
        (offscreenTrace === undefined
          ? offscreenSkipReason({
              closed: after.scene !== before.scene,
              flashback: inFlashback,
              unsettled: unsettled !== undefined,
              dead,
              every,
              retrying,
            })
          : undefined));

  // ⑦ 记忆跟随真正结算的正文保存；承诺/计划是增量锚点，不因滚动提要重写而消失。
  let ended = currentWorld;
  const memoryPatches: Patch[] = [];
  let summaryTrace: { prompt: string; reply: string } | undefined;
  const saveMemory = (command: Command): boolean => {
    const done = registry.applyCommands(ended, [command], applyCtx);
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
        errors.push("场景摘要请求失败，完整场景提要与记忆锚点已保留");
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

  return {
    world: ended,
    offscreenPatches,
    memoryPatches,
    considered,
    offscreenTrace,
    offscreenSkip,
    summaryTrace,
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
    blocked,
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
      InventoryStateSchema.parse(world.slices.inventory).objects,
    ),
  };
  const b = new TurnBuilder(deps);
  const phoneBefore = PhoneStateSchema.parse(beforeLatest.slices.phone);
  const phone = PhoneStateSchema.parse(world.slices.phone);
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
      shape: {},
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
