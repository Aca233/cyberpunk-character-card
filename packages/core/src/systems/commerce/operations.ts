import { merchantAt } from "../world";
import { tradeEvidence } from "./quotes";

/** 经营变化只核对实际来源引文；是否允许停业/换班仍由经营资产的所有者裁决。 */
export function merchantOperationEvidence(
  facts: Readonly<Record<string, unknown>>,
  evidence: string,
  event?: { readonly title: string; readonly body: string },
): boolean {
  return tradeEvidence(
    event ? { tradeNarrative: `${event.title}\n${event.body}` } : facts,
    evidence,
  );
}

/** 未登记人物或位置不等于离场；已登记死亡或在其他地点的人员不在岗。 */
export function merchantProvider<
  T extends { readonly alive: boolean; readonly location?: string | null | undefined },
>(
  venue: { readonly id: string; readonly location: string },
  roster: Readonly<Record<string, T>>,
  ids: readonly string[],
  data: Readonly<Record<string, unknown>>,
): { readonly id: string; readonly person: T | undefined } | undefined {
  for (const id of ids) {
    const person = roster[id];
    if (
      !person ||
      (person.alive &&
        (person.location == null || merchantAt(data, venue.id, venue.location, person.location)))
    )
      return { id, person };
  }
  return undefined;
}
