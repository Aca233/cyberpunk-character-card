import { type PublicConnection, type ResumeConfirmation, ResumeConfirmationSchema } from "@cp/core";

/** 只接受运行时的结构化确认，不把上游错误原文当成确认指令。 */
export function resumePrompt(
  body: Readonly<Record<string, unknown>>,
): { confirmation: ResumeConfirmation; message: string } | undefined {
  if (body.code !== "checkpoint_connection_changed") return undefined;
  const parsed = ResumeConfirmationSchema.safeParse(body.confirmation);
  if (!parsed.success) return undefined;
  const { previous, current, stage } = parsed.data;
  const lines = [
    stage === "narrated"
      ? "正文已保存。如需调用同步模型，定稿和相关上下文将发送到以下连接。"
      : "继续回合会把已保存的上下文发送到以下连接。",
  ];
  for (const role of ["narrator", "aux"] as const) {
    const next = current[role];
    if (!next) continue;
    lines.push(
      "",
      role === "narrator" ? "正文" : "状态同步",
      `原：${describe(previous?.[role])}`,
      `现：${describe(next)}`,
    );
  }
  lines.push("", "确认使用当前连接继续吗？取消将保留断点，不发送模型请求。");
  return { confirmation: parsed.data, message: lines.join("\n") };
}

function describe(connection?: PublicConnection): string {
  if (!connection) return "未记录";
  const { actor, profileRef, provider, model, contextWindow, maxOutputTokens } = connection;
  return `${actor === "narrator" ? "主模型" : "辅助模型"} ${JSON.stringify(profileRef)} · ${provider} / ${JSON.stringify(model)} · 窗口 ${contextWindow}，输出上限 ${maxOutputTokens ?? "未设置"}`;
}
