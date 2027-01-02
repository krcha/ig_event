import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import { ConvexError, v } from "convex/values";
import { DomainError } from "../../../lib/domain/errors";
import { parseStructuredFactsJson } from "../../../lib/domain/occurrences/facts";
import { buildInstagramSourceOccurrenceFingerprint } from "../../../lib/domain/occurrences/source-fingerprint";
import { adaptInstagramScrapedPostToSourceDocument } from "../../../lib/domain/source-documents";
import { isSupportedExtractionModel } from "../extractionModel";
import { findPositiveLocativeVenueHandleEvidence, normalizeHandle, toSearchableText } from "../../../lib/domain/venues/normalization";
import { programmeWithdrawnOrMoved, rowHasMultipleProgrammeRooms } from "../../../lib/domain/venues/shared-caption-venue";
import {
  hasHumanReviewableStructuredSourceAttestation,
  nextEventUpdatedAt,
} from "../../../lib/events/event-update-precondition";
import { getBelgradeDayKey } from "../../../lib/pipeline/belgrade-day-key";
import { isVenuePublic } from "../../../lib/venues/venue-lifecycle";
import { rebindCanonicalVenueProvenance } from "../../eventDomain/moderationVenue";
import { refreshCanonicalEventDerivedStates, writeEventAuditLog } from "../../eventDomain/persistence";
import { assertApprovalCandidatePolicy, assertPersistedServiceSourcePolicy, classifyApprovalCandidates } from "../../eventDomain/sourceApproval";
import { isCanonicallyGroundedApprovedEvent } from "../../publicEventGrounding";
import { refreshEventPublicationStates } from "../../publicationPolicy";
import { sourceOccurrenceProvenanceRepository, type EventOccurrenceTopology } from "../../repositories/sourceOccurrenceProvenance";
import { buildEventOccurrenceIndexPatch } from "../../sourceOccurrences";
import { resolveVenueClaimsForWrite } from "../../venueResolver";
import { diagnoseCompleteAutomaticUniqueSourceProof } from "../automaticUniqueSourceProof";
import { markSourceOccurrenceTopologyMutation } from "../sourceOccurrenceTopologyEpoch";
import { canRecheck } from "./publicationEligibility";

const premises = [
  ["elizabeth.belgrade", "hotel the bristol", "elizabeth bristol", "elizabeth", "karadjordjeva 50 beograd 11000"],
  ["beatricethebristol", "the bristol hotel", "beatrice", "beatrice", "karadjordjeva 50 hotel bristol"],
  ["the_money_belgrade", "beton hall", "money belgrade rnb night club", "the money club", "karadjordjeva 2"],
  ["freestylerbelgrade_official", "beton hala", "freestyler", "freestyler winter stage", "bulevar vojvode bojovica 30 beograd"],
] as const;

export function ownerConfirmsPremises(handle: string, claims: string[], venueName: string,
  location: string, caption: string) {
  if (!claims.length || !location || !caption) return false;
  const folded = " " + toSearchableText(caption) + " ";
  if (/ (?:otkazan\w*|otkazuj\w*|odlozen\w*|odlazemo|postponed|cancelled|canceled|moved|relocated) /.test(folded)) return false;
  return premises.some(([account, complex, name, self, address]) =>
    handle === account && claims.every(claim => toSearchableText(claim) === complex) &&
    toSearchableText(venueName) === name && toSearchableText(location) === address &&
    folded.includes(" " + self + " "));
}

export function reorderedClubClaim(claim: string, caption: string) {
  const match = /^(club|klub) ([\p{L}\d][\p{L}\d./ -]{1,42})$/iu.exec(claim.trim());
  if (!match || programmeWithdrawnOrMoved(caption) || /\b(?:sala|room|stage|bina|hall|hala|klub|club)\b/iu.test(match[2])) return;
  const handles = new Set([...caption.matchAll(/@([a-z0-9_]+(?:\.[a-z0-9_]+)*)/giu)].map(m => normalizeHandle(m[1])));
  if (!handles.size || handles.size > 12) return;
  const alias = match[2].trim() + " " + match[1];
  const located = [...handles].filter(handle => findPositiveLocativeVenueHandleEvidence({
    evidenceText: caption, handle, venueNames: [claim, alias, match[2]],
  }));
  if (located.length === 1) return { alias, handle: located[0] };
}

export const upcomingVenueRepairPlan = v.object({
  id: v.id("events"),
  expectedUpdatedAt: v.number(),
  expectedStatus: v.union(v.literal("pending"), v.literal("approved")),
  venueId: v.id("venues"),
  expectedVenueUpdatedAt: v.number(),
  sourceAccountId: v.union(v.id("instagramSources"), v.null()),
  expectedSourceAccountUpdatedAt: v.union(v.number(), v.null()),
  sourcePostId: v.id("scrapedPosts"),
  expectedSourcePostUpdatedAt: v.number(),
  sourceRevision: v.number(),
  sourceFingerprint: v.string(),
  sourceLinkId: v.id("instagramEventSources"),
  expectedSourceLinkUpdatedAt: v.number(),
  receiptId: v.id("instagramSourceOccurrenceReceipts"),
  expectedReceiptUpdatedAt: v.number(),
  repeatedSourceVersions: v.optional(v.string()),
});

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function parseObject(value: string | undefined) {
  try { return object(JSON.parse(value ?? "null")); }
  catch { return null; }
}

function text(value: unknown): string {
  return typeof value === "string" ? value.normalize("NFKC").trim() : "";
}

const workshopDates = [
  "2027-01-21", "2027-01-28", "2027-02-04", "2027-02-11", "2027-02-18",
  "2027-03-04", "2027-03-11", "2027-03-18", "2027-03-25",
];
const workshopVenue = "Društveni centar Krov";
const screeningTitle = "Final Screening of the Antifilm Workshop";
const nisNoviSad = "Poslovni centar NIS – Novi Sad";

// Two reviewed announcements. Neither the publisher nor an unqualified
// corporate name is a reusable alias for the physical venue.
export function reviewedProgrammeVenue(
  event: Doc<"events">,
  post: Doc<"scrapedPosts">,
  fields: Record<string, unknown>,
  raw: Record<string, unknown>,
): string | null {
  if (!canRecheck(event) || event.instagramPostId !== post.postId || post.username !== post.handle ||
      fields.sourceGroundingInstagramHandle !== post.handle || event.sourceCaption !== post.caption ||
      !post.caption || programmeWithdrawnOrMoved(post.caption) || !event.rawExtractionJson ||
      event.rawExtractionJson !== post.analysisResultJson || text(raw.venue) || text(raw.city) ||
      text(object(object(raw.shared_schedule_context)?.venue)?.value) ||
      !Array.isArray(raw.source_conflicts) || raw.source_conflicts.length ||
      event.dateEvidenceResolvedDate !== event.date || event.dateEvidenceIsRelative !== false ||
      !Array.isArray(raw.schedule_entries)) return null;
  const rows = raw.schedule_entries.map(object);
  const matches = rows.filter(row => row?.source_text === fields.rowSourceText);
  const row = matches[0], date = object(row?.date_evidence);
  if (!row || matches.length !== 1 || date?.resolved_date !== event.date ||
      date.source !== event.dateEvidenceSource || date.exact_text !== event.dateEvidenceText ||
      date.is_relative !== false || toSearchableText(text(row.title)) !== toSearchableText(event.title)) return null;
  if (post.postId === "4057677287444317107" && post.handle === "vecernjascena.radovic" &&
      event.date === "2027-01-27" && event.title === "Sjaj zvezda na plafonu" && date.source === "caption" &&
      !post.locationName && !fields.locationName && event.venue === "Poslovni centar NIS" &&
      row.venue === event.venue && fields.rawVenue === event.venue &&
      post.caption.includes("Ovog meseca vidimo se i u Novom Sadu!\n👉🏻 " + text(row.source_text)) &&
      text(row.source_text).endsWith("\n" + event.venue)) return nisNoviSad;
  if (post.postId !== "4062191849870771632" || post.handle !== "viz.antrop" ||
      fields.sourceAccountRole !== "promoter" || event.venue || fields.rawVenue || row.venue !== "" ||
      !post.caption.startsWith("ANTIFILM-") || fields.locationName !== post.locationName ||
      toSearchableText(post.locationName ?? "") !== toSearchableText(workshopVenue) ||
      rows.length !== workshopDates.length || rows.at(-1)?.title !== screeningTitle ||
      !rows.every((entry, index) => {
        const evidence = object(entry?.date_evidence);
        return evidence?.resolved_date === workshopDates[index] && evidence?.source === "poster" &&
          evidence.is_relative === false && text(entry?.source_text).startsWith(`Session ${index + 1}, ${text(evidence.exact_text)} | `) &&
          (index === rows.length - 1 ? toSearchableText(text(entry?.venue)) === toSearchableText(workshopVenue) :
            entry?.venue === "");
      })) return null;
  return workshopVenue;
}

async function assertWorkshopScreening(ctx: QueryCtx | MutationCtx, event: Doc<"events">, venueId: Id<"venues">) {
  const siblings = await ctx.db.query("events").withIndex("by_instagramPostId",
    q => q.eq("instagramPostId", event.instagramPostId)).take(workshopDates.length + 1);
  const screening = siblings.find(row => row.date === workshopDates.at(-1));
  if (siblings.length !== workshopDates.length || new Set(siblings.map(row => row.date)).size !== workshopDates.length ||
      siblings.some(row => !workshopDates.includes(row.date) || row.rawExtractionJson !== event.rawExtractionJson ||
        row.sourceCaption !== event.sourceCaption || row.sourceConflictFields?.length ||
        parseObject(row.normalizedFieldsJson)?.sourceGroundingInstagramHandle !== "viz.antrop" ||
        (row.venueId && row.venueId !== venueId) ||
        (row.venue && toSearchableText(row.venue) !== toSearchableText(workshopVenue))) ||
      !screening || screening.status !== "approved" || screening.publicationState !== "publishable" ||
      screening.title !== screeningTitle || screening.venueId !== venueId ||
      !await isCanonicallyGroundedApprovedEvent(ctx, screening)) {
    throw new ConvexError("The workshop's verified screening and location are required.");
  }
}

export function readUpcomingVenueRepairClaims(
  fields: Record<string, unknown>,
  raw: Record<string, unknown>,
): string[] | null {
  if (raw.extraction_contract_version !== "event_evidence_v2" || raw.is_event !== true ||
      !Array.isArray(raw.source_conflicts) ||
      raw.source_conflicts.some((value) => object(value)?.field === "venue") ||
      !Array.isArray(raw.schedule_entries) || raw.schedule_entries.length > 64) return null;

  const entries = raw.schedule_entries.map(object);
  const sourceLine = text(fields.rowSourceText) || text(fields.splitSourceLine);
  const matches = sourceLine
    ? entries.filter((row) => text(row?.source_text) === sourceLine)
    : [];
  const selectedVenues = matches.map((row) => text(row?.venue));
  if (entries.length > 0 && (matches.length === 0 ||
      (matches.length > 1 && selectedVenues.some((venue) => !venue)))) return null;

  const shared = object(object(raw.shared_schedule_context)?.venue);
  const sharedVenue = shared?.applies_to_all === true ? text(shared.value) : "";
  const rawVenue = entries.length === 0 || (!selectedVenues.some(Boolean) && !sharedVenue) ? text(raw.venue) : "";
  return [...new Set([...selectedVenues, sharedVenue, rawVenue].filter(Boolean))];
}

async function assertNoApprovedAliasConflict(ctx: QueryCtx | MutationCtx, nextEvent: Doc<"events">, sharedPremises: boolean) {
  if (nextEvent.status !== "approved") return;
  const rows = await ctx.db.query("events")
    .withIndex("by_status_date", (q) => q.eq("status", "approved").eq("date", nextEvent.date))
    .take(501);
  if (rows.length > 500) throw new ConvexError("Approved date cohort exceeds the safe venue review bound.");
  if (sharedPremises && rows.some(row => row._id !== nextEvent._id && (
    row.venueId === nextEvent.venueId ||
    text(parseObject(row.normalizedFieldsJson)?.sourceGroundingInstagramHandle) === nextEvent.venueInstagramHandle
  ))) {
    throw new ConvexError("Another programme for this owner or room requires separate session evidence.");
  }
  const unbound = rows.filter((row) => row._id !== nextEvent._id && row.reviewedDuplicateOf !== nextEvent._id && !row.venueId && row.venue.trim());
  const claims = [...new Set(unbound.map((row) => row.venue.trim()))];
  if (claims.length > 64) throw new ConvexError("Unbound venue names exceed the safe venue review bound.");
  if (claims.length === 0) return;
  const resolutions = await resolveVenueClaimsForWrite(ctx, claims);
  for (const row of unbound) {
    const resolved = resolutions.get(row.venue.trim());
    if (resolved?.resolution.status !== "resolved" || resolved.venueFields.venueId !== nextEvent.venueId) continue;
    const relation = classifyApprovalCandidates(nextEvent, { ...row, ...resolved.venueFields, venue: nextEvent.venue });
    if (relation === "proven_duplicate" || relation === "ambiguous") {
      throw new ConvexError("Another approved record at an exact alias may represent the same occurrence.");
    }
  }
}

function matchingRepeatedAnnouncement(event: Doc<"events">, post: Doc<"scrapedPosts">, handle: string) {
  if (!event.sourceCaption || post.caption !== event.sourceCaption || post.handle !== handle || post.username !== handle ||
      !event.venue || event.timeStatus !== "confirmed" || !event.time || event.time === "TBD" ||
      programmeWithdrawnOrMoved(post.caption) || post.analysisRevision !== (post.sourceRevision ?? 1) ||
      post.analysisContractVersion !== "event_evidence_v2" || post.analysisIsEvent !== true ||
      !isSupportedExtractionModel(post.analysisModel)) return false;
  const raw = parseObject(post.analysisResultJson);
  if (raw?.extraction_contract_version !== "event_evidence_v2" || raw.is_event !== true ||
      !Array.isArray(raw.source_conflicts) || raw.source_conflicts.length ||
      !Array.isArray(raw.schedule_entries) || raw.schedule_entries.length !== 1 ||
      (text(raw.venue) && text(raw.venue) !== event.venue)) return false;
  const row = object(raw.schedule_entries[0]), date = object(row?.date_evidence), time = object(row?.time_evidence);
  const claims = readUpcomingVenueRepairClaims({ rowSourceText: row?.source_text }, raw);
  const venue = toSearchableText(event.venue);
  return Boolean(venue) && (" " + toSearchableText(post.caption) + " ").includes(" " + venue + " ") &&
    claims?.length === 1 && claims[0] === event.venue && row?.venue === event.venue && row.time === event.time &&
    date?.source === "caption" && date.resolved_date === event.date && date.is_relative === false &&
    time?.source === "caption" && time.status === "start_time_stated" &&
    [date.exact_text, time.exact_text].every(quote => Boolean(text(quote)) && event.sourceCaption!.includes(text(quote)));
}

export async function repeatedSourceVersions(ctx: QueryCtx | MutationCtx, event: Doc<"events">,
  topology: EventOccurrenceTopology, handle: string) {
  const count = topology.links.length;
  if (count === 1 && topology.receipts.length === 1) return undefined;
  if (!canRecheck(event) || count < 2 || count > 4 || topology.receipts.length !== count ||
      topology.currentOccurrences.length !== count ||
      new Set(topology.currentOccurrences.map(row => row.sourceDocumentId)).size !== count) {
    throw new ConvexError("Expected separate current sources of one approved announcement.");
  }
  const versions = await Promise.all(topology.currentOccurrences.map(async occurrence => {
    const link = topology.links.find(item => item.sourceIdentity === occurrence.sourceIdentity);
    const receipt = topology.receipts.find(item => item.sourceIdentity === occurrence.sourceIdentity);
    const expected = receipt?.expectedOccurrences?.[0];
    const facts = parseStructuredFactsJson(occurrence.factsJson);
    const post = await ctx.db.get(occurrence.sourceDocumentId);
    if (!link || !receipt || !post || !matchingRepeatedAnnouncement(event, post, handle) ||
        // After coalescing, the legacy display URL can point at the primary.
        // The immutable source URL, identity and fingerprint must still bind this post.
        (link.instagramPostId !== post.postId && !(link.instagramPostId === event.instagramPostId &&
          link.instagramPostUrl === event.instagramPostUrl && post.canonicalSourceUrl &&
          link.canonicalSourceUrl === post.canonicalSourceUrl && occurrence.canonicalSourceUrl === post.canonicalSourceUrl)) ||
        link.sourceOccurrenceKey !== occurrence.sourceOccurrenceKey ||
        receipt.expectedKeys.length !== 1 || receipt.expectedOccurrences?.length !== 1 ||
        receipt.satisfiedOccurrences.length !== 1 || receipt.deferredChildCount || receipt.deferredChildKeys.length ||
        expected?.venue !== event.venue || expected.date !== event.date || expected.time !== event.time ||
        occurrence.venueId || occurrence.venueResolutionStatus !== "unresolved" ||
        facts?.venueClaim !== event.venue || facts.localDate !== event.date ||
        facts.timeRelation !== "exact" || facts.startTime !== event.time ||
        occurrence.sourceRevision !== (post.sourceRevision ?? 1) ||
        occurrence.sourceFingerprint !== buildInstagramSourceOccurrenceFingerprint(post) ||
        occurrence.sourceIdentity !== adaptInstagramScrapedPostToSourceDocument(post).sourceIdentity) {
      throw new ConvexError("Repeated announcements need identical current source, venue, date and time evidence.");
    }
    return [post._id, post.updatedAt, occurrence.sourceRevision, occurrence.sourceFingerprint, occurrence._id,
      occurrence.updatedAt, link._id, link.updatedAt, receipt._id, receipt.updatedAt];
  }));
  return JSON.stringify(versions.sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
}

export async function prepareUpcomingVenueRepair(
  ctx: QueryCtx | MutationCtx,
  args: { id: Id<"events">; expectedUpdatedAt: number },
) {
  const event = await ctx.db.get(args.id);
  if (!event || !Number.isSafeInteger(args.expectedUpdatedAt) || event.updatedAt !== args.expectedUpdatedAt) {
    throw new ConvexError("The event version changed or no longer exists.");
  }
  if ((event.status !== "pending" && event.status !== "approved") ||
      event.date < getBelgradeDayKey() || event.venueId ||
      (event.status === "pending" && (event.reviewedAt !== undefined || event.reviewedBy !== undefined)) ||
      (event.sourceConflictFields?.length ?? 0) > 0 ||
      !hasHumanReviewableStructuredSourceAttestation(event.normalizedFieldsJson, event)) {
    throw new ConvexError("Venue repair requires an unbound upcoming event with current structured evidence.");
  }
  const fields = parseObject(event.normalizedFieldsJson);
  const raw = parseObject(event.rawExtractionJson);
  const sourceClaims = fields && raw ? readUpcomingVenueRepairClaims(fields, raw) : null;
  const sourceHandle = normalizeHandle(text(fields?.sourceGroundingInstagramHandle));
  if (!fields || !raw || !sourceClaims || !sourceHandle) throw new ConvexError("The saved occurrence has no exact venue evidence.");

  const proof = await diagnoseCompleteAutomaticUniqueSourceProof(ctx, event);
  if (!proof.complete || !proof.sourcePostId || proof.sourceRevision === null) {
    throw new ConvexError(`Current occurrence proof is incomplete (${proof.reason}).`);
  }
  const topology = await sourceOccurrenceProvenanceRepository.loadAndAssertEventOccurrenceTopology(ctx, event._id);
  const versions = await repeatedSourceVersions(ctx, event, topology, sourceHandle);
  const link = topology.links.find(item => item.sourceOccurrenceKey === event.sourceOccurrenceKey &&
    item.sourceFingerprint === fields.sourceOccurrenceSourceFingerprint);
  const receipt = topology.receipts.find(item => item.sourceIdentity === link?.sourceIdentity);
  const sourcePost = await ctx.db.get(proof.sourcePostId);
  if (!link || !receipt || !sourcePost) {
    throw new ConvexError("Venue repair needs one exact saved source and receipt.");
  }
  if (rowHasMultipleProgrammeRooms(sourcePost.caption ?? "", text(fields.rowSourceText) || text(fields.splitSourceLine))) {
    throw new ConvexError("The saved programme assigns this occurrence to multiple physical rooms.");
  }

  const accountRows = await ctx.db.query("instagramSources")
    .withIndex("by_handle", (q) => q.eq("handle", sourceHandle)).take(2);
  if (accountRows.length > 1) throw new ConvexError("The posting account identity is ambiguous.");
  const sourceAccount = accountRows[0];
  const accountClaim = `@${sourceHandle}`;
  const reviewedVenue = reviewedProgrammeVenue(event, sourcePost, fields, raw);
  const claims = reviewedVenue ? [reviewedVenue] : sourceClaims;
  const savedClaims = reviewedVenue ? claims :
    [...new Set([...claims, text(event.venue), ...(!claims.length ? [text(fields.rawVenue)] : [])].filter(Boolean))];
  const resolutions = await resolveVenueClaimsForWrite(ctx, [...savedClaims, accountClaim]);
  const explicit = savedClaims.map((claim) => resolutions.get(claim));
  const accountResolution = resolutions.get(accountClaim);
  if (savedClaims.length === 1 && claims.length === 1 && explicit[0]?.resolution.status === "unresolved" &&
      !explicit[0].excludedVenueClaim && !explicit[0].resolution.candidates.length &&
      event.sourceCaption === sourcePost.caption && event.instagramPostId === sourcePost.postId &&
      event.dateEvidenceResolvedDate === event.date && event.dateEvidenceIsRelative === false &&
      canRecheck(event) && Array.isArray(raw?.schedule_entries) && raw.schedule_entries.length <= 1) {
    const evidence = reorderedClubClaim(savedClaims[0], sourcePost.caption ?? "");
    if (evidence) {
      const names = await resolveVenueClaimsForWrite(ctx, [evidence.alias, "@" + evidence.handle]);
      const alias = names.get(evidence.alias), located = names.get("@" + evidence.handle);
      if (alias?.resolution.status === "resolved" && located?.resolution.status === "resolved" &&
          alias.venueFields.venueId === located.venueFields.venueId &&
          normalizeHandle(alias.venueFields.venueInstagramHandle ?? "") === evidence.handle) explicit[0] = alias;
    }
  }
  const mappedVenueAccount = fields.sourceAccountRole === "venue" &&
    sourceAccount?.active && sourceAccount.role === "venue" && sourceAccount.venueId &&
    accountResolution?.venueFields.venueId === sourceAccount.venueId &&
    normalizeHandle(accountResolution.venueFields.venueInstagramHandle ?? "") === sourceHandle;
  const ownerPremises = mappedVenueAccount && canRecheck(event) &&
    event.dateEvidenceResolvedDate === event.date && event.dateEvidenceIsRelative === false &&
    claims.length > 0 && explicit.every(item =>
      item?.resolution.status === "unresolved" && !item.excludedVenueClaim && item.resolution.candidates.length === 0) &&
    sourcePost.handle === sourceHandle && sourcePost.username === sourceHandle &&
    event.sourceCaption === sourcePost.caption && event.instagramPostId === sourcePost.postId &&
    text(fields.canonicalVenueLocation) === accountResolution.venueFields.venueLocation &&
    ownerConfirmsPremises(sourceHandle, savedClaims, accountResolution.canonicalVenueName ?? "",
      text(fields.canonicalVenueLocation), sourcePost.caption ?? "");
  const resolved = ownerPremises ? accountResolution : explicit[0] ?? (mappedVenueAccount ? accountResolution : undefined);
  const venueId = resolved?.venueFields.venueId;
  if (!resolved || resolved.resolution.status !== "resolved" || !venueId ||
      (!claims.length && (!mappedVenueAccount || sourceAccount.venueId !== venueId)) ||
      (!ownerPremises && explicit.some((candidate) => candidate?.resolution.status !== "resolved" || candidate.venueFields.venueId !== venueId))) {
    throw new ConvexError("The source venue or alias does not resolve to one exact venue.");
  }
  const venue = await ctx.db.get(venueId);
  const venueHandle = normalizeHandle(venue?.instagramHandle ?? "");
  if (!venue || (!venueHandle && !claims.length) || !isVenuePublic(venue) ||
      resolved.canonicalVenueName !== venue.name ||
      (event.venueInstagramHandle && normalizeHandle(event.venueInstagramHandle) !== venueHandle)) {
    throw new ConvexError("The source venue is unavailable or contradicts an existing handle.");
  }

  if (reviewedVenue === workshopVenue) {
    if (venueHandle !== "dc.krov") throw new ConvexError("Expected the reviewed physical workshop venue.");
    await assertWorkshopScreening(ctx, event, venueId);
  }
  if (reviewedVenue === nisNoviSad && venue.location !== "Narodnog fronta 12, Novi Sad") {
    throw new ConvexError("Expected the Novi Sad office from the announcement.");
  }
  const nextEvent: Doc<"events"> = {
    ...event,
    ...resolved.venueFields,
    venue: venue.name,
    normalizedFieldsJson: JSON.stringify({ ...fields, normalizedVenue: venue.name }),
  };
  try {
    await assertPersistedServiceSourcePolicy(ctx, nextEvent, { allowHumanReviewedStructured: true });
  } catch (error) {
    throw new ConvexError(error instanceof Error ? error.message : "Saved source proof failed.");
  }
  await assertNoApprovedAliasConflict(ctx, nextEvent, Boolean(ownerPremises));
  if (event.status === "approved") {
    try {
      await assertApprovalCandidatePolicy(ctx, nextEvent, [event._id]);
    } catch (error) {
      if (error instanceof DomainError) throw new ConvexError(error.code);
      throw error;
    }
  }
  const plan = {
    id: event._id,
    expectedUpdatedAt: event.updatedAt,
    expectedStatus: event.status,
    venueId,
    expectedVenueUpdatedAt: venue.updatedAt,
    sourceAccountId: sourceAccount?._id ?? null,
    expectedSourceAccountUpdatedAt: sourceAccount?.updatedAt ?? null,
    sourcePostId: sourcePost._id,
    expectedSourcePostUpdatedAt: sourcePost.updatedAt,
    sourceRevision: proof.sourceRevision,
    sourceFingerprint: link.sourceFingerprint,
    sourceLinkId: link._id,
    expectedSourceLinkUpdatedAt: link.updatedAt,
    receiptId: receipt._id,
    expectedReceiptUpdatedAt: receipt.updatedAt,
    ...(versions ? { repeatedSourceVersions: versions } : {}),
  } as const;
  return { event, nextEvent, plan, venuePatch: resolved.venueFields, venueHandle };
}

export async function persistUpcomingVenueRepair(
  ctx: MutationCtx,
  prepared: Awaited<ReturnType<typeof prepareUpcomingVenueRepair>>,
  actor: string,
) {
  const { event, nextEvent, venuePatch, plan } = prepared;
  const { affectedRepresentativeIds, topologyMutated } =
    await rebindCanonicalVenueProvenance(ctx, event, nextEvent);
  await ctx.db.patch(event._id, {
    ...venuePatch,
    venue: nextEvent.venue,
    normalizedFieldsJson: nextEvent.normalizedFieldsJson,
    ...buildEventOccurrenceIndexPatch(nextEvent),
    updatedAt: nextEventUpdatedAt(event.updatedAt),
  });
  await refreshCanonicalEventDerivedStates(ctx, affectedRepresentativeIds);
  let repaired = await ctx.db.get(event._id);
  if (event.status === "approved" && repaired?.publicationReason === "derived_state_refresh_deferred") {
    await refreshEventPublicationStates(ctx, [event._id]);
    repaired = await ctx.db.get(event._id);
  }
  if (topologyMutated) await markSourceOccurrenceTopologyMutation(ctx, { verified: true });
  if (!repaired || (event.status === "approved" &&
      (repaired.publicationState !== "publishable" || !(await isCanonicallyGroundedApprovedEvent(ctx, repaired))))) {
    throw new ConvexError(`Repaired approved event does not pass current publication proof (${repaired?.publicationReason ?? "missing"}).`);
  }
  await writeEventAuditLog(ctx, event._id, "upcoming_source_venue_repaired", {
    actor,
    patch: { previousVenue: event.venue, venue: repaired.venue, venueId: plan.venueId, sourcePostId: plan.sourcePostId },
  });
  return repaired;
}
