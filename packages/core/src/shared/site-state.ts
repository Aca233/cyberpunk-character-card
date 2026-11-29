/** 未定位现场保留自己的事实记录；不等于任一已知地点。 */
export const siteKey = (location: string | null): string => location ?? "unlocated";

export function siteAt<T>(
  sites: Readonly<Record<string, T>>,
  location: string | null,
  initial: () => T,
): T {
  return sites[siteKey(location)] ?? initial();
}

/** 跨地点回合默认写起点；明确指定新地点必须已登记或已有该领域现场记录。 */
export function resolveSiteLocation(input: {
  readonly requested: string | undefined;
  readonly current: string | null;
  readonly actionStart: unknown;
  readonly sites: Readonly<Record<string, unknown>>;
  readonly knownLocation: (location: string) => boolean;
}): { readonly location: string | null; readonly known: boolean } {
  const origin = input.actionStart;
  const fallback = typeof origin === "string" || origin === null ? origin : input.current;
  const location = input.requested ?? fallback;
  return {
    location,
    known:
      input.requested === undefined ||
      location === input.current ||
      location === fallback ||
      Boolean(input.sites[input.requested]) ||
      input.knownLocation(input.requested),
  };
}
