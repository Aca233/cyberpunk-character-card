import { z } from "zod";

/** 模型语义协议的显式定义；不导入领域指令或运行时注册表。 */
export const TacticalSemantics = {
  "stealth.alert": z
    .strictObject({
      delta: z.number().int().min(-3).max(3),
      location: z
        .string()
        .min(1)
        .describe(
          "实际发生警戒变化的已知地点 id；不写默认本轮行动开始地点，离场不把原现场警戒带到目的地",
        )
        .optional(),
      reason: z.string().min(1),
    })
    .describe(
      "地点警戒事实：delta 为正表示实际察觉、搜索或交火升级；为负表示已发生的停火、排除误报或解除搜索。必须说明现场原因，切场和离开本身不改变警戒，也不自动通知警方",
    ),
  "combat.combat": z
    .strictObject({
      action: z.enum([
        "start",
        "foe",
        "wound",
        "end",
        "loot",
        "treat",
        "rumor",
        "footage",
        "avenger",
      ]),
      foes: z
        .array(
          z.strictObject({
            name: z.string().min(1).max(30),
            npc: z.string().min(1).optional(),
            gang: z.string().min(1).max(30).optional(),
            archetype: z.enum(["gunner", "brute", "netrunner", "boss"]),
            tier: z
              .enum(["street", "veteran", "elite", "legend"])
              .describe(
                "对手成色与威望：street 街头混混，veteran 帮派精锐/公司保安，elite 精锐特勤/重装，legend 传奇大人物；仅影响战利品稀有度与寻仇概率",
              ),
          }),
        )
        .min(1)
        .max(5)
        .optional(),
      target: z.string().min(1).optional(),
      state: z.enum(["down", "dead", "fled"]).optional(),
      by: z.string().min(1).max(30).optional(),
      weapon: z.string().min(1).max(30).optional(),
      part: z
        .enum(["head", "face", "chest", "belly", "left-arm", "right-arm", "left-leg", "right-leg"])
        .optional(),
      tier: z.enum(["graze", "heavy", "lethal"]).optional(),
      witnesses: z.number().int().min(0).max(1000).optional(),
      cameras: z.boolean().optional(),
      truth: z.string().min(1).max(80).optional(),
      item: z.string().min(1).optional(),
      how: z
        .enum(["silenced", "bought", "recovered", "destroyed", "paid", "came", "settled"])
        .optional(),
    })
    .describe(
      "战斗只记后果，过程写在正文里：start 开打（foes）；foe 某人 down、dead、fled；wound 玩家挨了一下（by、weapon、part、tier）；end 收场（witnesses、cameras、truth）；loot 从倒下或死了的人身上捡 item；treat 付费处理一处伤，处理后仍需等待恢复；rumor 压下或收买流言；footage 了结录像；avenger 找上门的人来了或了结了",
    ),
  "tension.tension": z
    .strictObject({
      location: z
        .string()
        .min(1)
        .describe(
          "变化实际发生的已知地点 id；移动途中或离开后记录原现场时必须写明，不能把原处损坏记到目的地",
        )
        .optional(),
      active: z
        .boolean()
        .describe("本场是否进入或结束持续物理危局（潜行/交火/对峙/追逐/潜网）")
        .optional(),
      mode: z
        .enum(["stealth", "firefight", "boardroom", "honeytrap", "chase", "deepDive"])
        .optional(),
      exposure: z.enum(["hidden", "suspicious", "compromised", "openConflict"]).optional(),
      exposeWeakpoint: z
        .string()
        .min(1)
        .max(60)
        .describe("玩家摸清、侦查或交涉套出的真实物理弱点或门路")
        .optional(),
      scanChrome: z
        .array(z.string().min(1).max(40))
        .max(6)
        .describe("刚扫描或看穿的敌方义体与安保硬件")
        .optional(),
      disableChrome: z
        .string()
        .min(1)
        .max(40)
        .describe("已被破坏、EMP 烧毁或切断失灵的敌方义体与安保硬件")
        .optional(),
      repairChrome: z
        .string()
        .min(1)
        .max(40)
        .describe("实际完成维修的硬件；仅离场或收场不算维修")
        .optional(),
      backupCause: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .describe("已发生的呼叫/警报、响应者及可到达路线；没有前因不能启动增援")
        .optional(),
      cancelBackupReason: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .describe("实际阻止或取消这次增援的事件")
        .optional(),
      backupArrived: z
        .boolean()
        .describe(
          "增援已经实际到达时才写 true；预计时间到零不等于到达。当前现场尚无来源记录时须同时写真实 backupCause，已有来源则沿用",
        )
        .optional(),
      triggerBackupInMinutes: z
        .number()
        .int()
        .min(1)
        .max(120)
        .describe("对方刚呼叫增援，大约多少分钟后赶到")
        .optional(),
    })
    .superRefine((command, ctx) => {
      if (command.triggerBackupInMinutes !== undefined && !command.backupCause?.trim())
        ctx.addIssue({
          code: "custom",
          path: ["backupCause"],
          message: "增援需要已发生的呼叫、警报或巡逻依据",
        });
      if (
        command.cancelBackupReason !== undefined &&
        (command.triggerBackupInMinutes !== undefined || command.backupArrived === true)
      )
        ctx.addIssue({
          code: "custom",
          path: ["cancelBackupReason"],
          message: "取消与发出或到达增援不能写在同一条记录",
        });
    })
    .describe(
      "现场局势物理追踪：只记客观硬件损耗、增援距离、已露出弱点与暴露状态；不作任何数值加成",
    ),
} as const;
