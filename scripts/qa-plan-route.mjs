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
const hasNoSchedule = stop => !("arrival" in stop) && !("conflict" in stop);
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
assert.ok(hasNoSchedule(single.stops[0]));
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
  // Walking costs win regardless of venue closing times or time spent inside.
  const events = [event("first", 0, "23:30"), event("far", 8, "21:05–21:10"), event("near", 3, "23:30–02:30")];
  const result = route(events, { firstId: "first" });
  assert.deepEqual(ids(result), ["first", "near", "far"]);
  assert.ok(result.stops.every(hasNoSchedule));
  assert.equal(result.stops[1].event.time, "23:30–02:30");
  assert.deepEqual(result, route(events, { firstId: "first", startMinutes: 1255 }), "Old departure preferences have no effect");
  const sameCost = route([event("after", 1, "01:30"), event("before", 0, "23:00–02:00")]);
  assert.deepEqual(ids(sameCost), ["before", "after"], "An overnight time breaks ties on the outing day.");
  assert.ok(sameCost.stops.every(hasNoSchedule));
  const ignored = route([event("unknown", 0, "14:00", { timeStatus:"unknown", routeStart: "12:00" }), event("known", 3, "21:00")]);
  assert.deepEqual(ids(ignored), ["known", "unknown"]);
}

{
  const events = [event("a", 0), event("b", 1), event("c", 2)];
  const votes = { a: vote(3, 5), b: vote(0, 0), c: vote(2, 0) };
  assert.deepEqual(ids(route(events, { mode: "votes", votes })), ["c", "b", "a"]);
  assert.deepEqual(ids(route(events, { mode: "votes", votes, firstId: "a" })), ["a", "c", "b"]);
  assert.deepEqual(route(events, { votes }), route(events));
  const hard = route([event("first", 0, "19:00–19:30"), event("popular", 1, "20:00–23:00")],
    { mode: "votes", votes: { first: vote(0, 20), popular: vote(500, 0) } });
  assert.deepEqual(ids(hard), ["popular", "first"]);
  assert.ok(hard.stops.every(hasNoSchedule));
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
  assert.ok(result.stops.every(hasNoSchedule));
}

const origin = { latitude: 44.81, longitude: 20.43 };
const streets = (distances, durations = distances) => ({ distances, durations });
{
  assert.deepEqual(route([], { origin, streets: streets([[0]]) }), route([]));
  const events = [event("one", 4, "–01:00")];
  const first = route(events, { origin, streets: streets([[0, 123.5], [999, 0]], [[0, 61], [900, 0]]) });
  assert.equal(first.walkMinutes, 2);
  assert.equal(first.distanceMeters, 123.5);
  assert.deepEqual(first.stops[0], { event: events[0], distanceMeters: 123.5, walkMinutes: 2 });
  const same = route(events, { origin, streets: streets([[0, 0], [0, 0]]) });
  assert.equal(same.stops[0].walkMinutes, 0, "An explicitly measured zero leg is valid.");
  assert.ok(same.stops.every(hasNoSchedule));
  const estimate = route(events, { origin });
  assert.equal(estimate.walkMinutes, estimateTravel(origin, { latitude: 44.81, longitude: 20.434 }).walkMinutes);
  assert.ok(estimate.stops.every(hasNoSchedule));
}

{
  const events = [event("near", 1), event("far", 8)];
  // The closest point across the river requires a long detour to a bridge.
  const costs = streets([[0, 1800, 700], [990, 0, 500], [300, 450, 0]],
    [[0, 1400, 540], [900, 0, 400], [240, 360, 0]]);
  const fromHere = { origin, streets: costs };
  assert.deepEqual(ids(route(events, { origin })), ["near", "far"]);
  const bridge = route(events, fromHere);
  assert.deepEqual(ids(bridge), ["far", "near"]);
  assert.deepEqual(bridge.stops.map(s => [s.distanceMeters, s.walkMinutes]), [[700, 9], [450, 6]]);
  assert.equal(bridge.distanceMeters, 1150);
  assert.equal(bridge.walkMinutes, 15);
  const reversed = route(events, { ...fromHere, ...manual, order: ["near", "far"], streetOnly: true });
  assert.deepEqual(reversed.stops.map(s => [s.distanceMeters, s.walkMinutes]), [[1800, 24], [500, 7]]);
  assert.equal(reversed.walkMinutes, 31);
  assert.deepEqual(route(events, { ...fromHere, firstId: "near" }), reversed);
  const timed = route([{ ...events[0], time: "–20:30" }, events[1]], fromHere);
  assert.deepEqual(ids(timed), ids(bridge), "Avoid detours based on assumed visit lengths.");
  assert.ok(timed.stops.every(hasNoSchedule));
  const noOrigin = route(events, { streets: streets([[0, 200], [200, 0]], [[0, 310], [250, 0]]) });
  assert.deepEqual(ids(noOrigin), ["far", "near"], "Directed durations break equal-distance ties.");
  assert.equal(noOrigin.stops[0].walkMinutes, undefined);
  assert.equal(noOrigin.stops[1].walkMinutes, 5);
  assert.equal(noOrigin.distanceMeters, 200);
}

{
  const events = [event("a", 0, "19:00"), event("b", 12), event("c", 4)];
  const pending = route(events, { origin, streetOnly: true });
  assert.ok(pending.stops.every(s => s.walkMinutes === undefined && s.distanceMeters === undefined && s.arrival === undefined));
  const disconnected = streets([[0, null, 800], [50, 0, 70], [null, 700, 0]]);
  const feasible = route(events, { streets: disconnected, mode: "votes", votes: { a: vote(150, 0) } });
  assert.deepEqual(ids(feasible), ["a", "c", "b"]);
  assert.equal(feasible.distanceMeters, 1500);
  const partial = route(events, { ...manual, streets: disconnected });
  assert.equal(partial.missing, 0, "A road gap does not change the count of geocoded events.");
  assert.ok(partial.stops.every(hasNoSchedule));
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
  const settings = { origin, streets: streets(cells), streetOnly: true };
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

console.log("Plan route QA passed for directed street walks, origin, missing links, votes, manual order, no predicted stays and 100 stops.");
