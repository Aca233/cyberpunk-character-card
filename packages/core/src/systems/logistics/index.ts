import { merchantSites } from "../world";

/** 仅合并经营索引已核对的同一入口；不按名称、距离或城区推断。 */
export function routeLocations(
  data: Readonly<Record<string, unknown>>,
  location: string,
): string[] {
  return [
    ...new Set([
      location,
      ...[...merchantSites(data).values()]
        .filter((site) => site.locations.includes(location))
        .flatMap((site) => site.locations),
    ]),
  ];
}

export * from "./schema";

export { advanceSupplyTransport } from "./transport";
