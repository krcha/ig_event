import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as sharedPlans from "../convex/sharedPlans.ts";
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
const context = { db, auth: { getUserIdentity: async () => null } };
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
const imports = {
  "node:crypto": crypto, "@/convex/_generated/api": { api: { sharedPlans } },
  "@/lib/reports/request": requests, "@/lib/user-library/shared-plan-store": store,
  "@/lib/analytics/geolocation": { getTrustedVisitorIp: () => "192.0.2.1" },
  "@/lib/convex/server": {
    requireServiceSecret: () => secret,
    createConvexHttpClient: () => ({ query: invoke, mutation: invoke }),
  },
};
const route = {};
const code = ts.transpileModule(readFileSync("app/api/shared-plans/route.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
new Function("require", "exports", code)(name => imports[name], route);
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
console.log("QA passed: shared plans, permission boundaries, visibility, version conflicts, limits and expiry.");
