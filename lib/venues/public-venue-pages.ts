import "server-only";

import { ConvexHttpClient } from "convex/browser";
import type { FunctionReference } from "convex/server";
import { canonicalizeSourceUrlOrEmpty } from "@/lib/domain/source-url";
import {
  getDisplayEventTime,
  resolveEventTimeDisplay,
  type EventDayPeriod,
  type EventTimeDisplaySource,
} from "@/lib/events/event-time";
import { getPublicTodayKey } from "@/lib/events/public-date";
import { getCalendarConvexUrl } from "@/lib/events/calendar-convex-url";
import { fetchPublicQuery, runPublicEventRead } from "@/lib/events/public-query-limit";
import { groupPublicVenueProfiles } from "./public-venue-groups";
import { projectPublicEventVenueDisplay } from "@/lib/events/public-event-venue-fields";
import type { VenueHoursCacheFields, VenueHoursSource } from "@/lib/venues/venue-hours-cache";

const DEFAULT_RECENT_INSTAGRAM_POST_LIMIT = 6;

const getPublicVenuePageQuery =
  "venues:getPublicVenuePage" as unknown as FunctionReference<"query">;
const listPublicVenueDirectoryQuery =
  "venues:listPublicVenueFields" as unknown as FunctionReference<"query">;
const listPublicRecentPostsByHandleQuery =
  "scrapedPosts:listPublicRecentPostsByHandle" as unknown as FunctionReference<"query">;

export type PublicVenue = VenueHoursCacheFields & {
  _id: string;
  aliasVenueIds?: string[];
  aliasNames?: string[];
  aliases?: string[];
  category?: string | null;
  instagramFollowerCount?: number | null;
  instagramFollowerCountUpdatedAt?: number | null;
  instagramHandle: string;
  instagramProfileUrl?: string | null;
  latitude?: number | null;
  location?: string | null;
  longitude?: number | null;
  name: string;
  neighborhood?: string | null;
  updatedAt?: number | null;
};

export type PublicVenueDirectoryItem = PublicVenue;

export type PublicVenueEvent = {
  _id: string;
  artists: string[];
  date: string;
  dayPeriod?: EventDayPeriod;
  description?: string;
  displayTimeEnd?: string;
  displayTimeLabel?: string;
  displayTimeSource?: EventTimeDisplaySource;
  displayTimeStart?: string;
  eventType: string;
  imageUrl?: string;
  imageStorageId?: string;
  instagramPostId?: string;
  instagramPostUrl?: string;
  ticketPrice?: string;
  time?: string;
  title: string;
  venue: string;
  venueCategory?: string;
  venueHours?: VenueHoursCacheFields;
  venueId?: string;
};

export type PublicVenueStats = {
  appFollowerCount: number;
  approvedEventCount: number;
  approvedHistoryCount: number;
  approvedUpcomingCount: number;
  recentApprovedCount: number;
  recentWindowDays: number;
};

/** One gallery tile per announcement, keeping the next date before any history. */
export function venuePostGallery(upcoming: readonly PublicVenueEvent[], history: readonly PublicVenueEvent[]) {
  const seen = new Set<string>();
  const posts: { event: PublicVenueEvent; upcoming: boolean }[] = [];
  for (const events of [upcoming, history]) {
    for (const event of events) {
      const keys = [`event:${event._id}`];
      const postId = event.instagramPostId?.trim();
      const url = event.instagramPostUrl && canonicalizeSourceUrlOrEmpty("instagram", event.instagramPostUrl);
      if (postId) keys.push(`post:${postId}`);
      if (url) keys.push(`url:${url}`);
      if (event.imageStorageId) keys.push(`image:${event.imageStorageId}`);
      if (!keys.some(key => seen.has(key))) posts.push({ event, upcoming: events === upcoming });
      for (const key of keys) seen.add(key);
    }
  }
  return posts;
}

export type PublicInstagramPost = {
  _id: string;
  imageUrl?: string | null;
  instagramPostUrl: string;
  locationName?: string | null;
  postType?: string | null;
  postedAt?: string | null;
  postedAtMs?: number | null;
};

type RawPublicVenuePageResponse = {
  venue: PublicVenue;
  upcomingEvents: PublicVenueEvent[];
  historyEvents: PublicVenueEvent[];
  stats: PublicVenueStats | null;
} | null;

export function getPublicVenueTodayKey(): string {
  return getPublicTodayKey();
}

function venueHoursFromVenue(venue: PublicVenue): VenueHoursCacheFields {
  return {
    googlePlaceId: venue.googlePlaceId ?? null,
    hoursError: venue.hoursError ?? null,
    hoursExpiresAt: venue.hoursExpiresAt ?? null,
    hoursFetchedAt: venue.hoursFetchedAt ?? null,
    hoursJson: venue.hoursJson ?? null,
    hoursSource: (venue.hoursSource ?? null) as VenueHoursSource | null,
    hoursTimezone: venue.hoursTimezone ?? null,
    osmElementId: venue.osmElementId ?? null,
    osmElementType: venue.osmElementType ?? null,
  };
}

function normalizeVenueEvent(event: PublicVenueEvent, venue: PublicVenue): PublicVenueEvent {
  const venueHours = venueHoursFromVenue(venue);
  const displayTime = resolveEventTimeDisplay({
    date: event.date,
    time: event.time,
    venueHours,
  });

  return {
    ...projectPublicEventVenueDisplay(event, venue),
    dayPeriod: displayTime.dayPeriod,
    displayTimeEnd: displayTime.endLabel,
    displayTimeLabel: displayTime.label,
    displayTimeSource: displayTime.source,
    displayTimeStart: displayTime.startLabel,
    time: getDisplayEventTime(event.time) ?? undefined,
    venueCategory: venue.category ?? event.venueCategory,
    venueHours,
    venueId: event.venueId ?? venue._id,
  };
}

function normalizeHandle(handle: string): string {
  return handle.trim().replace(/^@+/, "").toLocaleLowerCase();
}

function compareVenueEvents(left: PublicVenueEvent, right: PublicVenueEvent): number {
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

async function loadRecentInstagramPosts(
  convex: ConvexHttpClient,
  handle: string,
): Promise<PublicInstagramPost[]> {
  const normalizedHandle = normalizeHandle(handle);
  if (!normalizedHandle) {
    return [];
  }

  try {
    return await runPublicEventRead<PublicInstagramPost[]>(() => convex.query(listPublicRecentPostsByHandleQuery, {
      handle: normalizedHandle,
      limit: DEFAULT_RECENT_INSTAGRAM_POST_LIMIT,
    }));
  } catch {
    return [];
  }
}

// Multiple requests for the same profile can arrive while its proof checks
// are still running. Share only that read, never a completed visibility decision.
const venueReadsKey = Symbol.for("eventzeka.public-venue-reads.v1");
type VenueReads = Map<string, Promise<RawPublicVenuePageResponse>>;
const venueReads: VenueReads = (globalThis as typeof globalThis & { [venueReadsKey]?: VenueReads })[venueReadsKey] ??= new Map();

function readVenueProfile(convex: ConvexHttpClient, args: {
  id: string; today: string; historyLimit?: number; upcomingLimit?: number;
}) {
  const key = JSON.stringify([convex.url, args]);
  const existing = venueReads.get(key);
  if (existing) return existing;
  const pending = runPublicEventRead<RawPublicVenuePageResponse>(
    () => convex.query(getPublicVenuePageQuery, args), true,
  ).finally(() => venueReads.delete(key));
  // The shared query budget bounds pending work and rejects excess requests.
  venueReads.set(key, pending);
  return pending;
}

export async function loadPublicVenuePage(
  venueId: string,
  options: {
    historyLimit?: number;
    includeRecentInstagramPosts?: boolean;
    today?: string;
    upcomingLimit?: number;
  } = {},
): Promise<{
  error?: string;
  historyEvents: PublicVenueEvent[];
  recentInstagramPosts: PublicInstagramPost[];
  stats: PublicVenueStats | null;
  upcomingEvents: PublicVenueEvent[];
  venue: PublicVenue | null;
}> {
  const convexUrl = getCalendarConvexUrl();
  if (!convexUrl) {
    return {
      venue: null,
      upcomingEvents: [],
      historyEvents: [],
      recentInstagramPosts: [],
      stats: null,
      error: "Convex is not configured yet.",
    };
  }

  try {
    const convex = new ConvexHttpClient(convexUrl, { fetch: fetchPublicQuery });
    const today = options.today ?? getPublicVenueTodayKey();
    const page = await readVenueProfile(convex, {
      id: venueId,
      historyLimit: options.historyLimit,
      today,
      upcomingLimit: options.upcomingLimit,
    });

    if (!page) {
      return {
        venue: null,
        upcomingEvents: [],
        historyEvents: [],
        recentInstagramPosts: [],
        stats: null,
      };
    }

    const upcomingEvents = page.upcomingEvents
      .map((event) => normalizeVenueEvent(event, page.venue))
      .sort(compareVenueEvents);
    const historyEvents = page.historyEvents.map((event) =>
      normalizeVenueEvent(event, page.venue),
    );

    return {
      venue: page.venue,
      upcomingEvents,
      historyEvents,
      recentInstagramPosts: options.includeRecentInstagramPosts === false
        ? []
        : await loadRecentInstagramPosts(convex, page.venue.instagramHandle),
      stats: page.stats,
    };
  } catch (error) {
    return {
      venue: null,
      upcomingEvents: [],
      historyEvents: [],
      recentInstagramPosts: [],
      stats: null,
      error:
        error instanceof Error
          ? error.message
          : "Failed to load this venue.",
    };
  }
}

export async function loadPublicVenueDirectory(options: {
  limit?: number;
} = {}): Promise<{
  error?: string;
  venues: PublicVenueDirectoryItem[];
}> {
  const convexUrl = getCalendarConvexUrl();
  if (!convexUrl) {
    return { venues: [], error: "Convex is not configured yet." };
  }

  try {
    const convex = new ConvexHttpClient(convexUrl, { fetch: fetchPublicQuery });
    const venues = await runPublicEventRead<PublicVenue[]>(() => convex.query(listPublicVenueDirectoryQuery, {
      limit: options.limit,
    }));
    return { venues };
  } catch (error) {
    return {
      venues: [],
      error:
        error instanceof Error
          ? error.message
          : "Failed to load venues.",
    };
  }
}

// The directory and all of its filters use one public, grouped list. Avoid
// retaining full weekly schedules for up to 2,000 venues between requests.
let directory: { url: string; expiresAt: number; cards: Promise<PublicVenueDirectoryItem[]> } | undefined;

export function loadPublicDirectoryCards(): Promise<PublicVenueDirectoryItem[]> {
  const url = getCalendarConvexUrl();
  if (!url) return Promise.reject(new Error("Convex is not configured yet."));
  if (directory?.url === url && directory.expiresAt > Date.now()) return directory.cards;
  const cards = loadPublicVenueDirectory().then(({ error, venues }) => {
    if (error) throw new Error("Failed to load public venue directory.");
    return groupPublicVenueProfiles(venues).map(venue => ({
      _id: venue._id, name: venue.name, aliases: venue.aliases, category: venue.category,
      location: venue.location, neighborhood: venue.neighborhood,
      latitude: venue.latitude, longitude: venue.longitude, instagramHandle: venue.instagramHandle,
    }));
  });
  directory = { url, expiresAt: Date.now() + 12_000, cards };
  void cards.then(
    () => { if (directory?.cards === cards) directory.expiresAt = Date.now() + 30_000; },
    () => { if (directory?.cards === cards) directory = undefined; },
  );
  return cards;
}
