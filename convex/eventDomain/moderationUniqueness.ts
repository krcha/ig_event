import { programmeReference, separateProgrammes, doubleSession } from "../../lib/events/programme-context";
import { isUpdatedBill } from "../../lib/events/reviewed-calendar-date";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { isHumanApprovalIneligibleError } from "../../lib/domain/moderation/index";
import { isSensibleEventTitleForApproval } from "../../lib/events/event-title-approval";
import { getEventTimeSortMinutes } from "../../lib/events/event-time";
import { sameNamedPendingRepresentativeSlot } from "../../lib/domain/reconciliation/occurrence-relation";
import { distinctStageProgrammes, namedRoomGroup } from "../../lib/domain/reconciliation/named-rooms";
import { samePerformance, sourceSpace } from "../../lib/events/programme-reconciliation";
import { programmeOrigin } from "./programmeSources";
import {
  getEffectiveEventEvidenceV2Conflicts,
  hasUnverifiedRepeatedTitleCaptionContradiction,
} from "../../lib/events/event-update-precondition";
import { getBelgradeDayKey } from "../../lib/pipeline/belgrade-day-key";
import { loadBoundedPublicVenueResolverRows } from "../venueResolver";
import {
  assertHumanApprovalWithCanonicalVenueFallback,
  buildPendingModerationVenueResolver,
  prepareHumanApprovalCandidateFromVenueResolver,
  type PreparedHumanApprovalCandidate,
} from "./moderationVenue";
import { dateKeyToUtcMs } from "./publicReads";
import { classifyApprovalCandidates } from "./sourceApproval";

const MAX_PENDING_MODERATION_UNIQUENESS_ITEMS = 10;
const MAX_PENDING_MODERATION_UNIQUENESS_PENDING_DATE_COHORT_SIZE = 100;
const MAX_PENDING_MODERATION_UNIQUENESS_APPROVED_DATE_COHORT_SIZE = 200;
const MAX_PENDING_MODERATION_UNIQUENESS_COHORT_READS_PER_REVIEW = 500;
const MAX_PENDING_REPRESENTATIVES = 4;
const MAX_REJECTED_PER_DATE = 50;

export type PendingModerationUniquenessReviewItem = {
  id: Id<"events">;
  expectedUpdatedAt: number;
};

export type PendingModerationUniquenessClassification = {
  id: Id<"events">;
  expectedUpdatedAt: number;
  disposition:
    | "unique"
    | "duplicate"
    | "ambiguous"
    | "ineligible"
    | "indeterminate";
  reason:
    | "unique_no_conflict"
    | "duplicate_same_occurrence"
    | "ambiguous_same_date_occurrence"
    | "ineligible_title"
    | "ineligible_invalid_date"
    | "ineligible_expired_event"
    | "ineligible_source_policy"
    | "ineligible_source_conflict"
    | "indeterminate_venue_limit"
    | "indeterminate_pending_cohort_limit"
    | "indeterminate_approved_cohort_limit"
    | "indeterminate_batch_incomplete";
  conflictIds: Id<"events">[];
};

type PendingModerationDateCohort = {
  pending: Doc<"events">[];
  approved: Doc<"events">[];
  pendingTruncated: boolean;
  approvedTruncated: boolean;
};

export type PendingModerationUniquenessBuild = {
  representativeGroups?: Map<Id<"events">, Doc<"events">[]>;
  result: {
    complete: boolean;
    items: PendingModerationUniquenessClassification[];
  };
  reviewedEvents: Map<Id<"events">, Doc<"events">>;
  approvals: Map<
    Id<"events">,
    {
      prepared: PreparedHumanApprovalCandidate;
      humanReviewPatch: Awaited<
        ReturnType<typeof assertHumanApprovalWithCanonicalVenueFallback>
      >;
    }
  >;
};

function hasPreservedReview(event: Doc<"events">): boolean {
  if (event.reviewedAt !== undefined || event.reviewedBy !== undefined || event.moderationNote ||
      event.humanReviewedLegacySourcePolicyVersion !== undefined ||
      event.humanReviewedStructuredSourcePolicyVersion !== undefined) return true;
  try {
    const fields = JSON.parse(event.normalizedFieldsJson ?? "null");
    return !fields || fields.humanReviewedLegacySourcePolicyVersion !== undefined ||
      fields.humanReviewedStructuredSourcePolicyVersion !== undefined;
  } catch { return true; }
}

function couldOccupySameSlot(member: Doc<"events">, other: Doc<"events">): boolean {
  const relation = classifyApprovalCandidates(member, other);
  if (relation === "ambiguous" || relation === "proven_duplicate") return true;
  if (!member.venueId || member.venueId !== other.venueId) return false;
  const minutes = getEventTimeSortMinutes(other.time);
  return other.timeStatus !== "confirmed" || minutes === null || minutes === getEventTimeSortMinutes(member.time);
}

async function findPendingRepresentativeGroup(
  ctx: QueryCtx | MutationCtx,
  event: Doc<"events">,
  duplicateIds: Id<"events">[],
  cohort: PendingModerationDateCohort,
  prepare: (event: Doc<"events">) => PreparedHumanApprovalCandidate,
  rejectedByDate: Map<string, Doc<"events">[]>,
  unlocated = false,
): Promise<Doc<"events">[]> {
  if (!duplicateIds.length || duplicateIds.length >= MAX_PENDING_REPRESENTATIVES) return [];
  const ids = new Set([event._id, ...duplicateIds]);
  const members = cohort.pending.filter((row) => ids.has(row._id));
  if (members.length !== ids.size || members.some((row) => !row.instagramPostId?.trim() || !row.instagramPostUrl?.trim() || hasPreservedReview(row))) return [];
  if (new Set(members.map((row) => row.instagramPostId?.trim())).size !== ids.size ||
      new Set(members.map((row) => row.instagramPostUrl?.trim())).size !== ids.size) return [];
  if (unlocated) {
    // A pending repost can name the venue in the body without having a
    // canonical venue itself. Only the fully located row may represent it.
    const other = members.find(row => row._id !== event._id);
    if (members.length !== 2 || !event.venueId || !other || other.venueId || other.venue ||
        other.title !== event.title || event.time !== other.time || !event.artists.length ||
        JSON.stringify(event.artists) !== JSON.stringify(other.artists) ||
        sourceSpace(other) !== event.venue ||
        !samePerformance(event, { ...other, venue: event.venue, venueId: event.venueId }) ||
        !await programmeOrigin(ctx, other) || !await programmeOrigin(ctx, event)) return [];
  } else {
    for (const [index, member] of members.entries()) {
      if (members.slice(index + 1).some((other) => !sameNamedPendingRepresentativeSlot(member, other) ||
          classifyApprovalCandidates(member, other) !== "proven_duplicate")) return [];
    }
  }
  const blocksGroup = (other: Doc<"events">) =>
    !ids.has(other._id) && members.some((row) => couldOccupySameSlot(row, prepare(other).candidate));
  if (cohort.approved.some(blocksGroup) || cohort.pending.some(blocksGroup)) return [];
  let rejected = rejectedByDate.get(event.date);
  if (!rejected) {
    rejected = await ctx.db.query("events").withIndex("by_status_date", (q) =>
      q.eq("status", "rejected").eq("date", event.date)).take(MAX_REJECTED_PER_DATE + 1);
    rejectedByDate.set(event.date, rejected);
  }
  if (rejected.length > MAX_REJECTED_PER_DATE || rejected.some(blocksGroup)) return [];
  if (unlocated) return [event, ...members.filter(row => row._id !== event._id)];
  return members.sort((a, b) => a._creationTime - b._creationTime || String(a._id).localeCompare(String(b._id)));
}

function assertPendingModerationUniquenessReviewItems(
  items: PendingModerationUniquenessReviewItem[],
): void {
  if (
    items.length < 1 ||
    items.length > MAX_PENDING_MODERATION_UNIQUENESS_ITEMS
  ) {
    throw new Error(
      `Unique pending review requires 1-${MAX_PENDING_MODERATION_UNIQUENESS_ITEMS} exact event versions.`,
    );
  }
  const ids = new Set<Id<"events">>();
  for (const item of items) {
    if (!Number.isSafeInteger(item.expectedUpdatedAt)) {
      throw new Error(
        "Unique pending review expectedUpdatedAt values must be safe integers.",
      );
    }
    if (ids.has(item.id)) {
      throw new Error("Unique pending review event IDs must be unique.");
    }
    ids.add(item.id);
  }
}

async function loadExactPendingModerationReviewEvents(
  ctx: QueryCtx | MutationCtx,
  items: PendingModerationUniquenessReviewItem[],
): Promise<Map<Id<"events">, Doc<"events">>> {
  assertPendingModerationUniquenessReviewItems(items);
  const events = await Promise.all(items.map((item) => ctx.db.get(item.id)));
  const reviewedEvents = new Map<Id<"events">, Doc<"events">>();
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    const event = events[index];
    if (!event || event.status !== "pending") {
      throw new Error(
        `Event changed since the reviewed version: ${item.id} is missing or no longer pending.`,
      );
    }
    if (event.updatedAt !== item.expectedUpdatedAt) {
      throw new Error(
        `Event changed since the reviewed version: ${item.id} expected updatedAt ${item.expectedUpdatedAt}, found ${event.updatedAt}.`,
      );
    }
    reviewedEvents.set(item.id, event);
  }
  return reviewedEvents;
}

async function loadPendingModerationDateCohorts(
  ctx: QueryCtx | MutationCtx,
  dates: string[],
): Promise<Map<string, PendingModerationDateCohort>> {
  const cohorts = new Map<string, PendingModerationDateCohort>();
  let remainingReadBudget =
    MAX_PENDING_MODERATION_UNIQUENESS_COHORT_READS_PER_REVIEW;
  const requiredDateReadBudget =
    MAX_PENDING_MODERATION_UNIQUENESS_PENDING_DATE_COHORT_SIZE +
    MAX_PENDING_MODERATION_UNIQUENESS_APPROVED_DATE_COHORT_SIZE +
    2;
  for (const date of dates) {
    if (remainingReadBudget < requiredDateReadBudget) {
      cohorts.set(date, {
        pending: [],
        approved: [],
        pendingTruncated: true,
        approvedTruncated: true,
      });
      continue;
    }
    const [pending, approved] = await Promise.all([
      ctx.db
        .query("events")
        .withIndex("by_status_date", (q) =>
          q.eq("status", "pending").eq("date", date),
        )
        .take(MAX_PENDING_MODERATION_UNIQUENESS_PENDING_DATE_COHORT_SIZE + 1),
      ctx.db
        .query("events")
        .withIndex("by_status_date", (q) =>
          q.eq("status", "approved").eq("date", date),
        )
        .take(MAX_PENDING_MODERATION_UNIQUENESS_APPROVED_DATE_COHORT_SIZE + 1),
    ]);
    remainingReadBudget -= pending.length + approved.length;
    cohorts.set(date, {
      pending: pending.slice(
        0,
        MAX_PENDING_MODERATION_UNIQUENESS_PENDING_DATE_COHORT_SIZE,
      ),
      approved: approved.slice(
        0,
        MAX_PENDING_MODERATION_UNIQUENESS_APPROVED_DATE_COHORT_SIZE,
      ),
      pendingTruncated:
        pending.length >
        MAX_PENDING_MODERATION_UNIQUENESS_PENDING_DATE_COHORT_SIZE,
      approvedTruncated:
        approved.length >
        MAX_PENDING_MODERATION_UNIQUENESS_APPROVED_DATE_COHORT_SIZE,
    });
  }
  return cohorts;
}

function buildPendingModerationUniquenessClassification(
  item: PendingModerationUniquenessReviewItem,
  disposition: PendingModerationUniquenessClassification["disposition"],
  reason: PendingModerationUniquenessClassification["reason"],
  conflictIds: Id<"events">[] = [],
): PendingModerationUniquenessClassification {
  return {
    id: item.id,
    expectedUpdatedAt: item.expectedUpdatedAt,
    disposition,
    reason,
    conflictIds: [...new Set(conflictIds)].sort((left, right) =>
      String(left).localeCompare(String(right)),
    ),
  };
}

function getPendingModerationDateIneligibilityReason(
  event: Doc<"events">,
  currentBelgradeDay: string,
): "ineligible_invalid_date" | "ineligible_expired_event" | null {
  if (dateKeyToUtcMs(event.date) === null) return "ineligible_invalid_date";
  return event.date < currentBelgradeDay ? "ineligible_expired_event" : null;
}

export async function buildPendingModerationUniquenessReview(
  ctx: QueryCtx | MutationCtx,
  options: {
    items: PendingModerationUniquenessReviewItem[];
    asOfMs: number;
    moderationNote: string;
    automaticRepresentatives?: boolean;
  },
): Promise<PendingModerationUniquenessBuild> {
  if (!Number.isSafeInteger(options.asOfMs) || options.asOfMs < 0) {
    throw new Error(
      "Unique pending review asOfMs must be a non-negative safe integer.",
    );
  }
  const reviewedEvents = await loadExactPendingModerationReviewEvents(
    ctx,
    options.items,
  );
  const currentBelgradeDay = getBelgradeDayKey(options.asOfMs);
  const publicVenues = await loadBoundedPublicVenueResolverRows(ctx);
  const approvals = new Map<
    Id<"events">,
    {
      prepared: PreparedHumanApprovalCandidate;
      humanReviewPatch: Awaited<
        ReturnType<typeof assertHumanApprovalWithCanonicalVenueFallback>
      >;
    }
  >();

  if (publicVenues.truncated) {
    const items = options.items.map((item) => {
      const event = reviewedEvents.get(item.id);
      if (!event) {
        throw new Error(
          "Reviewed pending event disappeared during classification.",
        );
      }
      const dateReason = getPendingModerationDateIneligibilityReason(
        event,
        currentBelgradeDay,
      );
      if (dateReason) {
        return buildPendingModerationUniquenessClassification(
          item,
          "ineligible",
          dateReason,
        );
      }
      if (!isSensibleEventTitleForApproval(event)) {
        return buildPendingModerationUniquenessClassification(
          item,
          "ineligible",
          "ineligible_title",
        );
      }
      return buildPendingModerationUniquenessClassification(
        item,
        "indeterminate",
        "indeterminate_venue_limit",
      );
    });
    return { result: { complete: false, items }, reviewedEvents, approvals };
  }

  const dates = [
    ...new Set(
      options.items.map((item) => {
        const event = reviewedEvents.get(item.id);
        if (!event) {
          throw new Error(
            "Reviewed pending event disappeared during classification.",
          );
        }
        return event.date;
      }),
    ),
  ];
  const cohorts = await loadPendingModerationDateCohorts(ctx, dates);
  const venueResolver = buildPendingModerationVenueResolver(
    publicVenues.venues,
    publicVenues.identities,
  );
  const preparedById = new Map<Id<"events">, PreparedHumanApprovalCandidate>();
  const prepare = (event: Doc<"events">) => {
    const cached = preparedById.get(event._id);
    if (cached) return cached;
    const prepared = prepareHumanApprovalCandidateFromVenueResolver(
      event,
      venueResolver,
    );
    preparedById.set(event._id, prepared);
    return prepared;
  };

  const classifications: PendingModerationUniquenessClassification[] = [];
  const representativeGroups = new Map<Id<"events">, Doc<"events">[]>();
  const reviewItems = [...options.items];
  const queuedIds = new Set(reviewItems.map((row) => row.id));
  const rejectedByDate = new Map<string, Doc<"events">[]>();
  for (const item of reviewItems) {
    const event = reviewedEvents.get(item.id);
    if (!event) {
      throw new Error(
        "Reviewed pending event disappeared during classification.",
      );
    }
    const dateReason = getPendingModerationDateIneligibilityReason(
      event,
      currentBelgradeDay,
    );
    if (dateReason) {
      classifications.push(
        buildPendingModerationUniquenessClassification(
          item,
          "ineligible",
          dateReason,
        ),
      );
      continue;
    }
    const prepared = prepare(event);
    if (!isSensibleEventTitleForApproval(prepared.candidate)) {
      classifications.push(
        buildPendingModerationUniquenessClassification(
          item,
          "ineligible",
          "ineligible_title",
        ),
      );
      continue;
    }
    let normalizedFields: Record<string, unknown> | null = null;
    try {
      const parsed: unknown = JSON.parse(event.normalizedFieldsJson ?? "null");
      normalizedFields = parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      normalizedFields = null;
    }
    if (hasUnverifiedRepeatedTitleCaptionContradiction(
      prepared.candidate.title,
      event.sourceCaption,
      normalizedFields?.identityEvidenceVerified,
    )) {
      classifications.push(
        buildPendingModerationUniquenessClassification(
          item,
          "ineligible",
          "ineligible_source_policy",
        ),
      );
      continue;
    }
    const cohort = cohorts.get(event.date);
    if (!cohort || cohort.pendingTruncated) {
      classifications.push(
        buildPendingModerationUniquenessClassification(
          item,
          "indeterminate",
          "indeterminate_pending_cohort_limit",
        ),
      );
      continue;
    }
    if (cohort.approvedTruncated) {
      classifications.push(
        buildPendingModerationUniquenessClassification(
          item,
          "indeterminate",
          "indeterminate_approved_cohort_limit",
        ),
      );
      continue;
    }

    const duplicateIds: Id<"events">[] = [];
    const ambiguousIds: Id<"events">[] = [];
    for (const other of [...cohort.pending, ...cohort.approved]) {
      if (other._id === event._id) continue;
      const relation = classifyApprovalCandidates(
        prepared.candidate,
        prepare(other).candidate,
      );
      if (options.automaticRepresentatives && (relation === "proven_duplicate" || relation === "ambiguous")) {
        if (other.reviewedDuplicateOf === event._id && other.publicationState === "hidden" &&
          other.venueId === event.venueId && other.date === event.date && other.timeStatus === "unknown" &&
          (cohort.pending.some(late => doubleSession(event, late)) || isUpdatedBill(event, other))) continue;
        if (other.reviewedDuplicateOf && cohort.approved.some(x => x._id === other.reviewedDuplicateOf &&
          x.publicationState === "publishable" && x.date === other.date && x.venueId === other.venueId)) continue;
        if (other.status === "pending" && !hasPreservedReview(other) &&
            programmeReference(other, event)) continue;
        if (relation === "ambiguous" && separateProgrammes(event, other)) continue;
        if (other.status === "pending" && !hasPreservedReview(other) && doubleSession(event, other)) continue;
        if (other.status === "approved" && doubleSession(other, event)) continue;
      }
      if (relation === "proven_duplicate") duplicateIds.push(other._id);
      if (relation === "ambiguous" && !distinctStageProgrammes(event, other)) ambiguousIds.push(other._id);
    }
    if (options.automaticRepresentatives && dates.length === 1 && !representativeGroups.has(event._id) &&
      event.venueId && event.timeStatus === "confirmed" && event.eventType === "nightlife") {
      const atVenue = [...cohort.pending, ...cohort.approved].filter(row => row._id !== event._id &&
        (row.venueId === event.venueId || duplicateIds.includes(row._id) || ambiguousIds.includes(row._id)));
      const published = atVenue.filter(row => row.status === "approved");
      const rooms = published.length === 1 && namedRoomGroup(event, published[0], atVenue);
      if (rooms && rooms.length <= MAX_PENDING_REPRESENTATIVES && !rooms.some(hasPreservedReview)) {
        let rejected = rejectedByDate.get(event.date);
        if (!rejected) {
          rejected = await ctx.db.query("events").withIndex("by_status_date", q =>
            q.eq("status", "rejected").eq("date", event.date)).take(MAX_REJECTED_PER_DATE + 1);
          rejectedByDate.set(event.date, rejected);
        }
        if (rejected.length <= MAX_REJECTED_PER_DATE && !rejected.some(other =>
          rooms.some(row => couldOccupySameSlot(row, prepare(other).candidate)))) {
          for (const member of rooms) {
            representativeGroups.set(member._id, rooms);
            if (!queuedIds.has(member._id)) {
              queuedIds.add(member._id);
              reviewedEvents.set(member._id, member);
              reviewItems.push({ id: member._id, expectedUpdatedAt: member.updatedAt });
            }
          }
        }
      }
    }
    if (options.automaticRepresentatives && dates.length === 1 && !representativeGroups.has(event._id) &&
        (!ambiguousIds.length || (ambiguousIds.length === 1 && !duplicateIds.length && event.venueId))) {
      const unlocated = ambiguousIds.length === 1;
      const members = await findPendingRepresentativeGroup(ctx, event, unlocated ? ambiguousIds : duplicateIds,
        cohort, prepare, rejectedByDate, unlocated);
      for (const member of members) {
        representativeGroups.set(member._id, members);
        if (!queuedIds.has(member._id)) {
          queuedIds.add(member._id);
          reviewedEvents.set(member._id, member);
          reviewItems.push({ id: member._id, expectedUpdatedAt: member.updatedAt });
        }
      }
    }
    if (duplicateIds.length > 0 && !representativeGroups.has(event._id)) {
      classifications.push(
        buildPendingModerationUniquenessClassification(
          item,
          "duplicate",
          "duplicate_same_occurrence",
          duplicateIds,
        ),
      );
      continue;
    }
    if (ambiguousIds.length > 0 && !representativeGroups.has(event._id)) {
      classifications.push(
        buildPendingModerationUniquenessClassification(
          item,
          "ambiguous",
          "ambiguous_same_date_occurrence",
          ambiguousIds,
        ),
      );
      continue;
    }
    if (normalizedFields?.extractionContractVersion === "event_evidence_v2") {
      const materialConflicts = getEffectiveEventEvidenceV2Conflicts(
        normalizedFields,
        prepared.candidate,
      );
      if (materialConflicts === null) {
        classifications.push(
          buildPendingModerationUniquenessClassification(
            item,
            "ineligible",
            "ineligible_source_policy",
          ),
        );
        continue;
      }
      if (materialConflicts.length > 0 || (event.sourceConflictFields?.length ?? 0) > 0) {
        classifications.push(
          buildPendingModerationUniquenessClassification(
            item,
            "ineligible",
            "ineligible_source_conflict",
          ),
        );
        continue;
      }
    }
    try {
      const humanReviewPatch =
        await assertHumanApprovalWithCanonicalVenueFallback(
          ctx,
          event,
          prepared,
          options.moderationNote,
        );
      approvals.set(item.id, { prepared, humanReviewPatch });
      classifications.push(
        buildPendingModerationUniquenessClassification(
          item,
          "unique",
          "unique_no_conflict",
        ),
      );
    } catch (error) {
      if (!isHumanApprovalIneligibleError(error)) throw error;
      classifications.push(
        buildPendingModerationUniquenessClassification(
          item,
          "ineligible",
          "ineligible_source_policy",
        ),
      );
    }
  }
  return {
    result: {
      complete: classifications.every(
        (item) => item.disposition !== "indeterminate",
      ),
      items: classifications,
    },
    reviewedEvents,
    approvals,
    representativeGroups,
  };
}
