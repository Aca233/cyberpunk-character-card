import type { Patch } from "immer";
import { stateOf } from "../../domains";
import type { ApplyContext } from "../../kernel/system";
import { CityStateSchema, OFFSCREEN_SCENES } from "../../systems/city";
import { HealthStateSchema } from "../../systems/health";
import { registry } from "../../systems/registry";
import {
  currentTurnSeq,
  nextRetrySeq,
  prepareMacroOffscreenBatch,
  prepareSocialOffscreenBatch,
  presentNpcs,
  trackOffscreenDue,
} from "../offscreen";
import type { PostTurnContext } from "./postturn-context";

/** 只规划独立场外批次与容量退避，不请求模型或采纳推演事实。 */
export function preparePostTurnOffscreen(ctx: PostTurnContext, applyCtx: ApplyContext) {
  const {
    deps,
    world,
    records,
    extras,
    narrative,
    settle,
    inFlashback,
    extractedData,
    background,
  } = ctx;
  const { settledWorld, accepted, unsettled } = extractedData;
  const offscreenRecords = background?.records ?? records;
  const offscreenNarrative = background?.narrative ?? narrative;
  const offscreenBefore = background?.before ?? world;
  const errors: string[] = [];
  const considered: string[] = [];
  const dead = HealthStateSchema.parse(stateOf(settledWorld, "health")).condition === "dead";
  let currentWorld = settledWorld;
  const offscreenPatches: Patch[] = [];
  let offscreenCapacityReason: string | undefined;
  const every = deps.offscreen === undefined ? OFFSCREEN_SCENES : deps.offscreen;
  const offscreenEligible =
    settle && !inFlashback && !dead && unsettled === undefined && every !== null;
  const dueOpts = { every: every ?? OFFSCREEN_SCENES, records: offscreenRecords, accepted };
  const cursor = CityStateSchema.parse(stateOf(settledWorld, "city") ?? {});
  const currentSeq = background?.latestSeq ?? currentTurnSeq(offscreenRecords);
  const retrySeq = background?.retrySeq ?? nextRetrySeq(offscreenRecords);
  const hasPendingTrack = (track: "macro" | "social") =>
    cursor[track].backlog || cursor[track].processedThrough < currentSeq;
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

  const present =
    macroDue || socialDue ? presentNpcs(offscreenBefore, settledWorld) : new Set<string>();
  let macroBatch: ReturnType<typeof prepareMacroOffscreenBatch> | undefined;
  let socialBatch: ReturnType<typeof prepareSocialOffscreenBatch> | undefined;

  if (macroDue || socialDue) {
    const capacity = {
      currentSeq,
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
      const backoff = registry.applyCommands(
        currentWorld,
        blockedTracks.map((track) => ({
          type: "city.failed" as const,
          track,
          retrySeq,
        })),
        applyCtx,
      );
      background?.remember(backoff.results);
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

  return {
    currentWorld,
    offscreenPatches,
    considered,
    errors,
    remaining,
    dead,
    every,
    offscreenRecords,
    retrySeq,
    macroRequested,
    socialRequested,
    macroBatch,
    socialBatch,
    present,
    offscreenCapacityReason,
  };
}

export type PostTurnOffscreenPlan = ReturnType<typeof preparePostTurnOffscreen>;
