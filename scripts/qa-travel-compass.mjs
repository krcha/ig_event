import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { travelText } from "../lib/travel/copy.ts";
import { formatTravelDuration } from "../lib/travel/duration.ts";
import { bearingDegrees, estimateTravel, haversineMeters, isCoordinates, yandexDestinationHref } from "../lib/travel/location.ts";
import { matchesVibe, compassCandidates, compareCompassEvents, compareCompassMusic, eventEndedBeforeArrival, matchesCompassMode } from "../lib/travel/compass.ts";
import { sortDiscoverByDistance } from "../lib/discover/distance-sort.ts";
import * as compass from "../lib/travel/compass.ts";
import * as plans from "../lib/travel/compass-plan.ts";
import * as directions from "../lib/travel/google-directions.ts";
import * as location from "../lib/travel/location.ts";
import * as discoveryTaxonomy from "../lib/taxonomy/event-discovery.ts";
import * as outingRequest from "../lib/travel/outing-request.ts";
import * as travelCopy from "../lib/travel/copy.ts";
import * as opening from "../lib/venues/venue-open-now.ts";
import * as nightlife from "../lib/events/nightlife-date.ts";

const origin = { latitude: 44.8125, longitude: 20.4612 };
const point = { latitude: 44.8135, longitude: 20.4612 };
assert.equal(formatTravelDuration(60, "sr"), "60 min");
assert.equal(formatTravelDuration(61, "sr"), "1 sat i 1 minut");
assert.equal(formatTravelDuration(75, "sr"), "1 sat i 15 minuta");
assert.equal(formatTravelDuration(120, "sr"), "2 sata");
assert.equal(formatTravelDuration(121, "sr"), "2 sata i 1 minut");
assert.equal(formatTravelDuration(300, "sr"), "5 sati");
assert.equal(formatTravelDuration(1262, "sr"), "21 sat i 2 minuta");
assert.equal(formatTravelDuration(75, "en"), "1 hour and 15 minutes");
assert.equal(formatTravelDuration(120, "en"), "2 hours");
assert.equal(formatTravelDuration(61, "ru"), "1 час и 1 минута");
assert.equal(formatTravelDuration(75, "ru"), "1 час и 15 минут");
assert.equal(formatTravelDuration(120, "ru"), "2 часа");
assert.equal(formatTravelDuration(300, "ru"), "5 часов");
assert.equal(formatTravelDuration(59, "ru"), "59 мин");
assert.equal(formatTravelDuration(Infinity, "sr"), "—");
assert.equal(formatTravelDuration(-1, "en"), "—");
assert.equal(isCoordinates({ latitude: "44", longitude: 20 }), false);
assert.equal(isCoordinates({ latitude: 91, longitude: 20 }), false);
assert.equal(haversineMeters(origin, origin), 0);
assert.ok(Math.abs(haversineMeters(origin, point) - 111.195) < .1);
assert.equal(bearingDegrees(origin, point), 0);
assert.equal(estimateTravel(origin, point).walkMinutes, 2);
assert.equal(estimateTravel(origin, { latitude: 44.83, longitude: 20.49 }).walkMinutes > 10, true);
assert.equal(yandexDestinationHref({ latitude: NaN, longitude: 20 }), null);
const taxi = new URL(yandexDestinationHref(point));
assert.equal(taxi.protocol, "https:");
assert.equal(taxi.searchParams.get("end-lat"), String(point.latitude));
assert.equal(taxi.searchParams.get("end-lon"), String(point.longitude));
assert.equal(taxi.searchParams.has("start-lat"), false);
assert.equal(taxi.searchParams.has("start-lon"), false);
assert.equal([...taxi.searchParams.keys()].length, 3);
const deck = [{ _id: "unknown" }, { _id: "far", venueLatitude: 45, venueLongitude: 20 },
  { _id: "near", venueLatitude: point.latitude, venueLongitude: point.longitude },
  { _id: "tie", venueLatitude: point.latitude, venueLongitude: point.longitude }];
assert.deepEqual(sortDiscoverByDistance(deck, origin).map(event => event._id), ["near", "tie", "far", "unknown"]);

const now = Date.parse("2026-11-17T20:00:00Z");
const hours = { hoursSource: "manual", hoursTimezone: "Europe/Belgrade", hoursJson: JSON.stringify({ version: 1, timezone: "Europe/Belgrade", source: "manual", generatedAt: "2026-11-17T00:00:00Z", weekly: Array.from({ length: 7 }, (_, day) => ({ day, closed: false, windows: [{ day, start: "18:00", end: "04:00", spansNextDay: true }] })) }) };
const place = (id, genres, primaryCategory = "party", coords = point) => ({ id, name: id, ...coords, hours, event: { id, title: id, date: "2026-11-17", time: "20:00", taxonomy: { primaryCategory, categories: [primaryCategory], genres, formats: [] } } });
const source = place("source", ["house"]);
const techno = place("techno", ["techno"]);
const rock = place("rock", ["rock"]);
const unknown = place("unknown", []);
assert.equal(matchesVibe(source, techno, "same"), true);
assert.equal(matchesVibe(source, techno, "different"), false);
assert.equal(matchesVibe(source, rock, "different"), true);
assert.equal(matchesVibe(source, unknown, "same"), false);
assert.equal(matchesVibe(source, unknown, "different"), false);
assert.equal(matchesVibe(source, place("film", [], "culture"), "different"), true);
assert.equal(matchesVibe({ ...source, event: undefined }, rock, "different"), false);
assert.equal(eventEndedBeforeArrival({ ...source.event, time: "20:00–21:00" }, now), true);
assert.equal(eventEndedBeforeArrival({ ...source.event, time: "20:00–04:00" }, now), false);
assert.equal(eventEndedBeforeArrival({ ...source.event, time: "20:00–04:00" }, Date.parse("2026-11-18T03:00:00Z")), true);
const far = place("far", ["techno"], "party", { latitude: 44.82, longitude: 20.49 });
const closed = { ...techno, id: "closed", hours: undefined };
const expired = { ...techno, id: "expired", hours: { ...hours, hoursSource: "osm", hoursJson: hours.hoursJson.replace('"manual"', '"osm"'), hoursExpiresAt: now - 1 } };
assert.deepEqual(compassCandidates([expired], source, origin, "same", now)[0].afterArrival, { minutes: 418, until: "venueCloses" });
const google = { ...techno, hours: { ...hours, hoursSource: "google", hoursJson: hours.hoursJson.replace('"manual"', '"google"'), hoursExpiresAt: now - 1 } };
assert.deepEqual(compassCandidates([google], source, origin, "same", now)[0].afterArrival, { minutes: 418, until: "venueCloses" });
const trusted = { ...techno, hours: { ...hours, hoursExpiresAt: now - 1 } };
assert.deepEqual(compassCandidates([trusted], source, origin, "same", now)[0].afterArrival, { minutes: 418, until: "venueCloses" });
const saved = place("saved", ["house"], "party", { ...point, latitude: point.latitude + .0002 });
saved.event.time = "19:00-22:00";
const eventOnly = { ...hours, hoursJson: JSON.stringify({ ...JSON.parse(hours.hoursJson), weekly: [], eventOnly: true }) };
assert.equal(compassCandidates([{ ...saved, hours: eventOnly }], source, origin, "same", now).length, 1);
assert.equal(compassCandidates([{ ...techno, hours: eventOnly }], source, origin, "same", now).length, 0);
assert.equal(compassCandidates([{ ...saved, hours: eventOnly }], source, origin, "nearby", now + 58 * 60_000).length, 0);
assert.equal(opening.getOpenNowEventState({ ...saved.event, venueHours: eventOnly }, now), "active");
assert.equal(opening.getOpenNowEventState({ ...techno.event, venueHours: eventOnly }, now), "possible");
assert.equal(opening.getOpenNowEventState({ ...saved.event, venueHours: eventOnly }, now + 60 * 60_000), "inactive");
const preferences = compass.compassPreferences([saved], new Set(["saved"]), new Set(["rock"]));
for (const [input, price] of [
  ["Besplatan ulaz", 0], ["Free entry", 0], ["Вход свободный", 0], ["1.000,00 RSD", 1000],
  ["2,000 RSD", 2000], ["1 500 dinara po osobi", 1500], ["1000 / 1800 RSD", 1800],
  ["1.000 RSD; na ulazu 2.500 RSD", 2500], ["3.000 RSD early bird; regular 4.000 RSD", 4000],
  ["1.700 RSD — pretprodaja / 2.100 RSD — na ulazu", 2100], ["# RSD"], ["0+"],
  [undefined], ["Free screening; 900 RSD reservation deposit"], ["1000 + 300 RSD"], ["1000 RSD + fees"],
  ["od 1000 RSD"], ["Free before 10pm"], ["2,000"], ["20 EUR"], ["1000 RSD / 10 €"], ["1000 RSD; VIP TBA"],
]) assert.equal(plans.admissionCeilingRsd(input), price, String(input));
const priced = (id, ticketPrice, time = "20:00–23:00") => ({ ...source, id, event: { ...source.event, id, ticketPrice, time } });
const plan = { genre: "house", budget: 2000, maxMinutes: 2, mode: "foot" };
const planFor = (places, prefs = plan, routes) => plans.rankCompassPlan(
  compassCandidates(places, undefined, origin, "nearby", now, routes, preferences, prefs), prefs);
const candidates = [priced("flat", "2.000 RSD"), priced("free", "Slobodan ulaz"), priced("expensive", "1500-2500 RSD"),
  priced("started", "1500 RSD", "21:02–23:00"), priced("short", "1000 RSD", "20:00–21:03"),
  priced("ended", "800 RSD", "20:00–21:02"), priced("future", "500 RSD", "21:03–23:00"),
  priced("extra", "1500 RSD"), { ...techno, event: { ...techno.event, ticketPrice: "Free" } },
  { ...source, id: "no-programme", event: undefined }, closed, source];
const result = planFor(candidates);
assert.deepEqual(result.choices.map(row => row.id), ["flat", "free", "started", "extra"]);
assert.equal(result.choices[2].arrival, now + 120_000);
assert.deepEqual(result.choices[2].afterArrival, { minutes: 118, until: "programmeEnds" });
assert.equal(result.unknownPrices, 1);
assert.deepEqual(planFor(candidates, { ...plan, budget: 0 }).choices.map(row => row.id), ["free"]);
assert.equal(planFor(candidates, { ...plan, maxMinutes: 1 }).choices.length, 0);
assert.equal(planFor([candidates[0]], plan, new Map([["flat", { origin, mode: "foot", distance: 400, expiresAt: now + 1000 }]])).choices.length, 0);
assert.equal(planFor([far], { maxMinutes: 15, mode: "foot" }).choices.length, 0);
const taxiChoice = planFor([far], { maxMinutes: 30, mode: "car" }).choices[0];
assert.equal(taxiChoice.travelMinutes, estimateTravel(origin, far).driveMinutes + 5);
assert.equal(taxiChoice.arrival, now + taxiChoice.travelMinutes * 60_000);
assert.equal(planFor([far], { maxMinutes: 15, mode: "car" }).choices.length, 0);
assert.equal(planFor([far], { maxMinutes: 15, mode: "car" }, new Map([[far.id, {origin, distance: 3000, mode:"car", expiresAt:now+60000}]])).choices[0].travelMinutes,14);
const choices = (mode, prefs = preferences) => compassCandidates([techno, saved, rock], source, origin, mode, now, undefined, prefs);
assert.deepEqual(choices("same").map(row => row.id), ["saved", "techno"]);
assert.equal(choices("same")[0].preference, "savedProgramme");
assert.deepEqual(choices("same")[0].afterArrival, { minutes: 57, until: "programmeEnds" });
assert.equal(choices("different")[0].preference, "favoriteVenue");
assert.equal(choices("same", { ...preferences, savedEventIds: new Set() })[0].preference, "savedGenre");
assert.deepEqual(choices("nearby").map(row => row.id), ["techno", "rock", "saved"]);
assert.ok(choices("nearby").every(row => !row.preference));
assert.equal(compassCandidates([far, techno], source, origin, "same", now, undefined, { ...preferences, favoriteVenueIds: new Set(["far"]) })[0].id, "techno");
assert.deepEqual(compassCandidates([far, source, closed, rock, techno], source, origin, "same", now).map(x => x.id), ["techno", "far"]);
assert.deepEqual(compassCandidates([far, source, closed, rock, techno], source, origin, "different", now).map(x => x.id), ["rock"]);
assert.deepEqual(compassCandidates([techno], source, origin, "same", Date.parse("2026-11-18T08:00:00Z")), []);

const taxonomy = (primaryCategory, genres = [], formats = []) => ({ primaryCategory, categories: [primaryCategory], genres, formats });
const houseDj = taxonomy("party", ["house"], ["dj-set"]);
const houseLive = taxonomy("live", ["house"], ["concert"]);
assert.equal(compareCompassEvents(houseDj, houseDj).score, 100);
assert.ok(matchesCompassMode(compareCompassEvents(houseDj, houseLive).score, "same"));
assert.ok(compareCompassEvents(houseDj, houseLive).score < 100, "The same genre can be played in a different format.");
assert.ok(matchesCompassMode(compareCompassEvents(taxonomy("culture", [], ["screening"]), taxonomy("culture", [], ["screening"])).score, "same"));
assert.ok(matchesCompassMode(compareCompassEvents(taxonomy("culture", [], ["screening"]), taxonomy("food", [], ["tasting"])).score, "different"));
assert.ok(matchesCompassMode(compareCompassEvents(taxonomy("party", [], ["dj-set"]), taxonomy("live", [], ["concert"])).score, "different"));
assert.equal(compareCompassEvents(houseDj, taxonomy("party")), undefined);
assert.equal(compareCompassEvents(houseDj, taxonomy("other")), undefined);
assert.equal(compareCompassEvents(houseDj, taxonomy("live", ["folk"]), { candidateEstimated: true }), undefined);
assert.ok(compareCompassEvents(houseDj, houseDj, { candidateEstimated: true }).score < 100);
assert.ok(matchesCompassMode(compareCompassMusic(["house", "techno"], ["house", "techno", "ambient"]).score, "same"), "A small unclassified component can sit alongside a supported shared core.");
assert.equal(compareCompassMusic(["house", "techno"], ["house", "techno", "folk"]), undefined, "Explicit crossover does not become a strong recommendation in either direction.");

const locationSource = await readFile(new URL("../components/travel/user-location.tsx", import.meta.url), "utf8");
assert.doesNotMatch(locationSource, /sessionStorage|console\.|sendBeacon/);

function componentHooks() {
  const slots = [], effects = [];
  let cursor = 0;
  const same = (a, b) => a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
  const react = {
    createContext: value => ({ Provider: "provider", value }),
    useContext: context => context.value,
    useState(initial) { const index = cursor++; if (!(index in slots)) slots[index] = { value: typeof initial === "function" ? initial() : initial }; return [slots[index].value, value => { slots[index].value = typeof value === "function" ? value(slots[index].value) : value; }]; },
    useRef(initial) { const index = cursor++; return slots[index] ??= { current: initial }; },
    useMemo(callback, deps) { const index = cursor++; if (!same(slots[index]?.deps, deps)) slots[index] = { deps, value: callback() }; return slots[index].value; },
    useCallback(callback, deps) { return react.useMemo(() => callback, deps); },
    useEffect(callback, deps) { const index = cursor++, old = slots[index]; if (same(old?.deps, deps)) return; slots[index] = { deps, cleanup: old?.cleanup }; effects.push(() => { old?.cleanup?.(); slots[index].cleanup = callback(); }); },
  };
  return {
    react,
    render(component) {
      cursor = 0;
      const tree = component();
      effects.splice(0).forEach(callback => callback());
      return tree;
    },
    unmount: () => slots.forEach(slot => slot?.cleanup?.()),
  };
}

function locationHarness({ permission = "prompt", saved = null, deferred = false, permissionApi = true, hidden = false } = {}) {
  const hooks = componentHooks();
  const { react } = hooks;
  const documentListeners = new Map(), permissionListeners = new Map(), watches = new Map();
  const storage = new Map(saved ? [["eventzeka.location-permission.v1", saved]] : []), writes = [], calls = [], cleared = [];
  let watchId = 0, resolvePermission, timer;
  const permissionStatus = { state: permission, addEventListener: (name, callback) => permissionListeners.set(name, callback), removeEventListener: name => permissionListeners.delete(name) };
  const document = { hidden, addEventListener: (name, callback) => documentListeners.set(name, callback), removeEventListener: name => documentListeners.delete(name) };
  const navigator = {
    geolocation: {
      watchPosition(success, error, options) { const id = ++watchId; watches.set(id, { success, error }); calls.push({ id, options }); return id; },
      clearWatch(id) { cleared.push(id); watches.delete(id); },
    },
    ...(permissionApi ? { permissions: { query: () => deferred ? new Promise(resolve => { resolvePermission = resolve; }) : Promise.resolve(permissionStatus) } } : {}),
  };
  const compiled = { exports: {} };
  const output = ts.transpileModule(locationSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } }).outputText;
  const imports = { react, "react/jsx-runtime": { jsx: (type, props) => ({ type, props }) }, "@/i18n/client": { useLocale: () => "sr" }, "@/lib/travel/copy": { travelText }, "@/lib/travel/location": { isCoordinates } };
  runInNewContext(output, { exports: compiled.exports, require: name => { if (name in imports) return imports[name]; throw Error(name); }, navigator, document, window: { isSecureContext: true }, localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => { storage.set(key, value); writes.push([key, value]); } },
    Date: { now: () => now }, setTimeout: (callback, ms) => { timer = { callback, ms }; return 1; }, clearTimeout: () => { timer = null; } });
  const render = () => hooks.render(() => compiled.exports.UserLocationProvider({ children: null }).props.value);
  render();
  return {
    calls, cleared, storage, writes, state: render,
    settle: async () => { for (let turn = 0; turn < 4; turn++) await Promise.resolve(); },
    fix: (latitude = 44.81, timestamp = now) => watches.get(calls.at(-1).id)?.success({ coords: { latitude, longitude: 20.46, accuracy: 8 }, timestamp }),
    expiration: () => timer,
    deny: () => watches.get(calls.at(-1).id)?.error({ code: 1 }),
    visibility(value) { document.hidden = value; documentListeners.get("visibilitychange")?.(); },
    permission(value) { permissionStatus.state = value; permissionListeners.get("change")?.(); },
    resolvePermission: () => resolvePermission?.(permissionStatus),
    unmount: hooks.unmount,
    listenerCount: () => documentListeners.size + permissionListeners.size,
  };
}
{
  const h = locationHarness({ permission: "granted" }); await h.settle();
  h.fix(44.81, now - 60_000);
  assert.equal(h.state().position, null, "A cached GPS reading must not rank places.");
  h.fix(44.82, now - 500);
  h.fix(44.83, now - 999);
  assert.equal(h.state().position.latitude, 44.82, "A delayed older reading cannot displace a fresher fix.");
  assert.equal(h.expiration().ms, 59_500);
  h.expiration().callback();
  assert.equal(h.calls.length, 2);
  assert.equal(h.state().position, null);
  h.fix(); h.unmount();
  assert.equal(h.expiration(), null);
}
{
  const h = locationHarness(); await h.settle();
  assert.equal(h.calls.length, 1, "The first visit requests GPS automatically.");
  assert.equal(h.calls[0].options.maximumAge, 0, "Restoring permission must never restore an old coordinate fix.");
  h.fix(); assert.equal(h.state().position.latitude, 44.81);
  assert.equal(h.storage.get("eventzeka.location-permission.v1"), "granted");
  h.visibility(true); assert.equal(h.state().position, null); assert.equal(h.cleared.length, 1);
  h.visibility(false); assert.equal(h.calls.length, 2); assert.equal(h.state().status, "loading");
  h.fix(44.82); assert.equal(h.state().position.latitude, 44.82);
  h.permission("denied"); assert.equal(h.state().position, null); assert.equal(h.state().status, "error");
  h.visibility(true); h.visibility(false); assert.equal(h.calls.length, 2, "Denied permissions must not repeatedly prompt on resume.");
  assert.ok(h.writes.every(([key, value]) => key === "eventzeka.location-permission.v1" && ["granted", "denied"].includes(value)), "Storage must contain permission only, never GPS coordinates.");
  h.unmount(); assert.equal(h.listenerCount(), 0);
}
for (const permissionApi of [true, false]) {
  const h = locationHarness({ saved: "denied", permissionApi }); await h.settle();
  assert.equal(h.calls.length, 0, "A remembered refusal is respected even without the Permissions API.");
  h.state().requestLocation(); assert.equal(h.calls.length, 1, "An explicit retry remains available after browser settings change.");
  h.fix(); assert.equal(h.state().status, "ready"); h.unmount();
}
{
  const h = locationHarness({ permission: "granted", saved: "denied" }); await h.settle();
  assert.equal(h.calls.length, 1, "A fresh browser grant overrides a stale remembered refusal."); h.unmount();
}
{
  const h = locationHarness({ permission: "granted" }); await h.settle(); h.fix(); h.permission("prompt");
  assert.equal(h.state().position, null, "Revoking a browser grant immediately invalidates the fix.");
  h.visibility(true); h.visibility(false); assert.equal(h.calls.length, 1, "Revocation cannot start a surprise prompt when the tab resumes.");
  h.permission("granted"); assert.equal(h.calls.length, 2, "A new grant resumes a fresh GPS watch."); h.unmount();
}
{
  const h = locationHarness({ deferred: true }); h.state().requestLocation(); h.resolvePermission(); await h.settle();
  assert.equal(h.calls.length, 1, "A late permission query cannot duplicate an explicit request."); h.unmount();
}
{
  const h = locationHarness({ deferred: true, permission: "granted" });
  h.visibility(true); h.visibility(false); h.resolvePermission(); await h.settle();
  assert.equal(h.calls.length, 1, "Returning while permission is pending must still start a fresh watch."); h.unmount();
}
{
  const h = locationHarness({ deferred: true }); h.unmount(); h.resolvePermission(); await h.settle();
  assert.equal(h.calls.length, 0, "A late permission query cannot start GPS after unmount.");
}
{
  const h = locationHarness({ hidden: true, permissionApi: false }); await h.settle();
  assert.equal(h.calls.length, 0); h.visibility(false); assert.equal(h.calls.length, 1); h.unmount();
}
const yandexSource = await readFile(new URL("../components/travel/yandex-taxi-button.tsx", import.meta.url), "utf8");
assert.doesNotMatch(yandexSource, /target=["']_blank/);
assert.match(yandexSource, /width=\{32\}/);
assert.match(yandexSource, /h-11 w-11/);
const flowSource = await readFile(new URL("../components/travel/compass-flow.tsx", import.meta.url), "utf8");
assert.doesNotMatch(flowSource, /[?&]origin=|\$\{position\.(latitude|longitude)\}/);

async function checkCompassChoices(scenario = "default") {
  const custom = scenario === "plan";
  const quick = await import("../lib/taste/next.ts");
  const metrics = [];
  const hits = stage => metrics.filter(sample=>sample.stage===stage);
  const taste = await import("../lib/taste/memory.ts");
  let memory=taste.emptyTaste;
  const record=(...items)=>{memory=taste.mergeTaste(memory,{resetAt:0,facts:items.map(item=>({...item,at:instant+memory.facts.length+1}))},instant);};
  const hooks = componentHooks();
  const jsx = (type, props) => ({ type, props });
  let position = origin;
  let programmesStatus = "loading";
  const refreshes = [];
  const onRetryDirectory = () => refreshes.push("directory");
  const onRetryProgrammes = () => refreshes.push("programmes");
  const onFirstPlace = part => assert.equal(part, "places");
  const imports = {
    react: hooks.react, "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "fragment" },
    "next/dynamic": { default: () => "route-map" }, "next/image": { default: "img" },
    "next/link": { default: "link" }, "lucide-react": {}, "./compass-flow.module.css": { default: {} },
    "@/i18n/client": { useLocale: () => "sr" }, "@/i18n/config": { localizeHref: href => href },
    "@/lib/taxonomy/event-discovery": discoveryTaxonomy, "@/lib/travel/compass": compass, "@/lib/travel/location": location,
    "@/lib/events/nightlife-date": nightlife, "@/lib/venues/venue-open-now": opening,
    "@/lib/travel/copy": travelCopy, "@/lib/travel/duration": { formatTravelDuration },
    "@/lib/travel/outing-request": outingRequest,
    "@/components/providers/user-library-provider": { useUserLibrary: () => ({ savedEventIds: new Set(), favoriteVenueIds: new Set() }) },
    "@/components/calendar/event-post-button": { EventPostButton: "post-button" },
    "./google-maps-icon": { GoogleMapsIcon: "google-maps-icon" }, "@/lib/travel/google-directions": directions,
    "./compass-location-step": { CompassLocationStep: "geolocation" },
    "./compass-plan": { CompassPlanResults: "plan-results" }, "@/lib/travel/compass-plan": plans,
    "@/components/providers/taste-provider": {useTaste:()=>({memory,record})},
    "@/lib/taste/next": quick,
    "@/lib/analytics/travel-client": {sendTravelMeasurement(sample){metrics.push(sample)}},
    "./user-location": { useUserLocation: () => ({ position, status: "ready" }) },
    "./yandex-taxi-button": { YandexTaxiButton: "taxi" }, "./route-map": { preloadLeaflet() {} },
  };
  const compiled = {};
  const output = ts.transpileModule(flowSource, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022,
  } }).outputText;
  const requests = [], timers = new Map();
  let instant = now;
  runInNewContext(output, {
    exports: compiled, require(name) { if (!(name in imports)) throw Error(name); return imports[name]; },
    window: {}, document: { hidden: false, addEventListener() {}, removeEventListener() {} }, AbortController,
    Date: class extends Date { static now() { return instant; } }, requestAnimationFrame: callback => callback(),
    setTimeout: (callback, ms) => { timers.set(callback, ms); return callback; }, clearTimeout: callback => timers.delete(callback),
    fetch: (url, init) => new Promise(resolve => requests.push({ url, init, resolve })),
  });
  const shared = { ...source, ...origin, event: undefined,
    programmes: [{ ...source.event, time: "20:00-22:00" }, { ...rock.event, id: "late-rock", time: "23:00-04:00" }] };
  const skipped = { ...place("skipped", [], "other", origin), event: undefined };
  const next = { ...techno, event: { ...techno.event, time: "20:00-21:35" } };
  const places = scenario === "drinks"
    ? [{ ...shared, aliasVenueIds: ["source-alias"] }, far, place("source-alias", []),
      { ...saved, event: undefined, venueType: "club" }, { ...techno, event: undefined }]
    : [skipped, shared, place("unclear", [], "other"), next, { ...far, longitude: 20.51 }, rock, place("film", [], "culture")];
  const component = () => compiled.CompassFlow({ places, programmesStatus, onRetryDirectory, onRetryProgrammes, onFirstPlace,
    ...(custom ? { plan: { area: origin, maxMinutes: 2, mode: "foot", genre: "techno" } } : {}) });
  const render = () => { hooks.render(component); return hooks.render(component); };
  const nodes = tree => Array.isArray(tree) ? tree.flatMap(nodes) : tree?.props ? [tree, ...nodes(tree.props.children)] : [];
  const text = tree => Array.isArray(tree) ? tree.map(text).join("") : tree?.props ? text(tree.props.children) : String(tree ?? "");
  const button = key => nodes(render()).find(node => node.type === "button" &&
    (text(node).startsWith(travelText("sr", key)) || node.props["aria-label"] === travelText("sr", key)));
  const click = key => {
    const control = button(key);
    assert.ok(control && !control.props.disabled, `Button unavailable: ${key}`);
    return control.props.onClick();
  };
  const travelLinks = () => nodes(render()).filter(node => node.type === "a" && /^https:/.test(node.props.href));
  const heading = () => text(nodes(render()).find(node => node.type === "h2"));
  const advance = minutes => {
    instant = now + minutes * 60_000;
    const tick = [...timers].find(([, ms]) => ms === 60_000)?.[0];
    assert.ok(tick);
    tick();
  };
  const settle = () => new Promise(resolve => setImmediate(resolve));
  if (scenario === "similar") {
    const club = { venueType: "club", event: undefined, traits: ["dance"] };
    places.splice(0, places.length, { ...source, ...origin, ...club }, { ...rock, ...club },
      { ...far, ...club, traits: [] }, { ...techno, event: undefined, venueType: "kafana" });
    click("yes");
    click("similarNight");
    assert.equal(heading(), rock.name, "A matching open venue can render before the programme feed returns.");
    assert.ok(text(render()).includes(travelText("sr", "noProgramme")));
    assert.equal(requests.length, 0);
    programmesStatus = "ready";
    places[0] = { ...places[0], event: source.event };
    places[1] = { ...places[1], event: rock.event };
    places[2] = { ...places[2], event: far.event };
    assert.equal(heading(), far.name, "A conflicting programme must supersede the provisional venue match.");
    assert.ok(button("nextPlace").props.disabled, "Unrelated options are not appended after a real match.");
    hooks.unmount();
    return;
  }
  if (scenario === "drinks") {
    click("yes");
    click("drinks");
    const rows = () => nodes(render()).filter(node => node.type === "button" && node.props["data-drink-id"]);
    const order = () => rows().map(({ props }) => [props["data-drink-id"], props["data-distance-meters"]]);
    const expected = [techno, saved, far].map(place => [place.id, Math.round(haversineMeters(origin, place))]);
    assert.deepEqual(order(), expected, "Show all open venues by distance while programmes load, excluding the source and its aliases.");
    rows()[1].props.onClick();
    assert.equal(heading(), saved.name);
    const [walking, other] = travelLinks();
    assert.equal(other, undefined);
    assert.equal(text(walking), travelText("sr", "route"));
    assert.equal(walking.props.href, directions.googleDirectionsHref(saved, "walking"));
    assert.ok(nodes(walking).some(node => node.type === "google-maps-icon"));
    click("nextPlace");
    assert.equal(heading(), far.name);
    const [driving, taxi] = travelLinks();
    assert.equal(text(driving), "Google Maps");
    assert.equal(driving.props.href, directions.googleDirectionsHref(far, "driving"));
    assert.equal(text(taxi), "Yandex Taxi");
    assert.equal(taxi.props.href, yandexDestinationHref(far));
    assert.ok(nodes(taxi).some(node => node.props?.src === "/images/yandex-go.webp"));
    assert.ok(button("nextPlace").props.disabled);
    click("previous");
    assert.equal(heading(), saved.name);
    click("previous");
    assert.equal(heading(), techno.name);
    assert.ok(button("previous").props.disabled);
    click("backToList");
    assert.deepEqual(order(), expected);
    assert.equal(memory.facts.length, 0, "Browsing by distance must not dismiss venues or change preferences.");
    assert.equal(requests.length, 0);
    rows()[1].props.onClick();
    travelLinks()[0].props.onClick();
    assert.equal(requests.length, 0, "Google Maps opens directly without creating a route preview.");
    assert.ok(memory.facts.some(f=>f.action==="guide"));
    hooks.unmount();
    return;
  }
  if (custom) {
    position = null;
    programmesStatus = "ready";
    const picks = () => nodes(render()).find(node => node.type === "plan-results")?.props;
    assert.deepEqual(picks().choices.map(choice => choice.id), ["techno"]);
    assert.equal(requests.length, 0, "Choosing an area must not trigger a source venue lookup.");
    picks().onSelect(picks().choices[0]);
    assert.equal(heading(), "techno");
    const route = click("routePreview");
    requests.at(-1).resolve(Response.json({ coordinates: [[20, 44], [21, 45]], distance: 450 }));
    await route;
    assert.equal(picks().choices.length, 0);
    assert.equal(picks().pickChanged, true, "A street route outside the time limit explains the change.");
    hooks.unmount();
    return;
  }
  click("yes");
  assert.ok(text(render()).includes(travelText("sr", "loadingProgrammes")));
  assert.equal(requests.length, 0, "A pending programme read should not dispatch a speculative music lookup.");
  programmesStatus = "ready";
  assert.ok(button("same").props.disabled);
  assert.equal(requests[0].url, "/api/travel/music-profile/skipped");
  click("reset"); click("no"); click("yes");
  assert.ok(requests[0].init.signal.aborted);
  requests[0].resolve(Response.json({ musicProfile: { basis: "recent", eventCount: 3, evidence: "announcement", genres: ["rock"] } }));
  await settle();
  assert.ok(text(render()).includes("House"));
  click("different");
  assert.equal(heading(), "rock");
  assert.ok(text(render()).includes(travelText("sr", "compassUnavailable")));
  click("nextPlace"); assert.equal(heading(), "film");
  click("previous"); assert.equal(heading(), "rock");
  assert.equal(requests.length, 1);
  const firstRoute = click("routePreview");
  assert.equal(hits("firstTap").length,1);
  assert.equal(hits("firstRoute").length,0);
  assert(!memory.facts.some(f=>f.action==="guide"));
  assert.equal(requests.at(-1).url, "/api/travel/route");
  requests.at(-1).resolve(Response.json({ coordinates: [[20, 44], [21, 45]], distance: 180 }));
  await firstRoute;
  assert.equal(hits("firstRoute").length,1);
  assert.equal(hits("morePlaces").length,1);
  assert.equal(hits("choiceReady").length,1);
  assert.equal(hits("streetRoute")[0].outcome,"ready");
  assert(nodes(render()).some(n=>n.props?.href?.includes("travelmode=walking")));
  assert.ok(nodes(render()).some(node => node.type === "route-map"));
  click("backToCompass");
  assert.ok(!nodes(render()).some(node => node.type === "route-map"));
  click("routePreview"); click("backToCompass");
  click("nextPlace");
  const movedRoute = click("routePreview");
  const priorRequest = requests.at(-1);
  position = { ...origin, latitude: origin.latitude + .0006 };
  render();
  assert.ok(priorRequest.init.signal.aborted, "A stale pending route must be cancelled when GPS moves over 50 metres.");
  priorRequest.resolve(Response.json({ coordinates: [[20, 44], [21, 45]], distance: 180 }));
  await movedRoute;
  assert.ok(!nodes(render()).some(node => node.type === "route-map"));
  position = origin;
  const slowRoute = click("routePreview");
  const slowRequest = requests.at(-1);
  const deadline = [...timers].find(([, ms]) => ms === 8000)?.[0];
  assert.ok(deadline);
  deadline();
  assert.ok(slowRequest.init.signal.aborted);
  slowRequest.resolve(Response.json({ coordinates: [[20, 44], [21, 45]], distance: 180 }));
  await slowRoute;
  assert.equal(hits("streetRoute").at(-1).outcome,"error");
  assert.equal(hits("firstRoute").length,1);
  assert.equal(hits("firstTap").length,1);
  assert.ok(text(render()).includes(travelText("sr", "routeError")));
  assert.ok(!nodes(render()).some(node => node.type === "route-map"));
  click("change"); click("same");
  assert.equal(heading(), "techno");
  const longRoute = click("routePreview");
  requests.at(-1).resolve(Response.json({ coordinates: [[20, 44], [21, 45]], distance: 450 }));
  await longRoute;
  assert.equal(hits("routeRejected").length,1);
  assert.equal(hits("firstRoute").length,1);
  assert.equal(heading(), "far");
  assert(!nodes(render()).some(n=>n.props?.href?.includes("travelmode=walking")));
  const taxiLink=nodes(render()).find(n=>n.props?.href?.includes("appmetrica.yandex"));
  assert(taxiLink);
  taxiLink.props.onClick();
  taxiLink.props.onClick();
  assert.equal(hits("taxiIntent").length,1);
  assert.equal(hits("otherRoute").length,0);
  const carRoute=click("routePreview");
  assert.equal(JSON.parse(requests.at(-1).init.body).mode,"car");
  requests.at(-1).resolve(Response.json({coordinates:[[20,44],[21,45]],distance:4200}));
  await carRoute;
  assert(!nodes(render()).some(n=>n.props?.href?.includes("travelmode=walking")));
  assert.equal(hits("otherRoute").length,1);
  assert.equal(heading(), "far", "Hiding an invalid route must not reinsert the destination.");
  advance(90);
  assert.equal(heading(), "", "A finished source event must immediately stop driving the recommendations.");
  assert.ok(text(render()).includes(travelText("sr", "musicLookup")));
  const pending = requests.at(-1);
  assert.equal(pending.url, "/api/travel/music-profile/source");
  advance(135);
  assert.equal(heading(), travelText("sr","empty"),"Daj drugo still excludes rock when the source programme changes.");
  places.push(place("other-rock",["rock"]));
  advance(136);
  assert.equal(heading(),"other-rock");
  assert.ok(pending.init.signal.aborted);
  click("reset"); click("yes");
  render();
  requests.at(-1).resolve(Response.json({}, { status: 503 }));
  await settle();
  assert.ok(text(render()).includes(travelText("sr", "musicLookupFailed")));
  click("refresh"); render();
  requests.at(-1).resolve(Response.json({ musicProfile: { basis: "programme", genres: [], eventCount: 0, evidence: "unknown" } }));
  await settle();
  assert.ok(text(render()).includes(travelText("sr", "unknownVibe")));
  assert.deepEqual(refreshes, []);
  advance(181);
  render();
  assert.deepEqual(refreshes, ["directory", "programmes"], "Crossing Belgrade midnight refreshes both progressive reads once.");
  assert.ok(requests.every(request => request.url.startsWith("/api/travel/")));
  hooks.unmount();
  assert.equal(timers.size, 0);
}
await checkCompassChoices();
await checkCompassChoices("plan");
await checkCompassChoices("drinks");
await checkCompassChoices("similar");
const flowAst = ts.createSourceFile("compass-flow.tsx", flowSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let permissionCallback;
function findPermissionCallback(node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(flowAst) === "enableCompass" && node.initializer && ts.isCallExpression(node.initializer)) {
    permissionCallback = node.initializer.arguments[0].getText(flowAst);
  }
  ts.forEachChild(node, findPermissionCallback);
}
findPermissionCallback(flowAst);
assert.ok(permissionCallback, "The actual compass permission callback must be exercised.");
function compassPermissionHarness() {
  const calls = [], listeners = new Map(), headings = [];
  let saved = null, gesture = false, requireGesture = false;
  const orientationState = { current: "idle" };
  const refs = {
    orientationState, orientationGeneration: { current: 0 }, orientationCleanup: { current: null },
    orientationReading: { current: false }, orientationTimer: { current: null }, lastHeading: { current: null },
  };
  const context = {
    ...refs, document: { hidden: false },
    window: {
      DeviceOrientationEvent: { requestPermission: async absolute => {
        calls.push({ absolute, gesture });
        if (requireGesture && !gesture) throw new Error("User activation required");
        return "granted";
      } },
      addEventListener: (name, callback) => listeners.set(name, callback), removeEventListener: name => listeners.delete(name),
    },
    rememberedCompassPermission: () => saved, rememberCompassPermission: value => { saved = value; },
    setOrientationMessage: () => {}, setHeading: value => headings.push(value), setTimeout: () => 1,
  };
  const output = ts.transpileModule(`globalThis.invoke = ${permissionCallback};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  runInNewContext(output, context);
  return {
    calls, headings, listeners, invoke: context.invoke,
    gesture(value) { gesture = value; }, requireGesture(value) { requireGesture = value; },
    saved: () => saved, state: () => orientationState.current,
    resume() { refs.orientationCleanup.current?.(); orientationState.current = "idle"; },
  };
}
{
  const h = compassPermissionHarness();
  await h.invoke(); assert.equal(h.calls.length, 0, "The first iOS permission request waits for an existing user gesture.");
  h.gesture(true); await h.invoke(true);
  assert.deepEqual(h.calls, [{ absolute: true, gesture: true }], "The first gesture must request absolute orientation, including the magnetometer.");
  assert.equal(h.saved(), "granted");
  h.listeners.get("deviceorientationabsolute")({ absolute: true, alpha: 270 });
  assert.deepEqual(h.headings, [90], "Granted absolute readings drive the compass bearing.");
  h.resume(); h.gesture(false); h.requireGesture(true); await h.invoke();
  assert.deepEqual(h.calls.at(-1), { absolute: true, gesture: false }, "Restoring a remembered grant still requests the magnetometer.");
  assert.equal(h.state(), "gesture", "A browser that still requires a gesture must remain retryable, not be remembered as denied.");
  h.gesture(true); await h.invoke(true);
  assert.deepEqual(h.calls.at(-1), { absolute: true, gesture: true }, "The existing Yes/vibe tap retries the absolute permission request.");
  assert.equal(h.state(), "active"); assert.equal(h.saved(), "granted");
}
assert.match(flowSource, /function showRoute/);
assert.match(flowSource, /onClick=\{showRoute\}/);
assert.doesNotMatch(flowSource, /Heineken|heineken|demoOrigin|demo location/);
console.log("Travel compass QA passed: GPS distance, graded genre and activity comparisons, evidence, confirmed hours/arrival, nearest ties and destination-only taxi.");
