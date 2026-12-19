import { getLocaleFromPath, localizeHref, stripLocalePrefix } from "../../i18n/config.ts";

export function getMobileNavigationHref(href: string, date: string | null): string {
  const path = stripLocalePrefix(href);
  const localized = (next: string) => localizeHref(next, getLocaleFromPath(href));
  if (path === "/map") return localized("/map");
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return href;
  if (path === "/") return `${localized("/")}?month=${date.slice(0, 7)}&day=${date}`;
  if (["/discover", "/saved"].includes(path)) return `${localized(path)}?date=${date}`;
  return href;
}

export function canPrefetchMobileNavigation(href: string): boolean {
  const path = stripLocalePrefix(href.split("?")[0]);
  return ["/", "/discover", "/map", "/next"].includes(path);
}
