import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as sharedPlans from "../convex/sharedPlans.ts";
import * as primaryApi from "../lib/http/primary-api.ts";
import * as requests from "../lib/reports/request.ts";
import * as store from "../lib/user-library/shared-plan-store.ts";
import { addDaysToDateKey, getPublicTodayKey } from "../lib/events/public-date.ts";

const date = getPublicTodayKey();
const id = n => n.toString(36).padStart(32, "0");
const venue = { _id: "v".repeat(32), name: "Test Club", category: "club", publicStatus: "published", instagramHandle: "testclub" };
const event = {
  date, status: "approved", eventType: "nightlife", title: "Test night", venue: venue.name, venueId: venue._id,
  time: "21:00", artists: [], instagramPostId: "TestPost", instagramPostUrl: "https://www.instagram.com/p/TestPost/",
  sourceCaption: "Test night", sourcePostedAt: "2026-01-01T00:00:00Z", venueInstagramHandle: venue.instagramHandle,
  humanReviewedLegacySourcePolicyVersion: 1, reviewedAt: 1, reviewedBy: "qa",
  moderationNote: "Reviewed against the original stored source.",
};
event.normalizedFieldsJson = JSON.stringify({
  sourceGroundingVersion: 4, sourceGroundingEvidence: "instagram_caption", sourceGroundingSourceKind: "caption",
  sourceGroundingSourceCaption: event.sourceCaption, sourceGroundingInstagramPostId: event.instagramPostId,
  sourceGroundingInstagramPostUrl: event.instagramPostUrl, sourceGroundingInstagramHandle: venue.instagramHandle,
  humanReviewedLegacySourcePolicyVersion: 1, normalizedIsValid: true, titleUsedFallback: false,
  dateSuspiciousYear: false, title: event.title, normalizedDate: date, time: event.time,
});
const ids = Array.from({ length: 101 }, (_, i) => id(i + 1));
const events = ids.map(_id => ({ ...event, _id }));
events.push({ ...event, _id: id(102), status: "pending" },
  { ...event, _id: id(103), date: addDaysToDateKey(date, 1) },
  { ...event, _id: id(104), publicationState: "hidden" });
const plans = [];
const tables = {
  sharedPlans: plans, events, venues: [venue],
  scrapedPosts: [{ _id: "source", handle: venue.instagramHandle, username: venue.instagramHandle, postId: event.instagramPostId,
    instagramPostUrl: event.instagramPostUrl, caption: event.sourceCaption, postedAt: event.sourcePostedAt }],
};
let serial = 0;
const db = {
  normalizeId: (table, value) => table === "events" && /^[a-z0-9]{32}$/.test(value) ? value : null,
  get: async key => structuredClone(Object.values(tables).flat().find(row => row._id === key) ?? null),
  async insert(table, row) {
    assert.equal(table, "sharedPlans");
    const key = "plan-" + ++serial;
    plans.push({ ...structuredClone(row), _id: key, _creationTime: Date.now() });
    return key;
  },
  async patch(key, patch) {
    const plan = plans.find(row => row._id === key);
    assert.ok(plan);
    Object.assign(plan, structuredClone(patch));
  },
  async delete(key) {
    const index = plans.findIndex(row => row._id === key);
    assert.notEqual(index, -1);
    plans.splice(index, 1);
  },
  query(table) {
    let rows = tables[table] ?? [];
    const q = {
      eq(field, value) { rows = rows.filter(row => row[field] === value); return q; },
      gte(field, value) { rows = rows.filter(row => row[field] >= value); return q; },
      lte(field, value) { rows = rows.filter(row => row[field] <= value); return q; },
      withIndex(_, configure) { configure(q); return q; },
      take: async n => rows.slice(0, n),
      unique: async () => { assert.ok(rows.length <= 1); return rows[0] ?? null; },
    };
    return q;
  },
};
const secret = "offline-only";
process.env.CRON_SECRET = secret;
process.env.ADMIN_CLERK_USER_IDS = "admin";
const timers = [];
const scheduler = { async runAt(at, _fn, args) { timers.push({ at, args }); } };
const context = { db, scheduler, auth: { getUserIdentity: async () => null } };
const admin = { db, auth: { getUserIdentity: async () => ({ subject: "admin" }) } };
for (const fn of [sharedPlans.create, sharedPlans.change, sharedPlans.read]) {
  await assert.rejects(fn._handler(context, { serviceSecret: "bad" }));
  await assert.rejects(fn._handler(admin, { serviceSecret: "bad" }));
}

// Execute the real HTTP boundary against the local mutation/query handlers.
const calls = [];
const invoke = (fn, args) => {
  calls.push(args);
  return fn._handler(context, args);
};
let visitorIp = "192.0.2.1";
const imports = {
  "node:crypto": crypto, "@/convex/_generated/api": { api: { sharedPlans } },
  "@/lib/http/primary-api": primaryApi,
  "@/lib/reports/request": requests, "@/lib/user-library/shared-plan-store": store,
  "@/lib/analytics/geolocation": { getTrustedVisitorIp: () => visitorIp },
  "@/lib/convex/server": {
    requireServiceSecret: () => secret,
    createConvexHttpClient: () => ({ query: invoke, mutation: invoke }),
  },
};
const route = {};
const code = ts.transpileModule(readFileSync("app/api/shared-plans/route.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
// Keep the local suite offline even when the runner itself is hosted on Vercel.
const loadRoute = new Function("require", "exports", "process", code);
loadRoute(name => imports[name], route, { env: { ...process.env, VERCEL: "0" } });
async function post(body, status = 200, origin = "https://example.test") {
  const response = await route.POST(new Request("https://example.test/api/shared-plans", {
    method: "POST", headers: { host: "example.test", origin, "content-type": "application/json" }, body: JSON.stringify(body),
  }));
  assert.equal(response.status, status, body.action);
  assert.match(response.headers.get("Cache-Control"), /no-store/);
  if (status !== 200) return;
  const value = await response.json();
  const fields = ["date", "ids", "version", "canEdit", "viewToken"];
  if (body.action === "create") fields.push("editToken");
  if (value.checkins) {
    fields.push("checkins");
    assert.ok(value.canEdit && body.voter, "Only identified editors receive the current group.");
    assert.ok(value.checkins.filter(row => row.mine).length <= 1);
    for (const row of value.checkins) {
      assert.deepEqual(Object.keys(row).sort(), ["at", "id", "mine", "name"]);
      assert.equal(typeof row.mine, "boolean");
      assert.ok(value.ids.includes(row.id) && value.votes[row.id].up > value.votes[row.id].down);
      assert.ok(Number.isSafeInteger(row.at) && row.at <= Date.now() && row.at > Date.now() - store.CHECKIN_TTL_MS);
    }
  }
  if (body.voter || value.votes) {
    fields.push("votes", "mode");
    assert.ok(["manual", "votes", "walk"].includes(value.mode));
    assert.deepEqual(Object.keys(value.votes).sort(), [...value.ids].sort());
    for (const summary of Object.values(value.votes)) {
      assert.deepEqual(Object.keys(summary).sort(), ["down", "mine", "up"]);
      assert.ok([-1, 0, 1].includes(summary.mine));
      if (!value.canEdit) assert.equal(summary.mine, 0);
    }
    if (value.mode === "manual") {
      fields.push("order");
      assert.deepEqual([...value.order].sort(), [...value.ids].sort());
    } else if (value.firstId) {
      fields.push("firstId");
      assert.ok(value.ids.includes(value.firstId));
    }
  }
  assert.deepEqual(Object.keys(value).sort(), fields.sort());
  return value;
}
const create = { action: "create", date, ids: [id(1)] };
await post(create, 403, "https://other.test");
for (const input of [{ ids: [] }, { ids }, { ids: [id(1), id(1)] }, { ids: ["bad"] },
  { date: "2030-02-30" }, { action: "read", token: "bad" }, { action: "unknown" }, { padding: "x".repeat(4097) }]) {
  await post({ ...create, ...input }, 400);
}
assert.equal(calls.length, 0);
await post({ ...create, date: addDaysToDateKey(date, -1) }, 400);
for (const n of [102, 103, 104, 105]) await post({ ...create, ids: [id(1), id(n)] }, 404);
assert.equal(plans.length, 0);
const initial = await post(create);
const { editToken, viewToken } = initial;
assert.match(editToken, /^[A-Za-z0-9_-]{43}$/);
assert.match(viewToken, /^[A-Za-z0-9_-]{43}$/);
assert.notEqual(editToken, viewToken);
assert.equal(plans[0].expiresOn, addDaysToDateKey(date, 7));
const read = token => ({ action: "read", token });
const change = { action: "add", token: editToken, id: id(2), version: 1 };
const expected = { date, ids: [id(1)], version: 1, canEdit: true, viewToken };
assert.deepEqual(initial, { ...expected, editToken });
assert.deepEqual(await post(read(editToken)), expected);
assert.deepEqual(await post(read(viewToken)), { ...expected, canEdit: false });
await post(read("z".repeat(43)), 404);
await post({ ...change, token: viewToken }, 403);
await post({ ...change, version: 1.5 }, 400);
for (const n of [102, 103, 104, 105]) await post({ ...change, id: id(n) }, 404);
const edited = await post(change);
assert.deepEqual(edited, { ...expected, version: 2, ids: [id(1), id(2)] });
await post({ ...change, id: id(3) }, 409);
assert.deepEqual(await post({ ...change, version: 2 }), edited, "Duplicate add is a no-op.");
assert.deepEqual(await post(read(viewToken)), { ...edited, canEdit: false });
events[1].status = "rejected";
assert.deepEqual(await post({ ...change, action: "remove", version: 2 }), { ...expected, version: 3 });
assert.deepEqual((await post({ ...change, action: "remove", version: 3, id: id(1) })).ids, []);
events[1].status = "approved";
const full = await post({ ...create, ids: ids.slice(0, 100) });
await post({ ...change, token: full.editToken, id: id(101) }, 429);
for (const value of [editToken, viewToken, "192.0.2.1"]) {
  assert.ok(!JSON.stringify([plans, calls]).includes(value), "No raw credentials or IP are sent to Convex.");
}
assert.ok(!JSON.stringify(plans).includes(secret));
for (let i = 0; i < 18; i++) await post(create);
await post(create, 429);
for (const plan of plans.slice(0, 10)) plan.expiresOn = date;
await post(read(editToken), 404);
await post({ ...change, version: 4 }, 404);
for (const plan of plans) plan._creationTime -= 3_700_000;
await post(create);
assert.equal(plans.filter(row => row.expiresOn === date).length, 2, "Cleanup must be bounded.");

// Exercise the HTTP and Convex boundaries with a fresh rate-limit bucket.
visitorIp = "192.0.2.2";
const alice = "A".repeat(43);
const bob = "B".repeat(43);
const [a, b, c] = ids;
const neutral = { up: 0, down: 0, mine: 0 };
const up = { up: 1, down: 0, mine: 1 };
const legacy = await post(create);
const legacyRead = await post({ ...read(legacy.editToken), voter: alice });
assert.equal(legacyRead.mode, "walk");
assert.deepEqual(legacyRead.votes, { [a]: neutral });
const pair = await post({ ...create, ids: [a, b], voter: alice });
const token = pair.editToken;
const record = plans.at(-1);
assert.equal(pair.mode, "walk");
assert.deepEqual(pair.votes, { [a]: up, [b]: up });
const aliceHash = record.ballots[0].voterHash;
assert.match(aliceHash, /^[0-9a-f]{64}$/);
const order = { action: "order", version: 1, token, voter: alice, mode: "manual", ids: [b, a] };
const vote = { action: "vote", version: 1, token, voter: bob, id: a, value: -1 };
const observe = voter => post({ ...read(token), voter });
const count = calls.length;
for (const input of [
  { ...vote, voter: undefined }, { ...vote, value: 2 }, { ...vote, value: "1" }, { ...vote, value: false },
  { ...vote, version: 0 }, { ...vote, voter: "invalid" }, { ...order, voter: undefined }, { ...order, ids },
  { ...order, ids: [a, a] }, { ...order, mode: "votes" }, { ...order, mode: "unknown", ids: [] },
  { ...create, mode: "votes" }, { ...create, voter: null }, { ...read(token), voter: "a".repeat(44) },
]) await post(input, 400);
assert.equal(calls.length, count);
for (const request of [vote, order]) await post({ ...request, token: pair.viewToken }, 403);
for (const wrong of [[], [b], [a, c], [a, b, c]]) await post({ ...order, ids: wrong }, 400);
await post({ ...vote, id: c }, 404);
assert.equal((await observe(alice)).version, 1);
const likedByAlice = await post(vote);
assert.deepEqual(likedByAlice.ids, [a, b], "A dislike never removes an event.");
assert.deepEqual(likedByAlice.votes[a], { up: 1, down: 1, mine: -1 });
assert.deepEqual((await observe(alice)).votes[a], { up: 1, down: 1, mine: 1 });
const view = await post({ ...read(pair.viewToken), voter: alice });
assert.deepEqual(view.votes[a], { up: 1, down: 1, mine: 0 });
assert.equal(view.canEdit, false);
assert.deepEqual(await post({ ...vote, version: 2 }), likedByAlice, "Votes are idempotent.");
await post(order, 409);
await post({ ...vote, voter: alice, value: 0 }, 409);
const switched = await post({ ...vote, version: 2, value: 1 });
assert.deepEqual(switched.votes[a], { up: 2, down: 0, mine: 1 });
const cleared = await post({ ...vote, version: 3, value: 0 });
assert.deepEqual(cleared.votes[a], { up: 1, down: 0, mine: 0 });
assert.equal(record.ballots.length, 1);
const manual = await post({ ...order, version: 4 });
assert.deepEqual(manual.order, [b, a]);
assert.deepEqual(manual.ids, pair.ids, "Order is independent of membership.");
assert.deepEqual(await post({ ...order, version: 5 }), manual);
const added = await post({ ...change, id: c, token, voter: bob, version: 5 });
assert.deepEqual(added.order, [b, a, c]);
assert.deepEqual(added.votes[c], up);
assert.deepEqual((await observe(alice)).votes[c], { up: 1, down: 0, mine: 0 });
await post({ ...vote, version: 6 });
const removed = await post({ ...change, action: "remove", id: a, token, version: 7 });
assert.deepEqual(removed.order, [b, c]);
assert.equal(removed.votes[a], undefined);
const restored = await post({ ...change, id: a, token, version: 8 });
assert.deepEqual(restored.votes[a], neutral, "Legacy re-add must not restore previous votes.");
assert.deepEqual(restored.order, [b, c, a]);
const automatic = await post({ ...order, mode: "votes", ids: [], version: 9 });
assert.equal(automatic.mode, "votes");
assert.equal(automatic.order, undefined);
const walking = await post({ ...order, mode: "walk", ids: [], version: 10 });
assert.equal(walking.mode, "walk");
assert.deepEqual(walking.votes, automatic.votes);
const handpicked = await post({ ...create, mode: "manual", ids: [b, a], voter: alice });
assert.deepEqual(handpicked.order, [b, a]);
assert.notEqual(plans.at(-1).ballots[0].voterHash, aliceHash, "A voter cannot be linked across plans.");
await post({ ...create, voter: alice, firstId: b }, 400);
await post({ ...create, voter: alice, firstId: a, mode: "manual" }, 400);
const pinned = await post({ ...create, voter: alice, ids: [a, b], firstId: b });
assert.equal(pinned.firstId, b);
assert.equal((await post(read(pinned.viewToken))).firstId, b);
const pin = { ...order, token: pinned.editToken, mode: "walk", ids: [], firstId: a };
await post({ ...pin, token: pinned.viewToken }, 403);
await post({ ...pin, firstId: c }, 400);
assert.equal((await post(pin)).firstId, a);
assert.equal((await post({ ...pin, version: 2 })).version, 2);
assert.equal((await post({ ...vote, version: 2, token: pinned.editToken })).firstId, undefined, "A tie releases the first stop.");
await post({ ...pin, version: 3 }, 400);
assert.equal((await post({ ...pin, version: 3, firstId: b, mode: "votes" })).firstId, b);
assert.equal((await post({ ...order, version: 4, token: pinned.editToken })).firstId, undefined);
assert.equal((await post({ ...pin, version: 5, firstId: b })).firstId, b);
assert.equal((await post({ ...change, action: "remove", version: 6, token: pinned.editToken })).firstId, undefined);
for (const raw of [alice, bob, token, pair.viewToken, visitorIp]) {
  assert.ok(!JSON.stringify([plans, calls]).includes(raw), "Raw browser credentials must stay outside Convex.");
}

// A full ballot collection still permits changes, clearing and later re-use.
const maximum = await post({ ...create, ids: ids.slice(0, 100), voter: alice });
const maxRecord = plans.at(-1);
assert.equal(Object.keys(maximum.votes).length, 100);
const maxVote = { ...vote, token: maximum.editToken };
for (let i = 1; i < store.MAX_PLAN_VOTERS; i++) {
  maxRecord.ballots.push({ voterHash: i.toString(16).padStart(64, "0"), up: maximum.ids, down: [] });
}
assert.ok(JSON.stringify(maxRecord).length < 1024 * 1024);
await post(maxVote, 429);
const moved = await post({ ...maxVote, voter: alice });
assert.deepEqual(moved.votes[a], { up: store.MAX_PLAN_VOTERS - 1, down: 1, mine: -1 });
await post({ ...order, token: maximum.editToken, ids: [...maximum.ids].reverse(), version: 2 });
assert.equal((await post({ ...read(maximum.editToken), voter: bob })).version, 3);
const crowded = await post({ ...create, voter: alice });
const crowdedRecord = plans.at(-1);
for (const ballot of maxRecord.ballots.filter(item => !item.down.includes(a))) {
  crowdedRecord.ballots.push({ voterHash: ballot.voterHash, up: [a], down: [] });
}
const another = { ...change, token: crowded.editToken, voter: bob };
await post(another, 429);
assert.deepEqual(crowdedRecord.ids, [a], "An over-limit automatic vote cannot partially add the event.");
await post({ ...vote, voter: alice, token: crowded.editToken, value: 0 });
assert.equal(crowdedRecord.ballots.length, store.MAX_PLAN_VOTERS - 1);
assert.deepEqual((await post({ ...another, version: 2 })).votes[b], up);
assert.equal(crowdedRecord.ballots.length, store.MAX_PLAN_VOTERS);
// Manual, short-lived status belongs only to editors of this particular plan.
visitorIp = "192.0.2.3";
const trip = await post({ ...create, ids: [a, b], voter: alice });
const tripRecord = plans.at(-1);
const report = { action: "checkin", token: trip.editToken, voter: alice, version: 1, checkin: { id: a, name: "  Žana   Č  " } };
const statusBefore = calls.length;
for (const patch of [
  { voter: undefined }, { checkin: undefined }, { checkin: { name: "Jane" } }, { checkin: { id: a } },
  { checkin: { ...report.checkin, latitude: 44 } }, { longitude: 21 }, { voterHash: aliceHash },
  ...["", "   ", "5", "<script>", "a@b.rs", "A\u202Eb", "a".repeat(21), "A 060 123 4567", "a\nb", false, {}]
    .map(name => ({ checkin: { id: a, name } })),
]) await post({ ...report, ...patch }, 400);
assert.equal(calls.length, statusBefore);
await post({ ...report, token: trip.viewToken }, 403);
await post({ ...report, checkin: { id: c, name: "Jane" } }, 404);
events[0].status = "rejected";
await post(report, 404);
events[0].status = "approved";
const entered = await post(report);
assert.equal(entered.version, 2);
const arrival = entered.checkins[0].at;
assert.deepEqual(entered.checkins, [{ id: a, name: "Žana Č", mine: true, at: arrival }]);
assert.equal(tripRecord.checkins[0].voterHash, tripRecord.ballots[0].voterHash);
assert.deepEqual(timers, [{ at: arrival + 3 * 60 * 60 * 1000, args: { planId: tripRecord._id } }]);
await post(report, 409);
const watch = voter => post({ ...read(trip.editToken), voter });
assert.equal((await watch(bob)).checkins[0].mine, false);
assert.equal((await watch()).checkins, undefined);
assert.equal((await post({ ...read(trip.viewToken), voter: alice })).checkins, undefined);
const other = { ...report, voter: bob, checkin: { id: b, name: "Боб" } };
assert.equal((await post({ ...other, version: 2 })).checkins.length, 2);
const movedAgain = await post({ ...report, version: 3, checkin: { id: b, name: "Ana" } });
assert.deepEqual(movedAgain.checkins.map(row => [row.name, row.id, row.mine]), [["Боб", b, false], ["Ana", b, true]]);
assert.equal(timers.length, 1, "One timer for the entire plan, even after repeated changes.");
assert.equal((await post({ ...report, version: 4, checkin: null })).checkins[0].name, "Боб");
assert.equal((await post({ ...report, version: 5, checkin: null })).version, 5);
const tied = await post({ ...vote, token: trip.editToken, id: b, version: 5 });
assert.equal(tied.checkins, undefined);
assert.equal(tripRecord.checkins, undefined, "A stop losing its majority clears all of its check-ins.");
await post({ ...other, version: 6 }, 404);
await post({ ...report, version: 6 });
await post({ ...change, action: "remove", id: a, token: trip.editToken, version: 7 });
assert.equal(tripRecord.checkins, undefined);
assert.equal((await post({ ...change, id: a, token: trip.editToken, voter: alice, version: 8 })).checkins, undefined);
await post({ ...report, version: 9 });
await post({ ...other, checkin: { id: a, name: "B" }, version: 10 });
tripRecord.checkins[0].at = Date.now() - store.CHECKIN_TTL_MS;
assert.deepEqual((await watch(alice)).checkins.map(row => row.name), ["B"], "A late timer cannot leak an expired status.");
await sharedPlans.expireCheckins._handler(context, timers.shift().args);
assert.equal(tripRecord.version, 12);
assert.equal(tripRecord.checkins.length, 1);
assert.equal(timers.length, 1);
assert.equal(timers[0].at, tripRecord.checkins[0].at + store.CHECKIN_TTL_MS);
tripRecord.checkins[0].at -= store.CHECKIN_TTL_MS;
await sharedPlans.expireCheckins._handler(context, timers.shift().args);
assert.equal(tripRecord.checkins, undefined);
assert.equal(tripRecord.checkinCleanupAt, undefined);
assert.equal(timers.length, 0);
assert.equal(tripRecord.version, 13);
await post({ ...report, version: 13 });
for (let i = 1; i < store.MAX_PLAN_VOTERS; i++) {
  tripRecord.checkins.push({ id: a, name: "QA", at: Date.now(), voterHash: i.toString(16).padStart(64, "0") });
}
await post({ ...report, voter: bob, version: 14 }, 429);
assert.equal((await post({ ...report, version: 14 })).checkins.length, store.MAX_PLAN_VOTERS);
assert.equal((await post({ ...report, version: 15, checkin: null })).checkins.length, store.MAX_PLAN_VOTERS - 1);
for (const raw of [alice, bob, trip.editToken, trip.viewToken, visitorIp]) {
  assert.ok(!JSON.stringify([plans, calls, timers]).includes(raw));
}
// Run a fresh Vercel handler with an isolated environment and a stubbed primary.
const vercel = {};
const originalFetch = globalThis.fetch;
const beforeProxy = calls.length;
const forwarded = [];
let upstream = () => Response.json(initial, { headers: { "set-cookie": "private=1" } });
globalThis.fetch = async (url, init) => {
  forwarded.push({ url, init });
  return upstream();
};
try {
  loadRoute(name => imports[name], vercel, { env: { ...process.env, VERCEL: "1" } });
  async function relay(body, status, origin = "https://ig-event.vercel.app") {
    const response = await vercel.POST(new Request("https://ig-event.vercel.app/api/shared-plans?private=1", {
      method: "POST", body: JSON.stringify(body), headers: {
        host: "ig-event.vercel.app", origin, "content-type": "application/json",
        cookie: "session=private", authorization: "Bearer private", "x-forwarded-for": visitorIp,
      },
    }));
    assert.equal(response.status, status);
    assert.match(response.headers.get("cache-control"), /no-store/);
    assert.equal(response.headers.get("set-cookie"), null);
    if (status === 200) return response.json();
    assert.equal(await response.text(), "");
  }
  await relay(create, 403, "https://other.test");
  await relay({ ...create, ids: [] }, 400);
  await relay({ ...report, longitude: 21 }, 400);
  await relay({ ...create, padding: "x".repeat(4097) }, 400);
  assert.equal(forwarded.length, 0);

  assert.deepEqual(await relay({ ...create, private: "discard" }, 200), initial);
  const { url, init } = forwarded[0];
  assert.equal(String(url), "https://eventzeka.com/api/shared-plans");
  assert.equal(init.method, "POST");
  assert.equal(init.cache, "no-store");
  assert.equal(init.credentials, "omit");
  assert.equal(init.redirect, "error");
  assert.ok(init.signal instanceof AbortSignal);
  assert.deepEqual(Object.fromEntries(new Headers(init.headers)), {
    "content-type": "application/json", origin: "https://eventzeka.com",
  });
  assert.deepEqual(JSON.parse(init.body), create);
  upstream = () => new Response("private", { status: 409 });
  await relay(report, 409);
  assert.deepEqual(JSON.parse(forwarded[1].init.body), { ...report, checkin: { id: a, name: "Žana Č" } });
  upstream = () => new Response("private", { status: 500 });
  await relay(create, 502);
  upstream = () => new Response("<html>private</html>", { headers: { "content-type": "text/html" } });
  await relay(create, 502);
  upstream = () => { throw new Error("Network unavailable"); };
  await relay(create, 503);
  assert.equal(forwarded.length, 5, "Never retry a write on the primary.");
  assert.equal(calls.length, beforeProxy, "No local Convex calls, even on upstream failure.");
} finally {
  globalThis.fetch = originalFetch;
}
console.log("QA passed: shared plans, Vercel forwarding, private group check-ins, votes, ordering, access, conflicts, limits and expiry.");
