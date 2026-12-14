import type { Rng } from "../../kernel/ports";
import type { WorldState } from "../../kernel/world";
import { type PlannedTrip, planTrip, type TravelRequest, tripWorldOf } from "../../systems/travel";
import { withSavedPlaces } from "../../systems/world";

export type TravelPreflight =
  | { readonly ok: true; readonly trip: PlannedTrip }
  | { readonly ok: false; readonly reason: string };

/** 向正文提供选定路线，抵达、用时和实际支付由定稿给出。 */
export function preflightTravel(
  world: WorldState,
  data: Readonly<Record<string, unknown>>,
  request: TravelRequest,
  encounter: { readonly rng: Rng; readonly factor: number },
): TravelPreflight {
  const savedData = withSavedPlaces(data, world);
  return planTrip(tripWorldOf(world), savedData, request, encounter);
}
