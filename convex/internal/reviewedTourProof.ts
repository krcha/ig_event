import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { parseStructuredFactsJson } from "../../lib/domain/occurrences/facts";
import { buildInstagramSourceOccurrenceFingerprint } from "../../lib/domain/occurrences/source-fingerprint";
import { sha256Hex } from "../../lib/domain/reconciliation/evidence-digest";
import { readEventEvidenceRecord as read } from "../../lib/events/confirmed-event-schema-facts";
import { organisationOnlyVenue } from "../../lib/domain/venues/programme-space";
import { isSupportedExtractionModel } from "./extractionModel";

type Event = Doc<"events">;
type Occurrence = Doc<"sourceOccurrences">;
const artist = "Amira Medunjanin";

// Both posters name cities, not buildings. Only these four stops also have
// matching, individually reviewed venue listings at the promoter and seller.
function stop(date: string, city: string, venue: string, location: string, promoter: number, tickets: number) {
  return { date, city, venue, location, version: 1,
    promoterUrl: "https://longplay.rs/dogadjaj/amira-medunjanin-" + promoter + "/",
    ticketUrl: "https://tickets.rs/event/amira_medunjanin_" + tickets };
}

const stops = [
  stop("2027-03-06", "Užice", "Gradski kulturni centar Užice", "Trg Svetog Save 11, Užice", 12, 30520),
  stop("2027-03-08", "Valjevo", "Centar za kulturu Valjevo", "Čika Ljubina 5, Valjevo", 13, 30521),
  stop("2027-03-10", "Zrenjanin", "Kulturni centar Zrenjanina", "Narodne omladine 1, Zrenjanin", 14, 30523),
  stop("2027-03-26", "Požarevac", "Centar za kulturu Požarevac", "Jovana Šerbanovića 1, Požarevac", 15, 30537),
];

export function reviewedTourLocation(date: string) {
  return stops.find(item => item.date === date);
}

// Pin both the provider evidence and the exact reviewed analyses. A future
// re-extraction, changed caption or replacement poster needs new evidence.
const sources = [
  {
    code: "DhfYdvIKeVT", handle: "longplayofficial",
    fingerprint: "instagram-source-v2:8fa35ba731cf0df055868f0da68f421ad26a8f07b4b5aa1d79a65688601f033b",
    poster: "95ac1adcee561d5ffdb69218da6c3823495a06eb45fb95be6480a8e40033a31b",
    analysis: "c509fdee24622ea504ace047ddb49b1c9c540f04b36f1a04cabc98e1590b4870",
    deferred: "instagram-source-child-v1:a1f83c383321b381793c658ed2a1f5cbc9099131468af8c349849440c1cb3acd",
  },
  {
    code: "Dhh2mjXKZwT", handle: "tickets.rs",
    fingerprint: "instagram-source-v2:55e3a38bf17e3bd0620502e5b9af906e107d98148d817c422d79864e5f83d4fc",
    poster: "cd1c14a84d8af41c411f5538451c5b4bdbda2f42c76af520562228186291f1b1",
    analysis: "434f2660b2ea88cadab9900a81f09e9ac4b3e2789a9cbdaa915d3b89b5c9c72a",
    deferred: "instagram-source-child-v1:0f5e75754abc1a20161e4bd36b688f92b8a661cef7964c645f4dc831eeba8a5c",
  },
] as const;

export function reviewedTourReceiptMatches(receipt: Doc<"instagramSourceOccurrenceReceipts">) {
  const source = sources.find(item => receipt.sourceIdentity === "instagram-source-identity-v1:" + item.code);
  return source && receipt.sourceFingerprint === source.fingerprint &&
    receipt.expectedKeys.length === 6 && receipt.satisfiedKeys.length === 6 &&
    receipt.deferredChildCount === 1 && receipt.deferredChildKeys.length === 1 &&
    receipt.deferredChildKeys[0] === source.deferred;
}

function verifiedRows(event: Event, attached: Occurrence[], before: boolean) {
  const stop = reviewedTourLocation(event.date);
  const fields = read(event.normalizedFieldsJson);
  const dateText = Number(event.date.slice(-2)) + ". mart";
  if (!stop || !event.venueId || !event.sourceOccurrenceKey || !event.sourceCaption ||
      event.title !== artist || event.artists.length !== 1 || event.artists[0] !== artist ||
      event.time !== "TBD" || event.timeStatus !== "unknown" || event.sourceConflictFields?.length ||
      event.reviewedDuplicateOf || event.ticketPrice || event.dateEvidenceResolvedDate !== stop.date ||
      event.dateEvidenceIsRelative !== false || event.dateEvidenceSource !== "poster" || event.dateEvidenceText !== dateText ||
      fields.normalizedVenue !== event.venue || fields.normalizedDate !== stop.date || fields.title !== artist ||
      fields.dateEvidenceVerified !== true || fields.titleUsedFallback !== false || fields.sourceAccountRole !== "promoter" ||
      fields.rawVenue !== "" || fields.venueEvidenceVerified !== false || fields.sourceOccurrenceAmbiguousProvenance ||
      fields.sourceOccurrencePlanUnverified || fields.sourceGroundingInstagramHandle !== sources[1].handle ||
      fields.sourceOccurrenceSourceFingerprint !== sources[1].fingerprint || fields.sourceOccurrenceKey === event.sourceOccurrenceKey ||
      fields.rowSourceText !== dateText + " · " + stop.city.toUpperCase() || attached.length !== 2) return;
  if (before) {
    if (fields.reviewedTourLocation || event.venueInstagramHandle !== "kuca_record_store" ||
      !organisationOnlyVenue(sources[1].handle, event.venue, event.sourceCaption)) return;
  } else if (event.venue !== stop.venue || event.venueLocation !== stop.location ||
      JSON.stringify(fields.reviewedTourLocation) !== JSON.stringify(stop)) return;
  const rows = sources.map(src => attached.find(r => r.sourceIdentity === "instagram-source-identity-v1:" + src.code));
  const [original, current] = rows;
  if (!original || !current || current.sourceOccurrenceKey !== fields.sourceOccurrenceKey ||
      original.sourceOccurrenceKey !== event.sourceOccurrenceKey || current.canonicalSourceUrl !== event.canonicalSourceUrl ||
      original.sourceDocumentId === current.sourceDocumentId) return;
  for (const [i, row] of [original, current].entries()) {
    const src = sources[i]!;
    const facts = parseStructuredFactsJson(row.factsJson);
    if (row.sourceRevision !== 1 || row.sourceFingerprint !== src.fingerprint || row.state !== "satisfied" ||
        row.canonicalSourceUrl !== "https://www.instagram.com/p/" + src.code + "/" || row.canonicalEventId !== event._id ||
        row.venueId !== event.venueId || row.venueResolutionStatus !== "resolved" || row.occurrenceDateKey !== stop.date ||
        !facts || facts.localDate !== stop.date || facts.titleClaim !== artist || facts.startTime || facts.venueClaim !== "кућа" ||
        facts.sourceRowIdentity !== fields.rowSourceText || facts.artistClaims.length !== 1 || facts.artistClaims[0] !== artist) return;
  }
  return [original, current] as const;
}

export async function reviewedTourOccurrenceKey(ctx: Pick<QueryCtx, "db">, event: Event, before = false) {
  const attached = await ctx.db.query("sourceOccurrences").withIndex("by_canonical_event",
    q => q.eq("canonicalEventId", event._id)).take(3);
  const rows = verifiedRows(event, attached, before);
  if (!rows) return;
  for (const [i, row] of rows.entries()) {
    const src = sources[i]!;
    const post = await ctx.db.get(row.sourceDocumentId);
    if (!post || post.processingLeaseOwner || post.handle !== src.handle || post.canonicalSourceUrl !== row.canonicalSourceUrl ||
        (post.sourceRevision ?? 1) !== 1 || post.analysisRevision !== 1 || !isSupportedExtractionModel(post.analysisModel) ||
        post.analysisIsEvent !== true || post.analysisContractVersion !== "event_evidence_v2" ||
        post.analysisImageChecksumSha256 !== src.poster || buildInstagramSourceOccurrenceFingerprint(post) !== src.fingerprint ||
        !post.analysisResultJson || sha256Hex(post.analysisResultJson) !== src.analysis ||
        i === 1 && (post.postId !== event.instagramPostId || post.postedAt !== event.sourcePostedAt ||
          post.caption !== event.sourceCaption || post.analysisResultJson !== event.rawExtractionJson)) return;
    const entries = read(post.analysisResultJson).schedule_entries;
    if (!Array.isArray(entries)) return;
    const matching = entries.filter(r => r.date_evidence?.resolved_date === event.date);
    const entry = matching[0];
    if (matching.length !== 1 || entry.title !== artist || entry.time || entry.venue ||
        entry.source_text !== read(event.normalizedFieldsJson).rowSourceText ||
        entry.date_evidence.exact_text !== event.dateEvidenceText || entry.date_evidence.is_relative !== false ||
        entry.date_evidence.source !== "poster") return;
  }
  return rows[1].sourceOccurrenceKey;
}

export function reviewedTourPendingRows(event: Event, attached: Occurrence[], outstanding: Occurrence[]) {
  const rows = verifiedRows(event, attached, false);
  if (!rows || outstanding.length !== 2) return false;
  return rows.every((row, i) => outstanding.some(child =>
    child.state === "deferred" && !child.canonicalEventId && child.occurrenceDateKey === "unknown-date" &&
    child.sourceIdentity === row.sourceIdentity && child.sourceFingerprint === row.sourceFingerprint &&
    child.sourceRevision === row.sourceRevision && child.sourceDocumentId === row.sourceDocumentId &&
    child.sourceOccurrenceKey === sources[i]!.deferred));
}
