import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { drugstoreHarness } from "./qa-reviewed-drugstore-november-operator.mjs";
import { preview, apply } from "../convex/reviewedCinemaRevision.ts";
import { buildSatisfiedSourceOccurrenceRow } from "../convex/sourceOccurrences.ts";
import { carouselAssetSourceKey } from "../convex/internal/carouselMediaProof.ts";

// The operation is pinned to two real analysis digests. Pass the private
// review directory explicitly. No production records are included in git.
const dir = process.argv[2];
assert.ok(dir, "Supply the offline review snapshot directory.");
const read = name => JSON.parse(readFileSync(join(dir, name), "utf8"));
const [source] = read("ksource.json");
const { receipt, events, occurrence } = read("ktopo.json");
const mediaAssets = source.analysisCarouselImages.map(image => ({
  _id: image.assetId, sourceKind: "instagram_post", carouselSourceDocumentId: source._id,
  sourceKey: carouselAssetSourceKey(source._id, 2, image.slideIndex, image.checksumSha256, image.sourceUrl),
  carouselSourceRevision: 2, carouselSlideIndex: image.slideIndex, carouselSourceUrl: image.sourceUrl,
  checksumSha256: image.checksumSha256, storageId: image.storageId, url: image.url,
}));
const sourceOccurrences = events.map((e, i) => ({ _id: "occ" + i, updatedAt: e.updatedAt,
  ...buildSatisfiedSourceOccurrenceRow({ sourceDocument: { ...source, sourceRevision: 1 },
    canonicalSourceUrl: source.instagramPostUrl, sourceOccurrenceKey: e.sourceOccurrenceKey,
    plan: receipt, representativeEvent: e }) }));
assert.equal(sourceOccurrences[2].occurrenceSignatureHash, occurrence.occurrenceSignatureHash);
const instagramEventSources = events.map((e, i) => ({
  _id: "link" + i, eventId: e._id, updatedAt: e.updatedAt, sourceIdentity: receipt.sourceIdentity,
  sourceFingerprint: receipt.sourceFingerprint, sourceOccurrenceId: sourceOccurrences[i]._id, sourceOccurrenceKey: e.sourceOccurrenceKey,
}));
const fixture = () => {
  const test = drugstoreHarness({ events, scrapedPosts: [source], instagramSourceOccurrenceReceipts: [receipt],
    sourceOccurrences, instagramEventSources, mediaAssets, venues: [{ _id: events[0].venueId, publicStatus: "published", name: "Kolarac", updatedAt: 123 }] });
  test.ctx.storage = { getUrl: async id => mediaAssets.find(row => row.storageId === id)?.url ?? null };
  return test;
};

const originalNow = Date.now;
Date.now = () => Date.parse("2026-12-19T13:00:00Z");
try {
  const test = fixture();
  const initial = test.snapshot();
  const { reviewDigest } = await preview._handler(test.ctx, {});
  const args = { reviewDigest, moderationNote: "Review of the retained unchanged programme and subtitle clarification." };
  assert.deepEqual(test.snapshot(), initial);
  for (const change of [
    h => h.db.patch(events[0]._id, { time: "20:00" }),
    h => h.db.patch(mediaAssets[2]._id, { checksumSha256: "changed" }),
    h => h.db.patch(events[5]._id, { updatedAt: events[5].updatedAt + 1 }),
    h => h.db.patch(source._id, { sourceRevision: 3 }),
    h => h.db.patch(source._id, { processingStatus: "processing" }),
    h => h.db.patch(receipt._id, { satisfiedOccurrences: receipt.satisfiedOccurrences.slice(1) }),
    h => h.db.insert("events", { ...events[8], _id: "another", instagramPostId: "other", canonicalSourceUrl: "other" }),
    h => h.db.patch("occ13", { sourceRevision: 2 }),
  ]) {
    const dirty = fixture();
    await change(dirty);
    const before = dirty.snapshot();
    await assert.rejects(dirty.transaction(apply._handler, args), String(change));
    assert.deepEqual(dirty.snapshot(), before);
  }
  // This mutation fails only after the receipt and earlier slots are written.
  // Use a new digest so the stale-preview check cannot mask the rollback test.
  const broken = fixture();
  await broken.db.patch("occ4", { occurrenceSignatureHash: "changed" });
  const snapshot = broken.snapshot();
  const changed = await preview._handler(broken.ctx, {});
  await assert.rejects(broken.transaction(apply._handler, { ...args, reviewDigest: changed.reviewDigest }),
    /revision would alter identity/);
  assert.deepEqual(broken.snapshot(), snapshot);
  const applied = await test.transaction(apply._handler, args);
  assert.equal(applied.reviewed, 16);
  assert.equal(applied.publishedIds.length, 14);
  for (const [i, e] of events.entries()) {
    const after = await test.db.get(e._id);
    assert.equal(after.sourceCaption, source.caption);
    assert.equal(after.sourceOccurrenceKey, e.sourceOccurrenceKey);
    assert.equal(after.publicationState, i < 2 ? "pending_verification" : "publishable");
    assert.equal((await test.db.get("occ" + i)).sourceRevision, 2);
    assert.equal(after.firstPublishableAt, e.firstPublishableAt);
  }
  assert.equal(test.tables.get("eventAuditLog").size, 16);
  await assert.rejects(test.transaction(apply._handler, args));
  console.log("Cinema revision verified for 16 slots, 14 upcoming. Stale, duplicate and damaged inputs fail closed.");
} finally {
  Date.now = originalNow;
}
