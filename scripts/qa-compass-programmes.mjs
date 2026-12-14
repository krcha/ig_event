import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { buildRecentVenueMusicProfile, projectCompassPlaces, selectCompassProgramme } from "../lib/travel/compass-projection.ts";
import { compassCandidates, compassPlaceAt, eventStartedBy, eventEndedBeforeArrival, getCompassGenres, getCompassMusicBasis, matchesVibe } from "../lib/travel/compass.ts";
import { MUSIC_GENRES } from "../lib/taxonomy/event-discovery.ts";
import { CLOSE_MUSIC_GENRE_PAIRS, CONTRASTING_MUSIC_GENRE_PAIRS } from "../lib/taxonomy/music-genre-relations.ts";
import { haversineMeters } from "../lib/travel/location.ts";

const now = Date.parse("2026-11-17T20:00:00Z");
const hoursJson = JSON.stringify({ version: 1, timezone: "Europe/Belgrade", source: "manual", generatedAt: "2026-11-17T00:00:00Z", weekly: Array.from({ length: 7 }, (_, day) => ({ day, closed: false, windows: [{ day, start: "16:00", end: "04:00", spansNextDay: true }] })) });
const venue = (id, latitude = 44.815) => ({ _id: id, name: id, instagramHandle: id, latitude, longitude: 20.46, hoursJson, hoursSource: "manual", hoursTimezone: "Europe/Belgrade" });
const event = (id, genres, { date = "2026-11-17", time = "20:00", venueId = "source", category = "party", ...rest } = {}) => ({
  _id: id, title: id, date, time, venueId, venue: venueId, artists: ["Actual billed artist"], eventType: "party",
  timeStatus: "confirmed", timeSource: "caption", status: "approved", createdAt: now - 1, updatedAt: now - 1,
  eventTaxonomy: { primaryCategory: category, categories: [category], genres, formats: [] }, ...rest,
});
const sourceEvent = event("House now", ["house"], { time: "20:00–22:00" });
const lateEvent = event("Rock later", ["rock"], { time: "23:00–04:00" });
const endedEvent = event("Jazz ended", ["jazz-blues"], { time: "17:00–19:00" });
assert.equal(selectCompassProgramme([lateEvent, endedEvent, sourceEvent], now)._id, sourceEvent._id);
for (const metadata of [{ timeSource: "unknown" }, { timeStatus: undefined }, { timeEvidenceKind: "doors_open_only" },
  { timeEvidenceKind: "unreadable" }, { timeEvidenceKind: "not_stated" }]) {
  const current = { ...sourceEvent, ...metadata };
  const later = { ...lateEvent, ...metadata };
  assert.equal(selectCompassProgramme([current], now), undefined);
  const rejected = projectCompassPlaces([venue("source")], [current, later], now)[0];
  assert.equal(rejected.event, undefined);
  assert.equal(rejected.otherProgrammes, undefined);
  assert.equal(compassPlaceAt(rejected, now + 135 * 60_000).event, undefined);
}
const original = JSON.stringify([sourceEvent, lateEvent, endedEvent]);
let places = projectCompassPlaces([venue("source")], [lateEvent, endedEvent, sourceEvent], now);
assert.deepEqual(getCompassGenres(places[0]), ["house"], "A later lineup must not pollute the current programme.");
assert.equal(places[0].event.title, "House now");
assert.equal(getCompassMusicBasis(places[0]), "programme");
assert.equal(JSON.stringify([sourceEvent, lateEvent, endedEvent]), original, "Projection cannot mutate stored/public source objects.");
const futureOnly = projectCompassPlaces([venue("source")], [lateEvent], now)[0];
assert.deepEqual(getCompassGenres(futureOnly), [], "A future bill does not describe the current venue music.");

const history = [
  event("past-1", ["house"], { date: "2026-11-16" }),
  event("past-2", ["house"], { date: "2026-11-15" }),
  event("past-3", ["techno"], { date: "2026-11-14" }),
];
assert.equal(buildRecentVenueMusicProfile(history.slice(0, 2), now), undefined);
assert.equal(buildRecentVenueMusicProfile([history[0], history[0], history[0]], now), undefined, "Duplicates are not independent nights.");
const recent = buildRecentVenueMusicProfile(history, now);
assert.equal(recent.basis, "recent");
assert.equal(recent.eventCount, 3);
assert.deepEqual(recent.sources.map(row => row.eventId), ["past-1", "past-2", "past-3"]);
assert.equal(buildRecentVenueMusicProfile(history.map(row => ({ ...row, date: "2026-10-01" })), now), undefined);
assert.equal(buildRecentVenueMusicProfile([...history.slice(0, 2), event("unknown-1", [], { date: "2026-11-13" }), event("unknown-2", [], { date: "2026-11-12" })], now), undefined,
  "Unknown nights count against the coverage of a typical profile.");
places = projectCompassPlaces([venue("source"), venue("other")], [...history, sourceEvent], now);
assert.deepEqual(getCompassGenres(places[0]), ["house"], "Current programme evidence overrides the historical context.");
assert.deepEqual(getCompassGenres(places[1]), [], "Canonical venue IDs isolate profiles.");
const historicalSource = projectCompassPlaces([venue("source")], history, now)[0];
assert.equal(getCompassMusicBasis(historicalSource), "recent");
assert.equal(historicalSource.event, undefined);
assert.ok(getCompassGenres(historicalSource).includes("house"));
const futureWithHistory = projectCompassPlaces([venue("source")], [...history, lateEvent], now)[0];
assert.equal(getCompassMusicBasis(futureWithHistory), "recent");
assert.ok(!getCompassGenres(futureWithHistory).includes("rock"));
const knownNonMusic = projectCompassPlaces([venue("source")], [...history, event("Film now", [], { category: "culture" })], now)[0];
assert.deepEqual(getCompassGenres(knownNonMusic), [], "An announced film cannot inherit past music.");
assert.equal(getCompassMusicBasis(knownNonMusic), "programme");
const estimated = projectCompassPlaces([venue("source")], [event("estimated", ["house"], { performerGenreResearch: { estimated: true, sources: [] } })], now)[0];
assert.equal(estimated.musicProfile.evidence, "estimate");
const researched = projectCompassPlaces([venue("source")], [event("researched", ["house"], { performerGenreResearch: { sources: [{ performer: "Actual billed artist", url: "https://example.com/artist" }] } })], now)[0];
assert.equal(researched.musicProfile.evidence, "research");

const currentCandidates = projectCompassPlaces([venue("near", 44.816), venue("far", 44.82)], [
  event("near-rock", ["rock"], { venueId: "near" }), event("far-rock", ["rock"], { venueId: "far" }),
], now);
const origin = { latitude: 44.815, longitude: 20.46 };
assert.deepEqual(compassCandidates(currentCandidates.reverse(), historicalSource, origin, "different", now).map(place => place.id), ["near", "far"]);
assert.equal(matchesVibe(historicalSource, currentCandidates[0], "different"), true);
assert.equal(compassCandidates([{ ...currentCandidates[0], musicProfile: { ...currentCandidates[0].musicProfile, basis: "recent" } }], historicalSource, origin, "different", now).length, 0,
  "Historical context alone cannot establish a destination's current programme.");
assert.equal(compassCandidates([{ ...currentCandidates[0], event: { ...currentCandidates[0].event, time: "23:00" } }], historicalSource, origin, "different", now).length, 0);
const hybrid = { ...currentCandidates[0], musicProfile: { ...currentCandidates[0].musicProfile, genres: ["house", "rock"] } };
assert.equal(matchesVibe(historicalSource, hybrid, "different"), false, "A mixed programme is not completely contrasting.");
const nearbyOnly = projectCompassPlaces([venue("nearby-only", 44.816)], [], now)[0];
assert.deepEqual(compassCandidates([nearbyOnly], historicalSource, origin, "nearby", now).map(place => place.id), ["nearby-only"]);
const minute = 60_000;
const bill = (id, genres, category = "party", overrides = {}) => event(id, genres, { venueId: id, category, ...overrides });
const lineup = [
  bill("fallback", [], "other", { eventTaxonomy: undefined, eventType: "event" }),
  bill("house", ["house"]), bill("techno", ["techno"]), bill("rock", ["rock"], "live"),
  bill("mixed", ["house", "rock"]), bill("unknown", []), bill("film", [], "culture"),
  bill("expires", ["rock"]), bill("unknown-time", ["rock"], "party", { timeStatus: "unknown" }),
  bill("inferred", ["rock"], "party", { timeStatus: "inferred" }),
];
const projected = projectCompassPlaces([venue("source"), ...lineup.map((row, index) => ({
  ...venue(row.venueId, origin.latitude + (index + 1) * .0004),
  ...(row.venueId === "expires" ? { hoursExpiresAt: now + minute } : {}),
}))], [sourceEvent, lateEvent, ...lineup], now);
const byId = Object.fromEntries(projected.map(place => [place.id, place]));
const select = (vibe, instant, set = projected, routes) =>
  compassCandidates([...set].reverse(), byId.source, origin, vibe, instant, routes).map(place => place.id);
assert.deepEqual(select("same", now), ["house", "techno"]);
assert.deepEqual(select("different", now), ["rock", "film"]);
assert.equal(matchesVibe(byId.fallback, byId.rock, "different"), false);
assert.equal(matchesVibe(byId.fallback, byId.fallback, "same"), false);
assert.equal(matchesVibe(byId.film, byId.rock, "different"), true);
assert.equal(matchesVibe(byId.fallback, byId.film, "different"), false);
assert.deepEqual(select("nearby", now, [byId.source, byId.fallback, nearbyOnly]), ["fallback", "nearby-only"]);
for (const time of [now + 60 * minute, now + 90 * minute]) {
  assert.equal(compassPlaceAt(byId.source, time).event, undefined);
  assert.deepEqual(select("same", time), []);
  assert.deepEqual(select("different", time), []);
}
const late = now + 135 * minute;
assert.equal(compassPlaceAt(byId.source, late).event.id, lateEvent._id);
assert.deepEqual(select("same", late), ["rock"]);
assert.deepEqual(select("different", late), ["house", "techno", "film"]);
assert.deepEqual(select("same", Date.parse("2026-11-17T23:30:00Z")), ["rock"]);
assert.deepEqual(select("same", Date.parse("2026-11-18T06:00:00Z")), []);
assert.equal(eventStartedBy({ date: "2026-11-17" }, now), false);
assert.equal(eventStartedBy({ date: "2026-03-29", time: "02:30" }, Date.parse("2026-03-29T02:00Z")), false);
for (const [time, ended] of [["00:31", false], ["01:05", false], ["01:30", true]]) {
  assert.equal(eventEndedBeforeArrival({ date: "2026-10-24", time: "21:00-02:30" }, Date.parse(`2026-10-25T${time}Z`)), ended);
}

const house = byId.house;
const until = time => ({ ...house, event: { ...house.event, time: `20:00-${time}` } });
const route = { origin, mode: "foot", distance: 450, expiresAt: now + 5 * minute };
const rerank = change => select("same", now, [until("21:06"), byId.techno], new Map([["house", { ...route, ...change }]]));
assert.deepEqual(select("same", now, [until("21:02")]), [], "Exact two-minute arrival misses the end.");
assert.deepEqual(select("same", now, [until("21:06")]), ["house"]);
assert.deepEqual(rerank({}), ["techno"], "The requested route reaches the first show at its end.");
assert.deepEqual(rerank({ expiresAt: now }), ["house", "techno"]);
assert.deepEqual(rerank({ mode: "car" }), ["house", "techno"]);
assert.deepEqual(rerank({ origin: { ...origin, latitude: origin.latitude + .001 } }), ["house", "techno"]);
const withHours = shifts => ({ ...house, hours: { ...house.hours, hoursJson: JSON.stringify({
  ...JSON.parse(hoursJson), weekly: [{ day: 2, closed: false, windows: shifts.map(([start, end]) => ({ day: 2, start, end })) }],
}) } });
assert.deepEqual(select("same", now, [withHours([["18:00", "21:02"]])]), []);
assert.deepEqual(select("same", now, [withHours([["18:00", "21:03"]])]), ["house"]);
assert.deepEqual(select("same", now, [withHours([["18:00", "21:01"], ["21:02", "23:00"]])]), []);
assert.deepEqual(select("same", now, [{ ...house, hours: { ...house.hours, hoursExpiresAt: now + 2 * minute } }]), []);
const handover = { ...house, otherProgrammes: [{ ...byId.rock.event, time: "21:01" }] };
assert.deepEqual(select("same", now, [handover]), []);
assert.deepEqual(select("different", now, [handover]), [], "Do not borrow the next show.");
assert.deepEqual(select("different", now + minute, [handover]), ["house"]);

const sample = (length, supported) => Array.from({ length }, (_, i) => event(String(i), i < supported ? ["house"] : [], {
  date: new Date(now - (i + 1) * 86_400_000).toISOString().slice(0, 10),
}));
for (const [length, minimum] of [[3, 2], [4, 3], [11, 8], [12, 8], [13, 8]]) {
  assert.equal(buildRecentVenueMusicProfile(sample(length, minimum - 1), now), undefined);
  assert.equal(buildRecentVenueMusicProfile(sample(length, minimum), now)?.eventCount, minimum);
}
assert.equal(buildRecentVenueMusicProfile(sample(3, 3), now, true), undefined);
assert.equal(buildRecentVenueMusicProfile(sample(11, 11), now, true), undefined);
assert.equal(buildRecentVenueMusicProfile(sample(12, 8), now, true)?.eventCount, 8);
const boundary = sample(3, 2);
boundary[2].date = "2026-10-18";
const emptySameNight = { ...boundary[2], date: boundary[0].date };
assert.deepEqual(buildRecentVenueMusicProfile([emptySameNight, ...boundary], now).sources.map(row => row.eventId), ["0", "1"]);
boundary[2].date = "2026-10-17";
assert.equal(buildRecentVenueMusicProfile(boundary, now), undefined);

const edge = (pairs, a, b) => pairs.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
const genrePlaces = projectCompassPlaces(MUSIC_GENRES.map(({ key }) => venue(key)),
  MUSIC_GENRES.map(({ key }) => bill(key, [key])), now);
for (const source of genrePlaces) for (const vibe of ["same", "different"]) {
  const targets = genrePlaces.map(place => ({ ...place, id: `${place.id}-target` }));
  const expected = MUSIC_GENRES.filter(({ key }) => vibe === "same"
    ? key === source.id || edge(CLOSE_MUSIC_GENRE_PAIRS, source.id, key)
    : edge(CONTRASTING_MUSIC_GENRE_PAIRS, source.id, key));
  assert.deepEqual(compassCandidates(targets, source, origin, vibe, now).map(row => row.event.id), expected.map(row => row.key));
}
const readSnapshot = async file => JSON.parse(await readFile(new URL(`../data/${file}.json`, import.meta.url), "utf8"));
const points = [
  ...(await readSnapshot("venue-coordinates-2026-10-15")).venues,
  ...(await readSnapshot("venue-enrichment-reviewed-2026-10-17")).coordinates,
];
const directory = [...new Map(points.map(point => [point.id, point])).values()].map(({ latitude, longitude }, i) =>
  ({ ...venue(String(i), latitude), longitude }));
const simulated = projectCompassPlaces(directory, directory.map(({ _id }, i) =>
  bill(_id, [i % 2 ? "rock" : "house"], "party", { time: "20:00-04:00" })), now);
assert.equal(simulated.length, directory.length);
const total = { same: 0, different: 0 };
for (const vibe of ["same", "different"]) {
  const reached = new Set();
  for (const start of simulated) {
    const expected = simulated.filter(target => target.id !== start.id &&
      (Number(start.id) % 2 === Number(target.id) % 2) === (vibe === "same"))
      .sort((a, b) => haversineMeters(start, a) - haversineMeters(start, b)).map(row => row.id);
    const actual = compassCandidates(simulated, start, start, vibe, now).map(row => row.id);
    assert.deepEqual(actual, expected);
    total[vibe] += actual.length;
    actual.forEach(id => reached.add(id));
  }
  assert.equal(reached.size, simulated.length);
}
console.log("Compass programme QA passed with synthetic hours and shows on", simulated.length, "historical locations.", total);
