"use client";

import Image from "next/image";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EventTimeProvenanceText } from "@/components/events/event-time-provenance-text";
import type { EventTimeSource, EventTimeStatus } from "@/lib/events/event-time";
import { getAutomaticApprovalExplanation, type AutomaticApprovalHoldView } from "@/lib/events/automatic-approval-view";
import {
  getPersistedBaseConfidenceScore,
  getPersistedModerationConfidenceScore,
} from "@/lib/events/moderation-confidence";
import { getModerationQueuePriorityScore } from "@/lib/events/moderation-queue";
import {
  calculateModerationConfidenceScore,
  DUPLICATE_CONFIDENCE_MULTIPLIER,
  formatConfidenceScore,
  MISSING_IMAGE_CONFIDENCE_PENALTY,
  normalizeConfidencePayload,
  normalizeConfidenceScore,
} from "@/lib/utils/confidence";
import {
  DEFAULT_MODERATION_VISIBLE_LIMIT,
  MODERATION_QUEUE_FETCH_LIMIT,
  VERIFIED_APPROVAL_NOTE,
  buildVerifiedApprovalNote,
  getModerationReviewDecision,
  selectVisibleModerationEvents,
} from "@/lib/events/moderation-view";

type EventStatus = "pending" | "approved" | "rejected";
type PromotionTier = "featured" | "promoted";
type PromotionTierSelection = PromotionTier | "none";
type ModerationSortMode =
  | "queue_priority"
  | "newest"
  | "updated"
  | "event_date"
  | "confidence_desc"
  | "confidence_asc";
type ModerationFilterMode =
  | "all"
  | "unique_pending"
  | "issues"
  | "suspected_duplicates"
  | "suspicious_year"
  | "low_confidence"
  | "fallback_title"
  | "missing_image"
  | "missing_time";
type ConfidenceFilterMode = "all" | "high" | "medium" | "low" | "missing";

type PendingUniquenessDisposition =
  | "unique"
  | "duplicate"
  | "ambiguous"
  | "ineligible"
  | "indeterminate";

type PendingUniqueness = {
  id: string;
  expectedUpdatedAt: number;
  disposition: PendingUniquenessDisposition;
  reason: string;
  conflictIds: string[];
};

type ModerationEvent = {
  id: string;
  title: string;
  date: string;
  time: string | null;
  timeSource: EventTimeSource;
  timeEvidenceText: string | null;
  timeConfidence: number;
  timeStatus: EventTimeStatus;
  venue: string;
  artists: string[];
  artistDisplayCredits?: string[];
  description: string | null;
  imageUrl: string | null;
  instagramPostUrl: string | null;
  ticketPrice: string | null;
  eventType: string;
  sourceCaption: string | null;
  sourcePostedAt: string | null;
  rawExtractionJson: string | null;
  normalizedFieldsJson: string | null;
  promotionTier: PromotionTier | null;
  promotionStart: string | null;
  promotionEnd: string | null;
  promotionPriority: number | null;
  moderation: {
    status: EventStatus;
    reviewedAt: number | null;
    reviewedBy: string | null;
    moderationNote: string | null;
  };
  pendingUniqueness: PendingUniqueness | null;
  automaticApproval?: AutomaticApprovalHoldView | null;
  createdAt: number;
  updatedAt: number;
};

type EventsResponse = {
  status: EventStatus;
  events: ModerationEvent[];
  eventListComplete?: boolean;
  pendingUniquenessComplete?: boolean;
  duplicateContextEvents?: ModerationEvent[];
  duplicateContextDegraded?: boolean;
  duplicateContextTruncated?: boolean;
  error?: string;
};

type UniqueApprovalResponse = {
  ok?: boolean;
  complete?: boolean;
  reviewedCount?: number;
  minimumConfidence?: number | null;
  confidenceEligibleCount?: number;
  belowConfidenceCount?: number;
  approvedCount?: number;
  skippedDuringApprovalCount?: number;
  dispositionCounts?: Record<PendingUniquenessDisposition, number>;
  error?: string;
};

type PromotionPatch = {
  promotionEnd: string | null;
  promotionPriority: string | null;
  promotionStart: string | null;
  promotionTier: PromotionTierSelection;
};

type MasterReviewCandidateEvent = {
  id: string;
  title: string;
  date: string;
  time: string | null;
  venue: string;
  artists: string[];
  description: string | null;
  imageUrl: string | null;
  ticketPrice: string | null;
  eventType: string;
  updatedAt: number;
};

type MasterReviewPrimaryPatch = {
  title: string;
  date: string;
  time: string;
  venue: string;
  artists: string[];
  description: string;
  ticketPrice: string;
  eventType: string;
  imageUrl: string;
};

type MasterReviewGroup = {
  groupId: string;
  confidence: number | null;
  reasoning: string;
  recommendedAction: "merge_delete" | "delete_only";
  primaryEventId: string;
  duplicateEventIds: string[];
  primaryPatch: MasterReviewPrimaryPatch;
  candidateEvents: MasterReviewCandidateEvent[];
};

type MasterReviewSkippedGroup = {
  groupId: string;
  reasonCode: string;
  reasoning: string;
  candidateEventIds: string[];
  candidateEvents: MasterReviewCandidateEvent[];
};

type MasterReviewResponse = {
  overview: string;
  activeEventCount: number;
  candidateGroupCount: number;
  generatedAt: string;
  reviewGroups: MasterReviewGroup[];
  skippedGroups: MasterReviewSkippedGroup[];
  error?: string;
};

type FieldConfirmationRow = {
  key: string;
  label: string;
  value: string;
  details: {
    confidence: number | null;
    foundIn: string[];
    evidence: string | null;
    evidenceSnippets: Array<{
      source: string;
      text: string;
    }>;
    notes: string | null;
  } | null;
};

type DecoratedEvent = ModerationEvent & {
  artistDisplayCredits: string[];
  normalizedFields: Record<string, unknown> | null;
  rawExtraction: Record<string, unknown> | null;
  rawExtractedDateText: string | null;
  normalizedFinalDate: string | null;
  yearSelectionReason: string | null;
  hasSuspiciousYear: boolean;
  baseConfidenceScore: number | null;
  confidenceScore: number | null;
  titleUsedFallback: boolean;
  missingImage: boolean;
  allowMissingImage: boolean;
  missingTime: boolean;
  moderationPendingReasons: string[];
  moderationSignals: string[];
  queuePriorityScore: number;
  hasIssues: boolean;
  suspectedDuplicateIds: string[];
  suspectedDuplicateCount: number;
  hasResolvedDuplicate: boolean;
  fieldConfirmationRows: FieldConfirmationRow[];
  extractionScorecard: Record<string, unknown> | null;
  searchText: string;
  duplicateDateKey: string | null;
  duplicateVenueText: string;
  duplicateTitleText: string;
  duplicateArtistText: string;
  duplicateDescriptionText: string;
};

const STATUS_OPTIONS: EventStatus[] = ["pending", "approved", "rejected"];
const UNIQUE_BULK_APPROVE_ACTION_ID = "__unique_bulk_approve__";
const HIGH_CONFIDENCE_FILTER_MIN = 0.8;
const HIGH_CONFIDENCE_FILTER_LABEL =
  `${HIGH_CONFIDENCE_FILTER_MIN.toFixed(2)}+`;
const SERBIAN_CYRILLIC_TO_LATIN: Record<string, string> = {
  а: "a",
  б: "b",
  в: "v",
  г: "g",
  д: "d",
  ђ: "dj",
  е: "e",
  ж: "z",
  з: "z",
  и: "i",
  ј: "j",
  к: "k",
  л: "l",
  љ: "lj",
  м: "m",
  н: "n",
  њ: "nj",
  о: "o",
  п: "p",
  р: "r",
  с: "s",
  т: "t",
  ћ: "c",
  у: "u",
  ф: "f",
  х: "h",
  ц: "c",
  ч: "c",
  џ: "dz",
  ш: "s",
};
const SERBIAN_LATIN_TO_ASCII: Record<string, string> = {
  đ: "dj",
  č: "c",
  ć: "c",
  ž: "z",
  š: "s",
};
const DUPLICATE_VENUE_STOP_WORDS = new Set([
  "beograd",
  "belgrade",
  "club",
  "klub",
  "dom",
  "kulture",
  "serbia",
  "srbija",
]);
const DUPLICATE_TEXT_STOP_WORDS = new Set([
  "belgrade",
  "beograd",
  "serbia",
  "srbija",
  "event",
  "party",
  "concert",
  "live",
  "music",
  "night",
  "official",
  "ulaz",
  "slobodan",
  "free",
  "entry",
]);

function prettyJson(value: string | null): string {
  if (!value) {
    return "(none)";
  }
  try {
    return JSON.stringify(normalizeConfidencePayload(JSON.parse(value)), null, 2);
  } catch {
    return value;
  }
}

function parseJsonObject(value: string | null): Record<string, unknown> | null {
  if (!value) {
    return null;
  }
  try {
    const parsed = JSON.parse(value) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function readStringField(record: Record<string, unknown> | null, key: string): string | null {
  const value = record?.[key];
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function readBooleanField(record: Record<string, unknown> | null, key: string): boolean {
  return record?.[key] === true;
}

function readObjectField(
  record: Record<string, unknown> | null,
  key: string,
): Record<string, unknown> | null {
  const value = record?.[key];
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function readStringArrayField(record: Record<string, unknown> | null, key: string): string[] {
  const value = record?.[key];
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter(
    (item): item is string => typeof item === "string" && item.trim().length > 0,
  );
}

function readNumberOrStringField(
  record: Record<string, unknown> | null,
  key: string,
): string | number | null {
  const value = record?.[key];
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim().length > 0) {
    return value;
  }
  return null;
}

function readFieldConfirmationEntry(
  record: Record<string, unknown> | null,
  key: string,
): {
  confidence: number | null;
  foundIn: string[];
  evidence: string | null;
  evidenceSnippets: Array<{
    source: string;
    text: string;
  }>;
  notes: string | null;
} | null {
  const entry = readObjectField(record, key);
  if (!entry) {
    return null;
  }
  return {
    confidence: normalizeConfidenceScore(readNumberOrStringField(entry, "confidence")),
    foundIn: readStringArrayField(entry, "found_in"),
    evidence: readStringField(entry, "evidence"),
    evidenceSnippets: Array.isArray(entry.evidence_snippets)
      ? entry.evidence_snippets
          .map((snippet) =>
            snippet && typeof snippet === "object" && !Array.isArray(snippet)
              ? {
                  source: readStringField(snippet as Record<string, unknown>, "source") ?? "unknown",
                  text: readStringField(snippet as Record<string, unknown>, "text") ?? "",
                }
              : null,
          )
          .filter(
            (snippet): snippet is { source: string; text: string } =>
              Boolean(snippet && snippet.text.length > 0),
          )
      : [],
    notes: readStringField(entry, "notes"),
  };
}

function normalizeSearchText(value: string): string {
  return value.toLowerCase().trim();
}

function normalizeComparisonText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[đčćžš]/g, (character) => {
      return SERBIAN_LATIN_TO_ASCII[character] ?? character;
    })
    .replace(/[\u0400-\u04ff]/g, (character) => {
      return SERBIAN_CYRILLIC_TO_LATIN[character] ?? character;
    })
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function getSimilarityRatio(
  left: string,
  right: string,
  stopWords: Set<string>,
): number {
  if (!left || !right) {
    return 0;
  }

  const leftTokens = [
    ...new Set(
      left
        .split(" ")
        .filter((token) => token.length > 1 && !stopWords.has(token)),
    ),
  ];
  const rightTokens = [
    ...new Set(
      right
        .split(" ")
        .filter((token) => token.length > 1 && !stopWords.has(token)),
    ),
  ];
  if (leftTokens.length === 0 || rightTokens.length === 0) {
    return 0;
  }

  const rightTokenSet = new Set(rightTokens);
  let sharedCount = 0;
  for (const token of leftTokens) {
    if (rightTokenSet.has(token)) {
      sharedCount += 1;
    }
  }

  return sharedCount / Math.min(leftTokens.length, rightTokens.length);
}

function areSimilarVenues(left: string, right: string): boolean {
  if (!left || !right) {
    return false;
  }
  if (left === right) {
    return true;
  }
  if (left.includes(right) || right.includes(left)) {
    return true;
  }
  return getSimilarityRatio(left, right, DUPLICATE_VENUE_STOP_WORDS) >= 0.72;
}

function areSimilarDuplicateTexts(left: string, right: string): boolean {
  if (!left || !right) {
    return false;
  }
  if (left === right) {
    return true;
  }

  const shorterLength = Math.min(left.length, right.length);
  if (shorterLength >= 24 && (left.includes(right) || right.includes(left))) {
    return true;
  }

  return getSimilarityRatio(left, right, DUPLICATE_TEXT_STOP_WORDS) >= 0.6;
}

function areSuspectedDuplicateEvents(left: DecoratedEvent, right: DecoratedEvent): boolean {
  if (!left.duplicateDateKey || left.duplicateDateKey !== right.duplicateDateKey) {
    return false;
  }
  if (!areSimilarVenues(left.duplicateVenueText, right.duplicateVenueText)) {
    return false;
  }

  if (
    areSimilarDuplicateTexts(left.duplicateTitleText, right.duplicateTitleText) ||
    areSimilarDuplicateTexts(left.duplicateArtistText, right.duplicateArtistText) ||
    areSimilarDuplicateTexts(left.duplicateDescriptionText, right.duplicateDescriptionText)
  ) {
    return true;
  }

  return (
    (left.missingTime && right.missingTime) ||
    left.titleUsedFallback ||
    right.titleUsedFallback
  );
}

function attachSuspectedDuplicateGroups(events: DecoratedEvent[]): DecoratedEvent[] {
  const adjacentIds = new Map<string, Set<string>>();
  const eventsById = new Map(events.map((event) => [event.id, event] as const));
  for (const event of events) {
    adjacentIds.set(event.id, new Set());
  }

  for (let leftIndex = 0; leftIndex < events.length; leftIndex += 1) {
    const left = events[leftIndex];
    for (let rightIndex = leftIndex + 1; rightIndex < events.length; rightIndex += 1) {
      const right = events[rightIndex];
      if (!areSuspectedDuplicateEvents(left, right)) {
        continue;
      }
      adjacentIds.get(left.id)?.add(right.id);
      adjacentIds.get(right.id)?.add(left.id);
    }
  }

  return events.map((event) => {
    const suspectedDuplicateIds = [...(adjacentIds.get(event.id) ?? [])];
    const hasResolvedDuplicate =
      event.moderation.status === "pending" &&
      suspectedDuplicateIds.some((id) => {
        const duplicate = eventsById.get(id);
        return duplicate ? duplicate.moderation.status !== "pending" : false;
      });
    const confidenceScore = hasResolvedDuplicate
      ? 0
      : calculateModerationConfidenceScore(event.baseConfidenceScore, {
          hasSuspectedDuplicates: suspectedDuplicateIds.length > 0,
          missingImage: event.missingImage,
          allowMissingImage: event.allowMissingImage,
        });
    const lowConfidence = confidenceScore !== null && confidenceScore < 0.7;
    const queuePriorityScore = getModerationQueuePriorityScore({
      confidenceScore,
      titleUsedFallback: event.titleUsedFallback,
      missingImage: event.missingImage,
      allowMissingImage: event.allowMissingImage,
      missingTime: event.missingTime,
      hasSuspiciousYear: event.hasSuspiciousYear,
      suspectedDuplicateCount: suspectedDuplicateIds.length,
      hasResolvedDuplicate,
    });
    return {
      ...event,
      confidenceScore,
      queuePriorityScore,
      suspectedDuplicateIds,
      suspectedDuplicateCount: suspectedDuplicateIds.length,
      hasResolvedDuplicate,
      hasIssues:
        event.hasSuspiciousYear ||
        event.titleUsedFallback ||
        lowConfidence ||
        (event.missingImage && !event.allowMissingImage) ||
        suspectedDuplicateIds.length > 0,
    };
  });
}

function formatDateTime(value: number | null): string {
  if (!value) {
    return "(none)";
  }
  return new Date(value).toLocaleString();
}

function formatIsoDateTime(value: string): string {
  return new Date(value).toLocaleString();
}

function buildMasterReviewPatchRows(group: MasterReviewGroup) {
  const primaryEvent =
    group.candidateEvents.find((event) => event.id === group.primaryEventId) ?? null;
  if (!primaryEvent) {
    return [];
  }

  const rows: Array<{ label: string; current: string; suggested: string }> = [];
  const maybePushRow = (label: string, current: string, suggested: string) => {
    if (!suggested || suggested === current) {
      return;
    }
    rows.push({
      label,
      current: current || "(empty)",
      suggested,
    });
  };

  maybePushRow("Title", primaryEvent.title, group.primaryPatch.title);
  maybePushRow("Date", primaryEvent.date, group.primaryPatch.date);
  maybePushRow("Time", primaryEvent.time ?? "", group.primaryPatch.time);
  maybePushRow("Venue", primaryEvent.venue, group.primaryPatch.venue);
  maybePushRow(
    "Artists",
    primaryEvent.artists.join(", "),
    group.primaryPatch.artists.join(", "),
  );
  maybePushRow("Description", primaryEvent.description ?? "", group.primaryPatch.description);
  maybePushRow("Ticket price", primaryEvent.ticketPrice ?? "", group.primaryPatch.ticketPrice);
  maybePushRow("Event type", primaryEvent.eventType, group.primaryPatch.eventType);
  maybePushRow("Image URL", primaryEvent.imageUrl ?? "", group.primaryPatch.imageUrl);

  return rows;
}

function buildFieldConfirmationRows(
  event: ModerationEvent,
  normalizedFields: Record<string, unknown> | null,
  rawExtraction: Record<string, unknown> | null,
  artistDisplayCredits: string[],
): FieldConfirmationRow[] {
  const fieldConfirmation =
    readObjectField(normalizedFields, "fieldConfirmation") ??
    readObjectField(rawExtraction, "field_confirmation");
  const extractedCity =
    readStringField(normalizedFields, "city") ?? readStringField(rawExtraction, "city");
  const extractedCountry =
    readStringField(normalizedFields, "country") ?? readStringField(rawExtraction, "country");
  const locationValue = [extractedCity, extractedCountry]
    .filter((value): value is string => Boolean(value))
    .join(", ");
  const rawPrice = readStringField(rawExtraction, "price");
  const rawCurrency = readStringField(rawExtraction, "currency");
  const priceValue = event.ticketPrice ?? [rawPrice, rawCurrency]
    .filter((value): value is string => Boolean(value))
    .join(" ");
  const extractedArtists =
    artistDisplayCredits.length > 0 ? artistDisplayCredits : readStringArrayField(rawExtraction, "artists");

  return [
    {
      key: "title",
      label: "Title of event",
      value: event.title || readStringField(rawExtraction, "title") || "(none)",
    },
    {
      key: "location",
      label: "Location",
      value: locationValue || "(none)",
    },
    {
      key: "location_name",
      label: "Location name",
      value: event.venue || readStringField(rawExtraction, "venue") || "(none)",
    },
    {
      key: "price",
      label: "Price",
      value: priceValue || "(none)",
    },
    {
      key: "start_time",
      label: "Start time",
      value: event.time || readStringField(rawExtraction, "time") || "(none)",
    },
    {
      key: "short_description",
      label: "Short description",
      value: event.description || readStringField(rawExtraction, "description") || "(none)",
    },
    {
      key: "artists",
      label: "Artists",
      value: extractedArtists.length > 0 ? extractedArtists.join(", ") : "(none)",
    },
  ].map((row) => ({
    ...row,
    details: readFieldConfirmationEntry(fieldConfirmation, row.key),
  }));
}

function decorateEvent(event: ModerationEvent): DecoratedEvent {
  const normalizedFields = parseJsonObject(event.normalizedFieldsJson);
  const rawExtraction = parseJsonObject(event.rawExtractionJson);
  const baseConfidenceScore = getPersistedBaseConfidenceScore({
    normalizedFields,
    rawExtraction,
  });
  const missingImage = !event.imageUrl;
  const allowMissingImage = readBooleanField(normalizedFields, "moderationAllowMissingImage");
  const confidenceScore = getPersistedModerationConfidenceScore({
    normalizedFields,
    rawExtraction,
    hasImage: !missingImage,
  });
  const hasSuspiciousYear = readBooleanField(normalizedFields, "dateSuspiciousYear");
  const titleUsedFallback = readBooleanField(normalizedFields, "titleUsedFallback");
  const missingTime = !event.time;
  const lowConfidence = confidenceScore !== null && confidenceScore < 0.7;
  const moderationPendingReasons = readStringArrayField(
    normalizedFields,
    "moderationPendingReasons",
  );
  const moderationSignals = readStringArrayField(normalizedFields, "moderationSignals");
  const queuePriorityScore = getModerationQueuePriorityScore({
    confidenceScore,
    titleUsedFallback,
    missingImage,
    allowMissingImage,
    missingTime,
    hasSuspiciousYear,
    suspectedDuplicateCount: 0,
    hasResolvedDuplicate: false,
  });
  const artistDisplayCredits = event.artistDisplayCredits ?? event.artists;
  const fieldConfirmationRows = buildFieldConfirmationRows(
    event,
    normalizedFields,
    rawExtraction,
    artistDisplayCredits,
  );

  return {
    ...event,
    artistDisplayCredits,
    normalizedFields,
    rawExtraction,
    rawExtractedDateText:
      readStringField(normalizedFields, "rawExtractedDateText") ??
      readStringField(rawExtraction, "date"),
    normalizedFinalDate: readStringField(normalizedFields, "normalizedDate") ?? event.date,
    yearSelectionReason: readStringField(normalizedFields, "dateYearSelectionReason"),
    hasSuspiciousYear,
    baseConfidenceScore,
    confidenceScore,
    titleUsedFallback,
    missingImage,
    allowMissingImage,
    missingTime,
    moderationPendingReasons,
    moderationSignals,
    queuePriorityScore,
    hasIssues: hasSuspiciousYear || titleUsedFallback || lowConfidence || (missingImage && !allowMissingImage),
    suspectedDuplicateIds: [],
    suspectedDuplicateCount: 0,
    hasResolvedDuplicate: false,
    fieldConfirmationRows,
    extractionScorecard: readObjectField(normalizedFields, "extractionScorecard"),
    searchText: normalizeSearchText(
      [
        event.title,
        event.venue,
        event.eventType,
        event.description ?? "",
        event.sourceCaption ?? "",
        event.artists.join(" "),
      ].join(" "),
    ),
    duplicateDateKey: readStringField(normalizedFields, "normalizedDate") ?? event.date,
    duplicateVenueText: normalizeComparisonText(
      [
        event.venue,
        readStringField(normalizedFields, "normalizedVenue") ?? "",
        readStringField(normalizedFields, "locationName") ?? "",
      ].join(" "),
    ),
    duplicateTitleText: normalizeComparisonText(
      [event.title, event.artists.join(" ")].join(" "),
    ),
    duplicateArtistText: normalizeComparisonText(event.artists.join(" ")),
    duplicateDescriptionText: normalizeComparisonText(
      [event.description ?? "", event.sourceCaption ?? ""].join(" "),
    ),
  };
}

function PromotionControls({
  disabled,
  event,
  onSave,
}: {
  disabled: boolean;
  event: ModerationEvent;
  onSave: (eventId: string, patch: PromotionPatch) => Promise<void>;
}) {
  const [tier, setTier] = useState<PromotionTierSelection>(event.promotionTier ?? "none");
  const [start, setStart] = useState(event.promotionStart ?? "");
  const [end, setEnd] = useState(event.promotionEnd ?? "");
  const [priority, setPriority] = useState(
    event.promotionPriority === null ? "" : String(event.promotionPriority),
  );
  const fieldsDisabled = disabled || tier === "none";

  useEffect(() => {
    setTier(event.promotionTier ?? "none");
    setStart(event.promotionStart ?? "");
    setEnd(event.promotionEnd ?? "");
    setPriority(event.promotionPriority === null ? "" : String(event.promotionPriority));
  }, [event.id, event.promotionEnd, event.promotionPriority, event.promotionStart, event.promotionTier]);

  return (
    <form
      className="w-full rounded-2xl border border-border bg-card/70 p-3"
      onSubmit={(submitEvent) => {
        submitEvent.preventDefault();
        void onSave(event.id, {
          promotionEnd: tier === "none" ? null : end || null,
          promotionPriority: tier === "none" ? null : priority || null,
          promotionStart: tier === "none" ? null : start || null,
          promotionTier: tier,
        });
      }}
    >
      <div className="flex flex-col gap-2 lg:flex-row lg:items-end">
        <label className="field-label flex-1">
          Promotion
          <select
            className="input-control h-10 rounded-xl text-sm"
            disabled={disabled}
            onChange={(changeEvent) =>
              setTier(changeEvent.target.value as PromotionTierSelection)
            }
            value={tier}
          >
            <option value="none">None</option>
            <option value="featured">Featured</option>
            <option value="promoted">Promoted</option>
          </select>
        </label>
        <label className="field-label flex-1">
          Start
          <input
            className="input-control h-10 rounded-xl text-sm"
            disabled={fieldsDisabled}
            onChange={(changeEvent) => setStart(changeEvent.target.value)}
            type="date"
            value={start}
          />
        </label>
        <label className="field-label flex-1">
          End
          <input
            className="input-control h-10 rounded-xl text-sm"
            disabled={fieldsDisabled}
            onChange={(changeEvent) => setEnd(changeEvent.target.value)}
            type="date"
            value={end}
          />
        </label>
        <label className="field-label w-full lg:w-32">
          Priority
          <input
            className="input-control h-10 rounded-xl text-sm"
            disabled={fieldsDisabled}
            inputMode="numeric"
            onChange={(changeEvent) => setPriority(changeEvent.target.value)}
            placeholder="0"
            type="number"
            value={priority}
          />
        </label>
        <button
          className="rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:cursor-not-allowed disabled:opacity-60"
          disabled={disabled}
          type="submit"
        >
          Save placement
        </button>
      </div>
    </form>
  );
}

async function readModerationResponse<T>(response: Response, failureMessage: string): Promise<T> {
  if (
    response.redirected || response.type === "opaqueredirect" ||
    !response.headers.get("content-type")?.toLowerCase().includes("application/json")
  ) {
    throw new Error(failureMessage);
  }
  try {
    return await response.json() as T;
  } catch {
    throw new Error(failureMessage);
  }
}

export function ModerationDashboard() {
  const [status, setStatus] = useState<EventStatus>("pending");
  const [visibleLimit, setVisibleLimit] = useState(
    String(DEFAULT_MODERATION_VISIBLE_LIMIT),
  );
  const [events, setEvents] = useState<ModerationEvent[]>([]);
  const [eventListComplete, setEventListComplete] = useState(false);
  const [pendingUniquenessComplete, setPendingUniquenessComplete] =
    useState(false);
  const [duplicateContextEvents, setDuplicateContextEvents] = useState<ModerationEvent[]>([]);
  const [isDuplicateContextDegraded, setIsDuplicateContextDegraded] =
    useState(false);
  const [isDuplicateContextTruncated, setIsDuplicateContextTruncated] =
    useState(false);
  const [hasLoadedQueue, setHasLoadedQueue] = useState(false);
  const [masterReview, setMasterReview] = useState<MasterReviewResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isMasterReviewLoading, setIsMasterReviewLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionInFlightFor, setActionInFlightFor] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [sortMode, setSortMode] = useState<ModerationSortMode>("event_date");
  const [reviewView, setReviewView] = useState<"ready" | "needs_review" | "duplicates" | "all">("all");
  const [includePast, setIncludePast] = useState(false);
  const [filterMode, setFilterMode] = useState<ModerationFilterMode>("all");
  const [confidenceFilter, setConfidenceFilter] =
    useState<ConfidenceFilterMode>("all");
  const [uniqueApprovalNote, setUniqueApprovalNote] = useState("");
  const [uniqueApprovalResult, setUniqueApprovalResult] = useState<string | null>(
    null,
  );
  const [isUniqueApprovalConfirmationOpen, setIsUniqueApprovalConfirmationOpen] = useState(false);
  const uniqueApprovalPhaseRef = useRef<"idle" | "confirming" | "submitting">("idle");
  const fetchRequestGenerationRef = useRef(0);
  const fetchAbortControllerRef = useRef<AbortController | null>(null);

  const emptyStateLabel = useMemo(() => {
    if (status === "pending") return includePast ? "No pending events for moderation." : "No pending events for today or later.";
    if (status === "approved") return "No approved events found.";
    return "No rejected events found.";
  }, [status, includePast]);

  const fetchEvents = useCallback(async () => {
    const requestGeneration = fetchRequestGenerationRef.current + 1;
    fetchRequestGenerationRef.current = requestGeneration;
    fetchAbortControllerRef.current?.abort();
    const requestController = new AbortController();
    fetchAbortControllerRef.current = requestController;
    const isCurrentRequest = () =>
      fetchRequestGenerationRef.current === requestGeneration &&
      !requestController.signal.aborted;

    setIsLoading(true);
    setHasLoadedQueue(false);
    setError(null);
    setUniqueApprovalResult(null);
    setEvents([]);
    setEventListComplete(false);
    setPendingUniquenessComplete(false);
    setDuplicateContextEvents([]);
    setIsDuplicateContextDegraded(false);
    setIsDuplicateContextTruncated(false);
    try {
      const response = await fetch(
        `/api/admin/events?status=${status}&limit=${MODERATION_QUEUE_FETCH_LIMIT}&duplicateContext=1${status === "pending" && !includePast ? "&scope=upcoming" : ""}`,
        {
          cache: "no-store",
          signal: requestController.signal,
        },
      );
      const payload = await readModerationResponse<EventsResponse>(
        response,
        "The moderation queue could not be loaded. Refresh the queue; sign in again if needed.",
      );
      if (!isCurrentRequest()) {
        return false;
      }
      if (!response.ok || !Array.isArray(payload.events)) {
        throw new Error(payload.error ?? "Failed to load moderation events.");
      }
      setEvents(payload.events);
      setEventListComplete(payload.eventListComplete === true);
      setPendingUniquenessComplete(
        status === "pending" && payload.pendingUniquenessComplete === true,
      );
      setDuplicateContextEvents(payload.duplicateContextEvents ?? payload.events);
      setIsDuplicateContextDegraded(payload.duplicateContextDegraded === true);
      setIsDuplicateContextTruncated(payload.duplicateContextTruncated === true);
      setHasLoadedQueue(true);
      return true;
    } catch (caughtError) {
      if (!isCurrentRequest()) {
        return false;
      }
      setError(
        caughtError instanceof Error && !(caughtError instanceof TypeError)
          ? caughtError.message
          : "The moderation queue could not be loaded. Refresh the queue; sign in again if needed.",
      );
      setEvents([]);
      setHasLoadedQueue(false);
      setEventListComplete(false);
      setPendingUniquenessComplete(false);
      setDuplicateContextEvents([]);
      setIsDuplicateContextDegraded(false);
      setIsDuplicateContextTruncated(false);
      return false;
    } finally {
      if (isCurrentRequest()) {
        fetchAbortControllerRef.current = null;
        setIsLoading(false);
      }
    }
  }, [status, includePast]);

  useEffect(() => {
    void fetchEvents();
    return () => {
      fetchAbortControllerRef.current?.abort();
    };
  }, [fetchEvents]);

  useEffect(() => {
    if (status !== "approved") {
      setMasterReview(null);
      setIsMasterReviewLoading(false);
    }
  }, [status]);

  useEffect(() => {
    if (status !== "pending" && filterMode === "unique_pending") {
      setFilterMode("all");
    }
  }, [filterMode, status]);

  async function updateStatus(eventId: string, nextStatus: "approved" | "rejected") {
    const moderationNote =
      window.prompt(
        nextStatus === "approved"
          ? "Approval note (required; describe the source evidence and duplicate check):"
          : "Optional rejection note:",
        "",
      )?.trim() || undefined;
    if (nextStatus === "approved" && (moderationNote?.length ?? 0) < 20) {
      setError("Approval requires a note of at least 20 characters.");
      return;
    }

    setActionInFlightFor(eventId);
    setError(null);

    try {
      const reviewedEvent = events.find((event) => event.id === eventId);
      if (!reviewedEvent || !Number.isSafeInteger(reviewedEvent.updatedAt)) {
        throw new Error("The reviewed event version is unavailable. Refresh and try again.");
      }
      const response = await fetch("/api/admin/events/moderate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          eventId,
          expectedUpdatedAt: reviewedEvent.updatedAt,
          status: nextStatus,
          moderationNote,
        }),
      });
      const payload = (await response.json()) as { error?: string };
      if (!response.ok) {
        if (response.status === 409) {
          await fetchEvents();
        }
        throw new Error(payload.error ?? "Failed to update event moderation.");
      }

      await fetchEvents();
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Unknown moderation update error.",
      );
    } finally {
      setActionInFlightFor(null);
    }
  }

  async function copyText(value: string, label: string) {
    if (!value) {
      setError(`No ${label.toLowerCase()} available to copy.`);
      return;
    }
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      setError(`Failed to copy ${label.toLowerCase()}.`);
    }
  }

  const decoratedDuplicateContextEvents = useMemo(() => {
    const eventMap = new Map<string, ModerationEvent>();
    for (const event of duplicateContextEvents) {
      eventMap.set(event.id, event);
    }
    for (const event of events) {
      eventMap.set(event.id, event);
    }

    return attachSuspectedDuplicateGroups(
      [...eventMap.values()].map((event) => decorateEvent(event)),
    );
  }, [duplicateContextEvents, events]);
  const decoratedEvents = useMemo(() => {
    const decoratedById = new Map(
      decoratedDuplicateContextEvents.map((event) => [event.id, event] as const),
    );

    return events
      .map((event) => decoratedById.get(event.id))
      .filter((event): event is DecoratedEvent => Boolean(event));
  }, [decoratedDuplicateContextEvents, events]);
  const decoratedEventById = useMemo(
    () =>
      new Map(
        decoratedDuplicateContextEvents.map((event) => [event.id, event] as const),
      ),
    [decoratedDuplicateContextEvents],
  );

  const filteredEvents = useMemo(() => {
    const query = normalizeSearchText(searchQuery);
    const next = decoratedEvents.filter((event) => {
      if (status === "pending" && reviewView !== "all" &&
          getModerationReviewDecision(event).group !== reviewView) return false;
      if (query && !event.searchText.includes(query)) {
        return false;
      }
      if (
        filterMode === "unique_pending" &&
        getModerationReviewDecision(event).group !== "ready"
      ) {
        return false;
      }
      if (filterMode === "issues" && !event.hasIssues) {
        return false;
      }
      if (
        filterMode === "suspected_duplicates" &&
        event.suspectedDuplicateCount === 0
      ) {
        return false;
      }
      if (filterMode === "suspicious_year" && !event.hasSuspiciousYear) {
        return false;
      }
      if (
        filterMode === "low_confidence" &&
        !(event.confidenceScore !== null && event.confidenceScore < 0.7)
      ) {
        return false;
      }
      if (filterMode === "fallback_title" && !event.titleUsedFallback) {
        return false;
      }
      if (filterMode === "missing_image" && !event.missingImage) {
        return false;
      }
      if (filterMode === "missing_time" && !event.missingTime) {
        return false;
      }
      if (
        confidenceFilter === "high" &&
        !(
          event.confidenceScore !== null &&
          event.confidenceScore >= HIGH_CONFIDENCE_FILTER_MIN
        )
      ) {
        return false;
      }
      if (
        confidenceFilter === "medium" &&
        !(
          event.confidenceScore !== null &&
          event.confidenceScore >= 0.7 &&
          event.confidenceScore < HIGH_CONFIDENCE_FILTER_MIN
        )
      ) {
        return false;
      }
      if (
        confidenceFilter === "low" &&
        !(event.confidenceScore !== null && event.confidenceScore < 0.7)
      ) {
        return false;
      }
      if (confidenceFilter === "missing" && event.confidenceScore !== null) {
        return false;
      }
      return true;
    });

    next.sort((left, right) => {
      if (sortMode === "queue_priority") {
        const priorityDelta = right.queuePriorityScore - left.queuePriorityScore;
        if (priorityDelta !== 0) {
          return priorityDelta;
        }
        return right.updatedAt - left.updatedAt;
      }
      if (sortMode === "event_date") {
        return (left.normalizedFinalDate ?? left.date).localeCompare(
          right.normalizedFinalDate ?? right.date,
        );
      }
      if (sortMode === "confidence_desc") {
        return (right.confidenceScore ?? Number.NEGATIVE_INFINITY) -
          (left.confidenceScore ?? Number.NEGATIVE_INFINITY);
      }
      if (sortMode === "confidence_asc") {
        return (left.confidenceScore ?? Number.POSITIVE_INFINITY) -
          (right.confidenceScore ?? Number.POSITIVE_INFINITY);
      }
      if (sortMode === "updated") {
        return right.updatedAt - left.updatedAt;
      }
      return right.createdAt - left.createdAt;
    });

    return next;
  }, [confidenceFilter, decoratedEvents, filterMode, reviewView, searchQuery, sortMode, status]);

  const uniquePendingEvents = useMemo(
    () =>
      decoratedEvents.filter(
        (event) => getModerationReviewDecision(event).group === "ready",
      ),
    [decoratedEvents],
  );

  const visibleEvents = useMemo(() => {
    return selectVisibleModerationEvents(filteredEvents, visibleLimit);
  }, [filteredEvents, visibleLimit]);

  const isAnyActionInFlight = actionInFlightFor !== null || isUniqueApprovalConfirmationOpen;

  function requestUniquePendingApproval() {
    if (uniqueApprovalPhaseRef.current !== "idle" || isAnyActionInFlight || isLoading ||
        !hasLoadedQueue || status !== "pending") return;
    uniqueApprovalPhaseRef.current = "confirming";
    setIsUniqueApprovalConfirmationOpen(true);
    setError(null);
    setUniqueApprovalResult(null);
  }

  function cancelUniquePendingApproval() {
    if (uniqueApprovalPhaseRef.current !== "confirming") return;
    uniqueApprovalPhaseRef.current = "idle";
    setIsUniqueApprovalConfirmationOpen(false);
  }

  async function approveUniquePendingEvents() {
    if (uniqueApprovalPhaseRef.current !== "confirming" || actionInFlightFor !== null ||
        isLoading || !hasLoadedQueue || status !== "pending") return;
    if (
      eventListComplete &&
      pendingUniquenessComplete &&
      uniquePendingEvents.length === 0
    ) {
      return;
    }
    const moderationNote = buildVerifiedApprovalNote(uniqueApprovalNote);
    if (moderationNote.length < 20 || moderationNote.length > 1_000) {
      setError("Unique approval requires a note of 20-1000 characters.");
      return;
    }

    const minimumConfidence = null;

    uniqueApprovalPhaseRef.current = "submitting";
    setIsUniqueApprovalConfirmationOpen(false);
    setActionInFlightFor(UNIQUE_BULK_APPROVE_ACTION_ID);
    setError(null);
    setUniqueApprovalResult(null);

    try {
      const response = await fetch("/api/admin/events/approve-unique-all", {
        method: "POST",
        redirect: "manual",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          moderationNote,
        }),
      });
      const payload = await readModerationResponse<UniqueApprovalResponse>(
        response,
        "Approval could not be confirmed. Refresh the queue; sign in again if needed.",
      );
      if (
        !response.ok ||
        payload.complete !== true ||
        !Number.isSafeInteger(payload.reviewedCount) ||
        !Number.isSafeInteger(payload.confidenceEligibleCount) ||
        !Number.isSafeInteger(payload.belowConfidenceCount) ||
        !Number.isSafeInteger(payload.approvedCount) ||
        !Number.isSafeInteger(payload.skippedDuringApprovalCount) ||
        !payload.dispositionCounts
      ) {
        throw new Error(
          payload.error ?? "Complete unique pending approval did not finish.",
        );
      }
      const reviewedCount = payload.reviewedCount as number;
      const confidenceEligibleCount = payload.confidenceEligibleCount as number;
      const belowConfidenceCount = payload.belowConfidenceCount as number;
      const approvedCount = payload.approvedCount as number;
      const skippedDuringApprovalCount = payload.skippedDuringApprovalCount as number;
      const dispositionCounts = payload.dispositionCounts as Record<
        PendingUniquenessDisposition,
        number
      >;
      if (
        payload.minimumConfidence !== minimumConfidence ||
        confidenceEligibleCount + belowConfidenceCount !== reviewedCount
      ) {
        throw new Error("Complete unique pending approval returned the wrong confidence scope.");
      }

      const refreshed = await fetchEvents();
      setUniqueApprovalResult(
        `Reviewed ${reviewedCount} pending records. Confidence did not limit approval. Approved ${approvedCount} server-verified unique event${
          approvedCount === 1 ? "" : "s"
        }. ${dispositionCounts.duplicate} duplicate, ${
          dispositionCounts.ambiguous
        } ambiguous, ${dispositionCounts.ineligible} ineligible, and ${
          dispositionCounts.indeterminate
        } indeterminate records remained pending; ${
          skippedDuringApprovalCount
        } changed during final approval and also remained pending.`,
      );
      if (!refreshed) {
        setError("Approval completed, but the queue could not be refreshed. Sign in again if needed, then refresh before approving more events.");
      }
    } catch (caughtError) {
      const refreshed = await fetchEvents();
      const failureMessage = caughtError instanceof Error &&
        !(caughtError instanceof TypeError) && !(caughtError instanceof SyntaxError)
        ? caughtError.message
        : "Approval could not be confirmed. Refresh the queue; sign in again if needed.";
      setError(
        `${failureMessage} ${refreshed
          ? "The queue was refreshed. Review its current state before trying again."
          : "The queue could not be refreshed. Sign in again if needed, then refresh it before approving."}`,
      );
    } finally {
      uniqueApprovalPhaseRef.current = "idle";
      setActionInFlightFor(null);
    }
  }

  async function approveReadyEvent(event: ModerationEvent) {
    if (uniqueApprovalPhaseRef.current !== "idle" || isAnyActionInFlight) return;
    if (getModerationReviewDecision(event).group !== "ready") return;
    uniqueApprovalPhaseRef.current = "submitting";
    setActionInFlightFor(event.id);
    setError(null);
    setUniqueApprovalResult(null);
    let successMessage: string | null = null;
    let failureMessage: string | null = null;
    try {
      const response = await fetch("/api/admin/events/approve-unique", {
        method: "POST",
        redirect: "manual",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          items: [{ eventId: event.id, expectedUpdatedAt: event.updatedAt }],
          moderationNote: buildVerifiedApprovalNote(uniqueApprovalNote),
        }),
      });
      const payload = await readModerationResponse<{
        error?: string; complete?: boolean; approvedIds?: string[];
        skipped?: Array<{ id: string; expectedUpdatedAt: number; disposition: string; reason: string }>;
      }>(response, "Approval could not be confirmed. Refresh the queue; sign in again if needed.");
      if (!response.ok || payload.complete !== true) {
        throw new Error(payload.error ?? "The server could not verify this approval.");
      }
      if (payload.approvedIds?.length === 1 && payload.approvedIds[0] === event.id && payload.skipped?.length === 0) {
        successMessage = `Approved ${event.title}.`;
      } else if (payload.approvedIds?.length === 0 && payload.skipped?.length === 1 &&
                 payload.skipped[0].id === event.id && payload.skipped[0].expectedUpdatedAt === event.updatedAt) {
        failureMessage = `Not approved. ${getModerationReviewDecision({ ...event, pendingUniqueness: payload.skipped[0] }).reason}`;
      } else {
        throw new Error("The approval response did not match the reviewed event.");
      }
    } catch (caughtError) {
      failureMessage = caughtError instanceof Error &&
        !(caughtError instanceof TypeError) && !(caughtError instanceof SyntaxError)
        ? caughtError.message
        : "Approval could not be confirmed. Refresh the queue; sign in again if needed.";
    } finally {
      const refreshed = await fetchEvents();
      if (successMessage) setUniqueApprovalResult(successMessage);
      if (failureMessage) {
        setError(`${failureMessage} ${refreshed
          ? "The queue was refreshed. Review its current state before trying again."
          : "The queue could not be refreshed. Sign in again if needed, then refresh it before approving."}`);
      } else if (!refreshed) {
        setError("Approval completed, but the queue could not be refreshed. Sign in again if needed, then refresh before approving more events.");
      }
      uniqueApprovalPhaseRef.current = "idle";
      setActionInFlightFor(null);
    }
  }

  async function removeApprovedEvent(eventId: string, title: string) {
    const confirmed = window.confirm(`Remove approved event "${title}"?`);
    if (!confirmed) {
      return;
    }

    setActionInFlightFor(eventId);
    setError(null);

    try {
      const reviewedEvent = events.find((event) => event.id === eventId);
      if (!reviewedEvent || !Number.isSafeInteger(reviewedEvent.updatedAt)) {
        throw new Error("The reviewed event version is unavailable. Refresh and try again.");
      }
      const response = await fetch("/api/admin/events/remove", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ eventId, expectedUpdatedAt: reviewedEvent.updatedAt }),
      });
      const payload = (await response.json()) as { error?: string };
      if (!response.ok) {
        if (response.status === 409) {
          await fetchEvents();
        }
        throw new Error(payload.error ?? "Failed to remove approved event.");
      }

      await fetchEvents();
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Unknown event removal error.",
      );
    } finally {
      setActionInFlightFor(null);
    }
  }

  async function updatePromotion(eventId: string, patch: PromotionPatch) {
    setActionInFlightFor(`promotion:${eventId}`);
    setError(null);

    try {
      const reviewedEvent = events.find((event) => event.id === eventId);
      if (!reviewedEvent || !Number.isSafeInteger(reviewedEvent.updatedAt)) {
        throw new Error("The reviewed event version is unavailable. Refresh and try again.");
      }
      const response = await fetch("/api/admin/events", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          eventId,
          expectedUpdatedAt: reviewedEvent.updatedAt,
          ...patch,
        }),
      });
      const payload = (await response.json()) as { error?: string };
      if (!response.ok) {
        if (response.status === 409) {
          await fetchEvents();
        }
        throw new Error(payload.error ?? "Failed to update promotion.");
      }

      await fetchEvents();
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Unknown promotion update error.",
      );
    } finally {
      setActionInFlightFor(null);
    }
  }

  async function runMasterReview() {
    setIsMasterReviewLoading(true);
    setError(null);

    try {
      const response = await fetch("/api/admin/events/master-review", {
        method: "POST",
      });
      const payload = (await response.json()) as MasterReviewResponse;
      if (!response.ok) {
        throw new Error(payload.error ?? "Failed to run AI master review.");
      }

      setMasterReview(payload);
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Unknown AI master review error.",
      );
    } finally {
      setIsMasterReviewLoading(false);
    }
  }

  async function applyMasterReviewGroup(group: MasterReviewGroup) {
    const confirmed = window.confirm(
      group.recommendedAction === "delete_only"
        ? `Delete ${group.duplicateEventIds.length} approved duplicate event${
            group.duplicateEventIds.length === 1 ? "" : "s"
          } from this AI review group?`
        : `Merge the suggested primary event and delete ${
            group.duplicateEventIds.length
          } approved duplicate event${group.duplicateEventIds.length === 1 ? "" : "s"}?`,
    );
    if (!confirmed) {
      return;
    }

    setActionInFlightFor(`master-review:${group.groupId}`);
    setError(null);

    try {
      const candidateById = new Map(group.candidateEvents.map((event) => [event.id, event]));
      const primaryEvent = candidateById.get(group.primaryEventId);
      const duplicateEvents = group.duplicateEventIds.map((id) => candidateById.get(id));
      if (
        !primaryEvent ||
        !Number.isSafeInteger(primaryEvent.updatedAt) ||
        duplicateEvents.some(
          (event) => !event || !Number.isSafeInteger(event.updatedAt),
        )
      ) {
        throw new Error("The master-review event versions are unavailable. Run the review again.");
      }
      const response = await fetch("/api/admin/events/master-review/apply", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          primaryEventId: group.primaryEventId,
          duplicateEventIds: group.duplicateEventIds,
          expectedPrimaryUpdatedAt: primaryEvent.updatedAt,
          expectedDuplicateVersions: duplicateEvents.map((event) => ({
            eventId: event!.id,
            expectedUpdatedAt: event!.updatedAt,
          })),
          primaryPatch: group.recommendedAction === "merge_delete" ? group.primaryPatch : {},
        }),
      });
      const payload = (await response.json()) as { error?: string };
      if (!response.ok) {
        if (response.status === 409) {
          await fetchEvents();
          await runMasterReview();
        }
        throw new Error(payload.error ?? "Failed to apply AI master review.");
      }

      setMasterReview((current) =>
        current
          ? {
              ...current,
              reviewGroups: current.reviewGroups.filter(
                (candidate) => candidate.groupId !== group.groupId,
              ),
            }
          : current,
      );
      await fetchEvents();
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Unknown AI master review apply error.",
      );
    } finally {
      setActionInFlightFor(null);
    }
  }

  const stats = useMemo(
    () => ({
      loaded: decoratedEvents.length,
      matching: filteredEvents.length,
      visible: visibleEvents.length,
      uniquePending: uniquePendingEvents.length,
      needsReview: decoratedEvents.filter((event) => getModerationReviewDecision(event).group === "needs_review").length,
      confirmedDuplicates: decoratedEvents.filter((event) => getModerationReviewDecision(event).group === "duplicates").length,
      issues: decoratedEvents.filter((event) => event.hasIssues).length,
      duplicates: decoratedEvents.filter((event) => event.suspectedDuplicateCount > 0).length,
      suspiciousYear: decoratedEvents.filter((event) => event.hasSuspiciousYear).length,
      fallbackTitle: decoratedEvents.filter((event) => event.titleUsedFallback).length,
      missingImage: decoratedEvents.filter((event) => event.missingImage).length,
    }),
    [
      decoratedEvents,
      filteredEvents.length,
      uniquePendingEvents.length,
      visibleEvents.length,
    ],
  );

  return (
    <section className="space-y-5 rounded-3xl border border-border bg-card p-5">
      <section className="space-y-4 rounded-2xl border border-border bg-background/70 p-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <h2 className="text-lg font-semibold">Review queue</h2>
            <p className="text-sm text-muted-foreground">
              Approve source-confirmed events, or review the evidence where a decision is still needed.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              className="rounded-xl border border-border px-4 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-60"
              disabled={isAnyActionInFlight}
              onClick={() => void fetchEvents()}
              type="button"
            >
              Refresh
            </button>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          {STATUS_OPTIONS.map((option) => (
            <button
              className={`rounded-full px-4 py-2 text-xs font-medium uppercase tracking-[0.22em] ${
                status === option
                  ? "bg-primary text-primary-foreground"
                  : "border border-border bg-background text-foreground"
              } disabled:cursor-not-allowed disabled:opacity-60`}
              disabled={isAnyActionInFlight}
              key={option}
              onClick={() => setStatus(option)}
              type="button"
            >
              {option}
            </button>
          ))}
        </div>

        {status === "pending" ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span className="text-muted-foreground">{includePast ? "All dates" : "Today and upcoming"}</span>
              <label className="inline-flex min-h-11 cursor-pointer items-center gap-2">
                <input type="checkbox" checked={includePast} disabled={isAnyActionInFlight}
                  onChange={event => setIncludePast(event.target.checked)} />
                Include past events
              </label>
            </div>
            <div aria-label="Pending review views" className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
              {([
                ["ready", "Ready to approve", stats.uniquePending],
                ["needs_review", "Needs review", stats.needsReview],
                ["duplicates", "Duplicates", stats.confirmedDuplicates],
                ["all", "All pending", stats.loaded],
              ] as const).map(([value, label, count]) => (
                <button
                  aria-pressed={reviewView === value}
                  className={`rounded-2xl border p-3 text-left ${reviewView === value ? "border-primary bg-primary/10" : "border-border bg-background"}`}
                  disabled={isAnyActionInFlight}
                  key={value}
                  onClick={() => setReviewView(value)}
                  type="button"
                >
                  <span className="block text-sm font-medium">{label}</span>
                  <span className="text-2xl font-semibold">{isLoading || !hasLoadedQueue ? "—" : count}</span>
                </button>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">Counts cover the loaded records. Similar listings and incomplete evidence stay available for review.</p>
            <div className="space-y-3 rounded-2xl border border-border bg-card p-4">
              <button
                className="rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:cursor-not-allowed disabled:opacity-60"
                disabled={isAnyActionInFlight || isLoading || !hasLoadedQueue ||
                  (eventListComplete && pendingUniquenessComplete && uniquePendingEvents.length === 0)}
                onClick={requestUniquePendingApproval}
                type="button"
              >
                {actionInFlightFor === UNIQUE_BULK_APPROVE_ACTION_ID ? "Checking and approving..." : "Approve ready events"}
              </button>
              <p className="text-sm text-muted-foreground">
                Checks all pending records, including those outside this view and its filters.
                Only source-confirmed, unique events are approved. Confidence scores do not limit this action.
              </p>
              {isUniqueApprovalConfirmationOpen ? (
                <div aria-labelledby="unique-approval-confirmation-title" className="space-y-3 rounded-xl border border-primary/40 bg-primary/5 p-3" role="group">
                  <p className="text-sm font-medium" id="unique-approval-confirmation-title">Approve ready events across the pending queue?</p>
                  <p className="text-sm text-muted-foreground">
                    This includes events outside the current view and filters. Duplicate, ambiguous, expired, ineligible, and indeterminate records will remain pending.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button className="rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60"
                      disabled={actionInFlightFor !== null} onClick={() => void approveUniquePendingEvents()} type="button">
                      Confirm approval
                    </button>
                    <button className="rounded-xl border border-border px-4 py-2 text-sm font-medium disabled:opacity-60"
                      disabled={actionInFlightFor !== null} onClick={cancelUniquePendingApproval} type="button">
                      Cancel
                    </button>
                  </div>
                </div>
              ) : null}
              <details className="text-sm">
                <summary className="cursor-pointer font-medium">Add an approval note (optional)</summary>
                <label className="mt-3 block space-y-2">
                  <span className="text-muted-foreground">The source and duplicate checks are recorded automatically.</span>
                  <textarea
                    aria-label="Unique approval moderation note"
                    className="min-h-20 w-full rounded-xl border border-input bg-background px-3 py-2 text-sm"
                    disabled={isAnyActionInFlight}
                    maxLength={800}
                    onChange={(event) => setUniqueApprovalNote(event.target.value)}
                    placeholder={VERIFIED_APPROVAL_NOTE}
                    value={uniqueApprovalNote}
                  />
                </label>
              </details>
            </div>
          </>
        ) : null}

        <div>
          <input
            aria-label="Search moderation events"
            className="w-full rounded-xl border border-input bg-background px-3 py-2 text-sm"
            disabled={isAnyActionInFlight}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder="Search title, venue, artist, caption, or description"
            value={searchQuery}
          />
        </div>
        <details className="rounded-2xl border border-border p-3">
          <summary className="cursor-pointer text-sm font-medium">Advanced filters and diagnostics</summary>
          <p className="my-3 text-sm text-muted-foreground">These filters affect the displayed records only.</p>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <select
            aria-label="Moderation issue filter"
            className="rounded-xl border border-input bg-background px-3 py-2 text-sm"
            disabled={isAnyActionInFlight}
            onChange={(event) => setFilterMode(event.target.value as ModerationFilterMode)}
            value={filterMode}
          >
            <option value="all">All events</option>
            {status === "pending" ? (
              <option value="unique_pending">Unique pending (server verified)</option>
            ) : null}
            <option value="issues">Needs attention</option>
            <option value="suspected_duplicates">Similar listings</option>
            <option value="suspicious_year">Suspicious year</option>
            <option value="low_confidence">Low confidence</option>
            <option value="fallback_title">Fallback title</option>
            <option value="missing_image">Missing image</option>
            <option value="missing_time">Missing time</option>
          </select>
          <select
            aria-label="Confidence filter"
            className="rounded-xl border border-input bg-background px-3 py-2 text-sm"
            disabled={isAnyActionInFlight}
            onChange={(event) =>
              setConfidenceFilter(event.target.value as ConfidenceFilterMode)
            }
            value={confidenceFilter}
          >
            <option value="all">All confidence</option>
            <option value="high">
              High confidence ({HIGH_CONFIDENCE_FILTER_LABEL})
            </option>
            <option value="medium">Medium confidence (0.70-0.79)</option>
            <option value="low">Low confidence (&lt; 0.70)</option>
            <option value="missing">Missing confidence</option>
          </select>
          <select
            aria-label="Sort moderation events"
            className="rounded-xl border border-input bg-background px-3 py-2 text-sm"
            disabled={isAnyActionInFlight}
            onChange={(event) => setSortMode(event.target.value as ModerationSortMode)}
            value={sortMode}
          >
            <option value="queue_priority">Queue priority</option>
            <option value="newest">Newest created</option>
            <option value="updated">Recently updated</option>
            <option value="event_date">Event date ascending</option>
            <option value="confidence_desc">Confidence high to low</option>
            <option value="confidence_asc">Confidence low to high</option>
          </select>
          <select
            aria-label="Moderation page size"
            className="rounded-xl border border-input bg-background px-3 py-2 text-sm"
            disabled={isAnyActionInFlight}
            onChange={(event) => setVisibleLimit(event.target.value)}
            value={visibleLimit}
          >
            <option value="25">25 items</option>
            <option value="50">50 items</option>
            <option value="100">100 items</option>
            <option value="200">200 items</option>
          </select>
          </div>
          <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2 text-xs text-muted-foreground">
            <span>Similar listings: {stats.duplicates}</span>
            <span>Date issues: {stats.suspiciousYear}</span>
            <span>Fallback titles: {stats.fallbackTitle}</span>
            <span>Missing images: {stats.missingImage}</span>
          </div>
        </details>

        {!isLoading && hasLoadedQueue ? (
          <p className="text-sm text-muted-foreground">
            Showing {visibleEvents.length} of {filteredEvents.length} events matching
            the current filters from {decoratedEvents.length} safely loaded records.
          </p>
        ) : null}

      </section>

      {status === "approved" ? (
        <section className="space-y-4 rounded-2xl border border-border bg-background/70 p-4">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
            <div>
              <h2 className="text-lg font-semibold">AI master review</h2>
              <p className="text-sm text-muted-foreground">
                Run one final OpenAI pass on active approved events to spot duplicates,
                suggest a primary record, and prepare merge or deletion actions.
              </p>
            </div>
            <button
              className="rounded-xl border border-border px-4 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-60"
              disabled={isLoading || isMasterReviewLoading || isAnyActionInFlight}
              onClick={() => void runMasterReview()}
              type="button"
            >
              {isMasterReviewLoading
                ? "Running AI review..."
                : masterReview
                  ? "Refresh AI review"
                  : "Run AI master review"}
            </button>
          </div>

          {masterReview ? (
            <div className="space-y-4">
              <div className="grid gap-3 md:grid-cols-5">
                {[
                  ["Active approved", masterReview.activeEventCount],
                  ["Candidate groups", masterReview.candidateGroupCount],
                  ["AI actions", masterReview.reviewGroups.length],
                  ["Reviewed, not merged", masterReview.skippedGroups.length],
                  ["Generated", formatIsoDateTime(masterReview.generatedAt)],
                ].map(([label, value]) => (
                  <div
                    className="rounded-xl border border-border bg-card/80 p-3"
                    key={label}
                  >
                    <p className="text-xs uppercase tracking-[0.18em] text-muted-foreground">
                      {label}
                    </p>
                    <p className="mt-2 text-sm font-medium">{String(value)}</p>
                  </div>
                ))}
              </div>

              <div className="rounded-xl border border-border bg-card/80 p-4">
                <p className="text-sm text-muted-foreground">{masterReview.overview}</p>
              </div>

              {masterReview.reviewGroups.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No actionable duplicate merges or deletions were suggested.
                </p>
              ) : (
                <div className="space-y-3">
                  {masterReview.reviewGroups.map((group) => {
                    const primaryEvent =
                      group.candidateEvents.find(
                        (event) => event.id === group.primaryEventId,
                      ) ?? null;
                    const duplicateEvents = group.candidateEvents.filter((event) =>
                      group.duplicateEventIds.includes(event.id),
                    );
                    const patchRows = buildMasterReviewPatchRows(group);

                    return (
                      <article
                        className="space-y-4 rounded-2xl border border-border bg-card/80 p-4"
                        key={group.groupId}
                      >
                        <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                          <div className="space-y-2">
                            <div className="flex flex-wrap gap-2">
                              <span className="rounded-full bg-muted px-2.5 py-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                                {group.recommendedAction === "delete_only"
                                  ? "Delete duplicates"
                                  : "Merge + delete"}
                              </span>
                              <span className="rounded-full bg-muted px-2.5 py-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                                Confidence{" "}
                                {formatConfidenceScore(group.confidence) ?? "(none)"}
                              </span>
                            </div>
                            <p className="text-sm text-muted-foreground">{group.reasoning}</p>
                          </div>
                          <button
                            className="rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:cursor-not-allowed disabled:opacity-60"
                            disabled={isAnyActionInFlight}
                            onClick={() => void applyMasterReviewGroup(group)}
                            type="button"
                          >
                            {group.recommendedAction === "delete_only"
                              ? `Delete duplicates (${group.duplicateEventIds.length})`
                              : `Apply merge + delete (${group.duplicateEventIds.length})`}
                          </button>
                        </div>

                        {primaryEvent ? (
                          <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3">
                            <p className="text-xs font-medium uppercase tracking-[0.18em] text-emerald-800">
                              Primary event to keep
                            </p>
                            <p className="mt-2 font-medium text-emerald-950">
                              {primaryEvent.title}
                            </p>
                            <p className="text-sm text-emerald-900/80">
                              {primaryEvent.date}
                              {primaryEvent.time ? ` at ${primaryEvent.time}` : ""}
                              {" · "}
                              {primaryEvent.venue}
                            </p>
                          </div>
                        ) : null}

                        {duplicateEvents.length > 0 ? (
                          <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-3">
                            <p className="text-xs font-medium uppercase tracking-[0.18em] text-rose-800">
                              Approved duplicates to remove
                            </p>
                            <div className="mt-2 space-y-2">
                              {duplicateEvents.map((event) => (
                                <div
                                  className="rounded-lg border border-rose-200 bg-white/70 p-3"
                                  key={event.id}
                                >
                                  <p className="font-medium text-rose-950">{event.title}</p>
                                  <p className="text-sm text-rose-900/80">
                                    {event.date}
                                    {event.time ? ` at ${event.time}` : ""}
                                    {" · "}
                                    {event.venue}
                                  </p>
                                </div>
                              ))}
                            </div>
                          </div>
                        ) : null}

                        {patchRows.length > 0 ? (
                          <div className="space-y-2">
                            <p className="text-xs font-medium uppercase tracking-[0.18em] text-muted-foreground">
                              Suggested primary updates
                            </p>
                            <div className="space-y-2">
                              {patchRows.map((row) => (
                                <div
                                  className="rounded-xl border border-border bg-background/80 p-3"
                                  key={row.label}
                                >
                                  <p className="text-xs uppercase tracking-[0.18em] text-muted-foreground">
                                    {row.label}
                                  </p>
                                  <p className="mt-1 text-sm text-muted-foreground">
                                    Current: {row.current}
                                  </p>
                                  <p className="mt-1 text-sm font-medium">
                                    Suggested: {row.suggested}
                                  </p>
                                </div>
                              ))}
                            </div>
                          </div>
                        ) : null}
                      </article>
                    );
                  })}
                </div>
              )}

              {masterReview.skippedGroups.length > 0 ? (
                <div className="space-y-3">
                  <div>
                    <h3 className="text-sm font-semibold">Reviewed, not merged</h3>
                    <p className="text-sm text-muted-foreground">
                      These candidate groups were reviewed by AI and left unchanged.
                    </p>
                  </div>
                  {masterReview.skippedGroups.map((group) => (
                    <article
                      className="space-y-3 rounded-2xl border border-border bg-card/80 p-4"
                      key={group.groupId}
                    >
                      <div className="flex flex-wrap gap-2">
                        <span className="rounded-full bg-muted px-2.5 py-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                          {group.reasonCode}
                        </span>
                        <span className="rounded-full bg-muted px-2.5 py-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                          {group.candidateEventIds.length} candidate event
                          {group.candidateEventIds.length === 1 ? "" : "s"}
                        </span>
                      </div>
                      <p className="text-sm text-muted-foreground">{group.reasoning}</p>
                      <div className="grid gap-2 xl:grid-cols-2">
                        {group.candidateEvents.map((event) => (
                          <div
                            className="rounded-xl border border-border bg-background/80 p-3"
                            key={event.id}
                          >
                            <p className="font-medium">{event.title}</p>
                            <p className="text-sm text-muted-foreground">
                              {event.date}
                              {event.time ? ` at ${event.time}` : ""}
                              {" · "}
                              {event.venue}
                            </p>
                            {event.artists.length > 0 ? (
                              <p className="text-xs text-muted-foreground">
                                {event.artists.join(", ")}
                              </p>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    </article>
                  ))}
                </div>
              ) : null}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              No AI master review has been run yet for the approved queue.
            </p>
          )}
        </section>
      ) : null}

      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      {uniqueApprovalResult ? (
        <p className="text-sm text-emerald-700">{uniqueApprovalResult}</p>
      ) : null}
      {!isLoading && hasLoadedQueue && !eventListComplete ? (
        <p className="text-sm text-amber-700">
          {status === "pending"
            ? `More than ${MODERATION_QUEUE_FETCH_LIMIT} pending records exist. Filters still show the selected number from the safely loaded records. Unique bulk approval performs a separate complete, bounded server scan before any event is published.`
            : `More than ${MODERATION_QUEUE_FETCH_LIMIT} ${status} records exist. Filters show the selected number from the safely loaded records; additional records were not searched.`}
        </p>
      ) : status === "pending" &&
        !isLoading &&
        hasLoadedQueue &&
        !pendingUniquenessComplete ? (
        <p className="text-sm text-amber-700">
          Server uniqueness verification is incomplete. Filters and the queue remain
          available; full-queue approval reruns verification before publishing.
        </p>
      ) : null}
      {isDuplicateContextDegraded ? (
        <p className="text-sm text-amber-700">
          {isDuplicateContextTruncated
            ? "The review queue is loaded, but approved duplicate comparison reached its safety limit. Check busy dates manually before approving."
            : "The review queue is loaded, but duplicate comparison is temporarily limited to the safely loaded records."}
        </p>
      ) : null}
      {isLoading ? (
        <p className="text-sm text-muted-foreground">Loading moderation queue...</p>
      ) : null}

      {!isLoading && hasLoadedQueue && decoratedEvents.length === 0 ? (
        <p className="text-sm text-muted-foreground">{emptyStateLabel}</p>
      ) : null}

      {!isLoading &&
      hasLoadedQueue &&
      decoratedEvents.length > 0 &&
      filteredEvents.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {eventListComplete
            ? "No events match the current moderation filters."
            : `No events among the ${decoratedEvents.length} safely loaded records match these filters; more records were not loaded.`}
        </p>
      ) : null}

      <div className="space-y-3">
        {visibleEvents.map((event) => {
          const reviewDecision = getModerationReviewDecision(event);
          const isReadyToApprove = reviewDecision.group === "ready";
          const suspectedDuplicates = event.suspectedDuplicateIds
            .map((duplicateId) => decoratedEventById.get(duplicateId))
            .filter((duplicate): duplicate is DecoratedEvent => Boolean(duplicate))
            .sort((left, right) => right.updatedAt - left.updatedAt);
          const extractionScorecard = event.extractionScorecard;
          const scorecardWeakFields = readStringArrayField(
            extractionScorecard,
            "weakFields",
          );
          const scorecardPendingReasons = readStringArrayField(
            extractionScorecard,
            "pendingReasons",
          );
          const scorecardSignals = readStringArrayField(extractionScorecard, "signals");

          return (
          <article
            className="overflow-hidden rounded-2xl border border-border bg-background/80"
            key={event.id}
          >
            <div className="grid gap-0 lg:grid-cols-[180px_minmax(0,1fr)]">
              <div className="border-b border-border bg-muted lg:border-b-0 lg:border-r">
                {event.imageUrl ? (
                  <a href={event.imageUrl} rel="noreferrer" target="_blank">
                    <Image
                      alt={event.title}
                      className="h-40 w-full object-cover lg:h-full"
                      height={720}
                      src={event.imageUrl}
                      unoptimized
                      width={720}
                    />
                  </a>
                ) : (
                  <div className="flex h-40 items-center justify-center px-5 text-center text-sm text-muted-foreground lg:h-full">
                    No poster image available for this event.
                  </div>
                )}
              </div>

              <div className="space-y-3 p-4">
                <div className="flex flex-col gap-3 xl:flex-row xl:items-start xl:justify-between">
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap gap-2">
                      <span className="rounded-full bg-muted px-2.5 py-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                        {event.moderation.status}
                      </span>
                      <span className="rounded-full bg-muted px-2.5 py-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                        {event.eventType}
                      </span>
                      {event.moderation.status === "pending" ? (
                        <span
                          className={`rounded-full px-2.5 py-1 text-[11px] font-medium uppercase tracking-wide ${
                            isReadyToApprove
                              ? "bg-emerald-100 text-emerald-800"
                              : "bg-slate-200 text-slate-700"
                          }`}
                        >
                          {reviewDecision.label}
                        </span>
                      ) : null}
                      {event.promotionTier ? (
                        <span className="rounded-full bg-primary/15 px-2.5 py-1 text-[11px] font-medium uppercase tracking-wide text-primary">
                          {event.promotionTier}
                          {event.promotionPriority !== null
                            ? ` #${event.promotionPriority}`
                            : ""}
                        </span>
                      ) : null}
                    </div>
                    <div>
                      <h3 className="text-lg font-semibold tracking-tight">{event.title}</h3>
                      <p className="mt-0.5 text-sm text-muted-foreground">
                        {event.date}
                        {event.time ? ` at ${event.time}` : ""}
                        {" · "}
                        {event.venue}
                      </p>
                      {event.moderation.status === "pending" ? (
                        <p className={`mt-1 text-sm ${isReadyToApprove ? "text-emerald-700" : "text-muted-foreground"}`}>
                          {reviewDecision.reason}
                        </p>
                      ) : null}
                      {event.moderation.status === "pending" && getAutomaticApprovalExplanation(event) ? (
                        <p className="mt-1 text-sm text-muted-foreground">{getAutomaticApprovalExplanation(event)}</p>
                      ) : null}
                      <EventTimeProvenanceText
                        className="mt-1 max-w-2xl"
                        time={event.time}
                        timeConfidence={event.timeConfidence}
                        timeEvidenceText={event.timeEvidenceText}
                        timeSource={event.timeSource}
                        timeStatus={event.timeStatus}
                      />
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        Queued {formatDateTime(event.createdAt)}
                        {" · "}
                        Updated {formatDateTime(event.updatedAt)}
                      </p>
                    </div>
                  </div>

                  <div className="text-sm text-muted-foreground xl:text-right">
                    <p>
                      Confidence (informational){" "}
                      <span className="font-medium text-foreground">
                        {formatConfidenceScore(event.confidenceScore) ?? "(none)"}
                      </span>
                    </p>
                    {event.ticketPrice ? <p className="mt-1">{event.ticketPrice}</p> : null}
                  </div>
                </div>

                {event.artistDisplayCredits.length > 0 ? (
                  <p className="text-sm leading-5">
                    Artists:{" "}
                    <span className="text-muted-foreground">{event.artistDisplayCredits.join(", ")}</span>
                  </p>
                ) : null}

                {event.description ? (
                  <p className="text-sm leading-5 text-muted-foreground">{event.description}</p>
                ) : null}

                {suspectedDuplicates.length > 0 ? (
                  <details className="rounded-2xl border border-border p-3">
                    <summary className="cursor-pointer text-sm font-medium">
                      Compare similar listings ({suspectedDuplicates.length})
                    </summary>
                    <p className="mt-2 text-xs text-muted-foreground">
                      Text similarity is a review aid. The server checks whether listings represent the same event before approval.
                    </p>
                    <div className="mt-2 space-y-2">
                      {suspectedDuplicates.map((duplicate) => (
                        <div
                          className="flex flex-col gap-1 text-sm lg:flex-row lg:items-center lg:justify-between"
                          key={duplicate.id}
                        >
                          <div>
                            <p className="font-medium">{duplicate.title}</p>
                            <p className="text-xs text-muted-foreground">
                              {duplicate.date}
                              {duplicate.time ? ` at ${duplicate.time}` : ""}
                              {" · "}
                              {duplicate.venue}
                              {" · "}
                              {duplicate.moderation.status}
                            </p>
                          </div>
                          {duplicate.moderation.status === "approved" ? (
                            <Link
                              className="rounded-lg border border-border px-2.5 py-1 text-xs font-medium"
                              href={`/events/${duplicate.id}`}
                            >
                              Open published event
                            </Link>
                          ) : duplicate.instagramPostUrl ? (
                            <a className="rounded-lg border border-border px-2.5 py-1 text-xs font-medium"
                              href={duplicate.instagramPostUrl} rel="noreferrer" target="_blank">
                              Open source
                            </a>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </details>
                ) : null}

                <div className="flex flex-wrap gap-2 text-sm">
                  {event.moderation.status === "approved" ? <Link
                    className="rounded-xl border border-border px-3 py-2 font-medium"
                    href={`/events/${event.id}`}
                  >
                    Open published event
                  </Link> : null}
                  {event.instagramPostUrl ? (
                    <a
                      className="rounded-xl border border-border px-3 py-2 font-medium"
                      href={event.instagramPostUrl}
                      rel="noreferrer"
                      target="_blank"
                    >
                      Open Instagram post
                    </a>
                  ) : null}
                  <button
                    className="rounded-xl border border-border px-3 py-2 font-medium"
                    onClick={() => void copyText(event.sourceCaption ?? "", "Caption")}
                    type="button"
                  >
                    Copy caption
                  </button>
                  <button
                    className="rounded-xl border border-border px-3 py-2 font-medium"
                    onClick={() =>
                      void copyText(prettyJson(event.normalizedFieldsJson), "Normalized fields")
                    }
                    type="button"
                  >
                    Copy normalized fields
                  </button>
                </div>

                <details className="rounded-2xl border border-border p-3 text-sm">
                  <summary className="cursor-pointer font-medium">Source evidence and advanced details</summary>
                  <div className="mt-4 space-y-4">
                    <p className="text-xs text-muted-foreground">
                      Diagnostics: priority {event.queuePriorityScore}; similar listings {event.suspectedDuplicateCount};
                      {event.hasResolvedDuplicate ? " reviewed listing nearby;" : ""}
                      {event.hasSuspiciousYear ? " suspicious year;" : ""}
                      {event.titleUsedFallback ? " fallback title;" : ""}
                      {event.missingTime ? " time not supplied;" : ""}
                      {event.allowMissingImage ? " video image optional;" : ""}
                      {event.pendingUniqueness ? ` server result: ${event.pendingUniqueness.reason}.` : " server verification unavailable."}
                    </p>
                    <div className="grid gap-3 lg:grid-cols-4">
                      <div className="rounded-xl border border-border p-3">
                        <p className="text-xs uppercase tracking-[0.18em] text-muted-foreground">
                          Post timestamp
                        </p>
                        <p className="mt-1 text-sm">{event.sourcePostedAt ?? "(none)"}</p>
                      </div>
                      <div className="rounded-xl border border-border p-3">
                        <p className="text-xs uppercase tracking-[0.18em] text-muted-foreground">
                          Raw extracted date
                        </p>
                        <p className="mt-1 text-sm">{event.rawExtractedDateText ?? "(none)"}</p>
                      </div>
                      <div className="rounded-xl border border-border p-3">
                        <p className="text-xs uppercase tracking-[0.18em] text-muted-foreground">
                          Final normalized date
                        </p>
                        <p className="mt-1 text-sm">{event.normalizedFinalDate ?? "(none)"}</p>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {event.yearSelectionReason ?? "(no year rule)"}
                        </p>
                      </div>
                      <div className="rounded-xl border border-border p-3">
                        <p className="text-xs uppercase tracking-[0.18em] text-muted-foreground">
                          Confidence calculation
                        </p>
                        <p className="mt-1 text-sm">
                          Base {formatConfidenceScore(event.baseConfidenceScore) ?? "(none)"}
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">
                          Suspected duplicates{" "}
                          {event.hasResolvedDuplicate
                            ? "forced to 0.00"
                            : event.suspectedDuplicateCount > 0
                            ? `x${DUPLICATE_CONFIDENCE_MULTIPLIER.toFixed(2)}`
                            : "none"}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          Missing image{" "}
                          {event.missingImage
                            ? event.allowMissingImage
                              ? "allowed for caption-only video"
                              : `-${MISSING_IMAGE_CONFIDENCE_PENALTY.toFixed(2)}`
                            : "none"}
                        </p>
                        {event.moderationPendingReasons.length > 0 ? (
                          <p className="text-xs text-muted-foreground">
                            Pending reasons {event.moderationPendingReasons.join(", ")}
                          </p>
                        ) : null}
                        {event.moderationSignals.length > 0 ? (
                          <p className="text-xs text-muted-foreground">
                            Signals {event.moderationSignals.join(", ")}
                          </p>
                        ) : null}
                        <p className="text-xs text-muted-foreground">
                          Auto-approval: source-confirmed unique events; confidence
                          is informational.
                        </p>
                        <p className="mt-2 text-sm font-medium">
                          Final {formatConfidenceScore(event.confidenceScore) ?? "(none)"}
                        </p>
                      </div>
                    </div>

                    {extractionScorecard ? (
                      <div className="rounded-xl border border-border p-3 text-sm">
                        <p className="font-medium">Evidence scorecard</p>
                        <div className="mt-3 grid gap-3 lg:grid-cols-4">
                          {[
                            [
                              "Agent",
                              readStringField(extractionScorecard, "agent") ?? "event_extraction",
                            ],
                            [
                              "Base confidence",
                              formatConfidenceScore(
                                readNumberOrStringField(
                                  extractionScorecard,
                                  "baseConfidenceScore",
                                ),
                              ) ?? "(none)",
                            ],
                            [
                              "Final confidence",
                              formatConfidenceScore(
                                readNumberOrStringField(
                                  extractionScorecard,
                                  "finalModerationConfidenceScore",
                                ),
                              ) ?? "(none)",
                            ],
                            [
                              "Auto-approved",
                              readBooleanField(extractionScorecard, "autoApproved")
                                ? "Yes"
                                : "No",
                            ],
                          ].map(([label, value]) => (
                            <div className="rounded-lg border border-border p-2" key={label}>
                              <p className="text-xs uppercase tracking-[0.18em] text-muted-foreground">
                                {label}
                              </p>
                              <p className="mt-1">{value}</p>
                            </div>
                          ))}
                        </div>
                        {scorecardWeakFields.length > 0 ? (
                          <p className="mt-3 text-xs text-muted-foreground">
                            Weak fields: {scorecardWeakFields.join(", ")}
                          </p>
                        ) : null}
                        {scorecardPendingReasons.length > 0 ? (
                          <p className="text-xs text-muted-foreground">
                            Pending reasons: {scorecardPendingReasons.join(", ")}
                          </p>
                        ) : null}
                        {scorecardSignals.length > 0 ? (
                          <p className="text-xs text-muted-foreground">
                            Signals: {scorecardSignals.join(", ")}
                          </p>
                        ) : null}
                      </div>
                    ) : null}

                    {event.fieldConfirmationRows.some((row) => row.details) ? (
                      <div className="space-y-3">
                        <p className="font-medium">Field confirmation</p>
                        <div className="grid gap-3 xl:grid-cols-2">
                          {event.fieldConfirmationRows.map((row) =>
                            row.details ? (
                              <div className="rounded-xl border border-border p-3" key={row.key}>
                                <p className="font-medium">{row.label}</p>
                                <p className="mt-1 text-sm text-muted-foreground">{row.value}</p>
                                <p className="mt-2 text-xs text-muted-foreground">
                                  Confidence: {formatConfidenceScore(row.details.confidence) ?? "(none)"}
                                </p>
                                <p className="text-xs text-muted-foreground">
                                  Evidence: {row.details.foundIn.join(", ") || "(none)"}
                                </p>
                                {row.details.evidence ? (
                                  <p className="text-xs text-muted-foreground">
                                    Snippet: {row.details.evidence}
                                  </p>
                                ) : null}
                                {row.details.evidenceSnippets.length > 0 ? (
                                  <div className="mt-2 space-y-1">
                                    {row.details.evidenceSnippets.map((snippet) => (
                                      <p
                                        className="rounded-lg border border-border bg-background/70 p-2 text-xs text-muted-foreground"
                                        key={`${row.key}-${snippet.source}-${snippet.text}`}
                                      >
                                        <span className="font-medium">{snippet.source}: </span>
                                        {snippet.text}
                                      </p>
                                    ))}
                                  </div>
                                ) : null}
                                <p className="text-xs text-muted-foreground">
                                  Notes: {row.details.notes ?? "(none)"}
                                </p>
                              </div>
                            ) : null,
                          )}
                        </div>
                      </div>
                    ) : null}

                    <div>
                      <p className="font-medium">Caption</p>
                      <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">
                        {event.sourceCaption ?? "(none)"}
                      </p>
                    </div>

                    <div className="grid gap-3 xl:grid-cols-2">
                      <div>
                        <p className="font-medium">Raw extraction JSON</p>
                        <pre className="mt-1 overflow-x-auto whitespace-pre-wrap rounded-xl bg-muted p-3 text-[11px] leading-relaxed">
                          {prettyJson(event.rawExtractionJson)}
                        </pre>
                      </div>
                      <div>
                        <p className="font-medium">Normalized final fields</p>
                        <pre className="mt-1 overflow-x-auto whitespace-pre-wrap rounded-xl bg-muted p-3 text-[11px] leading-relaxed">
                          {prettyJson(event.normalizedFieldsJson)}
                        </pre>
                      </div>
                    </div>
                  </div>
                </details>

                {status === "pending" ? (
                  <div className="flex flex-wrap gap-2">
                    {reviewDecision.group !== "duplicates" ? <button
                      className="rounded-xl bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:cursor-not-allowed disabled:opacity-60"
                      disabled={isAnyActionInFlight}
                      onClick={() => void (isReadyToApprove
                        ? approveReadyEvent(event)
                        : updateStatus(event.id, "approved"))}
                      type="button"
                    >
                      {isReadyToApprove ? "Approve" : "Review and approve"}
                    </button> : null}
                    <button
                      className="rounded-xl border border-destructive px-4 py-2 text-sm font-medium text-destructive disabled:cursor-not-allowed disabled:opacity-60"
                      disabled={isAnyActionInFlight}
                      onClick={() => void updateStatus(event.id, "rejected")}
                      type="button"
                    >
                      Reject
                    </button>
                  </div>
                ) : null}
                {status === "approved" ? (
                  <div className="flex flex-wrap gap-2">
                    <PromotionControls
                      disabled={isAnyActionInFlight}
                      event={event}
                      onSave={updatePromotion}
                    />
                    <button
                      className="rounded-xl border border-destructive px-4 py-2 text-sm font-medium text-destructive disabled:cursor-not-allowed disabled:opacity-60"
                      disabled={isAnyActionInFlight}
                      onClick={() => void removeApprovedEvent(event.id, event.title)}
                      type="button"
                    >
                      Remove
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
          </article>
          );
        })}
      </div>
    </section>
  );
}
