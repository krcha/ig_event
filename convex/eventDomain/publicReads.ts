import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { paginateVisibleRows } from "../../lib/domain/publication/visible-pagination";
import {
  decodePublicationCursor,
  encodePublicationCursor,
} from "../../lib/domain/publication/cursor";
import {
  buildApprovedEventAutoCleanupGroups,
  type ApprovedEventDuplicateRecord,
} from "../../lib/events/approved-event-duplicates";
import {
  HUMAN_REVIEWED_LEGACY_SOURCE_POLICY_VERSION,
  hasHumanReviewedLegacySourcePolicyMarker,
} from "../../lib/events/event-update-precondition";
import { hasCrossPostCampaignAggregateAttestationField } from "../../lib/events/cross-post-campaign-aggregate-attestation";
import { isVenuePublic } from "../../lib/venues/venue-lifecycle";
import { venueRequiresPhysicalDetails } from "../../lib/taxonomy/venue-types";
import { requireAdminOrServiceSecret } from "../authz";
import { projectPublicEvent, publicPerformerSearchFields } from "../publicEventProjection";
import { programmeDisplay } from "./programme";
import { confirmedProgrammeBookmark, programmeRefs } from "./programmeSources";
import { programmeUpdateText } from "../../lib/events/programme-reconciliation";
import { pairedProgrammeNotice } from "../../lib/events/programme-review";
import { isEventPubliclyVisible, loadPublicationVenue, type PublicationVenueCache } from "../publicationPolicy";
import {
  resolvePublicationReadMode,
  type PublicationReadMode,
} from "../publicationCutover";
import type { PublicationSourceCache } from "../internal/publicationSourceReads";
import { PUBLICATION_POLICY_VERSION } from "../../lib/domain/publication/policy";
import { getConfirmedEventSchemaFacts } from "../../lib/events/confirmed-event-schema-facts";
import { isBoundDetailSource, readSourceDetails, readSplitSessionPrice } from "../../lib/events/source-details";
import { parseCanonicalEventPayload } from "../../lib/domain/occurrences/canonical-event-payload";
import { getEventArtistDisplayCredits } from "../../lib/events/event-artist-display-credits";
import { programmeCredits } from "../../lib/events/programme-labels";
import { loadPublicEventDiscoveryLabels } from "../eventDiscovery";
import { getDisplayEventTime, resolveEventTimeProvenance } from "../../lib/events/event-time";
import { toPublicCalendarOverviewRow } from "../../lib/events/public-calendar-overview-types";
import { projectPublicEventVenueDisplay } from "../../lib/events/public-event-venue-fields";
import { getEventDiscoveryTaxonomy } from "../../lib/taxonomy/event-discovery";

const PUBLIC_EVENT_PAGE_SIZE = 10;
const MATERIALIZED_PUBLIC_CALENDAR_PAGE_SIZE = 50;
const MAX_PUBLIC_EVENT_WINDOW_DAYS = 400;
const MAX_PUBLIC_CALENDAR_WINDOW_DAYS = 45;
const PUBLIC_DUPLICATE_DATE_COHORT_LIMIT = 25;
const DISCOVER_ORGANIC_SCAN_LIMIT = 120;
const DISCOVER_PROMOTION_SCAN_LIMIT = 120;

type PublicPaginationOptions = {
  cursor: string | null;
  numItems: number;
};

function buildPublicPaginationOptions(options: PublicPaginationOptions) {
  const requested = Number.isFinite(options.numItems)
    ? Math.trunc(options.numItems)
    : 1;
  return {
    cursor: options.cursor,
    numItems: Math.max(1, Math.min(PUBLIC_EVENT_PAGE_SIZE, requested)),
  };
}

async function paginatePublicationRows<TRaw, TVisible>(options: {
  cursor: string | null;
  loadRawPage: (options: {
    cursor: string | null;
    numItems: number;
  }) => Promise<{ continueCursor: string; isDone: boolean; page: TRaw[] }>;
  mode: PublicationReadMode;
  numItems: number;
  projectVisible: (rows: TRaw[]) => Promise<TVisible[]>;
}) {
  const page = await paginateVisibleRows({
    cursor: decodePublicationCursor(options.cursor, options.mode),
    loadRawPage: options.loadRawPage,
    numItems: options.numItems,
    projectVisible: options.projectVisible,
  });
  return {
    ...page,
    continueCursor: encodePublicationCursor(page.continueCursor, options.mode),
  };
}

function readDateParts(
  value: string,
): { day: number; month: number; year: number } | null {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  if (
    !Number.isFinite(year) ||
    !Number.isFinite(month) ||
    !Number.isFinite(day)
  ) {
    return null;
  }
  return { day, month, year };
}

function formatDateKey(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(
    2,
    "0",
  )}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

export function dateKeyToUtcMs(value: string): number | null {
  const parts = readDateParts(value);
  if (!parts) return null;
  const timestamp = Date.UTC(parts.year, parts.month - 1, parts.day);
  return formatDateKey(new Date(timestamp)) === value ? timestamp : null;
}

export function assertPublicEventDateWindow(
  fromDate: string,
  beforeDate: string,
  maximumDays: number,
): void {
  const fromTimestamp = dateKeyToUtcMs(fromDate);
  const beforeTimestamp = dateKeyToUtcMs(beforeDate);
  const spanDays =
    fromTimestamp === null || beforeTimestamp === null
      ? Number.NaN
      : (beforeTimestamp - fromTimestamp) / 86_400_000;
  if (!Number.isInteger(spanDays) || spanDays < 1 || spanDays > maximumDays) {
    throw new Error(
      `Public event date window must span 1-${maximumDays} days using valid YYYY-MM-DD dates.`,
    );
  }
}

function addDaysToDateKey(value: string, days: number): string {
  const parts = readDateParts(value);
  if (!parts) return value;
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  date.setUTCDate(date.getUTCDate() + days);
  return formatDateKey(date);
}

function getUtcDayForDateKey(value: string): number {
  const parts = readDateParts(value);
  if (!parts) return 1;
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay();
}

function getUpcomingWeekendDates(today: string): Set<string> {
  const day = getUtcDayForDateKey(today);
  const startOffset = day >= 1 && day <= 4 ? 5 - day : 0;
  const endOffset =
    day === 5 ? 2 : day === 6 ? 1 : day === 0 ? 0 : startOffset + 2;
  const dates = new Set<string>();
  for (let offset = startOffset; offset <= endOffset; offset += 1) {
    const date = addDaysToDateKey(today, offset);
    const dateDay = getUtcDayForDateKey(date);
    if (dateDay === 5 || dateDay === 6 || dateDay === 0) dates.add(date);
  }
  return dates;
}

async function loadPublicVenueIdsForEvents(
  ctx: QueryCtx,
  events: Doc<"events">[],
  venueCache?: PublicationVenueCache,
): Promise<{
  physicalVenueIds: Set<Id<"venues">>;
  publicVenueIds: Set<Id<"venues">>;
  venuesById: Map<Id<"venues">, Doc<"venues">>;
}> {
  const venueIds = [
    ...new Set(
      events
        .map((event) => event.venueId)
        .filter((id): id is Id<"venues"> => id !== undefined),
    ),
  ];
  const venues = await Promise.all(
    venueIds.map((venueId) => loadPublicationVenue(ctx, venueId, venueCache)),
  );
  const publicVenues = venues.filter(
    (venue): venue is Doc<"venues"> => venue !== null && isVenuePublic(venue),
  );
  return {
    physicalVenueIds: new Set(publicVenues
      .filter((venue) => venueRequiresPhysicalDetails(venue.category))
      .map((venue) => venue._id)),
    publicVenueIds: new Set(publicVenues.map((venue) => venue._id)),
    venuesById: new Map(venues.filter((venue): venue is Doc<"venues"> => venue !== null)
      .map((venue) => [venue._id, venue])),
  };
}

type VisibleWindowRow = {
  source: Doc<"events">;
  event: ReturnType<typeof projectPublicEvent>;
  physicalVenue?: Doc<"venues">;
};

async function projectGroundedPublicEventRows(
  ctx: QueryCtx,
  groundedEvents: Doc<"events">[],
  requirePublicVenue: boolean,
  venueCache?: PublicationVenueCache,
  display: "cards" | "overview" = "cards",
): Promise<VisibleWindowRow[]> {
  const { physicalVenueIds, publicVenueIds, venuesById } = await loadPublicVenueIdsForEvents(ctx, groundedEvents, venueCache);
  const rows: VisibleWindowRow[] = [];
  const displayRows = display === "cards" ? await Promise.all(groundedEvents.map(event =>
    event.programmeStart || event.reviewedSourceUpdate ? programmeDisplay(ctx, event) : event)) : groundedEvents;
  for (const [index, event] of groundedEvents.entries()) {
    if (requirePublicVenue && (!event.venueId || !publicVenueIds.has(event.venueId))) continue;
    const linked = event.venueId ? venuesById.get(event.venueId) : undefined;
    const physical = event.venueId !== undefined && physicalVenueIds.has(event.venueId);
    rows.push({
      source: event,
      // Counts and search use neither the confirmed start nor the price.
      // Avoid fetching the supporting event and scraped post just for those fields.
      event: projectPublicEvent(displayRows[index], physical, linked),
      physicalVenue: physical ? linked : undefined,
    });
  }
  return rows;
}

// Keep source evidence local to this query snapshot. A multi-event post
// needs one indexed post/receipt lookup, but each event still proves its
// own visibility. The page already contains full representative documents.
function pageSourceReads(events: Doc<"events">[]): PublicationSourceCache {
  return {
    posts: new Map(),
    receipts: new Map(),
    representatives: new Map(events.map(event => [event._id, Promise.resolve(event)])),
  };
}

async function projectPublicEventPage(ctx: QueryCtx, events: Doc<"events">[]) {
  const venueCache: PublicationVenueCache = new Map();
  const sourceCache = pageSourceReads(events);
  const visibility = await Promise.all(
    events.map((event) => isEventPubliclyVisible(ctx, event, { venueCache, sourceCache })),
  );
  const grounded = events.filter((_, index) => visibility[index]);
  return (await projectGroundedPublicEventRows(ctx, grounded, false, venueCache)).map(({ event }) => event);
}

function usesEventEvidenceV2(event: Doc<"events">): boolean {
  try {
    const normalized = JSON.parse(
      event.normalizedFieldsJson ?? "null",
    ) as unknown;
    if (
      normalized &&
      typeof normalized === "object" &&
      !Array.isArray(normalized) &&
      ((normalized as Record<string, unknown>).extractionContractVersion ===
        "event_evidence_v2" ||
        (normalized as Record<string, unknown>).sourceGroundingVersion === 5 ||
        (normalized as Record<string, unknown>).sourceGroundingEvidence ===
          "persisted_openai_event_evidence_v2")
    ) {
      return true;
    }
  } catch {
  }
  try {
    const raw = JSON.parse(event.rawExtractionJson ?? "null") as unknown;
    return Boolean(
      raw &&
      typeof raw === "object" &&
      !Array.isArray(raw) &&
      (raw as Record<string, unknown>).extraction_contract_version ===
        "event_evidence_v2",
    );
  } catch {
    return false;
  }
}

function hasCurrentPublication(event: Doc<"events">) {
  return event.status === "approved" &&
    event.publicationPolicyVersion === PUBLICATION_POLICY_VERSION &&
    event.publicationState === "publishable" &&
    event.publicationReason === "canonical_source_grounding_verified";
}

// The materialized path requires a caller that has already checked the venue.
export function isCalendarCandidateAtPublicVenue(
  ctx: QueryCtx,
  event: Doc<"events">,
  mode: PublicationReadMode,
  venueCache?: PublicationVenueCache,
  sourceCache?: PublicationSourceCache,
) {
  if (mode === "materialized") return hasCurrentPublication(event);
  // A persisted decision always requires strict visibility checks. Only
  // never-migrated events need their extraction JSON parsed for legacy eligibility.
  const requiresLiveGroundingCheck =
    event.publicationPolicyVersion !== undefined || event.publicationState !== undefined ||
    event.humanReviewedLegacySourcePolicyVersion === HUMAN_REVIEWED_LEGACY_SOURCE_POLICY_VERSION ||
    hasCrossPostCampaignAggregateAttestationField(event.normalizedFieldsJson) ||
    usesEventEvidenceV2(event) ||
    hasHumanReviewedLegacySourcePolicyMarker(event.normalizedFieldsJson);
  return isEventPubliclyVisible(ctx, event, {
    allowNeverMigratedApproved: !requiresLiveGroundingCheck,
    venueCache,
    sourceCache,
  });
}

async function filterLegacyCompatiblePublicEvents(
  ctx: QueryCtx,
  events: Doc<"events">[],
  venueCache?: PublicationVenueCache,
): Promise<Doc<"events">[]> {
  const sourceCache = pageSourceReads(events);
  const visibility = await Promise.all(
    events.map(event => isCalendarCandidateAtPublicVenue(ctx, event, "compatibility", venueCache, sourceCache)),
  );
  return events.filter((_, index) => visibility[index]);
}

async function projectLegacyCompatiblePublicEventPage(
  ctx: QueryCtx,
  events: Doc<"events">[],
) {
  return (await loadVisibleWindowRows(ctx, events, "compatibility")).map(({ event }) => event);
}

async function loadVisibleWindowRows(
  ctx: QueryCtx, events: Doc<"events">[], mode: PublicationReadMode,
  display: "cards" | "overview" = "cards",
) {
  if (mode === "compatibility") {
    const venueCache: PublicationVenueCache = new Map();
    const grounded = await filterLegacyCompatiblePublicEvents(ctx, events, venueCache);
    return projectGroundedPublicEventRows(ctx, grounded, false, venueCache, display);
  }
  const currentPublishableEvents = events.filter(hasCurrentPublication);
  return projectGroundedPublicEventRows(ctx, currentPublishableEvents, true, undefined, display);
}

function toApprovedEventDuplicateRecord(
  event: Doc<"events">,
): ApprovedEventDuplicateRecord {
  return {
    id: event._id,
    title: event.title,
    date: event.date,
    time: event.time ?? null,
    venue: event.venue,
    artists: event.artists,
    description: event.description ?? null,
    imageUrl: event.imageUrl ?? null,
    instagramPostUrl: event.instagramPostUrl ?? null,
    instagramPostId: event.instagramPostId ?? null,
    ticketPrice: event.ticketPrice ?? null,
    eventType: event.eventType,
    sourceCaption: event.sourceCaption ?? null,
    sourcePostedAt: event.sourcePostedAt ?? null,
    normalizedFieldsJson: event.normalizedFieldsJson ?? null,
    createdAt: event.createdAt,
    updatedAt: event.updatedAt,
  };
}

async function loadApprovedDateCohort(
  ctx: QueryCtx,
  date: string,
): Promise<Doc<"events">[] | null> {
  const cohort = await ctx.db
    .query("events")
    .withIndex("by_status_date", (q) =>
      q.eq("status", "approved").eq("date", date),
    )
    .take(PUBLIC_DUPLICATE_DATE_COHORT_LIMIT + 1);
  if (cohort.length > PUBLIC_DUPLICATE_DATE_COHORT_LIMIT) return null;
  const visibility = await Promise.all(
    cohort.map((event) => isEventPubliclyVisible(ctx, event)),
  );
  return cohort.filter((_, index) => visibility[index]);
}

export async function getPublicDuplicateEventIds(
  ctx: QueryCtx,
  page: Doc<"events">[],
): Promise<Set<Id<"events">>> {
  if (page.length === 0) return new Set();
  const eventsByDate = new Map<string, Doc<"events">[]>();
  for (const event of page) {
    const cohort = eventsByDate.get(event.date) ?? [];
    cohort.push(event);
    eventsByDate.set(event.date, cohort);
  }
  const boundaryDates = new Set([page[0].date, page[page.length - 1].date]);
  for (const date of boundaryDates) {
    const completeCohort = await loadApprovedDateCohort(ctx, date);
    if (completeCohort === null) eventsByDate.delete(date);
    else eventsByDate.set(date, completeCohort);
  }
  const duplicateIds = new Set<Id<"events">>();
  for (const cohort of eventsByDate.values()) {
    if (
      cohort.length < 2 ||
      cohort.length > PUBLIC_DUPLICATE_DATE_COHORT_LIMIT
    ) {
      continue;
    }
    const groups = buildApprovedEventAutoCleanupGroups(
      cohort.map(toApprovedEventDuplicateRecord),
    );
    for (const group of groups) {
      for (const duplicateId of group.duplicateEventIds) {
        duplicateIds.add(duplicateId as Id<"events">);
      }
    }
  }
  return duplicateIds;
}

async function loadApprovedWindowRawPage(
  ctx: QueryCtx,
  mode: PublicationReadMode,
  options: {
    beforeDate?: string;
    cursor: string | null;
    fromDate: string;
    numItems: number;
  },
) {
  const pagination = {
    cursor: options.cursor,
    numItems: options.numItems,
  };
  if (mode === "materialized") {
    return ctx.db
      .query("events")
      .withIndex("by_publicationState_date", (q) => {
        const publishable = q
          .eq("publicationState", "publishable")
          .gte("date", options.fromDate);
        return options.beforeDate
          ? publishable.lt("date", options.beforeDate)
          : publishable;
      })
      .paginate(pagination);
  }
  return ctx.db
    .query("events")
    .withIndex("by_status_date", (q) => {
      const approved = q.eq("status", "approved").gte("date", options.fromDate);
      return options.beforeDate
        ? approved.lt("date", options.beforeDate)
        : approved;
    })
    .paginate(pagination);
}

export async function loadSourceDetails(ctx: QueryCtx, event: Doc<"events">) {
  if (event.status !== "approved" || event.reviewedDuplicateOf ||
    !event.venueId || !event.sourceOccurrenceKey ||
    event.moderationNote || event.reviewedBy || event.reviewedAt ||
    event.publicationReason !== "canonical_source_grounding_verified" ||
    event.publicationPolicyVersion !== PUBLICATION_POLICY_VERSION ||
    event.publicationState !== "publishable") return {};
  if (event.reviewedSourceUpdate) {
    if (event.reviewedSourceUpdate.text !== pairedProgrammeNotice) return {};
    const extra = await ctx.db.get(event.reviewedSourceUpdate.sourceEventId);
    if (extra?.reviewedDuplicateOf !== event._id || extra.instagramPostUrl !== event.reviewedSourceUpdate.sourceUrl ||
        extra.venueId !== event.venueId || extra.date !== event.date || extra.time !== event.time) return {};
  }
  const sessionPrice = readSplitSessionPrice(event);
  if (!sessionPrice && !isBoundDetailSource(event)) return {};
  const rows = await ctx.db.query("sourceOccurrences")
    .withIndex("by_canonical_event", (q) => q.eq("canonicalEventId", event._id)).take(5);
  if (!rows.length || rows.length > 4 || (sessionPrice && rows.length !== 1) ||
    new Set(rows.map((row) => row.sourceIdentity)).size !== rows.length ||
    rows.filter((row) => row.sourceOccurrenceKey === event.sourceOccurrenceKey).length !== 1) return {};
  const others = [];
  for (const row of rows) {
    if (row.state !== "satisfied" || row.venueResolutionStatus !== "resolved" ||
        row.venueId !== event.venueId || row.occurrenceDateKey !== event.date) return {};
    const payload = parseCanonicalEventPayload(row.canonicalEventJson);
    if (!payload || payload.requestedStatus !== "approved" || payload.sourceConflictFields.length ||
        (sessionPrice && payload.ticketPrice)) return {};
    const post = await ctx.db.get(row.sourceDocumentId);
    if (!post?.caption || post.processingStatus !== "completed" ||
      post.sourceRevision !== row.sourceRevision || post.canonicalSourceUrl !== row.canonicalSourceUrl) return {};
    if (row.sourceOccurrenceKey === event.sourceOccurrenceKey) {
      if (post.postId !== event.instagramPostId || post.caption.trim() !== event.sourceCaption?.trim() ||
          payload.normalizedFieldsJson !== event.normalizedFieldsJson) return {};
    } else {
      if (post.postId === event.instagramPostId) return {};
      others.push({
        ...payload, sourceCaption: post.caption, title: event.title, venueId: event.venueId,
        venue: event.venue, date: event.date, artists: event.artists,
      });
    }
  }
  return sessionPrice ? { ticketPrice: sessionPrice } : readSourceDetails(event, others);
}

export async function getPublicApprovedEventHandler(
  ctx: QueryCtx,
  args: { id: string; includeEventTaxonomy?: boolean; followReviewedBookmark?: boolean },
) {
  const eventId = ctx.db.normalizeId("events", args.id);
  if (!eventId) return null;
  let event = await ctx.db.get(eventId);
  if (!event || event.status !== "approved") return null;
  if (event.reviewedDuplicateOf) {
    if (!args.followReviewedBookmark) return null;
    const canonical = await ctx.db.get(event.reviewedDuplicateOf);
    if (!canonical || canonical.status !== "approved" || canonical.reviewedDuplicateOf ||
      (canonical.reviewedSourceUpdate?.sourceEventId !== event._id &&
        !(await programmeRefs(ctx, canonical))?.some(ref => ref.event === eventId) &&
        !await confirmedProgrammeBookmark(ctx, event, canonical))) return null;
    event = canonical;
  }
  const materialized =
    event.publicationState === "publishable" &&
    event.publicationPolicyVersion === PUBLICATION_POLICY_VERSION &&
    (await resolvePublicationReadMode(ctx)) === "materialized";
  const [row] = await loadVisibleWindowRows(ctx, [event], materialized ? "materialized" : "compatibility");
  const projected = row?.event;
  if (!projected) return null;
  const structuredDataFacts = getConfirmedEventSchemaFacts(event, projected.venueId);
  if (structuredDataFacts && projected.reviewedSourceUpdate?.text === programmeUpdateText && projected.time !== event.time) {
    if (projected.timeStatus === "confirmed" && projected.time) structuredDataFacts.time = projected.time.slice(0, 5);
    else delete structuredDataFacts.time;
  }
  const artistDisplayCredits = projected.artists.length === event.artists.length
    ? programmeCredits(getEventArtistDisplayCredits(event), event.sourceCaption) : [];
  const discovery = args.includeEventTaxonomy
    ? await loadPublicEventDiscoveryLabels(ctx, event, true)
    : undefined;
  const { genre, ...details } = args.includeEventTaxonomy && structuredDataFacts
    ? await loadSourceDetails(ctx, event) : {};
  const taxonomy = genre && (discovery?.eventTaxonomy ?? getEventDiscoveryTaxonomy(projected));
  return {
    ...projected,
    ...discovery,
    ...details,
    ...(projected.reviewedSourceUpdate?.text === programmeUpdateText && projected.ticketPrice
      ? { ticketPrice: projected.ticketPrice } : {}),
    ...(taxonomy && !taxonomy.genres.length && ["party", "live"].includes(taxonomy.primaryCategory)
      ? { eventTaxonomy: { ...taxonomy, genres: [genre] } } : {}),
    ...(structuredDataFacts ? { structuredDataFacts } : {}),
    ...(artistDisplayCredits.some((credit, index) => credit !== projected.artists[index])
      ? { artistDisplayCredits }
      : {}),
  };
}

export async function listPublicEventsWindowHandler(
  ctx: QueryCtx,
  args: {
    beforeDate: string;
    fromDate: string;
    paginationOpts: PublicPaginationOptions;
  },
) {
  assertPublicEventDateWindow(
    args.fromDate,
    args.beforeDate,
    MAX_PUBLIC_EVENT_WINDOW_DAYS,
  );
  const pagination = buildPublicPaginationOptions(args.paginationOpts);
  const readMode = await resolvePublicationReadMode(ctx);
  return paginatePublicationRows({
    cursor: pagination.cursor,
    mode: readMode,
    numItems: pagination.numItems,
    loadRawPage: ({ cursor, numItems }) =>
      loadApprovedWindowRawPage(ctx, readMode, {
        beforeDate: args.beforeDate,
        cursor,
        fromDate: args.fromDate,
        numItems,
      }),
    projectVisible: (events) =>
      projectLegacyCompatiblePublicEventPage(ctx, events),
  });
}

function toPublicCalendarEvent({ event, source }: VisibleWindowRow) {
  return {
    _id: event._id,
    ...publicPerformerSearchFields(source),
    artists: event.artists,
    date: event.date,
    ...(event.description ? { description: event.description } : {}),
    eventType: event.eventType,
    status: event.status,
    title: event.title,
    venue: event.venue,
    createdAt: event.createdAt,
    updatedAt: event.updatedAt,
    ...(event.instagramPostId
      ? { instagramPostId: event.instagramPostId }
      : {}),
    ...(event.instagramPostUrl
      ? { instagramPostUrl: event.instagramPostUrl }
      : {}),
    ...(event.ticketPrice ? { ticketPrice: event.ticketPrice } : {}),
    ...(event.time ? { time: event.time } : {}),
    ...(event.timeSource ? { timeSource: event.timeSource } : {}),
    ...(event.timeEvidenceText
      ? { timeEvidenceText: event.timeEvidenceText }
      : {}),
    ...(event.timeConfidence !== undefined
      ? { timeConfidence: event.timeConfidence }
      : {}),
    ...(event.timeStatus ? { timeStatus: event.timeStatus } : {}),
    ...(event.timeEvidenceKind ? { timeEvidenceKind: event.timeEvidenceKind } : {}),
    ...(event.venueCategory ? { venueCategory: event.venueCategory } : {}),
    ...(event.venueId ? { venueId: event.venueId } : {}),
    ...(event.venueInstagramHandle
      ? { venueInstagramHandle: event.venueInstagramHandle }
      : {}),
    ...(event.venueLatitude !== undefined
      ? { venueLatitude: event.venueLatitude }
      : {}),
    ...(event.venueLocation ? { venueLocation: event.venueLocation } : {}),
    ...(event.venueLongitude !== undefined
      ? { venueLongitude: event.venueLongitude }
      : {}),
  };
}

type CalendarWindow = { beforeDate: string; fromDate: string; cursor?: string | null };

async function paginatePublicCalendarWindow<T>(
  ctx: QueryCtx,
  args: CalendarWindow,
  project: (rows: VisibleWindowRow[]) => Promise<T[]>,
  display: "cards" | "overview" = "cards",
) {
  assertPublicEventDateWindow(
    args.fromDate,
    args.beforeDate,
    MAX_PUBLIC_CALENDAR_WINDOW_DAYS,
  );
  const readMode = await resolvePublicationReadMode(ctx);
  return paginatePublicationRows({
    cursor: args.cursor ?? null,
    mode: readMode,
    numItems:
      readMode === "materialized"
        ? MATERIALIZED_PUBLIC_CALENDAR_PAGE_SIZE
        : PUBLIC_EVENT_PAGE_SIZE,
    loadRawPage: ({ cursor, numItems }) =>
      loadApprovedWindowRawPage(ctx, readMode, {
        beforeDate: args.beforeDate,
        cursor,
        fromDate: args.fromDate,
        numItems,
      }),
    projectVisible: async (events) => project(await loadVisibleWindowRows(ctx, events, readMode, display)),
  });
}

export async function listPublicCalendarEventsWindowPaginatedHandler(
  ctx: QueryCtx,
  args: CalendarWindow & { includeEventTaxonomy?: boolean; includePerformerGenreResearch?: boolean },
) {
  return paginatePublicCalendarWindow(ctx, args, async (rows) => {
    const projected = rows.map(toPublicCalendarEvent);
    if (!args.includeEventTaxonomy) return projected;
    return Promise.all(projected.map(async (event) => {
      const discovery = await loadPublicEventDiscoveryLabels(ctx, event, args.includePerformerGenreResearch === true);
      return discovery ? { ...event, ...discovery } : event;
    }));
  });
}

export async function listPublicCalendarOverviewRowsPaginatedHandler(ctx: QueryCtx, args: CalendarWindow) {
  return paginatePublicCalendarWindow(ctx, args, (rows) => Promise.all(rows.map(async (row) => {
    const event = toPublicCalendarEvent(row);
    const discovery = await loadPublicEventDiscoveryLabels(ctx, event, false);
    const display = projectPublicEventVenueDisplay(event, row.physicalVenue);
    return toPublicCalendarOverviewRow({ ...display, ...discovery });
  })), "overview");
}

export async function listPublicRecommendationWindowPaginatedHandler(ctx: QueryCtx, args: CalendarWindow) {
  return paginatePublicCalendarWindow(ctx, args, (rows) => Promise.all(rows.map(async ({ event, physicalVenue }) => {
    const discovery = await loadPublicEventDiscoveryLabels(ctx, event, true);
    const research = discovery?.performerGenreResearch;
    const venue = physicalVenue?.name ?? event.venue;
    const time = getDisplayEventTime(event.time);
    return {
      _id: event._id, title: event.title, venue, date: event.date, artists: event.artists.slice(0, 12),
      ...(event.venueId ? { venueId: event.venueId } : {}),
      ...(research?.sources.length ? { genreResearched: true as const } : {}),
      ...(event.ticketPrice ? { ticketPrice: event.ticketPrice } : {}),
      ...(time ? { time } : {}),
      timeStatus: event.timeEvidenceKind && event.timeEvidenceKind !== "start_time_stated"
        ? "unknown" as const : resolveEventTimeProvenance(event).status,
      status: "approved" as const,
      eventTaxonomy: discovery?.eventTaxonomy ?? getEventDiscoveryTaxonomy({ ...event, venue }),
      genreEstimated: Boolean(research && "estimated" in research && research.estimated === true),
    };
  })));
}

export async function listApprovedUpcomingByDatePaginatedHandler(
  ctx: QueryCtx,
  args: {
    fromDate: string;
    paginationOpts: PublicPaginationOptions;
    serviceSecret?: string;
  },
) {
  await requireAdminOrServiceSecret(ctx, args.serviceSecret);
  const pagination = buildPublicPaginationOptions(args.paginationOpts);
  const readMode = await resolvePublicationReadMode(ctx);
  return paginatePublicationRows({
    cursor: pagination.cursor,
    mode: readMode,
    numItems: pagination.numItems,
    loadRawPage: ({ cursor, numItems }) =>
      loadApprovedWindowRawPage(ctx, readMode, {
        cursor,
        fromDate: args.fromDate,
        numItems,
      }),
    projectVisible: (events) => projectPublicEventPage(ctx, events),
  });
}

function isPromotionActive(
  event: { date: string; promotionEnd?: string; promotionStart?: string },
  today: string,
): boolean {
  return Boolean(
    event.date >= today &&
    event.promotionStart &&
    event.promotionEnd &&
    event.promotionStart <= today &&
    today <= event.promotionEnd,
  );
}

function comparePromotionEvents(
  left: {
    _id: Id<"events">;
    date: string;
    promotionPriority?: number;
    title: string;
  },
  right: {
    _id: Id<"events">;
    date: string;
    promotionPriority?: number;
    title: string;
  },
): number {
  const leftPriority = left.promotionPriority ?? Number.POSITIVE_INFINITY;
  const rightPriority = right.promotionPriority ?? Number.POSITIVE_INFINITY;
  if (leftPriority !== rightPriority) return leftPriority - rightPriority;
  const dateResult = left.date.localeCompare(right.date);
  if (dateResult !== 0) return dateResult;
  const titleResult = left.title.localeCompare(right.title, undefined, {
    sensitivity: "base",
  });
  return titleResult !== 0 ? titleResult : left._id.localeCompare(right._id);
}

function compareOrganicEvents(
  left: { _id: Id<"events">; date: string; time?: string; title: string },
  right: { _id: Id<"events">; date: string; time?: string; title: string },
): number {
  const dateResult = left.date.localeCompare(right.date);
  if (dateResult !== 0) return dateResult;
  const timeResult = (left.time ?? "99:99").localeCompare(
    right.time ?? "99:99",
  );
  if (timeResult !== 0) return timeResult;
  const titleResult = left.title.localeCompare(right.title, undefined, {
    sensitivity: "base",
  });
  return titleResult !== 0 ? titleResult : left._id.localeCompare(right._id);
}

function hasFreeTicketPrice(value: string | undefined): boolean {
  const normalized = value
    ?.normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase()
    .replace(/\s+/g, " ")
    .trim();
  return (
    normalized === "0" ||
    normalized === "free" ||
    normalized === "besplatno" ||
    normalized === "slobodan ulaz" ||
    normalized === "slobodne donacije" ||
    normalized === "donacije"
  );
}

function loadPromotionCandidates(
  ctx: QueryCtx,
  mode: PublicationReadMode,
  tier: "featured" | "promoted",
) {
  return mode === "materialized"
    ? ctx.db
        .query("events")
        .withIndex("by_publicationState_promotionTier", (q) =>
          q.eq("publicationState", "publishable").eq("promotionTier", tier),
        )
        .take(DISCOVER_PROMOTION_SCAN_LIMIT)
    : ctx.db
        .query("events")
        .withIndex("by_status_promotionTier", (q) =>
          q.eq("status", "approved").eq("promotionTier", tier),
        )
        .take(DISCOVER_PROMOTION_SCAN_LIMIT);
}

function loadDiscoverDateCandidates(ctx: QueryCtx, mode: PublicationReadMode, today: string) {
  return mode === "materialized"
    ? ctx.db
        .query("events")
        .withIndex("by_publicationState_date", (q) =>
          q.eq("publicationState", "publishable").gte("date", today))
        .take(DISCOVER_ORGANIC_SCAN_LIMIT)
    : ctx.db
        .query("events")
        .withIndex("by_status_date", (q) => q.eq("status", "approved").gte("date", today))
        .take(DISCOVER_ORGANIC_SCAN_LIMIT);
}

export async function getDiscoverFeedHandler(
  ctx: QueryCtx,
  args: { today: string },
) {
  const readMode = await resolvePublicationReadMode(ctx);
  const venueCache: PublicationVenueCache = new Map();
  const [featuredCandidates, promotedCandidates] = await Promise.all([
    loadPromotionCandidates(ctx, readMode, "featured"),
    loadPromotionCandidates(ctx, readMode, "promoted"),
  ]);
  const [visibleFeaturedCandidates, visiblePromotedCandidates] =
    await Promise.all([
      filterLegacyCompatiblePublicEvents(ctx, featuredCandidates, venueCache),
      filterLegacyCompatiblePublicEvents(ctx, promotedCandidates, venueCache),
    ]);
  const featured = visibleFeaturedCandidates
    .filter((event) => isPromotionActive(event, args.today))
    .sort(comparePromotionEvents)
    .slice(0, 1);
  const promoted = visiblePromotedCandidates
    .filter((event) => isPromotionActive(event, args.today))
    .sort(comparePromotionEvents)
    .slice(0, 10);
  const paidIds = new Set([...featured, ...promoted].map((event) => event._id));

  // The date index is ascending. With an identical start and raw row cap,
  // both tonight and the weekend are prefixes of the free-admission scan.
  const weekendDates = getUpcomingWeekendDates(args.today);
  const candidates = await loadDiscoverDateCandidates(ctx, readMode, args.today);
  const organic = (await filterLegacyCompatiblePublicEvents(ctx, candidates, venueCache))
    .filter(event => !paidIds.has(event._id))
    .sort(compareOrganicEvents);
  const tonight = organic.filter(event => event.date === args.today).slice(0, 12);
  const weekend = organic.filter(event => weekendDates.has(event.date)).slice(0, 12);
  const free = organic.filter(event => hasFreeTicketPrice(event.ticketPrice)).slice(0, 12);

  const selectedEvents = [
    ...featured,
    ...free,
    ...promoted,
    ...tonight,
    ...weekend,
  ];
  const { physicalVenueIds, venuesById } = await loadPublicVenueIdsForEvents(ctx, selectedEvents, venueCache);
  const starts = new Map<Id<"events">, Doc<"events">>();
  for (const event of selectedEvents) {
    if ((event.programmeStart || event.reviewedSourceUpdate) && !starts.has(event._id)) starts.set(event._id, await programmeDisplay(ctx, event));
  }
  const projectGroup = (events: Doc<"events">[]) =>
    events.map((event) =>
      projectPublicEvent(
        starts.get(event._id) ?? event,
        event.venueId !== undefined && physicalVenueIds.has(event.venueId),
        event.venueId ? venuesById.get(event.venueId) : undefined,
      ),
    );
  return {
    featured: projectGroup(featured),
    free: projectGroup(free),
    promoted: projectGroup(promoted),
    tonight: projectGroup(tonight),
    weekend: projectGroup(weekend),
  };
}
