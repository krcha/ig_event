import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import * as tour from "../convex/internal/reviewedTourLocations.ts";
import * as programme from "../convex/internal/reviewedProgrammeLocation.ts";
import { reviewedTourLocation, reviewedTourPendingRows } from "../convex/internal/reviewedTourProof.ts";
import { diagnoseCompleteAutomaticUniqueSourceProof } from "../convex/internal/automaticUniqueSourceProof.ts";
import { addReviewedRegionalProgrammeVenues } from "../convex/internal/migrations/reviewedOfficialVenueDirectoryAdditions.ts";
import { sourceOccurrenceProvenanceRepository } from "../convex/repositories/sourceOccurrenceProvenance.ts";

const stops = [
  [68, "2027-03-06", "Gradski kulturni centar Užice", 12, 30520],
  [71, "2027-03-08", "Centar za kulturu Valjevo", 13, 30521],
  [73, "2027-03-10", "Kulturni centar Zrenjanina", 14, 30523],
  [78, "2027-03-26", "Centar za kulturu Požarevac", 15, 30537],
];
for (const [, date, venue, promoter, tickets] of stops) {
  const location = reviewedTourLocation(date);
  assert.equal(location.venue, venue);
  assert.equal(location.promoterUrl, "https://longplay.rs/dogadjaj/amira-medunjanin-" + promoter + "/");
  assert.equal(location.ticketUrl, "https://tickets.rs/event/amira_medunjanin_" + tickets);
}
for (const date of ["2027-03-05", "2027-03-09", "2027-03-07", "2026-03-06", "2027-06-11"]) {
  assert.equal(reviewedTourLocation(date), undefined);
}
for (const mod of [tour, programme]) {
  const input = { id: "x", expectedUpdatedAt: 1 };
  const base = { _id: "x", date: "2027-03-06", updatedAt: 1, status: "pending", publicationState: "hidden" };
  for (const patch of [{ updatedAt: 2 }, { status: "approved" }, { reviewedBy: "human" }, { publicationState: "publishable" }]) {
    const ctx = { db: { get: () => ({ ...base, ...patch }) } };
    assert.match((await mod.apply._handler(ctx, input)).reason, /^no_verified_/);
  }
}

// Optional local replay uses an isolated in-memory snapshot. Source data,
// storage IDs and account credentials are never committed to this repository.
async function replay(path) {
  const { ctx, db, tables, P, A, evaluate } = await import(pathToFileURL(path).href);
  const beforeCount = tables.events.length;
  const sarajevo = structuredClone(A[640]);
  const outstanding = structuredClone(tables.sourceOccurrences.filter(r => ["expected", "deferred"].includes(r.state)));
  await addReviewedRegionalProgrammeVenues._handler(ctx, { dryRun: false });
  for (const i of [67, 72]) {
    const event = structuredClone(P[i]);
    assert.equal((await tour.apply._handler(ctx, { id: event._id, expectedUpdatedAt: event.updatedAt })).reason,
      "no_verified_tour_location");
    assert.equal((await evaluate(ctx, event)).approval, null);
    assert.deepEqual(db.get(event._id), event);
    assert.equal(event.publicationState, "hidden");
  }
  for (const [i, date, venue] of [...stops, [50, "2027-02-05", "Drugstore Belgrade"]]) {
    const { preview, apply } = i === 50 ? programme : tour;
    const before = structuredClone(P[i]);
    const input = { id: before._id, expectedUpdatedAt: before.updatedAt };
    const plan = await preview._handler(ctx, input);
    assert.equal(plan.place, venue);
    assert.match(plan.promoterUrl, /^https:\/\//);
    assert.match((await apply._handler(ctx, { ...input, expectedUpdatedAt: before.updatedAt - 1 })).reason, /^no_verified_/);
    const topology = () => sourceOccurrenceProvenanceRepository.loadAndAssertEventOccurrenceTopology(ctx, input.id);
    const original = await topology();
    for (const row of original.currentOccurrences) {
      const post = db.get(row.sourceDocumentId);
      for (const patch of [{ sourceRevision: 2 }, { analysisImageChecksumSha256: "stale" },
        { analysisResultJson: post.analysisResultJson + " " }, { caption: "cancelled" }]) {
        db.patch(post._id, patch);
        assert.match((await apply._handler(ctx, input)).reason, /^no_verified_/);
        db.patch(post._id, Object.fromEntries(Object.keys(patch).map(k => [k, post[k]])));
      }
    }
    if (i === 50) {
      const place = tables.venues.find(v => v.name === venue);
      const other = db.insert("events", { date, venueId: place._id, status: "approved" });
      assert.equal((await apply._handler(ctx, input)).reason, "no_verified_programme_location");
      db.delete(other);
    }
    assert.deepEqual(db.get(input.id), before);
    assert.deepEqual(await apply._handler(ctx, input), plan);
    const event = db.get(input.id);
    assert.equal(event.venue, venue);
    assert.equal(event.date, date);
    assert.equal(event.status, "approved");
    assert.equal(event.publicationState, "publishable");
    assert.equal(event.time, "TBD");
    assert.equal(event.timeStatus, "unknown");
    assert.equal(event.sourceOccurrenceKey, before.sourceOccurrenceKey);
    assert.equal(event.rawExtractionJson, before.rawExtractionJson);
    assert.equal((await diagnoseCompleteAutomaticUniqueSourceProof(ctx, event)).reason, "complete");
    const after = await topology();
    assert.deepEqual(after.links, original.links);
    assert.equal(after.currentOccurrences.length, i === 50 ? 1 : 2);
    for (const row of after.currentOccurrences) {
      assert.equal(row.venueId, event.venueId);
      const oldReceipt = original.receipts.find(r => r.sourceIdentity === row.sourceIdentity);
      const receipt = after.receipts.find(r => r.sourceIdentity === row.sourceIdentity);
      assert.deepEqual(receipt.satisfiedOccurrences, oldReceipt.satisfiedOccurrences);
      assert.deepEqual(receipt.deferredChildKeys, oldReceipt.deferredChildKeys);
      assert.deepEqual(receipt.expectedOccurrences, oldReceipt.expectedOccurrences.map(r =>
        r.key === row.sourceOccurrenceKey ? { ...r, venue } : r));
      assert.equal(row.factsJson, original.currentOccurrences.find(r => r._id === row._id).factsJson);
    }
    if (i !== 50) {
      const rows = after.currentOccurrences;
      const pending = outstanding.filter(r => rows.some(item => item.sourceIdentity === r.sourceIdentity));
      assert.equal(reviewedTourPendingRows(event, rows, pending), true);
      assert.equal(reviewedTourPendingRows(event, rows, [...pending, pending[0]]), false);
      assert.equal(reviewedTourPendingRows(event, rows, [pending[0], { ...pending[1], sourceRevision: 2 }]), false);
      assert.equal(reviewedTourPendingRows({ ...event, venue: "кућа" }, rows, pending), false);
      const post = db.get(rows[0].sourceDocumentId);
      db.patch(post._id, { sourceRevision: 2 });
      assert.equal((await diagnoseCompleteAutomaticUniqueSourceProof(ctx, event)).complete, false);
      db.patch(post._id, { sourceRevision: post.sourceRevision });
    }
    assert.equal(tables.automaticApprovalHolds.find(h => h.eventId === event._id).status, "resolved");
    assert.ok(tables.eventAuditLog.some(log => log.eventId === event._id &&
      log.action === plan.reason && JSON.parse(log.patchJson).promoterUrl === plan.promoterUrl));
    assert.match((await apply._handler(ctx, input)).reason, /^no_verified_/);
    assert.deepEqual(db.get(event._id), event);
  }
  assert.deepEqual(tables.sourceOccurrences.filter(r => ["expected", "deferred"].includes(r.state)), outstanding);
  assert.deepEqual(A[640], sarajevo);
  assert.equal(tables.events.length, beforeCount);
  console.log("Replay passed for four Amira concerts and MILA. Two unverified cities remain hidden.");
}

if (process.argv[2]) {
  const now = Date.now;
  Date.now = () => Date.parse("2027-01-02T12:00:00Z");
  try { await replay(process.argv[2]); } finally { Date.now = now; }
}
console.log("Reviewed tour location checks passed.");
