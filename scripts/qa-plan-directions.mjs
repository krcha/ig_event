import assert from "node:assert/strict";
import { googleWalkingLinks } from "../lib/user-library/plan-directions.ts";

const event = (venueLatitude, venueLongitude) => Object.freeze({
  _id: "private-id", venue: "private-name", venueLocation: "private-address",
  venueLatitude, venueLongitude,
});
const a = event(44.8, 20.4), b = event(44.81, 20.41), c = event(44.82, 20.42);
const origin = { latitude: 44.7, longitude: 20.3 };
const point = row => row.venueLatitude + "," + row.venueLongitude;
const ranges = result => result.parts.map(({ from, to }) => [from, to]);
function check(result, expected, firstOrigin, limit = 9) {
  const seen = [];
  let start = firstOrigin;
  for (const { href } of result.parts) {
    const url = new URL(href);
    assert.equal(url.origin + url.pathname, "https://www.google.com/maps/dir/");
    assert.ok(href.length <= 2048 && !href.includes("private") && !url.hash);
    const params = url.searchParams;
    assert.equal(params.get("api"), "1");
    assert.equal(params.get("travelmode"), "walking");
    assert.equal(params.get("origin"), start ?? null);
    const via = params.get("waypoints")?.split("|") ?? [];
    assert.ok(via.length <= limit);
    assert.equal(href.includes("%7C"), via.length > 1);
    assert.ok(!href.includes("|"));
    assert.deepEqual([...params.keys()].sort(), ["api", "travelmode", "destination",
      ...(start ? ["origin"] : []), ...(via.length ? ["waypoints"] : [])].sort());
    start = params.get("destination");
    seen.push(...via, start);
  }
  assert.deepEqual(seen, expected.map(point));
}

assert.deepEqual(googleWalkingLinks([]), { parts: [], missing: [] });
const unknown = [event(), event(null, 20), event(44, undefined), event(NaN, 20), event(90.1, 20),
  event(44, -181), event("44", 20), event(44, Infinity)];
assert.deepEqual(googleWalkingLinks(unknown, origin), { parts: [], missing: [1, 2, 3, 4, 5, 6, 7, 8] });
for (const start of [undefined, { ...origin, latitude: NaN }]) {
  const single = new URL(googleWalkingLinks([a], start).parts[0].href);
  assert.equal(single.origin + single.pathname, "https://www.google.com/maps/dir/");
  assert.equal(single.searchParams.get("destination"), point(a));
  assert.equal(single.searchParams.get("travelmode"), "walking");
  assert.equal(single.searchParams.has("origin"), false);
}
check(googleWalkingLinks([a], origin), [a], "44.7,20.3");
check(googleWalkingLinks([a, b, c]), [b, c], point(a));
check(googleWalkingLinks([a, b, c], origin), [a, b, c], "44.7,20.3");

const mixed = googleWalkingLinks([event(), a, a, b, b, event(), c, a, event()], origin, 1);
assert.deepEqual(mixed.missing, [1, 6, 9]);
assert.deepEqual(ranges(mixed), [[2, 5], [7, 8]]);
check(mixed, [a, b, c, a], "44.7,20.3", 1);
const adjacent = googleWalkingLinks([a, b, c, c, c, a], undefined, 2);
assert.deepEqual(ranges(adjacent), [[1, 6]]);
check(adjacent, [b, c, a], point(a), 2);

const many = Object.freeze(Array.from({ length: 500 }, (_, i) => event(-44.12345678910111, 20.4321 + i / 10000)));
const mobile = googleWalkingLinks(many.slice(0, 9), undefined, 3);
assert.deepEqual(ranges(mobile), [[1, 5], [6, 9]]);
check(mobile, many.slice(1, 9), point(many[0]), 3);
const desktop = googleWalkingLinks(many);
assert.equal(desktop.parts.length, 50);
assert.deepEqual(ranges(desktop).at(-1), [492, 500]);
check(desktop, many.slice(1), point(many[0]));
check(googleWalkingLinks(many, origin, 99), many, "44.7,20.3");
check(googleWalkingLinks([a, b, c], undefined, 0), [b, c], point(a), 0);
console.log("QA passed: Google Maps walking links, stop order, continuity, limits and missing coordinates.");
