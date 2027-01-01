// Run with node --import ./scripts/register-ts-paths.mjs --experimental-strip-types scripts/qa-profiles.mjs
import assert from "node:assert/strict";
import { follow, library, people, save, summary } from "../convex/profiles.ts";

const rows = new Map();
const reads = [];
let seq = 0;
const db = {
  async get(id) { return rows.get(id) ?? null; },
  async insert(name, data) {
    const id = name + "-" + ++seq;
    rows.set(id, { ...data, _id: id });
    return id;
  },
  async delete(id) { rows.delete(id); },
  async patch(id, patch) { rows.set(id, { ...rows.get(id), ...patch }); },
  query(name) {
    reads.push(name);
    let items = [...rows.values()].filter(row => row._id.startsWith(name + "-"));
    return {
      withIndex(_, fn) {
        const filter = {
          eq(k, v) { items = items.filter(row => row[k] === v); return filter; },
          gte(k, v) { items = items.filter(row => row[k] >= v); return filter; },
          lt(k, v) { items = items.filter(row => row[k] < v); return filter; },
        };
        fn(filter);
        return this;
      },
      order() { return this; },
      unique() { assert.ok(items.length <= 1); return items[0] ?? null; },
      take(n) { return items.slice(0, n); },
      paginate({ numItems }) {
        assert.ok(numItems <= 24);
        return { page: items.slice(0, numItems), isDone: true };
      },
    };
  },
};
const viewer = subject => ({ db, auth: { getUserIdentity: async () => subject ? { subject, email: subject + "@example.test" } : null } });
const a = viewer("subject-A"), b = viewer("subject-B"), outsider = viewer("subject-C");
for (const fn of [summary, people, save, follow, library]) {
  await assert.rejects(fn._handler(viewer(null), {}), /Authentication required/);
}
const create = (ctx, handle, extra = {}) => save._handler(ctx, { handle, listed: true, shareEvents: false, shareVenues: false, ...extra });
const search = (ctx, term, view = "search") => people._handler(ctx, { term, view, cursor: null });
assert.equal(await summary._handler(a, {}), null);
assert.equal((await create(a, "mail@example.test")).error, "invalid");
assert.equal((await create(a, "@Ana")).profile.handle, "ana");
assert.equal((await create(b, "ANA")).error, "taken");
const { profile: initial } = await create(b, "Marko");
assert.equal(initial.shareEvents, false);
assert.equal(initial.shareVenues, false);
assert.deepEqual((await search(a, "ana")).people, [], "Exclude viewer");
assert.deepEqual((await search(a, "m")).people, [], "No broad account scans");
assert.deepEqual((await search(a, "mar")).people, [], "No matching by prefix");
const [other] = (await search(a, "@Marko")).people;
const [self] = (await search(b, "ANA")).people;
assert.deepEqual(Object.keys(other).sort(), ["following", "followsMe", "handle", "id", "listed"]);
assert.equal(other.handle, "marko");
const toggle = (ctx, person, value) => follow._handler(ctx, { id: person.id, follow: value });
await assert.rejects(toggle(a, self, true));
await assert.rejects(toggle(outsider, other, true), /Invalid follow/);
await toggle(a, other, true);
await toggle(a, other, true);
assert.equal((await summary._handler(a, {})).following, 1, "Repeat requests are idempotent");
assert.equal((await summary._handler(b, {})).followers, 1);
await toggle(b, self, true);
assert.deepEqual((await search(a, "", "followers")).people, []);
assert.deepEqual((await search(b, "", "following")).people, []);
const [friend] = (await search(a, "marko")).people;
assert.equal(friend.followsMe && friend.following, true);
assert.equal((await search(b, "ana")).people[0].id, self.id);

const venueId = await db.insert("venues", { name: "A", location: "City", privateNote: "private", publicStatus: "published" });
const hiddenId = await db.insert("venues", { name: "B", publicStatus: "hidden" });
for (const id of [venueId, hiddenId]) await db.insert("favoriteVenues", { userId: "subject-B", venueId: id });
const eventId = await db.insert("events", { title: "Pending", date: "2099-01-01", status: "pending" });
await db.insert("savedEvents", { userId: "subject-B", eventId, createdAt: 1 });
const shared = () => library._handler(a, { id: other.id });
reads.length = 0;
assert.deepEqual(await shared(), { events: null, venues: null });
assert.deepEqual(reads, [], "Neither private collection was read");
await create(b, "Marko", { shareVenues: true });
reads.length = 0;
assert.deepEqual(await shared(), { venues: [{ _id: venueId, name: "A", location: "City" }], events: null });
assert.ok(!reads.includes("savedEvents"));
await create(b, "Marko", { shareEvents: true });
reads.length = 0;
assert.deepEqual(await shared(), { events: [], venues: null }, "Unapproved events stay private");
assert.ok(reads.includes("savedEvents") && !reads.includes("favoriteVenues"));
await create(b, "Marko", { listed: false, shareEvents: true, shareVenues: true });
assert.equal(await shared(), null, "A direct id cannot bypass visibility");
assert.deepEqual((await search(a, "marko")).people, []);
assert.equal((await summary._handler(b, {})).shareEvents, false);
await toggle(a, other, false);
await toggle(a, other, false);
assert.equal((await summary._handler(b, {})).followers, 0);
await assert.rejects(toggle(a, other, true), /unavailable/);
console.log("Social profiles QA passed: sign-in, alias ownership, two-way follows, independent list consent and publication checks.");

await import("./qa-profile-settings.mjs");
