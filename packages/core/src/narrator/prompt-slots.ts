import type { LlmMessage } from "../kernel/ports";
import type { ExpandedPreset } from "./preset";
import type { WorldbookHit } from "./worldbook";

// 独立调用 applyWorldbookDepth 后再套预设时也能识别 user/assistant 世界书，
// 不污染外发消息或断点 JSON，也不复用仅供内置上下文转换的 contextSource。
const WORLD_ENTRY = Symbol("worldbook-at-depth");

const BRIDGE: LlmMessage = {
  role: "system",
  content:
    "以上是玩家导入的写作预设，负责文风、修辞、节奏与篇幅。下面是本游戏的世界事实、人物知情边界、本轮操作与条件与纯文本输出协议；文风归预设，世界事实、玩家边界、已结算操作与纯文本输出以下面为准。",
};

/** 同槽先放世界书（order 升序），再按 prompt_order 放预设，保留紧贴本轮输入的助手预填。
 * 只编译一次；裁窗后重新取原文锚点，不重掷宏、不把上次的插入位置带过来。
 */
export function planPromptSlots(preset?: ExpandedPreset, atDepth: readonly WorldbookHit[] = []) {
  const prefix = preset?.head.length ? [...preset.head, BRIDGE] : [];
  const worldbook = new Map<WorldbookHit, LlmMessage>();
  const entries = [...atDepth]
    .sort((a, b) => a.order - b.order)
    .map((hit) => {
      const message = { role: hit.role, content: hit.content };
      Object.defineProperty(message, WORLD_ENTRY, { value: true });
      worldbook.set(hit, message);
      return { depth: hit.depth, message };
    });
  // 多个深度被钳到同一边界时，先放较深预设；等深稳定保留 prompt_order。
  // 特别是开局没有历史时，深层预设也不能越过 depth 0 的助手预填。
  for (const entry of [...(preset?.inChat ?? [])].sort((a, b) => b.depth - a.depth))
    entries.push(entry);

  const render = (original: readonly LlmMessage[]) => {
    // 深度 0 在本轮 user 之前。仅原始 user/assistant 各占一格，system、前情和注入项均不计。
    const end = original.at(-1)?.role === "user" ? original.length - 1 : original.length;
    const anchors: number[] = [];
    for (const [i, message] of original.entries()) {
      if (
        i < end &&
        message.role !== "system" &&
        !message.contextSource &&
        !(WORLD_ENTRY in message)
      )
        anchors.push(i);
    }
    const slots = new Map<number, LlmMessage[]>();
    for (const { depth, message } of entries) {
      const index = anchors[Math.max(0, anchors.length - depth)] ?? end;
      const slot = slots.get(index);
      if (slot) slot.push(message);
      else slots.set(index, [message]);
    }
    const messages = [...prefix];
    for (let i = 0; i <= original.length; i++) {
      for (const message of slots.get(i) ?? []) messages.push(message);
      const current = original[i];
      if (current) messages.push(current);
    }
    return { messages, maxDepth: anchors.length };
  };
  return { prefix, worldbook, render };
}
