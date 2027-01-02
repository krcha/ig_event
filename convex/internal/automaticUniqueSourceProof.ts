import type { Doc, Id } from "../_generated/dataModel";
import { hasPersistedFocusedConflictReviewProof } from "./focusedConflictReviewProof";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { adaptInstagramScrapedPostToSourceDocument } from "../../lib/domain/source-documents";
import { buildInstagramSourceOccurrenceFingerprint } from "../../lib/domain/occurrences/source-fingerprint";
import { sourceOccurrenceRepresentativeMatchesExpected } from "../../lib/events/source-occurrence-representation";
import { getBelgradeDayKey } from "../../lib/pipeline/belgrade-day-key";
import { normalizeHandle, toSearchableText } from "../../lib/pipeline/venue-normalization";
import { sourceOccurrenceProvenanceRepository } from "../repositories/sourceOccurrenceProvenance";
import { isSupportedExtractionModel } from "./extractionModel";
import { independentScheduleDates } from "./independentSchedule";
import { reviewedTourOccurrenceKey, reviewedTourReceiptMatches } from "./reviewedTourProof";
import { parseStructuredFactsJson } from "../../lib/domain/occurrences/facts";
import { programmeNotice } from "../../lib/events/programme-notice";
import { namedRoomGroup } from "../../lib/domain/reconciliation/named-rooms";
import { loadPublicationRepresentative, loadPublicationSourcePosts, type PublicationSourceCache } from "./publicationSourceReads";

type ReadCtx = QueryCtx | MutationCtx;
export const AUTOMATIC_UNIQUE_SOURCE_PROOF_REASONS = [
  "complete", "normalized_fields_invalid", "source_binding_missing", "source_binding_mismatch", "source_post_missing", "source_post_ambiguous",
  "source_account_mismatch", "source_analysis_stale", "source_analysis_contract_invalid", "source_analysis_non_event", "source_analysis_model_unsupported",
  "source_analysis_binding_mismatch", "source_identity_invalid", "source_fingerprint_stale", "occurrence_topology_invalid",
  "source_occurrence_link_mismatch", "source_occurrence_receipt_mismatch", "source_receipt_deferred_children", "source_receipt_bindings_invalid",
  "source_receipt_missing_occurrences", "source_receipt_past_occurrence_unverified", "source_receipt_representative_mismatch",
  "source_occurrence_not_satisfied", "source_collision_unverified",
] as const;
export type AutomaticUniqueSourceProofReason = typeof AUTOMATIC_UNIQUE_SOURCE_PROOF_REASONS[number];
export type AutomaticUniqueSourceProofDiagnostic = {
  complete: boolean; reason: AutomaticUniqueSourceProofReason; sourcePostId: Id<"scrapedPosts"> | null;
  sourceRevision: number | null; missingOccurrenceKeys: string[];
};

function parseFields(value: string | undefined): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(value ?? "null");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function comparable(value: unknown): string {
  return typeof value === "string"
    ? value.normalize("NFKC").trim().replace(/\s+/gu, " ")
    : "";
}

function sourceDateToIso(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/u.test(text)) return text;
  const match = /^(\d{1,2})\.(\d{1,2})\.(\d{4})\.?$/u.exec(text);
  if (!match) return null;
  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function isValidPastBelgradeDate(value: string, currentBelgradeDay: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value) || value >= currentBelgradeDay) {
    return false;
  }
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() + 1 === month &&
    parsed.getUTCDate() === day;
}

type CollisionSourceRow = {
  source_text?: unknown;
  title?: unknown;
  date?: unknown;
  time?: unknown;
  venue?: unknown;
  artists?: unknown;
  date_evidence?: unknown;
};
type ExpectedReceiptBinding = NonNullable<
  Doc<"instagramSourceOccurrenceReceipts">["expectedOccurrences"]
>[number];

function normalizedArtists(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.some((artist) => typeof artist !== "string")) {
    return null;
  }
  return value.map((artist: string) => toSearchableText(artist)).sort();
}

function sourceRowMatchesExpectedBinding(
  row: CollisionSourceRow,
  binding: ExpectedReceiptBinding,
): boolean {
  if (typeof row.title !== "string" || typeof row.venue !== "string") {
    return false;
  }
  const artists = normalizedArtists(row.artists);
  const expectedArtists = normalizedArtists(binding.artists);
  const evidence = row.date_evidence && typeof row.date_evidence === "object" &&
    !Array.isArray(row.date_evidence)
    ? row.date_evidence as Record<string, unknown> : null;
  const expectedTime = comparable(binding.time).toLowerCase();
  const rawTime = comparable(row.time).toLowerCase();
  return sourceDateToIso(row.date) === binding.date &&
    evidence?.resolved_date === binding.date &&
    toSearchableText(row.title) === toSearchableText(binding.title) &&
    toSearchableText(row.venue) === toSearchableText(binding.venue) &&
    artists !== null && expectedArtists !== null &&
    JSON.stringify(artists) === JSON.stringify(expectedArtists) &&
    (!expectedTime ||
      (expectedTime === "tbd" ? !rawTime || rawTime === "tbd" : rawTime === expectedTime));
}

function skippedPastBindingsMatchCurrentSourceRows(
  sourceAnalysisJson: string,
  sourceCaption: string | undefined,
  sourceAltText: string | undefined,
  expected: NonNullable<Doc<"instagramSourceOccurrenceReceipts">["expectedOccurrences"]>,
  missingKeys: ReadonlySet<string>,
): boolean {
  let raw: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = JSON.parse(sourceAnalysisJson);
    raw = parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown> : null;
  } catch { return false; }
  const entries = raw?.schedule_entries;
  if (!Array.isArray(entries) || entries.length < 2 || entries.length > 64 ||
    entries.some((entry) => !entry || typeof entry !== "object" || Array.isArray(entry))) {
    return false;
  }
  const rows = entries as CollisionSourceRow[];
  const sourceTexts = [sourceCaption, sourceAltText]
    .filter((value): value is string => typeof value === "string")
    .map((value) => comparable(value).toLocaleLowerCase("sr-Latn"));
  const matchedRows = new Set<number>();
  for (const binding of expected.filter((item) => missingKeys.has(item.key))) {
    const matches = rows
      .map((row, index) => ({ row, index }))
      .filter(({ row }) => sourceRowMatchesExpectedBinding(row, binding));
    if (matches.length !== 1 || matchedRows.has(matches[0]!.index)) return false;
    const { row, index } = matches[0]!;
    const sourceLine = comparable(row.source_text).toLocaleLowerCase("sr-Latn");
    if (
      !sourceLine ||
      !sourceTexts.some((text) =>
        ` ${text} `.includes(` ${sourceLine} `)
      ) ||
      expected.some((other) =>
        other.key !== binding.key && sourceRowMatchesExpectedBinding(row, other)
      )
    ) return false;
    matchedRows.add(index);
  }
  return matchedRows.size === missingKeys.size;
}

export function hasExactSourceCollisionOrdinalProof(
  event: Doc<"events">,
  fields: Record<string, unknown>,
  sourceAnalysisJson: string,
  receipt: Doc<"instagramSourceOccurrenceReceipts">,
): boolean {
  const ordinal = fields.sourceOccurrenceCollisionOrdinal;
  const splitIndex = fields.splitEventIndex;
  const rowText = fields.rowSourceText;
  const expected = receipt.expectedOccurrences ?? [];
  const ownExpected = expected.find((item) => item.key === event.sourceOccurrenceKey);
  if (
    fields.sourceOccurrenceAmbiguousProvenance !== true ||
    !Number.isSafeInteger(ordinal) || Number(ordinal) < 1 ||
    !Number.isSafeInteger(splitIndex) || Number(splitIndex) < 1 ||
    typeof rowText !== "string" || !rowText.trim() || rowText.length > 4_096 ||
    !ownExpected || expected.length < 2 ||
    new Set(receipt.satisfiedOccurrences.map((item) => item.eventId)).size !== expected.length
  ) return false;

  let raw: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = JSON.parse(sourceAnalysisJson);
    raw = parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>) : null;
  } catch { return false; }
  const entries = raw?.schedule_entries;
  if (!Array.isArray(entries) || entries.length > 64 || Number(splitIndex) > entries.length) {
    return false;
  }
  const rows = entries.filter(
    (entry): entry is CollisionSourceRow =>
      entry !== null && typeof entry === "object" && !Array.isArray(entry),
  );
  if (rows.length !== entries.length) return false;
  const row = rows[Number(splitIndex) - 1];
  const ownDate = sourceDateToIso(row?.date);
  const ownTitle = comparable(row?.title);
  const ownVenue = comparable(row?.venue);
  const ownArtists = Array.isArray(row?.artists) &&
    row.artists.every((artist) => typeof artist === "string")
    ? row.artists.map(comparable) : null;
  if (
    !row || row.source_text !== rowText ||
    rows.filter((item) => item.source_text === rowText).length !== 1 ||
    ownDate !== event.date || ownDate !== ownExpected.date ||
    !ownTitle || ownTitle !== comparable(event.title) ||
    ownTitle !== comparable(ownExpected.title) ||
    !ownVenue || ownVenue !== comparable(event.venue) ||
    ownVenue !== comparable(ownExpected.venue) ||
    !ownArtists ||
    JSON.stringify(ownArtists) !== JSON.stringify(event.artists.map(comparable)) ||
    JSON.stringify(ownArtists) !== JSON.stringify(ownExpected.artists.map(comparable)) ||
    !(row.time === "" && event.time === "TBD" && ownExpected.time === "TBD") &&
      comparable(row.time) !== comparable(event.time)
  ) return false;

  const bindingSignatures = expected.map((item) => JSON.stringify([
    item.date, comparable(item.time), comparable(item.title),
    comparable(item.venue), item.artists.map(comparable),
  ]));
  if (new Set(bindingSignatures).size !== expected.length) return false;
  return expected.some((other) =>
    other.key !== ownExpected.key &&
    other.date === ownExpected.date &&
    comparable(other.venue) === ownVenue &&
    comparable(other.title) !== ownTitle &&
    receipt.satisfiedOccurrences.some((item) =>
      item.key === other.key && item.eventId !== event._id,
    ) &&
    rows.some((otherRow) =>
      otherRow !== row &&
      typeof otherRow.source_text === "string" &&
      otherRow.source_text !== rowText &&
      sourceDateToIso(otherRow.date) === other.date &&
      comparable(otherRow.venue) === ownVenue &&
      comparable(otherRow.title) === comparable(other.title),
    ),
  );
}

// The stable representative key can be from an earlier post while the
// complete assertion (including poster and caption) belongs to a second one.
// Resolve the assertion only when both satisfied bindings independently
// describe the identical physical performance. Never rewrite the receipt.
export async function corroboratedOccurrenceKey(
  ctx: Pick<QueryCtx, "db">, event: Doc<"events">, fields: Record<string, unknown>,
): Promise<string | undefined> {
  const stable = event.sourceOccurrenceKey;
  const key = fields.sourceOccurrenceKey;
  if (!stable || !key || typeof key !== "string") return;
  if (fields.reviewedTourLocation) return reviewedTourOccurrenceKey(ctx, event);
  if (key === stable) return stable;
  if (!event.venueId || !event.title || !event.canonicalSourceUrl || event.reviewedDuplicateOf ||
      event.dateEvidenceResolvedDate !== event.date || fields.venueEvidenceVerified !== true ||
      fields.sourceOccurrencePlanUnverified === true || fields.sourceOccurrenceAmbiguousProvenance === true ||
      fields.titleUsedFallback === true || event.sourceConflictFields?.length || event.dateEvidenceIsRelative !== false ||
      typeof fields.rawVenue !== "string" || !fields.rawVenue.trim() || !event.sourceCaption ||
      programmeNotice(event.sourceCaption)) return;
  const rows = await ctx.db.query("sourceOccurrences").withIndex("by_canonical_event", q =>
    q.eq("canonicalEventId", event._id)).take(9);
  if (rows.length > 8) return;
  const matched = rows.filter(r => r.state === "satisfied");
  const original = matched.find(r => r.sourceOccurrenceKey === stable);
  const current = matched.find(r => r.sourceOccurrenceKey === key);
  if (!current || !original || current.canonicalSourceUrl !== event.canonicalSourceUrl ||
    current.sourceFingerprint !== fields.sourceOccurrenceSourceFingerprint ||
    current.sourceDocumentId === original.sourceDocumentId || current.canonicalSourceUrl === original.canonicalSourceUrl ||
    new Set(matched.map(r => r.sourceOccurrenceKey)).size !== matched.length) return;
  const bill = (names: readonly string[]) => names.map(toSearchableText).sort().join("|");
  for (const row of [original, current]) {
    const facts = parseStructuredFactsJson(row.factsJson);
    if (row.venueResolutionStatus !== "resolved" || row.venueId !== event.venueId ||
      row.occurrenceDateKey !== event.date || !facts || facts.localDate !== event.date ||
      (toSearchableText(facts.titleClaim ?? "") !== toSearchableText(event.title) &&
        !(fields.sourceAccountRole === "venue" && event.venueInstagramHandle === fields.sourceGroundingInstagramHandle &&
          event.title.length >= 18 && toSearchableText(facts.titleClaim ?? "").replace(/\bsajmu?\b/, "sajam") ===
            toSearchableText(event.title).replace(/\bsajmu?\b/, "sajam"))) ||
      (toSearchableText(facts.venueClaim ?? "") !== toSearchableText(event.venue) &&
        !(typeof fields.verifiedCalendarCity === "string" && facts.venueClaim && event.venueLocation &&
          toSearchableText(event.venueLocation).split(" ").includes(toSearchableText(fields.verifiedCalendarCity)) &&
          toSearchableText(facts.venueClaim + " " + fields.verifiedCalendarCity) === toSearchableText(event.venue))) ||
      bill(facts.artistClaims) !== bill(event.artists) ||
      (facts.startTime || "TBD") !== (event.time || "TBD")) return;
  }
  for (const row of [original, current]) {
    const source = await ctx.db.get(row.sourceDocumentId);
    if (!source || source.analysisIsEvent !== true || source.analysisContractVersion !== "event_evidence_v2" ||
      source.canonicalSourceUrl !== row.canonicalSourceUrl || source.analysisRevision !== row.sourceRevision ||
      (source.sourceRevision ?? 1) !== row.sourceRevision || !isSupportedExtractionModel(source.analysisModel) ||
      buildInstagramSourceOccurrenceFingerprint(source) !== row.sourceFingerprint || programmeNotice(source.caption ?? "") ||
      row === current && (source.postId !== event.instagramPostId || source.analysisResultJson !== event.rawExtractionJson)) return;
  }
  return key;
}

export async function diagnoseCompleteAutomaticUniqueSourceProof(
  ctx: ReadCtx, event: Doc<"events">, asOfMs = Date.now(), sourceCache?: PublicationSourceCache,
): Promise<AutomaticUniqueSourceProofDiagnostic> {
  let sourcePostId: Id<"scrapedPosts"> | null = null;
  let sourceRevision: number | null = null;
  let missingOccurrenceKeys: string[] = [];
  const result = (reason: AutomaticUniqueSourceProofReason): AutomaticUniqueSourceProofDiagnostic =>
    ({ complete: reason === "complete", reason, sourcePostId, sourceRevision, missingOccurrenceKeys });
  const fields = parseFields(event.normalizedFieldsJson);
  if (!fields) return result("normalized_fields_invalid");
  const handle = normalizeHandle(typeof fields.sourceGroundingInstagramHandle === "string" ? fields.sourceGroundingInstagramHandle : "");
  const postId = event.instagramPostId?.trim() ?? "";
  const stableKey = event.sourceOccurrenceKey?.trim() ?? "";
  const attestedKey = fields.sourceOccurrenceKey;
  const attestedFingerprint = fields.sourceOccurrenceSourceFingerprint;
  if (!handle || !postId) return result("source_binding_missing");
  const sourceRows = await loadPublicationSourcePosts(ctx, handle, postId, sourceCache);
  if (sourceRows.length === 0) return result("source_post_missing");
  if (sourceRows.length !== 1) return result("source_post_ambiguous");
  const source = sourceRows[0]!;
  sourcePostId = source._id; sourceRevision = source.sourceRevision ?? 1;
  if (!stableKey || typeof attestedFingerprint !== "string" || !attestedFingerprint) return result("source_binding_missing");
  const occurrenceKey = attestedKey === stableKey && !fields.reviewedTourLocation
    ? stableKey : await corroboratedOccurrenceKey(ctx, event, fields);
  if (!occurrenceKey || attestedKey !== occurrenceKey) return result("source_binding_mismatch");
  if (normalizeHandle(source.username) !== handle) return result("source_account_mismatch");
  if (source.analysisRevision !== sourceRevision) return result("source_analysis_stale");
  if (source.analysisContractVersion !== "event_evidence_v2") return result("source_analysis_contract_invalid");
  if (source.analysisIsEvent !== true) return result("source_analysis_non_event");
  if (!isSupportedExtractionModel(source.analysisModel)) return result("source_analysis_model_unsupported");
  if (!event.rawExtractionJson || typeof source.analysisResultJson !== "string" || event.rawExtractionJson !== source.analysisResultJson) return result("source_analysis_binding_mismatch");
  if (!(await hasPersistedFocusedConflictReviewProof(ctx, event))) return result("source_analysis_binding_mismatch");
  let sourceIdentity: string;
  try { sourceIdentity = adaptInstagramScrapedPostToSourceDocument(source).sourceIdentity; } catch { return result("source_identity_invalid"); }
  const fingerprint = buildInstagramSourceOccurrenceFingerprint(source);
  if (attestedFingerprint !== fingerprint) return result("source_fingerprint_stale");
  // The corroborating room's original post must still identify this bill.
  // Look up just the supporting source, never follow a chain of corrections.
  const correction = fields.preciseConflict;
  if (correction && typeof correction === "object" && "rule" in correction && correction.rule === "paired_room") {
    const marker = correction as Record<string, unknown>;
    if (!event.venueId || typeof marker.roomEventId !== "string") return result("source_binding_mismatch");
    const peer = await loadPublicationRepresentative(ctx, marker.roomEventId as Id<"events">, sourceCache);
    if (!peer || peer._id === event._id || !peer.instagramPostId || peer.instagramPostId === postId ||
        peer.canonicalSourceUrl !== marker.roomSource || peer.sourceCaption !== marker.roomCaption ||
        !namedRoomGroup({ ...event, status: "pending" }, peer, [])) return result("source_binding_mismatch");
    const peers = await loadPublicationSourcePosts(ctx, handle, peer.instagramPostId, sourceCache);
    const other = peers[0];
    if (!other || peers.length !== 1 || other.analysisIsEvent !== true ||
        other.analysisRevision !== (other.sourceRevision ?? 1) || peer.sourceCaption !== other.caption ||
        peer.rawExtractionJson !== other.analysisResultJson ||
        parseFields(peer.normalizedFieldsJson)?.sourceOccurrenceSourceFingerprint !== buildInstagramSourceOccurrenceFingerprint(other))
      return result("source_fingerprint_stale");
  }
  let topology: Awaited<ReturnType<typeof sourceOccurrenceProvenanceRepository.loadAndAssertEventOccurrenceTopology>>;
  try { topology = await sourceOccurrenceProvenanceRepository.loadAndAssertEventOccurrenceTopology(ctx, event._id, sourceCache?.receipts); }
  catch { return result("occurrence_topology_invalid"); }
  if (fields.reviewedTourLocation && (topology.receipts.length !== 2 ||
      !topology.receipts.every(reviewedTourReceiptMatches))) return result("source_occurrence_receipt_mismatch");
  const links = topology.links.filter((link) => link.sourceIdentity === sourceIdentity && link.sourceOccurrenceKey === occurrenceKey && link.sourceFingerprint === fingerprint && link.eventId === event._id);
  const receipts = topology.receipts.filter((receipt) => receipt.sourceIdentity === sourceIdentity && receipt.sourceFingerprint === fingerprint);
  if (links.length !== 1) return result("source_occurrence_link_mismatch");
  if (receipts.length !== 1) return result("source_occurrence_receipt_mismatch");
  const receipt = receipts[0]!;
  const expected = receipt.expectedOccurrences ?? [];
  const expectedKeys = new Set(receipt.expectedKeys);
  const satisfiedKeys = new Set(receipt.satisfiedKeys);
  const missing = expected.filter((item) => !satisfiedKeys.has(item.key));
  const own = expected.find(item => item.key === occurrenceKey);
  const separateDates = (missing.length || receipt.deferredChildCount) && own?.date === event.date
    ? independentScheduleDates(fields.reviewedTourLocation ? { ...event, sourceOccurrenceKey: occurrenceKey } : event,
        fingerprint, own.factsJson, receipt.deferredChildCount)
    : null;
  if (receipt.deferredChildCount !== 0 || receipt.deferredChildKeys.length !== 0) {
    if (!separateDates || receipt.deferredChildCount !== receipt.deferredChildKeys.length ||
        new Set(receipt.deferredChildKeys).size !== receipt.deferredChildCount ||
        receipt.deferredChildKeys.some(key => !key.startsWith("instagram-source-child-v1:") || expectedKeys.has(key))) {
      missingOccurrenceKeys = [...receipt.deferredChildKeys]; return result("source_receipt_deferred_children");
    }
  }
  if (expected.length === 0 || expected.length !== expectedKeys.size || expected.some((item) => !expectedKeys.has(item.key)) ||
      satisfiedKeys.size !== receipt.satisfiedKeys.length || receipt.satisfiedOccurrences.length !== satisfiedKeys.size ||
      receipt.satisfiedKeys.some((key) => !expectedKeys.has(key)) ||
      receipt.satisfiedOccurrences.some((item) => !expectedKeys.has(item.key) || !satisfiedKeys.has(item.key))) return result("source_receipt_bindings_invalid");
  missingOccurrenceKeys = missing.map((item) => item.key);
  if (missing.length > 0 && !missing.every(item => separateDates?.has(item.date))) {
    const currentBelgradeDay = getBelgradeDayKey(asOfMs);
    if (fields.sourceOccurrenceAmbiguousProvenance === true ||
        missing.some((item) => !isValidPastBelgradeDate(item.date, currentBelgradeDay) || item.date >= event.date)) return result("source_receipt_missing_occurrences");
    if (!skippedPastBindingsMatchCurrentSourceRows(source.analysisResultJson, source.caption, source.altText, expected, new Set(missingOccurrenceKeys)))
      return result("source_receipt_past_occurrence_unverified");
  }
  for (const binding of expected.filter((item) => satisfiedKeys.has(item.key))) {
    const satisfactions = receipt.satisfiedOccurrences.filter((item) => item.key === binding.key);
    if (satisfactions.length !== 1) return result("source_receipt_bindings_invalid");
    const representative = await loadPublicationRepresentative(ctx, satisfactions[0]!.eventId, sourceCache);
    if (!sourceOccurrenceRepresentativeMatchesExpected(representative, binding)) return result("source_receipt_representative_mismatch");
  }
  const ownSatisfaction = receipt.satisfiedOccurrences.filter((item) => item.key === occurrenceKey && item.eventId === event._id);
  if (ownSatisfaction.length !== 1) return result("source_occurrence_not_satisfied");
  if (fields.sourceOccurrenceAmbiguousProvenance === true && !hasExactSourceCollisionOrdinalProof(event, fields, source.analysisResultJson, receipt))
    return result("source_collision_unverified");
  return result("complete");
}

export async function hasCompleteAutomaticUniqueSourceProof(
  ctx: ReadCtx, event: Doc<"events">, sourceCache?: PublicationSourceCache,
): Promise<boolean> {
  return (await diagnoseCompleteAutomaticUniqueSourceProof(ctx, event, Date.now(), sourceCache)).complete;
}
