import { v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { internalMutation, internalQuery, type QueryCtx } from "../_generated/server";
import { carouselProgrammeDays } from "../../lib/events/carousel-calendar";
import { readEventEvidenceRecord as read } from "../../lib/events/confirmed-event-schema-facts";
import { hasEventEvidenceV2AutoApproval, nextEventUpdatedAt } from "../../lib/events/event-update-precondition";
import { toSearchableText as fold } from "../../lib/domain/venues/normalization";
import { getBelgradeDayKey } from "../../lib/pipeline/belgrade-day-key";
import { writeEventAuditLog } from "../eventDomain/persistence";
import { refreshEventPublicationStates } from "../publicationPolicy";
import { bindNewReconciliationProgramme, loadReconciliationSourceDocument, projectNormalizedFieldsForSource } from "../repositories/reconciliationSourceContext";
import { resolveVenueForWrite } from "../venueResolver";
import { assertRecordedCarouselMedia } from "./carouselMediaProof";
import { isSupportedExtractionModel } from "./extractionModel";
import { createSourceOccurrenceCanonicalEvent } from "./reconciliationCanonicalEventWriter";
import { readCanonicalEventPayload, readNormalizedOccurrence, storedOccurrenceIndexFields } from "./reconciliationOccurrenceContext";
import { assertSourceOccurrencePlanMatchesSourceDocument, assertSourceOccurrencePlanWithinBounds,
  prepareSourceOccurrencePlanForReconciliation, sourceOccurrencePlan, type SourceOccurrencePlan } from "./sourceOccurrenceReceipts";
import { markSourceOccurrenceTopologyMutation } from "./sourceOccurrenceTopologyEpoch";

const args = {
  post: v.id("scrapedPosts"), revision: v.number(), expectedUpdatedAt: v.number(), replay: sourceOccurrencePlan,
};
type Input = { post: Id<"scrapedPosts">; revision: number; expectedUpdatedAt: number; replay: SourceOccurrencePlan };
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// Only a failed first ingest, before a receipt or any provenance existed.
// Keep the original event ID for the actual first slot. Later copies of
// that one row never represented the other artists in the printed programme.
async function check(ctx: QueryCtx, { post: id, revision, expectedUpdatedAt, replay }: Input) {
  assertSourceOccurrencePlanWithinBounds(replay);
  const post = await ctx.db.get(id);
  if (!post || post.updatedAt !== expectedUpdatedAt || post.processingLeaseOwner ||
      post.processingStatus !== "retryable_failure" || post.processingOutcome !== "missing_occurrence_receipt" ||
      !post.analysisIsEvent || !isSupportedExtractionModel(post.analysisModel) || !post.canonicalSourceUrl ||
      (post.sourceRevision ?? 1) !== revision || post.analysisRevision !== revision ||
      post.analysisContractVersion !== "event_evidence_v2" || replay.deferredChildCount ||
      replay.previousSourceFingerprint || replay.confirmedPastKeys?.length) throw Error("Stale printed programme");
  assertSourceOccurrencePlanMatchesSourceDocument(replay, post);
  const raw = read(post.analysisResultJson);
  const dates = carouselProgrammeDays(raw, post.caption, post.postedAt);
  const entries = raw.schedule_entries;
  const coverage = read(JSON.stringify(raw._imageCoverage));
  if (!dates || !Array.isArray(entries) || coverage.complete !== true || raw.non_event_reason ||
      raw.source_url !== post.canonicalSourceUrl || dates.length > 16 || new Set(dates).size > 7 ||
      dates.length !== replay.expectedOccurrences.length || dates.some(date => date < getBelgradeDayKey()))
    throw Error("Incomplete programme evidence");
  const media = await assertRecordedCarouselMedia(ctx, post, raw, post.analysisCarouselImages);
  if (media.length !== post.imageSlideCount) throw Error("Missing poster");
  if (await ctx.db.query("instagramSourceOccurrenceReceipts").withIndex("by_sourceIdentity",
      q => q.eq("sourceIdentity", replay.sourceIdentity)).first() ||
      await ctx.db.query("sourceOccurrences").withIndex("by_document_occurrence", q => q.eq("sourceDocumentId", post._id)).first() ||
      await ctx.db.query("sourceOccurrences").withIndex("by_source_occurrence", q => q.eq("sourceIdentity", replay.sourceIdentity)).first() ||
      await ctx.db.query("instagramEventSources").withIndex("by_source_occurrence", q => q.eq("sourceIdentity", replay.sourceIdentity)).first())
    throw Error("Source already bound");
  const location = await resolveVenueForWrite(ctx, "@" + post.handle);
  const venueId = location.venueFields.venueId;
  if (!venueId || !location.canonicalVenueName || location.canonicalVenueName !== entries[0].venue || location.venueFields.venueInstagramHandle !== post.handle)
    throw Error("Unverified venue");
  for (const [i, item] of replay.expectedOccurrences.entries()) {
    const row = entries[i];
    if (!item.factsJson || !item.canonicalEventJson || item.key !== replay.expectedKeys[i] ||
        item.date !== dates[i] || item.title !== row.title || row.time !== item.time ||
        item.venue !== row.venue || !same(item.artists, row.artists)) throw Error("Printed programme changed");
    const payload = readCanonicalEventPayload({ factsJson: item.factsJson, canonicalEventJson: item.canonicalEventJson });
    const facts = read(item.factsJson);
    const fields = read(payload?.normalizedFieldsJson);
    if (facts.titleClaim !== row.title || facts.venueClaim !== row.venue || facts.venueHandleClaim !== post.handle ||
        !same(facts.artistClaims, row.artists) || facts.localDate !== item.date || facts.startTime !== item.time ||
        facts.sourceRowIdentity !== row.source_text || facts.eventTypeClaim !== row.category ||
        payload?.requestedStatus !== "approved" || payload.sourceConflictFields.length || payload.time !== item.time ||
        payload.timeEvidenceText !== row.time_evidence.exact_text || payload.dateEvidenceText !== row.date_evidence.exact_text ||
        payload.dateEvidenceResolvedDate !== item.date || payload.dateEvidenceSource !== "poster" ||
        payload.dateEvidenceIsRelative !== false || (payload.description ?? "") !== row.description ||
        (payload.ticketPrice ?? "") !== row.price || fields.sourceGroundingInstagramHandle !== post.handle ||
        fields.sourceGroundingSourceCaption !== post.caption || fields.sourceAccountRole !== "venue" ||
        fields.carouselDisplaySlideIndex !== row.date_evidence.slide_index || !same(fields.carouselSourceRowIndexes, [i]) ||
        fields.carouselProgrammeDay !== item.date || fields.sourceOccurrenceKey !== item.key ||
        fields.sourceOccurrenceSourceFingerprint !== replay.sourceFingerprint || fields.sourceOccurrencePlanUnverified ||
        fields.sourceOccurrenceAmbiguousProvenance || fields.structuredEvidenceVerified !== true) throw Error("Unbound printed row");
  }
  const days = new Set(dates);
  const existing = await ctx.db.query("events").withIndex("by_canonicalSourceUrl",
    q => q.eq("canonicalSourceUrl", post.canonicalSourceUrl)).take(8);
  const first = existing.find(event => event.date === dates[0]);
  if (!first || existing.length !== days.size || new Set(existing.map(event => event.date)).size !== days.size)
    throw Error("Unexpected prior series");
  const priorIds = new Set(existing.map(event => event._id));
  for (const event of existing) {
    const fields = read(event.normalizedFieldsJson);
    if (event.status !== "pending" || event.reviewedBy || event.reviewedAt || event.reviewedDuplicateOf ||
        event.publicationState !== "hidden" || event.rawExtractionJson !== post.analysisResultJson ||
        event.instagramPostId !== post.postId || event.sourceCaption !== post.caption || event.sourcePostedAt !== post.postedAt ||
        !days.has(event.date) || event.venueId !== venueId || event.title !== entries[0].title ||
        event.time !== entries[0].time || !same(event.artists, entries[0].artists) ||
        event.imageStorageId !== media.find(image => image.slideIndex === entries[0].date_evidence.slide_index)?.storageId ||
        fields.dateRangeExpanded !== true || fields.sourceOccurrenceAmbiguousProvenance !== true ||
        fields.sourceOccurrenceSourceFingerprint !== replay.sourceFingerprint || !same(fields.carouselSourceRowIndexes, [0]) ||
        fields.sourceOccurrenceExpectedCount !== days.size * dates.length ||
        await ctx.db.query("instagramEventSources").withIndex("by_event", q => q.eq("eventId", event._id)).first() ||
        await ctx.db.query("sourceOccurrences").withIndex("by_canonical_event", q => q.eq("canonicalEventId", event._id)).first() ||
        await ctx.db.query("userSavedEvents").withIndex("by_event", q => q.eq("eventId", event._id)).first())
      throw Error("Prior programme is no longer unbound");
    const day = await ctx.db.query("events").withIndex("by_date", q => q.eq("date", event.date)).take(65);
    const titles = new Set(entries.map(row => fold(row.title)));
    if (day.length > 64 || day.some(item => !priorIds.has(item._id) &&
        (item.venueId === venueId || item.instagramPostId === post.postId ||
          fold(item.venue) === fold(first.venue) || titles.has(fold(item.title))))) throw Error("Possible existing programme");
  }
  return { post, first, existing, venueId, venueFields: {
    fields: location.venueFields, canonicalVenueName: location.canonicalVenueName,
  } };
}

export const preview = internalQuery({
  args, returns: v.object({ first: v.id("events"), retire: v.number(), add: v.number() }),
  handler: async (ctx, input) => {
    const { first, existing } = await check(ctx, input);
    return { first: first._id, retire: existing.length - 1, add: input.replay.expectedKeys.length - 1 };
  },
});

export const restore = internalMutation({
  args, returns: v.array(v.id("events")),
  handler: async (ctx, input) => {
    const { post, first, existing, venueId, venueFields } = await check(ctx, input);
    const plan = input.replay;
    const ids = await prepareSourceOccurrencePlanForReconciliation(ctx, plan, post);
    const sourceDocument = await loadReconciliationSourceDocument(ctx, { sourceDocumentId: post._id });
    if (!sourceDocument) throw Error("Missing programme source");
    const recovered: Id<"events">[] = [];
    const bindings: { eventId: Id<"events">; occurrence: Doc<"sourceOccurrences"> }[] = [];
    const retired: Id<"events">[] = [];
    const actor = "service:printed-programme";
    for (const old of existing) {
      const hold = await ctx.db.query("automaticApprovalHolds").withIndex("by_event", q => q.eq("eventId", old._id)).unique();
      if (hold?.leaseOwner) throw Error("Active moderation lease");
      if (hold) await ctx.db.patch(hold._id, { status: "resolved", updatedAt: Date.now() });
      if (old._id === first._id) continue;
      await ctx.db.patch(old._id, { status: "rejected", updatedAt: nextEventUpdatedAt(old.updatedAt),
        moderationNote: "A shared date range had been applied to a single printed performance." });
      await writeEventAuditLog(ctx, old._id, "repeated_range_retired", { actor, patch: { first: first._id, date: old.date } });
      retired.push(old._id);
    }
    for (const [i, id] of ids.entries()) {
      const occurrence = await ctx.db.get(id);
      if (!occurrence || occurrence.state !== "expected" || occurrence.canonicalEventId ||
          occurrence.venueId !== venueId || occurrence.sourceOccurrenceKey !== plan.expectedKeys[i]) throw Error("Occurrence changed");
      const normalized = readNormalizedOccurrence(occurrence);
      const payload = readCanonicalEventPayload(occurrence);
      if (normalized.venue !== venueFields.canonicalVenueName || !payload) throw Error("Unresolved printed occurrence");
      let eventId = first._id;
      if (i === 0) {
        await ctx.db.patch(eventId, {
          ...storedOccurrenceIndexFields(occurrence), sourceOccurrenceKey: occurrence.sourceOccurrenceKey,
          normalizedFieldsJson: projectNormalizedFieldsForSource(sourceDocument, payload.normalizedFieldsJson),
          timeSource: payload.timeSource, timeEvidenceText: payload.timeEvidenceText, timeConfidence: payload.timeConfidence,
          timeStatus: payload.timeStatus, timeEvidenceKind: payload.timeEvidenceKind,
          dateEvidenceResolvedDate: normalized.date, sourceConflictFields: [], updatedAt: nextEventUpdatedAt(first.updatedAt),
        });
      } else {
        eventId = await createSourceOccurrenceCanonicalEvent({ ctx, normalized, occurrence, sourceDocument, venueFields, forcePending: true });
      }
      const event = await ctx.db.get(eventId);
      if (!event || !hasEventEvidenceV2AutoApproval(event.normalizedFieldsJson, event) ||
          event.venueId !== venueId || event.title !== normalized.title || event.date !== normalized.date ||
          event.time !== normalized.time || !same(event.artists, normalized.artists)) throw Error("Unverified recovered occurrence");
      bindings.push({ eventId, occurrence });
      await writeEventAuditLog(ctx, eventId, "printed_programme_recovered", { actor,
        patch: { source: post._id, revision: input.revision, row: i, previousKey: i ? null : first.sourceOccurrenceKey } });
      recovered.push(eventId);
    }
    await bindNewReconciliationProgramme({ ctx, sourceDocument, bindings });
    for (const { eventId, occurrence } of bindings) {
      await ctx.db.patch(occurrence._id, { canonicalEventId: eventId, state: "satisfied", updatedAt: Date.now() });
    }
    const receipt = await ctx.db.query("instagramSourceOccurrenceReceipts").withIndex("by_sourceIdentity",
      q => q.eq("sourceIdentity", plan.sourceIdentity)).unique();
    if (!receipt || !same(receipt.satisfiedKeys, plan.expectedKeys) ||
        !same(receipt.satisfiedOccurrences.map(item => item.eventId), recovered)) throw Error("Incomplete replay");
    await ctx.db.patch(post._id, { processingStatus: "completed", processingOutcome: "receipt_complete",
      processingError: undefined, processingRetryAt: undefined, lastProcessedAt: Date.now(), blocksPaidFetch: false });
    await refreshEventPublicationStates(ctx, [...recovered, ...retired]);
    await markSourceOccurrenceTopologyMutation(ctx, { verified: true });
    return recovered;
  },
});
