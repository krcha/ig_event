import { getLocale as getMetadataLocale } from "@/i18n/server";
import { localizedMetadata, SITE_COPY } from "@/lib/i18n/seo";
import type { Metadata } from "next";
import { Suspense } from "react";
import { EventCalendarMap } from "@/components/maps/event-calendar-map";
import { EventMapLoading } from "@/components/maps/event-map-loading";
import {
  attachReviewedEventMapAddresses,
  getEventMapView,
  projectMapEvent,
} from "@/lib/events/event-map";
import {
  addDaysToDateKey,
  dateKeyToLocalNoonDate,
} from "@/lib/events/nightlife-date";
import { loadPublicCalendarEventsWindow } from "@/lib/events/public-events";
import { selectOutingEvents } from "@/lib/events/outing-visibility";
import { resolveEventCity } from "@/lib/events/event-city";
import { loadPublicCalendarOverviewWindow } from "@/lib/events/public-calendar-overview";
import reviewedLocations from "@/data/venue-coordinates-2026-10-15.json";

export const dynamic = "force-dynamic";

type MapSearchParams = {
  date?: string | string[];
  open?: string | string[];
  city?: string | string[];
  session?: string | string[];
};

type EventMapPageProps = {
  searchParams?: Promise<MapSearchParams>;
};

export async function generateMetadata({ searchParams }: EventMapPageProps): Promise<Metadata> {
  const locale = await getMetadataLocale();
  const resolvedSearchParams = await searchParams;
  const hasDateFilter = Boolean(resolvedSearchParams?.date || resolvedSearchParams?.open || resolvedSearchParams?.city || resolvedSearchParams?.session);
  return localizedMetadata({ locale, path: "/map", title: SITE_COPY[locale].mapTitle, description: SITE_COPY[locale].mapDescription, index: !hasDateFilter });
}

export default async function EventMapPage({ searchParams }: EventMapPageProps) {
  const resolvedSearchParams = await searchParams;
  const initialNow = Date.now();
  const requestedOpen = Array.isArray(resolvedSearchParams?.open)
    ? resolvedSearchParams.open[0]
    : resolvedSearchParams?.open;
  const requestedDate = Array.isArray(resolvedSearchParams?.date)
    ? resolvedSearchParams.date[0]
    : resolvedSearchParams?.date;
  const view = getEventMapView(initialNow, requestedDate, requestedOpen);

  return (
    <Suspense fallback={<EventMapLoading />}>
      <EventMapResults {...view} />
    </Suspense>
  );
}

async function EventMapResults(view: ReturnType<typeof getEventMapView>) {
  const { hoursMode, selectedDate, todayDate, eventWindow } = view;
  const selectedWeekday = dateKeyToLocalNoonDate(selectedDate).getDay();
  const fromDate = addDaysToDateKey(selectedDate, -((selectedWeekday + 6) % 7));
  const beforeDate = addDaysToDateKey(fromDate, 7);
  const eventRequest = loadPublicCalendarEventsWindow(eventWindow);
  const daysPromise = loadPublicCalendarOverviewWindow({ beforeDate, fromDate }).then(result => {
    if (result.error) return null;
    const byVenue = new Map(result.venues.map(venue => [venue.value, resolveEventCity({ venueLocation: venue.location })]));
    const counts = new Map<string, Record<string, number>>();
    for (const group of result.groups) {
      const city = byVenue.get(group.venueValue) ?? "unknown";
      const daily = counts.get(group.date) ?? {};
      daily[city] = (daily[city] ?? 0) + group.count;
      counts.set(group.date, daily);
    }
    return Array.from({ length: 7 }, (_, index) => {
      const date = addDaysToDateKey(fromDate, index);
      const countsByCity = counts.get(date) ?? {};
      return { date, countsByCity, eventCount: Object.values(countsByCity).reduce((sum, count) => sum + count, 0) };
    });
  }).catch(() => null);
  const eventResult = await eventRequest;

  if (eventResult.error) {
    throw new Error(`Failed to load event map: ${eventResult.error}`);
  }
  const { events: selectedDayEvents, refreshAt, openNowStates } = selectOutingEvents(eventResult.events, view);
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = addDaysToDateKey(fromDate, index);
    return {
      date,
      eventCount: date === selectedDate ? selectedDayEvents.length : undefined,
    };
  });
  const events = attachReviewedEventMapAddresses(selectedDayEvents, reviewedLocations.venues)
    .map(event => projectMapEvent(event, openNowStates.get(event._id)));

  return (
    <EventCalendarMap
      days={days}
      daysPromise={daysPromise}
      events={events}
      possibleEventIds={selectedDayEvents.filter(event => openNowStates.get(event._id) === "possible").map(event => event._id)}
      hoursMode={hoursMode}
      refreshAt={refreshAt}
      selectedDate={selectedDate}
      todayDate={todayDate}
    />
  );
}
