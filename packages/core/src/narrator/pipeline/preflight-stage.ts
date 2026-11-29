import type { Rng } from "../../kernel/ports";
import type { WorldState } from "../../kernel/world";
import { registry } from "../../systems/registry";
import {
  type PlannedTrip,
  planTrip,
  type TravelRequest,
  tripFact,
  tripWorldOf,
} from "../../systems/travel";
import { withSavedPlaces } from "../../systems/world";

export type TravelPreflight =
  | { readonly ok: true; readonly trip: PlannedTrip; readonly world: WorldState }
  | { readonly ok: false; readonly reason: string };

/** 正文前只读试算完整出行事务；路线可走不代表其抵达、路费与车辆迁移都能结算。 */
export function preflightTravel(
  world: WorldState,
  data: Readonly<Record<string, unknown>>,
  request: TravelRequest,
  encounter: { readonly rng: Rng; readonly factor: number },
): TravelPreflight {
  const savedData = withSavedPlaces(data, world);
  const planned = planTrip(tripWorldOf(world), savedData, request, encounter);
  if (!planned.ok) return planned;
  const { trip } = planned;
  const trial = registry.applyCommands(
    world,
    [{ type: "travel", to: trip.to.id, mode: trip.route.mode }],
    { rng: { roll: () => 1 }, data: savedData, facts: { travel: tripFact(trip) } },
  );
  const failure = trial.results.find((result) => !result.result.ok)?.result;
  if (failure && !failure.ok) return { ok: false, reason: failure.reason };
  return { ok: true, trip, world: trial.world };
}
