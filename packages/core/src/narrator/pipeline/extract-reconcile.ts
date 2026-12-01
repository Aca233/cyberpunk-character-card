import { stateOf } from "../../domains";
import type { Command } from "../../kernel/system";
import { BraindanceStateSchema, braindanceWork } from "../../systems/braindance";
import { CombatStateSchema } from "../../systems/combat";
import { quickhackCatalog } from "../../systems/hacking";
import type { ExtractStageContext } from "./extract-context";
import type { ExtractValidation } from "./extract-validation";
import { matchPreflightCommand } from "./preflight-stage";
import { noteOnce, type Proposal } from "./types";

/** 只协调同一事实的指令归属与重复时钟/伤害；不提交世界补丁。 */
export function reconcileExtractCommands(ctx: ExtractStageContext, validated: ExtractValidation) {
  const { deps, world, inFlashback, b } = ctx;
  const { verified, owner, executablePreflight, shape } = validated;
  const settle = !ctx.preparedData.ooc;
  const FLASHBACK_REASON = "闪回里不推进时间、不记账";
  const commands: Command[] = [];
  const entryCommands = new Map<string, Command>();
  const redundant = new Set<string>();
  const addCommand = (proposal: Proposal, command: Command): void => {
    commands.push(command);
    entryCommands.set(proposal.where, command);
  };
  const quickhacks = quickhackCatalog(deps.data ?? {});
  const harmfulHackEvents = new Set(
    verified.flatMap((proposal) => {
      const cmd = proposal.parse(proposal.value);
      if (cmd?.type !== "npcHack") return [];
      const c = cmd as { target?: unknown; program?: unknown };
      if (c.target !== "你" || typeof c.program !== "string") return [];
      const def =
        quickhacks.get(c.program) ?? [...quickhacks.values()].find((q) => q.name === c.program);
      const id = owner.get(proposal.where);
      return id && (def?.category === "damage" || def?.category === "ultimate") ? [id] : [];
    }),
  );
  const combatEvents = new Set<string>();
  const woundEvents = new Set<string>();
  for (const proposal of verified) {
    const command = proposal.parse(proposal.value);
    const id = owner.get(proposal.where);
    if (id && command?.type === "combat") {
      combatEvents.add(id);
      if (command.action === "wound") woundEvents.add(id);
    }
  }
  const alreadyFighting = CombatStateSchema.parse(stateOf(world, "combat")).active !== null;
  const bdState = BraindanceStateSchema.parse(stateOf(world, "braindance"));
  const parsedActivities = verified.map((proposal) => ({
    command: proposal.parse(proposal.value),
    event: owner.get(proposal.where),
  }));
  const timedActivityEvents = new Set(
    parsedActivities.flatMap(({ command: cmd, event: id }) => {
      let ownsTime = false;
      if (cmd?.type === "braindance") {
        ownsTime = ["progress", "scan"].includes(String(cmd.action));
        if (cmd.action === "stop" && cmd.outcome === "finished") {
          const play = parsedActivities.find(
            (p) =>
              p.event === id && p.command?.type === "braindance" && p.command.action === "play",
          )?.command;
          const previous =
            typeof play?.from === "string"
              ? bdState.history.find((h) => h.id === play.from)
              : undefined;
          const workId = typeof play?.work === "string" ? play.work : bdState.active?.work;
          const work = workId ? braindanceWork(bdState, deps.data ?? {}, workId) : undefined;
          ownsTime =
            !!work &&
            work.durationMinutes >
              (play ? (previous?.watchedMinutes ?? 0) : (bdState.active?.watchedMinutes ?? 0));
        }
      } else if (cmd?.type === "commerce.service") {
        ownsTime = false;
      }
      return id && ownsTime ? [id] : [];
    }),
  );
  const deferredWorldClocks = new Map<string, Command[]>();
  const preflightUses = new Map<number, number>();
  for (const proposal of verified) {
    let command = proposal.parse(proposal.value);
    if (!command) continue;
    if (command.type === "world" && timedActivityEvents.has(owner.get(proposal.where) ?? "")) {
      const { time, phases, ...withoutElapsed } = command;
      if (time !== undefined || phases !== undefined) {
        const id = owner.get(proposal.where) as string;
        if (typeof time === "number") {
          const clocks = deferredWorldClocks.get(id) ?? [];
          clocks.push({ type: "world", activity: command.activity, time });
          deferredWorldClocks.set(id, clocks);
        }
        b.notes.push("体验分钟先按实际活动结算，再核对同事件的世界结束时刻，不重复叠加");
        const remainingKeys = Object.keys(withoutElapsed).filter(
          (key) => key !== "type" && key !== "activity",
        );
        // 只有绝对时刻已另存为 world 指令时才能移除原项；相位重复计时删掉后仍须保留活动回执。
        if (remainingKeys.length === 0 && typeof time === "number") {
          redundant.add(proposal.where);
          continue;
        }
        command = withoutElapsed;
      }
    }
    if (proposal.kind === "message") {
      addCommand(proposal, command);
      continue;
    }
    const { where } = proposal;
    const preflightIssue = matchPreflightCommand(command, executablePreflight, preflightUses);
    if (preflightIssue) {
      b.drop(where, command, preflightIssue, "rules");
      continue;
    }
    if (inFlashback && command.type !== "flashback") {
      b.drop(where, command, FLASHBACK_REASON, "rules");
      continue;
    }
    if (
      (alreadyFighting || combatEvents.has(owner.get(where) ?? "")) &&
      command.type === "flashback" &&
      (command as { action?: unknown }).action !== "end"
    ) {
      b.drop(where, command, "战斗中不能闪回", "rules");
      continue;
    }
    if (
      harmfulHackEvents.has(owner.get(where) ?? "") &&
      (command.type === "damage" || (command.type === "combat" && command.action === "wound"))
    ) {
      noteOnce(b.notes, "本次快速破解由 npcHack 统一结算，重复的 damage / combat wound 已合并忽略");
      redundant.add(where);
      continue;
    }
    if (combatEvents.has(owner.get(where) ?? "") && command.type === "damage") {
      if (woundEvents.has(owner.get(where) ?? "")) {
        noteOnce(b.notes, "战斗中挨打已由 combat wound 记账，重复的 damage 已合并忽略");
        redundant.add(where);
      } else {
        b.drop(where, command, "战斗中挨打发 combat wound（by、weapon、part、tier）", "rules");
      }
      continue;
    }
    addCommand(proposal, command);
  }
  b.checkAborted();

  if (settle && shape.sceneEnd === true && inFlashback)
    b.notes.push("闪回里不收场，回到现在后再写 sceneEnd");

  return { commands, entryCommands, redundant, deferredWorldClocks };
}

export type ReconciledExtract = ReturnType<typeof reconcileExtractCommands>;
