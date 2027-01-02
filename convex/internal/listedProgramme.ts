import { v } from "convex/values";
import { internalMutation, internalQuery, type QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { printedDayLists } from "../../lib/events/printed-day-lists";
import { programmeDates, programmeNotice, retrospectiveOnly } from "../../lib/events/programme-notice";
import { programmeFacts } from "../../lib/events/programme-review";
import { readEventEvidenceRecord as read } from "../../lib/events/confirmed-event-schema-facts";
import { isCrossPostCampaignLineageEvent } from "../../lib/events/cross-post-campaign-aggregate-attestation";
import { toSearchableText as fold } from "../../lib/domain/venues/normalization";
import { getBelgradeDayKey } from "../../lib/pipeline/belgrade-day-key";
import { programmeOrigin } from "../eventDomain/programmeSources";
import { writeEventAuditLog } from "../eventDomain/persistence";
import { loadReconciliationSourceDocument } from "../repositories/reconciliationSourceContext";
import { isEventPubliclyVisible, refreshEventPublicationStates } from "../publicationPolicy";
import { syncSourceOccurrencePlan } from "../sourceOccurrences";
import { loadVenueFields, readCanonicalEventPayload, readNormalizedOccurrence } from "./reconciliationOccurrenceContext";
import { createSourceOccurrenceCanonicalEvent } from "./reconciliationCanonicalEventWriter";
import {
  assertExistingSourceOccurrenceReceiptWithinBounds, assertSourceOccurrencePlanMatchesSourceDocument,
  assertSourceOccurrencePlanWithinBounds, recordSourceOccurrenceSatisfaction, sourceOccurrencePlan, type SourceOccurrencePlan,
} from "./sourceOccurrenceReceipts";
import { linkRestoredDay } from "./programmeSync";

const version = { id: v.id("events"), expectedUpdatedAt: v.number() };
const args = {
  ...version, expectedReceiptUpdatedAt: v.number(), revision: v.number(),
  replay: sourceOccurrencePlan, target: v.optional(v.object(version)),
};
type Request = {
  id: Id<"events">; expectedUpdatedAt: number; expectedReceiptUpdatedAt: number; revision: number;
  replay: SourceOccurrencePlan; target?: { id: Id<"events">; expectedUpdatedAt: number };
};

// Only a complete, literal list of the same performance can explain a
// missing day. A date range, a moved show without new dates, a different
// line-up or even one changed start cannot use the sibling's evidence.
export function matchesPrintedBill(anchor: Doc<"events">, replay: SourceOccurrencePlan) {
  const caption = anchor.sourceCaption;
  const facts = programmeFacts(anchor);
  const raw = read(anchor.rawExtractionJson);
  const rows = raw.schedule_entries;
  const days = replay.expectedOccurrences;
  if (!caption || !facts.owner || !anchor.venueId || !anchor.title || anchor.title.length < 5 ||
      !fold(caption).includes(fold(anchor.title)) || !Array.isArray(rows) || raw.is_event !== true ||
      days.length !== rows.length || rows.length < 2 || rows.length > 8 ||
      retrospectiveOnly(caption) || programmeNotice(caption) ||
      /\b(?:otkaz\w*|odloz\w*|novi datum|cancelled|postponed|replaced|umesto|zamena)\b/.test(fold(caption))) return false;
  const year = Number(anchor.date.slice(0, 4));
  const group = printedDayLists(caption).find(list => {
    if (list.year !== String(year)) return false;
    const printed = programmeDates(list.quote, year);
    return printed.size === days.length && days.every(x => printed.has(x.date));
  });
  if (!group || new Set(days.map(x => x.date)).size !== days.length || !days.some(x => x.date === anchor.date)) return false;
  const artists = JSON.stringify(anchor.artists);
  return days.every(item => {
    const row = rows.find(entry => entry?.date_evidence?.resolved_date === item.date);
    const proof = row?.date_evidence;
    return item.title === anchor.title && item.venue === anchor.venue && item.time === anchor.time &&
      JSON.stringify(item.artists) === artists && row?.title === item.title && row.venue === item.venue &&
      row.source_text === facts.row && row.time === (anchor.timeStatus === "confirmed" ? anchor.time : "") &&
      JSON.stringify(row.artists) === artists && proof?.is_relative === false &&
      typeof row.date === "string" && programmeDates(row.date, year).has(item.date) &&
      typeof proof.exact_text === "string" && programmeDates(proof.exact_text, year).has(item.date) &&
      (proof.source === "poster" || proof.source === "caption" && caption.includes(proof.exact_text));
  });
}

async function check(ctx: QueryCtx, request: Request) {
  const { replay, target } = request;
  assertSourceOccurrencePlanWithinBounds(replay);
  const anchor = await ctx.db.get(request.id);
  if (!anchor?.venueId || anchor.updatedAt !== request.expectedUpdatedAt || anchor.reviewedBy ||
      anchor.status === "rejected" || anchor.reviewedDuplicateOf || isCrossPostCampaignLineageEvent(anchor) ||
      !matchesPrintedBill(anchor, replay)) throw new Error("The original bill or its version is not eligible.");
  const ref = await programmeOrigin(ctx, anchor);
  if (!ref || ref.revision !== request.revision) throw new Error("The official post has changed.");
  const post = await ctx.db.get(ref.post);
  if (!post || post.processingStatus !== "completed" || post.processingOutcome !== "receipt_complete" ||
      !post.imageStorageId || post.processingLeaseOwner || post.handle !== anchor.venueInstagramHandle) {
    throw new Error("Only a complete, idle venue source can be replayed.");
  }
  assertSourceOccurrencePlanMatchesSourceDocument(replay, post);
  const receipt = await ctx.db.query("instagramSourceOccurrenceReceipts")
    .withIndex("by_sourceIdentity", q => q.eq("sourceIdentity", replay.sourceIdentity)).unique();
  const existing = receipt?.expectedOccurrences;
  if (!receipt || !existing || receipt.updatedAt !== request.expectedReceiptUpdatedAt ||
      receipt.sourceFingerprint !== replay.sourceFingerprint || receipt.deferredChildCount || replay.deferredChildCount ||
      receipt.satisfiedOccurrences.length !== existing.length || existing.length + 1 !== replay.expectedOccurrences.length ||
      !receipt.satisfiedOccurrences.some(row => row.eventId === anchor._id && row.key === anchor.sourceOccurrenceKey) ||
      !existing.every(row => replay.expectedOccurrences.some(item => item.date === row.date && item.time === row.time &&
        item.venue === row.venue && item.title === row.title && JSON.stringify(item.artists) === JSON.stringify(row.artists)))) {
    throw new Error("A completed receipt with exactly one missing listed day is required.");
  }
  assertExistingSourceOccurrenceReceiptWithinBounds(receipt);
  const missing = replay.expectedOccurrences.filter(item => !existing.some(row => row.date === item.date));
  if (missing.length !== 1 || missing[0].date < getBelgradeDayKey() || receipt.expectedKeys.includes(missing[0].key)) {
    throw new Error("The new date is missing, past or already recorded.");
  }
  const addition = missing[0];
  if (!addition.factsJson || !addition.canonicalEventJson) throw new Error("A full source replay is required.");
  const payload = readCanonicalEventPayload({ factsJson: addition.factsJson, canonicalEventJson: addition.canonicalEventJson });
  const fields = read(payload?.normalizedFieldsJson);
  const sourceRow = read(anchor.rawExtractionJson).schedule_entries;
  const row = Array.isArray(sourceRow) && sourceRow.find(r => r?.date_evidence?.resolved_date === addition.date);
  if (!payload || !row || payload.dateEvidenceResolvedDate !== addition.date || payload.dateEvidenceIsRelative !== false ||
      payload.dateEvidenceText !== row.date_evidence.exact_text || payload.dateEvidenceSource !== row.date_evidence.source ||
      payload.time !== addition.time || payload.timeEvidenceText !== anchor.timeEvidenceText ||
      payload.ticketPrice !== anchor.ticketPrice || payload.description !== anchor.description ||
      payload.sourceConflictFields.length || fields.sourceOccurrenceKey !== addition.key ||
      fields.normalizedDate !== addition.date || fields.dateEvidenceVerified !== true || fields.titleUsedFallback !== false ||
      fields.rowSourceText !== row.source_text || fields.sourceGroundingSourceCaption !== post.caption ||
      fields.sourceOccurrenceSourceFingerprint !== receipt.sourceFingerprint || fields.sourceAccountRole !== "venue" ||
      fields.sourceGroundingInstagramHandle !== post.handle || fields.sourceOccurrencePlanUnverified === true ||
      fields.sourceOccurrenceAmbiguousProvenance === true || (!target && payload.requestedStatus !== "approved")) {
    throw new Error("The replay does not provide the missing date's own verified evidence.");
  }
  const venueId = anchor.venueId;
  const cohort = (await Promise.all((["pending", "approved", "rejected"] as const).map(status =>
    ctx.db.query("events").withIndex("by_venueId_status_date", q =>
      q.eq("venueId", venueId).eq("status", status).eq("date", addition.date)).take(17)))).flat();
  if (cohort.length > 16 || cohort.some(e => e.instagramPostId === post.postId ||
      !e.reviewedDuplicateOf && e._id !== target?.id && (fold(e.title) === fold(anchor.title) ||
        e.artists.some(a => anchor.artists.some(b => fold(a) === fold(b)))))) throw new Error("Competing performance.");
  const primary = cohort.find(e => e._id === target?.id);
  if (target && (!primary || primary.updatedAt !== target.expectedUpdatedAt || primary.title !== anchor.title ||
      primary.status !== "approved" || !await isEventPubliclyVisible(ctx, primary))) throw new Error("Public programme changed.");
  const previouslyPublic = cohort.filter(e => e.publicationState === "publishable");
  for (const old of receipt.satisfiedOccurrences) {
    const current = await ctx.db.get(old.eventId);
    if (!current || current.reviewedBy || current.reviewedDuplicateOf || current.status === "rejected" ||
        current.canonicalSourceUrl !== post.canonicalSourceUrl || current.venueId !== venueId ||
        current.moderationNote || current.reviewedAt || current.reviewedSourceUpdate ||
        current.status === "approved" && current.publicationState !== "publishable" ||
        isCrossPostCampaignLineageEvent(current) || !await programmeOrigin(ctx, current)) {
      throw new Error("An existing performance was edited or combined.");
    }
    if (current.publicationState === "publishable") previouslyPublic.push(current);
  }
  // Earlier days retain their original keys and snapshots even when a
  // newer parser would derive a different key from the corrected quote.
  const keys = [...receipt.expectedKeys, addition.key];
  const appended = { ...addition, canonicalEventJson: JSON.stringify({ ...payload,
    normalizedFieldsJson: JSON.stringify({ ...fields, sourceOccurrenceExpectedKeys: keys }) }) };
  const plan: SourceOccurrencePlan = {
    sourceIdentity: receipt.sourceIdentity, sourceFingerprint: receipt.sourceFingerprint,
    expectedOccurrences: [...existing, appended], expectedKeys: keys, observedChildKeys: keys,
    deferredChildKeys: [], deferredChildCount: 0,
  };
  assertSourceOccurrencePlanWithinBounds(plan);
  return { post, plan, addition, anchor, primary, previouslyPublic };
}

export const preview = internalQuery({
  args, returns: v.object({ date: v.string(), title: v.string(), time: v.optional(v.string()), venue: v.string(), link: v.boolean() }),
  handler: async (ctx, request) => {
    const { addition, primary } = await check(ctx, request);
    return { date: addition.date, title: addition.title, time: addition.time, venue: addition.venue, link: Boolean(primary) };
  },
});

export const restore = internalMutation({
  args, returns: v.object({ id: v.id("events"), publicId: v.id("events"), date: v.string() }),
  handler: async (ctx, request) => {
    const { post, plan, addition, anchor, primary, previouslyPublic } = await check(ctx, request);
    const index = () => ctx.db.query("sourceOccurrences").withIndex("by_source_occurrence", q =>
      q.eq("sourceIdentity", plan.sourceIdentity).eq("sourceOccurrenceKey", addition.key)).unique();
    if (await index()) throw new Error("Occurrence already exists.");
    await syncSourceOccurrencePlan({ ctx, plan, sourceDocument: post, topologyEpochVerified: true });
    const occurrence = await index();
    if (!occurrence || occurrence.state !== "expected" || occurrence.venueId !== anchor.venueId) throw new Error("Venue resolution changed.");
    const normalized = readNormalizedOccurrence(occurrence);
    const venueFields = await loadVenueFields(ctx, occurrence, normalized.venue);
    const sourceDocument = await loadReconciliationSourceDocument(ctx, occurrence);
    if (!venueFields || !sourceDocument || normalized.eventType !== anchor.eventType || normalized.date !== addition.date ||
        normalized.title !== anchor.title || normalized.venue !== anchor.venue) throw new Error("Replay binding changed.");
    const id = await createSourceOccurrenceCanonicalEvent({ ctx, normalized, occurrence, sourceDocument, venueFields,
      forcePending: Boolean(primary) });
    const satisfied = await recordSourceOccurrenceSatisfaction(ctx, plan, addition.key, id, post);
    if (!satisfied.receiptComplete) throw new Error("The complete schedule was not restored.");
    await refreshEventPublicationStates(ctx, satisfied.representativeEventIds);
    if (primary) await linkRestoredDay(ctx, id, primary._id);
    const saved = await ctx.db.get(id);
    if (!saved || !await programmeOrigin(ctx, saved) ||
        (primary ? saved.reviewedDuplicateOf !== primary._id : !await isEventPubliclyVisible(ctx, saved))) {
      throw new Error("Restored performance lacks a verified source or public representative.");
    }
    for (const before of previouslyPublic) {
      if ((await ctx.db.get(before._id))?.publicationState !== "publishable") {
        throw new Error("Replay would hide a published performance.");
      }
    }
    await writeEventAuditLog(ctx, id, "listed_day_restored", { actor: "system:listed-programme-v1",
      patch: { source: post._id, revision: request.revision, anchor: anchor._id, date: addition.date, publicId: primary?._id ?? id } });
    return { id, publicId: primary?._id ?? id, date: addition.date };
  },
});
