import { defineSystem } from "../../kernel/system";
import { resolveSiteLocation } from "../../shared/site-state";
import { locationCatalog, type WorldClockState } from "../world";
import { applyAlert } from "./apply";
import { stealthRules } from "./prompt";
import {
  type AlertCommand,
  AlertCommandSchema,
  type StealthState,
  StealthStateSchema,
} from "./schema";
import { stealthStatus } from "./status";
import { stealthView } from "./view";

/** 地点警戒事实持续保存；切场不解除警戒、不自动报警。 */
export const stealth = defineSystem<StealthState, AlertCommand>({
  id: "stealth",
  dependsOn: ["world"],
  state: StealthStateSchema,
  initial: () => ({ sites: {} }),
  commands: { alert: AlertCommandSchema },
  apply(draft, command, ctx) {
    const clock = ctx.read<WorldClockState>("world");
    const resolved = resolveSiteLocation({
      requested: command.location,
      current: clock.location,
      actionStart: ctx.facts.actionStartLocation,
      sites: draft.sites,
      knownLocation: (location) => locationCatalog(ctx.data).has(location),
    });
    if (!resolved.known) {
      return { ok: false, reason: "警戒变化必须指向已知地点，先登记新地点" };
    }
    return applyAlert(draft, command, resolved.location);
  },
  rules: [stealthRules],
  view: { key: "stealth", project: stealthView },
  status: stealthStatus,
});

export * from "./apply";
export * from "./prompt";
export * from "./schema";
export * from "./status";
export * from "./view";
