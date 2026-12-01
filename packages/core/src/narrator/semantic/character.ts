import { z } from "zod";

/** 模型语义协议的显式定义；不导入领域指令或运行时注册表。 */
export const CharacterSemantics = {
  "economy.loot": z
    .union([
      z.strictObject({
        amount: z
          .number()
          .int()
          .min(1)
          .max(100000)
          .describe("已确立且实际到手的欧元净额；分账后只记玩家所得，不用掉落档位替代"),
        reason: z.string().min(1),
        event: z.string().min(1).describe("必填稳定收款事件 id；同一笔款项后续沿用，只结算一次"),
      }),
      z.strictObject({
        amount: z
          .enum(["few", "some", "lots"])
          .describe("仅金额尚未确定的零钱：few 一点，some 一些，lots 很多"),
        tier: z
          .enum(["street", "veteran", "elite", "legend"])
          .describe(
            "钱从谁那里来：street 街头混混，veteran 帮派精锐和公司保安，elite 荒坂精英，legend 传奇人物；不是从人身上来的按场面选相当的档",
          ),
        reason: z.string().min(1),
        event: z.string().min(1).describe("同一批战利品写同一个 id，只结算一次").optional(),
      }),
    ])
    .describe(
      "已到手的现金、搜获或小费：金额已确定时用精确正整数并带 event，金额未定才选多少与档位查掉落表；信用芯片提款用 chip decrypt，委托报酬用 jobEnd/jobPayment，买卖用 trade，不重复记账",
    ),
  "character.reputation": z
    .strictObject({
      id: z.string().min(1).max(60),
      summary: z.string().min(1).max(80),
      knownBy: z.array(z.string().min(1).max(24)).max(4).optional(),
      reach: z.enum(["local", "district", "city"]).optional(),
      district: z.string().min(1).max(20).optional(),
    })
    .describe(
      "登记或更新外界知道主角干过的事：仅当有目击、消息流出、新闻播报或圈内议论时使用（含好名声、狠名、恶名、黑吃黑或丢脸事）；无人知晓的私事不记。同一件事扩散或口碑演变时复用同一 id 更新。",
    ),
  "character.habit": z
    .strictObject({ text: z.string().min(1).max(40) })
    .describe(
      "提议一个习惯：剧情里角色反复做的一件小事（常去的店、爱吃的东西、睡前做什么、车里放什么歌），一句话；玩家确认后才写进角色卡，不加数值",
    ),
  "character.flashback": z
    .strictObject({
      action: z.enum(["start", "end"]).optional(),
      past: z.string().min(1).optional(),
      fact: z.string().min(1).max(200).optional(),
    })
    .describe(
      "过往闪回：start 开一段闪回，past 写状态里还能闪回的过往名字，可以再次回忆同一段过往，不覆盖已确定的事实；end 回到现在，fact 写这段闪回里确认的事（一句话，成为已确定的事实）",
    ),
} as const;
