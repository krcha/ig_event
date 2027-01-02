import { programmeBookmark } from "../eventDomain/programmeSources";
import { v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "../_generated/server";
import { isVenuePublic } from "../../lib/venues/venue-lifecycle";
import { venueRequiresPhysicalDetails } from "../../lib/taxonomy/venue-types";
import { getBelgradeDayKey } from "../../lib/pipeline/belgrade-day-key";
import { toSearchableText as fold } from "../../lib/domain/venues/normalization";
import { buildInstagramSourceOccurrenceFingerprint } from "../../lib/domain/occurrences/source-fingerprint";
import { readEventEvidenceRecord as read } from "../../lib/events/confirmed-event-schema-facts";
import { nextEventUpdatedAt } from "../../lib/events/event-update-precondition";
import { programmeNotice, retrospectiveOnly } from "../../lib/events/programme-notice";
import { programmeReference, doubleSession, untimedListing } from "../../lib/events/programme-context";
import { tourRows } from "../../lib/events/tour-rows";
import { addressCity, resolveEventCity } from "../../lib/events/venue-city";
import { beforeModerationStatusChange } from "../../lib/domain/publication/policy";
import { resolveVenueForWrite } from "../venueResolver";
import { isEventPubliclyVisible, refreshEventPublicationStates } from "../publicationPolicy";
import { reassignSavedEventReferences, writeEventAuditLog } from "../eventDomain/persistence";
import { rebindCanonicalVenueProvenance } from "../eventDomain/moderationVenue";
import { assertPersistedServiceSourcePolicy } from "../eventDomain/sourceApproval";
import { markSourceOccurrenceTopologyMutation } from "./sourceOccurrenceTopologyEpoch";
import { isSupportedExtractionModel } from "./extractionModel";
import { buildEventOccurrenceIndexPatch } from "../sourceOccurrences";
import { sourceOccurrenceProvenanceRepository } from "../repositories/sourceOccurrenceProvenance";
import { evaluateAutomaticUniqueApproval } from "./automaticUniqueApprovalPreflight";
import { persistAutomaticUniqueApproval } from "./automaticUniqueApproval";

type Row = Doc<"events">;
type Post = Doc<"scrapedPosts">;
type Exact = { id: Id<"events">; expectedUpdatedAt: number };
const actor = "service:programme-rows-v1";
const args = { id: v.id("events"), expectedUpdatedAt: v.number() };
const returns = v.object({ reason: v.string(), target: v.optional(v.id("events")), place: v.optional(v.string()) });
const exact = (a: string, b: string) => !!a && fold(a) === fold(b);

async function verifiedSource(ctx: QueryCtx, row: Row, referenceOnly = false) {
  const fields = read(row.normalizedFieldsJson);
  if (!row.sourceOccurrenceKey || !row.instagramPostId || !row.sourceCaption || !row.canonicalSourceUrl ||
      row.reviewedBy || row.reviewedAt || row.reviewedDuplicateOf || row.reviewedSourceUpdate || row.programmeStart ||
      row.moderationNote || row.promotionTier || row.humanReviewedLegacySourcePolicyVersion || row.humanReviewedStructuredSourcePolicyVersion ||
      fields.extractionIsEvent !== true || fields.extractionNonEventReason || fields.sourceOccurrencePlanUnverified ||
      fields.normalizedDate !== row.date || fields.title !== row.title || !fields.rowSourceText ||
      row.dateEvidenceResolvedDate !== row.date || row.dateEvidenceIsRelative || row.sourceConflictFields?.length ||
      retrospectiveOnly(row.sourceCaption) || programmeNotice(row.sourceCaption)) return;
  const items = await ctx.db.query("sourceOccurrences").withIndex("by_canonical_event", q =>
    q.eq("canonicalEventId", row._id)).take(4);
  if (!items.length || items.length > 3) return;
  const matches = items.filter(item => item.canonicalSourceUrl === row.canonicalSourceUrl &&
    item.sourceOccurrenceKey === fields.sourceOccurrenceKey && item.occurrenceDateKey === row.date &&
    item.state === "satisfied" && item.sourceFingerprint === fields.sourceOccurrenceSourceFingerprint);
  if (matches.length !== 1) return;
  const occurrence = matches[0];
  const post = await ctx.db.get(occurrence.sourceDocumentId);
  if (!post || post.processingLeaseOwner || !post.analysisIsEvent || !isSupportedExtractionModel(post.analysisModel) ||
      post.handle !== fields.sourceGroundingInstagramHandle || post.postId !== row.instagramPostId ||
      post.postedAt !== row.sourcePostedAt || post.caption !== row.sourceCaption || (!referenceOnly && post.analysisResultJson !== row.rawExtractionJson) ||
      post.canonicalSourceUrl !== row.canonicalSourceUrl || post.analysisContractVersion !== "event_evidence_v2" ||
      post.analysisRevision !== (post.sourceRevision ?? 1)) return;
  const archived = referenceOnly && post.analysisResultJson !== row.rawExtractionJson &&
    occurrence.sourceRevision < post.analysisRevision && row.eventType === "arts & culture" &&
    row.timeStatus === "unknown" && row.dateEvidenceSource === "caption" && row.venueId &&
    occurrence.venueId === row.venueId && items.length >= 2;
  if (!archived && ((post.sourceRevision ?? 1) !== occurrence.sourceRevision ||
      buildInstagramSourceOccurrenceFingerprint(post) !== occurrence.sourceFingerprint)) return;
  const receipt = await ctx.db.query("instagramSourceOccurrenceReceipts").withIndex("by_sourceIdentity",
    q => q.eq("sourceIdentity", occurrence.sourceIdentity)).unique();
  if (!receipt || receipt.sourceFingerprint !== occurrence.sourceFingerprint ||
      !receipt.satisfiedOccurrences.some(s => s.key === occurrence.sourceOccurrenceKey && s.eventId === row._id)) return;
  return post;
}

function cityKey(s: string) {
  return addressCity(s) ?? (s ? fold(s).replace(/\s/g, "") : "");
}

async function bind(ctx: QueryCtx, event: Row, source: Post) {
  const fields = read(event.normalizedFieldsJson);
  const raw = read(event.rawExtractionJson);
  const entries = raw.schedule_entries;
  if (!Array.isArray(entries) || !entries.length || entries.length > 64 || fields.sourceOccurrenceAmbiguousProvenance ||
      raw.is_event !== true || raw.non_event_reason || fields.dateEvidenceVerified !== true) return;
  const rows = entries.filter(r => r?.date_evidence?.resolved_date === event.date && r.source_text === fields.rowSourceText);
  const labelledRange = entries.length === 1 && entries[0].date_evidence?.resolved_date?.startsWith(event.date + "/") &&
    entries[0].source_text === fields.rowSourceText;
  if (!rows.length && labelledRange) rows.push(entries[0]);
  if (rows.length !== 1) return;
  const row = rows[0];
  const stops = tourRows(source.caption);
  const stop = stops.find(item => item.date === event.date && item.artist === event.title &&
    row.title === item.artist && row.source_text.includes(item.evidence) && source.caption?.includes(row.source_text) &&
    item.dateEvidence === row.date_evidence.exact_text && row.date_evidence.source === "caption");
  if (stops.length && !stop) return;
  const title = typeof row.title === "string" ? row.title : "";
  const venue = typeof row.venue === "string" ? row.venue.trim() : "";
  const city = typeof raw.city === "string" ? raw.city : "";
  const geography = Array.isArray(fields.moderationPendingReasons) && fields.moderationPendingReasons.includes("non_event_outside_calendar_area");
  const material = [...Array.isArray(fields.moderationPendingReasons) ? fields.moderationPendingReasons : [],
    ...Array.isArray(fields.moderationSignals) ? fields.moderationSignals : []].some(s =>
      typeof s === "string" && s.startsWith("non_event") && s !== "non_event_outside_calendar_area");
  if (material || !venue && !stop || !title || !exact(title, event.title) || !row.date_evidence?.exact_text ||
      row.date_evidence.is_relative !== false || row.date_evidence.exact_text !== event.dateEvidenceText ||
      row.source_conflicts?.length || !stop && (fields.venueEvidenceVerified !== true && !geography ||
      !fold(String(source.caption)).includes(fold(venue)) && !fold(row.source_text).includes(fold(venue)) && !geography)) return;
  if (event.venueId && !geography && event.venue === fields.normalizedVenue) return;
  const query = stop ? "@" + stop.venueHandle : geography && city && !fold(venue).includes(fold(city)) &&
    /^(?:sportska hala|srednjoskolski centar)$/.test(fold(venue)) ? venue + " " + city : venue;
  const resolution = await resolveVenueForWrite(ctx, query);
  const { venueFields, canonicalVenueName: name } = resolution;
  const place = venueFields.venueId && await ctx.db.get(venueFields.venueId);
  if (!place || !place.location || !isVenuePublic(place) || !venueRequiresPhysicalDetails(place.category) ||
      resolution.resolution.status !== "resolved" || resolution.excludedVenueClaim || !name ||
      event.venueId && event.venueId !== place._id || event.venueInstagramHandle && event.venueInstagramHandle !== place.instagramHandle ||
      ![name, ...(place.aliases ?? [])].some(v => exact(v, venue) || exact(v, query)) ||
      (stop ? stop.venueHandle !== place.instagramHandle || stop.cityKey !== resolveEventCity(venueFields)
        : city && !place.location.split(",").some(part => cityKey(part.trim()) === cityKey(city)))) return;
  if (geography && (!city || ![source.caption, row.source_text, ...(row.poster_evidence ?? []).map((p: {text: string}) => p.text)]
      .some(t => typeof t === "string" && fold(t).includes(fold(city))))) return;
  const removeGeography = (a: unknown) => Array.isArray(a) ? a.filter(s => s !== "non_event_outside_calendar_area") : a;
  const normalizedFieldsJson = JSON.stringify({ ...fields, normalizedVenue: name,
    ...(stop ? { tourStop: stop, canonicalVenueEvidenceHandle: stop.venueHandle, venueSource: "evidence_handle" } : {}),
    ...(geography ? { moderationPendingReasons: removeGeography(fields.moderationPendingReasons),
      moderationSignals: removeGeography(fields.moderationSignals), verifiedCalendarCity: city } : {}) });
  const next = { ...event, ...venueFields, venue: name, normalizedFieldsJson };
  if (event.venue === name && event.venueId === place._id && next.normalizedFieldsJson === event.normalizedFieldsJson) return;
  try {
    await assertPersistedServiceSourcePolicy(ctx, next, { allowHumanReviewedStructured: true });
    await sourceOccurrenceProvenanceRepository.loadAndAssertEventOccurrenceTopology(ctx, event._id);
  } catch { return; }
  return { patch: { ...venueFields, venue: name, normalizedFieldsJson }, next };
}

async function poster(ctx: QueryCtx, event: Row, post: Post) {
  if (event.imageStorageId === post.imageStorageId || !event.imageStorageId) return;
  const fields = read(event.normalizedFieldsJson);
  if (fields.sourceOccurrenceKey === event.sourceOccurrenceKey || !event.venueId) return;
  const slide = post.analysisCarouselImages?.find(entry => entry.slideIndex === fields.carouselDisplaySlideIndex);
  const media = slide ?? (await ctx.db.query("mediaAssets").withIndex("by_sourceKey", q =>
    q.eq("sourceKey", "instagram-post:" + post.postId)).take(2)).find(a => a.storageId === post.imageStorageId);
  if (!media?.storageId || !media.url || media.storageId === event.imageStorageId) return;
  const next = { ...event, imageUrl: media.url, imageStorageId: media.storageId };
  try { await assertPersistedServiceSourcePolicy(ctx, next, { allowHumanReviewedStructured: true }); }
  catch { return; }
  return { imageStorageId: media.storageId, imageUrl: media.url };
}

async function plan(ctx: QueryCtx, input: Exact) {
  const event = await ctx.db.get(input.id);
  if (!event || event.status !== "pending" || event.updatedAt !== input.expectedUpdatedAt || event.date < getBelgradeDayKey()) return;
  const post = await verifiedSource(ctx, event, true);
  if (!post) return;
  // Old projections can retain a previous extraction of the identical caption.
  // Such a reference can only be attached to a fully verified performance.
  const current = post.analysisResultJson === event.rawExtractionJson;
  if (!current) {
    const rows = read(post.analysisResultJson).schedule_entries;
    if (!event.venueId || !Array.isArray(rows) || rows.length !== 1 || rows[0]?.title !== event.title ||
        rows[0].date_evidence?.resolved_date !== event.date || rows[0].time || rows[0].source_conflicts?.length ||
        !fold(post.caption ?? "").includes(fold(event.venue)) || !fold(post.caption ?? "").includes(fold(event.title))) return;
  }
  const binding = current ? await bind(ctx, event, post) : undefined;
  if (binding) return { event, post, reason: "verified_venue", binding };
  const image = current ? await poster(ctx, event, post) : undefined;
  if (image) return { event, post, reason: "verified_poster", image };
  const cohort = event.venueId ? await ctx.db.query("events").withIndex("by_venueId_status_date", q =>
    q.eq("venueId", event.venueId!).eq("status", "approved").eq("date", event.date)).take(25)
    : await ctx.db.query("events").withIndex("by_status_date", q => q.eq("status", "approved").eq("date", event.date)).take(161);
  if (cohort.length >= (event.venueId ? 25 : 161)) return;
  const matches = cohort.flatMap(other => {
    if (other.reviewedDuplicateOf || other.publicationState === "hidden") return [];
    const reason = programmeReference(event, other);
    return reason && (current || reason === "named_performance") ? [{ other, reason }] : [];
  });
  if (matches.length === 1) {
    const { other, reason } = matches[0];
    if (reason !== "unlocated_repeat" && !await isEventPubliclyVisible(ctx, other)) return;
    return { event, post, reason, other };
  }
  if (current && event.venueId && !matches.length && cohort.length === 1 && untimedListing(event, cohort[0]) &&
      await isEventPubliclyVisible(ctx, cohort[0])) {
    const pending = await ctx.db.query("events").withIndex("by_venueId_status_date", q =>
      q.eq("venueId", event.venueId!).eq("status", "pending").eq("date", event.date)).take(3);
    const late = pending.find(x => doubleSession(event, x));
    if (pending.length === 2 && late && await verifiedSource(ctx, late)) {
      return { event, post, reason: "two_printed_sessions", prior: cohort[0], late };
    }
  }
}

async function represent(ctx: MutationCtx, copy: Row, main: Row, reason: string) {
  const updatedAt = nextEventUpdatedAt(copy.updatedAt);
  await ctx.db.patch(copy._id, { ...beforeModerationStatusChange(copy, "approved"), status: "approved", reviewedDuplicateOf: main._id, updatedAt });
  const bookmarks = await reassignSavedEventReferences(ctx, copy._id, main._id);
  await refreshEventPublicationStates(ctx, [copy._id]);
  if ((await ctx.db.get(copy._id))?.publicationState !== "hidden") throw Error("Duplicate visible");
  await writeEventAuditLog(ctx, copy._id, "programme_reference", { actor, patch: { reason, main: main._id, bookmarks, bookmark: programmeBookmark(copy, updatedAt, main) } });
}

async function publish(ctx: MutationCtx, event: Row) {
  const current = await ctx.db.get(event._id);
  if (!current || current.status !== "pending" || current.updatedAt !== event.updatedAt) throw Error("Changed session");
  const result = await evaluateAutomaticUniqueApproval(ctx, current);
  if (!result.approval) throw Error("Session blocked: " + result.diagnostic.holdReason);
  const saved = await persistAutomaticUniqueApproval(ctx, current, result.approval);
  if (saved.publicationState !== "publishable") throw Error("Session not verified");
  await finish(ctx, saved, "verified_session");
}

async function finish(ctx: MutationCtx, event: Row, reason: string) {
  const hold = await ctx.db.query("automaticApprovalHolds").withIndex("by_event", q => q.eq("eventId", event._id)).unique();
  if (hold && hold.status !== "resolved") await ctx.db.patch(hold._id,
    { status: "resolved", expectedUpdatedAt: event.updatedAt, lastRepairReason: reason, updatedAt: Date.now() });
}

function summary(p: Awaited<ReturnType<typeof plan>>) {
  return !p ? { reason: "no_verified_decision" } : { reason: p.reason,
    ...(p.other ? { target: p.other._id } : {}), ...(p.binding ? { place: p.binding.next.venue } : {}) };
}

export const preview = internalQuery({ args, returns, handler: async (ctx, input) => summary(await plan(ctx, input)) });
export const apply = internalMutation({
  args, returns,
  handler: async (ctx, input) => {
    const p = await plan(ctx, input);
    if (!p) return summary(p);
    const { event, post, reason, binding, image, other, prior, late } = p;
    if (binding || image) {
      if (binding) {
        const result = await rebindCanonicalVenueProvenance(ctx, event, binding.next);
        if (result.topologyMutated) await markSourceOccurrenceTopologyMutation(ctx, { verified: true });
      }
      const updatedAt = nextEventUpdatedAt(event.updatedAt);
      await ctx.db.patch(event._id, { ...image, ...binding?.patch,
        ...(binding && buildEventOccurrenceIndexPatch(binding.next)), updatedAt });
      await writeEventAuditLog(ctx, event._id, "programme_evidence_repaired", { actor, patch: {
        reason, previousVenue: event.venue, previousImage: event.imageStorageId, post: post._id, revision: post.sourceRevision ?? 1,
      } });
    } else if (other) {
      await represent(ctx, event, other, reason);
      await finish(ctx, (await ctx.db.get(event._id))!, reason);
    } else if (prior && late) {
      await represent(ctx, prior, event, reason);
      await publish(ctx, event);
      // Keep both approvals atomic with retirement of the untimed listing.
      await publish(ctx, late);
    }
    return summary(p);
  },
});

// A manual queue sweep uses exactly the same proof and final publication
// gates as ingestion, including same-day rows. Never override a review.
export const recheck = internalMutation({
  args, returns,
  handler: async (ctx, input) => {
    const event = await ctx.db.get(input.id);
    if (!event || event.updatedAt !== input.expectedUpdatedAt || event.status !== "pending" ||
        event.date < getBelgradeDayKey() || event.reviewedDuplicateOf || event.moderationNote)
      return { reason: "stale" };
    const result = await evaluateAutomaticUniqueApproval(ctx, event);
    if (!result.approval) return { reason: result.diagnostic.holdReason };
    if (!event.venueId) return { reason: "unverified_location" };
    const saved = await persistAutomaticUniqueApproval(ctx, event, result.approval);
    if (saved.publicationState !== "publishable") throw Error("Programme did not pass final publication checks");
    await finish(ctx, saved, "verified_programme");
    return { reason: "published", target: saved._id };
  },
});
