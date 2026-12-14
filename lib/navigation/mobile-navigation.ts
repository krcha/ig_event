export function getMobileNavigationHref(href: string, date: string | null): string {
  const match = href.match(/^\/(en|ru)(?=\/|$)/);
  const prefix = match?.[0] ?? "";
  const path = prefix ? href.slice(prefix.length) || "/" : href;
  const localized = (next: string) => prefix ? `${prefix}${next === "/" ? "" : next}` : next;
  if (path === "/map") return localized("/map");
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return href;
  if (path === "/") return `${localized("/")}?month=${date.slice(0, 7)}&day=${date}`;
  if (["/discover", "/saved"].includes(path)) return `${localized(path)}?date=${date}`;
  return href;
}

export function canPrefetchMobileNavigation(href: string): boolean {
  const path = href.split("?")[0].replace(/^\/(en|ru)(?=\/|$)/, "") || "/";
  return ["/", "/discover", "/map", "/next"].includes(path);
}
