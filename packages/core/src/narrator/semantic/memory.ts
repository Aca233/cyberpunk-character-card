import { z } from "zod";

/** 模型语义协议的显式定义；不导入领域指令或运行时注册表。 */
export const MemorySemantics = {
  "notes.note": z
    .strictObject({
      id: z
        .string()
        .max(40)
        .regex(/^[a-z0-9][a-z0-9-]*$/),
      kind: z
        .enum(["plan", "arc", "hook"])
        .describe("plan 你接下来的打算，arc 角色的个人主线，hook 埋下还没收的钩子"),
      title: z.string().min(1).max(24),
      text: z.string().min(1).max(160).describe("一句话：打算做什么、伏笔的真相、打算怎么收"),
    })
    .describe(
      "备忘：记下以后要接着写的打算、个人主线和没收的钩子，下一轮起放在【备忘】里；只有你看得到，同一个 id 再写就更新",
    ),
  "notes.noteDone": z
    .strictObject({
      id: z
        .string()
        .max(40)
        .regex(/^[a-z0-9][a-z0-9-]*$/),
      how: z.string().min(1).max(60),
    })
    .describe("备忘了结：打算做完了、钩子收了、或者不再要了；how 一句话写怎么了结的"),
  "chronicle.chronicle": z
    .strictObject({
      title: z.string().min(1).max(24).describe("这一段的标题，像章节名，例如「漩涡帮的货」"),
      text: z
        .string()
        .min(1)
        .max(300)
        .describe(
          "两三句话：发生了什么、角色做了什么选择、结果怎样；第三人称，只写正文里已经发生的事",
        ),
    })
    .describe(
      "履历：一段剧情告一段落时（一单委托收尾、一条个人线收住、一段关系有了结果、角色的处境大变）写一段总结记进角色的履历；玩家在角色卡上看得到；不要每轮都写，一轮最多一段",
    ),
} as const;
