import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import nextConfig from "../next.config.mjs";
import ts from "typescript";
import "./qa-mobile-navigation.mjs";
import "./qa-navigation-feedback.mjs";

const toolbarPath = "components/navigation/app-toolbar.tsx";
const source = readFileSync(toolbarPath, "utf8");
const brandSource = readFileSync("components/brand/event-zeka-brand.tsx", "utf8");
const layoutSource = readFileSync("app/layout.tsx", "utf8");
const navigationFeedbackSource = readFileSync(
  "components/navigation/navigation-feedback.tsx",
  "utf8",
);
const globalsSource = readFileSync("app/globals.css", "utf8");
const profileAvatarSource = readFileSync(
  "components/navigation/profile-avatar-link.tsx",
  "utf8",
);
const redirects = await nextConfig.redirects();
const accountMessageModule = { exports: {} };
new Function("exports", ts.transpileModule(
  readFileSync("lib/i18n/account-messages.ts", "utf8"),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText)(accountMessageModule.exports);
const { accountText } = accountMessageModule.exports;

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const mobileTopbarStart = source.indexOf('<div className={cn("mobile-topbar",');
assert.notEqual(mobileTopbarStart, -1, "App toolbar should render a mobile top header.");
assert.match(
  globalsSource,
  /\.mobile-topbar-scrolling\s*\{\s*position:\s*relative;/,
  "The Events and Discover mobile header must scroll away while the bottom navigation stays fixed.",
);

const desktopHeaderStart = source.indexOf("<header", mobileTopbarStart);
assert.notEqual(
  desktopHeaderStart,
  -1,
  "Mobile top header source should be separable from the desktop header.",
);

const mobileTopbarSource = source.slice(mobileTopbarStart, desktopHeaderStart);

const mobileNavStart = source.indexOf('<nav className="mobile-nav-shell"', desktopHeaderStart);
assert.notEqual(
  mobileNavStart,
  -1,
  "Desktop header source should be separable from the mobile bottom navigation.",
);

assert.doesNotMatch(source, /CitySwitcher|useProgrammeCities|AppearanceChoice/);
assert.doesNotMatch(readFileSync("app/layout.tsx", "utf8"), /getProgrammeCities|ProgrammeToolbar/);
const desktopHeaderSource = source.slice(desktopHeaderStart, mobileNavStart);

assert.ok(
  mobileTopbarSource.includes("<EventZekaBrand compact />") &&
    brandSource.includes("Event Zeka") &&
    brandSource.includes("EventZekaMark"),
  "Mobile top header should render the Event Zeka name and rabbit mark.",
);
assert.ok(
  desktopHeaderSource.includes("<EventZekaBrand showTagline />") &&
    brandSource.includes("Belgrade, happening now"),
  "Desktop header should render the Event Zeka lockup and tagline.",
);
assert.equal(
  [...source.matchAll(/aria-label=\{accountText\(locale, "nav\.homeA11y"\)\}/g)].length,
  2,
  "Mobile and desktop brand links should have an accessible Event Zeka home label.",
);

assert.ok(
  mobileTopbarSource.includes("<ProfileAvatarLink />"),
  "Mobile top header should include the shared profile avatar.",
);

assert.ok(
  profileAvatarSource.includes('aria-label={accountText(locale, "nav.profile")}'),
  "Mobile top header should include a profile avatar link.",
);

assert.ok(
  profileAvatarSource.includes('href={localizeHref("/you", locale)}'),
  "Shared profile avatar should link to /you.",
);

assert.ok(
  profileAvatarSource.includes('title={accountText(locale, "nav.profile")}'),
  "Shared profile avatar should expose a title for desktop hover context.",
);

assert.ok(
  profileAvatarSource.includes("CircleUserRound"),
  "Shared profile avatar should render the profile icon.",
);

assert.ok(
  profileAvatarSource.includes('aria-current={isActive ? "page" : undefined}'),
  "Shared profile avatar should expose active page semantics when requested.",
);

assert.ok(
  desktopHeaderSource.includes('<ProfileAvatarLink isActive={pathname === "/you"} variant="desktop" />'),
  "Desktop header should include a profile avatar link to the You page.",
);

assert.equal(
  /\bcurrentSectionLabel\b/.test(source),
  false,
  "App toolbar should not derive or render a current-section label in the top header.",
);

assert.equal(
  mobileTopbarSource.includes("app-chip"),
  false,
  "Mobile top header should not render the old right-side current-tab chip.",
);

for (const label of ["Events", "Discover", "Map", "Saved", "You"]) {
  assert.equal(
    new RegExp(`>\\s*${escapeRegExp(label)}\\s*<`).test(mobileTopbarSource),
    false,
    `Mobile top header should not repeat the ${label} bottom-nav label.`,
  );
}

assert.equal(
  /\b(pathname|isActivePath|desktopToolbarItems|mobileToolbarItems)\b/.test(mobileTopbarSource),
  false,
  "Mobile top header markup should be path/tab-independent so it stays identical on Events, Map, Saved, and You.",
);

const publicItemsStart = source.indexOf("const PUBLIC_TOOLBAR_ITEMS");
assert.notEqual(publicItemsStart, -1, "App toolbar should keep explicit public toolbar items.");

const adminItemsStart = source.indexOf("const ADMIN_TOOLBAR_ITEMS", publicItemsStart);
assert.notEqual(
  adminItemsStart,
  -1,
  "Public toolbar item source should be separable from admin toolbar items.",
);

const publicItemsSource = source.slice(publicItemsStart, adminItemsStart);

assert.deepEqual(
  [...publicItemsSource.matchAll(/\blabel:\s*"([^"]+)"/g)].map(([, label]) => label),
  ["Events", "Discover", "Next", "Map", "Saved"],
  "Internal navigation retains Events, Discover, central compass, Map and Saved before localized presentation.",
);

for (const { href, label } of [
  { href: "/", label: "Events" },
  { href: "/discover", label: "Discover" },
  { href: "/next", label: "Next" },
  { href: "/map", label: "Map" },
  { href: "/saved", label: "Saved" },
]) {
  assert.match(
    publicItemsSource,
    new RegExp(`href:\\s*"${escapeRegExp(href)}"[\\s\\S]*?label:\\s*"${escapeRegExp(label)}"`),
    `Public toolbar should keep ${label} mapped to ${href}.`,
  );
}

assert.equal(
  /href:\s*"\/venues"/.test(publicItemsSource),
  false,
  "Primary navigation should use /map and retain /venues only as a compatibility redirect.",
);
assert.deepEqual(
  redirects.find(({ source }) => source === "/venues"),
  {
    source: "/venues",
    destination: "/map?view=calendar",
    permanent: true,
  },
  "The exact legacy /venues route should redirect permanently without swallowing venue directory/detail routes.",
);
assert.equal(
  redirects.some(({ source }) => source === "/map" || source.startsWith("/venues/")),
  false,
  "The map must render directly and /venues/* must retain its own routes.",
);
assert.match(
  publicItemsSource,
  /href:\s*"\/map"[\s\S]*?activePrefixes:\s*\["\/venues"\]/,
  "Venue directory and detail pages should retain the active Map navigation tab.",
);
assert.ok(
  source.includes('aria-label={accountText(locale, "nav.global")}') &&
    source.includes('aria-label={accountText(locale, "nav.mobile")}'),
  "Desktop and mobile primary navigation should retain accessible names.",
);
assert.match(source, /const pathname = stripLocalePrefix\(visiblePathname\)/u,
  "Active tabs must compare canonical route kinds in all supported locale URLs.");
assert.equal([...source.matchAll(/<LanguageSwitcher \/>/gu)].length, 2,
  "Both headers must offer language selection.");
assert.ok(mobileTopbarSource.includes("<InstagramFollowLink compact />") &&
  desktopHeaderSource.includes("<InstagramFollowLink />"),
  "Language selection must retain the existing Instagram Follow link in both headers.");
assert.ok(source.includes("href={SITE_INSTAGRAM_URL}") && source.includes('target="_blank"') &&
  source.includes('rel="noopener noreferrer"') && source.includes('<span>{accountText(locale, "nav.follow")}</span>'),
  "Instagram remains an explicit Follow action to the unchanged official profile.");
for (const locale of ["sr", "en", "ru", "de", "fr", "es", "it"]) {
  for (const key of ["nav.events", "nav.discover", "nav.next", "nav.map", "nav.saved", "nav.profile", "nav.homeA11y", "nav.global", "nav.mobile", "nav.instagramA11y"]) {
    assert.ok(accountText(locale, key).trim(), `${locale} navigation must translate ${key}.`);
  }
}
assert.equal(accountText("en", "nav.profile"), "Your profile");
assert.equal(accountText("sr", "nav.profile"), "Tvoj profil");
assert.equal(accountText("ru", "nav.profile"), "Ваш профиль");
assert.ok(
  source.includes('aria-current={active ? "page" : undefined}'),
  "Primary navigation links should expose the active destination with aria-current.",
);
assert.equal(
  [...source.matchAll(/data-global-navigation="document"/g)].length,
  1,
  "Desktop navigation retains its existing document-navigation behavior.",
);
assert.ok(source.includes('data-global-navigation="client"') && source.includes("router.push(href)") && source.includes("prefetch={false}"),
  "Mobile tabs must use managed navigation without eagerly prefetching every destination.");
assert.ok(source.includes("setPendingHref(href)") && source.includes('data-navigation-pending={pending ? "true" : undefined}') && source.includes("motion-safe:animate-spin"),
  "A mobile tap immediately selects the destination and exposes pending feedback.");
assert.ok(source.includes("canPrefetchMobileNavigation(href)") && source.includes("onPointerLeave={cancelIntent}") && source.includes("}, 350)"),
  "Public prefetch must be based on sustained intent, not all mounted tabs.");
assert.ok(
  source.includes('className="flex w-full items-center gap-1"') &&
    source.includes('"mobile-compass-tab" : "min-w-0 flex-1"') &&
    source.includes('"mobile-compass-label" : "max-w-full truncate"'),
  "Mobile primary navigation retains flexible tabs and gives the compass a complete translated label.",
);
assert.match(source, /data-compass-tab=\{item.href === "\/next" \? "true" : undefined\}/u,
  "Only the compass tab receives the raised affordance.");
assert.match(globalsSource, /\[data-compass-tab="true"\] > span:first-child\s*\{[\s\S]*?width: 48px;[\s\S]*?height: 48px;/u,
  "The compass uses the requested raised 48px diameter inside its flexible tap target.");
assert.match(globalsSource, /\.mobile-compass-label\s*\{[^}]*overflow:visible;[^}]*white-space:nowrap;/u,
  "The central translated label must remain complete rather than ellipsized.");

assert.ok(
  layoutSource.includes("<Suspense fallback={null}>") && layoutSource.includes("<NavigationFeedback />"),
  "Root layout should mount global navigation feedback inside Suspense so taps acknowledge immediately without CSR bailout build errors.",
);
assert.ok(
  navigationFeedbackSource.includes("window.addEventListener(\"pointerdown\""),
  "Navigation feedback should start on pointerdown for immediate mobile tap response.",
);
assert.ok(
  navigationFeedbackSource.includes('data-navigation-feedback="true"'),
  "Navigation feedback should expose a stable DOM marker for smoke tests.",
);
assert.ok(
  navigationFeedbackSource.includes("usePathname()") && navigationFeedbackSource.includes("useSearchParams()"),
  "Navigation feedback should clear pending state when App Router URL state changes.",
);
assert.ok(
  navigationFeedbackSource.includes("shouldUseDocumentNavigation") &&
    navigationFeedbackSource.includes("window.location.assign(href)") &&
    navigationFeedbackSource.includes("event.stopImmediatePropagation()"),
  "Same-page calendar query links should bypass App Router soft navigation and start a document navigation immediately.",
);
assert.ok(
  globalsSource.includes("touch-action: manipulation;"),
  "Interactive controls should use touch-action: manipulation for responsive mobile taps.",
);
assert.ok(
  globalsSource.includes("@keyframes navigation-feedback"),
  "Global CSS should keep the navigation feedback progress animation.",
);

console.log("QA passed: app toolbar top header is brand-only and tab-independent, with tap feedback.");
