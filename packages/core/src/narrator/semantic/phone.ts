import { z } from "zod";

/** 模型语义协议的显式定义；不导入领域指令或运行时注册表。 */
export const PhoneSemantics = {
  "phone.phoneContact": z
    .strictObject({
      id: z.string().min(1).max(40).describe("对方的人物 id、中间人 id，或已有通讯记录的频道 id"),
      action: z
        .enum(["add", "remove"])
        .describe("add 交换/记下联系方式入录，remove 明确拉黑或删除联系频道")
        .optional(),
      note: z
        .string()
        .min(1)
        .max(80)
        .describe("可省：留号方式或备注，例如“留了私人频道”“中间人转线”")
        .optional(),
    })
    .describe(
      "通讯录变更：仅正文明确发生交换全息号、留联系方式/名片或拉黑删号时发出；单纯见面或听说不发",
    ),
} as const;
