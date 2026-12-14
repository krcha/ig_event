import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { apply, preview, release, rollback, verify } from "../convex/internal/reviewedReceiptCompaction.ts";
import {
  advanceRetentionReceiptCoverage, assertCompleteRetentionReceiptCoverage, auditRetentionReceiptCoverageBatch,
  loadCompleteRetentionReceiptReferences, RECEIPT_COMPACTION_KEY,
} from "../convex/internal/retentionReceiptCoverage.ts";
import { assertExistingSourceOccurrenceReceiptWithinBounds } from "../convex/internal/sourceOccurrenceReceipts.ts";
import { isEventPubliclyVisible } from "../convex/publicationPolicy.ts";
import { sourceOccurrenceProvenanceRepository } from "../convex/repositories/sourceOccurrenceProvenance.ts";
import { buildInstagramSourceOccurrenceFingerprint } from "../lib/domain/occurrences/source-fingerprint.ts";

function fixture() {
  const post = {
    _id: "post", instagramPostUrl: "https://www.instagram.com/p/QAFIXTURE/", postId: "QAFIXTURE",
    handle: "qa", username: "qa", sourceRevision: 1, postedAt: "2020-10-10T12:00:00Z",
    caption: "November jazz concerts at 21:00", analysisModel: "gpt-6-luna", analysisIsEvent: true,
    analysisContractVersion: "event_evidence_v2", analysisRevision: 1, analysisResultJson: '{"is_event":true}',
  };
  const source = {
    sourceIdentity: "instagram-source-identity-v1:QAFIXTURE",
    sourceFingerprint: buildInstagramSourceOccurrenceFingerprint(post),
  };
  const events = Array.from({ length: 29 }, (_, index) => {
    const date = `2020-11-${String(index + 1).padStart(2, "0")}`;
    const fields = {
      title: "Autumn Jazz Quartet", artists: [], time: "21:00", timeEvidenceKind: "start_time_stated",
      timeSource: "caption", timeConfidence: 1, timeStatus: "confirmed", timeEvidenceText: "21:00",
      dateEvidenceText: date, dateEvidenceResolvedDate: date, dateEvidenceSource: "caption",
      dateEvidenceIsRelative: false, sourceConflictFields: [],
    };
    const normalizedFieldsJson = JSON.stringify({
      ...fields, normalizedDate: date, normalizedVenue: "Jazz Club",
      sourceGroundingInstagramPostId: post.postId, sourceGroundingInstagramPostUrl: post.instagramPostUrl,
      sourceGroundingSourceCaption: post.caption, sourceGroundingInstagramHandle: post.handle,
      sourceGroundingVersion: 5, sourceGroundingEvidence: "persisted_openai_event_evidence_v2",
      extractionContractVersion: "event_evidence_v2", extractionIsEvent: true, extractionMode: "caption_only",
      extractionSourceConflicts: [], extractionSourceConflictCount: 0, dateEvidenceVerified: true,
      timeEvidenceVerified: true, identityEvidenceVerified: true, venueEvidenceVerified: true,
      structuredEvidenceVerified: true, approvalTitleSensible: true, normalizedIsValid: true,
      titleUsedFallback: false, dateSuspiciousYear: false, moderationAutoApproved: index < 27,
      moderationAutoApproveRule: "event_evidence_v2", moderationPendingReasons: [],
    });
    return {
      ...fields, _id: `event-${index}`, date, venue: "Jazz Club", venueId: "venue", normalizedFieldsJson,
      instagramPostId: post.postId, instagramPostUrl: post.instagramPostUrl, sourceCaption: post.caption,
      sourcePostedAt: post.postedAt, rawExtractionJson: post.analysisResultJson,
      status: index < 27 ? "approved" : "pending", publicationPolicyVersion: 1,
      publicationState: index < 27 ? "publishable" : "hidden",
    };
  });
  const expectedOccurrences = events.map((event, i) => ({
    key: `child-${i}`, date: event.date, title: event.title, venue: event.venue, time: event.time, artists: [],
    factsJson: JSON.stringify({
      localDate: event.date, titleClaim: event.title, venueClaim: event.venue, artistClaims: [],
      startTime: event.time, timeRelation: "exact", evidence: [],
      policy: { approvalDisposition: event.status, pendingReasons: [], signals: [], structuredEvidenceVerified: true },
    }),
    canonicalEventJson: JSON.stringify({
      normalizedFieldsJson: event.normalizedFieldsJson, requestedStatus: event.status, sourceConflictFields: [],
      time: event.time, timeConfidence: 1, timeSource: "caption", timeStatus: "confirmed", description: "ж".repeat(7400),
    }),
  }));
  const receipt = {
    _id: "receipt", _creationTime: 1600000000000, createdAt: 1600000000000, updatedAt: 1600000000000, ...source,
    expectedOccurrences, expectedKeys: expectedOccurrences.map(x => x.key), satisfiedKeys: expectedOccurrences.map(x => x.key),
    satisfiedOccurrences: expectedOccurrences.map(({ key }, i) => ({ key, eventId: events[i]._id })),
    deferredChildKeys: [], deferredChildCount: 0,
  };
  const first = JSON.parse(expectedOccurrences[0].canonicalEventJson);
  first.description += "x".repeat(512115 - Buffer.byteLength(JSON.stringify(receipt)));
  expectedOccurrences[0].canonicalEventJson = JSON.stringify(first);
  return {
    scrapedPosts: [post], events, venues: [{ _id: "venue", publicStatus: "published", name: "Jazz Club" }],
    instagramSourceOccurrenceReceipts: [receipt],
    sourceOccurrences: expectedOccurrences.map((x, i) => ({
      ...source, _id: `occ-${i}`, sourceOccurrenceKey: x.key, sourceDocumentId: post._id, sourceRevision: 1,
      state: "satisfied", canonicalEventId: events[i]._id, occurrenceDateKey: x.date, factsJson: x.factsJson,
      canonicalEventJson: x.canonicalEventJson,
    })),
    instagramEventSources: expectedOccurrences.map((x, i) => ({
      ...source, _id: `link-${i}`, sourceOccurrenceKey: x.key, sourceOccurrenceId: `occ-${i}`, eventId: events[i]._id,
    })),
    sourceOccurrenceTopologyEpoch: [{
      _id: "epoch", key: "source-occurrence-topology-v1", currentEpoch: 10, verifiedEpoch: 10, lastUnverifiedEpoch: 0,
    }],
    eventDomainMigrationState: [], eventRetentionReceiptReferences: [],
  };
}

function database(tables) {
  const find = id => Object.values(tables).flat().find(x => x._id === id);
  const writes = [];
  return { tables, writes, db: {
    get: async id => structuredClone(find(id) ?? null),
    normalizeId: (name, id) => tables[name].find(x => x._id === id)?._id ?? null,
    query(name) {
      const conditions = [];
      const rows = () => (tables[name] ?? []).filter(x => conditions.every(([key, value]) => x[key] === value));
      const query = {
        withIndex(_name, build) {
          const q = { eq(key, value) { conditions.push([key, value]); return q; } };
          build(q);
          return query;
        },
        order: () => query,
        take: async n => structuredClone(rows().slice(0, n)),
        async paginate({ cursor, numItems }) {
          assert.equal(cursor, null);
          assert.ok(rows().length <= numItems);
          return { page: structuredClone(rows()), isDone: true, continueCursor: "" };
        },
      };
      return query;
    },
    async insert(name, value) {
      const id = `${name}-${tables[name].length}`;
      tables[name].push({ ...structuredClone(value), _id: id, _creationTime: Date.now() });
      writes.push(id);
      return id;
    },
    async patch(id, value) {
      const row = find(id);
      assert.ok(row);
      for (const [key, item] of Object.entries(value)) {
        if (item === undefined) delete row[key]; else row[key] = structuredClone(item);
      }
      writes.push(id);
    },
  } };
}

const audit = ctx => auditRetentionReceiptCoverageBatch._handler(ctx, {});
const visible = ctx => Promise.all(ctx.tables.events.map(event => isEventPubliclyVisible(ctx, event)));
const args = ({ digest }) => ({ expectedDigest: digest });
const confirm = report => ({ ...args(report), confirmResumeExpiry: true });
const held = ctx => assert.rejects(assertCompleteRetentionReceiptCoverage(ctx), /waiting/);
for (const fn of [apply, preview, release, rollback, verify]) {
  assert.equal(fn.isInternal, true);
  assert.equal(JSON.parse(fn.exportReturns()).type, "object");
}

const original = fixture();
const ctx = database(structuredClone(original));
assert.equal((await audit(ctx)).phase, "retention_reference_blocked");
const before = await visible(ctx);
assert.equal(before.filter(Boolean).length, 27);
const plan = await preview._handler(ctx, {});
assert.equal(ctx.writes.length, 1);
assert.equal(plan.beforeBytes, 512115);
assert.ok(plan.afterBytes <= 512000);
assert.equal(plan.children, 29);
assert.equal(plan.approved, 27);
assert.doesNotMatch(JSON.stringify(plan), /QAFIXTURE|Autumn|canonicalEventJson|factsJson/);
await assert.rejects(apply._handler(ctx, { expectedDigest: "stale" }), /stale preview/);

for (const alter of [
  data => data.eventDomainMigrationState[0].mismatchCount++,
  data => data.eventDomainMigrationState[0].updatedAt++,
  data => data.instagramSourceOccurrenceReceipts[0].updatedAt++,
  data => data.sourceOccurrenceTopologyEpoch[0].verifiedEpoch--,
  data => data.scrapedPosts[0].sourceRevision++,
  data => data.scrapedPosts[0].processingLeaseOwner = "worker",
  data => data.scrapedPosts[0].caption += "!",
  data => data.events[0].reviewedBy = "manual",
  data => data.events[0].date = data.sourceOccurrences[0].occurrenceDateKey =
    data.instagramSourceOccurrenceReceipts[0].expectedOccurrences[0].date = "2999-10-01",
  data => data.instagramEventSources.pop(),
  data => data.sourceOccurrences[0].canonicalEventJson += " ",
  data => data.sourceOccurrences[0].factsJson += " ",
  data => data.instagramSourceOccurrenceReceipts.push(data.instagramSourceOccurrenceReceipts[0]),
]) {
  const changed = database(structuredClone(ctx.tables));
  alter(changed.tables);
  await assert.rejects(apply._handler(changed, args(plan)), /refused/);
  assert.equal(changed.writes.length, 0);
}

const result = await apply._handler(ctx, args(plan));
assert.equal(result.bytes, plan.afterBytes);
assert.equal(result.held, true);
assert.ok(result.epoch > plan.epoch);
const compacted = ctx.tables.instagramSourceOccurrenceReceipts[0];
assertExistingSourceOccurrenceReceiptWithinBounds(compacted);
const expected = structuredClone(original.instagramSourceOccurrenceReceipts[0]);
delete expected.expectedOccurrences[plan.removedIndex].canonicalEventJson;
expected.updatedAt = compacted.updatedAt;
assert.ok(isDeepStrictEqual(compacted, expected));
assert.deepEqual(await visible(ctx), before);
await assert.rejects(apply._handler(ctx, args(plan)), /refused/);
const firstReview = await verify._handler(ctx, {});
assert.equal(firstReview.canRelease, false);
await held(ctx);
await assert.rejects(release._handler(ctx, confirm(firstReview)), /deliberate/);

const undo = database(structuredClone(ctx.tables));
await assert.rejects(rollback._handler(undo, args(plan)), /stale/);
assert.equal((await rollback._handler(undo, args(firstReview))).held, true);
assert.ok(isDeepStrictEqual(undo.tables.instagramSourceOccurrenceReceipts, original.instagramSourceOccurrenceReceipts));
assert.equal((await audit(undo)).phase, "retention_reference_blocked");
await held(undo);
const changed = database(structuredClone(ctx.tables));
changed.tables.sourceOccurrences[plan.removedIndex].canonicalEventJson += " ";
await assert.rejects(rollback._handler(changed, args(firstReview)), /changed/);
assert.equal(changed.writes.length, 0);

assert.equal((await audit(ctx)).phase, "retention_reference_sweep");
const completed = await audit(ctx);
assert.equal(completed.phase, "retention_reference_complete");
assert.equal(completed.ready, false);
assert.equal((await audit(ctx)).ready, false);
await held(ctx);
await assert.rejects(advanceRetentionReceiptCoverage(ctx, {
  stateId: ctx.tables.eventDomainMigrationState[0]._id, topologyEpoch: completed.topologyEpoch,
  auditGeneration: completed.auditGeneration,
}), /stale/);
const review = await verify._handler(ctx, {});
assert.equal(review.canRelease, true);
assert.equal(review.references, 29);
assert.ok(review.generation > plan.generation);
await assert.rejects(release._handler(ctx, confirm(firstReview)), /deliberate/);
await assert.rejects(release._handler(ctx, args(review)), /deliberate/);
const stale = database(structuredClone(ctx.tables));
stale.tables.eventRetentionReceiptReferences[0].auditGeneration--;
assert.equal((await verify._handler(stale, {})).canRelease, false);
await assert.rejects(release._handler(stale, confirm(review)), /deliberate/);
const invalid = database(structuredClone(ctx.tables));
invalid.tables.eventDomainMigrationState.find(row => row.key === RECEIPT_COMPACTION_KEY).phase = "unknown";
await held(invalid);
assert.equal((await release._handler(ctx, confirm(review))).held, false);
assert.equal((await audit(ctx)).ready, true);
const proof = await assertCompleteRetentionReceiptCoverage(ctx);
const references = await loadCompleteRetentionReceiptReferences(ctx, ctx.tables.events[plan.removedIndex]._id, proof);
assert.equal(references.receipts.length, 1);
assert.ok(isDeepStrictEqual(references.receipts[0], compacted));
const preflight = () => sourceOccurrenceProvenanceRepository.prepareExpiredEventGroupTopology(
  ctx, [ctx.tables.events[plan.removedIndex]], references.receipts, { isoDate: "2026-12-12", minutesSinceMidnight: 0 },
);
assert.ok(await preflight());
const occurrence = ctx.tables.sourceOccurrences[plan.removedIndex];
const exactCopy = occurrence.canonicalEventJson;
occurrence.canonicalEventJson = JSON.stringify({ ...JSON.parse(exactCopy), dateEvidenceResolvedDate: "2999-12-25" });
assert.equal(await preflight(), null, "the retained occurrence still vetoes conflicting future evidence");
occurrence.canonicalEventJson = exactCopy;
await assert.rejects(rollback._handler(ctx, args(review)), /no pending/);
assert.deepEqual(await visible(ctx), before);
for (const name of ["events", "sourceOccurrences", "instagramEventSources", "scrapedPosts", "venues"]) {
  assert.ok(isDeepStrictEqual(ctx.tables[name], original[name]), name);
}
console.log("Reviewed receipt compaction passed", { before: plan.beforeBytes, after: result.bytes, references: review.references });
