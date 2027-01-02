import { v } from "convex/values";
import type { Id } from "../_generated/dataModel";
import { internalQuery, internalMutation, type QueryCtx } from "../_generated/server";
import { getBelgradeDayKey } from "../../lib/pipeline/belgrade-day-key";
import { tourRows } from "../../lib/events/tour-rows";
import { resolveEventCity } from "../../lib/events/venue-city";
import { readEventEvidenceRecord as read } from "../../lib/events/confirmed-event-schema-facts";
import { toSearchableText as fold } from "../../lib/domain/venues/normalization";
import { loadReconciliationSourceDocument } from "../repositories/reconciliationSourceContext";
import { refreshEventPublicationStates } from "../publicationPolicy";
import { retireResolvedSourceChildren, syncSourceOccurrencePlan } from "../sourceOccurrences";
import { loadVenueFields, readCanonicalEventPayload, readNormalizedOccurrence } from "./reconciliationOccurrenceContext";
import { createSourceOccurrenceCanonicalEvent } from "./reconciliationCanonicalEventWriter";
import { assertExistingSourceOccurrenceReceiptWithinBounds, assertSourceOccurrencePlanMatchesSourceDocument,
  assertSourceOccurrencePlanWithinBounds, recordSourceOccurrenceSatisfaction, sourceOccurrencePlan,
  type SourceOccurrencePlan } from "./sourceOccurrenceReceipts";
import { writeEventAuditLog } from "../eventDomain/persistence";
import { resolveVenueForWrite } from "../venueResolver";
import { isSupportedExtractionModel } from "./extractionModel";

const args = { post: v.id("scrapedPosts"), revision: v.number(), expectedUpdatedAt: v.number(), replay: sourceOccurrencePlan };
type Input = { post: Id<"scrapedPosts">; revision: number; expectedUpdatedAt: number; replay: SourceOccurrencePlan };

// Before the extended tour window a late stop could have only a child key.
// Replay the missing child without replacing any accepted source bindings.
async function check(ctx: QueryCtx, { post: id, revision, expectedUpdatedAt, replay }: Input) {
  assertSourceOccurrencePlanWithinBounds(replay);
  const post = await ctx.db.get(id);
  if (!post || post.processingLeaseOwner || post.processingStatus !== "retryable_failure" || post.postType !== "video" || post.processingOutcome !== "incomplete_occurrence_receipt" ||
    !post.analysisIsEvent || !post.imageStorageId || !isSupportedExtractionModel(post.analysisModel) ||
    (post.sourceRevision ?? 1) !== revision || post.analysisRevision !== revision ||
    post.analysisContractVersion !== "event_evidence_v2" || replay.deferredChildCount) throw Error("Stale tour analysis");
  assertSourceOccurrencePlanMatchesSourceDocument(replay, post);
  const raw = read(post.analysisResultJson);
  const rows = tourRows(post.caption);
  const entries = raw.schedule_entries;
  if (!rows.length || rows.length > 12 || !Array.isArray(entries) || rows.length !== entries.length ||
    raw.is_event !== true || raw.non_event_reason || raw.source_caption !== post.caption ||
    raw.source_url !== post.canonicalSourceUrl || !Array.isArray(raw.source_conflicts) || raw.source_conflicts.length ||
    rows.length !== replay.expectedOccurrences.length || new Set(rows.map(r => r.date)).size !== rows.length) throw Error("Incomplete tour");
  const receipt = await ctx.db.query("instagramSourceOccurrenceReceipts").withIndex("by_sourceIdentity",
    q => q.eq("sourceIdentity", replay.sourceIdentity)).unique();
  if (!receipt || receipt.updatedAt !== expectedUpdatedAt || receipt.sourceFingerprint !== replay.sourceFingerprint ||
    receipt.deferredChildCount !== 1 || !replay.observedChildKeys.includes(receipt.deferredChildKeys[0]) ||
    !receipt.expectedOccurrences || receipt.expectedOccurrences.length + 1 !== rows.length ||
    receipt.satisfiedKeys.length !== receipt.expectedKeys.length) throw Error("Tour has changed");
  assertExistingSourceOccurrenceReceiptWithinBounds(receipt);
  const pending = replay.expectedOccurrences.filter(x => !receipt.expectedKeys.includes(x.key));
  const add = pending[0];
  if (pending.length !== 1 || !add.factsJson || !add.canonicalEventJson || add.date < getBelgradeDayKey() ||
      Date.parse(add.date) > Date.now() + 365 * 86400000) throw Error("One future child required");
  const stop = rows.find(r => r.date === add.date);
  const entry = entries.find(r => r.date_evidence?.resolved_date === add.date);
  const payload = readCanonicalEventPayload({ factsJson: add.factsJson, canonicalEventJson: add.canonicalEventJson });
  const f = read(payload?.normalizedFieldsJson);
  if (!stop || !entry || entry.title !== stop.artist || !entry.source_text?.includes(stop.evidence) ||
      !post.caption?.includes(entry.source_text) || entry.date_evidence?.source !== "caption" ||
      entry.date_evidence.exact_text !== stop.dateEvidence || entry.date_evidence.is_relative !== false ||
      add.title !== stop.artist || JSON.stringify(add.artists) !== JSON.stringify([stop.artist, "@" + stop.artistHandle]) ||
      !payload || payload.dateEvidenceText !== stop.dateEvidence || payload.dateEvidenceResolvedDate !== add.date ||
      payload.dateEvidenceSource !== "caption" || payload.dateEvidenceIsRelative || payload.sourceConflictFields.length ||
      payload.ticketPrice || entry.time || payload.time !== "TBD" || f.normalizedDate !== add.date ||
      f.sourceGroundingInstagramHandle !== post.handle || f.sourceGroundingSourceCaption !== post.caption ||
      f.sourceOccurrenceKey !== add.key || f.sourceOccurrenceSourceFingerprint !== receipt.sourceFingerprint ||
      f.rowSourceText !== entry.source_text || f.structuredEvidenceVerified !== true ||
      f.canonicalVenueEvidenceHandle !== stop.venueHandle || f.normalizedVenue !== add.venue ||
      f.sourceOccurrencePlanUnverified || f.sourceOccurrenceAmbiguousProvenance) throw Error("Incomplete row proof");
  const venue = await resolveVenueForWrite(ctx, "@" + stop.venueHandle);
  const venueId = venue.venueFields.venueId;
  if (!venueId || venue.canonicalVenueName !== add.venue || venue.venueFields.venueInstagramHandle !== stop.venueHandle ||
      resolveEventCity(venue.venueFields) !== stop.cityKey) throw Error("Tour venue changed");
  const day = await ctx.db.query("events").withIndex("by_date", q => q.eq("date", add.date)).take(101);
  if (day.length > 100 || day.some(e => e.venueId === venueId || e.instagramPostId === post.postId ||
      fold(e.title).includes(fold(add.title)) || e.artists.some(a => fold(a) === fold(add.title)))) throw Error("Possible existing performance");
  const published: Id<"events">[] = [];
  for (const item of receipt.expectedOccurrences) {
    const prior = await ctx.db.get(receipt.satisfiedOccurrences.find(x => x.key === item.key)!.eventId);
    if (!prior || prior.reviewedAt || prior.reviewedBy || prior.status === "rejected" ||
        prior.instagramPostId !== post.postId || prior.rawExtractionJson !== post.analysisResultJson ||
        !rows.some(r => r.date === prior.date && r.artist === prior.title) ||
        !replay.expectedOccurrences.some(x => x.key === item.key && x.title === item.title &&
          x.date === item.date && x.time === item.time && JSON.stringify(x.artists) === JSON.stringify(item.artists))) throw Error("Changed sibling");
    if (prior.publicationState === "publishable") published.push(prior._id);
  }
  const plan = { ...replay, expectedOccurrences: [...receipt.expectedOccurrences, add], expectedKeys: [...receipt.expectedKeys, add.key] };
  assertSourceOccurrencePlanWithinBounds(plan);
  return { post, plan, add, venueId, published };
}

export const preview = internalQuery({
  args, returns: v.object({ date: v.string(), artist: v.string(), venue: v.string() }),
  handler: async (ctx, input) => {
    const { add } = await check(ctx, input);
    return { date: add.date, artist: add.title, venue: add.venue };
  },
});

export const restore = internalMutation({
  args, returns: v.id("events"),
  handler: async (ctx, input) => {
    const { post, plan, add, venueId, published } = await check(ctx, input);
    const find = () => ctx.db.query("sourceOccurrences").withIndex("by_source_occurrence", q =>
      q.eq("sourceIdentity", plan.sourceIdentity).eq("sourceOccurrenceKey", add.key)).unique();
    if (await find()) throw Error("Already materialized");
    await syncSourceOccurrencePlan({ ctx, plan, sourceDocument: post, topologyEpochVerified: true });
    const occurrence = await find();
    if (!occurrence || occurrence.state !== "expected" || occurrence.venueId !== venueId) throw Error("Venue mismatch");
    const normalized = readNormalizedOccurrence(occurrence);
    const venueFields = await loadVenueFields(ctx, occurrence, normalized.venue);
    const sourceDocument = await loadReconciliationSourceDocument(ctx, occurrence);
    if (!sourceDocument || !venueFields || normalized.title !== add.title || normalized.date !== add.date ||
        normalized.venue !== add.venue || normalized.time && normalized.time !== "TBD") throw Error("Invalid tour occurrence");
    // Normal automatic approval rechecks the new event after receipt completion.
    const id = await createSourceOccurrenceCanonicalEvent({ ctx, normalized, occurrence, sourceDocument, venueFields, forcePending: true });
    const result = await recordSourceOccurrenceSatisfaction(ctx, plan, add.key, id, post);
    if (!result.receiptComplete) throw Error("Tour incomplete");
    await refreshEventPublicationStates(ctx, [id]);
    for (const existing of published) await refreshEventPublicationStates(ctx, [existing]);
    for (const before of published) if ((await ctx.db.get(before))?.publicationState !== "publishable") throw Error("Lost sibling");
    await ctx.db.patch(post._id, { processingStatus: "completed", processingOutcome: "receipt_complete",
      processingError: undefined, processingRetryAt: undefined, lastProcessedAt: Date.now(), blocksPaidFetch: false });
    await writeEventAuditLog(ctx, id, "tour_stop_recovered", { actor: "service:tour", patch: { post: post._id, revision: input.revision, date: add.date } });
    return id;
  },
});

// One completed replay predates deferred-child retirement. Do not rebuild
// receipts or overwrite any published or represented performance.
export const retire = internalMutation({
  args, returns: v.number(),
  handler: async (ctx, { post: id, revision, expectedUpdatedAt, replay }) => {
    assertSourceOccurrencePlanWithinBounds(replay);
    const post = await ctx.db.get(id);
    if (!post || post.canonicalSourceUrl !== "https://www.instagram.com/p/DhgPV78vl3-/" ||
        post.processingLeaseOwner || post.processingStatus !== "completed" || post.processingOutcome !== "receipt_complete" ||
        (post.sourceRevision ?? 1) !== revision || post.analysisRevision !== revision || !post.analysisIsEvent ||
        post.analysisContractVersion !== "event_evidence_v2" || !isSupportedExtractionModel(post.analysisModel) ||
        replay.deferredChildCount || replay.deferredChildKeys.length || replay.observedChildKeys.length !== 8 ||
        replay.expectedKeys.length !== 8 || replay.confirmedPastKeys?.length) throw Error("Changed tour");
    assertSourceOccurrencePlanMatchesSourceDocument(replay, post);
    const receipt = await ctx.db.query("instagramSourceOccurrenceReceipts").withIndex("by_sourceIdentity",
      q => q.eq("sourceIdentity", replay.sourceIdentity)).unique();
    if (!receipt || receipt.updatedAt !== expectedUpdatedAt || receipt.sourceFingerprint !== replay.sourceFingerprint ||
        receipt.deferredChildCount || receipt.deferredChildKeys.length || receipt.expectedOccurrences?.length !== 8 ||
        receipt.satisfiedOccurrences.length !== 8 || receipt.satisfiedKeys.length !== 8 ||
        JSON.stringify(receipt.expectedKeys) !== JSON.stringify(replay.expectedKeys)) throw Error("Changed tour receipt");
    assertExistingSourceOccurrenceReceiptWithinBounds(receipt);
    const rows = tourRows(post.caption);
    const occurrences = await ctx.db.query("sourceOccurrences").withIndex("by_source_occurrence",
      q => q.eq("sourceIdentity", replay.sourceIdentity)).take(10);
    const child = occurrences.find(o => o.state === "deferred");
    if (rows.length !== 8 || occurrences.length !== 9 || !child || child.canonicalEventId ||
        child.occurrenceOrdinal !== 7 || child.sourceOccurrenceKey !== replay.observedChildKeys[7] ||
        occurrences.some(o => o.sourceDocumentId !== id || o.sourceRevision !== revision ||
          o.sourceFingerprint !== receipt.sourceFingerprint || o.canonicalSourceUrl !== post.canonicalSourceUrl))
      throw Error("No single stale tour child");
    const ids: Id<"events">[] = [];
    for (const [i, stop] of rows.entries()) {
      const expected = receipt.expectedOccurrences[i];
      const key = receipt.expectedKeys[i];
      const occurrence = occurrences.find(o => o.sourceOccurrenceKey === key);
      const target = receipt.satisfiedOccurrences.find(item => item.key === key)?.eventId;
      const event = target && await ctx.db.get(target);
      if (!event || event.status !== "approved" || event.instagramPostId !== post.postId ||
          event.rawExtractionJson !== post.analysisResultJson || event.sourceOccurrenceKey !== key ||
          event.title !== stop.artist || event.date !== stop.date || event.venueInstagramHandle !== stop.venueHandle ||
          !event.venueId || expected.key !== key || expected.title !== event.title || expected.date !== event.date ||
          !receipt.satisfiedKeys.includes(key) || occurrence?.state !== "satisfied" || occurrence.canonicalEventId !== target ||
          occurrence.venueId !== event.venueId || occurrence.occurrenceOrdinal !== i || ids.includes(event._id))
        throw Error("Changed performance");
      if (i === 0) {
        const main = event.reviewedDuplicateOf && await ctx.db.get(event.reviewedDuplicateOf);
        if (!main || main.publicationState !== "publishable" || main.date !== event.date || main.venueId !== event.venueId ||
            event.publicationState !== "hidden") throw Error("Lost representative");
      } else if (event.reviewedDuplicateOf || (i === 7 ? event.date !== "2027-05-25" ||
          event.publicationState !== "pending_verification" || event.publicationReason !== "occurrence_incomplete" :
          event.publicationState !== "publishable")) throw Error("Changed publication");
      ids.push(event._id);
    }
    if (await retireResolvedSourceChildren(ctx, replay, post, [child.sourceOccurrenceKey]) !== 1 ||
        (await ctx.db.get(child._id))?.state !== "superseded") throw Error("Tour retirement failed");
    for (const eventId of ids) await refreshEventPublicationStates(ctx, [eventId]);
    for (const [i, eventId] of ids.entries()) {
      if ((await ctx.db.get(eventId))?.publicationState !== (i === 0 ? "hidden" : "publishable"))
        throw Error("Tour publication incomplete");
    }
    await writeEventAuditLog(ctx, ids[7], "tour_child_retired", { actor: "service:tour", patch: { post: id, revision } });
    return 1;
  },
});
