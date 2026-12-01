import { defineOperationModule } from "../../kernel/system";

import { resolveSiteLocation } from "../../shared/site-state";
import { applyAlert } from "../../systems/stealth/apply";
import { stealthRules } from "../../systems/stealth/prompt";
import {
  type AlertCommand,
  AlertCommandSchema,
  type StealthState,
} from "../../systems/stealth/schema";
import { stealthStatus } from "../../systems/stealth/status";
import { stealthView } from "../../systems/stealth/view";
import { locationCatalog, type WorldClockState } from "../../systems/world";

/** 地点警戒事实持续保存；切场不解除警戒、不自动报警。 */
export const stealthOperations = defineOperationModule<StealthState, AlertCommand>({
  id: "stealth",
  queries: ["world"],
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
