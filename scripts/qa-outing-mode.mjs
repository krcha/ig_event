import assert from "node:assert/strict";
import { LOCALES } from "../i18n/config.ts";
import { outingCopy } from "../lib/user-library/outing-copy.ts";
import {
  lastOutingDate, markStop, nextDirections, nextStop, outingScope, outingTiming, readOuting,
  reconcileOuting, saveOuting, startOuting,
} from "../lib/user-library/outing-mode.ts";

const [a,b,c,d] = ["a","b","c","d"].map(c => "j" + c.repeat(31));
let outing = startOuting([c, b, a], "20:30");
assert.equal(nextStop(outing), c);
outing = markStop(outing, c, "visit");
outing = markStop(outing, b, "skip");
assert.equal(nextStop(outing), a);
assert.equal(nextStop(markStop(outing, b, "undo")), b);
assert.equal(nextStop(markStop(outing, a, "visit")), undefined);
assert.deepEqual(markStop(outing, d, "visit"), outing);
assert.deepEqual(markStop(outing, a, "visit").visited, [c, a]);
assert.deepEqual(markStop(outing, c, "undo").visited, []);
assert.deepEqual(reconcileOuting(outing, [a,b,c]), outing);
assert.deepEqual(reconcileOuting(outing, [a,c,d]), {
  departure: "20:30", order: [c,a,d], visited: [c], skipped: [],
});
assert.deepEqual(reconcileOuting(outing, [a,b]).visited, []);
const links = nextDirections({ venueLatitude: 44.81, venueLongitude: 20.46 });
const walk = new URL(links.walk);
const taxi = new URL(links.taxi);
assert.equal(walk.searchParams.get("destination"), "44.81,20.46");
assert.equal(walk.searchParams.get("travelmode"), "walking");
assert.equal(walk.searchParams.has("origin"), false);
assert.equal(taxi.searchParams.get("end-lat"), "44.81");
assert.equal(taxi.searchParams.get("end-lon"), "20.46");
assert.equal(taxi.searchParams.has("start-lat"), false);
assert.equal(nextDirections({ venueLatitude: null, venueLongitude: 20.46 }), undefined);
assert.equal(outingTiming({ time: "14:00" }, { arrival: 21 * 60 }).late, true);
assert.equal(outingTiming({ time: "21:00-02:00" }, { arrival: 24 * 60 }).late, false);
assert.equal(outingTiming({ time: "00:30" }, { arrival: 24 * 60 + 5 }).late, false);
assert.equal(outingTiming({ time: "00:30" }, { arrival: 25 * 60 }).eta, "01:00");
assert.equal(outingTiming({ time: "17:00-21:00" }, { arrival: 22 * 60, conflict: true }).time, "17:00–21:00");

const entries = new Map();
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
  getItem: key => entries.get(key) ?? null,
  setItem: (key, value) => entries.set(key, value),
  removeItem: key => entries.delete(key),
} });
const identity = "guest";
const date = "2027-05-02";
const token = "x".repeat(43);
const team = outingScope(date, token);
const personal = outingScope(date);
assert.notEqual(team, personal);
assert.notEqual(team, outingScope(date, "y".repeat(43)));
saveOuting(identity, team, { ...outing, token, name: "Ivan", gps: 44.81 });
assert.deepEqual(readOuting(identity, team), { ...outing, scope: team });
assert.equal(readOuting(identity, personal), undefined);
assert.equal(readOuting("another", team), undefined);
assert.equal(lastOutingDate(identity), date);
assert.doesNotMatch(JSON.stringify([...entries]), /xxxxxxxxxx|Ivan|44\.81|gps/);
saveOuting(identity, team, { ...outing, estimates: { [a]: { arrival: 1340, conflict: true, name: "Ivan", token } } });
assert.deepEqual(readOuting(identity, team).estimates[a], { arrival: 1340, conflict: true });
assert.doesNotMatch(JSON.stringify([...entries]), /xxxxxxxxxx|Ivan/);
saveOuting(identity, personal, startOuting([a], "now"));
assert.equal(nextStop(readOuting(identity, personal)), a);
assert.equal(nextStop(readOuting(identity, team)), a);
saveOuting(identity, team);
assert.equal(readOuting(identity, team), undefined);
assert.deepEqual(readOuting(identity, personal).order, [a]);
saveOuting(identity, personal);
assert.equal(lastOutingDate(identity), undefined);
assert.equal(entries.size, 0);
for (const raw of ["invalid", "null", "[null]", JSON.stringify([{ ...outing, scope: team, visited: [b] }]),
  JSON.stringify([{ ...outing, scope: team, departure: "96:00" }])]) {
  entries.set("guest:outings:v1", raw);
  assert.equal(readOuting(identity, team), undefined);
}
for (const locale of LOCALES) {
  assert.deepEqual(Object.keys(outingCopy(locale)), Object.keys(outingCopy("sr")));
  assert.ok(Object.values(outingCopy(locale)).every(text => text.trim()));
}
console.log("Outing QA passed for first stop, visits, skips, undo, ballots, directions, persistence, plan isolation and all locales.");
