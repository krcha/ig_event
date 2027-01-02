import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { submit, list, review } from "../convex/issueReports.ts";
import { checkPublicSavedListings, getMyLibrary, toggleMySavedEvent } from "../convex/users.ts";
import { parseIssue, topics } from "../lib/reports/issues.ts";
import { reasons } from "../lib/reports/copy.ts";
import { readSmallJson, reporterDigest, sameOrigin } from "../lib/reports/request.ts";
import { compareSavedFacts, savedFacts } from "../lib/user-library/saved-changes.ts";
import { checkGuestSaves } from "../lib/user-library/check-guest-saves.ts";
import { isProgrammeFilter, programmeDays, programmeReasonLabel } from "../lib/events/programme-queue.ts";
import { queue as programmeQueue } from "../convex/programmeReview.ts";

const id = "a".repeat(32);
const venueId = "v".repeat(32);
const venue = { _id: venueId, publicStatus: "published", name: "QA Venue", location: "Public street 5", category: "club", instagramHandle: "qavenue" };
const event = {
  _id: id, status: "approved", eventType: "nightlife", title: "QA evening", venue: venue.name, venueId,
  date: "2027-01-21", time: "21:00", artists: [], ticketPrice: "1200 RSD", updatedAt: 1,
  instagramPostId: "qa-public-post", instagramPostUrl: "https://www.instagram.com/p/QAPost/",
  sourceCaption: "QA evening", sourcePostedAt: "2026-12-01T00:00:00Z", venueInstagramHandle: venue.instagramHandle,
  humanReviewedLegacySourcePolicyVersion: 1, reviewedAt: 1, reviewedBy: "qa-operator",
  moderationNote: "Checked against the original persisted Instagram source.",
};
event.normalizedFieldsJson = JSON.stringify({
  sourceGroundingVersion: 4, sourceGroundingEvidence: "instagram_caption", sourceGroundingSourceKind: "caption",
  sourceGroundingSourceCaption: event.sourceCaption, sourceGroundingInstagramPostId: event.instagramPostId,
  sourceGroundingInstagramPostUrl: event.instagramPostUrl, sourceGroundingInstagramHandle: venue.instagramHandle,
  humanReviewedLegacySourcePolicyVersion: 1, normalizedIsValid: true, titleUsedFallback: false,
  dateSuspiciousYear: false, title: event.title, normalizedDate: event.date, time: event.time,
});

const tables = {
  issueReports: [], users: [], venues: [venue], events: [event], savedEvents: [], userSavedEvents: [], savedEventMigrationState: [], favoriteVenues: [],
  scrapedPosts: [{ _id: "qa-source", handle: venue.instagramHandle, username: venue.instagramHandle, postId: event.instagramPostId,
    instagramPostUrl: event.instagramPostUrl, caption: event.sourceCaption, postedAt: event.sourcePostedAt }],
};
const find = key => Object.values(tables).flat().find(row => row._id === key);
let uid = 0;
const db = {
  get: async key => structuredClone(find(key) ?? null),
  async insert(table, row) {
    assert.ok(["users", "savedEvents", "issueReports"].includes(table));
    const key = "key" + ++uid;
    tables[table].push({ ...row, _id: key });
    return key;
  },
  async patch(key, patch) {
    const row = find(key);
    assert.ok(tables.users.includes(row) || tables.issueReports.includes(row));
    Object.assign(row, patch);
  },
  query(table) {
    let rows = tables[table] ?? [];
    const q = {
      eq(field, value) { rows = rows.filter(row => isDeepStrictEqual(row[field], value)); return q; },
      gte(field, value) { rows = rows.filter(row => row[field] >= value); return q; },
      withIndex(_, configure) { configure(q); return q; },
      order(order) { if (order === "desc") rows = [...rows].reverse(); return q; },
      take: async size => rows.slice(0, size),
      first: async () => rows[0] ?? null,
      unique: async () => { assert.ok(rows.length < 2); return rows[0] ?? null; },
      paginate: async ({ numItems }) => ({ page: rows.slice(0, numItems), isDone: rows.length <= numItems }),
    };
    return q;
  },
};
const context = subject => ({ db, auth: { getUserIdentity: async () => subject ? { subject } : null } });
const member = context("member");
const admin = context("qa-admin");
const guest = context(null);
const serviceSecret = "offline-test";
process.env.CRON_SECRET = serviceSecret;
process.env.ADMIN_CLERK_USER_IDS = "qa-admin";

for (const locale of ["sr", "en", "ru"]) {
  for (const topic of Object.values(topics).flat()) assert.ok(reasons[locale][topic]);
}
for (const body of [undefined, {}, { kind: "event", id, reason: "hours", evidence: "Wrong hours" },
  { kind: "venue", id: venueId, reason: "price", evidence: "Wrong price" },
  { kind: "event", id, reason: "time", evidence: "   " }, { kind: "event", id, reason: "time", evidence: "x".repeat(601) }]) {
  assert.equal(parseIssue(body), null);
}
assert.deepEqual(parseIssue({ kind: "event", id, reason: "time", evidence: "   Starts    at 22h ", state: "resolved" }),
  { kind: "event", id, reason: "time", evidence: "Starts at 22h" });
const headers = new Headers({ host: "eventzeka.test", origin: "https://eventzeka.test", "content-type": "application/json" });
assert.ok(sameOrigin(headers));
headers.set("origin", "https://cross-site.test");
assert.ok(!sameOrigin(headers));
for (const body of ["bad", JSON.stringify("č".repeat(3000))]) {
  assert.equal(await readSmallJson(new Request("https://eventzeka.test", { method: "POST", headers, body })), null);
}
const digest = reporterDigest(serviceSecret, "127.0.0.1", new Date(0));
assert.notEqual(digest, reporterDigest(serviceSecret, "127.0.0.1", new Date(86_400_000)));
const args = { target: { kind: "event", id }, reason: "time", evidence: "Starts at 22h, check the poster", reporterDigest: digest, serviceSecret };
const page = { state: "open", cursor: null };
await assert.rejects(submit._handler(guest, { ...args, serviceSecret: "wrong" }));
await assert.rejects(submit._handler(admin, { ...args, serviceSecret: "wrong" }));
await assert.rejects(list._handler(member, page));
assert.equal(await submit._handler(guest, args), "accepted");
assert.equal(await submit._handler(guest, args), "accepted");
assert.equal(await submit._handler(guest, { ...args, reporterDigest: "b".repeat(64) }), "accepted");
assert.equal(tables.issueReports.length, 1);
const queue = await list._handler(admin, page);
assert.equal(queue.items.length, 1);
assert.ok(!JSON.stringify(queue).includes(digest));
const resolution = { id: queue.items[0]._id, resolution: "resolved", note: "Original poster verified." };
await assert.rejects(review._handler(member, resolution));
await assert.rejects(review._handler(admin, { ...resolution, note: "" }));
assert.equal(await review._handler(admin, resolution), true);
assert.equal(await review._handler(admin, { ...resolution, resolution: "dismissed" }), false);
assert.equal((await list._handler(admin, page)).items.length, 0);
assert.equal(event.time, "21:00", "Visitor and moderator decisions must not rewrite public facts.");
const place = { ...args, target: { kind: "venue", id: venueId }, reason: "hours" };
for (const category of ["promoter", "club"]) {
  venue.category = category;
  assert.equal(await submit._handler(guest, place), category === "promoter" ? "unavailable" : "accepted");
}
for (const reason of ["closed", "address", "other"]) assert.equal(await submit._handler(guest, { ...place, reason }), "accepted");
assert.equal(await submit._handler(guest, { ...place, reason: "duplicate" }), "limited");

const original = savedFacts(event);
assert.deepEqual(compareSavedFacts(original, savedFacts({ ...event, time: "21h" })), []);
assert.deepEqual(compareSavedFacts(original, savedFacts({ ...event, date: "2027-01-23", time: "23:00", venue: "New venue",
  venueLocation: "New address", ticketPrice: "1400 RSD", reviewedNotice: "Sold out!" })), ["date", "time", "venue", "address", "price", "soldOut"]);
assert.deepEqual(compareSavedFacts(original, { ...original, notice: "Not cancelled" }), ["notice"]);
assert.deepEqual(compareSavedFacts(original, { ...original, notice: "Otkazano" }), ["cancelled"]);
assert.deepEqual(compareSavedFacts(original, { ...original, price: "", time: "" }), ["time", "price"]);
assert.deepEqual(compareSavedFacts(undefined, original), []);
await assert.rejects(checkPublicSavedListings._handler(guest, { ids: Array(17).fill(id) }));
await toggleMySavedEvent._handler(member, { eventId: id, saved: true });
assert.equal((await getMyLibrary._handler(member, {})).savedEvents[0].changes, undefined);
venue.location = "New street 21";
event.reviewedSourceUpdate = { sourceUrl: "https://www.instagram.com/p/QAPost2/", text: "Sold out", sourceEventId: "other" };
await toggleMySavedEvent._handler(member, { eventId: id, saved: true });
const mine = await getMyLibrary._handler(member, {});
assert.deepEqual(mine.savedEvents[0].changes, ["address", "soldOut"]);
assert.equal(mine.savedEvents[0].venueLocation, venue.location);
const listing = (await checkPublicSavedListings._handler(guest, { ids: [id] }))[0];
assert.equal(listing.reviewedNotice, "Sold out");
assert.equal(listing.sourceCaption, undefined);
assert.equal(listing.instagramPostUrl, event.instagramPostUrl);
assert.equal(listing.moderationNote, undefined);
const old = { ...event, _id: "other", reviewedDuplicateOf: event._id, title: "Old headline", publicationState: "hidden" };
tables.events.push(old);
const oldResult = (await checkPublicSavedListings._handler(guest, { ids: [old._id] }))[0];
assert.equal(oldResult._id, old._id);
assert.equal(oldResult.title, event.title);
await toggleMySavedEvent._handler(member, { eventId: old._id, saved: true });
assert.equal((await getMyLibrary._handler(member, {})).savedEvents.length, 1);
old.reviewedDuplicateOf = "missing";
assert.deepEqual(await checkPublicSavedListings._handler(guest, { ids: [old._id] }), [null]);
tables.events.pop();
const controller = new AbortController();
const check = (response, ids = [event]) => checkGuestSaves(ids, controller.signal, async () => response);
assert.deepEqual((await check(Response.json([listing]))).checked.get(id).changes, ["address", "soldOut"]);
assert.equal((await check(Response.json([null]))).checked.get(id), null);
for (const response of [Response.json([]), Response.json([{}]), new Response(null, { status: 503 })]) {
  const result = await check(response);
  assert.equal(result.failed, true);
  assert.equal(result.checked.size, 0, "Errors must not be reported as a withdrawal.");
}
for (const [publicationReason, kind] of [
  ["reviewed_venue_cancellation", "cancelled"], ["reviewed_venue_postponement", "postponed"], ["pending_verification", "unavailable"],
]) {
  Object.assign(event, { publicationReason, publicationState: "hidden", publicationPolicyVersion: 1 });
  const library = await getMyLibrary._handler(member, {});
  assert.deepEqual(library.savedEvents, []);
  assert.equal(library.savedNotices[kind], 1);
  assert.ok(!JSON.stringify(library).includes(event.title));
  assert.ok(!JSON.stringify(library).includes(id));
  assert.deepEqual(await checkPublicSavedListings._handler(guest, { ids: [id] }), [null]);
  assert.equal(await submit._handler(guest, { ...args, reporterDigest: "c".repeat(64) }), "unavailable");
  assert.equal((await getMyLibrary._handler(context("stranger"), {})).savedNotices[kind], 0);
}
assert.equal(isProgrammeFilter("toString"), false);
assert.equal(isProgrammeFilter(["holds"]), false);
assert.equal(isProgrammeFilter("pairs"), true);
{
  const held = {
    ...event, _id: "held", status: "approved", date: "2027-01-02", title: "DEBAKL", artists: ["GILIĆ"],
    venueId: undefined, venue: "", venueInstagramHandle: undefined, time: "TBD", ticketPrice: undefined,
    publicationState: "pending_verification", publicationReason: "venue_unresolved",
    normalizedFieldsJson: JSON.stringify({
      sourceGroundingInstagramHandle: "gastrosor.rs", rowSourceText: "02.01. SUBOTA DEBAKL GILIĆ",
      sharedScheduleContext: { venue: { applies_to_all: true, value: "Pola Pola", evidence: "POLAPOLA" } },
    }),
  };
  tables.events.push(held, {
    ...held, _id: "second", title: "VESPA FEST", venue: "Vespa", artists: ["Dolce Vita"],
    timeStatus: "confirmed", time: "21:00", ticketPrice: "Ulaz slobodan",
    normalizedFieldsJson: JSON.stringify({ sourceGroundingInstagramHandle: "gastrosor.rs", rowSourceText: "02.01. 21h Dolce Vita" }),
  });
  const args = { day: held.date, filter: "holds" };
  await assert.rejects(programmeQueue._handler(member, args), /Admin access/);
  const { rows } = await programmeQueue._handler(admin, args);
  const first = rows.find(row => row.id === held._id);
  assert.equal(first.handle, "gastrosor.rs");
  assert.equal(first.venue, "Pola Pola");
  assert.ok(first.detail.includes("POLAPOLA"));
  assert.equal(first.summary, "GILIĆ");
  assert.equal(rows.find(row => row.id === "second").summary, "21:00 · Dolce Vita · Ulaz slobodan");
  assert.match(programmeReasonLabel(first.reason), /directory/);
  assert.match(programmeReasonLabel("occurrence_incomplete"), /dates and acts/);
}
const row = { id, title: "Act A", handle: "@qa", source: "https://instagram.com/p/QAPost/?tracking=private", day: "2027-01-21", reason: "time", detail: "" };
const rows = [
  { ...row, id: "later", day: "2027-01-28" },
  { ...row, id: "soon", day: "2027-01-27" },
  row, row, { ...row, id: "second", source: "https://m.instagram.com/reel/QAPost/" },
];
const groups = programmeDays(rows, row.day);
assert.deepEqual(groups.map(group => [group.day, group.priority]), [["2027-01-21", true], ["2027-01-27", true], ["2027-01-28", false]]);
const first = [...groups[0].sources.values()][0];
assert.equal(first.url, "https://www.instagram.com/p/QAPost/");
assert.equal(first.listings.length, 2, "Page boundaries must not duplicate listings.");
for (const source of ["javascript:alert(1)", "https://instagram.com.attacker.test/p/x", "https://admin@example.test/p/x",
  "https://example.test@instagram.com/p/x", "https://www.instagram.com/login/", ""]) {
  const [day] = programmeDays([{ ...row, source }], row.day);
  assert.equal([...day.sources.values()][0].url, "");
}
console.log("QA passed for private reports, rate limits, moderation and programme queues, save changes, guest checks and hidden-event privacy.");
