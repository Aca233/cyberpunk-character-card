import type { StatusContext, SystemStatus } from "../../kernel/system";
import type { phoneMessagesView } from "./messages";

/** 【当前状态】里消息的一行：最近几条，最近的在前 */

type MessagesView = ReturnType<typeof phoneMessagesView>;

const messagesOf = (ctx: StatusContext) => ctx.views.phoneMessages as MessagesView;

/** 状态里列最近几条消息 */
export const PROMPT_MESSAGES = 5;

export const phoneStatus: readonly SystemStatus[] = [
  {
    order: 80,
    lines(ctx) {
      const m = messagesOf(ctx);
      if (m.messages.length === 0) return [];
      const shown = m.messages.filter(
        (msg, index) => index < PROMPT_MESSAGES || msg.id === ctx.replyTo,
      );
      return [
        `消息（最近的在前，未读 ${m.unread} 条）：${shown
          .map((msg) => {
            const label =
              msg.id === ctx.replyTo
                ? `【本轮回复的短信 #${msg.id}，频道 ${msg.from}】`
                : `#${msg.id}`;
            if (msg.sender === "player") {
              return `${label} 你 -> ${msg.name}（${msg.at}）：${msg.text}`;
            }
            const jobNote =
              msg.job && (msg.job.status === "offered" || msg.job.status === "active")
                ? `［关联委托 ${msg.job.id}「${msg.job.title}」(${msg.job.statusLabel})］`
                : "";
            return `${label} ${msg.name}（${msg.at}${msg.read ? (msg.replied ? "，已回复" : "") : "，未读"}）${jobNote}：${msg.text}`;
          })
          .join("；")}`,
      ];
    },
  },
];
