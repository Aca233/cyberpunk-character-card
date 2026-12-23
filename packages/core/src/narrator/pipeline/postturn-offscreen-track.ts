import type { AppliedCommand, ApplyContext, Command } from "../../kernel/system";
import type { WorldState } from "../../kernel/world";
import type { OffscreenTrack } from "../../systems/city";
import { MESSAGES_PER_TURN } from "../../systems/phone";
import { registry } from "../../systems/registry";
import { type OffscreenBatch, readMacroOffscreen, readSocialOffscreen } from "../offscreen";
import { buildOffscreenWorldPulse } from "../offscreen-pulse";
import type { TurnBuilder } from "./builder";
import type { PostTurnContext } from "./postturn-context";
import type { PostTurnOffscreenPlan } from "./postturn-offscreen-plan";
import { addUsage, type Reply } from "./types";

function recordOffscreenResults(results: readonly AppliedCommand[], b: TurnBuilder) {
  const considered: string[] = [];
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
      else if (c.type === "npc.offscreenDoing") considered.push(`场外推演：${c.id} 最近 ${c.text}`);
      else if (c.type === "city.rumor") considered.push(`场外推演：传闻「${c.text}」`);
      else if (c.type === "city.bulletin") considered.push(`场外推演：快讯「${c.title}」`);
      else if (c.type === "npc.past") considered.push(`场外推演：${c.id} 的经历压成摘要`);
      else if (c.type === "threadTold") considered.push(`场外推演：快讯播了局势 ${c.id}`);
      else if (c.type === "jobOffer") considered.push(`场外推演：新委托 ${c.id}「${c.title}」`);
      else if (c.type.startsWith("thread.") && c.id)
        considered.push(`场外推演：局势 ${c.id}（${c.type}）${c.text ?? ""}`);
      considered.push(...result.notes.map((n) => `场外推演：${n}`));
    }
  }
  return considered;
}

/** 单通道只在完整回复通过校验后推进自己的游标；两路共享同一条有限修复/退避路径。 */
export async function settlePostTurnOffscreenTrack(
  ctx: PostTurnContext,
  offscreen: PostTurnOffscreenPlan,
  input: {
    readonly track: OffscreenTrack;
    readonly batch: Extract<OffscreenBatch, { kind: "ready" }>;
    readonly reply: Reply | { failed: true; error: string };
    readonly world: WorldState;
    readonly previousErrors: readonly string[];
    readonly retrySeq: number;
  },
  applyCtx: ApplyContext,
) {
  const { b, extras, background, extractedData } = ctx;
  const { track, batch, reply, world, previousErrors, retrySeq } = input;
  const macro = track === "macro";
  const label = macro ? "宏观局势推演" : "人物社交推演";
  const channel = macro ? "通道 A：宏观局势推演" : "通道 B：人物社交推演";
  const prefix = macro ? "宏观" : "人物";
  const repairName = macro ? "offscreen-macro" : "offscreen-social";
  const repairLabel = macro ? "宏观世界推演" : "人物社交推演";
  const repairFields = macro ? "situations" : "npcs 与 messages";
  const parsedLabel = macro ? "宏观推演" : "人物推演";
  const considered: string[] = [];
  const errors: string[] = [];
  let blocked = false;
  let commands: Command[] | undefined;
  const sent =
    background?.messagesSent ??
    extractedData.accepted.filter((c) => c.type === "phone.receive" || c.type === "phone.call")
      .length;
  const read = (text: string) => {
    // 校验前因时不读取上一通道刚采纳的新事实；修复仍受同一快照与原始批次范围约束。
    const pulse = buildOffscreenWorldPulse(
      extractedData.settledWorld,
      offscreen.offscreenRecords,
      extras.data ?? {},
      batch.through,
      track,
    );
    return macro
      ? readMacroOffscreen(text, world, { data: extras.data ?? {}, pulse })
      : readSocialOffscreen(text, world, {
          present: offscreen.present,
          messages: Math.max(0, MESSAGES_PER_TURN - sent),
          data: extras.data ?? {},
          pulse,
        });
  };
  if ("failed" in reply) {
    considered.push(`${label}请求失败，保留待处理事项`);
    errors.push(`${label}请求失败：${reply.error}；待处理事实已保留`);
  } else if ("blocked" in reply) {
    considered.push(`${label}被辅助模型拒答：${reply.blocked}`);
    errors.push(`${label}被辅助模型拒答：${reply.blocked}`);
    blocked = true;
  } else {
    b.auxUsage = addUsage(b.auxUsage, reply.usage);
    let parsed = read(reply.text);
    if (!parsed.ok && parsed.fatal) {
      const fixed = await b.repair(
        repairName,
        `下面的${repairLabel}结果解析失败（${parsed.fatal}）。修成一个包含 ${repairFields} 数组的 JSON 对象，不补充原文没有的事实。`,
        reply.text,
      );
      if (fixed !== undefined) {
        const second = read(JSON.stringify(fixed));
        if (second.ok) {
          parsed = second;
          considered.push(`${label}格式已自动修复`);
        }
      }
    }
    considered.push(...parsed.notes);
    b.stepResult(
      reply.generationStepId,
      JSON.stringify(
        { accepted: parsed.ok, notes: parsed.notes, commands: parsed.ok ? parsed.commands : [] },
        null,
        2,
      ),
      parsed.ok,
    );
    b.repairResult(
      repairName,
      parsed.ok
        ? `${parsedLabel}修复通过校验，已采用`
        : `${parsedLabel}修复未通过校验，保留待处理事项`,
      parsed.ok,
    );
    if (parsed.ok) commands = parsed.commands;
  }
  const replyText =
    "failed" in reply
      ? "（辅助请求失败，未采用不完整回复）"
      : "blocked" in reply
        ? `（拒答：${reply.blocked}）`
        : reply.text;
  const trace = {
    prompt: `【${channel}】\n${batch.messages[batch.messages.length - 1]?.content ?? ""}`,
    reply: `【${channel}】\n${replyText}`,
  };
  if (commands !== undefined) {
    const applied = registry.applyCommands(
      world,
      [
        ...commands,
        ...(macro && !batch.backlog ? [{ type: "thread.remind" }] : []),
        { type: "city.ran", track, through: batch.through, backlog: batch.backlog },
      ],
      applyCtx,
    );
    background?.remember(applied.results);
    considered.push(...recordOffscreenResults(applied.results, b));
    if ("generationStepId" in reply && !("blocked" in reply))
      b.stepResult(reply.generationStepId, JSON.stringify(applied.results, null, 2));
    if (batch.backlog)
      considered.push(`${label}已处理至回合 ${batch.through}，剩余积压保留到下一批`);
    return {
      world: applied.world,
      patches: applied.patches,
      considered,
      errors,
      blocked,
      remaining: batch.backlog,
      trace,
    };
  }
  if (![...previousErrors, ...errors].some((message) => message.startsWith(prefix)))
    errors.push(`${label}未通过校验，待处理事实已保留`);
  const failed = registry.applyCommands(
    world,
    [{ type: "city.failed", track, retrySeq }],
    applyCtx,
  );
  background?.remember(failed.results);
  considered.push(`${label}未完成，已进入独立重试间隔`);
  return {
    world: failed.world,
    patches: failed.patches,
    considered,
    errors,
    blocked,
    remaining: true,
    trace,
  };
}
