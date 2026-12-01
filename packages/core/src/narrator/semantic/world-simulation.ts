import { z } from "zod";

/** 模型语义协议的显式定义；不导入领域指令或运行时注册表。 */
export const WorldSimulationSemantics = {
  "city.rumorHeard": z
    .strictObject({ id: z.number().int().min(1) })
    .describe(
      "街头传闻传到玩家耳朵里了：这一轮正文里有人把【街头传闻】里的某一条（原话或差不多的意思）说给玩家听了才写，id 写传闻编号",
    ),
  "threads.thread": z
    .strictObject({
      id: z.string().min(1).describe("【局势】里已有的局势 id"),
      move: z.enum(["push", "stall", "derail"]),
      reason: z.string().min(1).max(80),
    })
    .describe(
      "玩家插手【眼前与本区实时风声】或【城中远方脉动】里的一件局势：正文里玩家真的出手了才写。id 写那件事的 id；move 写 push（帮了一把，这件事马上到点）、stall（拖住，表往后拨两天）或 derail（搅黄了，这件事收场）；reason 一句话写玩家做了什么",
    ),
  "threads.threadTold": z
    .strictObject({ id: z.string().min(1).describe("【局势】里已有的局势 id") })
    .describe(
      "某件城中局势的新进展传到玩家耳朵里了：这一轮正文里用新闻、传闻、消息或有人亲口说，让玩家知道了它最近发生的事才写，id 写那件事的 id",
    ),
} as const;
