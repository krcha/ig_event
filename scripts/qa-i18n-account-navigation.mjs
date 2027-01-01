import assert from "node:assert/strict";
import { publicText } from "../lib/i18n/public-messages.ts";
import { SITE_COPY } from "../lib/i18n/seo.ts";
import { privacyTitle } from "../lib/i18n/privacy-title.ts";
import * as eventCity from "../lib/events/event-city.ts";

import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { LOCALES, LOCALE_NAMES, isPublicPagePath, localizeHref, stripLocalePrefix, LOCALE_LANGUAGE_TAGS, LOCALE_SELECTION_PARAM } from "../i18n/config.ts";
import { accountMessages, accountText } from "../lib/i18n/account-messages.ts";
import { getSafeRedirectPath } from "../lib/auth/safe-redirect.ts";
import { getEmailSignInError, getEmailSignInStep } from "../lib/auth/email-sign-in.ts";
import { getMobileNavigationHref, canPrefetchMobileNavigation } from "../lib/navigation/mobile-navigation.ts";

for (const [key, translations] of Object.entries(accountMessages)) {
  assert.deepEqual(Object.keys(translations).sort(), [...LOCALES].sort(), key);
  const placeholders = Object.values(translations).map(text => {
    assert.ok(text.trim(), `Empty account translation: ${key}`);
    return [...text.matchAll(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/gu)].map(match => match[1]).sort();
  });
  for (const values of placeholders) assert.deepEqual(values, placeholders[0], key);
}
assert.equal(accountText("ru", "auth.codeSent", { email: "example@example.com" }), "Введите код, отправленный на example@example.com.");

for (const value of [null, "https://outside.invalid", "//outside.invalid", "/\\outside.invalid", "/sign-in", "/sign-up/code", "/sso-callback", "/en/sign-in", "/ru/sign-up?redirect_url=%2F", "/en/sso-callback/code", "/%65n/sign-in", "/en/%2e%2e/sign-in", "/bad\npath"]) {
  assert.equal(getSafeRedirectPath(value, "en"), null, String(value));
}
for (const locale of LOCALES) {
  const prefix = locale === "sr" ? "" : `/${locale}`;
  assert.equal(getSafeRedirectPath("/saved?date=2026-11-07#saved", locale), `${prefix}/saved?date=2026-11-07#saved`);
  assert.equal(getSafeRedirectPath("/events/event-id?day=2026-11-07", locale), `${prefix}/events/event-id?day=2026-11-07`);
  assert.equal(getSafeRedirectPath("/admin", locale), "/admin", "Operational paths remain unlocalized.");
  assert.equal(getMobileNavigationHref(`${prefix}/discover`, "2026-11-07"), `${prefix}/discover?date=2026-11-07`);
  assert.equal(getMobileNavigationHref(`${prefix}/map`, "2026-11-07"), `${prefix}/map`, "Map keeps its independent default date.");
  assert.equal(getMobileNavigationHref(prefix || "/", "2026-11-07"), `${prefix || "/"}?month=2026-11&day=2026-11-07`);
  for (const route of ["/", "/discover", "/map"]) assert.equal(canPrefetchMobileNavigation(localizeHref(route, locale)), true);
  for (const route of ["/saved", "/you", "/admin"]) assert.equal(canPrefetchMobileNavigation(localizeHref(route, locale)), false);
  assert.equal(getEmailSignInError({ errors: [{ code: "unknown", longMessage: "Provider internals" }] }, "Safe fallback", locale), "Safe fallback");
}
assert.match(getEmailSignInError({ errors: [{ code: "form_code_incorrect", message: "Wrong" }] }, "fallback", "ru"), /Неверный код/u);
assert.match(getEmailSignInError({ errors: [{ code: "form_password_incorrect" }] }, "fallback", "sr"), /nisu ispravni/u);

assert.equal(eventCity.preferredCity(undefined, undefined), "belgrade");
assert.equal(eventCity.preferredCity("nis", "belgrade"), "nis");
assert.equal(eventCity.preferredCity(null, "novi-sad"), "novi-sad");
assert.equal(eventCity.preferredCity("__proto__", "constructor"), "belgrade");
assert.equal(eventCity.matchesCity("unknown", "belgrade"), false);
assert.equal(eventCity.matchesCity("unknown", "all"), true);

function loadComponent(path, imports) {
  const compiledModule = { exports: {} };
  const source = ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  runInNewContext(source, { exports: compiledModule.exports, require(name) {
    if (name in imports) return imports[name];
    throw new Error(`Unexpected localized component dependency: ${name}`);
  }, URL, window: { location: { href: "https://eventzeka.com/you" } }, URLSearchParams, Map, Date, Set, requestAnimationFrame() {} });
  return compiledModule.exports;
}
const jsx = (type, props) => ({ type, props });
const hooks = { useEffect() {}, useLayoutEffect() {}, useCallback(callback) { return callback; }, useMemo(callback) { return callback(); }, useRef(value) { return { current: value }; }, useState(value) { return [value, () => {}]; }, useTransition() { return [false, callback => callback()]; } };
function resolve(node) {
  if (Array.isArray(node)) return node.flatMap(resolve);
  if (!node || typeof node !== "object") return [node];
  if (typeof node.type === "function") return resolve(node.type(node.props));
  return [{ ...node, children: resolve(node.props?.children) }];
}
function flatten(nodes) { return nodes.flatMap(node => node && typeof node === "object" ? [node, ...flatten(node.children ?? [])] : []); }
function text(node) { return (node?.children ?? []).map(child => typeof child === "object" ? text(child) : child ?? "").join(""); }

for (const locale of LOCALES) {
  const prefix = locale === "sr" ? "" : `/${locale}`;
  const icon = props => jsx("svg", props);
  const icons = Object.fromEntries(["Bookmark", "CalendarDays", "Instagram", "Loader2", "MapPin", "ShieldCheck", "Sparkles", "Telescope", "Warehouse"].map(name => [name, icon]));
  let toolbarPath = `${prefix}/discover`;
  let toolbarParams = new URLSearchParams("date=2026-11-07");
  let outingDate = "2026-12-31";
  const toolbarModule = loadComponent("components/navigation/app-toolbar.tsx", {
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "fragment" },
    "react": hooks,
    "next/link": { default: "a" },
    "next/navigation": { usePathname: () => toolbarPath, useRouter: () => ({ push() {}, prefetch() {} }), useSearchParams: () => toolbarParams },
    "lucide-react": icons,
    "@/components/brand/event-zeka-brand": { EventZekaBrand: "brand" },
    "@/components/navigation/profile-avatar-link": { ProfileAvatarLink: "profile" },
    "@/components/navigation/language-switcher": { LanguageSwitcher: "language-switcher" },
    "@/components/navigation/use-programme-cities": { useProgrammeCities: () => ["belgrade", "novi-sad"] },
    "@/components/navigation/city-switcher": { CitySwitcher: "city-switcher" },
    "@/components/providers/city-provider": { useSelectedCity: () => toolbarParams.get("city") ?? "belgrade" },
    "@/lib/events/event-city": eventCity,
    "@/lib/events/nightlife-date": { getNightlifeDefaultDateKey: () => outingDate },
    "@/components/providers/user-library-provider": { useUserLibrary: () => ({ upcomingSavedEventCount: 0 }) },
    "@/lib/seo/site": { SITE_INSTAGRAM_URL: "https://www.instagram.com/eventzeka/" },
    "@/lib/navigation/mobile-navigation": { getMobileNavigationHref, canPrefetchMobileNavigation },
    "@/lib/utils": { cn: (...values) => values.filter(Boolean).join(" ") },
    "@/i18n/client": { useLocale: () => locale },
    "@/i18n/config": { isPublicPagePath, localizeHref, stripLocalePrefix },
    "@/lib/i18n/account-messages": { accountText },
  });
  const tree = flatten(resolve(toolbarModule.AppToolbar({})));
  const follows = tree.filter(node => node.type === "a" && node.props.href === "https://www.instagram.com/eventzeka/");
  assert.equal(follows.length, 2, "Both responsive headers retain their Instagram link.");
  for (const follow of follows) {
    assert.equal(text(follow), accountText(locale, "nav.follow"), "The Instagram Follow label stays visible beside the language picker.");
    assert.equal(follow.props.target, "_blank");
    assert.equal(follow.props.rel, "noopener noreferrer");
    assert.equal(follow.props["data-instagram-follow"], true);
    assert.ok(flatten(follow.children).some(node => node.type === "svg"), "Instagram icon stays present.");
  }
  assert.equal(tree.filter(node => node.type === "language-switcher").length, 2);
  assert.equal(tree.filter(node => node.type === "city-switcher").length, 0);
  assert.equal(tree.filter(node => node.type === "brand").length, 2);
  assert.ok(tree.some(node => node.type === "a" && node.props.href === `${prefix}/saved?date=2026-11-07`));

  const planner = { sr: "Planer", en: "Planner", ru: "Планер", de: "Planer", fr: "Planning", es: "Agenda", it: "Planner" }[locale];
  const plannerLinks = tree.filter(node => node.props?.["data-global-navigation"] && node.props.href.split("?")[0] === `${prefix}/saved`);
  assert.deepEqual(plannerLinks.map(text), [planner, planner], "Desktop and mobile must name the same planner.");
  assert.equal(publicText(locale, "Planner"), planner);
  assert.equal(SITE_COPY[locale].savedTitle, planner);
  assert.notEqual(publicText(locale, "Saved"), planner, "A saved bookmark is a status, not a tab name.");

  const outingViews = ["/", "/map", "/discover"];
  for (const from of outingViews) {
    toolbarPath = localizeHref(from, locale);
    toolbarParams = new URLSearchParams({ [from === "/" ? "day" : "date"]: "2026-11-07" });
    const dayLinks = flatten(resolve(toolbarModule.AppToolbar({}))).filter(node => node.props?.["data-global-navigation"]);
    for (const to of outingViews) {
      const hrefs = dayLinks.map(node => node.props.href).filter(href => href.split("?")[0] === localizeHref(to, locale));
      assert.deepEqual(hrefs, [localizeHref(to, locale), getMobileNavigationHref(localizeHref(to, locale), "2026-11-07")]);
    }
    for (const [open, city] of [["now", null], ["all", "nis"]]) {
      toolbarParams = new URLSearchParams({ open, session: "evening", q: "dj", venue: "old", sort: "distance" });
      if (city) toolbarParams.set("city", city);
      toolbarParams.set(from === "/" ? "day" : "date", "2026-12-31");
      for (outingDate of ["2026-12-31", "2027-01-01"]) {
        const links = flatten(resolve(toolbarModule.AppToolbar({ showAdminNavigation: true }))).filter(node => node.props?.["data-global-navigation"]);
        for (const to of outingViews.filter(view => view !== from)) {
          const views = links.filter(node => node.props.href.split("?")[0] === localizeHref(to, locale));
          assert.deepEqual(views.map(node => node.props["data-global-navigation"]), ["document", "client"]);
          const expected = { open };
          if (from !== "/discover" && to !== "/discover" && outingDate === "2026-12-31") expected.session = "evening";
          if (city) expected.city = city;
          for (const link of views) {
            assert.deepEqual(Object.fromEntries(new URL(link.props.href, "https://eventzeka.com").searchParams), expected);
          }
        }
        for (const link of links) {
          const target = stripLocalePrefix(link.props.href.split("?")[0]);
          if (target !== from && outingViews.includes(target)) continue;
          assert.doesNotMatch(link.props.href, /[?&](open|session)=/);
        }
      }
    }
  }

  const cityWrites = [];
  const picker = loadComponent("components/navigation/city-switcher.tsx", {
    "react/jsx-runtime": { jsx, jsxs: jsx }, react: hooks,
    "next/navigation": { usePathname: () => prefix + "/discover", useSearchParams: () => new URLSearchParams("date=2026-12-26&page=2&venue=old"), useRouter: () => ({ replace: href => cityWrites.push(href) }) },
    "lucide-react": { ChevronDown: icon, MapPin: icon },
    "@/lib/events/event-city": eventCity,
    "../auth/profile.module.css": { default: {} },
    "@/components/providers/city-provider": { useSelectedCity: () => "belgrade", useCityPreference: () => ({ city: "belgrade", save: value => cityWrites.push(value) }) },
    "@/i18n/client": { useLocale: () => locale },
    "@/i18n/config": { localizeHref, stripLocalePrefix },
  });
  const cityTree = flatten(resolve(picker.CitySwitcher({
    availableCities: ["belgrade", "novi-sad"],
  })));
  const citySelect = cityTree.find(node => node.type === "select");
  assert.equal(citySelect.props.value, "belgrade");
  assert.ok(cityTree.some(node => node.type === "span" && text(node) === eventCity.cities.belgrade[locale]));
  assert.equal(citySelect.props["data-city-preference"], true);
  assert.deepEqual(cityTree.filter(node => node.type === "option").map(node => node.props.value), ["belgrade", "novi-sad", "all"]);
  assert.ok(cityTree.some(node => node.props?.value === "novi-sad" && text(node) === eventCity.cities["novi-sad"][locale]));
  citySelect.props.onChange({ currentTarget: { value: "nis" } });
  assert.deepEqual(cityWrites, []);
  citySelect.props.onChange({ currentTarget: { value: "novi-sad" } });
  assert.deepEqual(cityWrites, ["novi-sad"]);

  const switcher = loadComponent("components/navigation/language-switcher.tsx", {
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "react": { ...hooks, useState(value) { return [value === false ? true : value === "" ? "#details" : value, () => {}]; } },
    "next/navigation": { usePathname: () => `${prefix}/events/exact-event`, useSearchParams: () => new URLSearchParams("day=2026-11-07&venue=id%3Aexact-venue") },
    "lucide-react": { Check: icon },
    "next/image": { default: "img" },
    "@/i18n/client": { useLocale: () => locale },
    "@/i18n/config": { localizeHref, LOCALE_SELECTION_PARAM, LOCALES, LOCALE_NAMES },
    "@/lib/i18n/account-messages": { accountText },
  });
  const switchTree = flatten(resolve(switcher.LanguageSwitcher()));
  const languageLinks = switchTree.filter(node => node.type === "a");
  assert.equal(languageLinks.length, LOCALES.length);
  const flags = { sr: "rs", en: "gb", ru: "ru", de: "de", fr: "fr", es: "es", it: "it" };
  const currentFlag = switchTree.find(node => node.props?.["data-language-flag"]);
  assert.equal(currentFlag?.props.src, `/flags/${flags[locale]}.svg`);
  assert.deepEqual(languageLinks.map(link => flatten(link.children).find(node => node.type === "img")?.props.src),
    LOCALES.map(language => `/flags/${flags[language]}.svg`));
  assert.deepEqual(languageLinks.map(node => text(node)), ["Srpski", "English", "Русский", "Deutsch", "Français", "Español", "Italiano"]);
  assert.deepEqual(languageLinks.map(node => node.props.href), LOCALES.map(language =>
    localizeHref(`/events/exact-event?day=2026-11-07&venue=id%3Aexact-venue&${LOCALE_SELECTION_PARAM}=${language}#details`, language),
  ));

  const authCard = loadComponent("components/auth/email-auth-card.tsx", {
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "react": hooks,
    "next/link": { default: "a" },
    "@clerk/nextjs": { useSignIn: () => ({ isLoaded: true }), useSignUp: () => ({ isLoaded: true }) },
    "@/i18n/client": { useLocale: () => locale },
    "@/i18n/config": { localizeHref, LOCALE_LANGUAGE_TAGS },
    "@/lib/i18n/account-messages": { accountText },
    "@/lib/i18n/privacy-title": { privacyTitle },
    "@/lib/auth/safe-redirect": { getSafeRedirectPath },
    "@/lib/auth/email-sign-in": { getEmailSignInError, getEmailSignInStep },
  });
  for (const mode of ["sign-in", "sign-up"]) {
    const authNodes = flatten(resolve(authCard.EmailAuthCard({ mode })));
    assert.ok(authNodes.some(node => node.type === "a" && node.props.href === prefix + "/privacy"));
    assert.ok(authNodes.some(node => node.type === "h1" && text(node) === accountText(locale, mode === "sign-in" ? "auth.signIn" : "auth.signUp")));
    assert.ok(authNodes.some(node => node.props?.lang === LOCALE_LANGUAGE_TAGS[locale]));
    assert.ok(authNodes.some(node => node.type === "a" && node.props.href === (prefix || "/")), "Auth back link preserves the current locale.");
    assert.ok(authNodes.some(node => node.type === "input" && node.props.name === "email" && node.props.type === "email"));
    assert.ok(authNodes.some(node => node.type === "input" && node.props.type === "password"));
  }

  const installIcons = Object.fromEntries(["ArrowLeft", "ArrowRight", "Bookmark", "Download", "EllipsisVertical", "Monitor", "Plus", "RefreshCw", "Search", "Share"].map(name => [name, icon]));
  const guide = loadComponent("components/install/install-guide.tsx", {
    "react/jsx-runtime": { jsx, jsxs: jsx }, "react": hooks,
    "next/link": { default: "a" }, "next/image": { default: "img" }, "lucide-react": installIcons,
    "@/i18n/client": { useLocale: () => locale },
    "@/i18n/config": { localizeHref, LOCALE_LANGUAGE_TAGS },
    "@/lib/i18n/account-messages": { accountText },
    "@/components/navigation/page-back-link": { PageBackLink: "back-link" },
    "@/lib/install/guide-landing": { startInstallGuideLanding() {} },
    "./install-guide.module.css": { default: {} },
  });
  const guideNodes = flatten(resolve(guide.InstallGuide()));
  assert.ok(guideNodes.some(node => node.type === "main" && node.props.lang === LOCALE_LANGUAGE_TAGS[locale]));
  assert.ok(guideNodes.some(node => node.type === "h2" && text(node) === accountText(locale, "install.instructions")));
  assert.ok(guideNodes.some(node => node.type === "button" && text(node) === accountText(locale, "install.computer")));
  assert.ok(guideNodes.some(node => node.type === "strong" && node.props.lang === "en" && text(node) === "Add to Home Screen"), "Illustrated browser menu labels remain exact, even in translated instructions.");
}

console.log(`Locale account/navigation QA passed: ${Object.keys(accountMessages).length} complete messages, safe auth returns, private prefetch isolation, all seven language links and preserved Instagram Follow in both headers.`);
