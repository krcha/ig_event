import { v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "../_generated/server";
import { namedRoomGroup } from "../../lib/domain/reconciliation/named-rooms";
import { parseCanonicalEventPayload, serializeCanonicalEventPayload } from "../../lib/domain/occurrences/canonical-event-payload";
import { parseStructuredFactsJson, serializeStructuredFacts } from "../../lib/domain/occurrences/facts";
import { readEventEvidenceRecord } from "../../lib/events/confirmed-event-schema-facts";
import {
  getEffectiveEventEvidenceV2Conflicts, hasExplicitNonEventEvidence, hasHumanReviewableStructuredSourceAttestation,
  nextEventUpdatedAt,
} from "../../lib/events/event-update-precondition";
import { buildPendingSourceConflictContext } from "../../lib/events/pending-source-conflict-reclassification";
import type { EventEvidenceSourceConflict } from "../../lib/events/event-evidence-conflict-policy";
import { preciseReading } from "../../lib/events/precise-conflict";
import { ticketReview } from "../../lib/events/reviewed-calendar-date";
import { programmeNotice, retrospectiveOnly } from "../../lib/events/programme-notice";
import { getBelgradeDayKey } from "../../lib/pipeline/belgrade-day-key";
import { writeEventAuditLog } from "../eventDomain/persistence";
import { assertPersistedServiceSourcePolicy } from "../eventDomain/sourceApproval";
import { sourceOccurrenceProvenanceRepository } from "../repositories/sourceOccurrenceProvenance";
import { buildEventOccurrenceIndexPatch } from "../sourceOccurrences";
import { resolveVenueForWrite } from "../venueResolver";
import { hasCompleteAutomaticUniqueSourceProof } from "./automaticUniqueSourceProof";
import { loadPendingConflictRepairProof } from "./eventRepairs/pendingBenignSourceConflicts";
import { assertExistingSourceOccurrenceReceiptWithinBounds, eventRepresentsExpectedOccurrence } from "./sourceOccurrenceReceipts";

type Exact = { id: Id<"events">; expectedUpdatedAt: number };
type Reader = QueryCtx | MutationCtx;
type Event = Doc<"events">;

async function roomAnchor(ctx: Reader, event: Event) {
  if (!event.venueId || event.eventType !== "nightlife" || event.timeStatus !== "confirmed") return;
  const peers = await ctx.db.query("events").withIndex("by_venueId_status_date", q =>
    q.eq("venueId", event.venueId).eq("status", "approved").eq("date", event.date)).take(2);
  const anchor = peers[0];
  if (peers.length !== 1 || !anchor || !anchor.sourceCaption || anchor.sourceCaption.length > 4096 ||
    anchor.instagramPostId === event.instagramPostId || !anchor.canonicalSourceUrl || anchor.canonicalSourceUrl === event.canonicalSourceUrl ||
    !namedRoomGroup({ ...event, sourceConflictFields: [] }, anchor, []) ||
    !(await hasCompleteAutomaticUniqueSourceProof(ctx, anchor))) return;
  return anchor;
}

function onlyConflict(fields: Record<string, unknown>, event: Event) {
  const conflicts = getEffectiveEventEvidenceV2Conflicts(fields, event);
  if (conflicts?.length !== 1 || event.sourceConflictFields?.length !== 1 ||
      fields.extractionSourceConflictCount !== 1 || fields.materialSourceConflictCount !== 1 ||
      fields.sourceConflictResolutionVersion !== 1 || fields.preciseConflict) return;
  const conflict = conflicts[0] as EventEvidenceSourceConflict;
  return conflict.field === event.sourceConflictFields[0] ? conflict : undefined;
}

// No caller-supplied facts. Recompute the proposed change from the retained
// extraction, post and complete receipt in both preview and write transactions.
async function prepare(ctx: Reader, args: Exact) {
  const event = await ctx.db.get(args.id);
  const today = getBelgradeDayKey();
  if (!event || event.status !== "pending" || !Number.isSafeInteger(args.expectedUpdatedAt) ||
      event.updatedAt !== args.expectedUpdatedAt || event.date < today || event.reviewedAt !== undefined ||
      event.reviewedBy !== undefined || event.moderationNote || event.reviewedDuplicateOf ||
      event.humanReviewedLegacySourcePolicyVersion || event.humanReviewedStructuredSourcePolicyVersion ||
      !event.sourceOccurrenceKey || !event.sourceCaption || event.dateEvidenceIsRelative !== false ||
      !event.dateEvidenceText || !event.time || !event.venue || !event.rawExtractionJson ||
      retrospectiveOnly(event.sourceCaption) ||
      programmeNotice(event.sourceCaption)) return;
  const fields = readEventEvidenceRecord(event.normalizedFieldsJson);
  const raw = readEventEvidenceRecord(event.rawExtractionJson);
  const conflict = onlyConflict(fields, event);
  const reviewed = event.canonicalSourceUrl === ticketReview.post && fields.sourceOccurrenceSourceFingerprint === ticketReview.fingerprint &&
    fields.sourceGroundingInstagramHandle === "belgrade.music.week" && event.venue === "Fest" && !event.venueId &&
    raw.city === "Zemun" && raw.is_event === true && fields.extractionIsEvent === true;
  const geography = (s: unknown) => reviewed && s === "non_event_outside_calendar_area";
  if (!conflict || fields.extractionMode !== "poster" || fields.venueEvidenceVerified !== true ||
      fields.humanReviewedLegacySourcePolicyVersion || fields.humanReviewedStructuredSourcePolicyVersion ||
      fields.sourceOccurrenceAmbiguousProvenance === true || fields.sourceOccurrencePlanUnverified === true ||
      fields.normalizedDate !== event.date || fields.normalizedVenue !== event.venue || fields.time !== event.time ||
      fields.title !== event.title || fields.dateSuspiciousYear !== false ||
      fields.sourceGroundingSourceCaption !== event.sourceCaption || raw.source_caption !== event.sourceCaption ||
      raw.source_url !== event.canonicalSourceUrl || fields.rawVenue !== event.venue ||
      !Array.isArray(raw.schedule_entries) || raw.schedule_entries.length > 64 ||
      !Array.isArray(fields.moderationPendingReasons) || !Array.isArray(fields.moderationSignals) ||
      fields.moderationPendingReasons.some(r => !geography(r) && !["requires_human_approval", "invalid_date_evidence",
        "invalid_identity_evidence", "poster_caption_conflict"].includes(r))) return;
  if (hasExplicitNonEventEvidence(reviewed ? JSON.stringify({ ...fields,
    moderationPendingReasons: fields.moderationPendingReasons.filter(s => !geography(s)),
    moderationSignals: fields.moderationSignals.filter(s => !geography(s)) }) : event.normalizedFieldsJson, event)) return;
  const context = buildPendingSourceConflictContext(event, fields, raw);
  if (fields.titleUsedFallback === true) {
    if (!context.rawPosterTitle || raw.title !== context.rawPosterTitle || raw.schedule_entries.length !== 1 ||
        raw.schedule_entries[0]?.title !== raw.title || raw.schedule_entries[0]?.venue !== event.venue ||
        raw.schedule_entries[0]?.date_evidence?.resolved_date !== event.date || fields.dateEvidenceResolvedDate !== event.date) return;
    context.selectedTitle = context.rawPosterTitle;
  }
  const peer = conflict.field === "date" && context.singleOccurrenceSource ? await roomAnchor(ctx, event) : undefined;
  context.pairedRoomCaption = peer?.sourceCaption;
  const reading = preciseReading(context, conflict);
  if (!reading || reading.date < today || reading.rule === "paired_room" && !peer) return;
  if ((reading.rule === "reviewed_ticket_date") !== reviewed) return;
  if (reading.rule === "festival_day") {
    if (event.description || raw.schedule_entries.length !== 2 || raw.schedule_entries.some(row =>
        !row || row.venue !== event.venue || row.title !== event.title || !Array.isArray(row.artists) ||
        row.artists.length || row.description || row.time || row.date_evidence?.exact_text !== conflict.poster_value ||
        row.date_evidence?.source !== "poster" || row.date_evidence?.is_relative !== false) ||
        raw.schedule_entries.filter(row => row.date_evidence.resolved_date === event.date).length !== 1) return;
  } else if (reading.rule === "dated_detail_slide") {
    // When the old parser accidentally expanded a closure range, use
    // just the final placeholder. Never repair two cards for the same row.
    if (fields.dateRangeExpanded === true && fields.expandedDateIndex !== fields.expandedDateTotal ||
      fields.dateEvidenceVerified !== false || fields.dateEvidenceText !== conflict.poster_value ||
      context.sourceScheduleRows?.filter(row => row === context.occurrenceSourceText).length !== 1) return;
  } else if (event.dateEvidenceResolvedDate !== event.date || fields.dateEvidenceResolvedDate !== event.date) return;
  if (reading.rule === "labelled_performance" &&
      (raw.schedule_entries.length !== 1 || raw.schedule_entries[0]?.title !== event.title ||
        raw.schedule_entries[0]?.date_evidence?.resolved_date !== event.date)) return;

  const proof = await loadPendingConflictRepairProof(ctx, event._id);
  const { source, occurrence, receipt, expected } = proof;
  if (source.caption !== event.sourceCaption || source.postedAt !== event.sourcePostedAt ||
      source.postId !== event.instagramPostId || occurrence.factsJson !== expected.factsJson ||
      occurrence.canonicalEventJson !== expected.canonicalEventJson || receipt.expectedOccurrences!.some(other =>
        other.key !== expected.key && other.date === reading.date && other.venue === event.venue)) return;
  const facts = parseStructuredFactsJson(expected.factsJson);
  const payload = parseCanonicalEventPayload(expected.canonicalEventJson);
  if (!facts || !payload || payload.requestedStatus !== "pending" || facts.localDate !== event.date ||
      facts.titleClaim !== event.title || facts.venueClaim !== event.venue) return;

  const name = reviewed ? ticketReview.venue : event.venue;
  const venue = await resolveVenueForWrite(ctx, name);
  if (venue.resolution.status !== "resolved" || venue.canonicalVenueName !== name ||
      reviewed && (receipt.sourceFingerprint !== ticketReview.fingerprint || venue.venueFields.venueInstagramHandle !== ticketReview.handle) ||
      !venue.venueFields.venueId || !venue.venueFields.venueLocation ||
      event.venueId && event.venueId !== venue.venueFields.venueId ||
      context.sourceAccountRole === "venue" && (venue.venueFields.venueInstagramHandle !== source.handle ||
        event.venueId !== venue.venueFields.venueId)) return;
  const title = reading.title ?? context.selectedTitle;
  const artists = reading.artists ?? event.artists;
  const time = reading.time ?? event.time;
  const resetTime = reading.time === "TBD";
  const timePatch = resetTime ? { timeSource: "unknown" as const, timeStatus: "unknown" as const,
    timeConfidence: 0, timeEvidenceKind: "unreadable" as const, timeEvidenceText: undefined }
    : reading.timeQuote ? { timeSource: "caption" as const, timeStatus: "confirmed" as const, timeConfidence: 1,
      timeEvidenceKind: "start_time_stated" as const, timeEvidenceText: reading.timeQuote } : {};
  const datePatch = reading.dateQuote ? { dateEvidenceSource: "caption" as const,
    dateEvidenceText: reading.dateQuote, dateEvidenceResolvedDate: reading.date } : {};
  const preciseConflict = { version: 1, ...reading, previousDateQuote: event.dateEvidenceText,
    ...(peer ? { roomEventId: peer._id, roomSource: peer.canonicalSourceUrl, roomCaption: peer.sourceCaption } : {}) };
  const patch = { ...venue.venueFields, venue: name, title, artists, date: reading.date, time, ...datePatch, ...timePatch, sourceConflictFields: [] };
  const signals = fields.moderationSignals.filter((s): s is string => typeof s === "string" && !geography(s) &&
    !["invalid_date_evidence", "invalid_identity_evidence", "poster_caption_conflict", "fallback_title"].includes(s));
  const pendingReasons = ["requires_human_approval"];
  const normalized = {
    ...fields, title, artists, time, normalizedVenue: name, normalizedDate: reading.date, ...datePatch, ...timePatch,
    preciseConflict, rowSourceText: context.occurrenceSourceText,
    ...(reading.dateQuote ? { dateRangeExpanded: false, dateRepairApplied: true, dateRepairReason: reading.rule,
      dateEvidence: { source: "caption", exact_text: reading.dateQuote, resolved_date: reading.date, is_relative: false } } : {}),
    ...(reading.time ? { timeEvidence: { source: timePatch.timeSource, exact_text: reading.timeQuote ?? "",
      status: timePatch.timeEvidenceKind }, timeTbdApplied: resetTime, sourceGroundingTimeVerified: !resetTime } : {}),
    ...(title !== event.title ? { titleUsedFallback: false, titleSource: "poster_schedule" } : {}),
    sourceConflictProvisionalStart: undefined, sourceConflictFields: [], materialSourceConflicts: [], materialSourceConflictCount: 0,
    benignSourceConflicts: [conflict], benignSourceConflictCount: 1, moderationSignals: signals, moderationPendingReasons: pendingReasons,
    dateEvidenceVerified: true, timeEvidenceVerified: true, identityEvidenceVerified: true, structuredEvidenceVerified: true,
  };
  const normalizedFieldsJson = JSON.stringify(normalized);
  const representative = { ...event, ...patch, normalizedFieldsJson };
  if (getEffectiveEventEvidenceV2Conflicts(normalized, representative)?.length !== 0 ||
      !hasHumanReviewableStructuredSourceAttestation(normalizedFieldsJson, representative)) return;
  await assertPersistedServiceSourcePolicy(ctx, representative, { allowHumanReviewedStructured: true });

  const factsJson = serializeStructuredFacts({ ...facts, venueClaim: name, localDate: reading.date, titleClaim: title, artistClaims: artists,
    evidence: facts.evidence.map(item => item.field === "start_time" && reading.time ?
      reading.timeQuote ? { field: item.field, source: "caption", exactText: reading.timeQuote } : { field: item.field, source: "unknown" }
      : item.field === "date" && reading.dateQuote ? { field: "date", source: "caption", exactText: reading.dateQuote } : item),
    startTime: time === "TBD" ? undefined : time, timeRelation: time === "TBD" ? "unknown" : "exact",
    policy: { approvalDisposition: "pending", pendingReasons, signals, structuredEvidenceVerified: true } });
  const canonicalEventJson = serializeCanonicalEventPayload({ ...payload, normalizedFieldsJson, time,
    ...timePatch, ...datePatch, sourceConflictFields: [] });
  const next = { ...expected, venue: name, artists, date: reading.date, time, title, canonicalEventJson, factsJson };
  if (!eventRepresentsExpectedOccurrence(representative, next)) return;
  const expectedOccurrences = receipt.expectedOccurrences!.map(item => item.key === expected.key ? next : item);
  assertExistingSourceOccurrenceReceiptWithinBounds({ ...receipt, expectedOccurrences });
  return { proof, preciseConflict, representative, patch: { ...patch, normalizedFieldsJson }, expectedOccurrences, next };
}

async function checked(ctx: Reader, args: Exact) {
  try {
    const plan = await prepare(ctx, args);
    return plan ? { plan, reason: plan.preciseConflict.rule } : { reason: "no_verified_correction" };
  } catch {
    return { reason: "source_or_receipt_proof_failed" };
  }
}

export async function repairPreciseConflict(ctx: MutationCtx, args: Exact): Promise<{ repaired: boolean; reason: string }> {
  const { reason, plan } = await checked(ctx, args);
  if (!plan) return { repaired: false, reason };
  const { proof, representative, expectedOccurrences, next, patch, preciseConflict } = plan;
  const { event, receipt, link, occurrence } = proof;
  const updatedAt = nextEventUpdatedAt(event.updatedAt);
  await ctx.db.patch(event._id, { ...patch, ...buildEventOccurrenceIndexPatch(representative), updatedAt });
  await ctx.db.patch(receipt._id, { expectedOccurrences, updatedAt: nextEventUpdatedAt(receipt.updatedAt) });
  if (!await sourceOccurrenceProvenanceRepository.updateSatisfiedOccurrenceFromExpected(ctx, {
    expected: next, representative, sourceFingerprint: receipt.sourceFingerprint, sourceLink: link, topologyEpochVerified: true,
  })) throw new Error("Corrected occurrence lost its binding.");
  await ctx.db.patch(occurrence._id, { canonicalEventJson: next.canonicalEventJson, factsJson: next.factsJson });
  if (!await hasCompleteAutomaticUniqueSourceProof(ctx, representative)) throw new Error("Repaired event lost receipt proof.");
  await writeEventAuditLog(ctx, event._id, "precise_source_conflict_repaired", { actor: "service:autonomous-moderation",
    patch: { preciseConflict, previousTime: event.time, previousDate: event.date, previousTitle: event.title,
      previousArtists: event.artists, expectedUpdatedAt: args.expectedUpdatedAt, updatedAt,
      sourceDocumentId: proof.source._id, sourceRevision: occurrence.sourceRevision, sourceOccurrenceKey: next.key } });
  return { repaired: true, reason };
}

const args = { id: v.id("events"), expectedUpdatedAt: v.number() };
const returns = v.object({ repaired: v.boolean(), reason: v.string() });
export const preview = internalQuery({
  args, returns, handler: async (ctx, exact) => {
    const result = await checked(ctx, exact);
    return { repaired: !!result.plan, reason: result.reason };
  },
});
// Only reclassify the pending row. Publication and duplicate checks still go
// through the normal automatic unique approval sweep.
export const apply = internalMutation({ args, returns, handler: repairPreciseConflict });
