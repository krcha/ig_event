import assert from "node:assert/strict";
import { doubleSession, programmeReference, separateProgrammes, untimedListing } from "../lib/events/programme-context.ts";
import { isSensibleEventTitleForApproval as title } from "../lib/events/event-title-approval.ts";
import { programmeDates } from "../lib/events/programme-notice.ts";
import { withVenueReadScope, loadBoundedPublicVenueResolverRows as directory } from "../convex/venueResolver.ts";
import { attemptAutomaticPendingRepair } from "../convex/internal/autonomousModerationRepair.ts";
import { recheck } from "../convex/internal/programmeDecisions.ts";

const date = "2027-01-30";
const times = ["18:30", "20:30"];
const bill = "A Concert In Winter";
const rows = times.map(time => ({ date_evidence: { resolved_date: date }, title: bill, time, source_text: bill + " " + time }));
const fields = row => JSON.stringify({ sourceGroundingInstagramHandle: "stage", rowSourceText: row });
const [first, second] = rows.map((row, index) => ({
  _id: "show" + index, updatedAt: 3, sourceOccurrenceKey: "opaque" + index, status: "pending",
  date, venueId: "theatre", venueInstagramHandle: "stage", venue: "Grand Theatre", artists: [],
  title: bill, eventType: "live music", dateEvidenceIsRelative: false, dateEvidenceResolvedDate: date,
  timeStatus: "confirmed", time: row.time, instagramPostId: "schedule",
  rawExtractionJson: JSON.stringify({ schedule_entries: rows }), normalizedFieldsJson: fields(row.source_text),
  sourceCaption: bill + "\n30. januar 2027. 18:30 i 20:30",
}));
assert.ok(doubleSession(first, second));
assert.ok(!doubleSession(second, first));
for (const change of [{ time: "21:00" }, { title: "Another Show" }, { venueId: "other" }, { sourceConflictFields: ["time"] },
  { sourceCaption: "Otkazan je koncert" }, { instagramPostId: "different" }, { normalizedFieldsJson: fields("no proof") }])
  assert.ok(!doubleSession(first, { ...second, ...change }));
assert.ok(!doubleSession({ ...first, sourceCaption: "30. januar 2027. 18:30 - 20:30" }, second));
const listing = { ...first, instagramPostId: "old", time: "TBD", timeStatus: "unknown", status: "approved", publicationState: "publishable" };
assert.ok(untimedListing(first, listing));
assert.ok(!untimedListing(first, { ...listing, reviewedBy: "human" }));
assert.ok(!untimedListing(first, { ...listing, promotionTier: "featured" }));
const primary = { ...first, title: "Purple Lights", eventType: "arts & culture", artists: ["Glass Ensemble"],
  sourceCaption: "30. januar 2027. Purple Lights | Glass Ensemble" };
const copy = { ...primary, _id: "copy", instagramPostId: "post", time: "TBD", timeStatus: "unknown" };
assert.equal(programmeReference(copy, primary), "named_performance");
for (const change of [{ date: "2027-01-31" }, { venueId: "different" }, { artists: ["Different Ensemble"] },
  { sourceCaption: "30. januar. Otkazan je koncert Purple Lights" }, { time: "21:00", timeStatus: "confirmed" },
  { sourceCaption: "Throwback! Purple Lights 30. januar" }]) {
  assert.equal(programmeReference({ ...copy, ...change }, primary), undefined);
}
assert.equal(separateProgrammes(primary, copy), false);
assert.ok(title({ title: "A Techno Ballet Odyssey" }));
assert.ok(!title({ title: "a posle idemo dalje" }));
assert.deepEqual([...programmeDates("9 января 2027", 2026)], ["2027-01-09"]);
assert.equal(programmeDates("31 февраля 2027", 2027).size, 0);

let reads = 0;
const query = name => ({
  withIndex() { return this; },
  async take() { if (name === "venues") reads++; return []; },
});
const ctx = { db: { query } };
const scope = withVenueReadScope(ctx);
await Promise.all([directory(scope), directory(scope)]);
assert.equal(reads, 1);
await directory(scope, { includePending: true });
await directory(withVenueReadScope(ctx));
await directory(ctx);
assert.equal(reads, 4); // new transaction, different visibility and unscoped writes never reuse the rows
const tasks = [];
let hold;
const fake = {
  db: { query: () => ({ withIndex() { return this; }, take: () => hold ? [hold] : [] }),
    insert: (_name, row) => { hold = row; }, get: () => first },
  scheduler: { runAfter: (ms, ref, args) => tasks.push({ ms, ref, args }) },
};
const diagnostic = { expectedUpdatedAt: 3, holdReason: "duplicate_same_occurrence", repairCategory: "none",
  sourcePostId: "source", sourceRevision: 1 };
await attemptAutomaticPendingRepair(fake, first, diagnostic);
assert.equal(tasks.length, 2);
assert.deepEqual(tasks[1].args, { id: first._id, expectedUpdatedAt: 3 });
await attemptAutomaticPendingRepair(fake, first, diagnostic);
assert.equal(tasks.length, 2);
assert.deepEqual(await recheck._handler(fake, { id: first._id, expectedUpdatedAt: 2 }), { reason: "stale" });
console.log("Programme references, split sessions, bounded reads and retry safeguards passed.");

const { confirmedProgrammeBookmark, programmeBookmark } = await import("../convex/eventDomain/programmeSources.ts");
const main = { ...primary, status: "approved", publicationState: "publishable" };
const alias = { ...copy, sourceOccurrenceKey: "old-row", reviewedDuplicateOf: main._id,
  status: "approved", publicationState: "hidden" };
const stamp = programmeBookmark(alias, alias.updatedAt, main);
const log = { actor: "service:programme-rows-v1", action: "programme_reference",
  patchJson: JSON.stringify({ bookmark: stamp }) };
let history = [log];
const ledger = { db: { query: () => ({ withIndex() { return this; }, order() { return this; }, take: () => history }) } };
assert.ok(await confirmedProgrammeBookmark(ledger, alias, main));
for (const change of [{ updatedAt: 5 }, { status: "pending" }, { reviewedDuplicateOf: "unrelated" },
  { sourceOccurrenceKey: "another-post" }]) assert.ok(!await confirmedProgrammeBookmark(ledger, { ...alias, ...change }, main));
for (const change of [{ date: "2027-01-31" }, { venueId: "other" }, { publicationState: "hidden" },
  { reviewedDuplicateOf: "chain" }]) assert.ok(!await confirmedProgrammeBookmark(ledger, alias, { ...main, ...change }));
for (const entries of [[], [{ ...log, actor: "other" }], [{ ...log, patchJson: "invalid" }]]) {
  history = entries;
  assert.ok(!await confirmedProgrammeBookmark(ledger, alias, main));
}

// The receipt and first-class occurrences must agree after a formerly
// out-of-window tour stop becomes a verified calendar date.
const { retireResolvedSourceChildren: retire } = await import("../convex/sourceOccurrences.ts");
const key = "instagram-source-child-v1:" + "a".repeat(64);
const replay = { expectedKeys: ["concert"], deferredChildKeys: [], observedChildKeys: [key], sourceFingerprint: "f", sourceIdentity: "tour" };
const post = { _id: "tour-post", sourceRevision: 2 };
const deferred = { _id: "slot", sourceDocumentId: post._id, sourceRevision: post.sourceRevision, sourceFingerprint: "f",
  sourceOccurrenceKey: key, sourceIdentity: "tour", occurrenceDateKey: "unknown-date", state: "deferred" };
let current, epoch = { _id: "epoch", currentEpoch: 10, verifiedEpoch: 10 };
const memory = { db: {
  query(name) {
    const seen = {};
    return { withIndex(index, select) { select(this); return this; },
      eq(k, v) { seen[k] = v; return this; },
      take() { return name === "sourceOccurrenceTopologyEpoch" ? [epoch] : []; },
      unique() { assert.equal(name, "sourceOccurrences"); assert.deepEqual(seen, { sourceIdentity: "tour", sourceOccurrenceKey: key }); return current; } };
  },
  patch(id, patch) { if (id === "slot") Object.assign(current, patch); else if (id === "epoch") Object.assign(epoch, patch); else assert.fail(); },
} };
for (const changes of [{state:"satisfied"}, {canonicalEventId:"real"}, {sourceRevision:1}, {sourceFingerprint:"changed"},
  {sourceDocumentId:"other"}, {occurrenceDateKey:"2027-05-25"}]) {
  current = { ...deferred, ...changes };
  assert.equal(await retire(memory, replay, post), 0);
}
current = { ...deferred };
for (const changes of [{deferredChildKeys:[key]}, {observedChildKeys:[]}, {expectedKeys:[]}])
  assert.equal(await retire(memory, { ...replay, ...changes }, post), 0);
assert.equal(epoch.currentEpoch, 10);
assert.equal(await retire(memory, replay, post, [key]), 1);
assert.equal(current.state, "superseded");
assert.equal(await retire(memory, replay, post, [key]), 0);
assert.ok(epoch.currentEpoch > 10);
assert.equal(epoch.verifiedEpoch, epoch.currentEpoch);
