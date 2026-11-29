import { z } from "zod";

/** 可选的辅助人物观察备注；现场状态由 events 的人物指令结算，不以称呼或引文匹配作门槛。 */
export const ObservationSchema = z.object({
  kind: z.enum(["encounter", "remote", "mentioned", "background"]),
  name: z.string().trim().min(1).describe("正文实际使用的姓名、外号或可区分该人物的临时称呼"),
  npc: z.string().trim().min(1).nullable(),
  event: z.string().trim().min(1).nullable(),
  evidence: z.object({
    source: z.literal("narrative"),
    quote: z.string().trim().min(1).max(240),
  }),
});

export const ObservationsSchema = z.array(ObservationSchema);
export type Observation = z.infer<typeof ObservationSchema>;
