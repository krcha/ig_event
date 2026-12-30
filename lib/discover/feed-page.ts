import "server-only";

import { createHash } from "node:crypto";
import type { DiscoverFeedEvent } from "@/components/discover/discover-feed";
import { enrichDiscoverEventsWithApifyPosts } from "@/lib/discover/apify-posts";
import { getDiscoverDisplayImageUrl } from "@/lib/discover/discover-image-source";
import { loadPublicCalendarEventsWindow, type PublicEvent } from "@/lib/events/public-events";
import { addDaysToDateKey } from "@/lib/events/nightlife-date";
import { selectOutingEvents, type getOutingView } from "@/lib/events/outing-visibility";
import { distinctListings } from "@/lib/discover/distinct-listings";
import { projectMobileDiscoverEvent, type MobileDiscoverEvent } from "@/lib/discover/mobile-event";
import { getEventPrimaryCategory } from "@/lib/taxonomy/event-categories";
import { matchesCity, resolveEventCity, type CityFilter } from "@/lib/events/event-city";
import { getEventSessionLabel } from "@/lib/events/event-session";
import { resolveEventTimePresentation } from "@/lib/events/event-time-presentation";

export const DISCOVER_PAGE_SIZE = 12;
type DiscoverView = ReturnType<typeof getOutingView>;

function mapPublicEvent(event: PublicEvent): DiscoverFeedEvent {
  const imageUrl = getDiscoverDisplayImageUrl(event, null);
  const { keys, popularity, outingDate } = projectMobileDiscoverEvent(event);
  return {
    _id: event._id, keys, ...(outingDate ? { outingDate } : {}), ...(popularity ? { popularity } : {}),
    updatedAt: event.updatedAt,
    artists: event.artists,
    date: event.date,
    ...(event.description ? { description: event.description } : {}),
    ...(event.displayTimeLabel ? { displayTimeLabel: event.displayTimeLabel } : {}),
    ...(event.timeStatus ? { timeStatus: event.timeStatus } : {}),
    eventType: event.eventType,
    ...(imageUrl ? { imageUrl } : {}),
    ...(event.imageStorageId ? { imageStorageId: event.imageStorageId } : {}),
    ...(event.instagramHandle ? { instagramHandle: event.instagramHandle } : {}),
    ...(event.instagramPostId ? { instagramPostId: event.instagramPostId } : {}),
    ...(event.instagramPostUrl ? { instagramPostUrl: event.instagramPostUrl } : {}),
    ...(event.sourceCaption ? { sourceCaption: event.sourceCaption } : {}),
    ...(event.sourcePostedAt ? { sourcePostedAt: event.sourcePostedAt } : {}),
    ...(event.ticketPrice ? { ticketPrice: event.ticketPrice } : {}),
    ...(event.time ? { time: event.time } : {}),
    title: event.title,
    venue: event.venue,
    ...(event.venueLatitude !== undefined ? { venueLatitude: event.venueLatitude } : {}),
    ...(event.venueLongitude !== undefined ? { venueLongitude: event.venueLongitude } : {}),
    ...(event.venueId ? { venueId: event.venueId } : {}),
    ...(event.venueHours ? { venueHours: event.venueHours } : {}),
  };
}

function mapDistanceEvent(event: PublicEvent, inferEnd: boolean): DiscoverFeedEvent {
  const projected = mapPublicEvent(event);
  delete projected.description;
  delete projected.sourceCaption;
  delete projected.venueHours;
  const sessionLabel = getEventSessionLabel(event);
  return {
    ...projected,
    primaryCategory: getEventPrimaryCategory(event),
    displayTimeLabel: resolveEventTimePresentation(event, { inferEnd }).label,
    ...(sessionLabel ? { sessionLabel } : {}),
    captionDeferred: true,
  };
}

async function loadDiscoverDayEvents(date: string, city: CityFilter, view?: DiscoverView) {
  const result = await loadPublicCalendarEventsWindow(view?.eventWindow ?? {
    beforeDate: addDaysToDateKey(date, 1),
    fromDate: date,
  });
  const cityEvents = result.events.filter(event => matchesCity(resolveEventCity(event), city));
  const selected = view && selectOutingEvents(cityEvents, view);
  const events = distinctListings(selected?.events ?? cityEvents.filter(event => event.date === date));
  const possibleEventIds = selected
    ? events.filter(event => selected.openNowStates.get(event._id) === "possible").map(event => event._id)
    : [];
  return {
    ...(result.error ? { error: result.error } : {}),
    events,
    possibleEventIds,
    refreshAt: selected?.refreshAt ?? null,
    revision: getDayRevision(events, city, view, possibleEventIds),
  };
}

async function enrichBatch(events: PublicEvent[]): Promise<DiscoverFeedEvent[]> {
  return enrichDiscoverEventsWithApifyPosts(events.map(mapPublicEvent));
}

function getDayRevision(events: PublicEvent[], city: CityFilter, view: DiscoverView | undefined, possibleEventIds: string[]): string {
  const hash = createHash("sha256").update(city);
  // A later batch reuses the first page's uncertainty labels. A changed
  // schedule can invalidate those labels without updating an event record.
  if (view) hash.update(JSON.stringify([view.selectedDate, view.hoursMode, possibleEventIds]));
  for (const event of events) {
    hash.update(JSON.stringify([event._id, event.updatedAt]));
    hash.update("\n");
  }
  return hash.digest("hex");
}

export async function loadDiscoverEventsPage(
  date: string, requestedPage: number, city: CityFilter = "belgrade", view?: DiscoverView,
): Promise<{
  currentPage: number;
  error?: string;
  desktop: Promise<{ events: DiscoverFeedEvent[]; distanceEvents: DiscoverFeedEvent[] }>;
  mobileEvents: MobileDiscoverEvent[];
  firstEventNumber: number;
  lastEventNumber: number;
  possibleEventIds: string[];
  refreshAt: number | null;
  revision: string;
  totalEvents: number;
  totalPages: number;
}> {
  const result = await loadDiscoverDayEvents(date, city, view);
  const totalEvents = result.events.length;
  const totalPages = Math.max(1, Math.ceil(totalEvents / DISCOVER_PAGE_SIZE));
  const currentPage = Math.min(requestedPage, totalPages);
  const startIndex = (currentPage - 1) * DISCOVER_PAGE_SIZE;
  const pageEvents = result.events.slice(startIndex, startIndex + DISCOVER_PAGE_SIZE);
  const inferEnd = !view?.openNowActive;

  return {
    currentPage,
    ...(result.error ? { error: result.error } : {}),
    desktop: enrichBatch(pageEvents).then(events => ({
      events,
      distanceEvents: result.events.map(event => mapDistanceEvent(event, inferEnd)),
    })),
    mobileEvents: result.events.map(event => projectMobileDiscoverEvent(event, { inferEnd })),
    firstEventNumber: pageEvents.length > 0 ? startIndex + 1 : 0,
    lastEventNumber: startIndex + pageEvents.length,
    possibleEventIds: result.possibleEventIds,
    refreshAt: result.refreshAt,
    revision: result.revision,
    totalEvents,
    totalPages,
  };
}

export async function loadDiscoverEventsAfter(
  date: string, afterEventId: string, revision: string, city: CityFilter = "belgrade", view?: DiscoverView,
): Promise<{
  cursorMissing: boolean;
  feedChanged: boolean;
  error?: string;
  events: DiscoverFeedEvent[];
  hasMore: boolean;
  nextCursor: string | null;
  totalEvents: number;
}> {
  const result = await loadDiscoverDayEvents(date, city, view);
  if (result.error) {
    return {
      cursorMissing: false,
      feedChanged: false,
      error: result.error,
      events: [],
      hasMore: false,
      nextCursor: null,
      totalEvents: 0,
    };
  }

  if (result.revision !== revision) {
    return {
      cursorMissing: false,
      feedChanged: true,
      events: [],
      hasMore: false,
      nextCursor: null,
      totalEvents: result.events.length,
    };
  }

  const cursorIndex = result.events.findIndex((event) => event._id === afterEventId);
  if (cursorIndex < 0) {
    return {
      cursorMissing: true,
      feedChanged: false,
      events: [],
      hasMore: false,
      nextCursor: null,
      totalEvents: result.events.length,
    };
  }

  const startIndex = cursorIndex + 1;
  const pageEvents = result.events.slice(startIndex, startIndex + DISCOVER_PAGE_SIZE);
  return {
    cursorMissing: false,
    feedChanged: false,
    events: await enrichBatch(pageEvents),
    hasMore: startIndex + pageEvents.length < result.events.length,
    nextCursor: pageEvents.at(-1)?._id ?? null,
    totalEvents: result.events.length,
  };
}
