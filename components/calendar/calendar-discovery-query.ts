const queryKeys = ["category", "genre", "format", "hide", "city", "session", "following"] as const;
type DiscoveryQueryKey = (typeof queryKeys)[number];

export function copyCalendarDiscoveryFilters(target: URLSearchParams, source: Pick<URLSearchParams, "get">) {
  target.delete("time");
  for (const key of queryKeys) {
    const value = source.get(key);
    if (key === "session" && !target.get("day")?.endsWith("-12-31")) {
      target.delete(key);
      continue;
    }
    if (value) target.set(key, value);
    else target.delete(key);
  }
}

export function replaceCalendarDiscoveryFilters(values: Partial<Record<DiscoveryQueryKey, string | null>>) {
  const url = new URL(window.location.href);
  url.searchParams.delete("time");
  for (const [key, value] of Object.entries(values)) {
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
  }
  if (url.href !== window.location.href) window.history.replaceState(null, "", url);
}
