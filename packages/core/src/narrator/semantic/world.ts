import { z } from "zod";

/** 模型语义协议的显式定义；不导入领域指令或运行时注册表。 */
export const WorldSemantics = {
  "world.advance": z
    .strictObject({
      activity: z.enum([
        "talk",
        "observe",
        "travel",
        "quickhack",
        "breach",
        "prepare",
        "heal",
        "combat",
        "wait",
        "rest",
      ]),
      time: z.union([z.string(), z.number().int()]).meta({ modelDoc: "文本" }).optional(),
      phases: z.number().int().min(0).max(4).optional(),
      location: z
        .union([
          z.string().min(1),
          z.strictObject({
            name: z.string().min(1),
            in: z.string().min(1),
            sub: z.string().min(1).optional(),
            note: z.string().min(1).optional(),
          }),
        ])
        .optional(),
    })
    .describe(
      "每轮一条：activity 记这一轮主要做了什么；time 写这一轮结束时是几点（YYYY-MM-DD HH:mm），不能早于现在，没写就是时间没动；rest 也必须记录实际耗时，连续休息满六小时才清除熬夜疲劳，短歇或零耗时不会清空疲劳；location 是换到的地点：【地点】里有的写 id，没有的新地方写 {name, in（城区中文名，必填）, sub?（街区中文名）, note?}，不写坐标",
    ),
  "world.deadlines": z
    .strictObject({
      action: z.enum(["add", "handle"]),
      id: z.string().min(1).describe("约定稳定 id（handle 填【约定】里已有 id）"),
      label: z.string().min(1).optional(),
      due: z.union([z.string(), z.number().int()]).meta({ modelDoc: "文本" }).optional(),
    })
    .describe(
      "期限：add 添加（要写 label 和 due）；handle 标记这件事已经了结——提前办完、办砸了、或者到期后已经回应",
    ),
} as const;
