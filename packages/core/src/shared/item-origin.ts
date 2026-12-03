import { z } from "zod";

export const ItemOriginSchema = z
  .string()
  .trim()
  .min(1)
  .max(240)
  .describe("新物件的真实来源及此前归属；仅依据已发生事实，不以放置位置或动作代替");

/** A new physical definition requires its own provenance, not an inferred fallback. */
export function requireItemDefinitionOrigin(
  value: { readonly definition?: unknown; readonly origin?: string | undefined },
  ctx: z.RefinementCtx,
): void {
  if (value.definition !== undefined && !value.origin?.trim()) {
    ctx.addIssue({
      code: "custom",
      path: ["origin"],
      message: "登记新物件必须说明真实来源 origin；仅依据已发生事实，不能用放置位置或动作代替",
    });
  }
}
