import { z } from "zod";

/** 模型语义协议的显式定义；不导入领域指令或运行时注册表。 */
export const CyberwareSemantics = {
  "cyberware.cyberware": z
    .strictObject({
      action: z.enum(["buy", "install", "remove", "repair", "repay", "calibrate"]),
      doc: z.string().min(1).max(100),
      id: z.string().min(1).optional(),
      part: z
        .string()
        .min(1)
        .describe("自带的未安装实物 ID；不能把型号目录当成自己已持有的零件")
        .optional(),
      replace: z.string().min(1).describe("玩家选定换下的已装型号；满槽不能自行选择").optional(),
      armSide: z
        .enum(["left", "right", "both"])
        .describe("手臂义体装配侧别：left 左臂、right 右臂、both 双臂同款")
        .optional(),
      disposition: z
        .enum(["keep", "sell", "scrap"])
        .describe("旧件明确去向：保留、出售或报废；必须有玩家授权")
        .optional(),
      tradeIn: z
        .boolean()
        .describe("只有玩家同意出售旧件时为 true，与 disposition:sell 一致")
        .optional(),
      credit: z.boolean().optional(),
      offer: z.string().min(1).optional(),
      startAt: z
        .number()
        .int()
        .describe("已经确认的服务开始游戏分钟；结束时刻由服务时长确定，不能重复增加耗时")
        .optional(),
      reason: z.string().min(1),
      event: z.string().min(1).optional(),
    })
    .describe(
      "义体交易：buy 只买下实物；install 购买并安装或以 part 指定自带件；remove 按 disposition 拆下保留/出售/报废；repair 维修；repay 还款；calibrate 神经校准维护（写 doc，可引用校准报价 offer，不写 id，统一扣款并更新维护有效期）。简单服务完成时按共同起止时刻推进时间；复杂手术走 cyberware.service。旧件处置必须明确，不自动出售；成交不另写 money/trade。",
    ),
  "cyberware.clinic": z.strictObject({
    doc: z.string().min(1),
    open: z.boolean().optional(),
    staff: z.array(z.string().min(1)).optional(),
    equipment: z.array(z.string().min(1)).optional(),
    reason: z.string().min(1),
    evidence: z.string().min(1),
    sourceEvent: z.string().min(1).optional(),
  }),
  "cyberware.part": z
    .strictObject({
      action: z.enum(["record", "takeStock", "transfer", "condition"]),
      part: z.string().min(1),
      model: z.string().min(1).optional(),
      from: z.string().min(1).optional(),
      holder: z.string().min(1).optional(),
      location: z.string().min(1).optional(),
      condition: z.enum(["intact", "damaged", "scrapped"]).optional(),
      source: z.string().min(1),
      evidence: z.string().min(1),
    })
    .describe(
      "登记实际找到、赠与、转交或检测过的未安装义体实物；必须记录来源与正文证据，不用物品目录生成免费装备。已安装或进行中手术的实物不能直接转交；留置在住所、车辆或某处的实物使用 itemPlace 取回或留置，不直接改归属。",
    ),
  "cyberware.service": z
    .strictObject({
      action: z.enum(["book", "start", "complete", "interrupt", "resume", "cancel"]),
      id: z.string().min(1),
      request: z
        .strictObject({
          action: z.enum(["buy", "install", "remove", "repair", "repay", "calibrate"]),
          doc: z.string().min(1).max(100),
          id: z.string().min(1).optional(),
          part: z
            .string()
            .min(1)
            .describe("自带的未安装实物 ID；不能把型号目录当成自己已持有的零件")
            .optional(),
          replace: z
            .string()
            .min(1)
            .describe("玩家选定换下的已装型号；满槽不能自行选择")
            .optional(),
          armSide: z
            .enum(["left", "right", "both"])
            .describe("手臂义体装配侧别：left 左臂、right 右臂、both 双臂同款")
            .optional(),
          disposition: z
            .enum(["keep", "sell", "scrap"])
            .describe("旧件明确去向：保留、出售或报废；必须有玩家授权")
            .optional(),
          tradeIn: z
            .boolean()
            .describe("只有玩家同意出售旧件时为 true，与 disposition:sell 一致")
            .optional(),
          credit: z.boolean().optional(),
          offer: z.string().min(1).optional(),
          startAt: z
            .number()
            .int()
            .describe("已经确认的服务开始游戏分钟；结束时刻由服务时长确定，不能重复增加耗时")
            .optional(),
        })
        .optional(),
      scheduledAt: z.number().int().optional(),
      startAt: z.number().int().optional(),
      reason: z.string().min(1),
      evidence: z.string().min(1),
    })
    .describe(
      "义体服务订单：book 只预约不扣款；start 开始并实际扣款/接收实物/拆旧；complete 完成安装。interrupt/resume 按剩余游戏时间继续；cancel 保留已完成阶段及实物真实去向，不凭空退款或还原身体。",
    ),
  "cyberware.supply": z
    .strictObject({
      action: z.enum(["order", "cancel"]),
      id: z.string().min(1),
      doc: z.string().min(1).optional(),
      source: z.string().min(1),
      stock: z.record(z.string(), z.number().int().min(1)).optional(),
      route: z.array(z.string().min(1)).optional(),
      due: z.number().int().optional(),
      evidence: z.string().min(1),
    })
    .describe(
      "已确认的真实供货单；必须有供货方、货物、路线与到达时间。到货由游戏时间和物流路况本地推进，不随重访补满。",
    ),
  "cyberware.behavior": z
    .strictObject({
      device: z.string().min(1).describe("实际已安装的行为芯片型号 id（如 doll-behavior-chip）"),
      action: z.enum(["mode", "log", "review"]),
      mode: z
        .enum(["off", "doll", "protocol", "glitch"])
        .describe("四态切换：off 清醒、doll 玩偶托管、protocol 改装协议、glitch 芯片故障/被骇")
        .optional(),
      protocol: z
        .string()
        .min(1)
        .max(120)
        .describe("mode=protocol 时写入当前刷入的协议名或芯片（如格斗/潜行/情绪屏蔽协议）")
        .optional(),
      carrier: z.string().min(1).describe("可选：驱动该协议的外置行为协议芯片载体 id").optional(),
      log: z.string().min(1).describe("一段实际设备摘要的稳定 id；重复记录不改原文").optional(),
      text: z.string().min(1).max(240).describe("实际记录到的摘要，不写未取得的想法").optional(),
      reason: z.string().min(1).max(240).describe("可选：触发切换或故障的具体原因").optional(),
    })
    .describe(
      "玩家本人已安装行为芯片的四态切换（off/doll/protocol/glitch）、设备摘要记录与查阅；不替玩家自动安装或替玩家做情感决定。安全词随时切回 off。",
    ),
} as const;
