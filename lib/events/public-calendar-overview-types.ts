import { addressCity, cityLabel, resolveEventCity } from "./venue-city";
import type { EventPrimaryCategory } from "../taxonomy/event-categories";
import { DISCOVERY_CATEGORY_TONES, getEventDiscoveryTaxonomy, type EventDiscoveryTaxonomy } from "../taxonomy/event-discovery";
import {
  matchesPublicEventNameArtistOrVenue,
  type PublicEventSearchFields,
} from "./public-event-search";
import {
  getPublicEventVenueFilterValue,
  matchesPublicEventVenueFilter,
} from "./public-event-venue-filter";

export type PublicCalendarOverviewGroup = {
  date: string;
  category: EventPrimaryCategory;
  venueValue: string;
  count: number;
  legacyVenueMatchCount: number;
};

export type PublicCalendarOverviewVenue = {
  value: string;
  label: string;
  names: string[];
  location?: string;
};

export type PublicCalendarOverviewPage = {
  page: PublicCalendarOverviewGroup[];
  venues: PublicCalendarOverviewVenue[];
  continueCursor: string;
  isDone: boolean;
  rawPageCount: number;
  scanLimitReached: boolean;
};

export type PublicCalendarOverviewEvent = PublicEventSearchFields & {
  date: string;
  description?: string;
  eventType: string;
  eventTaxonomy?: EventDiscoveryTaxonomy;
  venueId?: string;
  venueLocation?: string;
  venueLatitude?: number;
  venueLongitude?: number;
};

export type PublicCalendarOverviewRow<VenueId extends string = string> = PublicEventSearchFields & {
  date: string;
  category: EventPrimaryCategory;
  venueId?: VenueId;
  venueLocation?: string;
};

export function toPublicCalendarOverviewRow<VenueId extends string>(event: PublicCalendarOverviewEvent & { venueId?: VenueId }): PublicCalendarOverviewRow<VenueId> {
  // Keep the same GPS fallback as event cards when compacting away the coordinates.
  const city = addressCity(event.venueLocation) ? "" : cityLabel(resolveEventCity(event), "sr");
  const location = [event.venueLocation, city].filter(Boolean).join(", ");
  return {
    date: event.date, category: DISCOVERY_CATEGORY_TONES[getEventDiscoveryTaxonomy(event).primaryCategory],
    title: event.title, artists: event.artists, venue: event.venue,
    ...(event.venueId ? { venueId: event.venueId } : {}),
    ...(location ? { venueLocation: location } : {}),
    ...(event.venueAliases?.length ? { venueAliases: event.venueAliases } : {}),
    ...(event.performerSearchNames?.length ? { performerSearchNames: event.performerSearchNames } : {}),
  };
}

export function buildPublicCalendarOverviewPage(
  events: readonly (PublicCalendarOverviewEvent | PublicCalendarOverviewRow)[],
  filters: { q?: string; venue?: string } = {},
): Pick<PublicCalendarOverviewPage, "page" | "venues"> {
  const buckets = new Map<string, PublicCalendarOverviewGroup>();
  const venues = new Map<string, PublicCalendarOverviewVenue>();

  for (const event of events) {
    const venueValue = getPublicEventVenueFilterValue(event);
    const existingVenue = venues.get(venueValue);
    const names = [event.venue, ...(event.venueAliases ?? [])];
    if (existingVenue) {
      existingVenue.names = [...new Set([...existingVenue.names, ...names])];
      if (event.venueLocation) existingVenue.location = event.venueLocation;
    } else {
      venues.set(venueValue, {
        value: venueValue,
        label: event.venue,
        names: [...new Set(names)],
        ...(event.venueLocation ? { location: event.venueLocation } : {}),
      });
    }

    if (!matchesPublicEventNameArtistOrVenue(event, filters.q)) continue;
    const category = "category" in event ? event.category : DISCOVERY_CATEGORY_TONES[getEventDiscoveryTaxonomy(event).primaryCategory];
    const key = JSON.stringify([event.date, category, venueValue]);
    const bucket = buckets.get(key) ?? {
      date: event.date,
      category,
      venueValue,
      count: 0,
      legacyVenueMatchCount: 0,
    };
    bucket.count += 1;
    if (matchesPublicEventVenueFilter(event, filters.venue)) bucket.legacyVenueMatchCount += 1;
    buckets.set(key, bucket);
  }

  return {
    page: [...buckets.values()].sort((left, right) =>
      left.date.localeCompare(right.date) ||
      left.venueValue.localeCompare(right.venueValue) ||
      left.category.localeCompare(right.category),
    ),
    venues: [...venues.values()].sort((left, right) =>
      left.label.localeCompare(right.label) || left.value.localeCompare(right.value),
    ),
  };
}
