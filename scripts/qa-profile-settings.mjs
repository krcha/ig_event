// Run through qa:profiles so the settings contract ships with the privacy checks.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import * as React from "react";
import * as jsx from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import * as icons from "lucide-react";
import ts from "typescript";
import * as config from "../i18n/config.ts";
import * as appearance from "../lib/appearance.ts";
import * as account from "../lib/i18n/account-messages.ts";
import * as city from "../lib/events/event-city.ts";
import { privacyTitle } from "../lib/i18n/privacy-title.ts";
import * as people from "../lib/user-library/people.ts";
import * as planner from "../lib/user-library/plan-copy.ts";
import { profileCopy } from "../components/auth/profile-copy.ts";
import { loadPublicTextFixture } from "./qa-support/public-text-fixture.mjs";

let language;
const useLocale = () => language;
const imports = {
  react: React,
  "react/jsx-runtime": jsx,
  "lucide-react": icons,
  "next/link": { default: ({ href, children }) => jsx.jsx("a", { href, children }) },
  "@/i18n/config": config,
  "@/i18n/client": { useLocale },
  "@/components/i18n/public-text": loadPublicTextFixture({ react: React, jsx: jsx.jsx, getLocale: useLocale }),
  "@/components/navigation/page-back-link": { PageBackLink: () => null },
  "@/components/providers/taste-provider": { TasteReset: () => null },
  "@/lib/appearance": appearance,
  "@/lib/i18n/privacy-title": { privacyTitle },
  "@/lib/events/event-city": city,
  "@/components/providers/city-provider": { useCityPreference: () => ({ city: "belgrade" }) },
  "@/components/navigation/use-programme-cities": { useProgrammeCities: () => ["belgrade", "novi-sad"] },
  "@/lib/i18n/account-messages": account,
  "@/lib/user-library/people": people,
  "@/lib/user-library/plan-copy": planner,
  "./profile-copy": { profileCopy },
  "./profile-library": {},
};
function load(name) {
  const source = readFileSync("components/" + name + ".tsx", "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const component = {};
  runInNewContext(compiled, { exports: component, require(path) {
    if (path.endsWith(".module.css")) return { default: {} };
    assert.ok(path in imports, "Unknown settings import " + path);
    return imports[path];
  } });
  return component;
}
imports["@/components/navigation/city-switcher"] = load("navigation/city-switcher");
imports["@/components/theme/appearance-choice"] = load("theme/appearance-choice");
imports["./profile-people"] = load("auth/profile-people");
const { ProfileBar, ProfileSettings } = load("auth/profile-settings");
const render = props => renderToStaticMarkup(jsx.jsx(ProfileSettings, props));
const member = { owner: "owner", email: "fixture@example.test", profile: { listed: true, handle: "fixture", shareVenues: false, shareEvents: false } };
for (language of config.LOCALES) {
  const t = profileCopy(language);
  const bar = renderToStaticMarkup(jsx.jsx(ProfileBar, {}));
  assert.ok(bar.includes(t("settings")) && !bar.includes("data-appearance-choice") && !bar.includes("data-city-preference"));
  const guest = render({});
  const accountSettings = render({ member });
  for (const html of [guest, accountSettings]) {
    assert.match(html, /<dialog [^>]*data-profile-settings/);
    assert.ok(html.includes(config.localizeHref("/install#install-guide-title", language)));
    assert.ok(html.includes(config.localizeHref("/privacy", language)));
    assert.equal(html.match(/data-city-preference/g)?.length, 1);
    assert.ok(html.includes(city.cities.belgrade[language]));
    const theme = html.match(/<select data-appearance-choice[^>]*>(.*?)<\/select>/g) ?? [];
    assert.equal(theme.length, 1);
    assert.deepEqual([...theme[0].matchAll(/<option value="([^"]+)"/g)].map(m => m[1]), appearance.THEME_MODES);
    assert.ok(html.includes("07:00–19:00"));
    assert.ok(html.includes(t("language")) && html.includes(config.LOCALE_NAMES[language]));
    const flags = { sr: "🇷🇸", en: "🇬🇧", ru: "🇷🇺", de: "🇩🇪", fr: "🇫🇷", es: "🇪🇸", it: "🇮🇹" };
    for (const code of config.LOCALES) assert.ok(html.includes(`>${flags[code]} ${config.LOCALE_NAMES[code]}</option>`));
  }
  assert.ok(!guest.includes(t("edit")) && !guest.includes(account.accountText(language, "profile.signOut")));
  assert.ok(accountSettings.includes(member.email) && accountSettings.includes(t("edit")));
  const editor = render({ member, edit: true });
  assert.ok(editor.includes(t("privacy")) && editor.includes('value="fixture"'));
  assert.equal(editor.match(/type="checkbox"/g)?.length, 3);
  assert.equal(editor.match(/checked=""/g)?.length, 1, "Only profile discovery enabled");
  const hidden = render({ member: { ...member, profile: { ...member.profile, listed: false } }, edit: true });
  assert.equal(hidden.match(/type="checkbox"/g)?.length, 1, "Private profiles cannot share lists");
}
console.log("Profile settings QA passed in all languages for guests, members, theme selection and private profiles.");
