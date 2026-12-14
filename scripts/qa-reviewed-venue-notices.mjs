import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { apply, preview, rollback } from "../convex/internal/reviewedVenueNotices.ts";
import { getPublicApprovedEventHandler } from "../convex/eventDomain/publicReads.ts";
import {
  evaluateEventPublication, isEventPubliclyVisible, refreshEventPublicationStates,
} from "../convex/publicationPolicy.ts";
import { upsertManyByHandle } from "../convex/scrapedPosts.ts";

const now = Date.parse("2026-12-14T04:00:00Z");
Date.now = () => now;
const cast = ["Ana AniĆ", "Marko Petrić", "Lana Savić", "Sara Popović", "Vuk Ilić", "Ivan Ivanić"];
const work = "Noć u gradu";
const venue = "Theatre Hall";
const url = "https://theatre.example.org/listings/2026-12";
const reason = "canonical_source_grounding_verified";

function listing(id, title, date = "2026-12-14", time = "21:00", artists = [], caption = title) {
  const post = {
    _id: "post-" + id, postId: "qa" + id, instagramPostUrl: "https://www.instagram.com/p/qa" + id + "/",
    handle: "stage", username: "stage", sourceRevision: 1, postedAt: "2026-11-25T10:00:00Z",
    caption, imageUrls: [], analysisModel: "gpt-6-luna", analysisIsEvent: true, processingStatus: "completed",
    analysisContractVersion: "event_evidence_v2", analysisRevision: 1, analysisResultJson: '{"is_event":true}',
  };
  const fields = {
    title, artists, time, timeEvidenceKind: "start_time_stated", timeSource: "caption", timeConfidence: 1,
    timeStatus: "confirmed", timeEvidenceText: time, dateEvidenceText: date, dateEvidenceResolvedDate: date,
    dateEvidenceSource: "caption", dateEvidenceIsRelative: false, sourceConflictFields: [],
  };
  const normalizedFieldsJson = JSON.stringify({
    ...fields, normalizedDate: date, normalizedVenue: venue,
    sourceGroundingInstagramPostId: post.postId, sourceGroundingInstagramPostUrl: post.instagramPostUrl,
    sourceGroundingSourceCaption: post.caption, sourceGroundingInstagramHandle: post.handle,
    sourceGroundingVersion: 5, sourceGroundingEvidence: "persisted_openai_event_evidence_v2",
    extractionContractVersion: "event_evidence_v2", extractionIsEvent: true, extractionMode: "caption_only",
    extractionSourceConflicts: [], extractionSourceConflictCount: 0, dateEvidenceVerified: true,
    timeEvidenceVerified: true, identityEvidenceVerified: true, venueEvidenceVerified: true,
    structuredEvidenceVerified: true, approvalTitleSensible: true, normalizedIsValid: true,
    titleUsedFallback: false, dateSuspiciousYear: false, moderationAutoApproved: true,
    moderationAutoApproveRule: "event_evidence_v2", moderationPendingReasons: [],
  });
  const event = {
    ...fields, _id: id, date, venue, venueId: "venue", normalizedFieldsJson, eventType: "culture",
    instagramPostId: post.postId, instagramPostUrl: post.instagramPostUrl, sourceCaption: post.caption,
    canonicalSourceUrl: post.instagramPostUrl, sourcePostedAt: post.postedAt, rawExtractionJson: post.analysisResultJson,
    status: "approved", publicationPolicyVersion: 1, updatedAt: now - 1000, publicationEvaluatedAt: now - 500,
    publicationState: "publishable", publicationReason: reason, firstPublishableAt: now - 2000,
  };
  const pin = { id, title, date, time, venue, updatedAt: event.updatedAt, sourceUrl: event.canonicalSourceUrl };
  return { post, event, pin };
}

function fixture({
  duplicate = true, date = "2026-12-14", time = "21:00",
  title = cast.join(", "), artists = cast, caption = cast.join(", ") + " #NocUGradu",
  primary = listing("primary", work, undefined, duplicate ? "21:00" : "23:00"),
} = {}) {
  Date.now = () => now;
  const target = duplicate ? listing("target", title, date, time, artists, caption) : listing("target", work, date, time);
  const notice = {
    version: 1, kind: duplicate ? "duplicate" : "cancelled", officialUrl: url, checkedAt: now - 5000,
    evidence: `Venue confirmed ${work} ${date} ${time} ${duplicate ? "is one performance only" : "has been cancelled"}.`,
    target: target.pin, ...(duplicate ? { primary: primary.pin } : {}),
  };
  const tables = {
    events: [target.event, primary.event], scrapedPosts: [target.post, primary.post], userSavedEvents: [],
    venues: [{ _id: "venue", name: venue, publicStatus: "published", category: "culture" }], eventAuditLog: [],
    sourceOccurrences: [{ _id: "occ", state: "satisfied", venueResolutionStatus: "resolved",
      sourceIdentity: "source", canonicalEventId: "target", factsJson: "preserved" }],
    sourceOccurrenceTopologyEpoch: [{ _id: "epoch", currentEpoch: 7, verifiedEpoch: 7 }],
  };
  const find = id => Object.values(tables).flat().find(x => x._id === id);
  const writes = [];
  const ctx = { db: {
    normalizeId: (_name, id) => id,
    get: async id => structuredClone(find(id) ?? null),
    query(name) {
      const conditions = [];
      let descending = false;
      const rows = () => {
        const all = (tables[name] ?? []).filter(x => conditions.every(([key, value]) => x[key] === value));
        return descending ? all.reverse() : all;
      };
      const query = {
        withIndex(_name, build) {
          const q = { eq(key, value) { conditions.push([key, value]); return q; } };
          build(q);
          return query;
        },
        order(direction) { descending = direction === "desc"; return query; },
        unique: async () => structuredClone(rows()[0] ?? null),
        take: async n => structuredClone(rows().slice(0, n)),
      };
      return query;
    },
    async insert(name, value) {
      assert.equal(name, "eventAuditLog");
      const id = "audit-" + tables[name].length;
      tables[name].push({ ...structuredClone(value), _id: id });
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
  return { ctx, notice, tables, writes };
}

let checks = 0;
const inspect = test => preview._handler(test.ctx, { notice: test.notice });
const hold = (test, plan) => apply._handler(test.ctx, { notice: test.notice, ...plan });
function release(test, result, corrected = true) {
  Date.now = () => now + 1;
  const duplicate = test.notice.kind === "duplicate";
  const attestation = duplicate ? "confirmed separate performance" : "confirmed reinstated";
  const pin = {};
  if (duplicate && corrected) {
    const updated = listing("primary", work, undefined, "22:00");
    updated.pin.updatedAt = updated.event.updatedAt = now;
    test.tables.events[1] = updated.event;
    pin.currentPrimary = updated.pin;
    pin.primaryFingerprint = createHash("sha256").update(JSON.stringify(Object.fromEntries(
      Object.entries(updated.event).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)))).digest("hex");
  }
  return {
    version: 1, id: "target", ...result, officialUrl: url, checkedAt: now + 1, confirmRepublish: true, attestation, ...pin,
    evidence: `Updated venue schedule ${attestation} for ${work} ${test.notice.target.date} 21:00${duplicate ? " and 22:00" : ""}.`,
  };
}
for (const operation of [preview, apply, rollback]) {
  assert.equal(operation.isInternal, true);
  assert.equal(JSON.parse(operation.exportReturns()).type, "object");
}
for (const options of [{}, ...["2026-12-13", "2026-12-14", "2026-12-15"].map(date => ({ duplicate: false, date }))]) {
  const test = fixture(options);
  const { ctx, tables, writes } = test;
  const before = structuredClone(tables);
  const plan = await inspect(test);
  assert.equal(writes.length, 0);
  const result = await hold(test, plan);
  assert.deepEqual(writes, ["target", result.auditLogId]);
  const held = tables.events[0];
  const holdReason = options.duplicate === false ? "reviewed_venue_cancellation" : "reviewed_venue_duplicate";
  assert.deepEqual(held, { ...before.events[0], publicationState: "hidden", publicationReason: holdReason, publicationEvaluatedAt: now });
  assert.equal(await isEventPubliclyVisible(ctx, held), false);
  for (const followReviewedBookmark of [true, false]) {
    assert.equal(await getPublicApprovedEventHandler(ctx, { id: "target", followReviewedBookmark }), null);
  }
  assert.equal((await getPublicApprovedEventHandler(ctx, { id: "primary" }))._id, "primary");
  assert.equal((await evaluateEventPublication(ctx, held)).reason, holdReason);
  assert.equal(await isEventPubliclyVisible(ctx, tables.events[1]), true);
  assert.deepEqual({ ...tables, events: [before.events[0], tables.events[1]], eventAuditLog: [] }, before);
  const originalAudit = structuredClone(tables.eventAuditLog[0]);
  assert.equal(originalAudit.actor, "service:reviewed-venue-notices-v1");
  assert.deepEqual(JSON.parse(originalAudit.patchJson).notice, test.notice);
  await refreshEventPublicationStates(ctx, ["target"]);
  await refreshEventPublicationStates(ctx, ["target", "missing1", "missing2", "missing3", "missing4"]);
  assert.deepEqual(writes, ["target", result.auditLogId]);
  await assert.rejects(hold(test, plan));
  if (test.notice.primary) {
    await assert.rejects(rollback._handler(ctx, release(test, result, false)), /overlapping/);
  }
  held.publicationEvaluatedAt++;
  const undo = release(test, result);
  await rollback._handler(ctx, undo);
  assert.deepEqual(held, { ...before.events[0], publicationEvaluatedAt: now + 2 });
  assert.equal(await isEventPubliclyVisible(ctx, held), true);
  assert.equal((await getPublicApprovedEventHandler(ctx, { id: "target" }))._id, "target");
  assert.equal(tables.eventAuditLog.length, 2);
  assert.deepEqual(tables.eventAuditLog[0], originalAudit);
  assert.equal(JSON.parse(tables.eventAuditLog[1].patchJson).auditLogId, result.auditLogId);
  await assert.rejects(rollback._handler(ctx, undo));
  await assert.rejects(hold(test, plan));
  checks++;
}

for (const options of [
  { date: "2026-12-16" }, { time: "22:00" }, { artists: cast.slice(1) },
  { caption: cast.join(", ") }, { caption: cast.slice(1).join(", ") + " #NocUGradu" },
  { primary: listing("primary", work, undefined, undefined, ["Other Cast"]) },
  { duplicate: false, date: "2020-08-01" }, { duplicate: false, time: "TBD" },
]) {
  const test = fixture(options);
  await assert.rejects(inspect(test), /refused/);
  assert.equal(test.writes.length, 0);
  checks++;
}

for (const contradiction of [
  "has been cancelled", "has two separate performances", "has not been confirmed",
  "is not one performance only", "is one performance only but has another session",
]) {
  const test = fixture({});
  test.notice.evidence = test.notice.evidence.replace("is one performance only", contradiction);
  await assert.rejects(inspect(test), /refused/);
  assert.equal(test.writes.length, 0);
  checks++;
}

for (const [replacementDate, claim] of [
  ["2026-12-22", "postponed to 2026-12-22"], ["2026-12-14", "postponed to 2026-12-14"],
  ["2026-12-22", "not postponed to 2026-12-22"], ["2026-12-22", "postponed to 2026-12-23"],
  ["2027-02-30", "postponed to 2027-02-30"], [undefined, "postponed to 2026-12-22"],
]) {
  const test = fixture({ duplicate: false, date: "2026-12-14" });
  Object.assign(test.notice, { kind: "postponed", replacementDate,
    evidence: test.notice.evidence.replace("has been cancelled", claim) });
  if (replacementDate === "2026-12-22" && claim === "postponed to 2026-12-22") {
    const result = await hold(test, await inspect(test));
    assert.equal(test.tables.events[0].publicationReason, "reviewed_venue_postponement");
    assert.equal(test.tables.events[0].date, "2026-12-14");
    await rollback._handler(test.ctx, release(test, result));
    assert.equal(test.tables.events[0].publicationState, "publishable");
  } else {
    await assert.rejects(inspect(test), /refused/);
    assert.equal(test.writes.length, 0);
  }
  checks++;
}
for (const denial of ["not cancelled", "nije otkazana", "није отказана", "cancelled?", "wasn't cancelled"]) {
  const test = fixture({ duplicate: false });
  test.notice.evidence = test.notice.evidence.replace("has been cancelled", denial);
  await assert.rejects(inspect(test), /refused/);
  assert.equal(test.writes.length, 0);
  checks++;
}

for (const change of [
  t => t.tables.events[0].updatedAt++,
  t => t.tables.events[0].reviewedAt = now,
  t => t.tables.events[0].reviewedBy = "reviewer",
  t => t.tables.events[1].reviewedBy = "reviewer",
  t => t.tables.events[0].publicationState = "hidden",
  t => t.tables.events[1].status = "pending",
  t => t.tables.events[0].humanReviewedLegacySourcePolicyVersion = 1,
  t => t.tables.events[0].moderationNote = "[cross_post_campaign_primary:v1] reviewed",
  t => t.tables.events[0].description = "changed",
  t => t.tables.events[1].description = "changed",
  t => t.tables.events[0].reviewedDuplicateOf = "primary",
  t => t.tables.events[0].promotionTier = "featured",
  t => t.tables.events[1].venueId = "other-venue",
  t => t.tables.userSavedEvents.push({ eventId: "target" }),
  t => t.tables.userSavedEvents.push({ eventId: "primary" }),
  t => t.tables.venues[0].publicStatus = "hidden",
  t => t.tables.scrapedPosts[0].caption += "updated",
  t => t.tables.sourceOccurrences[0].state = "deferred",
  t => t.notice.checkedAt -= 86_400_000,
  t => t.notice.officialUrl = "http://untrusted.example.org",
  t => t.notice.officialUrl = "https://127.0.0.1/notice",
  t => t.notice.officialUrl = "https://user:pass@example.org/",
  t => t.notice.evidence += "changed",
  t => t.notice.target.sourceUrl = t.notice.primary.sourceUrl,
  t => delete t.notice.primary,
  (_t, plan) => delete plan.primaryFingerprint,
  (_t, plan) => plan.targetFingerprint = "wrong",
  (_t, plan) => plan.digest = "wrong",
]) {
  const test = fixture();
  const plan = await inspect(test);
  change(test, plan);
  await assert.rejects(hold(test, plan), /refused/);
  assert.equal(test.writes.length, 0);
  checks++;
}

for (const change of [
  t => t.tables.events[0].description = "changed",
  t => t.tables.events[1].description = "changed",
  t => t.tables.venues[0].publicStatus = "hidden",
  t => t.tables.scrapedPosts[0].caption += "updated",
  t => t.tables.eventAuditLog.push({ _id: "newer", eventId: "target" }),
  (_t, undo) => undo.heldFingerprint = "wrong",
  (_t, undo) => undo.confirmRepublish = false,
  (_t, undo) => undo.auditLogId = "wrong",
  (_t, undo) => undo.checkedAt = now,
  (_t, undo) => undo.checkedAt = now - 1,
  (_t, undo) => undo.attestation = "confirmed reinstated",
  (_t, undo) => undo.evidence += " not confirmed",
  (_t, undo) => undo.evidence += " cancelled",
  (_t, undo) => undo.primaryFingerprint = "wrong",
  (_t, undo) => delete undo.currentPrimary,
  t => t.tables.events.push({ ...t.tables.events[0], _id: "competing", publicationState: "publishable" }),
  t => t.tables.events.push(...Array.from({ length: 15 }, (_, i) => ({ ...t.tables.events[1], _id: "extra" + i }))),
  (t, undo) => undo.evidence = t.notice.evidence,
  (t, undo) => undo.evidence = t.notice.evidence + "! confirmed separate performance at 22:00",
]) {
  const test = fixture();
  const undo = release(test, await hold(test, await inspect(test)));
  change(test, undo);
  await assert.rejects(rollback._handler(test.ctx, undo), /refused/);
  assert.equal(test.writes.length, 2);
  checks++;
}

{
  const test = fixture({ duplicate: false });
  const result = await hold(test, await inspect(test));
  const post = test.tables.scrapedPosts[0];
  process.env.CRON_SECRET = "local-fixture-only";
  await upsertManyByHandle._handler(test.ctx, {
    handle: post.handle, serviceSecret: process.env.CRON_SECRET,
    posts: [{ handle: post.handle, username: post.username, caption: "Changed source", imageUrls: [],
      postId: post.postId, postedAt: post.postedAt, instagramPostUrl: post.instagramPostUrl }],
  });
  assert.equal(post.sourceRevision, 2);
  assert.equal(test.tables.events[0].publicationReason, "reviewed_venue_cancellation");
  await assert.rejects(rollback._handler(test.ctx, release(test, result)), /refused/);
  checks++;
}
console.log("Reviewed venue notices passed", { checks });
