import assert from "node:assert/strict";
import { ConvexHttpClient } from "convex/browser";
import { GET } from "../app/api/plan-events/route.ts";

const date = "2026-12-31";
const venues = [
  { _id: "a", name: "Bar A", location: "First 1, Beograd", instagramHandle: "bar_a" },
  { _id: "b", name: "Bar B", location: "Second 2, Novi Sad", instagramHandle: "bar_b" },
];
const base = {
  date, title: "Show", eventType: "live music", status: "approved", artists: [], venue: "Listed venue",
  createdAt: 1, updatedAt: 2, sourceCaption: "private caption", moderationNote: "private note",
  imageStorageId: "internal image", description: "long text", venueLocation: "old address",
};
const pages = [
  [
    { ...base, _id: "concert", venueId: "a", time: "21:00", timeSource: "poster", timeStatus: "confirmed",
      timeEvidenceText: "21-05h", ticketPrice: "1000 RSD", instagramPostUrl: "https://m.instagram.com/reel/QA_1/?igsh=test",
      reviewedSourceUpdate: { sourceEventId: "notice", sourceUrl: "https://www.instagram.com/p/update/", text: "Sold out" } },
    { ...base, _id: "pending", status: "pending" },
    { ...base, _id: "other-date", date: "2027-01-01", time: "01:00" },
  ],
  [
    { ...base, _id: "morning", venueId: "b", time: "00:15", timeSource: "caption", timeStatus: "inferred",
      instagramPostUrl: "https://instagram.com/p/QA-2#track" },
    { ...base, _id: "unlisted", venueId: "removed", time: "19:00", timeStatus: "unknown",
      instagramPostUrl: "https://instagram.com.example.org/p/test/" },
    { ...base, _id: "end-only", time: "do 03:00", timeSource: "poster", timeStatus: "confirmed",
      instagramPostUrl: "https://www.instagram.com/venue/" },
    { ...base, _id: "no-time" },
    { ...base, _id: "rejected", status: "rejected" },
  ],
];

const query = ConvexHttpClient.prototype.query;
const originalNow = Date.now;
const originalUrl = process.env.CONVEX_PUBLIC_READ_URL;
const calls = [];
const request = (query, headers) => GET(new Request("https://example.org/api/plan-events?" + query, { headers }));
try {
  // 00:30 in Belgrade. Plan pages use the civil date, even during the previous outing.
  Date.now = () => Date.parse("2026-12-30T23:30:00Z");
  process.env.CONVEX_PUBLIC_READ_URL = "https://plan-test.convex.cloud";
  let fail = false;
  ConvexHttpClient.prototype.query = async (name, args) => {
    calls.push({ name, args });
    if (fail) throw new Error("private backend error");
    if (name === "venues:listPublicVenueFieldsByIds") return venues.filter(row => args.ids.includes(row._id));
    assert.equal(name, "events:listPublicCalendarEventsWindowPaginated");
    if (args.fromDate !== date) return { page: [], isDone: true, continueCursor: "" };
    const next = args.cursor === "second";
    return { page: pages[next ? 1 : 0], isDone: next, continueCursor: next ? "" : "second" };
  };

  for (const params of [
    "", "date=", "date=2027-02-29", "date=2027-2-22", "date=2026-12-23", "date=2029-01-01",
    "date=2026-12-31T00:00:00Z", "date=2026-12-31&date=2026-12-31",
  ]) assert.equal((await request(params)).status, 400, params);
  assert.equal(calls.length, 0, "Invalid dates must not hit Convex.");

  const [result, other] = await Promise.all([
    request("date=" + date), request("date=" + date, { Cookie: "city=novi-sad" }),
  ]);
  assert.equal(result.status, 200);
  assert.match(result.headers.get("cache-control"), /no-store/);
  assert.equal(result.headers.get("set-cookie"), null);
  const payload = await result.json();
  assert.deepEqual(await other.json(), payload);
  const window = { fromDate: date, beforeDate: "2027-01-01" };
  assert.deepEqual(calls.map(call => call.name), [
    "events:listPublicCalendarEventsWindowPaginated", "events:listPublicCalendarEventsWindowPaginated",
    "venues:listPublicVenueFieldsByIds",
  ]);
  assert.deepEqual(calls.slice(0, 2).map(call => call.args), [
    { ...window, cursor: null }, { ...window, cursor: "second" },
  ]);
  assert.deepEqual(Object.keys(payload), ["events"]);
  assert.deepEqual(payload.events.map(row => row._id).sort(), ["concert", "end-only", "morning", "no-time", "unlisted"]);
  const byId = Object.fromEntries(payload.events.map(row => [row._id, row]));
  assert.deepEqual(byId.concert, {
    _id: "concert", title: "Show", date, eventType: "live music", time: "21:00\u201305:00", timeStatus: "confirmed",
    venue: "Bar A", venueId: "a", venueLocation: "First 1, Beograd", ticketPrice: "1000 RSD",
    instagramPostUrl: "https://www.instagram.com/p/QA_1/", reviewedNotice: "Sold out",
  });
  assert.deepEqual(byId.morning, {
    _id: "morning", title: "Show", date, eventType: "live music", time: "00:15", timeStatus: "inferred",
    venue: "Bar B", venueId: "b", venueLocation: "Second 2, Novi Sad", instagramPostUrl: "https://www.instagram.com/p/QA-2/",
  });
  assert.deepEqual(byId.unlisted, {
    _id: "unlisted", title: "Show", date, eventType: "live music", venue: "Listed venue", timeStatus: "unknown",
  });
  assert.equal(byId["end-only"].time, "\u201303:00");
  assert.equal(byId["end-only"].instagramPostUrl, undefined);
  assert.equal(byId["no-time"].time, undefined);
  assert.doesNotMatch(JSON.stringify(payload), /private|internal|sourceCaption|timeEvidence|sourceEventId|old address/);

  assert.deepEqual(await (await request("date=" + date)).json(), payload);
  assert.equal(calls.length, 3, "The day picker reuses the public calendar cache.");
  for (const valid of ["2026-12-24", "2028-02-29", "2028-12-31"]) {
    assert.deepEqual(await (await request("date=" + valid)).json(), { events: [] });
  }
  fail = true;
  const failure = await request("date=2027-01-02");
  assert.equal(failure.status, 503);
  assert.doesNotMatch(await failure.text(), /private/);
  fail = false;
  assert.equal((await request("date=2027-01-02")).status, 200);
} finally {
  Date.now = originalNow;
  ConvexHttpClient.prototype.query = query;
  if (originalUrl === undefined) delete process.env.CONVEX_PUBLIC_READ_URL;
  else process.env.CONVEX_PUBLIC_READ_URL = originalUrl;
}
console.log("Plan events QA passed for date bounds, public fields, source links, all cities, paging, cache and recovery.");
