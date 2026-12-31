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
  assert.deepEqual(ids(route(events, { firstId: "d" })), ["d", "b", "c", "a"]);
  assert.deepEqual(ids(route(events, { firstId: "a" })), ["a", "c", "b", "d"]);
  assert.deepEqual(route(events, { firstId: "removed" }), result);
  assert.deepEqual(ids(route(events, { ...manual, order: ["c", "a"], firstId: "d" })), ["c", "a", "b", "d"]);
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
  assert.deepEqual(route([broad, narrow], { firstId: "late" }), fixed);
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
  assert.deepEqual(ids(route(events, { mode: "votes", votes, firstId: "a" })), ["a", "c", "b"]);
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

const origin = { latitude: 44.81, longitude: 20.43 };
const streets = (distances, durations = distances) => ({ distances, durations });
{
  assert.deepEqual(route([], { origin, streets: streets([[0]]) }), route([]));
  const events = [event("one", 4, "–01:00")];
  const startMinutes = 1498;
  const first = route(events, { origin, startMinutes, streets: streets([[0, 123.5], [999, 0]], [[0, 61], [900, 0]]) });
  assert.equal(first.walkMinutes, 2);
  assert.equal(first.distanceMeters, 123.5);
  assert.deepEqual(first.stops[0], { event: events[0], distanceMeters: 123.5, walkMinutes: 2, arrival: 1500, conflict: true });
  const same = route(events, { origin, startMinutes, streets: streets([[0, 0], [0, 0]]) });
  assert.equal(same.stops[0].walkMinutes, 0, "An explicitly measured zero leg is valid.");
  assert.equal(same.stops[0].arrival, startMinutes);
  assert.deepEqual(conflicts(same), []);
  const estimate = route(events, { origin, startMinutes });
  assert.equal(estimate.walkMinutes, estimateTravel(origin, { latitude: 44.81, longitude: 20.434 }).walkMinutes);
  assert.equal(estimate.stops[0].arrival, startMinutes + estimate.walkMinutes);
}

{
  const events = [event("near", 1), event("far", 8)];
  // The closest point across the river requires a long detour to a bridge.
  const costs = streets([[0, 1800, 700], [990, 0, 500], [300, 450, 0]],
    [[0, 1400, 540], [900, 0, 400], [240, 360, 0]]);
  const fromHere = { origin, streets: costs, startMinutes: 1200 };
  assert.deepEqual(ids(route(events, { origin })), ["near", "far"]);
  const bridge = route(events, fromHere);
  assert.deepEqual(ids(bridge), ["far", "near"]);
  assert.deepEqual(bridge.stops.map(s => [s.distanceMeters, s.walkMinutes, s.arrival]), [[700, 9, 1209], [450, 6, 1245]]);
  assert.equal(bridge.distanceMeters, 1150);
  assert.equal(bridge.walkMinutes, 15);
  const reversed = route(events, { ...fromHere, ...manual, order: ["near", "far"], streetOnly: true });
  assert.deepEqual(reversed.stops.map(s => [s.distanceMeters, s.walkMinutes]), [[1800, 24], [500, 7]]);
  assert.equal(reversed.walkMinutes, 31);
  assert.deepEqual(route(events, { ...fromHere, firstId: "near" }), reversed);
  const timed = route([{ ...events[0], time: "–20:30" }, events[1]], fromHere);
  assert.deepEqual(ids(timed), ["near", "far"], "Allow extra walking to reach a deadline from the current position.");
  assert.deepEqual(conflicts(timed), []);
  const noOrigin = route(events, { streets: streets([[0, 200], [200, 0]], [[0, 310], [250, 0]]) });
  assert.deepEqual(ids(noOrigin), ["far", "near"], "Directed durations break equal-distance ties.");
  assert.equal(noOrigin.stops[0].walkMinutes, undefined);
  assert.equal(noOrigin.stops[1].walkMinutes, 5);
  assert.equal(noOrigin.distanceMeters, 200);
}

{
  const events = [event("a", 0, "19:00"), event("b", 12), event("c", 4)];
  const pending = route(events, { origin, streetOnly: true, startMinutes: 1140 });
  assert.ok(pending.stops.every(s => s.walkMinutes === undefined && s.distanceMeters === undefined && s.arrival === undefined));
  const disconnected = streets([[0, null, 800], [50, 0, 70], [null, 700, 0]]);
  const feasible = route(events, { streets: disconnected, mode: "votes", votes: { a: vote(150, 0) } });
  assert.deepEqual(ids(feasible), ["a", "c", "b"]);
  assert.equal(feasible.distanceMeters, 1500);
  const partial = route(events, { ...manual, streets: disconnected });
  assert.equal(partial.missing, 0, "A road gap does not change the count of geocoded events.");
  assert.equal(partial.stops[0].arrival, 1140);
  assert.equal(partial.stops[1].walkMinutes, undefined);
  assert.equal(partial.stops[1].distanceMeters, undefined);
  assert.equal(partial.stops[2].distanceMeters, 70);
  assert.equal(partial.stops[2].walkMinutes, 2);
  assert.equal(partial.distanceMeters, 70);
  assert.equal(partial.walkMinutes, 2);
  assert.ok(partial.stops.slice(1).every(s => s.arrival === undefined), "A missing transfer invalidates subsequent arrival estimates.");
  const unseen = route([event("a", 0), event("unknown"), event("b", 1)], { ...manual, streets: disconnected });
  assert.equal(unseen.missing, 1);
  assert.ok(unseen.stops.every(s => s.walkMinutes === undefined));
  for (const [meters, seconds] of [[null, 1], [1, null], [1, 0], [0, 1], [1, -1], [-1, 2], [NaN, 1], [1, Infinity]]) {
    const result = route(events.slice(0, 2), {
      ...manual, streets: streets([[0, meters], [20, 0]], [[0, seconds], [90, 0]]),
    });
    assert.equal(result.stops[1].walkMinutes, undefined);
    assert.equal(result.stops[1].distanceMeters, undefined);
    assert.equal(result.stops[1].arrival, undefined);
  }
  const shifted = route(events, { ...manual, origin, streets: disconnected });
  assert.ok(shifted.stops.every(s => s.walkMinutes === undefined), "A stale matrix without its origin must not shift input indices.");
}

{
  const events = Array.from({ length: 100 }, (_, i) => event(String(i), i));
  const cells = Array.from({ length: 101 }, (_, from) =>
    Array.from({ length: 101 }, (_, to) => from === to ? 0 : 30 + Math.abs(to - from) * (to < from ? 3 : 2)));
  const settings = { origin, streets: streets(cells), streetOnly: true, startMinutes: 1200 };
  const result = route(events, settings);
  const pinned = route(events, { ...settings, firstId: "99" });
  assert.equal(ids(pinned)[0], "99");
  assert.equal(new Set(ids(pinned)).size, 100);
  assert.deepEqual(result, route(events, settings));
  assert.equal(new Set(ids(result)).size, 100);
  assert.ok(result.stops.every(stop => stop.walkMinutes > 0));
  assert.equal(result.distanceMeters, result.stops.reduce((sum, s) => sum + s.distanceMeters, 0));
  assert.equal(result.walkMinutes, result.stops.reduce((sum, s) => sum + s.walkMinutes, 0));
}

console.log("Plan route QA passed for directed street walks, origin, missing links, votes, manual order, schedules and 100 stops.");
