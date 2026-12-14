import { getBelgradeDayKey } from "../pipeline/belgrade-day-key";
import { PUBLICATION_POLICY_VERSION } from "../domain/publication/policy";
import { isCrossPostCampaignLineageEvent } from "./cross-post-campaign-aggregate-attestation";
import { readEventEvidenceRecord } from "./confirmed-event-schema-facts";
import { normalizeEventTime } from "./event-time";
import { isBoundDetailSource } from "./source-details";
import { immutableSourceOccurrenceBindingsMatch, readPersistedSourceOccurrenceBinding } from "./source-occurrence-representation";
import { toSearchableText } from "../domain/venues/normalization";

type MergeRow = {
  _id: string;
  date: string;
  title: string;
  artists: string[];
  venue: string;
  venueId?: string;
  eventType: string;
  time?: string;
  timeStatus?: string;
  timeEvidenceKind?: string;
  status?: string;
  sourceConflictFields?: string[];
  publicationState?: string;
  publicationReason?: string;
  publicationPolicyVersion?: number;
  normalizedFieldsJson?: string;
  instagramPostId?: string;
  instagramPostUrl?: string;
  sourceOccurrenceKey?: string;
  sourceCaption?: string;
  imageStorageId?: string;
  imageUrl?: string;
  ticketPrice?: string;
  reviewedBy?: string;
  reviewedAt?: number;
  reviewedDuplicateOf?: string;
  reviewedSourceUpdate?: unknown;
  promotionTier?: string;
  moderationNote?: string;
  humanReviewedLegacySourcePolicyVersion?: number;
  humanReviewedStructuredSourcePolicyVersion?: number;
};

function exactPublicSlot(row: MergeRow): boolean {
  const fields = readEventEvidenceRecord(row.normalizedFieldsJson);
  const binding = readPersistedSourceOccurrenceBinding(fields);
  return Boolean(row.status === "approved" && row.publicationState === "publishable" &&
    row.publicationPolicyVersion === PUBLICATION_POLICY_VERSION &&
    row.publicationReason === "canonical_source_grounding_verified" &&
    row.venueId && row.sourceOccurrenceKey && row.instagramPostId && row.instagramPostUrl &&
    !row.sourceConflictFields?.length && !row.reviewedBy && !row.reviewedAt &&
    !row.reviewedDuplicateOf && !row.reviewedSourceUpdate && !row.promotionTier &&
    !row.humanReviewedLegacySourcePolicyVersion && !row.humanReviewedStructuredSourcePolicyVersion &&
    !row.moderationNote && !isCrossPostCampaignLineageEvent(row) &&
    binding && isBoundDetailSource(row) && fields.timeEvidenceVerified === true &&
    fields.sourceOccurrenceKey === row.sourceOccurrenceKey &&
    fields.moderationAutoApproved === true &&
    (!Array.isArray(fields.moderationPendingReasons) || !fields.moderationPendingReasons.length) &&
    row.timeStatus === "confirmed" && row.timeEvidenceKind === "start_time_stated" &&
    normalizeEventTime(row.time).startLabel);
}

export function isExactServiceMerge(rows: readonly MergeRow[]): boolean {
  const first = rows[0];
  if (!first || rows.length < 2 || rows.length > 4 || first.date <= getBelgradeDayKey() ||
    !first.artists.some((name) => toSearchableText(name).replaceAll(" ", "").length >= 5) ||
    toSearchableText(first.title).replaceAll(" ", "").length < 8) return false;
  for (const key of ["_id", "instagramPostId", "instagramPostUrl", "sourceOccurrenceKey"] as const) {
    if (new Set(rows.map((row) => row[key])).size !== rows.length) return false;
  }
  return rows.every((row) => exactPublicSlot(row) && row.venueId === first.venueId &&
    row.eventType === first.eventType && row.date === first.date && row.time === first.time &&
    row.title === first.title && row.venue === first.venue &&
    (!row.ticketPrice || row.ticketPrice === first.ticketPrice) &&
    (!row.imageStorageId || first.imageStorageId) && (!row.imageUrl || first.imageUrl) &&
    immutableSourceOccurrenceBindingsMatch(first, row));
}
