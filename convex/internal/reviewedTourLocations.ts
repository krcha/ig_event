import { v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "../_generated/server";
import { getBelgradeDayKey } from "../../lib/pipeline/belgrade-day-key";
import { isVenuePublic } from "../../lib/venues/venue-lifecycle";
import { venueRequiresPhysicalDetails } from "../../lib/taxonomy/venue-types";
import { nextEventUpdatedAt } from "../../lib/events/event-update-precondition";
import { readEventEvidenceRecord as read } from "../../lib/events/confirmed-event-schema-facts";
import { resolveVenueForWrite, type VenueDenormalizedFields } from "../venueResolver";
import { sourceOccurrenceProvenanceRepository } from "../repositories/sourceOccurrenceProvenance";
import { rebindCanonicalVenueProvenance } from "../eventDomain/moderationVenue";
import { writeEventAuditLog } from "../eventDomain/persistence";
import { assertPersistedServiceSourcePolicy } from "../eventDomain/sourceApproval";
import { buildEventOccurrenceIndexPatch } from "../sourceOccurrences";
import { markSourceOccurrenceTopologyMutation } from "./sourceOccurrenceTopologyEpoch";
import { evaluateAutomaticUniqueApproval } from "./automaticUniqueApprovalPreflight";
import { persistAutomaticUniqueApproval } from "./automaticUniqueApproval";
import { reviewedTourLocation, reviewedTourOccurrenceKey, reviewedTourReceiptMatches } from "./reviewedTourProof";

const args = { id: v.id("events"), expectedUpdatedAt: v.number() };
const returns = v.object({ reason: v.string(), place: v.optional(v.string()),
  promoterUrl: v.optional(v.string()), ticketUrl: v.optional(v.string()) });

type Exact = { id: Id<"events">; expectedUpdatedAt: number };

export async function unreviewedLocationCandidate(ctx: QueryCtx, input: Exact) {
  const event = await ctx.db.get(input.id);
  if (!event || event.status !== "pending" || event.updatedAt !== input.expectedUpdatedAt ||
      event.date < getBelgradeDayKey() || event.publicationState !== "hidden" ||
      event.reviewedAt || event.reviewedBy || event.reviewedSourceUpdate || event.moderationNote ||
      event.programmeStart || event.promotionTier || event.humanReviewedLegacySourcePolicyVersion ||
      event.humanReviewedStructuredSourcePolicyVersion || event.automaticUniqueApprovalPolicyVersion) return;
  return event;
}

async function plan(ctx: QueryCtx, input: Exact) {
  const event = await unreviewedLocationCandidate(ctx, input);
  if (!event) return;
  const stop = reviewedTourLocation(event.date);
  if (!stop || !await reviewedTourOccurrenceKey(ctx, event, true)) return;
  const { links, receipts } = await sourceOccurrenceProvenanceRepository.loadAndAssertEventOccurrenceTopology(ctx, event._id);
  if (links.length !== 2 || receipts.length !== 2 || !receipts.every(reviewedTourReceiptMatches)) return;
  const resolution = await resolveVenueForWrite(ctx, stop.venue);
  const { venueFields } = resolution;
  const place = venueFields.venueId && await ctx.db.get(venueFields.venueId);
  if (!place || resolution.resolution.status !== "resolved" || resolution.excludedVenueClaim ||
      resolution.canonicalVenueName !== stop.venue || place.name !== stop.venue || place.location !== stop.location ||
      place._id === event.venueId || !isVenuePublic(place) || !venueRequiresPhysicalDetails(place.category)) return;
  const fields = read(event.normalizedFieldsJson);
  // The reviewed sources supply the building only. Retain the original
  // date evidence, placeholder time and raw, unverified venue extraction.
  const patch = { ...venueFields, venue: stop.venue,
    description: fields.description === "Koncert sevdalinki i tradicionalne muzike." ? fields.description : event.title,
    normalizedFieldsJson: JSON.stringify({ ...fields, normalizedVenue: stop.venue,
      reviewedTourLocation: stop }) };
  const next = { ...event, ...patch };
  await assertPersistedServiceSourcePolicy(ctx, next, { allowHumanReviewedStructured: true });
  return { event, patch, stop };
}

function summary(planResult: Awaited<ReturnType<typeof plan>>) {
  if (!planResult) return { reason: "no_verified_tour_location" };
  const { venue: place, promoterUrl, ticketUrl } = planResult.stop;
  return { reason: "reviewed_tour_location", place, promoterUrl, ticketUrl };
}

export const preview = internalQuery({ args, returns, handler: async (ctx, input) => summary(await plan(ctx, input)) });

export const apply = internalMutation({
  args, returns,
  handler: async (ctx, input) => {
    const p = await plan(ctx, input);
    if (!p) return summary(p);
    await publishReviewedLocation(ctx, p.event, p.patch, "reviewed_tour_location", p.stop);
    return summary(p);
  },
});

// Rebinding and automatic publication must commit together. Any conflict,
// stale receipt, duplicate or failed publication rolls back both operations.
export async function publishReviewedLocation(
  ctx: MutationCtx, event: Doc<"events">,
  patch: VenueDenormalizedFields & { venue: string; normalizedFieldsJson: string; description?: string },
  reason: "reviewed_tour_location" | "reviewed_programme_location", evidence: Record<string, unknown>,
) {
  const next = { ...event, ...patch };
  const result = await rebindCanonicalVenueProvenance(ctx, event, next);
  if (result.topologyMutated) await markSourceOccurrenceTopologyMutation(ctx, { verified: true });
  await ctx.db.patch(event._id, { ...patch, ...buildEventOccurrenceIndexPatch(next),
    updatedAt: nextEventUpdatedAt(event.updatedAt) });
  const rebound = await ctx.db.get(event._id);
  if (!rebound) throw Error("Tour representative disappeared");
  const { approval, diagnostic } = await evaluateAutomaticUniqueApproval(ctx, rebound);
  if (!approval || diagnostic.conflictIds.length || approval.corroborating?.length) {
    throw Error("Tour approval blocked: " + diagnostic.holdReason + " / " + diagnostic.sourceProofReason);
  }
  const saved = await persistAutomaticUniqueApproval(ctx, rebound, approval);
  if (saved.publicationState !== "publishable" || saved.venueId !== next.venueId ||
      saved.sourceOccurrenceKey !== event.sourceOccurrenceKey) throw Error("Tour publication failed verification");
  const hold = await ctx.db.query("automaticApprovalHolds").withIndex("by_event", q => q.eq("eventId", event._id)).unique();
  if (hold && hold.status !== "resolved") await ctx.db.patch(hold._id, { status: "resolved",
    expectedUpdatedAt: saved.updatedAt, lastRepairReason: reason, updatedAt: Date.now() });
  await writeEventAuditLog(ctx, event._id, reason, { actor: "service:reviewed-tour-locations-v1",
    patch: { ...evidence, previousVenue: event.venue, previousVersion: event.updatedAt, source: event.canonicalSourceUrl } });
}
