import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { CLOSE_MUSIC_GENRE_PAIRS, CONTRASTING_MUSIC_GENRE_PAIRS } from "../lib/taxonomy/music-genre-relations.ts";
import { haversineMeters } from "../lib/travel/location.ts";
import { attachOutingProgrammes, getCompassView, requestOutingPart } from "../lib/travel/outing-request.ts";
import { groupPublicVenueProfiles } from "../lib/venues/public-venue-groups.ts";
import { compactCompassHoursJson } from "../lib/venues/venue-hours-cache.ts";
import { MUSIC_GENRES, getEventDiscoveryTaxonomy } from "../lib/taxonomy/event-discovery.ts";
import { sortPublicEventsByDateVenueTimeTitle } from "../lib/events/public-event-sort.ts";
import { buildRecentVenueMusicProfile, projectCompassPlaces, projectOutingDirectory, projectOutingProgrammes, selectCompassProgramme } from "../lib/travel/compass-projection.ts";
import { openPlacesByDistance, compassCandidates, compassPlaceAt, eventStartedBy, eventEndedBeforeArrival, getCompassGenres, getCompassMusicBasis, getCompassSourceAt, getCompassSourceProgrammes, matchesVibe } from "../lib/travel/compass.ts";

const now = Date.parse("2026-11-17T20:00:00Z");
const hoursJson = JSON.stringify({ version: 1, timezone: "Europe/Belgrade", source: "manual", generatedAt: "2026-11-17T00:00:00Z", weekly: Array.from({ length: 7 }, (_, day) => ({ day, closed: false, windows: [{ day, start: "16:00", end: "04:00", spansNextDay: true }] })) });
const venue = (id, latitude = 44.815) => ({ _id: id, name: id, instagramHandle: id, latitude, longitude: 20.46, hoursJson, hoursSource: "manual", hoursTimezone: "Europe/Belgrade" });
const event = (id, genres, { date = "2026-11-17", time = "20:00", venueId = "source", category = "party", ...rest } = {}) => ({
  _id: id, title: id, date, time, venueId, venue: venueId, artists: ["Actual billed artist"], eventType: "party",
  timeStatus: "confirmed", timeSource: "caption", status: "approved", createdAt: now - 1, updatedAt: now - 1,
  eventTaxonomy: { primaryCategory: category, categories: [category], genres, formats: [] }, ...rest,
});
{
  const vinyl = "k17bp4t9435fgrfxkbpjb7ax3h897rjd";
  const night = Date.parse("2026-12-30T02:50:00+01:00");
  const origin = { latitude: 44.817, longitude: 20.46 };
  const room = { ...venue("main"), aliasVenueIds: [vinyl],
    hoursJson: JSON.stringify({ ...JSON.parse(hoursJson), weekly: [], eventOnly: true }) };
  const row = event("j571yxqmv696a9x2ys9j8yq6j18kntah", ["house"],
    { venueId: vinyl, time: undefined, timeStatus: "unknown", date: "2026-12-29" });
  const attached = attachOutingProgrammes(projectOutingDirectory([room]), projectOutingProgrammes([row], night));
  assert.equal(attached[0].programmes.length, 0, "A reviewed window must not invent a programme start.");
  const [club] = openPlacesByDistance(attached, undefined, origin, night, new Map());
  assert.equal(club.hoursLabel, "03:00");
  assert.equal(club.estimatedHours, true);
  assert.equal(openPlacesByDistance(attached, undefined, origin, night + 600000, new Map()).length, 0);
  const posted = { ...row, time: "21:00–05:00", timeStatus: "confirmed" };
  const [special] = openPlacesByDistance(attachOutingProgrammes(projectOutingDirectory([room]),
    projectOutingProgrammes([posted], night)), undefined, origin, night, new Map());
  assert.equal(special.hoursLabel, "05:00");
  assert.ok(!special.estimatedHours);
}
const regionalVenues = [
  { ...venue("hall"), location: "9. brigade 10, Niš", latitude: 43.31673, longitude: 21.90773 },
  { ...venue("books"), location: "Bulevar Mihajla Pupina 6, Novi Sad", latitude: 45.25312, longitude: 19.84506 },
  venue("bg"),
];
for (const [city, id] of [["nis", "hall"], ["novi-sad", "books"], ["belgrade", "bg"]]) {
  assert.deepEqual(projectOutingDirectory(regionalVenues, city).map(place => place.id), [id]);
}
assert.equal(projectOutingDirectory(regionalVenues, "all").length, 3);
assert.equal(projectOutingDirectory(regionalVenues, "sombor").length, 0);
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
  assert.deepEqual(rejected.programmes, []);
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
assert.equal(compassCandidates([{ ...currentCandidates[0], programmes: undefined, musicProfile: { ...currentCandidates[0].musicProfile, basis: "recent" } }], historicalSource, origin, "different", now).length, 0,
  "Historical context alone cannot establish a destination's current programme.");
assert.equal(compassCandidates([{ ...currentCandidates[0], programmes: undefined, event: { ...currentCandidates[0].event, time: "23:00" } }], historicalSource, origin, "different", now).length, 0);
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
  bill("mismatched", ["rock"]), bill("unknown-time", ["rock"], "party", { timeStatus: "unknown" }),
  bill("inferred", ["rock"], "party", { timeStatus: "inferred" }),
];
const providerHours = { hoursSource: "osm", hoursJson: hoursJson.replace('"manual"', '"osm"') };
const googleHours = { hoursSource: "google", hoursJson: hoursJson.replace('"manual"', '"google"') };
assert.deepEqual(projectOutingDirectory([{ ...venue("promoter"), category: "promoter" }]), []);
{
  const bam = { ...venue("bam"), instagramHandle: "bamclubbelgrade", name: "BAM Club", location: "Jevrejska 24, Beograd 11000", googlePlaceId: "google-bam" };
  const jazz = { ...bam, _id: "jazz", name: "Jazz Club BAM Belgrade", instagramHandle: "jazzclubbam", aliases: ["Bam Jazz"] };
  const alias = { ...bam, _id: "alt", name: "BAM CLUB BELGRADE", instagramHandle: "bamklub011", location: "Jevrejska 24, Beograd", googlePlaceId: undefined };
  const allProfiles = [alias, bam, jazz];
  const [grouped] = groupPublicVenueProfiles(allProfiles);
  assert.equal(grouped._id, "bam");
  assert.deepEqual(grouped.aliasVenueIds, ["jazz", "alt"]);
  assert.ok(grouped.aliases.includes("Bam Jazz") && grouped.aliases.includes("bamklub011"));
  assert.equal(grouped.hoursJson, bam.hoursJson);
  assert.equal(bam.aliases, undefined);
  assert.deepEqual(groupPublicVenueProfiles(allProfiles.reverse()), [grouped], "The chosen profile is independent of read order.");
  for (const patch of [
    { name: "A separate stage" }, { category: "promoter" }, { publicStatus: "hidden" },
    { location: "Other street 24" }, { latitude: 44.811 }, { googlePlaceId: "different" },
  ]) assert.equal(groupPublicVenueProfiles([bam, { ...jazz, ...patch }]).length, 2);
  const rooms = ["20/44", "Studio Stajga", "Bar44"].map(name => ({ ...venue(name), googlePlaceId: "shared", location: "Karađorđeva 44" }));
  assert.equal(projectOutingDirectory(rooms).length, 3, "Sharing a Google listing and a pin is insufficient.");
  const groupedPlaces = projectOutingDirectory(allProfiles);
  assert.equal(groupedPlaces.length, 1);
  assert.equal(groupedPlaces[0].id, bam._id);
  const bookings = [event("main-slot", ["house"], { venueId: bam._id }), event("alt-slot", ["rock"], { venueId: alias._id })];
  const full = projectCompassPlaces(allProfiles, bookings, now);
  assert.deepEqual(full[0].programmes.map(item => item.id), ["main-slot", "alt-slot"]);
  const [combined] = attachOutingProgrammes(groupedPlaces, [
    { venueId: bam._id, programmes: [full[0].programmes[0]] },
    { venueId: alias._id, programmes: full[0].programmes },
  ]);
  assert.deepEqual(combined.programmes, full[0].programmes, "An alias event survives the independent directory and programme requests exactly once.");
  const apex = { ...venue("apex"), location: "Strahinjića Bana 71", name: "APEX LAB Beograd", instagramHandle: "apexlab.beograd" };
  const lako = { ...apex, _id: "lako", name: "Lako → now APEX LAB", instagramHandle: "lako_lounge" };
  assert.deepEqual(groupPublicVenueProfiles([lako, apex])[0].aliasNames, [lako.name]);
  const sipaj = { ...venue("sipaj"), name: "SIPAJ, NE PITAJ", location: "Bulevar vojvode Mišića 11", instagramHandle: "sipajnepitajkafana" };
  assert.deepEqual(groupPublicVenueProfiles([sipaj, { ...sipaj, _id: "second", instagramHandle: "kafanasipajnepitaj" }])[0].aliasVenueIds, ["second"]);
}
const projected = projectCompassPlaces([venue("source"), ...lineup.map((row, index) => ({
  ...venue(row.venueId, origin.latitude + (index + 1) * .0004),
  ...(row.venueId === "mismatched" ? { ...providerHours, hoursSource: "google" } : {}),
}))], [sourceEvent, lateEvent, ...lineup], now);
const byId = Object.fromEntries(projected.map(place => [place.id, place]));
const select = (vibe, instant, set = projected, routes) =>
  compassCandidates([...set].reverse(), byId.source, origin, vibe, instant, routes).map(place => place.id);
assert.deepEqual(select("same", now), ["house", "techno"]);
assert.deepEqual(select("different", now), ["rock", "film"]);
const reasons = mode => compassCandidates(projected, byId.source, origin, mode, now)
  .map(({ id, recommendation }) => [id, recommendation.reason]);
assert.deepEqual(reasons("same"), [["house", "same-genre"], ["techno", "related-genre"]]);
assert.deepEqual(reasons("different"), [["rock", "contrast-genre"], ["film", "contrast-activity"]]);
for (const id of ["fallback", "mixed", "unknown", "unknown-time", "inferred"]) {
  const target = { ...byId[id], venueType: "kafana" };
  assert.deepEqual(compassCandidates([target], { ...byId.source, venueType: "club" }, origin, "different", now), []);
}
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
const until = time => ({ ...house, programmes: undefined, event: { ...house.event, time: `20:00-${time}` } });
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
assert.deepEqual(select("same", now, [{ ...house, hours: { ...house.hours, ...providerHours, hoursExpiresAt: now + 2 * minute } }]), ["house"]);
assert.deepEqual(select("same", now, [{ ...house, hours: { ...house.hours, ...googleHours, hoursExpiresAt: now + 2 * minute } }]), ["house"]);
assert.deepEqual(select("same", now, [{ ...house, hours: { ...house.hours, hoursExpiresAt: now - 1 } }]), ["house"]);
const handover = { ...house, programmes: [...house.programmes, { ...byId.rock.event, time: "21:01" }] };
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

const ljubavnica = { ...venue("k17dqbjstn1wtsxn9mhsj7d2h98gaw8p"), name: "Ljubavnica", instagramHandle: "ljubavnica_bar", category: "bar" };
const riddle = { ...venue("k177m0m9karm9rpygqnw7zayds8966ek", 44.817), name: "Riddle Bar", instagramHandle: "riddlebarbelgrade", category: "bar" };
const loro = { ...venue("k17a22381tkddgmwreq2rcqpr5896j00", 44.820), name: "Loro", instagramHandle: "lorobarbelgrade", category: "bar" };
const club = { ...venue("k17cp35s3e07ebpthy4m4trf01896hwv", 44.816), name: "20/44", instagramHandle: "20_44.nightclub", category: "club" };
const kafana = { ...venue("druga", 44.817), name: "Druga Kuća", location: "Karađorđeva 2", category: "restaurant/cafe" };
const genericBar = { ...venue("generic-bar", 44.8151), category: "bar" };
const cocktailWithTechno = { ...venue("cocktails-with-techno", 44.8155), category: "cocktail bar" };

const venueRows = [ljubavnica, riddle, loro, club, kafana, genericBar, cocktailWithTechno];
const unlisted = projectCompassPlaces(venueRows, [], now);
assert.deepEqual(compassCandidates(unlisted, unlisted[0], origin, "same", now), []);
assert.deepEqual(compassCandidates(unlisted, unlisted[0], origin, "different", now), []);
const venueDeck = projectCompassPlaces(venueRows, [
  ...[riddle, loro, kafana, genericBar].map(row => event(row.name + " tasting", [], { venueId: row._id, category: "food" })),
  event("techno at the cocktail bar", ["techno"], { venueId: cocktailWithTechno._id }),
], now);
const cocktailSource = getCompassSourceAt(venueDeck[0], now, "venue");
const cocktails = compassCandidates(venueDeck, cocktailSource, origin, "same", now);
assert.deepEqual(cocktails.map(place => place.name), ["Riddle Bar", "Loro"], "A nearby generic bar or busy techno programme cannot outrank a cocktail bar.");
assert.equal(cocktails[0].recommendation.reason, "same-venue-type");
assert.equal(cocktails[0].recommendation.basis, "venue");
assert.equal(cocktails[0].event.id, "Riddle Bar tasting");
assert.equal(cocktails[0].openNow, true);
assert.deepEqual(compassCandidates(venueDeck, cocktailSource, origin, "different", now)
  .find(place => place.id === kafana._id).recommendation, { score: 29, reason: "contrast-venue-type", basis: "venue", programmeTiming: undefined });

const houseAtClub = event("20/44 house set", ["house"], { venueId: club._id, time: "20:00–23:00" });
const folkAtKafana = event("Narodna muzika at Druga Kuća", ["folk"], { venueId: kafana._id });
const technoElsewhere = event("Techno set", ["techno"], { venueId: "near-techno" });
const houseElsewhere = event("House set", ["house"], { venueId: "far-house" });
const crossover = event("House and narodna crossover", ["house", "folk"], { venueId: "crossover" });
const electronicDeck = projectCompassPlaces([club, kafana, venue("near-techno", 44.816), venue("far-house", 44.82),
  { ...venue("crossover"), category: "kafana" }, venue("genre-only-folk", 44.8155)], [houseAtClub,
  folkAtKafana, technoElsewhere, houseElsewhere, crossover, event("Nearby folk", ["folk"], { venueId: "genre-only-folk" })], now);
const [electronicSource] = electronicDeck;
assert.deepEqual(compassCandidates(electronicDeck, electronicSource, origin, "same", now)
  .map(({ recommendation }) => recommendation.reason), ["related-genre", "same-genre"], "Eligible same-vibe choices are nearest first.");
assert.deepEqual(compassCandidates(electronicDeck, electronicSource, origin, "different", now)
  .map(({ recommendation }) => recommendation.reason), ["contrast-genre", "contrast-genre-and-venue"], "Distance ranks supported contrasts and crossover is excluded.");
assert.deepEqual(compassCandidates(venueDeck, getCompassSourceAt(electronicSource, now, "venue"), origin, "different", now)
  .find(place => place.name === "Druga Kuća").recommendation.reason, "contrast-venue-type");

const timbe = event("Timbe R&B and soul night", ["rnb-soul"], { venueId: "timbe", artists: ["Timbe"] });
const rnbDeck = projectCompassPlaces([venue("timbe"), venue("near-rap", 44.8155), venue("far-rnb", 44.819), venue("unknown-rnb-time", 44.8151)], [
  timbe, event("Rap night", ["hip-hop"], { venueId: "near-rap" }),
  event("Contemporary R&B", ["rnb-soul"], { venueId: "far-rnb" }),
  event("R&B without confirmed start time", ["rnb-soul"], { venueId: "unknown-rnb-time", timeStatus: "unknown" }),
], now);
const rnbResults = compassCandidates(rnbDeck, rnbDeck[0], origin, "same", now);
assert.deepEqual(rnbResults.map(place => place.id), ["near-rap", "far-rnb"]);
assert.ok(rnbResults.every(place => place.recommendation.programmeTiming === "at-arrival"));

const switchDeck = projectCompassPlaces([venue("source"), venue("switch", 44.818), venue("expired-hours", 44.818)], [sourceEvent,
  event("Old techno set", ["techno"], { venueId: "switch", time: "20:00–21:02" }),
  event("Folk on arrival", ["folk"], { venueId: "switch", time: "21:03–23:00" }),
], now);
Object.assign(switchDeck[2].hours, providerHours, { hoursExpiresAt: now + 60_000 });
assert.equal(compassCandidates(switchDeck, switchDeck[0], origin, "same", now).length, 0, "A compatible programme ending before arrival is unavailable.");
assert.deepEqual(compassCandidates(switchDeck, switchDeck[0], origin, "different", now), []);
assert.equal(compassCandidates(switchDeck, switchDeck[0], origin, "different", now + 3 * minute)[0].event.id, "Folk on arrival");
assert.deepEqual(compassCandidates(switchDeck, switchDeck[0], origin, "nearby", now).map(place => place.id).sort(), ["expired-hours", "switch"]);

const openingHoursJson = hoursJson.replaceAll('"start":"16:00"', '"start":"21:03"');
const openingDeck = projectCompassPlaces([venue("source"), { ...venue("opens-by-arrival", 44.818), hoursJson: openingHoursJson }], [sourceEvent,
  event("Techno from opening", ["techno"], { venueId: "opens-by-arrival", time: "21:03–23:00" }),
], now);
assert.deepEqual(compassCandidates(openingDeck, openingDeck[0], origin, "same", now), []);
assert.equal(compassCandidates(openingDeck, openingDeck[0], origin, "same", now + 3 * minute)[0].openNow, true);
assert.deepEqual(compassCandidates(openingDeck, openingDeck[0], origin, "nearby", now), []);

const overlapping = event("Another active programme", ["rock"], { time: "20:30–23:00" });
const [programmeOptions] = projectCompassPlaces([venue("source")], [sourceEvent, lateEvent, overlapping], now);
assert.deepEqual(getCompassSourceProgrammes(programmeOptions, now).map(programme => programme.id), [overlapping._id, sourceEvent._id]);
assert.deepEqual(getCompassGenres(getCompassSourceAt(programmeOptions, now)), ["rock"]);
assert.deepEqual(getCompassGenres(getCompassSourceAt(programmeOptions, now, { eventId: sourceEvent._id })), ["house"]);
assert.equal(getCompassSourceAt(programmeOptions, now, "venue").event, undefined);
assert.equal(getCompassSourceAt(programmeOptions, now, { eventId: lateEvent._id }).event, undefined);
assert.deepEqual(getCompassGenres(getCompassSourceAt(programmeOptions, Date.parse("2026-11-17T22:30:00Z"))), ["rock"]);

const beforeMidnight = Date.parse("2026-11-17T22:58:00Z");
const midnightDeck = projectCompassPlaces([club, venue("next-day", 44.818)], [houseAtClub,
  event("Techno after midnight", ["techno"], { venueId: "next-day", date: "2026-11-18", time: "00:01–03:00" }),
], beforeMidnight);
assert.equal(compassCandidates(midnightDeck, midnightDeck[0], origin, "same", beforeMidnight).length, 0,
  "The expired source programme should not carry its genre across midnight.");
const activeOvernightClub = { ...houseAtClub, time: "20:00–04:00" };
const midnightProgrammeDeck = projectCompassPlaces([club, venue("next-day", 44.818)], [activeOvernightClub,
  event("Techno after midnight", ["techno"], { venueId: "next-day", date: "2026-11-18", time: "00:01–03:00" }),
], beforeMidnight);
assert.deepEqual(compassCandidates(midnightProgrammeDeck, midnightProgrammeDeck[0], origin, "same", beforeMidnight), []);
assert.equal(compassCandidates(midnightProgrammeDeck, midnightProgrammeDeck[0], origin, "same", beforeMidnight + 3 * minute)[0].event.id, "Techno after midnight");
const lateProgramme = event("House until eight", ["house"], { venueId: "source", time: "23:00-08:00" });
const afterRollover = Date.parse("2026-11-18T06:15:00Z");
const lateDeck = projectCompassPlaces([venue("source")], [lateProgramme], afterRollover);
assert.equal(getCompassSourceAt(lateDeck[0], afterRollover).event?.id, "House until eight",
  "An explicit end time takes precedence over the morning outing rollover.");
assert.equal(getCompassSourceAt(lateDeck[0], Date.parse("2026-11-18T07:00:00Z")).event, undefined);
const testVenues = [club, kafana, venue("source"), venue("near-rock"), venue("far-house")];
const closure = { verified: true, status: "temporarily_closed", checkedAt: "2026-11-12T10:00:00Z", sourceUrls: ["https://example.com/venue"] };
const enrichedHours = JSON.stringify({ ...JSON.parse(hoursJson), raw: { operatingStatus: closure, result: { internal: "not used" } } });
testVenues.push({ ...venue("closed"), hoursJson: enrichedHours });
const sorted = sortPublicEventsByDateVenueTimeTitle([houseAtClub, folkAtKafana, sourceEvent, lateEvent, endedEvent,
  houseElsewhere, { ...event("sourced", ["rock"], { venueId: "near-rock" }), performerGenreResearch: { sources: [{ url: "https://example.com/act" }] } },
  { ...event("unknown time", ["house"], { venueId: "far-house", timeStatus: "unknown" }), performerGenreResearch: { estimated: true, sources: [] } }]);
const compact = sorted.map(row => ({ artists: row.artists, _id: row._id, title: row.title, venueId: row.venueId, venue: row.venue, date: row.date,
  time: row.time, timeStatus: row.timeStatus, eventTaxonomy: getEventDiscoveryTaxonomy(row),
  genreEstimated: row.performerGenreResearch?.estimated === true, genreResearched: Boolean(row.performerGenreResearch?.sources.length) }));
const split = new Map(projectOutingProgrammes(compact, now).map(group => [group.venueId, group.programmes]));
const newDeck = projectOutingDirectory(testVenues.map(place => ({ ...place, hoursJson: compactCompassHoursJson(place.hoursJson) })))
  .map(place => ({ ...place, programmes: split.get(place.id) ?? [] }));
const fullDeck = projectCompassPlaces(testVenues, sorted, now);
assert.deepEqual(newDeck.map(place => place.id), fullDeck.map(place => place.id));
assert.deepEqual(JSON.parse(newDeck.at(-1).hours.hoursJson).raw, { operatingStatus: closure });
assert.equal(compactCompassHoursJson("invalid"), undefined);
for (const [i, place] of fullDeck.entries()) {
  assert.deepEqual(newDeck[i].programmes, place.programmes);
  assert.deepEqual(getCompassSourceAt(newDeck[i], now).musicProfile, getCompassSourceAt(place, now).musicProfile);
  for (const mode of ["same", "different", "nearby"]) {
    const output = ({ id, event, recommendation, hoursLabel, openNow }) => [id, event?.id, recommendation, hoursLabel, openNow];
    assert.deepEqual(compassCandidates(newDeck, getCompassSourceAt(newDeck[i], now), origin, mode, now).map(output),
      compassCandidates(fullDeck, getCompassSourceAt(place, now), origin, mode, now).map(output));
  }
}
for (const status of ["loading", "error", "ready"]) {
  assert.equal(getCompassView("confirm", status, false), "confirm");
  assert.equal(getCompassView("vibe", status, true), "vibe");
}
for (const status of ["loading", "error"]) assert.equal(getCompassView("results", status, false), "programme-status");
assert.equal(getCompassView("results", "ready", true), "music-status");
assert.equal(getCompassView("results", "ready", false), "results");
const requests = [];
function pendingFetch(url, { signal }) {
  return new Promise((resolve, reject) => {
    requests.push({ url, signal, resolve });
    signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
  });
}
await new Promise(resolve => requestOutingPart("places", () => assert.fail("timeout resolved"), resolve, { fetcher: pendingFetch, timeoutMs: 5 }));
assert.equal(requests[0].url, "/api/travel/places");
assert.equal(requests[0].signal.aborted, true);
let settleLate, stallErrors = 0;
await new Promise(resolve => requestOutingPart("programmes", () => assert.fail("late data was applied"), () => {
  stallErrors++; resolve();
}, { timeoutMs: 5, fetcher: () => new Promise(resolve => { settleLate = resolve; }) }));
settleLate(Response.json({ programmes: [] }));
await new Promise(resolve => setImmediate(resolve));
assert.equal(stallErrors, 1);
const updates = [];
const dispose = requestOutingPart("programmes", value => updates.push(value), () => updates.push("error"), { fetcher: pendingFetch });
dispose();
await new Promise(resolve => setImmediate(resolve));
assert.deepEqual(updates, []);
assert.equal(requests[1].url, "/api/travel/places?view=programmes");
const retried = await new Promise((resolve, reject) => {
  requestOutingPart("places", resolve, reject, { fetcher: pendingFetch });
  requests.at(-1).resolve(Response.json({ places: [{ id: "restored" }] }));
});
assert.deepEqual(retried, [{ id: "restored" }]);
for (const part of ["places", "programmes"]) {
  await new Promise((resolve, reject) => {
    requestOutingPart(part, resolve, reject, { city: "novi-sad", fetcher: pendingFetch });
    const { url, resolve: respond } = requests.at(-1);
    assert.equal(new URL(url, "https://eventzeka.com").searchParams.get("city"), "novi-sad");
    respond(Response.json({ [part]: [] }));
  });
}
{
  let reads = 0;
  const fetcher = async () => Response.json({ places: [{ id: String(++reads) }] });
  const load = (city, refresh = false) => new Promise((resolve, reject) =>
    requestOutingPart("places", resolve, reject, { city, refresh, fetcher }));
  const realNow = Date.now;
  try {
    let clock = now;
    Date.now = () => clock;
    assert.deepEqual(await load("belgrade"), [{ id: "1" }]);
    assert.deepEqual(await load("belgrade"), [{ id: "1" }], "Reopening the same city needs no new listing read.");
    assert.deepEqual(await load("belgrade", true), [{ id: "2" }], "Explicit refresh bypasses the cache.");
    assert.deepEqual(await load("novi-sad"), [{ id: "3" }]);
    clock += 20_001;
    assert.deepEqual(await load("novi-sad"), [{ id: "4" }]);
    clock += 39_998;
    assert.deepEqual(await load("novi-sad"), [{ id: "5" }]);
    clock += 1;
    assert.deepEqual(await load("novi-sad"), [{ id: "6" }], "Never reuse across an opening minute boundary.");
  } finally { Date.now = realNow; }
}
console.log("Compass programme QA passed: time-specific programme selection, venue profiles, genre and outing contrast, evidence and arrival eligibility.");
