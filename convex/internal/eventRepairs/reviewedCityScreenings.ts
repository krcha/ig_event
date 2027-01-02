import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import { sha256Hex } from "../../../lib/domain/reconciliation/evidence-digest";
import { buildInstagramSourceOccurrenceFingerprint } from "../../../lib/domain/occurrences/source-fingerprint";
import { parseCanonicalEventPayload, serializeCanonicalEventPayload } from "../../../lib/domain/occurrences/canonical-event-payload";
import { serializeStructuredFacts } from "../../../lib/domain/occurrences/facts";
import { hasHumanReviewedStructuredSourceAttestation, nextEventUpdatedAt } from "../../../lib/events/event-update-precondition";
import { isCrossPostCampaignLineageEvent, REVIEWED_NOVEMBER_2026_REPAIR_FIELD } from "../../../lib/events/cross-post-campaign-aggregate-attestation";
import { exactJsonValue } from "../../../lib/events/exact-json-value";
import { normalizeVenueComparableText } from "../../../lib/pipeline/venue-normalization";
import { getBelgradeDayKey } from "../../../lib/pipeline/belgrade-day-key";
import { isVenuePublic } from "../../../lib/venues/venue-lifecycle";
import { isCanonicallyGroundedApprovedEvent } from "../../publicEventGrounding";
import { evaluateEventPublication, isEventPubliclyVisible } from "../../publicationPolicy";
import { savedEventRepository } from "../../repositories/savedEvents";
import { sourceOccurrenceProvenanceRepository as provenance } from "../../repositories/sourceOccurrenceProvenance";
import { buildEventOccurrenceIndexPatch, syncSourceOccurrencePlan, type SourceOccurrencePlanRecord } from "../../sourceOccurrences";
import { resolveVenueDenormalizedFieldsFromPublicVenues } from "../../eventDomain/moderationVenue";
import { assertApprovalCandidatePolicy, assertPersistedServiceSourcePolicy } from "../../eventDomain/sourceApproval";
import { refreshCanonicalEventDerivedStates, writeEventAuditLog } from "../../eventDomain/persistence";
import { assertExistingSourceOccurrenceReceiptWithinBounds } from "../sourceOccurrenceReceipts";

const primaryId = "j5774w97sqn1gshqw7eqkz38x58n2yxr" as Id<"events">;
const identity = "instagram-source-identity-v1:Dhh9JkIm14b";
const operationId = "reviewed-city-screenings-2027-02-03-v1";
const actor = "system:" + operationId;
const title = "Sumrak bogova";
const day = "2027-02-03";
const time = "17:45";
const listing = "https://kinodanas.com/rs/prenosi";
const branches = [
  { city: "Beograd", name: "CineStar Concept Cinema Ada Mall", address: "Radnička 9, Beograd",
    tickets: "https://cinestarcinemas.rs/Shop/beograd-concept-cinema-ada-mall/sumrak-bogova-uzivo/B8B01000023RMLCBUP" },
  { city: "Novi Sad", name: "CineStar BIG Novi Sad", address: "Sentandrejski put 11, Novi Sad",
    tickets: "https://cinestarcinemas.rs/Shop/novi-sad-big/sumrak-bogova-uzivo/C3D62000023NMLXIXH" },
] as const;
const note = "The announcement names both cities. The reviewed screenings and their times are supported by the cinema listings and branch ticket links.";
const timing = { time, timeStatus: "confirmed", timeSource: "description", timeConfidence: 1,
  timeEvidenceText: time, timeEvidenceKind: "start_time_stated" } as const;

function digest(value: unknown) {
  return sha256Hex(JSON.stringify(value, (_, item) => item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).filter(k => k !== "_creationTime").sort().map(k => [k, item[k]])) : item));
}

async function load(ctx: QueryCtx | MutationCtx) {
  const event = await ctx.db.get(primaryId);
  if (!event || event.status !== "approved" || event.venueId || event.date !== day || getBelgradeDayKey() > day ||
      event.publicationReason !== "venue_unresolved" || event.publicationState !== "pending_verification" ||
      isCrossPostCampaignLineageEvent(event)) throw new Error("Screening already split or no longer eligible.");
  const topology = await provenance.loadAndAssertEventOccurrenceTopology(ctx, primaryId);
  const [links, rows] = await Promise.all([
    ctx.db.query("instagramEventSources").withIndex("by_source_occurrence", q => q.eq("sourceIdentity", identity)).take(2),
    ctx.db.query("sourceOccurrences").withIndex("by_source_occurrence", q => q.eq("sourceIdentity", identity)).take(2),
  ]);
  const [sourceLink] = links, [occurrence] = rows, [receipt] = topology.receipts;
  // Pin the actual held event, its one receipt, the unchanged source row and link.
  if (links.length !== 1 || rows.length !== 1 || topology.links.length !== 1 || topology.occurrences.length !== 1 ||
      topology.receipts.length !== 1 || !sourceLink || !occurrence || !receipt ||
      digest({ event, sources: [{ occurrence, receipt, sourceLink }] }) !==
        "7688ea1685b84410ac4381d3e4c096598a7395ae6c02792169ef0e9b05ee2927") {
    throw new Error("The reviewed CineStar event or its source bindings changed.");
  }
  assertExistingSourceOccurrenceReceiptWithinBounds(receipt);
  const source = await ctx.db.get(occurrence.sourceDocumentId);
  const assets = await ctx.db.query("mediaAssets").withIndex("by_sourceKey", q =>
    q.eq("sourceKey", "instagram-post:" + event.instagramPostId)).take(2);
  const asset = assets.length === 1 ? assets[0] : null;
  if (!source || source.processingStatus !== "completed" || source.sourceRevision !== 1 || source.analysisRevision !== 1 ||
      source.analysisResultJson !== event.rawExtractionJson || buildInstagramSourceOccurrenceFingerprint(source) !== receipt.sourceFingerprint ||
      !asset || asset.checksumSha256 !== "2fb4ae61ae3893c5eb901718fd63fb0028b5d966cc32ee41a4b3ec36b7034b0f" ||
      source.analysisImageChecksumSha256 !== asset.checksumSha256 || event.imageStorageId !== asset.storageId ||
      source.imageStorageId !== asset.storageId || !(await ctx.storage.getUrl(asset.storageId)) ||
      !(await isCanonicallyGroundedApprovedEvent(ctx, event))) throw new Error("Screening source or retained poster changed.");
  const raw = JSON.parse(event.rawExtractionJson!);
  const entries = raw.schedule_entries;
  if (!raw.is_event || entries.length !== 2 || !source.caption?.includes("„Sumrak bogova“") ||
      !source.caption.includes("3. februara u CineStar bioskopima u Beogradu i Novom Sadu.") ||
      !branches.every((_, i) => entries[i].title === title && entries[i].date_evidence.resolved_date === day &&
        entries[i].venue === "CineStar" && entries[i].description.includes(i ? "u Novom Sadu" : "u Beogradu"))) {
    throw new Error("Expected two city-specific rows from one announcement.");
  }
  const venues = await Promise.all(branches.map(async branch => {
    const matches = await ctx.db.query("venueIdentities").withIndex("by_kind_normalized", q =>
      q.eq("kind", "canonical_name").eq("normalizedValue", normalizeVenueComparableText(branch.name))).take(2);
    const venue = matches.length === 1 && matches[0]?.active ? await ctx.db.get(matches[0].venueId) : null;
    if (!venue || !isVenuePublic(venue) || venue.name !== branch.name || venue.location !== branch.address ||
        venue.instagramHandle !== "") throw new Error("Missing unique public cinema: " + branch.name);
    return venue;
  }));
  const saves = await savedEventRepository.loadEventReferences(ctx, primaryId, { limit: 100 });
  const contextSha256 = digest({ event, sourceLink, occurrence, receipt, source, asset, saves, venues, branches, title, day, time, listing });
  return { event, sourceLink, occurrence, receipt, topology, source, asset, saves, venues, contextSha256 };
}

export async function previewScreenings(ctx: QueryCtx) {
  const { contextSha256, venues } = await load(ctx);
  return { contextSha256, title, day, time, listing, screenings: branches.map((branch, i) => ({ ...branch, venueId: venues[i]!._id })) };
}

export async function applyScreenings(ctx: MutationCtx, args: { expectedContextSha256: string }) {
  const before = await load(ctx);
  if (args.expectedContextSha256 !== before.contextSha256) throw new Error("Screening review changed. Preview again.");
  const { event, receipt, source, sourceLink, occurrence, asset } = before;
  const oldPayload = parseCanonicalEventPayload(occurrence.canonicalEventJson);
  if (!oldPayload) throw new Error("Missing original screening payload.");
  const now = Date.now();
  const keys = before.venues.map(venue => "instagram-occurrence-v2:" + digest([operationId, identity, occurrence.sourceOccurrenceKey, venue._id, day, time]));
  const marker = { operationId, primaryId, originalOccurrenceId: occurrence._id, originalKey: occurrence.sourceOccurrenceKey,
    sourceFingerprint: receipt.sourceFingerprint, posterChecksum: asset.checksumSha256, listing, time, reviewedAt: now, reviewedBy: actor };
  const candidates = branches.map((branch, i) => {
    const venue = before.venues[i]!;
    const venueFields = resolveVenueDenormalizedFieldsFromPublicVenues([venue], venue.name);
    if (venueFields.venueId !== venue._id) throw new Error("Cinema resolution changed.");
    const description = "Prenos opere „Sumrak bogova“ Kraljevske opere u " + time + ". U pauzi vas očekuje čaša penušavog vina.";
    const fields = JSON.parse(event.normalizedFieldsJson!);
    delete fields.automaticUniqueApprovalPolicyVersion;
    const normalizedFieldsJson = JSON.stringify({ ...fields, title, titleSource: "human_reviewed", titleUsedFallback: false,
      ...timing, description, city: branch.city, normalizedVenue: venue.name, venueSource: "human_reviewed",
      canonicalVenueLocation: venue.location, sourceOccurrenceKey: keys[i], splitEventIndex: i + 1, splitEventTotal: 2,
      sourceOccurrenceExpectedKeys: keys, sourceOccurrenceExpectedCount: 2, moderationAutoApproved: false,
      moderationAutoApproveRule: null, moderationSignals: ["reviewed_city_screening"], humanReviewedStructuredSourcePolicyVersion: 1,
      reviewedCityScreening: { ...marker, ...branch },
      // Use the same lineage guard as earlier reviewed programme splits to prevent cached ingestion replay.
      [REVIEWED_NOVEMBER_2026_REPAIR_FIELD]: { policyVersion: 1, groupKey: operationId, operationId,
        role: branch.city, primaryId, componentIds: [] } });
    const next: Doc<"events"> = { ...event, ...venueFields, ...timing, title, description, venue: venue.name,
      sourceOccurrenceKey: keys[i], normalizedFieldsJson, humanReviewedStructuredSourcePolicyVersion: 1,
      reviewedAt: now, reviewedBy: actor, moderationNote: note, updatedAt: nextEventUpdatedAt(event.updatedAt, now) };
    delete next.automaticUniqueApprovalPolicyVersion;
    return { ...next, ...buildEventOccurrenceIndexPatch(next) };
  });
  for (const next of candidates) {
    if (!hasHumanReviewedStructuredSourceAttestation(next.normalizedFieldsJson, next) ||
        !(await isCanonicallyGroundedApprovedEvent(ctx, next))) throw new Error("Screening source proof failed.");
    await assertPersistedServiceSourcePolicy(ctx, next, { allowHumanReviewedStructured: true });
    await assertApprovalCandidatePolicy(ctx, next, [primaryId]);
  }
  const [belgrade, noviSad] = candidates;
  if (!belgrade || !noviSad || belgrade.venueId === noviSad.venueId) throw new Error("Distinct venues required.");
  const { _id, _creationTime, ...secondary } = noviSad;
  void _id; void _creationTime;
  delete secondary.firstPublishableAt;
  const secondaryId = await ctx.db.insert("events", { ...secondary, createdAt: now });
  const ids = [primaryId, secondaryId];
  for (const [i, candidate] of candidates.entries()) {
    const fields = JSON.parse(candidate.normalizedFieldsJson!);
    fields[REVIEWED_NOVEMBER_2026_REPAIR_FIELD].componentIds = [secondaryId];
    fields.reviewedCityScreening.secondaryId = secondaryId;
    candidate.normalizedFieldsJson = JSON.stringify(fields);
    candidate._id = ids[i]!;
  }
  const { _id: oldId, _creationTime: oldCreation, ...primary } = belgrade;
  void oldId; void oldCreation;
  await ctx.db.patch(primaryId, { ...primary, automaticUniqueApprovalPolicyVersion: undefined });
  await ctx.db.patch(secondaryId, { normalizedFieldsJson: noviSad.normalizedFieldsJson });
  await provenance.supersedeAndDetachEvent(ctx, primaryId, { preparedTopology: before.topology, topologyEpochVerified: true });
  const expectedOccurrences = candidates.map((item, i) => ({
    key: keys[i]!, title, date: day, time, venue: item.venue, artists: item.artists,
    factsJson: serializeStructuredFacts({ localDate: day, titleClaim: title, artistClaims: [], eventTypeClaim: item.eventType,
      venueClaim: item.venue, timeRelation: "exact", startTime: time, sourceRowIdentity: branches[i]!.tickets,
      evidence: [{ field: "date", source: "poster", exactText: "3.2.2027." }, { field: "title", source: "caption", exactText: title },
        { field: "venue", source: "caption", exactText: "CineStar bioskopima u Beogradu i Novom Sadu" },
        { field: "start_time", source: "unknown", exactText: time }],
      policy: { approvalDisposition: "approved", pendingReasons: [], signals: ["reviewed_city_screening"], structuredEvidenceVerified: true } }),
    canonicalEventJson: serializeCanonicalEventPayload({ ...oldPayload, ...timing, normalizedFieldsJson: item.normalizedFieldsJson!,
      description: item.description, requestedStatus: "approved" }),
  }));
  const plan: SourceOccurrencePlanRecord = { sourceIdentity: identity, sourceFingerprint: receipt.sourceFingerprint,
    expectedKeys: keys, expectedOccurrences, deferredChildKeys: [] };
  for (const [i, candidate] of candidates.entries()) {
    const binding = await syncSourceOccurrencePlan({ ctx, plan, sourceDocument: source, representativeEvent: candidate,
      satisfiedKey: keys[i]!, topologyEpochVerified: true });
    if (!binding) throw new Error("Failed to bind a cinema screening.");
    const patch = { sourceOccurrenceKey: keys[i]!, sourceOccurrenceId: binding.sourceOccurrenceId,
      updatedAt: nextEventUpdatedAt(sourceLink.updatedAt, now) };
    if (!i) await ctx.db.patch(sourceLink._id, patch);
    else {
      const { _id, _creationTime, ...link } = sourceLink;
      void _id; void _creationTime;
      await ctx.db.insert("instagramEventSources", { ...link, ...patch, eventId: secondaryId, linkedAt: now });
    }
  }
  await ctx.db.patch(receipt._id, { expectedKeys: keys, expectedOccurrences, satisfiedKeys: keys,
    satisfiedOccurrences: ids.map((eventId, i) => ({ eventId, key: keys[i]! })), updatedAt: nextEventUpdatedAt(receipt.updatedAt, now) });
  await refreshCanonicalEventDerivedStates(ctx, ids);
  const archived = await ctx.db.get(occurrence._id);
  if (archived?.state !== "superseded" || archived.canonicalEventId || archived.factsJson !== occurrence.factsJson ||
      archived.canonicalEventJson !== occurrence.canonicalEventJson || !exactJsonValue(source, await ctx.db.get(source._id)) ||
      !exactJsonValue(asset, await ctx.db.get(asset._id)) ||
      !exactJsonValue(before.saves, await savedEventRepository.loadEventReferences(ctx, primaryId, { limit: 100 }))) {
    throw new Error("Screening split changed source evidence or saves.");
  }
  for (const [i, id] of ids.entries()) {
    const item = await ctx.db.get(id);
    const topology = await provenance.loadAndAssertEventOccurrenceTopology(ctx, id);
    if (!item || item.sourceOccurrenceKey !== keys[i] || topology.currentOccurrences.length !== 1 ||
        topology.currentOccurrences[0]?.venueId !== item.venueId || !(await isEventPubliclyVisible(ctx, item)) ||
        (await evaluateEventPublication(ctx, item)).state !== "publishable") throw new Error("Cinema screening is not publicly grounded.");
    await provenance.assertEventMatchesBoundOccurrences(ctx, id, item);
    await writeEventAuditLog(ctx, id, "reviewed_city_screening_split", { actor, note, patch: { ...marker,
      secondaryId, branches, originalEvent: event, originalSourceLink: sourceLink, originalReceipt: receipt } });
  }
  return { primaryId, secondaryId, title, day, time };
}
