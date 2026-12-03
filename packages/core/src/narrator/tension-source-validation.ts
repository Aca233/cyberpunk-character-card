import type { z } from "zod";
import { stateOf } from "../domains";
import type { WorldState } from "../kernel/world";
import { resolveSiteLocation, siteAt, siteKey } from "../shared/site-state";
import { advanceTension, advanceTensionClock, backupSourceIssue } from "../systems/tension/apply";
import {
  type TensionCommand,
  TensionCommandSchema,
  TensionSiteSchema,
  type TensionState,
  TensionStateSchema,
} from "../systems/tension/schema";
import { MINUTES_PER_PHASE } from "../systems/world/apply";
import { createPlace } from "../systems/world/places";
import {
  type WorldClockState,
  WorldClockStateSchema,
  WorldCommandSchema,
} from "../systems/world/schema";
import type { PreparedCheckpointData } from "./checkpoint";
import { BACKUP_RECEIPT_FIELDS } from "./semantic/bindings";

/** Only project the deterministic backup lifecycle needed to validate a source. */
export class TensionSourceContext {
  private sites: TensionState["sites"];
  private now: number;
  private clock: WorldClockState;
  private readonly actionStart: string | null;
  private readonly data: Readonly<Record<string, unknown>>;
  private touched = new Set<string>();

  constructor(
    world: WorldState,
    data: Readonly<Record<string, unknown>>,
    prepared?: Pick<PreparedCheckpointData, "trip">,
  ) {
    const clock = WorldClockStateSchema.parse(stateOf(world, "world"));
    this.sites = TensionStateSchema.parse(stateOf(world, "tension")).sites;
    this.now = world.time;
    this.clock = clock;
    this.actionStart = clock.location;
    this.data = data;
    if (prepared?.trip) {
      this.clock.location = prepared.trip.to.id;
      this.elapse(prepared.trip.arriveAt);
    }
  }

  fork(): TensionSourceContext {
    const copy = Object.create(TensionSourceContext.prototype) as TensionSourceContext;
    Object.assign(copy, this, {
      sites: { ...this.sites },
      clock: { ...this.clock, places: this.clock.places.map((place) => ({ ...place })) },
      touched: new Set(this.touched),
    });
    return copy;
  }

  private resolve(command: TensionCommand) {
    return resolveSiteLocation({
      requested: command.location,
      current: this.clock.location,
      actionStart: this.actionStart,
      sites: this.sites,
      // Location validity remains with ID/runtime checks; new/unknown sites still need sources.
      knownLocation: () => true,
    });
  }

  schema(raw: unknown, base: z.ZodType): z.ZodType {
    if (typeof raw !== "object" || raw === null || !("type" in raw) || raw.type !== "tension")
      return base;
    const command = TensionCommandSchema.safeParse(raw);
    if (!command.success) return base;
    const resolved = this.resolve(command.data);
    const site = siteAt(this.sites, resolved.location, () => TensionSiteSchema.parse({}));
    return base.superRefine((value, ctx) => {
      const candidate = TensionCommandSchema.safeParse(value);
      if (!candidate.success) return;
      const issue = backupSourceIssue(site, candidate.data);
      if (issue)
        ctx.addIssue({
          code: "custom",
          path: ["backupCause"],
          message: `${issue}；只根据正文补充已发生的呼叫、响应者和路线，不能删除抵达事实`,
        });
    });
  }

  sourceKey(raw: unknown): string | undefined {
    const command = TensionCommandSchema.safeParse(raw);
    return command.success ? siteKey(this.resolve(command.data).location) : undefined;
  }

  persistedIssue(world: WorldState): string | undefined {
    if (this.touched.size === 0) return undefined;
    const state = TensionStateSchema.safeParse(stateOf(world, "tension"));
    if (!state.success) return "原记账断点中的增援现场记录无效";
    for (const key of this.touched) {
      const expected = this.sites[key] ?? TensionSiteSchema.parse({});
      const actual = state.data.sites[key] ?? TensionSiteSchema.parse({});
      if (
        (expected.backupCause?.trim() || null) !== (actual.backupCause?.trim() || null) ||
        expected.backupArrived !== actual.backupArrived
      )
        return `原记账断点中增援现场 ${key} 的来源或抵达状态与成功回执不一致`;
    }
    return undefined;
  }

  private elapse(target: number): void {
    const minutes = Math.max(0, target - this.now);
    if (minutes === 0) return;
    const here = this.clock.location === null ? null : siteKey(this.clock.location);
    this.sites = Object.fromEntries(
      Object.entries(this.sites).map(([key, site]) => [
        key,
        advanceTensionClock(site, minutes, key === here),
      ]),
    );
    this.now = target;
  }

  advance(raw: unknown): void {
    if (typeof raw !== "object" || raw === null || !("type" in raw)) return;
    if (raw.type === "world") {
      const parsed = WorldCommandSchema.safeParse(raw);
      if (!parsed.success) return;
      const command = parsed.data;
      const target = Math.max(
        this.now,
        command.time ??
          (command.phases === undefined ? this.now : this.now + command.phases * MINUTES_PER_PHASE),
      );
      if (typeof command.location === "string") this.clock.location = command.location;
      else if (command.location !== undefined) {
        // Reuse deterministic place identity creation rather than inventing a parallel slug rule.
        const result = createPlace(this.clock, command.location, this.data, target);
        if (!result.ok) return;
      }
      this.elapse(target);
    } else if (raw.type === "tension") {
      const command = TensionCommandSchema.safeParse(raw);
      if (!command.success) return;
      const resolved = this.resolve(command.data);
      const site = siteAt(this.sites, resolved.location, () => TensionSiteSchema.parse({}));
      if (backupSourceIssue(site, command.data)) return;
      const next = advanceTension(site, command.data);
      const key = siteKey(resolved.location);
      if (BACKUP_RECEIPT_FIELDS.some((field) => command.data[field] != null)) this.touched.add(key);
      this.sites[key] = {
        ...next,
        active: command.data.active ?? next.active,
      };
    }
  }
}
