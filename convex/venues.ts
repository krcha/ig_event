import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { paginationOptsValidator } from "convex/server";
import { v, type Infer } from "convex/values";
import { eventDiscoveryTaxonomy } from "./eventDiscoveryValues";
import { loadPublicEventDiscoveryLabels } from "./eventDiscovery";
import { resolveEventTimeProvenance } from "../lib/events/event-time";
import { programmeDisplay } from "./eventDomain/programme";
import { programmeCredits, programmeName, programmeTicketLabel } from "../lib/events/programme-labels";
import { isCalendarCandidateAtPublicVenue } from "./eventDomain/publicReads";
import { resolvePublicationReadMode } from "./publicationCutover";
import { isProgrammeMonth } from "../lib/events/programme-month";
import { cityKeys, resolveEventCity, type CityKey } from "../lib/events/venue-city";
import { addDaysToDateKey } from "../lib/events/nightlife-date";
import {
  MAX_VENUE_ALIASES,
  normalizeHandle,
  normalizeVenueAliases,
  normalizeVenueComparableText,
  toSearchableText,
} from "../lib/pipeline/venue-normalization";
import {
  canonicalizeVenueCategory,
  venueRequiresPhysicalDetails,
} from "../lib/taxonomy/venue-types";
import {
  buildVenueLifecycleMigrationPlan,
  buildVenueLifecycleRollbackManifest,
  getEffectiveVenueLifecycle,
  isVenuePublic,
  isVenueScrapeActive,
  type VenueLifecycleFields,
  type VenuePublicStatus,
} from "../lib/venues/venue-lifecycle";
import type { PublicationSourceCache } from "./internal/publicationSourceReads";
import { requireAdminIdentity, requireAdminOrServiceSecret } from "./authz";
import {
  isEventPubliclyVisible,
  type PublicationVenueCache,
  scheduleVenuePublicationRefresh,
} from "./publicationPolicy";
import {
  deactivateVenueIdentities,
  syncVenueRecordIdentities,
} from "./venueIdentities";
import {
  assertOperationPaginationOptions,
  clampQueryPaginationOptions,
} from "./internal/requestBounds";
import { assertCompleteEventVenueBindingCoverage } from "./internal/eventVenueBindingCoverage";
import {
  isReviewablySourceGroundedApprovedEvent,
  repairReviewedStructuredEventVenueHandler,
} from "./internal/eventRepairs/reviewedStructuredCorrections";
import { sha256Hex } from "../lib/domain/reconciliation/evidence-digest";
import { exactJsonValue } from "../lib/events/exact-json-value";
import { compactCompassHoursJson } from "../lib/venues/venue-hours-cache";
import { groupPublicVenueProfiles } from "../lib/venues/public-venue-groups";
import { isCoordinates, type Coordinates } from "../lib/travel/location";
import { getVenueCoordinates } from "../lib/venues/coordinates";
import { normalizeInstagramProfileHandle } from "../lib/venues/instagram-follower-observation";

const DEFAULT_PUBLIC_VENUE_EVENT_LIMIT = 12;
const MAX_PUBLIC_VENUE_EVENT_LIMIT = 50;
const DEFAULT_PUBLIC_VENUE_DIRECTORY_LIMIT = 2000;
const MAX_PUBLIC_VENUE_DIRECTORY_LIMIT = 2000;
const MAX_VENUE_LIFECYCLE_MIGRATION_PAGE_SIZE = 100;
const MAX_VENUE_INGESTION_QUERY_PAGE_SIZE = 100;

const venueHoursSource = v.union(
  v.literal("osm"),
  v.literal("google"),
  v.literal("manual"),
  v.literal("none"),
);
const venuePublicStatus = v.union(
  v.literal("pending"),
  v.literal("published"),
  v.literal("hidden"),
);
const reviewedDetailsNullableString = v.union(v.string(), v.null());
const reviewedDetailsNullableNumber = v.union(v.number(), v.null());
const reviewedVenueDetailsExpected = v.object({
  name: v.string(),
  instagramHandle: v.string(),
  category: v.string(),
  updatedAt: v.number(),
  location: reviewedDetailsNullableString,
  latitude: reviewedDetailsNullableNumber,
  longitude: reviewedDetailsNullableNumber,
  neighborhood: reviewedDetailsNullableString,
  hoursSource: v.union(venueHoursSource, v.null()),
  hoursJson: reviewedDetailsNullableString,
  hoursFetchedAt: reviewedDetailsNullableNumber,
  hoursExpiresAt: reviewedDetailsNullableNumber,
  hoursTimezone: reviewedDetailsNullableString,
  hoursError: reviewedDetailsNullableString,
  googlePlaceId: reviewedDetailsNullableString,
  osmElementId: reviewedDetailsNullableString,
  osmElementType: reviewedDetailsNullableString,
});
const reviewedVenueDetailsPatch = v.object({
  location: v.optional(v.string()),
  latitude: v.optional(v.number()),
  longitude: v.optional(v.number()),
  neighborhood: v.optional(v.string()),
  hoursSource: v.optional(venueHoursSource),
  hoursJson: v.optional(v.string()),
  hoursFetchedAt: v.optional(v.number()),
  hoursExpiresAt: v.optional(v.number()),
  hoursTimezone: v.optional(v.literal("Europe/Belgrade")),
  hoursError: v.optional(v.string()),
  googlePlaceId: v.optional(v.string()),
  osmElementId: v.optional(v.string()),
  osmElementType: v.optional(v.union(v.literal("node"), v.literal("way"), v.literal("relation"))),
});
const REVIEWED_VENUE_DETAILS_FIELDS = [
  "name", "instagramHandle", "category", "updatedAt", "location", "latitude", "longitude", "neighborhood",
  "hoursSource", "hoursJson", "hoursFetchedAt", "hoursExpiresAt", "hoursTimezone", "hoursError",
  "googlePlaceId", "osmElementId", "osmElementType",
] as const;
const REVIEWED_VENUE_DETAILS_PATCH_FIELDS = new Set<string>(REVIEWED_VENUE_DETAILS_FIELDS
  .filter((field) => !["name", "instagramHandle", "category", "updatedAt"].includes(field)));
const REVIEWED_VENUE_HOURS_GROUP = ["hoursSource", "hoursJson", "hoursFetchedAt", "hoursExpiresAt", "hoursTimezone"] as const;
const REVIEWED_HOURS_TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const REVIEWED_HOURS_MAX_TTL_MS = 30 * 24 * 60 * 60 * 1_000;

function reviewedDetailsSnapshot(venue: Doc<"venues">): Infer<typeof reviewedVenueDetailsExpected> {
  return Object.fromEntries(REVIEWED_VENUE_DETAILS_FIELDS.map((field) =>
    [field, venue[field] ?? null])) as Infer<typeof reviewedVenueDetailsExpected>;
}

function reviewedDetailsFingerprint(snapshot: Infer<typeof reviewedVenueDetailsExpected>): string {
  return sha256Hex(JSON.stringify(Object.fromEntries(Object.entries(snapshot)
    .sort(([left], [right]) => left.localeCompare(right)))));
}

function reviewedDetailsRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function reviewedDetailsSourceUrls(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 10 && value.every((item) => {
    if (typeof item !== "string" || item.length > 2_048) return false;
    try {
      const url = new URL(item);
      return url.protocol === "https:" && !url.username && !url.password && !url.port;
    } catch { return false; }
  });
}

function reviewedDetailsIsoTimestamp(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value ? timestamp : null;
}

function validateReviewedOperatingStatus(raw: unknown, sourceUrls: string[], now: number): void {
  if (raw === undefined) return;
  if (!reviewedDetailsRecord(raw)) throw new Error("Reviewed hours raw metadata must be an object.");
  if (!Object.hasOwn(raw, "operatingStatus")) return;
  const status = raw.operatingStatus;
  if (!reviewedDetailsRecord(status) ||
    !["temporarily_closed", "permanently_closed"].includes(String(status.status)) ||
    typeof status.verified !== "boolean" || !reviewedDetailsSourceUrls(status.sourceUrls) ||
    !status.sourceUrls.every((url) => sourceUrls.includes(url)) ||
    (status.reviewNote !== undefined && (typeof status.reviewNote !== "string" || status.reviewNote.length > 4_000))) {
    throw new Error("Reviewed operating status requires explicit closure, verification and matching source evidence.");
  }
  const checkedAt = reviewedDetailsIsoTimestamp(status.checkedAt);
  if (checkedAt === null || checkedAt < 0 || checkedAt > now + 5 * 60 * 1_000) {
    throw new Error("Reviewed operating status has an invalid checkedAt timestamp.");
  }
  if (status.reviewAfter !== undefined) {
    const reviewAfter = reviewedDetailsIsoTimestamp(status.reviewAfter);
    if (reviewAfter === null || reviewAfter <= checkedAt) {
      throw new Error("Reviewed operating status has an invalid reviewAfter date.");
    }
  }
}

function validateReviewedVenueDetailsPatch(
  patch: Infer<typeof reviewedVenueDetailsPatch>,
  sourceUrls: string[],
  now: number,
): void {
  if (!Object.keys(patch).length || Object.entries(patch)
    .some(([field, value]) => !REVIEWED_VENUE_DETAILS_PATCH_FIELDS.has(field) || value === undefined)) {
    throw new Error("Reviewed details patch contains an unsupported or empty field set.");
  }
  for (const field of ["location", "neighborhood", "googlePlaceId", "osmElementId"] as const) {
    const value = patch[field];
    if (value !== undefined && (!value.trim() || value !== value.trim() || value.length > 500)) {
      throw new Error("Reviewed venue details contain an invalid address, neighborhood or provider ID.");
    }
  }
  if (patch.hoursError !== undefined && patch.hoursError.length > 4_000) {
    throw new Error("Reviewed hours error exceeds its size bound.");
  }
  if ((patch.latitude !== undefined || patch.longitude !== undefined) &&
    !getVenueCoordinates(patch.latitude, patch.longitude)) {
    throw new Error("Reviewed coordinates require one valid latitude/longitude pair.");
  }
  if (!REVIEWED_VENUE_HOURS_GROUP.some((field) => Object.hasOwn(patch, field))) return;
  if (!REVIEWED_VENUE_HOURS_GROUP.every((field) => patch[field] !== undefined) ||
    !Number.isSafeInteger(patch.hoursFetchedAt) || !Number.isSafeInteger(patch.hoursExpiresAt) ||
    patch.hoursFetchedAt! < 0 || patch.hoursFetchedAt! > now + 5 * 60 * 1_000 ||
    patch.hoursExpiresAt! <= patch.hoursFetchedAt! || patch.hoursExpiresAt! <= now ||
    patch.hoursExpiresAt! > patch.hoursFetchedAt! + REVIEWED_HOURS_MAX_TTL_MS ||
    patch.hoursTimezone !== "Europe/Belgrade" || patch.hoursJson!.length > 32_768) {
    throw new Error("Reviewed hours require a complete coherent cache group with bounded timestamps and size.");
  }
  let hours: unknown;
  try { hours = JSON.parse(patch.hoursJson!); } catch { throw new Error("Reviewed hours must be valid JSON."); }
  if (!reviewedDetailsRecord(hours) || hours.version !== 1 || hours.source !== patch.hoursSource ||
    !["osm", "google", "manual", "none"].includes(String(hours.source)) ||
    hours.timezone !== patch.hoursTimezone || hours.generatedAt !== new Date(patch.hoursFetchedAt!).toISOString() ||
    !Array.isArray(hours.weekly) || hours.weekly.length > 7 ||
    (hours.source === "none" && hours.weekly.length > 0)) {
    throw new Error("Reviewed hours have invalid version, source, timezone or weekly metadata.");
  }
  const weekdays = new Set<number>();
  for (const day of hours.weekly) {
    if (!reviewedDetailsRecord(day) || !Number.isInteger(day.day) || (day.day as number) < 0 ||
      (day.day as number) > 6 || weekdays.has(day.day as number) || typeof day.closed !== "boolean" ||
      !Array.isArray(day.windows) || day.windows.length > 8 || (day.closed && day.windows.length > 0)) {
      throw new Error("Reviewed weekly hours contain an invalid or duplicate day.");
    }
    weekdays.add(day.day as number);
    for (const window of day.windows) {
      if (!reviewedDetailsRecord(window) || window.day !== day.day || typeof window.start !== "string" ||
        typeof window.end !== "string" || !REVIEWED_HOURS_TIME.test(window.start) || !REVIEWED_HOURS_TIME.test(window.end) ||
        (window.spansNextDay !== undefined && typeof window.spansNextDay !== "boolean") ||
        (window.end <= window.start) !== (window.spansNextDay === true)) {
        throw new Error("Reviewed weekly hours contain an invalid time window.");
      }
    }
  }
  validateReviewedOperatingStatus(hours.raw, sourceUrls, now);
}
const venueLifecycleRollbackValues = v.object({
  isActive: v.union(v.boolean(), v.null()),
  publicStatus: v.union(venuePublicStatus, v.null()),
  scrapeActive: v.union(v.boolean(), v.null()),
});
const venueLifecycleRollbackRecord = v.object({
  id: v.id("venues"),
  instagramHandle: v.union(v.string(), v.null()),
  rollback: venueLifecycleRollbackValues,
});
const venueLifecycleCounts = v.object({
  alreadyExplicit: v.number(),
  legacyActiveFalse: v.number(),
  legacyActiveMissing: v.number(),
  legacyActiveTrue: v.number(),
  needsMigration: v.number(),
  scanned: v.number(),
  targetHidden: v.number(),
  targetPending: v.number(),
  targetPublished: v.number(),
  targetScrapeActive: v.number(),
  targetScrapePaused: v.number(),
});

const normalizedInstagramHandleMigrationRow = v.object({
  id: v.id("venues"),
  expectedInstagramHandle: v.string(),
  expectedNormalizedInstagramHandle: v.union(v.string(), v.null()),
});
const MAX_INSTAGRAM_HANDLE_NORMALIZATION_PAGE_SIZE = 200;
const MAX_INSTAGRAM_HANDLE_NORMALIZATION_BATCH_SIZE = 25;
const MAX_VENUES_FOR_ALIAS_VALIDATION = 2_000;
const MAX_REVIEWED_RENAME_OCCURRENCES = 32;
const reviewedRenameUnboundOccurrence = v.object({
  id: v.id("sourceOccurrences"),
  updatedAt: v.number(),
  snapshotJson: v.string(),
});

type ReviewedRenameUnboundOccurrence = {
  id: Id<"sourceOccurrences">;
  updatedAt: number;
  snapshotJson: string;
};

function reviewedRenameOccurrenceSnapshot(occurrence: Doc<"sourceOccurrences">): string {
  return JSON.stringify(Object.fromEntries(
    Object.entries(occurrence).sort(([left], [right]) => left.localeCompare(right)),
  ));
}

export function assertReviewedVenueRenameOccurrences(
  occurrences: readonly Doc<"sourceOccurrences">[],
  expectedEventIds: ReadonlySet<Id<"events">>,
  expectedUnboundOccurrences: readonly ReviewedRenameUnboundOccurrence[] = [],
): void {
  if (
    occurrences.length > MAX_REVIEWED_RENAME_OCCURRENCES ||
    expectedUnboundOccurrences.length > MAX_REVIEWED_RENAME_OCCURRENCES ||
    new Set(expectedUnboundOccurrences.map((row) => row.id)).size !== expectedUnboundOccurrences.length ||
    expectedUnboundOccurrences.some((row) => !Number.isSafeInteger(row.updatedAt))
  ) {
    throw new Error("Referenced venue occurrence plan exceeds the exact safe bound.");
  }
  const expectedById = new Map(expectedUnboundOccurrences.map((row) => [row.id, row]));
  const unboundOccurrences = occurrences.filter((occurrence) =>
    occurrence.state !== "satisfied" || !occurrence.canonicalEventId ||
    !expectedEventIds.has(occurrence.canonicalEventId),
  );
  if (
    unboundOccurrences.length !== expectedUnboundOccurrences.length ||
    unboundOccurrences.some((occurrence) => {
      const expected = expectedById.get(occurrence._id);
      return occurrence.state === "satisfied" || occurrence.canonicalEventId !== undefined ||
        !expected || expected.updatedAt !== occurrence.updatedAt ||
        expected.snapshotJson !== reviewedRenameOccurrenceSnapshot(occurrence);
    })
  ) {
    throw new Error("Referenced venue has an unplanned source occurrence.");
  }
}

const venueHoursPatch = {
  hoursSource: v.optional(venueHoursSource),
  hoursJson: v.optional(v.string()),
  hoursFetchedAt: v.optional(v.number()),
  hoursExpiresAt: v.optional(v.number()),
  hoursTimezone: v.optional(v.string()),
  osmElementId: v.optional(v.string()),
  osmElementType: v.optional(v.string()),
  googlePlaceId: v.optional(v.string()),
  hoursError: v.optional(v.string()),
};

function normalizeLimit(
  value: number | undefined,
  defaultValue: number,
  maxValue: number,
): number {
  if (!Number.isFinite(value)) {
    return defaultValue;
  }

  return Math.max(1, Math.min(maxValue, Math.trunc(value as number)));
}

async function assertVenueAliasesUnambiguous(
  ctx: MutationCtx,
  options: {
    aliases: string[];
    name: string;
    venueId?: Id<"venues">;
  },
): Promise<void> {
  const canonicalNameKey = normalizeVenueComparableText(options.name);
  const proposedAliasKeys = new Set(
    [canonicalNameKey, ...options.aliases.map(normalizeVenueComparableText)].filter(Boolean),
  );

  const venues = await ctx.db.query("venues").take(MAX_VENUES_FOR_ALIAS_VALIDATION + 1);
  if (venues.length > MAX_VENUES_FOR_ALIAS_VALIDATION) {
    throw new Error("Venue alias validation exceeded its bounded venue limit.");
  }

  for (const venue of venues) {
    if (options.venueId !== undefined && venue._id === options.venueId) {
      continue;
    }
    const conflictingValues = [venue.name, ...(venue.aliases ?? [])];
    const conflictingValue = conflictingValues.find((value) =>
      proposedAliasKeys.has(normalizeVenueComparableText(value)),
    );
    if (conflictingValue) {
      throw new Error(
        `Venue alias ${JSON.stringify(conflictingValue)} is already assigned to ${venue.name}.`,
      );
    }
    const conflictingAlias = (venue.aliases ?? []).find(
      (alias) => normalizeVenueComparableText(alias) === canonicalNameKey,
    );
    if (conflictingAlias) {
      throw new Error(
        `Venue name ${JSON.stringify(options.name)} conflicts with an alias assigned to ${venue.name}.`,
      );
    }
  }

  if (
    canonicalNameKey &&
    options.aliases.some((alias) =>
      normalizeVenueComparableText(alias) === canonicalNameKey
    )
  ) {
    throw new Error("A venue alias cannot duplicate its canonical name.");
  }
  if (options.aliases.length > MAX_VENUE_ALIASES) {
    throw new Error(`A venue can have at most ${MAX_VENUE_ALIASES} aliases.`);
  }
}

function compareVenueEvents(
  left: Pick<Doc<"events">, "_id" | "date" | "time" | "title">,
  right: Pick<Doc<"events">, "_id" | "date" | "time" | "title">,
): number {
  const dateResult = left.date.localeCompare(right.date);
  if (dateResult !== 0) {
    return dateResult;
  }

  const timeResult = (left.time ?? "99:99").localeCompare(right.time ?? "99:99");
  if (timeResult !== 0) {
    return timeResult;
  }

  const titleResult = left.title.localeCompare(right.title, undefined, {
    sensitivity: "base",
  });
  if (titleResult !== 0) {
    return titleResult;
  }

  return left._id.localeCompare(right._id);
}

function compareVenueEventsDesc(
  left: Pick<Doc<"events">, "_id" | "date" | "time" | "title">,
  right: Pick<Doc<"events">, "_id" | "date" | "time" | "title">,
): number {
  return compareVenueEvents(right, left);
}

function mergeUniqueEvents(events: Doc<"events">[]): Doc<"events">[] {
  const eventsById = new Map<Id<"events">, Doc<"events">>();
  for (const event of events) {
    eventsById.set(event._id, event);
  }
  return [...eventsById.values()];
}

type VenuePageReads = {
  venueCache: PublicationVenueCache;
  sourceCache: PublicationSourceCache;
};

async function loadBoundedVenueEventCards(
  ctx: QueryCtx,
  venue: Doc<"venues">,
  options: { direction: "history" | "upcoming"; limit: number; today: string; resultLimit?: number },
  reads: VenuePageReads,
): Promise<Doc<"events">[]> {
  const normalizedHandle = normalizeHandle(venue.instagramHandle);
  const normalizedVenueIdentity = toSearchableText(venue.name);
  const isHistory = options.direction === "history";
  const order = isHistory ? ("desc" as const) : ("asc" as const);
  const byVenueId = ctx.db
    .query("events")
    .withIndex("by_venueId_status_date", (q) => {
      const indexed = q.eq("venueId", venue._id).eq("status", "approved");
      return isHistory ? indexed.lt("date", options.today) : indexed.gte("date", options.today);
    })
    .order(order)
    .take(options.limit);
  const byNormalizedHandle = normalizedHandle
    ? ctx.db
        .query("events")
        .withIndex("by_normalizedVenueHandle_status_date", (q) => {
          const indexed = q
            .eq("normalizedVenueInstagramHandle", normalizedHandle)
            .eq("status", "approved");
          return isHistory
            ? indexed.lt("date", options.today)
            : indexed.gte("date", options.today);
        })
        .order(order)
        .take(options.limit)
    : Promise.resolve([]);
  const byNormalizedVenueIdentity = normalizedVenueIdentity
    ? ctx.db
        .query("events")
        .withIndex("by_normalizedVenueIdentity_status_date", (q) => {
          const indexed = q
            .eq("normalizedVenueIdentity", normalizedVenueIdentity)
            .eq("status", "approved");
          return isHistory
            ? indexed.lt("date", options.today)
            : indexed.gte("date", options.today);
        })
        .order(order)
        .take(options.limit)
    : Promise.resolve([]);
  const [linked, handleMatches, identityMatches] = await Promise.all([
    byVenueId,
    byNormalizedHandle,
    byNormalizedVenueIdentity,
  ]);
  const legacy = [...handleMatches, ...identityMatches].filter((event) => !event.venueId);
  const merged = mergeUniqueEvents([...linked, ...legacy]);
  merged.sort(isHistory ? compareVenueEventsDesc : compareVenueEvents);
  // A one-card preview still needs the full same-day sort, but usually
  // only the first card's source proof. Continue past rejected candidates.
  const wanted = options.resultLimit ?? options.limit;
  const grounded: Doc<"events">[] = [];
  for (let start = 0; start < merged.length && grounded.length < wanted;) {
    const batchSize = start === 0 ? wanted : Math.max(8, wanted - grounded.length);
    const batch = merged.slice(start, start + batchSize);
    const visible = await Promise.all(batch.map(event => isEventPubliclyVisible(ctx, event, reads)));
    grounded.push(...batch.filter((_, index) => visible[index]));
    start += batch.length;
  }
  // These indexes order by date, not time or title. A short preview can
  // stop only when every remaining candidate is on a strictly later day
  // (earlier for history). Legacy matches and rejected proofs can also
  // leave a short page. Widen just that direction once, within the same
  // snapshot and proof cache, to recover the exact full-profile prefix.
  if (wanted > 1 && options.limit < MAX_PUBLIC_VENUE_EVENT_LIMIT) {
    const last = grounded[wanted - 1];
    const incomplete = [linked, handleMatches, identityMatches].some(rows => {
      if (rows.length < options.limit) return false;
      const boundary = rows[rows.length - 1].date;
      return !last || (isHistory ? boundary >= last.date : boundary <= last.date);
    });
    if (incomplete) return loadBoundedVenueEventCards(ctx, venue, {
      ...options, limit: MAX_PUBLIC_VENUE_EVENT_LIMIT, resultLimit: wanted,
    }, reads);
  }
  const displayed = await Promise.all(grounded.map(event => event.programmeStart || event.reviewedSourceUpdate
    ? programmeDisplay(ctx, event) : event));
  return displayed.sort(isHistory ? compareVenueEventsDesc : compareVenueEvents).slice(0, wanted);
}

function buildInstagramProfileUrl(handle: string): string {
  const normalized = handle.trim().replace(/^@+/, "");
  return normalized ? `https://www.instagram.com/${normalized}/` : "";
}

function mergeUniqueVenues(venues: Doc<"venues">[]): Doc<"venues">[] {
  const byId = new Map<Id<"venues">, Doc<"venues">>();
  for (const venue of venues) {
    byId.set(venue._id, venue);
  }
  return [...byId.values()];
}

async function collectScrapeActiveVenues(ctx: QueryCtx): Promise<Doc<"venues">[]> {
  const [explicit, legacy] = await Promise.all([
    ctx.db
      .query("venues")
      .withIndex("by_scrapeActive", (q) => q.eq("scrapeActive", true))
      .take(MAX_PUBLIC_VENUE_DIRECTORY_LIMIT + 1),
    ctx.db
      .query("venues")
      .withIndex("by_isActive", (q) => q.eq("isActive", true))
      .take(MAX_PUBLIC_VENUE_DIRECTORY_LIMIT + 1),
  ]);
  if (
    explicit.length > MAX_PUBLIC_VENUE_DIRECTORY_LIMIT ||
    legacy.length > MAX_PUBLIC_VENUE_DIRECTORY_LIMIT
  ) {
    throw new Error(
      "Scrape-active venue compatibility result exceeds its safe bound; use the paginated ingestion query.",
    );
  }
  return mergeUniqueVenues([...explicit, ...legacy]).filter(isVenueScrapeActive);
}

async function collectPublicVenues(ctx: QueryCtx): Promise<Doc<"venues">[]> {
  const [explicit, legacy] = await Promise.all([
    ctx.db
      .query("venues")
      .withIndex("by_publicStatus", (q) => q.eq("publicStatus", "published"))
      .take(MAX_PUBLIC_VENUE_DIRECTORY_LIMIT),
    ctx.db
      .query("venues")
      .withIndex("by_isActive", (q) => q.eq("isActive", true))
      .take(MAX_PUBLIC_VENUE_DIRECTORY_LIMIT),
  ]);
  return mergeUniqueVenues([...explicit, ...legacy]).filter(
    (venue) => isVenuePublic(venue) && venueRequiresPhysicalDetails(venue.category),
  );
}

type LifecycleAuditSnapshot = {
  effectivePublicStatus: VenuePublicStatus;
  effectiveScrapeActive: boolean;
  isActive: boolean | null;
  publicStatus: VenuePublicStatus | null;
  scrapeActive: boolean | null;
};

function lifecycleAuditSnapshot(venue: VenueLifecycleFields): LifecycleAuditSnapshot {
  const effective = getEffectiveVenueLifecycle(venue);
  return {
    effectivePublicStatus: effective.publicStatus,
    effectiveScrapeActive: effective.scrapeActive,
    isActive: venue.isActive ?? null,
    publicStatus: venue.publicStatus ?? null,
    scrapeActive: venue.scrapeActive ?? null,
  };
}

async function insertVenueLifecycleAudit(
  ctx: MutationCtx,
  options: {
    action: string;
    actor: string;
    after: LifecycleAuditSnapshot;
    before: LifecycleAuditSnapshot | Record<string, never>;
    createdAt: number;
    note?: string;
    venueId: Id<"venues">;
  },
) {
  await ctx.db.insert("venueAuditLog", {
    venueId: options.venueId,
    action: options.action,
    actor: options.actor,
    beforeJson: JSON.stringify(options.before),
    afterJson: JSON.stringify(options.after),
    ...(options.note ? { note: options.note } : {}),
    createdAt: options.createdAt,
  });
}

function toPublicVenue(venue: Doc<"venues">) {
  return {
    _id: venue._id,
    aliases: venue.aliases ?? [],
    category: venue.category,
    googlePlaceId: venue.googlePlaceId,
    hoursError: venue.hoursError,
    hoursExpiresAt: venue.hoursExpiresAt,
    hoursFetchedAt: venue.hoursFetchedAt,
    hoursJson: venue.hoursJson,
    hoursSource: venue.hoursSource,
    hoursTimezone: venue.hoursTimezone,
    instagramFollowerCount: venue.instagramFollowerCount,
    instagramFollowerCountUpdatedAt: venue.instagramFollowerCountUpdatedAt,
    instagramHandle: venue.instagramHandle,
    instagramProfileUrl: buildInstagramProfileUrl(venue.instagramHandle),
    latitude: venue.latitude,
    location: venue.location,
    longitude: venue.longitude,
    name: venue.name,
    neighborhood: venue.neighborhood,
    osmElementId: venue.osmElementId,
    osmElementType: venue.osmElementType,
    updatedAt: venue.updatedAt,
  };
}

function toPublicEvent(event: {
  _id: Id<"events">;
  artists: string[];
  sourceCaption?: string;
  date: string;
  description?: string;
  eventType: string;
  imageUrl?: string;
  imageStorageId?: Id<"_storage">;
  instagramPostId?: string;
  instagramPostUrl?: string;
  ticketPrice?: string;
  time?: string;
  title: string;
  venue: string;
  venueCategory?: string;
  venueId?: Id<"venues">;
}) {
  return {
    _id: event._id,
    artists: programmeCredits(event.artists, event.sourceCaption),
    date: event.date,
    description: event.description,
    eventType: event.eventType,
    imageUrl: event.imageUrl,
    imageStorageId: event.imageStorageId,
    instagramPostId: event.instagramPostId,
    instagramPostUrl: event.instagramPostUrl,
    ticketPrice: programmeTicketLabel(event.ticketPrice),
    time: event.time,
    title: programmeName(event.title, event.sourceCaption),
    venue: event.venue,
    venueCategory: event.venueCategory,
    venueId: event.venueId,
  };
}

export const listVenues = query({
  args: {
    serviceSecret: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const venues = await ctx.db
      .query("venues")
      .order("asc")
      .take(MAX_PUBLIC_VENUE_DIRECTORY_LIMIT + 1);
    if (venues.length > MAX_PUBLIC_VENUE_DIRECTORY_LIMIT) {
      throw new Error(
        "Venue compatibility list exceeds its safe bound; use listVenueIngestionFieldsPaginated.",
      );
    }
    return venues.map((venue) => ({
      ...venue,
      ...getEffectiveVenueLifecycle(venue),
    }));
  },
});

export const recordInstagramFollowerCounts = mutation({
  args: {
    observations: v.array(v.object({ handle: v.string(), count: v.number(), observedAt: v.number(),
      expectedVenueId: v.optional(v.id("venues")) })),
    serviceSecret: v.optional(v.string()),
  },
  returns: v.object({ written: v.number(), existing: v.number(), unresolved: v.number() }),
  handler: async (ctx, { observations, serviceSecret }) => {
    await requireAdminOrServiceSecret(ctx, serviceSecret);
    const now = Date.now();
    if (observations.length > 50 || new Set(observations.map(({ handle }) => handle)).size !== observations.length ||
      observations.some(({ handle, count, observedAt }) => !handle || normalizeInstagramProfileHandle(handle) !== handle ||
        !Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(observedAt) || observedAt <= 0 || observedAt > now)) {
      throw new Error("Invalid Instagram follower observations.");
    }
    const counts = { written: 0, existing: 0, unresolved: 0 };
    for (const { handle, count, observedAt, expectedVenueId } of observations) {
      const [exact, normalized] = await Promise.all([
        ctx.db.query("venues").withIndex("by_instagramHandle", (q) => q.eq("instagramHandle", handle)).take(2),
        ctx.db.query("venues").withIndex("by_normalizedInstagramHandle", (q) => q.eq("normalizedInstagramHandle", handle)).take(2),
      ]);
      const matches = [...new Map([...exact, ...normalized].map((venue) => [venue._id, venue])).values()];
      const [venue] = matches;
      if (matches.length !== 1 || normalizeInstagramProfileHandle(venue.instagramHandle) !== handle ||
          (expectedVenueId && expectedVenueId !== venue._id)) {
        counts.unresolved++;
      } else if (venue.instagramFollowerCount !== undefined) {
        counts.existing++;
      } else {
        await ctx.db.patch(venue._id, { instagramFollowerCount: count, instagramFollowerCountUpdatedAt: observedAt });
        counts.written++;
      }
    }
    return counts;
  },
});

export const listScrapeActiveVenues = query({
  args: {
    serviceSecret: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    return collectScrapeActiveVenues(ctx);
  },
});

export const listActiveVenues = query({
  args: {
    serviceSecret: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    return collectScrapeActiveVenues(ctx);
  },
});

export const listVenueIngestionFieldsPaginated = query({
  args: {
    paginationOpts: paginationOptsValidator,
    serviceSecret: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const result = await ctx.db
      .query("venues")
      .paginate(
        clampQueryPaginationOptions(
          args.paginationOpts,
          MAX_VENUE_INGESTION_QUERY_PAGE_SIZE,
        ),
      );
    return {
      ...result,
      page: result.page.map((venue) => ({
        name: venue.name,
        instagramHandle: venue.instagramHandle,
        aliases: venue.aliases ?? [],
        location: venue.location,
      })),
    };
  },
});

export const listActiveVenueIngestionFieldsPaginated = query({
  args: {
    paginationOpts: paginationOptsValidator,
    serviceSecret: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const result = await ctx.db
      .query("venues")
      .paginate(
        clampQueryPaginationOptions(
          args.paginationOpts,
          MAX_VENUE_INGESTION_QUERY_PAGE_SIZE,
        ),
      );
    return {
      ...result,
      page: result.page.filter(isVenueScrapeActive).map((venue) => ({
        name: venue.name,
        instagramHandle: venue.instagramHandle,
        aliases: venue.aliases ?? [],
        location: venue.location,
      })),
    };
  },
});

export const getVenue = query({
  args: { id: v.id("venues") },
  handler: async (ctx, args) => {
    await requireAdminIdentity(ctx);
    return ctx.db.get(args.id);
  },
});

export const listPublicVenueFieldsByIds = query({
  args: {
    ids: v.array(v.id("venues")),
  },
  handler: async (ctx, args) => {
    const uniqueIds = [...new Set(args.ids)];
    if (uniqueIds.length > 100) {
      throw new Error("Public venue field reads are limited to 100 unique IDs.");
    }
    const venues = await Promise.all(uniqueIds.map((id) => ctx.db.get(id)));
    return venues.flatMap((venue) =>
      venue && isVenuePublic(venue) && venueRequiresPhysicalDetails(venue.category)
        ? [
            {
              _id: venue._id,
              aliases: venue.aliases ?? [],
              category: venue.category,
              hoursJson: venue.hoursJson,
              hoursSource: venue.hoursSource,
              hoursTimezone: venue.hoursTimezone,
              instagramFollowerCount: venue.instagramFollowerCount,
              instagramFollowerCountUpdatedAt: venue.instagramFollowerCountUpdatedAt,
              instagramHandle: venue.instagramHandle,
              instagramProfileUrl: buildInstagramProfileUrl(venue.instagramHandle),
              latitude: venue.latitude,
              location: venue.location,
              longitude: venue.longitude,
              name: venue.name,
              neighborhood: venue.neighborhood,
            },
          ]
        : [],
    );
  },
});

export const listPublicVenueFields = query({
  args: {
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const limit = normalizeLimit(
      args.limit,
      DEFAULT_PUBLIC_VENUE_DIRECTORY_LIMIT,
      MAX_PUBLIC_VENUE_DIRECTORY_LIMIT,
    );
    const venues = (await collectPublicVenues(ctx)).slice(0, limit);

    return venues.map(toPublicVenue).sort((left, right) =>
      left.name.localeCompare(right.name, undefined, { sensitivity: "base" }),
    );
  },
});

const MIN_CITY_EVENTS_PER_MONTH = 10;

// Count the entire displayed month. Search, pagination and the selected day
// must not hide cities or pool events from different months.
export const listPublicProgrammeCities = query({
  args: { month: v.string() },
  returns: v.array(v.string()),
  handler: async (ctx, { month }) => {
    if (!isProgrammeMonth(month)) return [];
    const fromDate = month + "-01";
    const next = new Date(fromDate + "T12:00:00Z");
    next.setUTCMonth(next.getUTCMonth() + 1);
    const beforeDate = next.toISOString().slice(0, 10);
    // Avoid scanning the venue directory for months with little or no programme.
    const sample = await ctx.db.query("events").withIndex("by_status_date", q =>
      q.eq("status", "approved").gte("date", fromDate).lt("date", beforeDate)).take(MIN_CITY_EVENTS_PER_MONTH);
    if (sample.length < MIN_CITY_EVENTS_PER_MONTH) return [];
    const byCity = new Map<CityKey, Doc<"venues">[]>();
    const venueCache: PublicationVenueCache = new Map();
    const sourceCache: PublicationSourceCache = { posts: new Map(), receipts: new Map(), representatives: new Map() };
    const [mode, venues] = await Promise.all([resolvePublicationReadMode(ctx), collectPublicVenues(ctx)]);
    const sampleVenueIds = new Set(sample.map(event => event.venueId));
    const cityOf = new Map<Id<"venues">, CityKey>();
    for (const venue of venues) {
      const key = resolveEventCity({
        venueLocation: venue.location, venueLatitude: venue.latitude, venueLongitude: venue.longitude,
      });
      if (key === "other" || key === "unknown") continue;
      if (sampleVenueIds.has(venue._id)) {
        cityOf.set(venue._id, key);
        venueCache.set(venue._id, Promise.resolve(venue));
      }
      const group = byCity.get(key) ?? [];
      // Visit places with known activity first, before probing quiet venues.
      if (sampleVenueIds.has(venue._id)) group.unshift(venue);
      else group.push(venue);
      byCity.set(key, group);
    }
    // The initial monthly sample often qualifies the largest city by
    // itself. Reuse its decisions, including negative ones, exactly once.
    const sampled = new Set(sample.map(event => event._id));
    const qualifies = (event: Doc<"events">) => !event.reviewedDuplicateOf &&
      isCalendarCandidateAtPublicVenue(ctx, event, mode, venueCache, sourceCache);
    const initialCounts = new Map<CityKey, number>();
    const initialCities = await Promise.all(sample.map(async event => {
      const key = event.venueId && cityOf.get(event.venueId);
      return key && await qualifies(event) ? key : undefined;
    }));
    for (const key of initialCities) {
      if (key) initialCounts.set(key, (initialCounts.get(key) ?? 0) + 1);
    }
    const eligible = await Promise.all(cityKeys.map(async key => {
      let count = initialCounts.get(key) ?? 0;
      if (count >= MIN_CITY_EVENTS_PER_MONTH) return true;
      for (const venue of byCity.get(key) ?? []) {
        venueCache.set(venue._id, Promise.resolve(venue));
        const candidates = ctx.db.query("events").withIndex("by_venueId_status_date", q =>
          q.eq("venueId", venue._id).eq("status", "approved").gte("date", fromDate).lt("date", beforeDate));
        for await (const event of candidates) {
          if (sampled.has(event._id) || !(await qualifies(event))) continue;
          if (++count >= MIN_CITY_EVENTS_PER_MONTH) return true;
        }
      }
      return false;
    }));
    return cityKeys.filter((_, i) => eligible[i]);
  },
});

export const listPublicCompassVenues = query({
  args: {},
  returns: v.array(v.object({
    _id: v.id("venues"), name: v.string(), instagramHandle: v.string(),
    aliasVenueIds: v.optional(v.array(v.id("venues"))), aliasNames: v.optional(v.array(v.string())),
    latitude: v.number(), longitude: v.number(), location: v.optional(v.string()), category: v.optional(v.string()),
    hoursJson: v.optional(v.string()), hoursExpiresAt: v.optional(v.number()),
    hoursTimezone: v.optional(v.string()), hoursSource: v.optional(venueHoursSource),
  })),
  handler: async (ctx) => {
    const venues = (await collectPublicVenues(ctx)).slice(0, DEFAULT_PUBLIC_VENUE_DIRECTORY_LIMIT);
    const places = venues.filter((venue): venue is Doc<"venues"> & Coordinates => isCoordinates(venue));
    return groupPublicVenueProfiles(places).map(venue => ({
      latitude: venue.latitude, longitude: venue.longitude, _id: venue._id, name: venue.name, instagramHandle: venue.instagramHandle,
      ...(venue.aliasVenueIds ? { aliasVenueIds: venue.aliasVenueIds, aliasNames: venue.aliasNames } : {}),
      category: venue.category, location: venue.location, hoursJson: compactCompassHoursJson(venue.hoursJson),
      hoursExpiresAt: venue.hoursExpiresAt, hoursTimezone: venue.hoursTimezone, hoursSource: venue.hoursSource,
    })).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  },
});

export const listPublicActiveVenueFields = query({
  args: {
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const limit = normalizeLimit(
      args.limit,
      DEFAULT_PUBLIC_VENUE_DIRECTORY_LIMIT,
      MAX_PUBLIC_VENUE_DIRECTORY_LIMIT,
    );
    return (await collectPublicVenues(ctx))
      .slice(0, limit)
      .map(toPublicVenue)
      .sort((left, right) =>
        left.name.localeCompare(right.name, undefined, { sensitivity: "base" }),
      );
  },
});

export const getPublicVenuePage = query({
  args: {
    id: v.string(),
    historyLimit: v.optional(v.number()),
    today: v.string(),
    upcomingLimit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const venueId = ctx.db.normalizeId("venues", args.id) as Id<"venues"> | null;
    if (!venueId) {
      return null;
    }

    const venue = await ctx.db.get(venueId);
    if (!venue || !isVenuePublic(venue) || !venueRequiresPhysicalDetails(venue.category)) {
      return null;
    }

    const upcomingLimit = normalizeLimit(
      args.upcomingLimit,
      DEFAULT_PUBLIC_VENUE_EVENT_LIMIT,
      MAX_PUBLIC_VENUE_EVENT_LIMIT,
    );
    const historyLimit = normalizeLimit(
      args.historyLimit,
      DEFAULT_PUBLIC_VENUE_EVENT_LIMIT,
      MAX_PUBLIC_VENUE_EVENT_LIMIT,
    );

    const reads: VenuePageReads = {
      venueCache: new Map([[venueId, Promise.resolve(venue)]]),
      sourceCache: { posts: new Map(), representatives: new Map(), receipts: new Map() },
    };
    const withBoundary = (count: number) => Math.min(count + 1, MAX_PUBLIC_VENUE_EVENT_LIMIT);
    const [upcomingEvents, historyEvents] = await Promise.all([
      loadBoundedVenueEventCards(ctx, venue, {
        direction: "upcoming",
        limit: upcomingLimit === 1 ? DEFAULT_PUBLIC_VENUE_EVENT_LIMIT : withBoundary(upcomingLimit),
        resultLimit: upcomingLimit,
        today: args.today,
      }, reads),
      loadBoundedVenueEventCards(ctx, venue, {
        direction: "history",
        limit: historyLimit === 1 ? 1 : withBoundary(historyLimit),
        resultLimit: historyLimit,
        today: args.today,
      }, reads),
    ]);

    return {
      venue: toPublicVenue(venue),
      upcomingEvents: upcomingEvents.slice(0, upcomingLimit).map(toPublicEvent),
      historyEvents: historyEvents.map(toPublicEvent),
      stats: null,
    };
  },
});

export const getPublicVenueMusicEvents = query({
  args: { id: v.id("venues"), today: v.string(), beforeDate: v.string() },
  returns: v.union(v.null(), v.object({
    asOf: v.number(),
    historyTruncated: v.optional(v.literal(true)),
    events: v.array(v.object({
      _id: v.id("events"), title: v.string(), date: v.string(),
      time: v.optional(v.string()),
      timeStatus: v.optional(v.union(v.literal("confirmed"), v.literal("inferred"), v.literal("unknown"))),
      venueId: v.id("venues"), venue: v.string(), eventType: v.string(), artists: v.array(v.string()),
      updatedAt: v.number(),
      eventTaxonomy: v.optional(eventDiscoveryTaxonomy),
      performerGenreResearch: v.optional(v.object({
        sources: v.array(v.object({ performer: v.string(), url: v.string() })), estimated: v.optional(v.literal(true)),
      })),
    })),
  })),
  handler: async (ctx, { id, today, beforeDate }) => {
    const venue = await ctx.db.get(id);
    if (!venue || !isVenuePublic(venue) || !venueRequiresPhysicalDetails(venue.category)) return null;
    const readDate = (value: string) => {
      const timestamp = /^\d{4}-\d{2}-\d{2}$/u.test(value) ? Date.parse(`${value}T00:00:00Z`) : NaN;
      return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value ? timestamp : NaN;
    };
    const span = readDate(beforeDate) - readDate(today);
    if (span !== 86_400_000 && span !== 172_800_000) throw new Error("Invalid programme date window.");
    const now = Date.now();
    const since = addDaysToDateKey(today, -30);
    const [history, upcoming] = await Promise.all([
      ctx.db.query("events").withIndex("by_venueId_status_date", q =>
        q.eq("venueId", id).eq("status", "approved").gte("date", since).lt("date", today),
      ).order("desc").take(25),
      ctx.db.query("events").withIndex("by_venueId_status_date", q =>
        q.eq("venueId", id).eq("status", "approved").gte("date", today).lt("date", beforeDate),
      ).order("asc").take(12),
    ]);
    const cutoff = history[24]?.date;
    const candidates = [
      ...history.filter(event => !cutoff || event.date > cutoff).sort(compareVenueEventsDesc),
      ...upcoming.sort(compareVenueEvents),
    ];
    const visible = await Promise.all(candidates.map(event => isEventPubliclyVisible(ctx, event)));
    const events = await Promise.all(candidates
      .filter((_, index) => visible[index])
      .map(async event => {
        const discovery = await loadPublicEventDiscoveryLabels(ctx, event, true);
        if (event.programmeStart || event.reviewedSourceUpdate) event = await programmeDisplay(ctx, event);
        const provenance = resolveEventTimeProvenance(event);
        const timeStatus = event.timeEvidenceKind && event.timeEvidenceKind !== "start_time_stated"
          ? "unknown" as const : provenance.status;
        return {
          _id: event._id, title: programmeName(event.title, event.sourceCaption), date: event.date,
          ...(event.time && timeStatus === "confirmed" ? { time: event.time } : {}),
          timeStatus,
          venueId: id, venue: venue.name, eventType: event.eventType,
          artists: programmeCredits(event.artists.slice(0, 20), event.sourceCaption),
          updatedAt: event.updatedAt, ...discovery,
        };
      }));
    return { asOf: now, events, ...(cutoff ? { historyTruncated: true as const } : {}) };
  },
});

export const listPublicVenueDirectory = query({
  args: {
    limit: v.optional(v.number()),
    today: v.string(),
  },
  handler: async (ctx, args) => {
    const limit = normalizeLimit(
      args.limit,
      DEFAULT_PUBLIC_VENUE_DIRECTORY_LIMIT,
      MAX_PUBLIC_VENUE_DIRECTORY_LIMIT,
    );
    const venues = (await collectPublicVenues(ctx)).slice(0, limit);
    return groupPublicVenueProfiles(venues)
      .map((venue) => ({
        ...toPublicVenue(venue),
        ...(venue.aliasVenueIds ? { aliasVenueIds: venue.aliasVenueIds } : {}),
        upcomingEventCount: 0,
      }))
      .sort((left, right) =>
        left.name.localeCompare(right.name, undefined, { sensitivity: "base" }),
      );
  },
});

export const createVenue = mutation({
  args: {
    name: v.string(),
    instagramHandle: v.string(),
    aliases: v.optional(v.array(v.string())),
    instagramFollowerCount: v.optional(v.number()),
    instagramFollowerCountUpdatedAt: v.optional(v.number()),
    category: v.string(),
    location: v.optional(v.string()),
    latitude: v.optional(v.number()),
    longitude: v.optional(v.number()),
    neighborhood: v.optional(v.string()),
    lastFullScrapeAttemptAt: v.optional(v.number()),
    isActive: v.optional(v.boolean()),
    scrapeActive: v.optional(v.boolean()),
    publicStatus: v.optional(venuePublicStatus),
    auditNote: v.optional(v.string()),
    serviceSecret: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const authorization = await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const {
      auditNote,
      isActive: legacyActive,
      serviceSecret: _serviceSecret,
      publicStatus = legacyActive === undefined
        ? ("pending" as VenuePublicStatus)
        : legacyActive
          ? ("published" as VenuePublicStatus)
          : ("hidden" as VenuePublicStatus),
      scrapeActive = legacyActive ?? true,
      ...venueArgs
    } = args;
    void _serviceSecret;
    const instagramHandle = normalizeHandle(venueArgs.instagramHandle);
    if (!instagramHandle) {
      throw new Error("Venue Instagram handle is required.");
    }
    const [exactRows, normalizedRows] = await Promise.all([
      ctx.db
        .query("venues")
        .withIndex("by_instagramHandle", (q) =>
          q.eq("instagramHandle", instagramHandle),
        )
        .take(2),
      ctx.db
        .query("venues")
        .withIndex("by_normalizedInstagramHandle", (q) =>
          q.eq("normalizedInstagramHandle", instagramHandle),
        )
        .take(2),
    ]);
    const existingVenues = new Map(
      [...exactRows, ...normalizedRows].map((venue) => [venue._id, venue]),
    );
    if (existingVenues.size > 1) {
      throw new Error("Multiple venues share that normalized Instagram handle.");
    }
    const existingVenue = [...existingVenues.values()][0];
    if (existingVenue) {
      return existingVenue._id;
    }
    const aliases = normalizeVenueAliases(venueArgs.aliases ?? []);
    await assertVenueAliasesUnambiguous(ctx, {
      aliases,
      name: venueArgs.name,
    });
    const now = Date.now();
    const venueId = await ctx.db.insert("venues", {
      ...venueArgs,
      aliases,
      instagramHandle,
      normalizedInstagramHandle: instagramHandle,
      category: canonicalizeVenueCategory(venueArgs.category),
      publicStatus,
      scrapeActive,
      createdAt: now,
      updatedAt: now,
    });
    await insertVenueLifecycleAudit(ctx, {
      action: "venue.lifecycle.created",
      actor: authorization.actor,
      before: {},
      after: lifecycleAuditSnapshot({ publicStatus, scrapeActive }),
      createdAt: now,
      note: auditNote,
      venueId,
    });
    const createdVenue = await ctx.db.get(venueId);
    if (!createdVenue) throw new Error("Created venue could not be reloaded.");
    await syncVenueRecordIdentities(ctx, createdVenue);
    return venueId;
  },
});

export const updateVenue = mutation({
  args: {
    id: v.id("venues"),
    expectedUpdatedAt: v.optional(v.number()),
    patch: v.object({
      name: v.optional(v.string()),
      instagramHandle: v.optional(v.string()),
      aliases: v.optional(v.array(v.string())),
      instagramFollowerCount: v.optional(v.number()),
      instagramFollowerCountUpdatedAt: v.optional(v.number()),
      category: v.optional(v.string()),
      location: v.optional(v.string()),
      latitude: v.optional(v.number()),
      longitude: v.optional(v.number()),
      neighborhood: v.optional(v.string()),
      lastFullScrapeAttemptAt: v.optional(v.number()),
      isActive: v.optional(v.boolean()),
      scrapeActive: v.optional(v.boolean()),
      publicStatus: v.optional(venuePublicStatus),
    }),
    auditNote: v.optional(v.string()),
    serviceSecret: v.optional(v.string()),
  },
  returns: v.object({ updated: v.boolean(), updatedAt: v.number() }),
  handler: async (ctx, args) => {
    const authorization = await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const existing = await ctx.db.get(args.id);
    if (!existing) {
      throw new Error("Venue not found.");
    }
    if (
      args.expectedUpdatedAt !== undefined &&
      existing.updatedAt !== args.expectedUpdatedAt
    ) {
      throw new Error("Venue changed after it was reviewed.");
    }

    const now = Math.max(Date.now(), existing.updatedAt + 1);
    const { isActive: legacyActive, ...rawExplicitPatch } = args.patch;
    const aliases =
      rawExplicitPatch.aliases === undefined
        ? undefined
        : normalizeVenueAliases(rawExplicitPatch.aliases);
    let instagramHandle: string | undefined;
    if (rawExplicitPatch.instagramHandle !== undefined) {
      const normalizedInstagramHandle = normalizeHandle(rawExplicitPatch.instagramHandle);
      if (!normalizedInstagramHandle) {
        throw new Error("Venue Instagram handle is required.");
      }
      instagramHandle = normalizedInstagramHandle;
      const [exactRows, normalizedRows] = await Promise.all([
        ctx.db
          .query("venues")
          .withIndex("by_instagramHandle", (q) =>
            q.eq("instagramHandle", normalizedInstagramHandle),
          )
          .take(2),
        ctx.db
          .query("venues")
          .withIndex("by_normalizedInstagramHandle", (q) =>
            q.eq("normalizedInstagramHandle", normalizedInstagramHandle),
          )
          .take(2),
      ]);
      const equivalentVenues = new Map(
        [...exactRows, ...normalizedRows].map((venue) => [venue._id, venue]),
      );
      if (
        [...equivalentVenues.values()].some((venue) => venue._id !== args.id)
      ) {
        throw new Error("A venue with that normalized Instagram handle already exists.");
      }
    }
    const explicitPatch = {
      ...rawExplicitPatch,
      ...(aliases !== undefined ? { aliases } : {}),
      ...(instagramHandle !== undefined
        ? { instagramHandle, normalizedInstagramHandle: instagramHandle }
        : {}),
    };
    if (explicitPatch.name !== undefined || explicitPatch.aliases !== undefined) {
      await assertVenueAliasesUnambiguous(ctx, {
        aliases: explicitPatch.aliases ?? existing.aliases ?? [],
        name: explicitPatch.name ?? existing.name,
        venueId: args.id,
      });
    }
    const patch = {
      ...explicitPatch,
      ...(legacyActive !== undefined && explicitPatch.scrapeActive === undefined
        ? { scrapeActive: legacyActive }
        : {}),
      ...(legacyActive !== undefined && explicitPatch.publicStatus === undefined
        ? { publicStatus: legacyActive ? ("published" as const) : ("hidden" as const) }
        : {}),
      ...(explicitPatch.category !== undefined
        ? { category: canonicalizeVenueCategory(explicitPatch.category) }
        : {}),
    };
    const denormalizedFields = [
      "instagramHandle",
      "category",
      "location",
      "latitude",
      "longitude",
    ] as const;
    const changesDenormalizedIdentity = denormalizedFields.some(
      (field) =>
        !(field === "category" && patch.category === "promoter") &&
        Object.prototype.hasOwnProperty.call(patch, field) &&
        patch[field] !== existing[field],
    );
    if (changesDenormalizedIdentity) {
      const existingHandle = normalizeHandle(existing.instagramHandle);
      const [linkedEvents, linkedOccurrences, legacyHandleEvents, legacyIdentityEvents] =
        await Promise.all([
          ctx.db
            .query("events")
            .withIndex("by_venueId", (q) => q.eq("venueId", existing._id))
            .take(1),
          ctx.db
            .query("sourceOccurrences")
            .withIndex("by_venue", (q) => q.eq("venueId", existing._id))
            .take(1),
          existingHandle
            ? ctx.db
                .query("events")
                .withIndex("by_normalizedVenueHandle_status_date", (q) =>
                  q.eq("normalizedVenueInstagramHandle", existingHandle),
                )
                .take(1)
            : Promise.resolve([]),
          existingHandle
            ? ctx.db
                .query("events")
                .withIndex("by_normalizedVenueIdentity_status_date", (q) =>
                  q.eq("normalizedVenueIdentity", `instagram:${existingHandle}`),
                )
                .take(1)
            : Promise.resolve([]),
        ]);
      if (
        linkedEvents.length > 0 ||
        linkedOccurrences.length > 0 ||
        legacyHandleEvents.length > 0 ||
        legacyIdentityEvents.length > 0
      ) {
        throw new Error(
          "Referenced venue identity/public fields require a bounded venue-rebind migration; no venue was changed.",
        );
      }
    }
    const before = lifecycleAuditSnapshot(existing);
    const after = lifecycleAuditSnapshot({ ...existing, ...patch });
    if (
      before.effectivePublicStatus === "published" &&
      after.effectivePublicStatus !== "published"
    ) {
      await assertCompleteEventVenueBindingCoverage(ctx);
    }
    await ctx.db.patch(args.id, { ...patch, updatedAt: now });
    await syncVenueRecordIdentities(ctx, {
      ...existing,
      ...patch,
      updatedAt: now,
    });

    if (
      (explicitPatch.scrapeActive !== undefined || legacyActive !== undefined) &&
      before.effectiveScrapeActive !== after.effectiveScrapeActive
    ) {
      await insertVenueLifecycleAudit(ctx, {
        action: "venue.scrape_activation.changed",
        actor: authorization.actor,
        before,
        after,
        createdAt: now,
        note: args.auditNote,
        venueId: args.id,
      });
    }
    if (
      (explicitPatch.publicStatus !== undefined || legacyActive !== undefined) &&
      before.effectivePublicStatus !== after.effectivePublicStatus
    ) {
      await insertVenueLifecycleAudit(ctx, {
        action: "venue.public_status.changed",
        actor: authorization.actor,
        before,
        after,
        createdAt: now,
        note: args.auditNote,
        venueId: args.id,
      });
      await scheduleVenuePublicationRefresh(ctx, args.id);
    }
    return { updated: true, updatedAt: now };
  },
});

export const getReviewedReferencedVenueRenameOccurrences = query({
  args: { id: v.id("venues"), serviceSecret: v.string() },
  returns: v.array(v.object({
    id: v.id("sourceOccurrences"),
    updatedAt: v.number(),
    state: v.union(v.literal("expected"), v.literal("deferred"), v.literal("satisfied"), v.literal("superseded")),
    canonicalEventId: v.optional(v.id("events")),
    snapshotJson: v.string(),
  })),
  handler: async (ctx, args) => {
    const authorization = await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    if (authorization.kind !== "service") {
      throw new Error("Reviewed venue rename planning requires service authentication.");
    }
    const venue = await ctx.db.get(args.id);
    if (!venue || !isVenuePublic(venue)) {
      throw new Error("Reviewed venue rename planning requires a public venue.");
    }
    const occurrences = await ctx.db.query("sourceOccurrences")
      .withIndex("by_venue", (q) => q.eq("venueId", args.id))
      .take(MAX_REVIEWED_RENAME_OCCURRENCES + 1);
    if (occurrences.length > MAX_REVIEWED_RENAME_OCCURRENCES) {
      throw new Error("Reviewed venue rename occurrences exceed the safe bounded limit.");
    }
    return occurrences.map((occurrence) => ({
      id: occurrence._id,
      updatedAt: occurrence.updatedAt,
      state: occurrence.state,
      ...(occurrence.canonicalEventId ? { canonicalEventId: occurrence.canonicalEventId } : {}),
      snapshotJson: reviewedRenameOccurrenceSnapshot(occurrence),
    }));
  },
});

export const renameReferencedVenueWithReviewedEvents = mutation({
  args: {
    id: v.id("venues"),
    expectedUpdatedAt: v.number(),
    expectedName: v.string(),
    nextName: v.string(),
    nextLocation: v.optional(v.string()),
    expectedEvents: v.array(v.object({
      id: v.id("events"),
      updatedAt: v.number(),
      normalizedFieldsJson: v.string(),
      sourceLinkId: v.id("instagramEventSources"),
      sourceLinkUpdatedAt: v.number(),
      receiptId: v.id("instagramSourceOccurrenceReceipts"),
      receiptUpdatedAt: v.number(),
    })),
    expectedUnboundOccurrences: v.optional(v.array(reviewedRenameUnboundOccurrence)),
    venueEvidence: v.string(),
    auditNote: v.string(),
    serviceSecret: v.string(),
  },
  returns: v.object({
    renamed: v.boolean(),
    updatedAt: v.number(),
    eventCount: v.number(),
  }),
  handler: async (ctx, args) => {
    const authorization = await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    if (authorization.kind !== "service") {
      throw new Error("Referenced venue rename requires service authentication.");
    }
    const nextName = args.nextName.normalize("NFKC").replace(/\s+/gu, " ").trim();
    const nextLocation = args.nextLocation?.normalize("NFKC").replace(/\s+/gu, " ").trim();
    const auditNote = args.auditNote.normalize("NFKC").replace(/\s+/gu, " ").trim();
    const venueEvidence = args.venueEvidence.normalize("NFKC").replace(/\s+/gu, " ").trim();
    if (
      !nextName || nextName !== args.nextName || nextName === args.expectedName ||
      (nextLocation !== undefined && (!nextLocation || nextLocation.length > 300 || nextLocation !== args.nextLocation)) ||
      !venueEvidence || auditNote.length < 20 ||
      !Number.isSafeInteger(args.expectedUpdatedAt) ||
      (args.expectedEvents.length === 0 && !args.expectedUnboundOccurrences?.length) ||
      args.expectedEvents.length > 12 ||
      new Set(args.expectedEvents.map((item) => item.id)).size !== args.expectedEvents.length
    ) {
      throw new Error("Referenced venue rename requires an exact bounded reviewed plan.");
    }
    const venue = await ctx.db.get(args.id);
    if (
      !venue ||
      !isVenuePublic(venue) ||
      venue.updatedAt !== args.expectedUpdatedAt ||
      venue.name !== args.expectedName
    ) {
      throw new Error("Referenced venue changed after plan review.");
    }
    await assertVenueAliasesUnambiguous(ctx, {
      aliases: venue.aliases ?? [],
      name: nextName,
      venueId: venue._id,
    });
    const linkedEvents = await ctx.db
      .query("events")
      .withIndex("by_venueId", (q) => q.eq("venueId", venue._id))
      .take(13);
    const expectedById = new Map(args.expectedEvents.map((item) => [item.id, item]));
    if (linkedEvents.length !== args.expectedEvents.length) {
      throw new Error("Referenced venue event set changed after plan review.");
    }
    const handle = normalizeHandle(venue.instagramHandle);
    const legacyHandleEvents = await ctx.db
      .query("events")
      .withIndex("by_normalizedVenueHandle_status_date", (q) =>
        q.eq("normalizedVenueInstagramHandle", handle))
      .take(13);
    const legacyIdentityEvents = await ctx.db
      .query("events")
      .withIndex("by_normalizedVenueIdentity_status_date", (q) =>
        q.eq("normalizedVenueIdentity", `instagram:${handle}`))
      .take(13);
    if (
      legacyHandleEvents.length > 12 ||
      legacyIdentityEvents.length > 12 ||
      [...legacyHandleEvents, ...legacyIdentityEvents].some((event) =>
        event.venueId !== venue._id || !expectedById.has(event._id))
    ) {
      throw new Error("Referenced venue has an unplanned legacy event binding.");
    }
    const boundOccurrences = await ctx.db
      .query("sourceOccurrences")
      .withIndex("by_venue", (q) => q.eq("venueId", venue._id))
      .take(MAX_REVIEWED_RENAME_OCCURRENCES + 1);
    assertReviewedVenueRenameOccurrences(
      boundOccurrences,
      new Set(expectedById.keys()),
      args.expectedUnboundOccurrences,
    );
    for (const event of linkedEvents) {
      const expected = expectedById.get(event._id);
      if (
        !expected ||
        event.status !== "approved" ||
        event.venue !== venue.name ||
        event.updatedAt !== expected.updatedAt ||
        event.normalizedFieldsJson !== expected.normalizedFieldsJson ||
        !Number.isSafeInteger(expected.updatedAt) ||
        !Number.isSafeInteger(expected.sourceLinkUpdatedAt) ||
        !Number.isSafeInteger(expected.receiptUpdatedAt) ||
        !(await isReviewablySourceGroundedApprovedEvent(
          ctx,
          event,
          authorization.actor,
          auditNote,
        ))
      ) {
        throw new Error("Referenced venue event changed or is not source-grounded.");
      }
      const links = await ctx.db
        .query("instagramEventSources")
        .withIndex("by_event", (q) => q.eq("eventId", event._id))
        .take(2);
      if (
        links.length !== 1 ||
        links[0]._id !== expected.sourceLinkId ||
        links[0].updatedAt !== expected.sourceLinkUpdatedAt
      ) {
        throw new Error("Referenced venue source link changed.");
      }
      const receipts = await ctx.db
        .query("instagramSourceOccurrenceReceipts")
        .withIndex("by_sourceIdentity", (q) =>
          q.eq("sourceIdentity", links[0].sourceIdentity))
        .take(2);
      if (
        receipts.length !== 1 ||
        receipts[0]._id !== expected.receiptId ||
        receipts[0].updatedAt !== expected.receiptUpdatedAt
      ) {
        throw new Error("Referenced venue source receipt changed.");
      }
    }
    const updatedAt = Math.max(Date.now(), venue.updatedAt + 1);
    const publicPatch = { name: nextName, ...(nextLocation !== undefined ? { location: nextLocation } : {}) };
    const renamedVenue = { ...venue, ...publicPatch, updatedAt };
    await ctx.db.patch(venue._id, { ...publicPatch, updatedAt });
    await syncVenueRecordIdentities(ctx, renamedVenue);
    for (const expected of [...args.expectedEvents].sort((a, b) =>
      String(a.id).localeCompare(String(b.id)))) {
      const receipt = await ctx.db.get(expected.receiptId);
      if (!receipt) throw new Error("Referenced venue source receipt disappeared.");
      await repairReviewedStructuredEventVenueHandler(ctx, {
        id: expected.id,
        expectedUpdatedAt: expected.updatedAt,
        expectedNormalizedFieldsJson: expected.normalizedFieldsJson,
        expectedSourceLinkId: expected.sourceLinkId,
        expectedSourceLinkUpdatedAt: expected.sourceLinkUpdatedAt,
        expectedReceiptId: expected.receiptId,
        expectedReceiptUpdatedAt: receipt.updatedAt,
        nextVenue: nextName,
        targetVenueId: venue._id,
        expectedTargetVenueUpdatedAt: updatedAt,
        expectedTargetVenueHandle: venue.instagramHandle,
        venueEvidence,
        moderationNote: auditNote,
        preserveExistingModerationNote: true,
        serviceSecret: args.serviceSecret,
      });
    }
    await ctx.db.insert("venueAuditLog", {
      venueId: venue._id,
      action: "venue.reviewed_referenced_name_corrected",
      actor: authorization.actor,
      beforeJson: JSON.stringify({ name: venue.name, location: venue.location ?? null, updatedAt: venue.updatedAt }),
      afterJson: JSON.stringify({
        name: nextName,
        location: renamedVenue.location ?? null,
        updatedAt,
        preservedUnboundOccurrences: (args.expectedUnboundOccurrences ?? []).map(({ id, updatedAt: revision }) =>
          ({ id, updatedAt: revision })),
      }),
      note: auditNote,
      createdAt: Date.now(),
    });
    return { renamed: true, updatedAt, eventCount: linkedEvents.length };
  },
});

export const listInstagramHandleNormalizationPage = query({
  args: {
    paginationOpts: paginationOptsValidator,
    serviceSecret: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const paginationOpts = assertOperationPaginationOptions(
      args.paginationOpts,
      MAX_INSTAGRAM_HANDLE_NORMALIZATION_PAGE_SIZE,
      "Venue handle normalization pages",
    );
    const result = await ctx.db.query("venues").paginate(paginationOpts);
    return {
      ...result,
      page: result.page.map((venue) => ({
        id: venue._id,
        instagramHandle: venue.instagramHandle,
        normalizedInstagramHandle: venue.normalizedInstagramHandle ?? null,
        expectedNormalizedInstagramHandle: normalizeHandle(venue.instagramHandle),
      })),
    };
  },
});

export const applyInstagramHandleNormalizationBatch = mutation({
  args: {
    rows: v.array(normalizedInstagramHandleMigrationRow),
    serviceSecret: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    if (
      args.rows.length < 1 ||
      args.rows.length > MAX_INSTAGRAM_HANDLE_NORMALIZATION_BATCH_SIZE
    ) {
      throw new Error(
        `Venue handle normalization batches must contain 1 to ${MAX_INSTAGRAM_HANDLE_NORMALIZATION_BATCH_SIZE} rows.`,
      );
    }

    const normalizedWithinBatch = new Map<string, Id<"venues">>();
    const planned: Array<{
      id: Id<"venues">;
      normalizedHandle: string;
      needsUpdate: boolean;
    }> = [];
    for (const row of args.rows) {
      const venue = await ctx.db.get(row.id);
      if (!venue) {
        throw new Error(`Venue ${row.id} no longer exists.`);
      }
      if (
        venue.instagramHandle !== row.expectedInstagramHandle ||
        (venue.normalizedInstagramHandle ?? null) !== row.expectedNormalizedInstagramHandle
      ) {
        throw new Error(`Venue ${row.id} changed after normalization preflight.`);
      }
      const normalizedHandle = normalizeHandle(venue.instagramHandle);
      if (!normalizedHandle) {
        throw new Error(`Venue ${row.id} has an invalid Instagram handle.`);
      }
      const batchOwner = normalizedWithinBatch.get(normalizedHandle);
      if (batchOwner && batchOwner !== row.id) {
        throw new Error(
          `Venue handle normalization collision for ${normalizedHandle}: ${batchOwner} and ${row.id}.`,
        );
      }
      normalizedWithinBatch.set(normalizedHandle, row.id);

      const normalizedMatches = await ctx.db
        .query("venues")
        .withIndex("by_normalizedInstagramHandle", (q) =>
          q.eq("normalizedInstagramHandle", normalizedHandle),
        )
        .take(2);
      const normalizedConflict = normalizedMatches.find((candidate) => candidate._id !== row.id);
      if (normalizedConflict) {
        throw new Error(
          `Venue handle normalization collision for ${normalizedHandle}: ${normalizedConflict._id} and ${row.id}.`,
        );
      }
      const exactConflict = await ctx.db
        .query("venues")
        .withIndex("by_instagramHandle", (q) => q.eq("instagramHandle", normalizedHandle))
        .first();
      if (exactConflict && exactConflict._id !== row.id) {
        throw new Error(
          `Venue handle normalization collision for ${normalizedHandle}: ${exactConflict._id} and ${row.id}.`,
        );
      }
      planned.push({
        id: row.id,
        normalizedHandle,
        needsUpdate: venue.normalizedInstagramHandle !== normalizedHandle,
      });
    }

    let updated = 0;
    for (const plan of planned) {
      if (!plan.needsUpdate) continue;
      await ctx.db.patch(plan.id, { normalizedInstagramHandle: plan.normalizedHandle });
      updated += 1;
    }
    return { scanned: planned.length, updated };
  },
});

export const clearInstagramHandleNormalizationBatch = mutation({
  args: {
    rows: v.array(normalizedInstagramHandleMigrationRow),
    serviceSecret: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    if (
      args.rows.length < 1 ||
      args.rows.length > MAX_INSTAGRAM_HANDLE_NORMALIZATION_BATCH_SIZE
    ) {
      throw new Error(
        `Venue handle normalization rollback batches must contain 1 to ${MAX_INSTAGRAM_HANDLE_NORMALIZATION_BATCH_SIZE} rows.`,
      );
    }

    const planned: Id<"venues">[] = [];
    for (const row of args.rows) {
      const venue = await ctx.db.get(row.id);
      if (!venue) throw new Error(`Venue ${row.id} no longer exists.`);
      if (
        venue.instagramHandle !== row.expectedInstagramHandle ||
        (venue.normalizedInstagramHandle ?? null) !== row.expectedNormalizedInstagramHandle
      ) {
        throw new Error(`Venue ${row.id} changed after normalization rollback preflight.`);
      }
      if (venue.normalizedInstagramHandle !== undefined) planned.push(row.id);
    }
    for (const id of planned) {
      await ctx.db.patch(id, { normalizedInstagramHandle: undefined });
    }
    return { scanned: args.rows.length, updated: planned.length };
  },
});

export const listVenueAuditLog = query({
  args: {
    venueId: v.id("venues"),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    await requireAdminIdentity(ctx);
    const limit = normalizeLimit(args.limit, 25, 100);
    return ctx.db
      .query("venueAuditLog")
      .withIndex("by_venue", (q) => q.eq("venueId", args.venueId))
      .order("desc")
      .take(limit);
  },
});

export const previewVenueLifecycleMigration = query({
  args: {
    paginationOpts: paginationOptsValidator,
    serviceSecret: v.optional(v.string()),
  },
  returns: v.object({
    counts: venueLifecycleCounts,
    continueCursor: v.string(),
    isDone: v.boolean(),
    rollbackManifest: v.array(venueLifecycleRollbackRecord),
    rollbackMapping: v.object({
      afterIndependentEdits: v.string(),
      beforeIndependentEdits: v.string(),
    }),
    sampleChangesJson: v.string(),
  }),
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const paginationOpts = assertOperationPaginationOptions(
      args.paginationOpts,
      MAX_VENUE_LIFECYCLE_MIGRATION_PAGE_SIZE,
      "Venue lifecycle preview page",
    );
    const page = await ctx.db
      .query("venues")
      .order("asc")
      .paginate(paginationOpts);
    const plan = buildVenueLifecycleMigrationPlan(page.page);
    return {
      counts: plan.counts,
      continueCursor: page.continueCursor,
      isDone: page.isDone,
      rollbackManifest: buildVenueLifecycleRollbackManifest(plan.changes).map(
        (record) => ({ ...record, id: record.id as Id<"venues"> }),
      ),
      rollbackMapping: {
        beforeIndependentEdits:
          "restore each isActive, scrapeActive, and publicStatus field from its rollback value; null means remove only that field, otherwise set the exact value",
        afterIndependentEdits:
          "restore the referenced Convex backup; one legacy boolean cannot preserve independent states",
      },
      sampleChangesJson: JSON.stringify(plan.changes.slice(0, 20)),
    };
  },
});

export const applyVenueLifecycleMigrationBatch = mutation({
  args: {
    backupReference: v.string(),
    rollbackManifest: v.array(venueLifecycleRollbackRecord),
    serviceSecret: v.optional(v.string()),
  },
  returns: v.object({
    applied: v.number(),
    appliedIds: v.array(v.id("venues")),
    backupReference: v.string(),
    beforeCounts: venueLifecycleCounts,
  }),
  handler: async (ctx, args) => {
    const authorization = await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const backupReference = args.backupReference.trim();
    if (!backupReference) {
      throw new Error("A non-empty backupReference is required.");
    }

    if (
      args.rollbackManifest.length < 1 ||
      args.rollbackManifest.length > MAX_VENUE_LIFECYCLE_MIGRATION_PAGE_SIZE
    ) {
      throw new Error(
        `Venue lifecycle apply requires 1-${MAX_VENUE_LIFECYCLE_MIGRATION_PAGE_SIZE} reviewed rollback records.`,
      );
    }
    const uniqueIds = new Set(args.rollbackManifest.map((record) => record.id));
    if (uniqueIds.size !== args.rollbackManifest.length) {
      throw new Error("Venue lifecycle rollback records must have unique venue IDs.");
    }
    const loaded = await Promise.all(
      args.rollbackManifest.map((record) => ctx.db.get(record.id)),
    );
    if (loaded.some((venue) => !venue)) {
      throw new Error("A reviewed venue no longer exists.");
    }
    const venues = loaded.filter((venue): venue is Doc<"venues"> => Boolean(venue));
    const plan = buildVenueLifecycleMigrationPlan(venues);
    if (
      plan.changes.length !== args.rollbackManifest.length ||
      JSON.stringify(buildVenueLifecycleRollbackManifest(plan.changes)) !==
        JSON.stringify(args.rollbackManifest)
    ) {
      throw new Error(
        "Venue lifecycle state changed after rollback-manifest review; export and review a fresh paginated manifest before applying.",
      );
    }
    const venueById = new Map(venues.map((venue) => [venue._id, venue] as const));
    if (
      plan.changes.some((change) => {
        const venue = venueById.get(change.id as Id<"venues">);
        return Boolean(
          venue &&
            isVenuePublic(venue) &&
            !isVenuePublic({ ...venue, ...change.apply }),
        );
      })
    ) {
      await assertCompleteEventVenueBindingCoverage(ctx);
    }
    let applied = 0;
    const appliedIds: Id<"venues">[] = [];

    for (const change of plan.changes) {
      const venue = venueById.get(change.id as Id<"venues">);
      if (!venue || getEffectiveVenueLifecycle(venue).source === "explicit") {
        throw new Error("Reviewed venue lifecycle row is no longer eligible.");
      }
      const now = Math.max(Date.now(), venue.updatedAt + 1);
      const before = lifecycleAuditSnapshot(venue);
      const after = lifecycleAuditSnapshot({ ...venue, ...change.apply });
      await ctx.db.patch(venue._id, {
        publicStatus: change.apply.publicStatus,
        scrapeActive: change.apply.scrapeActive,
        updatedAt: now,
      });
      await insertVenueLifecycleAudit(ctx, {
        action: "venue.lifecycle.migrated",
        actor: authorization.actor,
        before,
        after,
        createdAt: now,
        note: `backup=${backupReference}; rollback=${JSON.stringify(change.rollback)}`,
        venueId: venue._id,
      });
      if (before.effectivePublicStatus !== after.effectivePublicStatus) {
        await scheduleVenuePublicationRefresh(ctx, venue._id);
      }
      applied += 1;
      appliedIds.push(venue._id);
    }

    return {
      applied,
      appliedIds,
      backupReference,
      beforeCounts: plan.counts,
    };
  },
});

export const applyReviewedVenueDetails = mutation({
  args: {
    id: v.id("venues"),
    expected: reviewedVenueDetailsExpected,
    expectedFingerprint: v.string(),
    patch: reviewedVenueDetailsPatch,
    importId: v.string(),
    reviewNote: v.string(),
    sourceUrls: v.array(v.string()),
    serviceSecret: v.optional(v.string()),
  },
  returns: v.object({
    id: v.id("venues"),
    updated: v.boolean(),
    updatedAt: v.number(),
    fingerprint: v.string(),
    auditLogId: v.optional(v.id("venueAuditLog")),
  }),
  handler: async (ctx, args) => {
    const authorization = await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{2,159}$/.test(args.importId) ||
      args.reviewNote.trim().length < 20 || args.reviewNote.length > 4_000 ||
      !reviewedDetailsSourceUrls(args.sourceUrls) ||
      !/^[a-f0-9]{64}$/.test(args.expectedFingerprint) ||
      !Number.isSafeInteger(args.expected.updatedAt) ||
      JSON.stringify(args.expected).length > 196_608) {
      throw new Error("Reviewed details require a bounded import identity, review note, source URLs and snapshot fingerprint.");
    }
    const current = await ctx.db.get(args.id);
    if (!current) throw new Error("Reviewed venue not found.");
    if (!venueRequiresPhysicalDetails(current.category)) {
      throw new Error("Reviewed physical details cannot be assigned to a promoter.");
    }
    const before = reviewedDetailsSnapshot(current);
    if (REVIEWED_VENUE_DETAILS_FIELDS.some((field) => before[field] !== args.expected[field]) ||
      reviewedDetailsFingerprint(args.expected) !== args.expectedFingerprint ||
      reviewedDetailsFingerprint(before) !== args.expectedFingerprint) {
      throw new Error("Reviewed venue identity, details or hours changed after snapshot review.");
    }
    const now = Date.now();
    validateReviewedVenueDetailsPatch(args.patch, args.sourceUrls, now);
    const changed = Object.entries(args.patch).some(([field, value]) => current[field as keyof Doc<"venues">] !== value);
    if (!changed) {
      return { id: current._id, updated: false, updatedAt: current.updatedAt, fingerprint: args.expectedFingerprint };
    }
    const updatedAt = Math.max(now, current.updatedAt + 1);
    const after = reviewedDetailsSnapshot({ ...current, ...args.patch, updatedAt });
    const fingerprint = reviewedDetailsFingerprint(after);
    await ctx.db.patch(current._id, { ...args.patch, updatedAt });
    const auditLogId = await ctx.db.insert("venueAuditLog", {
      venueId: current._id,
      action: "venue.reviewed_details_imported",
      actor: authorization.actor,
      beforeJson: JSON.stringify({ fingerprint: args.expectedFingerprint, snapshot: before }),
      afterJson: JSON.stringify({
        fingerprint, snapshot: after, importId: args.importId, sourceUrls: args.sourceUrls,
      }),
      note: args.reviewNote.trim(),
      createdAt: now,
    });
    return { id: current._id, updated: true, updatedAt, fingerprint, auditLogId };
  },
});

export const rollbackReviewedVenueHours = internalMutation({
  args: {
    id: v.id("venues"),
    auditLogId: v.id("venueAuditLog"),
    importId: v.string(),
    importActor: v.string(),
    sourceUrls: v.array(v.string()),
    expectedBefore: reviewedVenueDetailsExpected,
    beforeFingerprint: v.string(),
    expectedAfter: reviewedVenueDetailsExpected,
    afterFingerprint: v.string(),
    reviewNote: v.string(),
    serviceSecret: v.optional(v.string()),
  },
  returns: v.object({
    id: v.id("venues"), updatedAt: v.number(), fingerprint: v.string(),
    auditLogId: v.id("venueAuditLog"), revertedAuditLogId: v.id("venueAuditLog"),
  }),
  handler: async (ctx, args) => {
    const { actor } = await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    const { expectedBefore, expectedAfter, beforeFingerprint, afterFingerprint, importId, sourceUrls } = args;
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{2,159}$/.test(importId) || !args.importActor.trim() ||
      args.reviewNote.trim().length < 20 || args.reviewNote.length > 4_000 || !reviewedDetailsSourceUrls(sourceUrls) ||
      !Number.isSafeInteger(expectedBefore.updatedAt) || !Number.isSafeInteger(expectedAfter.updatedAt) ||
      JSON.stringify(expectedBefore).length > 196_608 || JSON.stringify(expectedAfter).length > 262_144 ||
      reviewedDetailsFingerprint(expectedBefore) !== beforeFingerprint ||
      reviewedDetailsFingerprint(expectedAfter) !== afterFingerprint) {
      throw new Error("Rollback requires the complete original reviewed hours receipts.");
    }
    const [venue, [audit]] = await Promise.all([
      ctx.db.get(args.id),
      ctx.db.query("venueAuditLog").withIndex("by_venue", q => q.eq("venueId", args.id)).order("desc").take(1),
    ]);
    if (!venue || !venueRequiresPhysicalDetails(venue.category) || !audit || audit._id !== args.auditLogId ||
      audit.venueId !== venue._id || audit.action !== "venue.reviewed_details_imported" ||
      audit.actor !== args.importActor || !Number.isSafeInteger(audit.createdAt) ||
      expectedAfter.updatedAt !== Math.max(audit.createdAt, expectedBefore.updatedAt + 1)) {
      throw new Error("Rollback requires the latest matching venue import and exact version.");
    }
    const previousHours = {
      hoursSource: expectedBefore.hoursSource ?? undefined,
      hoursJson: expectedBefore.hoursJson ?? undefined,
      hoursFetchedAt: expectedBefore.hoursFetchedAt ?? undefined,
      hoursExpiresAt: expectedBefore.hoursExpiresAt ?? undefined,
      hoursTimezone: expectedBefore.hoursTimezone ?? undefined,
      hoursError: expectedBefore.hoursError ?? undefined,
    };
    const before = reviewedDetailsSnapshot({ ...venue, ...previousHours, updatedAt: expectedBefore.updatedAt });
    const after = reviewedDetailsSnapshot(venue);
    if (!exactJsonValue(before, expectedBefore) || !exactJsonValue(after, expectedAfter) ||
      audit.beforeJson !== JSON.stringify({ fingerprint: beforeFingerprint, snapshot: before }) ||
      audit.afterJson !== JSON.stringify({ fingerprint: afterFingerprint, snapshot: after, importId, sourceUrls })) {
      throw new Error("The audited venue, source, hours or current details changed after review.");
    }
    if ((before.hoursExpiresAt !== null && before.hoursExpiresAt > audit.createdAt) ||
      !REVIEWED_VENUE_HOURS_GROUP.some(field => before[field] !== after[field]) ||
      after.hoursSource === null || after.hoursJson === null || after.hoursFetchedAt === null ||
      after.hoursExpiresAt === null || after.hoursTimezone !== "Europe/Belgrade" ||
      (after.hoursError === null && before.hoursError !== null)) {
      throw new Error("Rollback is limited to a complete reviewed replacement of stale or missing hours.");
    }
    validateReviewedVenueDetailsPatch({
      hoursSource: after.hoursSource, hoursJson: after.hoursJson, hoursFetchedAt: after.hoursFetchedAt,
      hoursExpiresAt: after.hoursExpiresAt, hoursTimezone: after.hoursTimezone,
      ...(after.hoursError === null ? {} : { hoursError: after.hoursError }),
    }, sourceUrls, audit.createdAt);
    const now = Date.now();
    const updatedAt = Math.max(now, venue.updatedAt + 1);
    if (!Number.isSafeInteger(updatedAt)) throw new Error("Venue version exhausted.");
    const patch = { ...previousHours, updatedAt };
    const expectedRow = Object.fromEntries(Object.entries({ ...venue, ...patch }).filter(([, value]) => value !== undefined));
    await ctx.db.patch(venue._id, patch);
    const restored = await ctx.db.get(venue._id);
    if (!restored || !exactJsonValue(restored, expectedRow)) throw new Error("Hours restoration readback failed.");
    const snapshot = reviewedDetailsSnapshot(restored);
    const fingerprint = reviewedDetailsFingerprint(snapshot);
    const auditLogId = await ctx.db.insert("venueAuditLog", {
      venueId: venue._id, action: "venue.reviewed_hours_rolled_back", actor,
      beforeJson: JSON.stringify({ fingerprint: afterFingerprint, snapshot: after }),
      afterJson: JSON.stringify({
        fingerprint, snapshot, revertedAuditLogId: audit._id, importId, originalFingerprint: beforeFingerprint,
      }),
      note: args.reviewNote.trim(), createdAt: now,
    });
    return { id: venue._id, updatedAt, fingerprint, auditLogId, revertedAuditLogId: audit._id };
  },
});

export const patchVenueHours = mutation({
  args: {
    id: v.id("venues"),
    patch: v.object(venueHoursPatch),
    expectedRefresh: v.optional(v.object({
      updatedAt: v.number(), hoursJson: v.union(v.string(), v.null()),
      googlePlaceId: v.union(v.string(), v.null()), osmElementId: v.union(v.string(), v.null()),
      osmElementType: v.union(v.string(), v.null()),
    })),
    serviceSecret: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireAdminOrServiceSecret(ctx, args.serviceSecret);
    if (args.expectedRefresh) {
      const current = await ctx.db.get(args.id);
      if (!current || !isVenueScrapeActive(current) || current.hoursSource === "manual" ||
        Object.entries(args.expectedRefresh).some(([key, value]) => (current[key as keyof Doc<"venues">] ?? null) !== value) ||
        (current.hoursJson && (current.hoursSource === "none" || args.patch.hoursSource === "none")) ||
        (current.osmElementId && args.patch.osmElementId && (current.osmElementId !== args.patch.osmElementId ||
          current.osmElementType !== args.patch.osmElementType))) {
        throw new Error("Venue changed or requires reviewed hours.");
      }
    }
    await ctx.db.patch(args.id, args.patch);
  },
});

export const removeVenue = mutation({
  args: { id: v.id("venues") },
  handler: async (ctx, args) => {
    const identity = await requireAdminIdentity(ctx);
    const venue = await ctx.db.get(args.id);
    if (!venue) return;
    if (isVenuePublic(venue)) {
      await assertCompleteEventVenueBindingCoverage(ctx);
    }
    const now = Math.max(Date.now(), venue.updatedAt + 1);
    const before = lifecycleAuditSnapshot(venue);
    const lifecyclePatch = {
      isActive: false,
      publicStatus: "hidden" as const,
      scrapeActive: false,
      updatedAt: now,
    };
    await ctx.db.patch(args.id, lifecyclePatch);
    await deactivateVenueIdentities(ctx, args.id);
    await scheduleVenuePublicationRefresh(ctx, args.id);
    await insertVenueLifecycleAudit(ctx, {
      action: "venue.lifecycle.soft_removed",
      actor: identity.subject,
      before,
      after: lifecycleAuditSnapshot({ ...venue, ...lifecyclePatch }),
      createdAt: now,
      note: "Venue retained to preserve event, source, and favorite references.",
      venueId: venue._id,
    });
  },
});
