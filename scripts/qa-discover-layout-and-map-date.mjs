import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import * as dates from "../lib/events/nightlife-date.ts";
import * as eventCity from "../lib/events/event-city.ts";
import * as outing from "../lib/events/outing-visibility.ts";
import * as maps from "../lib/events/event-map.ts";
import { discoverPhotoSnapTarget } from "../lib/discover/photo-scroll-snap.ts";
import { sortDiscoverByDistance } from "../lib/discover/distance-sort.ts";
import { buildCalendarFilterUrl } from "../lib/events/calendar-filter-url.ts";
import * as localizedSeo from "../lib/i18n/seo.ts";
import { LOCALES } from "../i18n/config.ts";

function compile(file, imports, extra = {}) {
  const compiledModule = { exports: {} };
  const code = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } }).outputText;
  runInNewContext(code, { exports: compiledModule.exports, require(name) { if (name in imports) return imports[name]; throw Error(`Unexpected import: ${name}`); }, Date, ...extra });
  return compiledModule.exports;
}

assert.equal(discoverPhotoSnapTarget(0, 192, 1), 180);
assert.equal(discoverPhotoSnapTarget(80, 112, 1), 180);
assert.equal(discoverPhotoSnapTarget(80, 112, -1), null, "Scrolling up must escape to the header.");
assert.equal(discoverPhotoSnapTarget(180, 12, 1), null, "An aligned photo must not repeatedly snap.");
assert.equal(discoverPhotoSnapTarget(400, -208, 1), null, "Further scrolling below the photo stays natural.");

function snapHarness(reduced = false) {
  const listeners = new Map(), classes = new Set(), calls = [];
  let cleanup, scheduled;
  const window = { scrollY: 0, matchMedia: () => ({ matches: reduced }), addEventListener: (name, callback) => listeners.set(name, callback), removeEventListener: name => listeners.delete(name), scrollTo: options => calls.push(options) };
  const document = { documentElement: { classList: { add: name => classes.add(name), remove: name => classes.delete(name) } } };
  const { useDiscoverPhotoSnap: invokePhotoSnapEffect } = compile("components/discover/use-discover-photo-snap.ts", { react: { useEffect: effect => { cleanup = effect(); } }, "@/lib/discover/photo-scroll-snap": { discoverPhotoSnapTarget } }, {
    window, document, setTimeout: callback => { scheduled = callback; return 1; }, clearTimeout: () => { scheduled = undefined; },
  });
  invokePhotoSnapEffect({ current: { getBoundingClientRect: () => ({ top: 192-window.scrollY }) } }, true, "photo-snap");
  return { calls, classes, cleanup: () => cleanup(), listeners, event: (name, event) => listeners.get(name)?.(event), scroll(y) { window.scrollY=y; listeners.get("scroll")(); }, settle() { const callback=scheduled; scheduled=undefined; callback?.(); } };
}
for (const reduced of [false, true]) {
  const h=snapHarness(reduced);
  assert.equal(h.calls.length, 0, "Opening Discover must not scroll the page.");
  h.scroll(100); h.settle();
  assert.equal(h.calls.length, 1); assert.equal(h.calls[0].top, 180);
  assert.equal(h.calls[0].behavior, reduced ? "instant" : "smooth");
  h.scroll(250); h.settle(); assert.equal(h.calls.length, 1, "The first anchor does not trap later scrolling.");
  h.scroll(0); h.settle(); assert.equal(h.classes.size, 0);
  h.scroll(260); h.settle(); assert.equal(h.calls.at(-1).top, 180, "A first touch flick that overshoots still aligns the photo.");
  assert.equal(h.calls.at(-1).behavior, "instant", "Correcting an overshoot must not be interrupted by a reversed smooth-scroll event.");
  h.cleanup(); assert.equal(h.listeners.size, 0); assert.equal(h.classes.size, 0);
}

{
  const listeners = new Map(), viewportListeners = new Map(), documentListeners = new Map(), fontListeners = new Map();
  const frames = new Map(), values = new Map(), observed = new Set();
  let cleanup, mutation, resized, fontsReady, frameId = 0, writes = 0;
  let stageTop = 124, navigation = null, navigationHeight = 0;
  let resizeDisconnected = false, mutationDisconnected = false;
  const controls = { contains: () => false };
  const main = { children: [controls] };
  const window = {
    innerHeight: 844, scrollY: 0,
    visualViewport: { height: 844, addEventListener: (name, callback) => viewportListeners.set(name, callback), removeEventListener: name => viewportListeners.delete(name) },
    requestAnimationFrame: callback => { frames.set(++frameId, callback); return frameId; },
    cancelAnimationFrame: id => frames.delete(id),
    addEventListener: (name, callback) => listeners.set(name, callback),
    removeEventListener: name => listeners.delete(name),
  };
  const surface = {
    closest: () => main,
    getBoundingClientRect: () => ({ top: stageTop-window.scrollY }),
    style: { getPropertyValue: name => values.get(name), setProperty: (name, value) => { writes++; values.set(name,value); } },
  };
  const document = {
    body: {}, documentElement: {},
    querySelector: selector => selector === ".mobile-nav-shell" ? navigation : null,
    fonts: { ready: { then: callback => { fontsReady=callback; } }, addEventListener: (name, callback) => fontListeners.set(name,callback), removeEventListener: name => fontListeners.delete(name) },
    addEventListener: (name, callback) => documentListeners.set(name,callback),
    removeEventListener: name => documentListeners.delete(name),
  };
  class ResizeObserver { constructor(callback) { resized=callback; } observe(element) { observed.add(element); } disconnect() { resizeDisconnected=true; } }
  class MutationObserver { constructor(callback) { mutation=callback; } observe() {} disconnect() { mutationDisconnected=true; } }
  const { useDiscoverViewportFit: runViewportFit } = compile("components/discover/use-discover-viewport-fit.ts", {
    react: { useLayoutEffect: effect => { cleanup=effect(); } },
  }, { window, document, ResizeObserver, MutationObserver });
  const settle = () => {
    for (let turn=0;frames.size;turn++) {
      assert.ok(turn<12,"Viewport fitting must settle, rather than resize itself forever.");
      const pending=[...frames.values()];frames.clear();pending.forEach(callback=>callback());
    }
  };
  const height = () => values.get("--discover-stage-height");
  runViewportFit({current:surface},true);settle();
  assert.equal(height(),"614px","An absent streamed nav uses a safe height estimate, not a zero top edge.");
  navigation={getBoundingClientRect:()=>({height:navigationHeight})};navigationHeight=93;stageTop=180;
  mutation();settle();
  assert.equal(height(),"553px","A late header/nav mount automatically fills the available first viewport.");
  assert.ok(observed.has(navigation),"Late navigation nodes join size observation.");
  stageTop=196;fontsReady();settle();assert.equal(height(),"537px","Font layout settling recomputes the space above the poster.");
  window.scrollY=300;resized();settle();assert.equal(height(),"537px","Scrolling does not grow the deck or hide the global header.");
  window.visualViewport.height=780;stageTop=180;viewportListeners.get("resize")();settle();assert.equal(height(),"489px");
  navigationHeight=0;resized();settle();assert.equal(height(),"494px","A not-yet-laid-out nav cannot collapse the poster to its minimum.");
  const stableWrites=writes;mutation();resized();settle();assert.equal(writes,stableWrites,"Unchanged geometry never rewrites inline styles.");
  mutation();cleanup();assert.equal(frames.size,0);assert.ok(resizeDisconnected&&mutationDisconnected);
  assert.equal(listeners.size+viewportListeners.size+documentListeners.size+fontListeners.size,0);
  fontsReady();assert.equal(frames.size,0,"A late font promise cannot revive an unmounted deck.");
}

const jsx = (type, props) => ({ type, props });
{
  const copy = await import("../lib/user-library/plan-copy.ts");
  const date = "2026-10-31";
  let live, locale, savedEvents;
  const { LiveDayIndicator } = compile("components/events/live-day-indicator.tsx", {
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "lucide-react": { Users: "people", Check: "check", Bookmark: "bookmark" },
    "@/components/i18n/public-text": { LocalizedLink: "localized-link", PublicText: "translated" },
    "@/components/providers/user-library-provider": {
      useUserLibrary: () => ({ live, outingDate: date, savedEvents, savedEventIds: new Set(["first", "second", "third"]) }),
    },
    "@/i18n/client": { useLocale: () => locale },
    "@/lib/user-library/plan-copy": copy,
  });
  assert.equal(LiveDayIndicator({ date }), null);
  live = { days: [{ date: "2026-11-01" }] };
  assert.equal(LiveDayIndicator({ date }), null);
  savedEvents = [{ date, _id: "first" }, { date, _id: "removed" }, { date, _id: "second", status: "denied" },
    { date: "2026-11-01", _id: "third" }];
  locale = "sr";
  const privateDay = LiveDayIndicator({ date });
  assert.equal(privateDay.props.href, "/saved?date=" + date);
  assert.equal(privateDay.props.children[1].props.text, "Planner");
  assert.equal(privateDay.props.children[2].props.children, 1);
  assert.equal(LiveDayIndicator({ date: "2026-11-02" }), null);
  live.days.push({ date, token: "secret", plan: { ids: ["a", "b"] } });
  for (locale of LOCALES) {
    const link = LiveDayIndicator({ date });
    assert.equal(link.type, "localized-link");
    assert.equal(link.props.href, "/saved?date=2026-10-31");
    assert.equal(link.props.children[1], copy.planCopy(locale).together);
    assert.equal(link.props.children[2].props.children, 2);
    live.notice = { type: "added", day: { date: "2026-11-01" } };
    assert.equal(LiveDayIndicator({ date, compact: true }).props.children[1], copy.planCopy(locale).team);
    live.notice.day.date = date;
    const feedback = LiveDayIndicator({ date, compact: true });
    assert.equal(feedback.props.children[1], copy.planCopy(locale).added);
    assert.equal(feedback.props["data-day-confirmed"], true);
    live.notice.type = "failed";
    assert.equal(LiveDayIndicator({ date, compact: true }).props["data-day-confirmed"], undefined);
  }
}
{
  const events = Array.from({ length: 73 }, (_, index) => ({
    _id: String(index), venueLatitude: 44 + (72 - index) / 1000, venueLongitude: 20,
  }));
  const location = { status: "idle", position: null, requestLocation: () => { requests++; } };
  let requests = 0, sort = "recommended";
  const { DesktopDiscoverFeed } = compile("components/discover/discover-feed.tsx", {
    "@/components/events/live-day-indicator": { LiveDayIndicator: "live-day" },
    "@/components/calendar/event-post-button": { EventPostButton: "post-button" },
    "@/components/events/open-now-status": { OpenNowStatus: "open-status" },
    "@/components/providers/taste-provider": {useTaste:()=>({ready:true,memory:{resetAt:0,facts:[]}})},
    "@/lib/taste/deck": await import("../lib/taste/deck.ts"),
    "react/jsx-runtime": { jsx, jsxs: jsx },
    react: {
      useMemo: fn => fn(), useCallback: fn => fn, useRef: current => ({ current }), useEffect: () => {},
      useState: initial => initial === "recommended" ? [sort, next => { sort = next; }] : [initial, () => {}],
    },
    "@/i18n/client": { useLocale: () => "sr" },
    "@/components/travel/user-location": { useUserLocation: () => location },
    "@/lib/i18n/display": { eventNoun: () => "događaja" },
    "@/lib/discover/distance-sort": { sortDiscoverByDistance },
    "@/components/i18n/public-text": {}, "lucide-react": {}, "@/components/events/event-meta": {},
    "@/components/events/save-event-button": {}, "@/lib/events/event-time": {}, "@/lib/events/event-session": {},
    "@/components/brand/event-zeka-brand": {}, "@/components/events/responsive-event-image": {},
    "@/lib/discover/discover-image-source": {}, "./desktop-discover.module.css": { default: {} },
  });
  function find(node, key) {
    if (Array.isArray(node)) return node.map(child => find(child, key)).find(Boolean);
    if (!node?.props) return;
    return node.props[key] ? node : find(node.props.children, key);
  }
  function render() {
    const tree = DesktopDiscoverFeed({
      openNow:true, possibleEventIds:["2"],
      dateTabs: [], events: events.slice(0, 12), distanceEvents: events, selectedDate: "2026-10-31",
      pagination: { nextHref: "/discover?page=2", currentPage: 1, totalEvents: events.length },
    });
    const posts = find(tree, "data-discover-post-grid").props.children;
    assert.deepEqual(Array.from(posts).filter(node => node.props.possible).map(node => node.props.event._id), ["2"]);
    assert.equal(find(tree, "active"), undefined, "Discover never exposes an hours toggle.");
    assert.equal(find(tree, "date")?.props.date, "2026-10-31");
    return {
      ids: Array.from(find(tree, "data-discover-post-grid").props.children, node => node.props.event._id),
      next: find(tree, "data-discover-pagination"),
      change: value => find(tree, "data-discover-sort").props.onChange({ target: { value } }),
    };
  }
  render().change("distance");
  assert.equal(requests, 1);
  for (const status of ["loading", "error"]) {
    location.status = status;
    const view = render();
    assert.deepEqual(view.ids, events.slice(0, 12).map(event => event._id));
    assert.ok(view.next, "The next page must stay reachable pending or denied GPS.");
  }
  location.position = { latitude: 44, longitude: 20 };
  location.status = "ready";
  const nearby = render();
  assert.deepEqual(nearby.ids, events.map(event => event._id).reverse(), "Nearby order spans the full day.");
  assert.equal(nearby.next, undefined);
  nearby.change("recommended");
  assert.ok(render().next);
  render().change("distance");
  assert.equal(requests, 1, "Switching back to distance reuses the shared location.");
}

{
  const navigations = [], timers = new Map();
  class HTMLInputElement { type = "search"; }
  class HTMLSelectElement { name = "sort"; }
  const { AutoApplyFilterForm } = compile("components/calendar/auto-apply-filter-form.tsx", {
    "react/jsx-runtime": { jsx },
    react: { useEffect: () => {}, useRef: current => ({ current }), useTransition: () => [false, fn => fn()], useCallback: fn => fn },
    "next/navigation": { usePathname: () => "/" },
    "@/components/i18n/public-text": { useLocalizedRouter: () => ({ replace: href => navigations.push(href) }) },
    "@/lib/events/calendar-filter-url": { buildCalendarFilterUrl },
  }, {
    window: { location: { href: "https://example.invalid/?genre=house" } },
    HTMLInputElement, HTMLSelectElement,
    FormData: class { entries() { return [["q", "jazz"], ["sort", "venue"]]; } },
    setTimeout: callback => { timers.set(1, callback); return 1; },
    clearTimeout: id => timers.delete(id),
  });
  const { props } = AutoApplyFilterForm({ searchDebounceMs: 300 });
  for (const action of ["submit", "sort"]) {
    props.onChange({ target: new HTMLInputElement(), currentTarget: {} });
    assert.equal(timers.size, 1);
    if (action === "submit") props.onSubmit({ preventDefault() {}, currentTarget: {} });
    else props.onChange({ target: new HTMLSelectElement(), currentTarget: {} });
    assert.equal(timers.size, 0, "Immediate navigation cancels the queued search.");
    assert.deepEqual(navigations.splice(0), ["/?genre=house&q=jazz&sort=venue"]);
  }
}

for (const [instant, expected] of [
  ["2026-11-01T02:00:00+01:00", "2026-11-01"],
  ["2027-01-01T00:30:00+01:00", "2027-01-01"],
  ["2026-03-29T01:15:00Z", "2026-03-29"],
  ["2026-10-25T01:15:00Z", "2026-10-25"],
]) {
  for (const locale of LOCALES) {
  let readWindow;
  const evening=dates.addDaysToDateKey(expected,-1);
  const nightDay=dates.dateKeyToLocalNoonDate(evening).getDay();
  const hours=end=>({ hoursJson: JSON.stringify({
    generatedAt:"2026-01-01T00:00:00.000Z",version:1,timezone:"Europe/Belgrade",source:"manual",
    weekly:[{day:nightDay,closed:false,windows:[{day:nightDay,start:"19:00",end,spansNextDay:true}]}],
  }) });
  const mapped = { venue: "Club", venueLatitude: 44.81, venueLongitude: 20.46 };
  const events=[
    {_id:"today",date:expected,title:"Today",venue:"Venue",eventType:"live"},
    {...mapped,_id:"late",date:evening,time:"14:00-06:00",venueHours:hours("06:00")},
    {...mapped,_id:"early",date:evening,time:"22:00",venueHours:hours("01:00")},
    {...mapped,_id:"midnight",date:expected,time:"00:15-05:00",venueHours:hours("06:00")},
    {...mapped,_id:"unknown",date:evening},
    {...mapped,_id:"start-only",date:evening,time:"14:00",venueHours:hours("06:00")},
    {_id:"end-only",date:evening,displayTimeEnd:"05:00",venue:"Venue without coordinates"},
    {_id:"unknown-unmapped",date:evening,venue:"Another venue without coordinates"},
  ];
  class FixedDate extends Date { static now() { return Date.parse(instant); } }
  const pageModule=compile("app/(main)/map/page.tsx", {
    react: { Suspense: "suspense" }, "react/jsx-runtime": { jsx, jsxs: jsx },
    "@/components/maps/event-calendar-map": { EventCalendarMap: "map" },
    "@/components/maps/event-map-loading": { EventMapLoading: "loading" },
    "@/lib/events/event-city": eventCity, "@/lib/events/event-map": maps, "@/lib/events/outing-visibility": outing, "@/lib/events/nightlife-date": dates,
    "@/lib/events/public-events": { loadPublicCalendarEventsWindow: async value => { readWindow=value; return { events }; } },
    "@/lib/seo/site": { SITE_ORIGIN: "https://eventzeka.com" },
    "@/data/venue-coordinates-2026-10-15.json": { default: { venues: [] } },
    "@/i18n/server": { getLocale: async () => locale },
    "@/lib/i18n/seo": localizedSeo,
  }, { Date: FixedDate });
  const tree=await pageModule.default({searchParams:Promise.resolve({})});
  let slowCountsTimer;
  const result = await Promise.race([
    tree.props.children.type(tree.props.children.props),
    new Promise((_, reject) => { slowCountsTimer = setTimeout(() => reject(Error("Selected-day pins waited for the unresolved weekly overview.")), 250); }),
  ]).finally(() => clearTimeout(slowCountsTimer));
  assert.equal(result.props.hoursMode,"late");
  assert.equal(result.props.selectedDate,evening,"After midnight the map continues the same Belgrade outing.");
  assert.equal(result.props.todayDate,evening);
  assert.equal(readWindow.fromDate,evening);
  assert.equal(readWindow.beforeDate,dates.addDaysToDateKey(expected,1));
  const possibleIds = ["unknown","start-only","end-only","unknown-unmapped"];
  const activeIds = ["late","midnight",...possibleIds];
  assert.deepEqual(result.props.events.map(event=>event._id),activeIds);
  assert.deepEqual(result.props.possibleEventIds, possibleIds,
    `Incomplete hours stay marked as possible on the map in ${locale} at ${instant}.`);
  const { locations, unmappedEvents } = maps.buildEventMapData(result.props.events);
  assert.deepEqual(locations.flatMap(location => location.events.map(event => event._id)).sort(),
    ["late","midnight","start-only","unknown"]);
  assert.deepEqual(unmappedEvents.map(event => event._id).sort(), ["end-only","unknown-unmapped"]);
  const weekday=dates.dateKeyToLocalNoonDate(evening).getDay();
  const expectedWeekStart=dates.addDaysToDateKey(evening,-((weekday+6)%7));
  assert.ok(!("daysPromise" in result.props), "No week-read promise may keep the map response stream open.");
  assert.equal(result.props.days.length, 7);
  assert.equal(result.props.days[0].date, expectedWeekStart);
  assert.equal(result.props.days[6].date, dates.addDaysToDateKey(expectedWeekStart, 6));
  assert.equal(result.props.days.find(day => day.date === evening).eventCount, activeIds.length,
    "The selected chip includes uncertain and unmapped listings for the same outing.");
  assert.ok(result.props.days.filter(day => day.date !== evening).every(day => day.eventCount === undefined), "Pending weekly counts must never pretend to be zero.");
  for (const [params,date,ids,possible] of [
    [{date:expected},expected,["today","midnight"],[]],
    [{open:"all"},evening,["late","early","midnight",...possibleIds],[]],
    [{open:"now"},evening,activeIds,possibleIds],
  ]) {
    const alternate=await pageModule.default({searchParams:Promise.resolve(params)});
    const map=await alternate.props.children.type(alternate.props.children.props);
    assert.equal(map.props.selectedDate,date);
    assert.equal(readWindow.fromDate,date);
    assert.equal(readWindow.beforeDate,dates.addDaysToDateKey(expected,1));
    assert.deepEqual(map.props.events.map(event=>event._id),ids,
      "Show all restores closed venues and keeps overnight starts without adding the next evening.");
    assert.deepEqual(map.props.possibleEventIds, possible, "Only filtered listings carry uncertainty badges.");
  }
  FixedDate.now = () => Date.parse(evening + "T18:00:00Z");
  events.push({ ...mapped, _id: "expired", date: evening, time: "10:00-11:00" });
  const dayIds = ["late", "early", ...possibleIds];
  for (const [params, mode, ids, possible] of [
    [{}, "now", dayIds, ["early", ...possibleIds]],
    [{ open: "all" }, "all", [...dayIds, "expired"], []],
  ]) {
    const daytime = await pageModule.default({ searchParams: Promise.resolve(params) });
    const map = await daytime.props.children.type(daytime.props.children.props);
    assert.equal(map.props.hoursMode, mode);
    assert.equal(map.props.selectedDate, evening);
    assert.equal(readWindow.beforeDate, expected);
    assert.deepEqual(map.props.events.map(event => event._id), ids);
    assert.deepEqual(map.props.possibleEventIds, possible);
  }
  const metadata=await pageModule.generateMetadata({searchParams:Promise.resolve({})});
  assert.equal(metadata.title,localizedSeo.SITE_COPY[locale].mapTitle);
  assert.equal(metadata.alternates.canonical,localizedSeo.localizedAbsoluteUrl("/map",locale));
  assert.equal(metadata.openGraph.locale,localizedSeo.OG_LOCALES[locale]);
  assert.equal(metadata.robots.index,true);
  const filteredMetadata=await pageModule.generateMetadata({searchParams:Promise.resolve({date:expected})});
  assert.equal(filteredMetadata.robots.index,false,"Date-filtered map variants retain their exclusion policy in every language.");
  }
}
{
  let result, effect;
  const calls = [], mediaListeners = new Set(), visibilityListeners = new Set();
  const desktop = {
    matches: false,
    addEventListener: (_name, listener) => mediaListeners.add(listener),
    removeEventListener: (_name, listener) => mediaListeners.delete(listener),
  };
  const document = {
    visibilityState: "visible",
    addEventListener: (_name, listener) => visibilityListeners.add(listener),
    removeEventListener: (_name, listener) => visibilityListeners.delete(listener),
  };
  const window = { matchMedia: query => { assert.equal(query, "(min-width: 1024px)"); return desktop; } };
  const { useMapWeekCounts: runMapWeekHook } = compile("components/maps/use-map-week-counts.ts", {
    react: { useEffect: fn => { effect = fn; }, useState: () => [result, next => { result = next; }] },
    "@/lib/events/event-city": eventCity,
    "@/lib/events/calendar-overview-client": {
      fetchCalendarOverview: options => new Promise((resolve, reject) => calls.push({ options, resolve, reject })),
    },
  }, { window, document });
  const start = "2026-12-28";
  const read = () => runMapWeekHook(start, "2027-01-01");
  assert.equal(read(), undefined);
  assert.equal(calls.length, 0, "SSR should never begin a week query for the map.");
  const dispose = effect();
  assert.equal(calls.length, 0, "The phone layout has no week strip and needs no weekly count request.");
  desktop.matches = true;
  document.visibilityState = "hidden";
  mediaListeners.forEach(refresh => refresh());
  assert.equal(calls.length, 0, "Hidden documents defer counters.");
  document.visibilityState = "visible";
  visibilityListeners.forEach(refresh => refresh());
  mediaListeners.forEach(refresh => refresh());
  assert.equal(calls.length, 1, "Resize and visibility changes must not duplicate an in-flight read.");
  assert.deepEqual({ ...calls[0].options }, { month: "2026-12", weekStart: start, scope: "week" });
  assert.equal(read(), undefined, "Pending counts are not zero.");
  calls[0].resolve({ groups: [
    { date: start, venueValue: "id:1", count: 2 },
    { date: start, venueValue: "id:2", count: 1 },
    { date: "2027-01-02", venueValue: "id:3", count: 5 },
  ], venues: [{ value: "id:1", location: "Beograd" }, { value: "id:2", location: "Novi Sad" }] });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual({ ...read().get(start) }, { all: 3, "novi-sad": 1, belgrade: 2 });
  assert.equal(read().get("2027-01-02").all, 5);
  assert.equal(runMapWeekHook("2027-01-04", "2027-01-04"), undefined, "A new week cannot show the previous week's counts.");
  dispose();
  assert.equal(mediaListeners.size + visibilityListeners.size, 0);
  const disposeNext = effect();
  calls[1].reject(Error("Unavailable"));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(runMapWeekHook("2027-01-04", "2027-01-04"), null, "An unavailable count is distinct from a confirmed zero.");
  visibilityListeners.forEach(refresh => refresh());
  disposeNext();
  calls[2].resolve({ groups: [], venues: [] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(runMapWeekHook("2027-01-04", "2027-01-04"), null, "A late response after cleanup cannot overwrite a new selection.");
}
console.log("QA passed: streaming-safe Discover viewport fitting, stable scroll baseline, font/viewport settling and cleanup, legacy photo snapping, and identical map date windows across languages and midnight/year/DST.");
