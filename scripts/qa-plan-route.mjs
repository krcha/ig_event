import assert from "node:assert/strict";
import { estimateTravel } from "../lib/travel/location.ts";
import { planEventTimes } from "../lib/user-library/plan-event-times.ts";
import { planRoute } from "../lib/user-library/plan-route.ts";

const event = (_id, x, time, extra) => Object.freeze({
  _id, title: _id, venue: _id, date: "2026-12-31", eventType: "live", time,
  ...(x === undefined ? {} : { venueLatitude: 44.81, venueLongitude: 20.43 + x / 1000 }),
  ...extra,
});
const route = (events, options) => planRoute(Object.freeze(events), { mode: "walk", ...options });
const ids = result => result.stops.map(stop => stop.event._id);
const conflicts = result => result.stops.filter(stop => stop.conflict).map(stop => stop.event._id);
const manual = { mode: "manual" };
const vote = (up, down) => ({ up, down, mine: 0 });

// Keep inferred boundaries separate from the times shown on the poster.
const late = { ...event("music", 0), venueId: "k17bp4t9435fgrfxkbpjb7ax3h897rjd" };
assert.equal(planEventTimes(late).routeStart, "22:00");
assert.equal(planEventTimes(late).routeEnd, "04:00");
assert.equal(planEventTimes(late).displayTimeStart, undefined);
assert.deepEqual(planEventTimes({ ...late, time: "20:00–02:00" }),
  { displayTimeStart: "20:00", displayTimeEnd: "02:00" });
const venue = { hoursJson: JSON.stringify({ version: 1, timezone: "Europe/Belgrade", source: "manual",
  generatedAt: "2026-12-01T18:00:00.000Z", weekly: Array.from({length:7}, (_, day) =>
    ({ day, closed: false, windows: [{day, start: "18:00", end: "23:00"}] })) }) };
const untimed = planEventTimes(event("bar", 0), venue);
assert.equal(untimed.routeStart, "18:00");
assert.equal(untimed.routeEnd, "23:00");
assert.equal(planEventTimes(event("bar", 0, "19:00"), venue).routeEnd, "23:00");
assert.equal(planEventTimes(event("bar", 0, "19:00–01:00"), venue).routeEnd, undefined);
assert.deepEqual(route([]), { stops: [], missing: 0, distanceMeters: 0, walkMinutes: 0 });
const single = route([event("a", 0, "20:15")]);
assert.equal(single.stops[0].arrival, 1215);
assert.equal(single.stops[0].distanceMeters, undefined);
assert.equal(single.stops[0].walkMinutes, undefined);

{
  const events = [event("a", 0), event("b", 8), event("c", 4), event("d", 12)];
  const result = route(events);
  const listed = route(events, manual);
  const line = result.stops.map(stop => stop.event.venueLongitude);
  assert.ok(line.every((x, i) => !i || x > line[i-1]) || line.every((x, i) => !i || x < line[i-1]));
  assert.ok(result.distanceMeters < listed.distanceMeters);
  assert.deepEqual(result, route([...events].reverse()), "A reshuffled feed cannot alter automatic tie breaks.");
  assert.ok(result.stops.every(stop => stop.arrival === undefined && !stop.conflict));
  assert.deepEqual(ids(route(events, { ...manual, order: ["gone", "b", "b", "a"] })), ["b", "a", "c", "d"]);
  assert.deepEqual(ids(listed), ["a", "b", "c", "d"]);
  const step = estimateTravel({ latitude: 44.81, longitude: 20.43 }, { latitude: 44.81, longitude: 20.434 });
  assert.equal(result.walkMinutes, step.walkMinutes * 3);
  assert.equal(result.distanceMeters, Math.round(step.meters) * 3);
  assert.ok(result.distanceMeters > 900 && result.distanceMeters < 980);
}

{
  const group = route([event("a", 0, undefined, { venueId: "hall" }), event("b", 3),
    event("c", 0, undefined, { venueId: "hall" })]);
  assert.equal(Math.abs(ids(group).indexOf("a") - ids(group).indexOf("c")), 1);
  assert.ok(group.stops.some(stop => stop.walkMinutes === 0 && stop.distanceMeters === 0));
  const missing = route([
    event("a", 1), event("b"), event("c", 8), event("d", 0, undefined, { venueLatitude: null }),
    event("e", 0, undefined, { venueLongitude: NaN }), event("f", 0, undefined, { venueLatitude: 91 }),
  ], manual);
  assert.equal(missing.missing, 4);
  assert.equal(missing.stops.length, 6);
  assert.equal(missing.walkMinutes, 0);
  assert.equal(missing.distanceMeters, 0);
  assert.ok(missing.stops.every(stop => stop.walkMinutes === undefined && stop.distanceMeters === undefined));
}

{
  const narrow = event("early", 1, "19:05–19:25");
  const broad = event("late", 0, "19:00–23:00");
  const result = route([broad, narrow]);
  assert.deepEqual(ids(result), ["early", "late"], "A short window takes priority over an earlier opening.");
  assert.deepEqual(conflicts(result), []);
  assert.equal(result.stops[0].arrival, 19 * 60 + 5);
  assert.equal(result.stops[1].arrival, 19 * 60 + 25 + result.stops[1].walkMinutes);
  const fixed = route([broad, narrow], manual);
  assert.deepEqual(conflicts(fixed), ["early"]);
  assert.equal(fixed.stops.length, 2);
  const gap = route([event("late", 6, "21:30"), event("unknown", 3, "TBD"), event("first", 0, "20:00")]);
  assert.deepEqual(ids(gap), ["first", "unknown", "late"]);
  assert.equal(gap.stops[2].arrival, 21 * 60 + 30);
  const distant = route([event("a", 0, "20:00–20:30"), event("b", 30, "20:10–20:45")]);
  assert.equal(conflicts(distant).length, 1, "Travel time can make incompatible stops even when both are retained.");
  const tight = route([
    event("0", 15, "18:50–19:50"), event("1", 1, "20:50–22:30"), event("2", 19, "20:00–20:40"),
    event("3", 10, "18:40–19:30"), event("4", 4, "19:30–20:50"),
  ]);
  assert.deepEqual(conflicts(tight), [], "A small group can avoid all conflicts by reordering two pairs.");
}

{
  const night = route([event("after", 1, "01:30"), event("before", 0, "23:00–02:00")]);
  assert.deepEqual(ids(night), ["before", "after"]);
  assert.equal(night.stops[1].arrival, 1530);
  const stop = (time, startMinutes, extra) => route([event("a", 0, time, extra)], { startMinutes }).stops[0];
  assert.equal(stop("23:00–02:00", 90).arrival, 1530);
  assert.ok(!stop("23:00–02:00", 90).conflict);
  assert.ok(!stop("–01:00", 1499).conflict);
  assert.equal(stop("–01:00", 1500).conflict, true, "An end-only time is an exclusive deadline.");
  assert.equal(stop("–07:00", 1859).arrival, 1859);
  assert.ok(!stop("–07:00", 1859).conflict);
  assert.equal(stop("07:00").arrival, 420);
  assert.ok(!stop("21:00", 1440).conflict, "A missing end does not imply closing.");
  assert.equal(stop("01:00", 1200, { timeStatus: "unknown" }).arrival, 1200);
  assert.equal(stop(undefined, 1200, { displayTimeStart: "21:00", displayTimeEnd: "01:00" }).arrival, 1260);
  assert.equal(stop(undefined, 1501, { displayTimeLabel: "23:00–01:00" }).conflict, true);
  const hours = { routeStart: "20:00", routeEnd: "02:00" };
  assert.equal(stop("06:00", 1000, { timeStatus: "unknown", ...hours }).arrival, 1200);
  assert.equal(stop("22:00", 1000, hours).arrival, 1320);
  assert.equal(stop("22:00", 1560, hours).conflict, true);
  assert.equal(stop("–01:00", 1500, hours).conflict, true);
  assert.equal(stop(undefined, 1000, { displayTimeEnd: "01:00", ...hours }).arrival, 1200);
  assert.ok(!stop("TBD", 1200, { routeEnd: "99:99" }).conflict);
}

{
  const events = [event("a", 0), event("b", 1), event("c", 2)];
  const votes = { a: vote(3, 5), b: vote(0, 0), c: vote(2, 0) };
  assert.deepEqual(ids(route(events, { mode: "votes", votes })), ["c", "b", "a"]);
  assert.deepEqual(route(events, { votes }), route(events));
  const hard = route([event("first", 0, "19:00–19:30"), event("popular", 1, "20:00–23:00")],
    { mode: "votes", votes: { first: vote(0, 20), popular: vote(500, 0) } });
  assert.deepEqual(ids(hard), ["first", "popular"]);
  assert.deepEqual(conflicts(hard), []);
}

{
  const events = Array.from({ length: 100 }, (_, i) =>
    event(String(i), i % 10 ? (i * 31) % 67 : undefined, ["17:00–00:30", "22:00", "–01:00", "TBD"][i % 4]));
  const result = route(events);
  assert.deepEqual(result, route(events));
  assert.equal(new Set(ids(result)).size, 100);
  assert.equal(result.missing, 10);
  assert.equal(result.walkMinutes, result.stops.reduce((sum, item) => sum + (item.walkMinutes ?? 0), 0));
  assert.equal(result.distanceMeters, result.stops.reduce((sum, item) => sum + (item.distanceMeters ?? 0), 0));
  assert.ok(result.stops.every((item, i, list) => !i || item.arrival >= list[i-1].arrival));
}

console.log("Plan route QA passed for walking, votes, manual order, partial schedules, overnight trips and 100 stops.");
