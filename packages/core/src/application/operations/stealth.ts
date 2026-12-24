import { defineOperationModule } from "../../kernel/system";

import { resolveSiteLocation, siteKey } from "../../shared/site-state";
import type { CombatState } from "../../systems/combat";
import { traceExposureAt } from "../../systems/hacking/apply";
import type { HackingState } from "../../systems/hacking/schema";
import { applyAlert, tickStealth } from "../../systems/stealth/apply";
import { stealthRules } from "../../systems/stealth/prompt";
import {
  type AlertCommand,
  AlertCommandSchema,
  type StealthState,
} from "../../systems/stealth/schema";
import { stealthStatus } from "../../systems/stealth/status";
import { stealthView } from "../../systems/stealth/view";
import { locationCatalog, type WorldClockState } from "../../systems/world";

/** 地点警戒事实持续保存；切场不瞬间清零，但无后续惊动时会随时间自然平息。 */
export const stealthOperations = defineOperationModule<StealthState, AlertCommand>({
  id: "stealth",
  queries: ["world", "combat", "hacking"],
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
    return applyAlert(draft, command, resolved.location, ctx.now);
  },
  on: {
    "combat.end": (draft, ctx) => {
      const loc = ctx.read<WorldClockState>("world").location;
      const site = draft.sites[siteKey(loc)];
      if (site && site.level > 0) site.updatedAt = ctx.now;
    },
  },
  tick(draft, span, ctx) {
    const here = ctx.read<WorldClockState>("world").location;
    const locked =
      ctx.read<CombatState>("combat").active?.location ??
      (ctx.facts.inCombat === true ? here : null);
    const trace = ctx.read<HackingState>("hacking").traceAlert;
    const at = traceExposureAt(trace, span, here);
    if (at === null) return tickStealth(draft, span, locked);
    tickStealth(draft, { from: span.from, to: at }, locked);
    applyAlert(draft, { type: "alert", delta: 1, reason: "敌方反追踪完成定位" }, here, at);
    tickStealth(draft, { from: at, to: span.to }, locked);
  },
  rules: [stealthRules],
  view: { key: "stealth", project: stealthView },
  status: stealthStatus,
});
