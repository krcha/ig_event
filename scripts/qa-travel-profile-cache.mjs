import assert from "node:assert/strict";
import { GET } from "../app/api/travel/music-profile/[venueId]/route.ts";

process.env.CONVEX_PUBLIC_READ_URL = "https://mocking.convex.cloud";
let instant = Date.parse("2026-11-17T20:59:59Z");
Date.now = () => instant;
const requests = [];
const deadlines = new Map();
const schedule = globalThis.setTimeout;
const cancel = globalThis.clearTimeout;
globalThis.setTimeout = (callback, ms, ...args) => {
  if (ms !== 6000) return schedule(callback, ms, ...args);
  const token = Symbol();
  deadlines.set(token, callback);
  return token;
};
globalThis.clearTimeout = token => {
  if (!deadlines.delete(token)) cancel(token);
};
const event = (time, genre) => ({
  _id: genre, title: genre, date: "2026-11-17", time, timeStatus: "confirmed",
  eventTaxonomy: { primaryCategory: "party", categories: ["party"], genres: [genre], formats: [] },
});
let stalled = false;
globalThis.fetch = async (url, init) => {
  assert.equal(url, "https://mocking.convex.cloud/api/query");
  const { path, args } = JSON.parse(init.body);
  assert.equal(path, "venues:getPublicVenueMusicEvents");
  assert.deepEqual(Object.keys(args[0]).sort(), ["beforeDate", "id", "today"]);
  requests.push({ args: args[0], signal: init.signal });
  if (stalled) return new Promise(() => {});
  if (args[0].id.startsWith("g")) {
    return Response.json({ status: "success", value: {
      historyTruncated: true,
      events: [14, 15, 16].map(day => ({ ...event("20:00", "house"), date: `2026-11-${day}` })),
    } });
  }
  return Response.json({ status: "success", value: { events: [
    event("20:00-22:00", "house"), event("22:00-00:00", "rock"),
  ] } });
};
const get = id => GET(new Request("https://localhost"), { params: Promise.resolve({ venueId: id.repeat(16) }) });
const concurrent = await Promise.all([get("a"), get("a")]);
assert.equal(requests.length, 1);
assert.deepEqual(await Promise.all(concurrent.map(async response => (await response.json()).musicProfile.genres)), [["house"], ["house"]]);
instant += 2000;
assert.deepEqual((await (await get("a")).json()).musicProfile.genres, ["rock"]);
assert.equal(requests.length, 1, "A cache hit must reselect the current programme from stored data.");
instant += 60_000;
assert.equal((await get("a")).status, 200);
assert.equal(requests.length, 2);
instant = Date.parse("2026-11-17T22:59:59Z");
await get("a");
instant += 2000;
await get("a");
assert.deepEqual(requests.slice(-2).map(r => r.args.beforeDate), ["2026-11-18", "2026-11-19"]);
instant = Date.parse("2026-11-18T05:59:59Z");
await get("a");
instant += 2000;
await get("a");
assert.deepEqual(requests.slice(-2).map(r => r.args.today), ["2026-11-17", "2026-11-18"]);
assert.equal(deadlines.size, 0);
stalled = true;
const pending = ["b", "c", "d", "e"].map(get);
assert.equal((await get("f")).status, 503);
assert.equal(deadlines.size, 4);
for (const callback of deadlines.values()) callback();
assert.deepEqual((await Promise.all(pending)).map(response => response.status), [503, 503, 503, 503]);
assert.ok(requests.slice(-4).every(({ signal }) => signal.aborted));
assert.equal(deadlines.size, 0);
stalled = false;
assert.equal((await get("b")).status, 200, "The retry must use a free slot after four transport failures.");
assert.equal((await get("f")).status, 200);
for (let attempt = 0; attempt < 2; attempt++) {
  assert.deepEqual((await (await get("g")).json()).musicProfile.genres, []);
}
assert.equal(requests.filter(r => r.args.id.startsWith("g")).length, 1);
console.log("Venue music cache QA passed, including concurrent joins, rollover, timeouts and recovery.");
