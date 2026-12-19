import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type QueryCtx } from "./_generated/server";
import { parseCanonicalEventPayload, serializeCanonicalEventPayload } from "../lib/domain/occurrences/canonical-event-payload";
import { parseStructuredFactsJson } from "../lib/domain/occurrences/facts";
import { buildInstagramSourceOccurrenceFingerprint } from "../lib/domain/occurrences/source-fingerprint";
import { sha256Hex } from "../lib/domain/reconciliation/evidence-digest";
import { REVIEWED_OCCURRENCE_LOCATION_PAIRS } from "../lib/config/reviewed-occurrence-locations";
import { exactJsonValue } from "../lib/events/exact-json-value";
import { hasAutomaticUniqueStructuredSourceAttestation, hasEventEvidenceV2AutoApproval, nextEventUpdatedAt } from "../lib/events/event-update-precondition";
import { sourceOccurrenceRepresentativeMatchesExpected } from "../lib/events/source-occurrence-representation";
import { isVenuePublic } from "../lib/venues/venue-lifecycle";
import { writeEventAuditLog } from "./eventDomain/persistence";
import { classifyApprovalCandidates } from "./eventDomain/sourceApproval";
import { assertRecordedCarouselMedia, hasPersistedCarouselEventMediaProof } from "./internal/carouselMediaProof";
import { withNovember2026ReadCache } from "./internal/eventRepairs/reviewedNovember2026Repairs";
import { isSupportedExtractionModel } from "./internal/extractionModel";
import { schedulePublishedDiscovery } from "./internal/schedulePublishedDiscovery";
import { assertExistingSourceOccurrenceReceiptWithinBounds, assertSourceOccurrencePlanMatchesSourceDocument,
  assertSourceOccurrencePlanWithinBounds, type SourceOccurrencePlan } from "./internal/sourceOccurrenceReceipts";
import { evaluateEventPublication, isEventPubliclyVisible, toPublicationPatch } from "./publicationPolicy";
import { sourceOccurrenceProvenanceRepository } from "./repositories/sourceOccurrenceProvenance";
import { buildSatisfiedSourceOccurrenceRow } from "./sourceOccurrences";

// A one-off revision of a previously published, fully represented programme.
// Neither the caller nor the new model response can add or move an occurrence.
const sourceId = "jn7cv57657vp35kfj4dhjt09518mb95n" as Id<"scrapedPosts">;
const venueId = "k172xcmnd3qw4jqgcswwwrykw5896new" as Id<"venues">;
const postId = "4054864928007067031";
const sourceIdentity = "instagram-source-identity-v1:DhFxiseDRWX";
const url = "https://www.instagram.com/p/DhFxiseDRWX/";
const oldAnalysis = "20faaefe6fa5ab172a6cc23277a9fd17685d01d4f28a8555c103cfc3baa67bdd";
const newAnalysis = "f3a092d3b13b38001602a1887a2e071e5e36935a9ebd9a24a28c3d16ae057061";
const addedText = "Svi filmovi imaju srpske titlove. Filmovi sa oznakom eng sub imaju dodatan engleski titl.\n.\n";
const count = 16;
type Event = Doc<"events">;
type Entry = {
  title: string; date: string; time: string; venue: string; category: string; artists: string[];
  price: string; currency: string; source_conflicts: unknown[]; source_text: string;
  date_evidence: { exact_text: string; resolved_date: string; is_relative: boolean; source: string };
  time_evidence: { exact_text: string; status: string };
  source_slide_indexes: number[]; poster_evidence: unknown[]; text_evidence: unknown[];
};
function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error("Cinema revision refused: " + reason);
}
function parse(value: string | undefined): Record<string, unknown> {
  const item: unknown = JSON.parse(value ?? "null");
  check(item && typeof item === "object" && !Array.isArray(item), "invalid evidence");
  return item as Record<string, unknown>;
}
function attested(event: Event) {
  return hasEventEvidenceV2AutoApproval(event.normalizedFieldsJson, event, { requireFutureDate: false }) ||
    hasAutomaticUniqueStructuredSourceAttestation(event.normalizedFieldsJson, event);
}

// Limit the read set to all possible competing venue identities, including
// unidentified places. A whole week of full event documents exceeds the
// transaction budget. Exact source membership is checked separately.
async function competingEvents(ctx: QueryCtx) {
  const cohorts = await Promise.all([
    ...[venueId, undefined].map(id => ctx.db.query("events").withIndex("by_venueId_status_date", q =>
      q.eq("venueId", id).eq("status", "approved").gte("date", "2026-12-19").lte("date", "2026-12-25")).take(129)),
    ctx.db.query("events").withIndex("by_normalizedVenueIdentity_status_date", q =>
      q.eq("normalizedVenueIdentity", "kolarac").eq("status", "approved").gte("date", "2026-12-19").lte("date", "2026-12-25")).take(33),
    ctx.db.query("events").withIndex("by_normalizedVenueHandle_status_date", q =>
      q.eq("normalizedVenueInstagramHandle", "kolarac_kolarceva_zaduzbina").eq("status", "approved")
        .gte("date", "2026-12-19").lte("date", "2026-12-25")).take(33),
  ]);
  check(!REVIEWED_OCCURRENCE_LOCATION_PAIRS.some(pair => pair.some(id => String(id) === venueId)) &&
    cohorts.every((rows, i) => rows.length <= (i < 2 ? 128 : 32)), "venue cohort changed or exceeded review bound");
  return [...new Map(cohorts.flat().map(e => [e._id, e])).values()];
}

async function prepare(ctx: QueryCtx) {
  const source = await ctx.db.get(sourceId);
  check(source && source.sourceRevision === 2 && source.analysisRevision === 2 &&
    source.postId === postId && source.handle === "kolarac_art_bioskop" && source.username === source.handle &&
    source.canonicalSourceUrl === url && source.instagramPostUrl === url &&
    source.analysisContractVersion === "event_evidence_v2" && source.analysisIsEvent &&
    isSupportedExtractionModel(source.analysisModel) && source.analysisResultJson &&
    sha256Hex(source.analysisResultJson) === newAnalysis && typeof source.caption === "string" && source.caption.includes(addedText) &&
    source.processingStatus === "retryable_failure" && source.processingOutcome === "incomplete_occurrence_receipt" &&
    !source.processingLeaseOwner && !source.processingLeaseExpiresAt, "not the reviewed idle revision");
  const originalCaption = source.caption.replace(addedText, "");
  const fingerprint = buildInstagramSourceOccurrenceFingerprint(source);
  const previous = buildInstagramSourceOccurrenceFingerprint({ ...source, caption: originalCaption });
  const raw = parse(source.analysisResultJson);
  check(raw.source_caption === source.caption && raw.is_event === true &&
    Array.isArray(raw.schedule_entries) && raw.schedule_entries.length === count, "saved analysis changed");
  const media = await assertRecordedCarouselMedia(ctx, source, raw, source.analysisCarouselImages);
  check(media.length === 5 && source.imageSlideCount === 5, "incomplete carousel");
  const venue = await ctx.db.get(venueId);
  check(venue?.name === "Kolarac" && isVenuePublic(venue), "venue changed");
  const receipt = await ctx.db.query("instagramSourceOccurrenceReceipts")
    .withIndex("by_sourceIdentity", q => q.eq("sourceIdentity", sourceIdentity)).unique();
  check(receipt && receipt._id === "mh754556hsjr71evkxsymeqv718mbmy4" && receipt.updatedAt === 1797600106748 &&
    receipt.sourceFingerprint === previous && receipt.expectedOccurrences?.length === count &&
    receipt.satisfiedOccurrences.length === count && receipt.satisfiedKeys.length === count &&
    receipt.expectedKeys.length === count && !receipt.deferredChildCount && !receipt.deferredChildKeys.length,
  "incomplete or changed receipt");
  assertExistingSourceOccurrenceReceiptWithinBounds(receipt);
  const events = await ctx.db.query("events").withIndex("by_instagramPostId", q => q.eq("instagramPostId", postId)).take(count + 1);
  const byUrl = await ctx.db.query("events").withIndex("by_canonicalSourceUrl", q => q.eq("canonicalSourceUrl", url)).take(count + 1);
  const occurrences = await ctx.db.query("sourceOccurrences").withIndex("by_document_occurrence", q =>
    q.eq("sourceDocumentId", sourceId)).take(count + 1);
  check(events.length === count && byUrl.length === count && byUrl.every(e => events.some(x => x._id === e._id)) &&
    occurrences.length === count && new Set(receipt.satisfiedOccurrences.map(x => x.eventId)).size === count,
  "unexpected sibling or missing representative");
  const savedRaw = events[0]!.rawExtractionJson;
  check(savedRaw && sha256Hex(savedRaw) === oldAnalysis, "unrecognized original analysis");
  const old = parse(savedRaw);
  check(old.source_caption === originalCaption && exactJsonValue(old._carouselMedia, raw._carouselMedia) &&
    Array.isArray(old.schedule_entries) && old.schedule_entries.length === count, "change beyond subtitle notice");
  const others = await competingEvents(ctx);
  const items = [];
  for (const [index, binding] of receipt.expectedOccurrences.entries()) {
    const row = raw.schedule_entries[index] as Entry;
    const first = old.schedule_entries[index] as Entry;
    const event = events.find(e => e.sourceOccurrenceKey === binding.key);
    const facts = parseStructuredFactsJson(binding.factsJson);
    const canonical = parseCanonicalEventPayload(binding.canonicalEventJson);
    check(event && event.venueId === venueId && event.venue === venue.name && event.status === "approved" &&
      event.publicationState === "pending_verification" && event.publicationReason === "source_document_revision_changed" &&
      typeof event.firstPublishableAt === "number" && !event.reviewedDuplicateOf &&
      event.sourceCaption === originalCaption && event.sourcePostedAt === source.postedAt && event.rawExtractionJson === savedRaw &&
      event.instagramPostUrl === url && event.canonicalSourceUrl === url && event.timeStatus === "confirmed" &&
      event.timeEvidenceKind === "start_time_stated" && event.sourceConflictFields?.length === 0 &&
      event.ticketPrice === "400 RSD" && attested(event) && sourceOccurrenceRepresentativeMatchesExpected(event, binding),
    "original event or evidence changed for row " + index);
    check(canonical && canonical.ticketPrice === event.ticketPrice && canonical.time === event.time &&
      !canonical.sourceConflictFields.length && facts && facts.localDate === event.date && facts.startTime === event.time &&
      facts.titleClaim === event.title && facts.venueClaim === event.venue && !facts.artistClaims.length &&
      event.date === "2026-12-" + (18 + Math.floor(index / 2)) && binding.date === event.date &&
      binding.title === event.title && binding.time === event.time && binding.venue === event.venue &&
      !binding.artists.length && !event.artists.length && event.dateEvidenceText && source.caption.replace(/\s+/gu, " ").includes(event.dateEvidenceText),
    "slot differs from attested facts for row " + index);
    for (const entry of [first, row]) {
      check(entry.title === event.title && entry.date === event.date && entry.time === event.time &&
        entry.venue === event.venue && entry.price === "400" && entry.currency === "RSD" &&
        !entry.artists.length && !entry.source_conflicts.length && entry.category === event.eventType &&
        entry.date_evidence.resolved_date === event.date && !entry.date_evidence.is_relative &&
        entry.date_evidence.source === "caption" && entry.time_evidence.status === "start_time_stated" &&
        entry.source_slide_indexes.length === 1, "screening mismatch at row " + index);
    }
    check(exactJsonValue(first.source_slide_indexes, row.source_slide_indexes) &&
      exactJsonValue(first.poster_evidence, row.poster_evidence) && row.time_evidence.exact_text === event.time &&
      source.caption.includes(row.source_text) && row.source_text.includes(event.title) &&
      source.caption.replace(/\s+/gu, " ").includes(row.date_evidence.exact_text), "new poster or caption mismatch");
    const topology = await sourceOccurrenceProvenanceRepository.loadAndAssertEventOccurrenceTopology(ctx, event._id);
    const link = topology.links[0], occurrence = topology.currentOccurrences[0];
    check(topology.links.length === 1 && topology.occurrences.length === 1 && topology.receipts.length === 1 &&
      link && link.sourceIdentity === sourceIdentity && link.sourceFingerprint === previous &&
      link.sourceOccurrenceKey === binding.key && occurrence && occurrence.sourceDocumentId === sourceId &&
      occurrence.sourceRevision === 1 && occurrence.occurrenceOrdinal === index && occurrence.venueId === venueId &&
      occurrence.venueResolutionStatus === "resolved" && occurrence.factsJson === binding.factsJson &&
      occurrence.canonicalEventJson === binding.canonicalEventJson, "source topology mismatch at row " + index);
    const image = media.find(x => x.slideIndex === row.source_slide_indexes[0]);
    check(image, "missing display image");
    function rebind(fields: Record<string, unknown>) {
      check(fields.sourceGroundingSourceCaption === originalCaption && fields.sourceOccurrenceSourceFingerprint === previous &&
        fields.sourceOccurrenceKey === binding.key && fields.carouselDisplaySlideIndex === image!.slideIndex &&
        exactJsonValue(fields.carouselSourceRowIndexes, [index]) &&
        exactJsonValue(fields.carouselSourceSlideIndexes, row.source_slide_indexes), "inconsistent normalized binding");
      // The original grouped date and time quotations still describe the same
      // rows. Keep their attestations, the receipt's facts and the public text.
      return JSON.stringify({ ...fields, sourceOccurrenceSourceFingerprint: fingerprint,
        carouselSourceText: row.source_text, carouselTextEvidence: row.text_evidence,
        sourceCaptionFromModel: source!.caption, sourceGroundingSourceCaption: source!.caption });
    }
    const patch = { sourceCaption: source.caption, rawExtractionJson: source.analysisResultJson,
      normalizedFieldsJson: rebind(parse(event.normalizedFieldsJson)), imageStorageId: image.storageId, imageUrl: image.url };
    const next = { ...event, ...patch };
    check(attested(next), "new attestation failed at " + index);
    check(await hasPersistedCarouselEventMediaProof(ctx, source, next), "new media failed at " + index);
    const upcoming = Date.parse(event.date + "T" + event.time + ":00+01:00") > Date.now();
    if (upcoming) {
      for (const other of others) {
        if (other._id === event._id || other.date !== event.date) continue;
        const relation = classifyApprovalCandidates(next, other);
        check(relation !== "ambiguous" && relation !== "proven_duplicate" &&
          !(other.venueId === venueId && other.time === event.time), "conflicting approved screening");
      }
    }
    const canonicalEventJson = serializeCanonicalEventPayload({ ...canonical,
      normalizedFieldsJson: rebind(parse(canonical.normalizedFieldsJson)) });
    items.push({ event, link, occurrence, patch, upcoming, expected: { ...binding, canonicalEventJson } });
  }
  check(items.some(x => x.upcoming), "programme has ended");
  const plan: SourceOccurrencePlan = { sourceIdentity, sourceFingerprint: fingerprint, previousSourceFingerprint: previous,
    observedChildKeys: receipt.expectedKeys, expectedKeys: receipt.expectedKeys, expectedOccurrences: items.map(x => x.expected),
    deferredChildCount: 0, deferredChildKeys: [] };
  assertSourceOccurrencePlanWithinBounds(plan);
  assertSourceOccurrencePlanMatchesSourceDocument(plan, source);
  const rows = items.map(({ event, upcoming }) => ({ id: event._id, date: event.date, title: event.title,
    time: event.time!, upcoming, version: event.updatedAt }));
  const reviewDigest = sha256Hex(JSON.stringify([source, venue.updatedAt, receipt, rows,
    items.map(x => [x.event, x.link, x.occurrence]), others.map(e => [e._id, e.updatedAt])]));
  return { source, receipt, items, plan, review: { reviewDigest, rows, sourceUrl: url } };
}

export const preview = internalQuery({
  args: {},
  handler: async ctx => (await prepare(withNovember2026ReadCache(ctx))).review,
});

export const apply = internalMutation({
  args: { reviewDigest: v.string(), moderationNote: v.string() },
  handler: async (ctx, args) => {
    const { source, receipt, items, plan, review } = await prepare(withNovember2026ReadCache(ctx));
    const note = args.moderationNote.trim();
    check(args.reviewDigest === review.reviewDigest && note.length >= 30 && note.length <= 1000, "review changed or note missing");
    const now = Date.now();
    const receiptPatch = { sourceFingerprint: plan.sourceFingerprint, expectedOccurrences: plan.expectedOccurrences,
      updatedAt: nextEventUpdatedAt(receipt.updatedAt, now) };
    assertExistingSourceOccurrenceReceiptWithinBounds({ ...receipt, ...receiptPatch });
    await ctx.db.patch(receipt._id, receiptPatch);
    for (const { event, link, occurrence, patch, expected } of items) {
      const row = buildSatisfiedSourceOccurrenceRow({ sourceDocument: source, canonicalSourceUrl: url,
        sourceOccurrenceKey: expected.key, plan, representativeEvent: event });
      check(row.occurrenceSignatureHash === occurrence.occurrenceSignatureHash &&
        row.canonicalEventId === occurrence.canonicalEventId && row.sourceOccurrenceKey === occurrence.sourceOccurrenceKey,
      "revision would alter identity");
      await ctx.db.patch(occurrence._id, { ...row, updatedAt: nextEventUpdatedAt(occurrence.updatedAt, now) });
      await ctx.db.patch(link._id, { sourceFingerprint: plan.sourceFingerprint, updatedAt: nextEventUpdatedAt(link.updatedAt, now) });
      await ctx.db.patch(event._id, { ...patch, updatedAt: nextEventUpdatedAt(event.updatedAt, now) });
    }

    // Read after all links and representatives have advanced, while rollback
    // of the entire transaction is still possible. Never publish past slots.
    const verify = withNovember2026ReadCache(ctx);
    const publications = [];
    for (const { event, upcoming } of items) {
      const next = await verify.db.get(event._id);
      check(next, "lost representative");
      const decision = await evaluateEventPublication(verify, next);
      check(decision.state === "publishable", "post-write source proof failed for " + event.date + " " + event.time);
      if (!upcoming) continue;
      const patch = toPublicationPatch(decision, next, now);
      check(await isEventPubliclyVisible(verify, { ...next, ...patch }), "public visibility check failed");
      publications.push({ id: event._id, patch });
    }
    for (const { id, patch } of publications) {
      await ctx.db.patch(id, patch);
      await schedulePublishedDiscovery(ctx, id);
    }
    for (const { event, link, occurrence, upcoming } of items) {
      await writeEventAuditLog(ctx, event._id, "reviewed_cinema_subtitle_revision", {
        actor: "internal:reviewedCinemaRevision", note,
        patch: { reviewDigest: review.reviewDigest, previousEvent: event, previousLink: link, previousOccurrence: occurrence,
          originalReceiptId: receipt._id, originalReceiptVersion: receipt.updatedAt, originalFingerprint: receipt.sourceFingerprint,
          sourceRevision: 2, sourceFingerprint: plan.sourceFingerprint, upcoming },
      });
    }
    return { reviewed: items.length, publishedIds: publications.map(x => x.id), reviewDigest: review.reviewDigest };
  },
});
