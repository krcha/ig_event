import assert from "node:assert/strict";
import {
  getByHandle, getIngestionContextsByHandles, listActiveSourcesPage,
  setManualDailyVenue, setRole, syncFollowingSnapshot,
} from "../convex/instagramSources.ts";
import { loadFollowedInstagramSourceHandles } from "../lib/pipeline/ingestion/venue-context.ts";

const serviceSecret = "offline-daily";
process.env.CRON_SECRET = serviceSecret;
process.env.ADMIN_CLERK_USER_IDS = "qa-admin";
const handle = "test.venue";
const venue = {
  _id: "venue", name: "Test", category: "club", publicStatus: "published", scrapeActive: true,
  instagramHandle: handle, normalizedInstagramHandle: handle, updatedAt: 15,
};
const followed = { _id: "followed", handle: "followed", active: true, role: "unknown", lastSeenFollowingAt: 20 };
const catalog = { _id: "catalog", handle: "catalog", active: true, role: "unknown" };
const tables = {
  instagramSources: [followed, catalog], venues: [venue], venueIdentities: [], instagramFollowingSyncState: [],
};
const find = id => Object.values(tables).flat().find(row => row._id === id);
const db = {
  get: async id => structuredClone(find(id) ?? null),
  async insert(table, values) {
    assert.ok(["instagramSources", "instagramFollowingSyncState"].includes(table));
    const _id = table + tables[table].length;
    tables[table].push({ _id, ...values });
    return _id;
  },
  async patch(id, values) {
    const row = find(id);
    assert.ok(tables.instagramSources.includes(row) || tables.instagramFollowingSyncState.includes(row));
    Object.assign(row, values);
  },
  query(table) {
    let rows = tables[table];
    const q = {
      eq(field, value) { rows = rows.filter(row => row[field] === value); return q; },
      withIndex(_, configure) { configure(q); return q; },
      take: async n => rows.slice(0, n),
      unique: async () => { assert.ok(rows.length <= 1); return rows[0] ?? null; },
      async paginate({ cursor }) {
        const start = Number(cursor ?? 0);
        return { page: rows.slice(start, start + 1), isDone: start + 1 >= rows.length, continueCursor: String(start + 1) };
      },
    };
    return q;
  },
};
const ctx = { db, auth: { getUserIdentity: async () => null } };
const api = {
  async query(name, args) {
    assert.equal(args.serviceSecret, serviceSecret);
    if (name === "instagramSources:listActiveSourcesPage") return listActiveSourcesPage._handler(ctx, args);
    assert.equal(name, "instagramSources:getIngestionContextsByHandles");
    assert.deepEqual(args.handles, [handle], "Only opt-ins need a targeted venue check.");
    return getIngestionContextsByHandles._handler(ctx, args);
  },
};
const daily = () => loadFollowedInstagramSourceHandles(api, serviceSecret);
const snapshot = (handles, snapshotComplete = true) => syncFollowingSnapshot._handler(ctx, {
  sourceHandle: "qa", providerSucceeded: true, snapshotComplete, malformedItemCount: 0,
  rawItemCount: handles.length, maxItems: 25, accounts: handles.map(handle => ({ handle })), startedAt: 1, serviceSecret,
});
const current = () => getByHandle._handler(ctx, { handle, serviceSecret });
const args = {
  handle: "@Test.Venue", venueId: venue._id, enabled: true,
  expectedVenueUpdatedAt: venue.updatedAt, expectedSourceUpdatedAt: null, serviceSecret,
};
const enroll = patch => setManualDailyVenue._handler(ctx, { ...args, ...patch });
const toggle = async enabled => enroll({ enabled, expectedSourceUpdatedAt: (await current()).updatedAt });
const before = structuredClone(tables);
assert.deepEqual(await daily(), ["followed"]);
const admin = { db, auth: { getUserIdentity: async () => ({ subject: "qa-admin" }) } };
await assert.rejects(setManualDailyVenue._handler(admin, { ...args, serviceSecret: "wrong" }));
for (const patch of [{ handle: "other" }, { handle: "bad!" }, { expectedVenueUpdatedAt: 0 }, { venueId: "missing" },
  { serviceSecret: "wrong" }, { enabled: false }, { expectedSourceUpdatedAt: 10 }]) await assert.rejects(enroll(patch));
for (const patch of [{ scrapeActive: false }, { publicStatus: "hidden" }, { category: "promoter" }]) {
  Object.assign(venue, patch);
  await assert.rejects(enroll({}), /physical venue/);
  Object.assign(venue, before.venues[0]);
}
tables.venues.push({ ...venue, _id: "ambiguous" });
await assert.rejects(enroll({}), /Ambiguous/);
tables.venues.pop();
tables.venueIdentities.push({ kind: "provider_account", active: true, provider: "instagram", normalizedValue: handle, venueId: "other" });
await assert.rejects(enroll({}), /Ambiguous/);
tables.venueIdentities.pop();
for (const patch of [{ active: false }, { role: "promoter" }, { venueId: "other" }]) {
  tables.instagramSources.push({ _id: "existing", handle, active: true, role: "unknown", updatedAt: 9, ...patch });
  await assert.rejects(enroll({ expectedSourceUpdatedAt: 9 }), /inactive or conflicting/);
  tables.instagramSources.pop();
}
assert.deepEqual(tables, before);
const added = await enroll({});
assert.equal(added.updated, true);
const source = find(added.sourceId);
assert.equal(source.active, true);
assert.equal(source.role, "venue");
assert.equal(source.venueId, venue._id);
assert.equal(source.lastSeenFollowingAt, undefined);
assert.equal((await current()).manualDaily, true);
assert.deepEqual(tables.instagramSources.slice(0, 2), before.instagramSources);
assert.equal(tables.instagramFollowingSyncState.length, 0);
await assert.rejects(enroll({}), /changed/);
assert.equal((await toggle(true)).updated, false);
await assert.rejects(setRole._handler(ctx, { handle, serviceSecret, role: "promoter" }), /manual/);
const both = ["followed", handle];
assert.deepEqual(await daily(), both);
followed.active = false;
await assert.rejects(daily(), /No complete/, "Opt-ins cannot masquerade as a complete snapshot.");
followed.active = true;
source.lastFetchAttemptAt = 42;
const untouched = structuredClone(source);
await snapshot(["other"], false);
assert.deepEqual(source, untouched);
const result = await snapshot(["followed"]);
assert.equal(result.deactivatedCount, 1);
assert.equal(catalog.active, false);
assert.deepEqual(source, untouched);
assert.deepEqual(await daily(), both);
await snapshot(both);
assert.equal(source.lastSeenFollowingAt, followed.lastSeenFollowingAt);
assert.deepEqual(await daily(), both, "A venue in both sets is fetched once.");
venue.scrapeActive = false;
assert.deepEqual(await daily(), ["followed"]);
venue.scrapeActive = true;
venue.publicStatus = "hidden";
assert.deepEqual(await daily(), ["followed"]);
venue.publicStatus = "published";
source.lastSeenFollowingAt -= 1;
await assert.rejects(daily(), /snapshot changed/);
const historical = source.lastSeenFollowingAt;
await snapshot(["followed"]);
assert.equal(source.lastSeenFollowingAt, historical);
assert.ok(source.followingEndedAt);
assert.deepEqual(await daily(), both, "Historical follow observations cannot poison the new snapshot.");
await toggle(false);
assert.equal(source.active, false);
assert.deepEqual(await daily(), ["followed"]);
await toggle(true);
assert.deepEqual(await daily(), both);
await snapshot(both);
assert.equal(source.followingEndedAt, undefined);
await toggle(false);
assert.deepEqual(await daily(), both, "Removing the override preserves genuine following.");
await snapshot(["followed"]);
assert.deepEqual(await daily(), ["followed"]);
assert.equal(source.lastFetchAttemptAt, 42);
assert.deepEqual(tables.venues, before.venues);
console.log("QA passed: scoped, reversible manual daily enrollment and genuine following reconciliation.");
