import { z } from "zod";

/** 模型语义协议的显式定义；不导入领域指令或运行时注册表。 */
export const BodySemantics = {
  "humanity.neural": z
    .strictObject({
      action: z.enum(["affect", "recover"]),
      id: z.string().min(1).describe("具体症状的稳定 id；恢复时引用已有症状"),
      reason: z.string().min(1),
      stage: z.enum(["detached", "unstable", "edge", "crisis"]).optional(),
      symptom: z.string().min(1).optional(),
      event: z.string().min(1).optional(),
    })
    .describe(
      "神经或精神状态事实：affect 记录实际出现的排异、过载、失真、解离等症状（写清 stage 与 symptom、诱因 reason）；recover 记录已有症状经压制外实际治疗、休息、调校、拆件或亲友支持后缓解。不写抽象数值加减，但高压/极限义体负荷在装机排异、连开加速、双中枢并发、激战、重伤或断药时引发的真实生理与精神症状必须如实记账",
    ),
  "health.injuries": z
    .strictObject({
      tier: z.enum(["graze", "heavy", "lethal"]),
      part: z
        .enum(["head", "face", "chest", "belly", "left-arm", "right-arm", "left-leg", "right-leg"])
        .optional(),
      limb: z.enum(["left-arm", "right-arm", "left-leg", "right-leg"]).optional(),
      reason: z.string().min(1),
    })
    .describe(
      "受伤记账：当本轮物理与局势裁决确认玩家受伤、或惨胜付出身体代价时写入；part 填受伤部位（head/face/chest/belly/left-arm/right-arm/left-leg/right-leg），reason 写明具体致伤经过；档位不超过裁决的伤害范围；limb 只在写明断肢级重创时写",
    ),
  "health.healing": z
    .strictObject({
      source: z.enum(["maxdoc", "ripperdoc", "rest"]),
      reason: z.string().min(1).optional(),
    })
    .describe(
      "处理伤势：maxdoc 用现有医疗针暂时缓解疼痛，ripperdoc 清创缝合并开始恢复期，rest 休整；创口按已确认的愈合过程恢复，不立刻消失",
    ),
  "health.healthCondition": z
    .strictObject({ condition: z.enum(["down", "dying", "dead"]), reason: z.string().min(1) })
    .describe(
      "实际生命状态：down 已失去行动能力但未濒死，dying 已濒死需抢救，dead 已实际死亡；必须与现场裁决明确确认的 condition 一致，dying/dead 还须 lethal。只记正文已发生的后果，不把致命风险、昏迷、时间流逝或救援尚未抵达当成死亡；伤口仍须 damage/combat wound 登记，获救用医疗/救援指令",
    ),
  "trauma.trauma": z
    .strictObject({
      action: z.enum(["join", "renew", "upgrade", "cancel", "rescue"]),
      tier: z.enum(["silver", "platinum"]).optional(),
      reason: z.string().min(1).max(80),
    })
    .describe(
      "创伤小组：join 初购（tier 写 silver 或 platinum），renew 同档续期 30 天，upgrade 银卡补差升白金并保留到期时间；金额由代码核价扣款，不另写 trade。cancel 立即退会且不退款；rescue 现场稳定倒下或濒死的有效会员，资格由代码核对，不自动转移地点、结束交火或清除伤口",
    ),
  "psychosis.suppressant": z
    .strictObject({ reason: z.string().min(1) })
    .describe("角色吞下一片压制剂：背包里要有，代码扣一件，记药效、耐受和依赖"),
  "psychosis.episode": z
    .strictObject({
      action: z.enum(["start", "end"]).optional(),
      trigger: z
        .string()
        .min(1)
        .max(80)
        .describe("诱因：重大失败、连续过载义体、重要的人死去、和旧创伤有关的刺激"),
      severity: z
        .enum(["mild", "severe"])
        .describe("mild 一阵失真和冲动；severe 严重到事后记不清，之后这一段成为记忆空白"),
      event: z.string().min(1).describe("这件事的 id；同一件事只发作一次").optional(),
      reason: z.string().min(1),
    })
    .describe(
      "神经症状发作：需要已有不稳定症状和具体诱因；start 记本次发作，end 在确实平复时关闭。不是每场配额；同一 event 不重复发生",
    ),
  "psychosis.lostControl": z
    .strictObject({
      intent: z.string().min(1).max(120).describe("玩家原本想做的，照玩家的输入概括"),
      actual: z.string().min(1).max(160).describe("实际发生的事"),
    })
    .describe(
      "短暂失控：这个场景发作过、精神防线彻底崩不住失控时才写；界面标 [失控] 并同时显示意图和实际。不改写玩家的输入，不替玩家去杀人",
    ),
} as const;
