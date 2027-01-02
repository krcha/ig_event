import assert from "node:assert/strict";
import { citySelection, resolveEventCity, matchesCity } from "../lib/events/event-city.ts";
await import("./qa-event-map-viewport.mjs");

import {
  MAP_MAX_DATE,
  MAP_MIN_DATE,
  attachReviewedEventMapAddresses,
  buildEventMapData,
  buildEventMapHref,
  enrichEventMapCoordinates,
  getEventMapView,
  normalizeMapDateKey,
  projectMapEvent,
} from "../lib/events/event-map.ts";
import { resolveEventTimePresentation } from "../lib/events/event-time-presentation.ts";
import { guestEventSnapshot } from "../lib/user-library/guest-saved-events.ts";

import { getOutingView, selectOutingEvents } from "../lib/events/outing-visibility.ts";

const fallbackDate = "2026-10-15";
assert.equal(MAP_MIN_DATE, "2000-01-01");
assert.equal(MAP_MAX_DATE, "2099-12-31");
for (const date of [MAP_MIN_DATE, MAP_MAX_DATE, "2026-10-15", "2024-02-29", "2000-02-29", "2026-12-31"]) {
  assert.equal(normalizeMapDateKey(date, fallbackDate), date);
}
for (const date of [
  undefined, "", "2026-02-29", "1900-02-29", "2026-04-31", "2026-00-15",
  "2026-13-01", "2026-10-00", "2026-10-32", "2026-1-5", "2026-10-15T12:00:00Z",
  " 2026-10-15 ", "not-a-date",
  "0000-01-01", "0099-12-31", "1999-12-31", "2100-01-01", "9999-12-31",
]) {
  assert.equal(normalizeMapDateKey(date, fallbackDate), fallbackDate, `Reject invalid date ${date}.`);
}
assert.equal(buildEventMapHref("2026-10-16"), "/map?date=2026-10-16");
assert.equal(buildEventMapHref("2026-10-16", { city: "novi-sad" }), "/map?date=2026-10-16&city=novi-sad");
assert.equal(resolveEventCity({ venueLatitude: 44.014559, venueLongitude: 20.908773 }), "kragujevac");
assert.equal(resolveEventCity({ venueLocation: "Živorada Stankovića bb, Kruševac 37000" }), "krusevac");
assert.equal(resolveEventCity({ venueLocation: "Kralja Petra, Novi Beograd" }), "belgrade");
assert.equal(resolveEventCity({ venueLatitude: 0, venueLongitude: 0 }), "unknown");
for (const [address, slug] of [
  ["Ulica grada Vukovara 68, Zagreb, Hrvatska", "zagreb"], ["Test 2, Сомбор", "sombor"],
  ["Cara Dušana 2V, Aranđelovac", "arandjelovac"], ["Test 2, 18000 Niš", "nis"],
  ["Karađorđeva 7, 32000 Čačak, Srbija", "cacak"], ["Test bb, Palić", "palic"],
  ["Panonska 53-55, Vršac", "vrsac"], ["Bulevar patrijarha Pavla 1, Врање", "vranje"],
  ["Trg Svetog Save 11, Užice", "uzice"], ["Čika Ljubina 5, Valjevo", "valjevo"],
  ["Narodne omladine 1, Зрењанин", "zrenjanin"], ["Jovana Šerbanovića 1, Pozarevac", "pozarevac"],
  ["Ulica kralja Stjepana Tomaševića 21, 10410 Velika Gorica, Hrvatska", "velika-gorica"],
]) {
  assert.equal(resolveEventCity({ venueLocation: address, venueLatitude: 44.81, venueLongitude: 20.46 }), slug);
  assert.equal(citySelection(slug), slug);
  assert.equal(matchesCity(slug, "belgrade"), false);
}
assert.equal(resolveEventCity({ venueLocation: "Zagrebačka 13" }), "unknown");
assert.equal(matchesCity("unknown", "belgrade"), false);
assert.equal(matchesCity("unknown", "all"), true);
assert.equal(matchesCity("novi-sad", "belgrade"), false);
assert.equal(buildEventMapHref("2026-10-16", { openNow: true }), "/map?date=2026-10-16&open=now");
assert.equal(buildEventMapHref(undefined), "/map");
assert.equal(buildEventMapHref(undefined, { openNow: true }), "/map?open=now");
assert.equal(buildEventMapHref(undefined, { showAll: true, city: "nis", session: "evening" }), "/map?open=all&city=nis&session=evening");
for (const [instant, mode, date] of [
  ["2026-10-16T12:00:00+02:00", "now", "2026-10-16"],
  ["2026-10-16T23:30:59+02:00", "now", "2026-10-16"],
  ["2026-10-16T23:31:00+02:00", "late", "2026-10-16"],
  ["2026-10-17T00:30:00+02:00", "late", "2026-10-16"],
  ["2026-10-17T06:59:59+02:00", "late", "2026-10-16"],
  ["2026-10-17T07:00:00+02:00", "now", "2026-10-17"],
]) {
  const now = Date.parse(instant);
  const view = getEventMapView(now);
  assert.equal(view.hoursMode, mode);
  assert.equal(view.selectedDate, date);
  assert.ok(view.refreshAt > now);
  assert.equal(getEventMapView(now, date).hoursMode, mode);
  const other = getEventMapView(now, "2026-10-18");
  assert.equal(other.hoursMode, "day");
  assert.equal(other.openNowActive, false);
  const all = getEventMapView(now, date, "all");
  assert.equal(all.hoursMode, "all");
  assert.equal(all.openNowActive, false);
  assert.equal(view.openNowActive, true);
  assert.deepEqual(view, getOutingView(now, undefined, "now"));
  assert.deepEqual(view, getEventMapView(now, "2026-10-18", "now"),
    "Open now always returns to the current outing, even from a different date.");
}
assert.equal(
  new URL(buildEventMapHref("2026-10-16&category=club"), "https://eventzeka.com").searchParams.get("date"),
  "2026-10-16&category=club",
  "Date links must encode their value without introducing another query parameter.",
);

for (const [instant, expectedDate] of [
  ["2026-10-16T23:59:00+02:00", "2026-10-16"],
  ["2026-10-17T00:00:00+02:00", "2026-10-16"],
  ["2026-10-17T06:59:00+02:00", "2026-10-16"],
  ["2026-10-17T07:00:00+02:00", "2026-10-17"],
  ["2026-10-19T06:59:00+02:00", "2026-10-18"],
  ["2026-10-19T07:00:00+02:00", "2026-10-19"],
  ["2026-11-01T00:00:00+01:00", "2026-10-31"],
  ["2027-01-01T00:00:00+01:00", "2026-12-31"],
  ["2027-01-01T07:00:00+01:00", "2027-01-01"],
  ["2026-03-29T00:59:00Z", "2026-03-28"],
  ["2026-03-29T01:00:00Z", "2026-03-28"],
  ["2026-03-29T06:59:00+02:00", "2026-03-28"],
  ["2026-03-29T07:00:00+02:00", "2026-03-29"],
  ["2026-10-25T00:59:00Z", "2026-10-24"],
  ["2026-10-25T01:00:00Z", "2026-10-24"],
  ["2026-10-25T06:59:00+01:00", "2026-10-24"],
  ["2026-10-25T07:00:00+01:00", "2026-10-25"],
]) {
  assert.equal(getEventMapView(Date.parse(instant), undefined, "now").selectedDate, expectedDate,
    "Open now follows the 07:00 Belgrade rollover on the map and calendar.");
}

for (const [instant, fromDate, beforeDate] of [
  ["2026-10-19T00:00:00+02:00", "2026-10-18", "2026-10-20"],
  ["2026-10-19T06:00:00+02:00", "2026-10-18", "2026-10-20"],
  ["2026-11-01T00:00:00+01:00", "2026-10-31", "2026-11-02"],
  ["2027-01-01T00:00:00+01:00", "2026-12-31", "2027-01-02"],
  ["2026-03-29T01:00:00Z", "2026-03-28", "2026-03-30"],
  ["2026-10-25T01:00:00Z", "2026-10-24", "2026-10-26"],
]) {
  assert.deepEqual(getEventMapView(Date.parse(instant), undefined, "now").eventWindow, { fromDate, beforeDate },
    "Open now must load civil yesterday and today across week, month, year, and DST boundaries.");
}

for (const [date, next] of [
  ["2026-10-19", "2026-10-20"],
  ["2026-03-29", "2026-03-30"],
  ["2026-10-25", "2026-10-26"],
  ["2026-12-31", "2027-01-01"],
]) {
  assert.deepEqual(getEventMapView(Date.parse(date + "T12:00:00Z"), date).eventWindow, { fromDate: date, beforeDate: next },
    "Ordinary map browsing must load only the selected date, including DST and year boundaries.");
  assert.deepEqual(getEventMapView(Date.parse(date + "T12:00:00Z"), date, "now").eventWindow, { fromDate: date, beforeDate: next },
    "Daytime Open now only needs the current outing date.");
}

function makeEvent(overrides = {}) {
  return {
    _id: "base",
    artists: [],
    createdAt: 1,
    date: "2026-10-15",
    eventType: "club_night",
    status: "approved",
    time: "22:00",
    title: "Night",
    updatedAt: 1,
    venue: "Same Brand",
    venueId: "branch-one",
    venueLatitude: 44.81,
    venueLongitude: 20.46,
    ...overrides,
  };
}

const venues = [
  { _id: "branch-one", latitude: 44.82, longitude: 20.47 },
  { _id: "branch-two", latitude: 44.83, longitude: 20.48 },
  { _id: "incomplete", latitude: 44.84 },
  { _id: "invalid", latitude: 95, longitude: 20.49 },
];
const originalEvents = [
  makeEvent({ _id: "branch-one" }),
  makeEvent({ _id: "branch-two", venueId: "branch-two" }),
  makeEvent({ _id: "unbound", venueId: undefined, venueLatitude: undefined, venueLongitude: undefined }),
  makeEvent({ _id: "legacy-coordinate", venueId: undefined }),
  makeEvent({ _id: "unknown-id", venueId: "missing" }),
  makeEvent({ _id: "incomplete-current", venueId: "incomplete" }),
  makeEvent({ _id: "invalid-current", venueId: "invalid" }),
];
const originalSnapshot = structuredClone(originalEvents);
const enriched = enrichEventMapCoordinates(originalEvents, venues);
assert.deepEqual(originalEvents, originalSnapshot, "Map reads must never mutate source events.");
assert.deepEqual(
  enriched.map((event) => [event.venueLatitude, event.venueLongitude]),
  [[44.82, 20.47], [44.83, 20.48], [undefined, undefined], [44.81, 20.46],
    [44.81, 20.46], [44.81, 20.46], [44.81, 20.46]],
  "Current coordinate pairs must match the exact venue ID; incomplete pairs must fall back together.",
);
assert.equal(enriched[2].venueId, undefined, "An unbound venue name must never guess a branch ID.");

const reviewedLocations = [
  { id: "branch-one", latitude: 44.82, longitude: 20.47, address: "Verified venue address" },
  { id: "branch-two", latitude: 44.83, longitude: 20.49, address: "Old point address" },
  { id: "invalid", latitude: 44.81, longitude: 20.46, address: "Old invalidated point" },
];
const withAddresses = enrichEventMapCoordinates(originalEvents, venues, reviewedLocations);
assert.equal(withAddresses[0].venueLocation, "Verified venue address", "A reviewed address must match the exact current venue ID and coordinate pair.");
assert.equal(withAddresses[1].venueLocation, originalEvents[1].venueLocation, "A changed longitude must invalidate the prior reviewed address.");
assert.equal(withAddresses[2].venueLocation, originalEvents[2].venueLocation, "Unbound events must not acquire an address from the reviewed directory.");
assert.equal(withAddresses[6].venueLocation, originalEvents[6].venueLocation, "Invalid current coordinates must not authorize an old reviewed address.");
assert.deepEqual(originalEvents, originalSnapshot, "Reviewed address enrichment must not mutate persisted events.");

const projectedEvents = [
  makeEvent({ _id: "reviewed", venueLatitude: 44.82, venueLongitude: 20.47, venueLocation: "Current address" }),
  makeEvent({ _id: "moved", venueLatitude: 44.82, venueLongitude: 20.48, venueLocation: "Updated address" }),
  makeEvent({ _id: "removed", venueLatitude: undefined, venueLongitude: undefined }),
  makeEvent({ _id: "unbound", venueId: undefined, venueLatitude: 44.82, venueLongitude: 20.47 }),
  makeEvent({ _id: "other-branch", venueId: "branch-two", venueLatitude: 44.82, venueLongitude: 20.47 }),
  makeEvent({ _id: "invalid", venueLatitude: NaN, venueLongitude: 20.47 }),
];
const projectedSnapshot = structuredClone(projectedEvents);
const projectedAddresses = attachReviewedEventMapAddresses(projectedEvents, reviewedLocations);
for (const address of ["Čumićevo sokače 5, Beograd", "Savski kej bb, Novi Beograd", "Karađorđeva 2-4, Beton hala, Beograd"]) {
  const current = { ...projectedEvents[0], venueLocation: address };
  assert.equal(attachReviewedEventMapAddresses([current], reviewedLocations)[0].venueLocation, address,
    "A reviewed map point cannot replace the current street number at unchanged coordinates.");
}
for (const incomplete of [undefined, "Belgrade", "Beograd 11000"]) {
  const current = { ...projectedEvents[0], venueLocation: incomplete };
  assert.equal(attachReviewedEventMapAddresses([current], reviewedLocations)[0].venueLocation, "Verified venue address");
}
assert.equal(projectedAddresses[0].venueLocation, "Verified venue address",
  "An exact projected venue ID and coordinate pair may retain its reviewed address without a full directory read.");
assert.equal(projectedAddresses[1].venueLocation, "Updated address",
  "A moved point must retain the current address rather than a prior reviewed point's address.");
for (const index of [2, 3, 4, 5]) {
  assert.deepEqual(projectedAddresses[index], projectedEvents[index],
    "Missing/invalid coordinates, unbound venue names and different branch IDs cannot acquire reviewed location facts.");
}
assert.deepEqual(projectedEvents, projectedSnapshot, "Address display projection must not mutate loaded events.");
assert.deepEqual(
  projectedAddresses.map((event) => [event.venueLatitude, event.venueLongitude]),
  projectedEvents.map((event) => [event.venueLatitude, event.venueLongitude]),
  "Reviewed snapshots must never add, replace or restore map coordinates.",
);

for (const [latitude, longitude] of [
  [undefined, undefined], [44.8, undefined], [undefined, 20.4], [NaN, 20.4],
  [44.8, Infinity], [91, 20.4], [-91, 20.4], [44.8, 181], [44.8, -181],
  [0, 0], ["44.8", "20.4"], [null, null],
]) {
  const event = makeEvent({ venueLatitude: latitude, venueLongitude: longitude });
  const map = buildEventMapData([event]);
  assert.equal(map.locations.length, 0, `Do not invent a marker for ${latitude}, ${longitude}.`);
  assert.deepEqual(map.unmappedEvents, [event], "Events with no valid map point must remain discoverable.");
}
for (const [latitude, longitude] of [[90, 180], [-90, -180], [0, 20.4], [44.8, 0]]) {
  assert.equal(buildEventMapData([makeEvent({ venueLatitude: latitude, venueLongitude: longitude })]).locations.length, 1);
}

const lineup = [
  makeEvent({ _id: "late", title: "Late set", time: "23:30", venueLocation: "Main Street 1" }),
  makeEvent({ _id: "unknown", time: "TBD", title: "Unannounced start" }),
  makeEvent({ _id: "earlier", time: "20:00", venue: "Same Brand Original Name" }),
  makeEvent({ _id: "midnight", time: "00:30" }),
  makeEvent({ _id: "explicit-unknown", timeStatus: "unknown", displayTimeStart: "19:00", time: "19:00" }),
  makeEvent({ _id: "range", time: "21:00-02:00" }),
  makeEvent({ _id: "other-branch", venueId: "branch-two", venueLatitude: 44.83, venueLongitude: 20.48 }),
  makeEvent({ _id: "stale-physical-point", venueLatitude: 44.84, venueLongitude: 20.49 }),
  makeEvent({ _id: "idless-a", venueId: undefined, venue: "  Legacy  Venue  " }),
  makeEvent({ _id: "idless-b", venueId: undefined, venue: "legacy venue" }),
  makeEvent({ _id: "same-name-other-point", venueId: undefined, venue: "legacy venue", venueLatitude: 44.85 }),
  makeEvent({ _id: "same-name-other-id", venueId: "another-id", venue: "legacy venue" }),
  makeEvent({ _id: "no-location", venueLatitude: undefined }),
];
const mapData = buildEventMapData(lineup);
assert.equal(mapData.locations.length, 6, "Different canonical IDs and physical points must retain distinct markers.");
const sharedVenue = mapData.locations.find((location) => location.venueId === "branch-one" && location.latitude === 44.81);
assert.deepEqual(
  sharedVenue.events.map((event) => event._id),
  ["midnight", "earlier", "range", "late", "explicit-unknown", "unknown"],
  "One venue marker must expose the full lineup in time order, including midnight and unknown starts last.",
);
assert.equal(sharedVenue.address, "Main Street 1");
assert.deepEqual(
  mapData.locations.find((location) => location.venueId === null && location.latitude === 44.81).events.map((event) => event._id),
  ["idless-a", "idless-b"],
  "Unbound events may share a marker only when both the normalized venue label and coordinate pair match.",
);
assert.deepEqual(mapData.unmappedEvents.map((event) => event._id), ["no-location"]);
assert.deepEqual(
  buildEventMapData([...lineup].reverse()),
  mapData,
  "Marker and lineup order must be stable regardless of incoming event order.",
);
assert.deepEqual(buildEventMapData([]), { locations: [], unmappedEvents: [] });

const belgradeNames = [
  makeEvent({ _id: "upper", venueId: "A", venue: "SAKURA RESTORAN", title: "Night" }),
  makeEvent({ _id: "lower", venueId: "a", venue: "Sakura restoran", title: "Night" }),
  makeEvent({ _id: "sh", venueId: "sh", venue: "ŠAKAL | Tequila & Mezcal Bar", title: "Šakal" }),
  makeEvent({ _id: "s", venueId: "sh", venue: "ŠAKAL | Tequila & Mezcal Bar", title: "Sakura" }),
];
for (const rows of [belgradeNames, [...belgradeNames].reverse()]) {
  const locations = buildEventMapData(rows).locations;
  assert.deepEqual(locations.map(({ venueId }) => venueId), ["A", "a", "sh"],
    "Map pins use Serbian alphabetical order and stable IDs for equivalent names on server and client.");
  assert.deepEqual(locations[2].events.map(({ _id }) => _id), ["s", "sh"],
    "Tied event times use the same Serbian alphabetical order as their venues.");
}

const overnightHours = {
  hoursJson: JSON.stringify({
    generatedAt: "2026-10-16T12:00:00.000Z",
    source: "manual",
    timezone: "Europe/Belgrade",
    version: 1,
    weekly: [{ day: 5, closed: false, windows: [{ day: 5, start: "18:00", end: "04:00", spansNextDay: true }] }],
  }),
};
const openNowEvents = [
  makeEvent({ _id: "ongoing", date: "2026-10-16", time: "22:00", venueHours: overnightHours }),
  makeEvent({ _id: "ended", date: "2026-10-16", time: "22:00-01:00", venueHours: overnightHours }),
  makeEvent({ _id: "no-start", date: "2026-10-16", time: "TBD", venueHours: overnightHours }),
  makeEvent({ _id: "future", date: "2026-10-18", time: "22:00", venueHours: overnightHours }),
  makeEvent({ _id: "unknown-hours", date: "2026-10-16", time: "TBD" }),
];
for (const event of openNowEvents) {
  const original = structuredClone(event);
  for (const state of [undefined, "active", "possible"]) {
    const row = projectMapEvent(event, state);
    assert.deepEqual(row.mapTime, resolveEventTimePresentation(event, { inferEnd: !state }));
    assert.deepEqual(row.popupTime ?? row.mapTime, resolveEventTimePresentation(event, { inferEnd: state !== "possible" }));
    assert.deepEqual(guestEventSnapshot(row), guestEventSnapshot(event));
    assert.ok(!Object.hasOwn(row, "venueHours") && !Object.hasOwn(row, "instagramPostUrl"));
  }
  assert.deepEqual(event, original);
}
function mapNow(events, instant) {
  return selectOutingEvents(events, getEventMapView(Date.parse(instant), undefined, "now")).events;
}
{
  const date = "2026-10-16";
  const events = [
    makeEvent({ _id: "ended", date, time: "14:00-16:00" }),
    makeEvent({ _id: "no-hours", date, time: undefined }),
    makeEvent({ _id: "only-start", date, time: "15:00" }),
    makeEvent({ _id: "only-end", date, time: "do 16:01" }),
  ];
  const instant = "2026-10-16T16:00:00+02:00";
  const filtered = selectOutingEvents(events, getEventMapView(Date.parse(instant)));
  assert.deepEqual(filtered.events.map(event => event._id), ["no-hours", "only-start", "only-end"],
    "The default daytime map excludes an event at its ending and keeps one ending a minute later.");
  assert.deepEqual(filtered.events, mapNow(events, instant));
  assert.equal(filtered.refreshAt, Date.parse("2026-10-16T16:01:00+02:00"));
  const full = selectOutingEvents(events, getEventMapView(Date.parse(instant), date, "all"));
  assert.deepEqual(full.events, events, "Opting out restores the full date during the day.");
  assert.equal(full.openNowStates.size, 0);
}
{
  const hours = end => ({ hoursJson: overnightHours.hoursJson.replace("04:00", end) });
  const events = [
    ...openNowEvents,
    makeEvent({ _id: "boundary", venueId: "closes-0100", date: "2026-10-16", venueHours: hours("01:00") }),
    makeEvent({ _id: "late", venueId: "closes-0101", date: "2026-10-16", venueHours: hours("01:01") }),
    makeEvent({ _id: "after-midnight", date: "2026-10-17", time: "00:30", venueHours: overnightHours }),
    makeEvent({ _id: "matinee", date: "2026-10-16", time: "14:30", venueHours: overnightHours }),
    makeEvent({ _id: "end-only", date: "2026-10-16", venueLatitude: undefined, time: "do 01:01" }),
    makeEvent({ _id: "end-at-one", date: "2026-10-16", time: undefined, displayTimeEnd: "01:00" }),
  ];
  const ids = ["ongoing", "no-start", "unknown-hours", "late", "after-midnight", "matinee", "end-only"];
  for (const instant of ["2026-10-16T23:31:00+02:00", "2026-10-17T00:01:00+02:00", "2026-10-17T01:00:59+02:00"]) {
    const filtered = selectOutingEvents(events, getEventMapView(Date.parse(instant))).events;
    assert.deepEqual(filtered.map(event => event._id), ids,
      "Both programme and venue endings must be past 01:00. Earlier starts and incomplete hours remain eligible.");
    assert.deepEqual(mapNow(events, instant), filtered);
    const { locations, unmappedEvents } = buildEventMapData(filtered);
    assert.deepEqual(locations.map(location => location.venueId).sort(), ["branch-one", "closes-0101"]);
    assert.deepEqual(unmappedEvents.map(event => event._id), ["end-only"]);
    assert.equal(locations.flatMap(location => location.events).length + unmappedEvents.length, filtered.length);
  }
  assert.deepEqual(mapNow(events, "2026-10-17T01:01:00+02:00").map(event => event._id),
    ["ongoing", "no-start", "unknown-hours", "after-midnight", "matinee"],
    "Once past 01:00 both known endings expire exactly at closing.");
}
const filteredOpenEvents = mapNow(openNowEvents, "2026-10-17T00:00:00Z");
assert.deepEqual(filteredOpenEvents.map((event) => event._id), ["ongoing", "no-start", "unknown-hours"],
  "The map excludes expired programmes and retains unannounced hours.");
assert.deepEqual(buildEventMapData(filteredOpenEvents).locations[0].events.map((event) => event._id).sort(), ["no-start", "ongoing", "unknown-hours"],
  "Pins and popups must use the same filtered event set as the map lineup.");
assert.deepEqual(mapNow(openNowEvents, "2026-10-17T02:00:00Z").map((event) => event._id), ["unknown-hours"],
  "At a venue's exact closing time only the event with unknown hours remains.");
assert.deepEqual(mapNow(openNowEvents, "2026-10-17T05:00:00Z"), [],
  "Closed venues and previous outings stay excluded in the next nightlife day.");
assert.deepEqual(selectOutingEvents(openNowEvents, getEventMapView(Date.parse("2026-10-18T12:00:00Z"), "2026-10-16")).events,
  openNowEvents.filter((event) => event.date === "2026-10-16"),
  "Date browsing must retain its complete lineup when Open now is off.");

const beforeStart = [makeEvent({ _id: "later-tonight", date: "2026-10-16", time: "22:00", venueHours: overnightHours })];
assert.deepEqual(mapNow(beforeStart, "2026-10-16T18:00:00Z"), beforeStart,
  "An open venue qualifies for the current outing before its event's announced start.");

const mondayAfterMidnight = Date.parse("2026-10-19T02:00:00+02:00");
const sundayVenueHours = {
  hoursJson: JSON.stringify({
    generatedAt: "2026-10-16T12:00:00.000Z", source: "manual", timezone: "Europe/Belgrade", version: 1,
    weekly: [{ day: 0, closed: false, windows: [{ day: 0, start: "20:00", end: "05:00", spansNextDay: true }] }],
  }),
};
assert.deepEqual(selectOutingEvents([
  makeEvent({ _id: "sunday-night", date: "2026-10-18", time: "22:00-05:00", venueHours: sundayVenueHours }),
  makeEvent({ _id: "monday-start", date: "2026-10-19", time: "01:00-03:01", venueHours: sundayVenueHours }),
  makeEvent({ _id: "range-without-hours", date: "2026-10-18", time: "22:00-05:00" }),
], getEventMapView(mondayAfterMidnight, undefined, "now")).events
  .map((event) => event._id), ["sunday-night", "monday-start", "range-without-hours"],
"The previous display day retains both overnight and current-civil starts, including missing venue hours.");

console.log("Event map QA passed.");
