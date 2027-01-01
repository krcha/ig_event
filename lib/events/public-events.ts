import "server-only";

import { ConvexHttpClient } from "convex/browser";
import type { FunctionReference } from "convex/server";

import {
  resolveEventTimeProvenance,
  resolveEventTimeDisplay,
  type EventDayPeriod,
  type EventTimeDisplaySource,
  type EventTimeSource,
  type EventTimeStatus,
} from "@/lib/events/event-time";
import {
  projectPublicEventVenueDisplay,
  sanitizeVenueLinkedPublicEventFields,
} from "@/lib/events/public-event-venue-fields";
import { sortPublicEventsByDateVenueTimeTitle } from "@/lib/events/public-event-sort";
import {
  buildCanonicalVenueNamesByHandle,
  canonicalizeVenueName,
  normalizeHandle,
  toSearchableText,
} from "@/lib/pipeline/venue-normalization";
import { chunkPublicVenueIds, loadPublicVenueBatches } from "@/lib/events/public-venue-batching";
import { getCalendarConvexUrl } from "@/lib/events/calendar-convex-url";
import { buildPublicCalendarDateWindows } from "@/lib/events/public-calendar-windows";
import { isPriorityCalendarWindow, prunePublicEventReadCache } from "@/lib/events/public-event-read-cache";
import { fetchPublicQuery, runPublicEventRead } from "@/lib/events/public-query-limit";
import type { VenueHoursCacheFields } from "@/lib/venues/venue-hours-cache";
import type { EventDiscoveryTaxonomy } from "@/lib/taxonomy/event-discovery";
import type { PerformerGenreSource } from "@/lib/taxonomy/performer-genre-research";

export type EventStatus = "pending" | "approved" | "rejected";
export type EventDateEvidenceSource = "caption" | "poster" | "alt_text" | "unknown";
export type EventTimeEvidenceKind =
  | "start_time_stated"
  | "not_stated"
  | "unreadable"
  | "doors_open_only";
const APPROVED_EVENTS_SCAN_BATCH_SIZE = 100;
const PUBLIC_EVENTS_CACHE_MAX_ENTRIES = 48;
const PUBLIC_EVENTS_CACHE_TTL_MS = 60_000;

const DEFAULT_PUBLIC_EVENTS_WINDOW_DAYS = 90;
const DEFAULT_PUBLIC_EVENTS_PAGE_SIZE = 50;
const MAX_PUBLIC_EVENTS_PAGE_SIZE = 50;

export type PublicEvent = {
  _id: string;
  title: string;
  date: string;
  dateEvidenceText?: string;
  dateEvidenceSource?: EventDateEvidenceSource;
  dateEvidenceIsRelative?: boolean;
  dateEvidenceResolvedDate?: string;
  time?: string;
  timeSource?: EventTimeSource;
  timeEvidenceText?: string;
  timeConfidence?: number;
  timeStatus?: EventTimeStatus;
  timeEvidenceKind?: EventTimeEvidenceKind;
  dayPeriod?: EventDayPeriod;
  displayTimeEnd?: string;
  displayTimeLabel?: string;
  displayTimeSource?: EventTimeDisplaySource;
  displayTimeStart?: string;
  venue: string;
  venueAliases?: string[];
  performerSearchNames?: string[];
  venueCategory?: string;
  venueHours?: VenueHoursCacheFields;
  venueId?: string;
  venueInstagramFollowerCount?: number;
  venueInstagramHandle?: string;
  venueLatitude?: number;
  venueLocation?: string;
  venueLongitude?: number;
  artists: string[];
  eventType: string;
  eventTaxonomy?: EventDiscoveryTaxonomy;
  performerGenreResearch?: { sources: PerformerGenreSource[]; estimated?: true };
  ticketPrice?: string;
  attendance?: number | string;
  attendanceCount?: number | string;
  attendeeCount?: number | string;
  attendees?: number | string;
  attendeesCount?: number | string;
  going?: number | string;
  goingCount?: number | string;
  sourcePostedAt?: string;
  sourceCaption?: string;
  description?: string;
  reviewedSourceUpdate?: {
    text: string;
    sourceUrl: string;
    sourceEventId: string;
  };
  imageUrl?: string;
  imageStorageId?: string;
  instagramHandle?: string;
  instagramPostUrl?: string;
  instagramPostId?: string;
  status: EventStatus;
  createdAt: number;
  updatedAt: number;
};

type VenueRecord = {
  _id: string;
  aliases?: string[];
  name: string;
  instagramHandle: string;
  category?: string | null;
  googlePlaceId?: string | null;
  hoursError?: string | null;
  hoursExpiresAt?: number | null;
  hoursFetchedAt?: number | null;
  hoursJson?: string | null;
  hoursSource?: "osm" | "google" | "manual" | "none" | null;
  hoursTimezone?: string | null;
  instagramFollowerCount?: number | null;
  latitude?: number | null;
  location?: string | null;
  longitude?: number | null;
  neighborhood?: string | null;
  osmElementId?: string | null;
  osmElementType?: string | null;
};

type PublicEventsCacheEntry = {
  expiresAt: number;
  priority: boolean;
  promise: Promise<PublicEvent[]>;
};

type VenueLookup = {
  canonicalVenueNamesByHandle: Record<string, string>;
  publicVenueIds: Set<string>;
  venuesById: Map<string, VenueRecord>;
  venuesByHandle: Map<string, VenueRecord>;
  venuesByName: Map<string, VenueRecord>;
};

// Next can load different module copies for the agenda, Planner and map.
// Keep the existing TTL and limits across those bundles in one process.
const publicEventsKey = Symbol.for("eventzeka.public-events.v1");
const publicEventsCache: Map<string, PublicEventsCacheEntry> = (globalThis as typeof globalThis & {
  [publicEventsKey]?: Map<string, PublicEventsCacheEntry>;
})[publicEventsKey] ??= new Map();

type PaginatedEventsResponse = {
  page: PublicEvent[];
  continueCursor: string;
  isDone: boolean;
};

type LoadUpcomingApprovedEventsOptions = {
  daysInPast?: number;
  daysAhead?: number;
  fromDate?: string;
  beforeDate?: string;
};

const listPublicEventsWindowQuery =
  "events:listPublicEventsWindow" as unknown as FunctionReference<"query">;
const listPublicCalendarEventsWindowQuery =
  "events:listPublicCalendarEventsWindowPaginated" as unknown as FunctionReference<"query">;
const listPublicVenueFieldsByIdsQuery =
  "venues:listPublicVenueFieldsByIds" as unknown as FunctionReference<"query">;
const listPublicActiveVenueFieldsQuery =
  "venues:listPublicActiveVenueFields" as unknown as FunctionReference<"query">;

export function parseNormalizedEventDate(value: string): Date | null {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    return null;
  }

  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  const parsed = new Date(year, month - 1, day);

  if (
    parsed.getFullYear() !== year ||
    parsed.getMonth() !== month - 1 ||
    parsed.getDate() !== day
  ) {
    return null;
  }

  return parsed;
}

export function getStartOfLocalToday(): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

function getStartOfLocalDay(daysInPast = 0): Date {
  const date = getStartOfLocalToday();
  date.setDate(date.getDate() - daysInPast);
  return date;
}

function formatLocalDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate(),
  ).padStart(2, "0")}`;
}

function addDaysToLocalDateKey(value: string, days: number): string {
  const parsed = parseNormalizedEventDate(value);
  if (!parsed) {
    return value;
  }
  parsed.setDate(parsed.getDate() + days);
  return formatLocalDate(parsed);
}

function normalizeVenueLookupKey(value: string): string {
  return toSearchableText(value);
}

function isRealVenueId(value: string | null | undefined): value is string {
  return Boolean(value && !value.startsWith("event:"));
}

function buildVenuesByHandle(venues: VenueRecord[]): Map<string, VenueRecord> {
  const venuesByHandle = new Map<string, VenueRecord>();

  for (const venue of venues) {
    const key = normalizeHandle(venue.instagramHandle);
    if (key && !venuesByHandle.has(key)) {
      venuesByHandle.set(key, venue);
    }
  }

  return venuesByHandle;
}

function buildVenuesByName(venues: VenueRecord[]): Map<string, VenueRecord> {
  const venuesByName = new Map<string, VenueRecord>();

  for (const venue of venues) {
    for (const name of [venue.name, ...(venue.aliases ?? [])]) {
      const key = normalizeVenueLookupKey(name ?? "");
      if (key && !venuesByName.has(key)) {
        venuesByName.set(key, venue);
      }
    }
  }

  return venuesByName;
}

function createVenueRecordFromEvent(
  event: PublicEvent,
  publicVenueIds: Set<string>,
): VenueRecord | null {
  if (
    (isRealVenueId(event.venueId) && !publicVenueIds.has(event.venueId)) ||
    (!event.venueId && !event.venueCategory && !event.venueInstagramHandle)
  ) {
    return null;
  }

  return {
    _id:
      isRealVenueId(event.venueId) && publicVenueIds.has(event.venueId)
        ? event.venueId
        : `event:${event._id}`,
    name: event.venue,
    instagramHandle: event.venueInstagramHandle ?? event.instagramHandle ?? "",
    category: event.venueCategory ?? null,
    latitude: event.venueLatitude ?? null,
    location: event.venueLocation ?? null,
    longitude: event.venueLongitude ?? null,
  };
}

function publicReadClient(convexUrl: string) {
  return new ConvexHttpClient(convexUrl, { fetch: fetchPublicQuery });
}

async function loadPublicVenueRecordsByIds(
  convex: ConvexHttpClient,
  venueIds: string[],
  priority: boolean,
): Promise<VenueRecord[]> {
  return loadPublicVenueBatches(chunkPublicVenueIds(venueIds), async (ids) =>
    await runPublicEventRead(() => convex.query(listPublicVenueFieldsByIdsQuery, { ids }), priority) as VenueRecord[],
  );
}

async function loadVenueLookup(
  convex: ConvexHttpClient,
  events: PublicEvent[],
  options: { includeActiveVenueDirectory?: boolean; priority?: boolean } = {},
): Promise<VenueLookup> {
  const includeActiveVenueDirectory = options.includeActiveVenueDirectory ?? true;
  const venueIds = [
    ...new Set(events.map((event) => event.venueId).filter(isRealVenueId)),
  ];
  const venues = await loadPublicVenueRecordsByIds(convex, venueIds, options.priority ?? false);
  if (!includeActiveVenueDirectory) {
    // Calendar rows bind strictly by ID. No alias or handle fallback is used.
    const venuesById = new Map(venues.map(venue => [venue._id, venue]));
    return {
      venuesById, publicVenueIds: new Set(venuesById.keys()),
      canonicalVenueNamesByHandle: {}, venuesByHandle: new Map(), venuesByName: new Map(),
    };
  }
  const activeVenues = await runPublicEventRead(() =>
    convex.query(listPublicActiveVenueFieldsQuery, { limit: 1000 }),
  ) as VenueRecord[];
  const publicVenueIds = new Set(
    [...activeVenues, ...venues].map((venue) => venue._id),
  );
  const denormalizedVenues = events
    .map((event) => createVenueRecordFromEvent(event, publicVenueIds))
    .filter((venue): venue is VenueRecord => venue !== null);
  const lookupVenues = [...activeVenues, ...venues, ...denormalizedVenues];
  const canonicalVenueNamesByHandle = buildCanonicalVenueNamesByHandle(
    lookupVenues.filter((venue) => venue.instagramHandle),
  );
  return {
    canonicalVenueNamesByHandle,
    publicVenueIds,
    venuesById: new Map([...activeVenues, ...venues].map((venue) => [venue._id, venue])),
    venuesByHandle: buildVenuesByHandle(lookupVenues),
    venuesByName: buildVenuesByName(lookupVenues),
  };
}

function normalizeDaysInPast(value: number | undefined): number {
  if (!Number.isFinite(value)) {
    return 0;
  }

  return Math.max(0, Math.min(7, Math.trunc(value as number)));
}

function normalizeDaysAhead(value: number | undefined): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_PUBLIC_EVENTS_WINDOW_DAYS;
  }

  return Math.max(1, Math.min(366, Math.trunc(value as number)));
}

function normalizePublicPageSize(value: number | undefined): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_PUBLIC_EVENTS_PAGE_SIZE;
  }
  return Math.max(1, Math.min(MAX_PUBLIC_EVENTS_PAGE_SIZE, Math.trunc(value as number)));
}

function normalizeDateBoundary(value: string | undefined): string | undefined {
  return value && parseNormalizedEventDate(value) ? value : undefined;
}

function prunePublicEventsCache(now = Date.now()): void {
  prunePublicEventReadCache(publicEventsCache, PUBLIC_EVENTS_CACHE_MAX_ENTRIES, now);
}

function cachePendingPublicEventsLoad(
  cacheKey: string,
  promise: Promise<PublicEvent[]>,
  now: number,
  priority = false,
): void {
  publicEventsCache.set(cacheKey, {
    expiresAt: Number.POSITIVE_INFINITY,
    priority,
    promise,
  });
  void promise.then(
    () => {
      const current = publicEventsCache.get(cacheKey);
      if (current?.promise === promise) {
        current.expiresAt = Date.now() + PUBLIC_EVENTS_CACHE_TTL_MS;
      }
    },
    () => undefined,
  );
  prunePublicEventsCache(now);
}

function normalizePublicEvent(
  event: PublicEvent,
  venueLookup: VenueLookup,
  options: { inferLegacyVenue?: boolean } = {},
): PublicEvent {
  const hasNonPublicLinkedVenue =
    isRealVenueId(event.venueId) && !venueLookup.publicVenueIds.has(event.venueId);
  const publicEvent = sanitizeVenueLinkedPublicEventFields(
    event,
    !hasNonPublicLinkedVenue,
  );
  const canonicalVenueName = options.inferLegacyVenue === false
    ? null
    : canonicalizeVenueName(publicEvent.venue, venueLookup.canonicalVenueNamesByHandle);
  const linkedVenue = publicEvent.venueId ? venueLookup.venuesById.get(publicEvent.venueId) : undefined;
  const legacyVenue = options.inferLegacyVenue === false
    ? undefined
    : venueLookup.venuesByHandle.get(
      normalizeHandle(publicEvent.venueInstagramHandle ?? ""),
    ) ??
      venueLookup.venuesByName.get(normalizeVenueLookupKey(publicEvent.venue)) ??
      (canonicalVenueName
        ? venueLookup.venuesByName.get(normalizeVenueLookupKey(canonicalVenueName))
        : undefined);
  const venue = hasNonPublicLinkedVenue
    ? undefined
    : linkedVenue ?? legacyVenue;
  const venueId =
    isRealVenueId(publicEvent.venueId) && venueLookup.publicVenueIds.has(publicEvent.venueId)
      ? publicEvent.venueId
      : isRealVenueId(venue?._id) && venueLookup.publicVenueIds.has(venue._id)
        ? venue._id
        : undefined;
  const timeProvenance = resolveEventTimeProvenance(publicEvent);
  const displayTime = resolveEventTimeDisplay(publicEvent);

  return {
    ...projectPublicEventVenueDisplay(publicEvent, venue),
    venueId,
    venueInstagramFollowerCount: venue?.instagramFollowerCount ?? undefined,
    time: displayTime.source === "event" ? displayTime.label : undefined,
    timeSource: timeProvenance.source,
    ...(timeProvenance.evidenceText
      ? { timeEvidenceText: timeProvenance.evidenceText }
      : { timeEvidenceText: undefined }),
    timeConfidence: timeProvenance.confidence,
    timeStatus: timeProvenance.status,
    dayPeriod: displayTime.dayPeriod,
    ...(displayTime.endLabel ? { displayTimeEnd: displayTime.endLabel } : {}),
    displayTimeLabel: displayTime.label,
    displayTimeSource: displayTime.source,
    ...(displayTime.startLabel ? { displayTimeStart: displayTime.startLabel } : {}),
    ...(venue?.instagramHandle || publicEvent.venueInstagramHandle
      ? { instagramHandle: venue?.instagramHandle || publicEvent.venueInstagramHandle }
      : {}),
    ...(venue?.category || publicEvent.venueCategory
      ? { venueCategory: venue?.category ?? publicEvent.venueCategory }
      : {}),
    ...(venue
      ? {
          venueHours: {
            googlePlaceId: venue.googlePlaceId ?? null,
            hoursError: venue.hoursError ?? null,
            hoursExpiresAt: venue.hoursExpiresAt ?? null,
            hoursFetchedAt: venue.hoursFetchedAt ?? null,
            hoursJson: venue.hoursJson ?? null,
            hoursSource: venue.hoursSource ?? null,
            hoursTimezone: venue.hoursTimezone ?? null,
            osmElementId: venue.osmElementId ?? null,
            osmElementType: venue.osmElementType ?? null,
          },
        }
      : {}),
  };
}

async function queryPublicEventsWindowPage(options: {
  convex: ConvexHttpClient;
  cursor?: string | null;
  pageSize?: number;
  fromDate: string;
  beforeDate: string;
}): Promise<PaginatedEventsResponse> {
  return await runPublicEventRead(() => options.convex.query(listPublicEventsWindowQuery, {
    fromDate: options.fromDate,
    beforeDate: options.beforeDate,
    paginationOpts: {
      cursor: options.cursor ?? null,
      numItems: normalizePublicPageSize(options.pageSize),
    },
  })) as PaginatedEventsResponse;
}

async function loadAllApprovedUpcomingEvents(
  convex: ConvexHttpClient,
  fromDate: string,
  beforeDate: string | undefined,
): Promise<PublicEvent[]> {
  const events: PublicEvent[] = [];
  let cursor: string | null = null;
  const resolvedBeforeDate =
    beforeDate ?? addDaysToLocalDateKey(fromDate, DEFAULT_PUBLIC_EVENTS_WINDOW_DAYS);

  while (true) {
    const page = await queryPublicEventsWindowPage({
      cursor,
      fromDate,
      beforeDate: resolvedBeforeDate,
      pageSize: APPROVED_EVENTS_SCAN_BATCH_SIZE,
      convex,
    });
    events.push(...page.page);

    if (page.isDone) {
      break;
    }

    cursor = page.continueCursor;
  }

  const venueLookup = await loadVenueLookup(convex, events);
  return sortPublicEventsByDateVenueTimeTitle(
    events.map((event) =>
      normalizePublicEvent(event, venueLookup),
    ),
  );
}

async function queryPublicCalendarEventsWindowPage(options: {
  convex: ConvexHttpClient;
  cursor?: string | null;
  fromDate: string;
  beforeDate: string;
  includeEventTaxonomy: boolean;
}): Promise<PaginatedEventsResponse> {
  return await runPublicEventRead(() => options.convex.query(listPublicCalendarEventsWindowQuery, {
    beforeDate: options.beforeDate,
    cursor: options.cursor ?? null,
    fromDate: options.fromDate,
    ...(options.includeEventTaxonomy ? { includeEventTaxonomy: true, includePerformerGenreResearch: true } : {}),
  }), isPriorityCalendarWindow(options.fromDate, options.beforeDate, Date.now())) as PaginatedEventsResponse;
}

async function loadAllPublicCalendarEventsWindow(
  convex: ConvexHttpClient,
  fromDate: string,
  beforeDate: string,
  includeEventTaxonomy: boolean,
): Promise<PublicEvent[]> {
  const events: PublicEvent[] = [];

  for (const window of buildPublicCalendarDateWindows(fromDate, beforeDate)) {
    let cursor: string | null = null;
    while (true) {
      const page = await queryPublicCalendarEventsWindowPage({
        beforeDate: window.beforeDate,
        convex,
        cursor,
        fromDate: window.fromDate,
        includeEventTaxonomy,
      });
      events.push(...page.page);

      if (page.isDone) {
        break;
      }

      cursor = page.continueCursor;
    }
  }

  const venueLookup = await loadVenueLookup(convex, events, {
    includeActiveVenueDirectory: false,
    priority: isPriorityCalendarWindow(fromDate, beforeDate, Date.now()),
  });

  return sortPublicEventsByDateVenueTimeTitle(
    events.map((event) =>
      normalizePublicEvent(event, venueLookup, { inferLegacyVenue: false }),
    ),
  );
}

function getCachedPublicCalendarEventsWindow(
  convex: ConvexHttpClient,
  fromDate: string,
  beforeDate: string,
  includeEventTaxonomy: boolean,
): Promise<PublicEvent[]> {
  const now = Date.now();
  prunePublicEventsCache(now);
  const cacheKey = `calendar:${convex.url}:${fromDate}:${beforeDate}${includeEventTaxonomy ? ":discovery" : ""}`;
  const cached = publicEventsCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    publicEventsCache.delete(cacheKey);
    publicEventsCache.set(cacheKey, cached);
    return cached.promise;
  }

  // Map, Discover and Planner often follow the richer agenda read. The
  // underlying date query is identical except for these two projection fields.
  // Only reuse a completed read. Don't block on, or extend the TTL of, agenda.
  if (!includeEventTaxonomy) {
    const agenda = publicEventsCache.get(cacheKey + ":discovery");
    if (agenda && Number.isFinite(agenda.expiresAt) && agenda.expiresAt > now) {
      return agenda.promise.then(events => events.map(event => {
        if (!event.eventTaxonomy && !event.performerGenreResearch) return event;
        const plain = { ...event };
        delete plain.eventTaxonomy;
        delete plain.performerGenreResearch;
        return plain;
      }));
    }
  }

  const promise = loadAllPublicCalendarEventsWindow(convex, fromDate, beforeDate, includeEventTaxonomy).catch((error) => {
    const current = publicEventsCache.get(cacheKey);
    if (current?.promise === promise) {
      publicEventsCache.delete(cacheKey);
    }
    throw error;
  });

  cachePendingPublicEventsLoad(cacheKey, promise, now, isPriorityCalendarWindow(fromDate, beforeDate, now));

  return promise;
}

export async function loadPublicCalendarEventsWindow(options: {
  beforeDate?: string;
  fromDate?: string;
  includeEventTaxonomy?: boolean;
}): Promise<{
  events: PublicEvent[];
  error?: string;
}> {
  const convexUrl = getCalendarConvexUrl();
  const fromDate = normalizeDateBoundary(options.fromDate);
  const beforeDate = normalizeDateBoundary(options.beforeDate);

  if (!convexUrl) {
    return { events: [], error: "Convex is not configured yet." };
  }

  if (!fromDate || !beforeDate) {
    return { events: [], error: "Calendar event window requires valid date boundaries." };
  }

  if (fromDate >= beforeDate) {
    return { events: [] };
  }

  try {
    const convex = publicReadClient(convexUrl);
    const events = await getCachedPublicCalendarEventsWindow(convex, fromDate, beforeDate, options.includeEventTaxonomy === true);
    return { events };
  } catch (error) {
    return {
      events: [],
      error:
        error instanceof Error
          ? error.message
          : "Failed to load approved events.",
    };
  }
}

export async function loadPublicEventsWindowPage(options: {
  beforeDate?: string;
  cursor?: string | null;
  daysAhead?: number;
  daysInPast?: number;
  fromDate?: string;
  pageSize?: number;
} = {}): Promise<{
  events: PublicEvent[];
  continueCursor: string;
  isDone: boolean;
  error?: string;
}> {
  const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
  const fromDate =
    normalizeDateBoundary(options.fromDate) ??
    formatLocalDate(getStartOfLocalDay(normalizeDaysInPast(options.daysInPast)));
  const beforeDate =
    normalizeDateBoundary(options.beforeDate) ??
    addDaysToLocalDateKey(fromDate, normalizeDaysAhead(options.daysAhead));

  if (!convexUrl) {
    return {
      events: [],
      continueCursor: options.cursor ?? "",
      isDone: true,
      error: "Convex is not configured yet.",
    };
  }

  if (fromDate >= beforeDate) {
    return {
      events: [],
      continueCursor: options.cursor ?? "",
      isDone: true,
    };
  }

  try {
    const convex = publicReadClient(convexUrl);
    const page = await queryPublicEventsWindowPage({
      convex,
      cursor: options.cursor ?? null,
      fromDate,
      beforeDate,
      pageSize: options.pageSize,
    });
    const venueLookup = await loadVenueLookup(convex, page.page);
    const events = sortPublicEventsByDateVenueTimeTitle(
      page.page.map((event) =>
        normalizePublicEvent(event, venueLookup),
      ),
    );
    return {
      events,
      continueCursor: page.continueCursor,
      isDone: page.isDone,
    };
  } catch (error) {
    return {
      events: [],
      continueCursor: options.cursor ?? "",
      isDone: true,
      error:
        error instanceof Error
          ? error.message
          : "Failed to load approved events.",
    };
  }
}

function getCachedApprovedUpcomingEvents(
  convex: ConvexHttpClient,
  fromDate: string,
  beforeDate?: string,
): Promise<PublicEvent[]> {
  const now = Date.now();
  prunePublicEventsCache(now);
  const cacheKey = `upcoming:${convex.url}:${fromDate}:${beforeDate ?? ""}`;
  const cached = publicEventsCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    publicEventsCache.delete(cacheKey);
    publicEventsCache.set(cacheKey, cached);
    return cached.promise;
  }

  const promise = loadAllApprovedUpcomingEvents(convex, fromDate, beforeDate).catch((error) => {
    const current = publicEventsCache.get(cacheKey);
    if (current?.promise === promise) {
      publicEventsCache.delete(cacheKey);
    }
    throw error;
  });

  cachePendingPublicEventsLoad(cacheKey, promise, now);

  return promise;
}

export async function loadUpcomingApprovedEvents(
  options: LoadUpcomingApprovedEventsOptions = {},
): Promise<{
  events: PublicEvent[];
  error?: string;
}> {
  const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
  const fromDate =
    normalizeDateBoundary(options.fromDate) ??
    formatLocalDate(getStartOfLocalDay(normalizeDaysInPast(options.daysInPast)));
  const beforeDate =
    normalizeDateBoundary(options.beforeDate) ??
    addDaysToLocalDateKey(fromDate, normalizeDaysAhead(options.daysAhead));
  if (!convexUrl) {
    return { events: [], error: "Convex is not configured yet." };
  }

  if (beforeDate && fromDate >= beforeDate) {
    return { events: [] };
  }

  try {
    const convex = publicReadClient(convexUrl);
    const events = await getCachedApprovedUpcomingEvents(convex, fromDate, beforeDate);
    return { events };
  } catch (error) {
    return {
      events: [],
      error:
        error instanceof Error
          ? error.message
          : "Failed to load approved events.",
    };
  }
}
