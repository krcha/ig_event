import { v } from "convex/values";
import type { Id } from "../_generated/dataModel";
import { internalMutation, internalQuery, type QueryCtx } from "../_generated/server";
import { readEventEvidenceRecord as read } from "../../lib/events/confirmed-event-schema-facts";
import { isVenuePublic } from "../../lib/venues/venue-lifecycle";
import { buildInstagramSourceOccurrenceFingerprint } from "../../lib/domain/occurrences/source-fingerprint";
import { sha256Hex } from "../../lib/domain/reconciliation/evidence-digest";
import { assertPersistedServiceSourcePolicy } from "../eventDomain/sourceApproval";
import { sourceOccurrenceProvenanceRepository } from "../repositories/sourceOccurrenceProvenance";
import { resolveVenueForWrite } from "../venueResolver";
import { independentScheduleDates } from "./independentSchedule";
import { isSupportedExtractionModel } from "./extractionModel";
import { publishReviewedLocation, unreviewedLocationCandidate } from "./reviewedTourLocations";

const args = { id: v.id("events"), expectedUpdatedAt: v.number() };
const returns = v.object({ reason: v.string(), place: v.optional(v.string()), promoterUrl: v.optional(v.string()) });
const listing = {
  title: "10 Years of Music Reactions Continues", date: "2027-02-05", artist: "MILA",
  promoterUrl: "https://musicreactions.com/events/10-years-continues/tickets",
  venue: "Drugstore Belgrade", handle: "clubdrugstore", version: 1,
};
const locationTag = "Luka Beograd - Port of Belgrade";

// One appearance is advertised by a performer announcement tagged with a
// district. Only the organizer's listing specifies the club. Its doors time
// is not a set time, and Sarajevo is the following day's separate programme.
async function plan(ctx: QueryCtx, input: { id: Id<"events">; expectedUpdatedAt: number }) {
  const event = await unreviewedLocationCandidate(ctx, input);
  if (!event || event.venueId || event.venue !== locationTag || event.title !== listing.artist ||
      event.artists.length !== 1 || event.artists[0] !== listing.artist || event.date !== listing.date ||
      event.dateEvidenceResolvedDate !== listing.date || event.dateEvidenceIsRelative !== false ||
      event.dateEvidenceText !== "February 5th" || event.dateEvidenceSource !== "caption" ||
      event.time !== "TBD" || event.timeStatus !== "unknown" || event.ticketPrice || event.sourceConflictFields?.length ||
      event.canonicalSourceUrl !== "https://www.instagram.com/p/DhaagepCLsD/" || !event.sourceOccurrenceKey ||
      !event.sourceCaption?.includes("Belgrade on February 5th and Sarajevo on February 6th")) return;
  const fields = read(event.normalizedFieldsJson);
  if (fields.normalizedVenue !== locationTag || fields.rawVenue !== locationTag || fields.locationName !== locationTag ||
      fields.sourceGroundingInstagramHandle !== "musicreactions" || fields.sourceAccountRole !== "promoter" ||
      fields.sourceOccurrenceKey !== event.sourceOccurrenceKey || fields.dateEvidenceVerified !== true ||
      fields.titleUsedFallback !== false || fields.sourceOccurrencePlanUnverified || fields.reviewedProgrammeLocation) return;
  const topology = await sourceOccurrenceProvenanceRepository.loadAndAssertEventOccurrenceTopology(ctx, event._id);
  const row = topology.currentOccurrences[0];
  const receipt = topology.receipts[0];
  if (!row || !receipt || topology.links.length !== 1 || topology.currentOccurrences.length !== 1 ||
      topology.receipts.length !== 1 || receipt.expectedKeys.length !== 2 || receipt.satisfiedKeys.length !== 1 ||
      receipt.satisfiedKeys[0] !== event.sourceOccurrenceKey || receipt.deferredChildCount ||
      row.occurrenceDateKey !== event.date || row.sourceOccurrenceKey !== event.sourceOccurrenceKey ||
      row.sourceRevision !== 1 || row.canonicalSourceUrl !== event.canonicalSourceUrl ||
      row.state !== "satisfied" || row.venueResolutionStatus !== "unresolved" || row.venueId ||
      row.sourceFingerprint !== "instagram-source-v2:84844149a9e9468972cf54b7212d81010444aca971fcf54f2406cb8431658372") return;
  const post = await ctx.db.get(row.sourceDocumentId);
  if (!post || post.processingLeaseOwner || post.handle !== "musicreactions" || post.locationName !== locationTag ||
      post.canonicalSourceUrl !== row.canonicalSourceUrl || post.postId !== event.instagramPostId ||
      post.caption !== event.sourceCaption || post.postedAt !== event.sourcePostedAt ||
      post.analysisIsEvent !== true || post.analysisContractVersion !== "event_evidence_v2" ||
      post.analysisRevision !== 1 || (post.sourceRevision ?? 1) !== 1 || !isSupportedExtractionModel(post.analysisModel) ||
      buildInstagramSourceOccurrenceFingerprint(post) !== row.sourceFingerprint ||
      post.analysisImageChecksumSha256 !== "16754e29410c4d4f708f54068672547e45f42bfddcf5cdac23840781f1e46392" ||
      !post.analysisResultJson || post.analysisResultJson !== event.rawExtractionJson ||
      sha256Hex(post.analysisResultJson) !== "f6c5374cfaa30b597510182efc9e1d14416edee73ee1cdbb7049d45d747a263f") return;
  const resolution = await resolveVenueForWrite(ctx, listing.venue);
  const { venueFields } = resolution;
  const place = venueFields.venueId && await ctx.db.get(venueFields.venueId);
  if (!place || !isVenuePublic(place) || resolution.excludedVenueClaim || resolution.resolution.status !== "resolved" ||
      place.name !== listing.venue || place.instagramHandle !== listing.handle ||
      place.location !== "Bulevar despota Stefana 115, Beograd 11000") return;
  // A complete lineup may have arrived under the programme title instead.
  for (const status of ["pending", "approved"] as const) {
    const existing = await ctx.db.query("events").withIndex("by_venueId_status_date", q =>
      q.eq("venueId", place._id).eq("status", status).eq("date", event.date)).first();
    if (existing) return;
  }
  const patch = { ...venueFields, venue: listing.venue, normalizedFieldsJson: JSON.stringify({
    ...fields, normalizedVenue: listing.venue, reviewedProgrammeLocation: listing,
  }) };
  const next = { ...event, ...patch };
  if (!independentScheduleDates(next, row.sourceFingerprint, row.factsJson, 0)?.has("2027-02-06")) return;
  await assertPersistedServiceSourcePolicy(ctx, next, { allowHumanReviewedStructured: true });
  return { event, patch };
}

function summary(result: Awaited<ReturnType<typeof plan>>) {
  return result ? { reason: "reviewed_programme_location", place: listing.venue, promoterUrl: listing.promoterUrl }
    : { reason: "no_verified_programme_location" };
}

export const preview = internalQuery({ args, returns, handler: async (ctx, input) => summary(await plan(ctx, input)) });
export const apply = internalMutation({
  args, returns,
  handler: async (ctx, input) => {
    const p = await plan(ctx, input);
    if (p) await publishReviewedLocation(ctx, p.event, p.patch, "reviewed_programme_location", listing);
    return summary(p);
  },
});
