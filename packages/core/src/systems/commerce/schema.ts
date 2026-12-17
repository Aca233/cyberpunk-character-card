import { z } from "zod";

/** 轻量在场服务会话：记录场所、服务者与进行状态（超梦会话由 braindance 负责）。 */
export const ServiceSessionSchema = z.object({
  id: z.string().min(1),
  seller: z.string().min(1),
  service: z.enum(["adult-service"]),
  subject: z.string().min(1).nullable().default(null),
  location: z.string().min(1),
  startedAt: z.number().int(),
  status: z.enum(["active", "paused", "finished", "exited"]),
  note: z.string().max(240).optional(),
});
export type ServiceSession = z.infer<typeof ServiceSessionSchema>;

export const CommerceStateSchema = z.object({
  sessions: z.record(z.string(), ServiceSessionSchema).default({}),
});
export type CommerceState = z.infer<typeof CommerceStateSchema>;

export const ServiceCommandSchema = z
  .object({
    type: z.literal("commerce.service"),
    id: z.string().min(1).max(80).describe("本次在场服务的稳定会话 id"),
    action: z.enum(["start", "pause", "resume", "finish", "exit"]),
    seller: z.string().min(1).max(80).optional().describe("start 时填场所或提供者 id"),
    service: z.enum(["adult-service"]).optional().describe("start 时填服务类型：adult-service"),
    subject: z
      .string()
      .min(1)
      .max(80)
      .optional()
      .describe("可选：具体服务者人物 id（如云顶玩偶/扭扭街性偶）"),
    note: z.string().trim().min(1).max(240).optional().describe("可选：简短现场备注或结束方式"),
  })
  .describe(
    "轻量记录正在进行的会所/街头服务会话（开始、暂停、恢复、结束或中止）；不另扣款，时间随 world 正常推进。",
  );
export type ServiceCommand = z.infer<typeof ServiceCommandSchema>;

export type CommerceCommand = ServiceCommand;
