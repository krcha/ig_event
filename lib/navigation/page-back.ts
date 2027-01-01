import { getLocaleFromPath, isPublicPagePath, stripLocalePrefix } from "../../i18n/config.ts";

type PageNavigation = {
  currentEntry: { index: number } | null;
  entries(): { url: string | null }[];
};

function browserNavigation() {
  return (window as Window & { navigation?: PageNavigation }).navigation;
}

function isAppPage(from: URL, to: URL) {
  const path = stripLocalePrefix(from.pathname);
  return from.origin === to.origin && getLocaleFromPath(from.pathname) === getLocaleFromPath(to.pathname)
    && isPublicPagePath(path) && !/^\/sign-(in|up)(\/|$)/.test(path)
    && (from.pathname !== to.pathname || from.search !== to.search);
}

// Older WebViews cannot inspect the preceding history entry. Mark a
// completed in-app link transition on its own entry, never on a direct load.
export function pendingPageBack(href: string) {
  if (browserNavigation()) return;
  const target = new URL(href);
  if (!/^\/(?:venues\/|events\/|next\/event\/|privacy$|install$|you$)/.test(stripLocalePrefix(target.pathname))) return;
  if (isAppPage(new URL(window.location.href), target)) return target.pathname + target.search;
}

export function markPageBack(target: string | undefined) {
  if (!target || target !== window.location.pathname + window.location.search) return;
  window.history.replaceState({ ...window.history.state, eventZekaBack: target }, "");
}

export function canGoBackInApp() {
  const navigation = browserNavigation();
  if (!navigation) {
    return window.history.length > 1 &&
      window.history.state?.eventZekaBack === window.location.pathname + window.location.search;
  }
  const index = navigation.currentEntry?.index ?? 0;
  const previous = index > 0 ? navigation.entries()[index - 1]?.url : null;
  return !!previous && isAppPage(new URL(previous), new URL(window.location.href));
}
