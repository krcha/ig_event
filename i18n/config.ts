export const LOCALES = ["sr", "en", "ru", "de", "fr", "es", "it"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "sr";
export const LOCALE_HEADER = "x-eventzeka-locale";
export const LOCALE_PREFERENCE_COOKIE = "eventzeka_language";
export const LOCALE_SELECTION_PARAM = "set_language";

export const LOCALE_LANGUAGE_TAGS: Record<Locale, string> = {
  sr: "sr-Latn-RS",
  en: "en-RS",
  ru: "ru-RS",
  de: "de-DE",
  fr: "fr-FR",
  es: "es-ES",
  it: "it-IT",
};

export const LOCALE_NAMES: Record<Locale, string> = {
  sr: "Srpski",
  en: "English",
  ru: "Русский",
  de: "Deutsch",
  fr: "Français",
  es: "Español",
  it: "Italiano",
};

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && LOCALES.some((locale) => locale === value);
}

export function preferredLocale(saved: unknown, acceptLanguage: string | null): Locale {
  if (isLocale(saved)) return saved;

  let preferred = DEFAULT_LOCALE;
  let bestWeight = 0;
  for (const range of (acceptLanguage ?? "").split(",")) {
    const match = /^\s*([a-z]{1,8})(?:-[a-z0-9]{1,8})*(?:\s*;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?\s*$/iu.exec(range);
    const locale = match?.[1].toLowerCase();
    const weight = Number(match?.[2] ?? 1);
    if (isLocale(locale) && weight > bestWeight) {
      preferred = locale;
      bestWeight = weight;
    }
  }
  return preferred;
}

const localePrefix = new RegExp(`^/(${LOCALES.join("|")})(?=/|[?#]|$)`, "u");

export function getLocaleFromPath(pathname: string): Locale {
  const match = localePrefix.exec(pathname);
  return match && isLocale(match[1]) ? match[1] : DEFAULT_LOCALE;
}

export function stripLocalePrefix(pathname: string): string {
  const match = localePrefix.exec(pathname);
  if (!match) return pathname;
  const remainder = pathname.slice(match[0].length);
  return !remainder || /^[?#]/u.test(remainder) ? `/${remainder}` : remainder;
}

export function isPublicPagePath(pathname: string): boolean {
  return /^\/(?:$|discover\/?$|next(?:\/event\/[^/]+)?\/?$|map\/?$|saved\/?$|plan\/?$|you\/?$|privacy\/?$|install\/?$|calendar\/?$|events(?:\/[^/]+)?\/?$|venues(?:\/[^/]+)?\/?$|sign-in(?:\/.*)?$|sign-up(?:\/.*)?$)/u.test(pathname);
}

export function localizeHref(href: string, locale: Locale): string {
  if (!href.startsWith("/") || href.startsWith("//")) return href;
  const path = stripLocalePrefix(href);
  const boundary = path.search(/[?#]/u);
  const pathname = boundary === -1 ? path : path.slice(0, boundary);
  const suffix = boundary === -1 ? "" : path.slice(boundary);
  if (!isPublicPagePath(pathname)) return href;
  if (locale === DEFAULT_LOCALE) return `${pathname}${suffix}`;
  return `${pathname === "/" ? `/${locale}` : `/${locale}${pathname}`}${suffix}`;
}

export type LocaleRequestResolution = {
  kind: "next" | "rewrite" | "redirect" | "not_found";
  locale: Locale;
  pathname: string;
};

export function resolveLocaleRequestPath(pathname: string): LocaleRequestResolution {
  const prefix = localePrefix.exec(pathname);
  if (!prefix) {
    return { kind: "next", locale: DEFAULT_LOCALE, pathname };
  }
  const locale = getLocaleFromPath(pathname);
  const unprefixed = stripLocalePrefix(pathname);
  if (!isPublicPagePath(unprefixed)) {
    return { kind: "not_found", locale, pathname: unprefixed };
  }
  return {
    kind: locale === DEFAULT_LOCALE ? "redirect" : "rewrite",
    locale,
    pathname: unprefixed,
  };
}
