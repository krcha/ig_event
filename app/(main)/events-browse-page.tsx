
import { PublicText } from "@/components/i18n/public-text";
import { LocalizedLink as Link } from "@/components/i18n/public-text";
import skylineWide from "@/public/images/belgrade-skyline-1200.webp";
import skylineCompact from "@/public/images/belgrade-skyline-720.webp";
import {
  loadPublicCalendarEventsWindow,
  parseNormalizedEventDate,
  type PublicEvent,
} from "@/lib/events/public-events";
import { EventsToolbar } from "@/components/calendar/events-toolbar";
import { normalizeAgendaSortMode, sortAgendaEvents } from "@/lib/events/agenda-sort";
import { CalendarScrollRestoration } from "@/components/calendar/calendar-scroll-restoration";
import { CalendarAgenda } from "@/components/calendar/calendar-agenda";
import { getSelectedCity } from "@/lib/events/selected-city-server";
import { matchesCity, resolveEventCity, type EventCity } from "@/lib/events/event-city";
import { BelgradeGuide, CalendarOverviewProvider, CalendarSelectedDayTotal } from "@/components/calendar/calendar-overview";
import type { CalendarDaySnapshot } from "@/lib/events/calendar-overview-data";
import { projectCalendarAgendaEvents } from "@/lib/events/calendar-agenda-projection";
import type { CalendarEventSummary } from "@/lib/events/calendar-agenda-types";
import { resolveCalendarVenueSelection } from "@/lib/events/calendar-venue-selection";
import { JsonLd } from "@/components/seo/json-ld";
import { MobileWeekCalendar } from "@/components/calendar/mobile-week-calendar";
import { getMobileWeekDateKeys } from "@/lib/events/mobile-week";
import { getLocale } from "@/i18n/server";
import { LOCALE_LANGUAGE_TAGS } from "@/i18n/config";
import { formatPublicDate, publicDayHeading, publicDayLabel } from "@/lib/i18n/display";
import { getHomeFaqItems } from "@/lib/i18n/seo";
import mobileStyles from "@/components/calendar/mobile-events-home.module.css";
import type { EventCategoryKind } from "@/components/events/event-meta";
import { DISCOVERY_CATEGORY_TONES, getEventDiscoveryTaxonomy } from "@/lib/taxonomy/event-discovery";
import { EVENT_PRIMARY_CATEGORIES, normalizeHiddenEventCategories } from "@/lib/taxonomy/event-categories";
import { cn } from "@/lib/utils";
import { addDaysToDateKey, dateKeyToLocalNoonDate, getNightlifeDefaultDateKey } from "@/lib/events/nightlife-date";
import { getLateOutingSchedule, getOpenNowEventState, getOpenNowEventWindow, matchesLateOutingEvent, type OpenNowEventState } from "@/lib/venues/venue-open-now";
import { matchesPublicEventNameArtistOrVenue } from "@/lib/events/public-event-search";
import { buildHomePageStructuredData } from "@/lib/seo/site";
import {
  getPublicEventVenueFilterValue,
  matchesPublicEventVenueFilter,
} from "@/lib/events/public-event-venue-filter";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

type CalendarSearchParams = {
  city?: string | string[];
  month?: string | string[];
  day?: string | string[];
  venue?: string | string[];
  category?: string | string[];
  genre?: string | string[];
  format?: string | string[];
  hide?: string | string[];
  sort?: string | string[];
  q?: string | string[];
  open?: string | string[];
};

type CalendarPageProps = {
  searchParams?: Promise<CalendarSearchParams>;
};

type ConcreteDayCategory = EventCategoryKind;

type DayCategoryCounts = Record<ConcreteDayCategory, number>;


function normalizeHiddenDayCategories(value: string | undefined): ConcreteDayCategory[] {
  return normalizeHiddenEventCategories(value?.split(",") ?? []);
}

function formatHiddenDayCategories(categories: readonly ConcreteDayCategory[]): string | undefined {
  return categories.length > 0 ? categories.join(",") : undefined;
}

function getSingleValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) {
    return value[0];
  }
  return value;
}

function formatMonthParam(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function formatDateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate(),
  ).padStart(2, "0")}`;
}

function parseMonthParam(value: string | undefined, fallback: Date): Date {
  if (!value) {
    return new Date(fallback.getFullYear(), fallback.getMonth(), 1);
  }

  const match = value.match(/^(\d{4})-(\d{2})$/);
  if (!match) {
    return new Date(fallback.getFullYear(), fallback.getMonth(), 1);
  }

  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) {
    return new Date(fallback.getFullYear(), fallback.getMonth(), 1);
  }

  return new Date(year, month - 1, 1);
}

function buildQueryString(params: Record<string, string | undefined>): string {
  const query = new URLSearchParams();

  for (const [key, value] of Object.entries(params)) {
    if (value) {
      query.set(key, value);
    }
  }

  const value = query.toString();
  return value ? `?${value}` : "";
}

function isWeekendDate(date: Date): boolean {
  const day = date.getDay();
  return day === 0 || day === 6;
}


function eventMatchesSearch(event: PublicEvent, query: string | undefined): boolean {
  return matchesPublicEventNameArtistOrVenue(event, query);
}

function getSelectedDay(
  monthStart: Date,
  requestedDay: string | undefined,
  defaultDayKey: string,
): string {
  const monthParam = formatMonthParam(monthStart);
  if (requestedDay?.startsWith(`${monthParam}-`) && parseNormalizedEventDate(requestedDay)) {
    return requestedDay;
  }

  const today = dateKeyToLocalNoonDate(defaultDayKey);
  const todayKey = defaultDayKey;
  if (
    today.getFullYear() === monthStart.getFullYear() &&
    today.getMonth() === monthStart.getMonth()
  ) {
    return todayKey;
  }

  return formatDateKey(monthStart);
}

function eventMatchesFilters(
  event: PublicEvent,
  venue: string | undefined,
  query: string | undefined,
): boolean {
  if (!matchesPublicEventVenueFilter(event, venue)) {
    return false;
  }

  return eventMatchesSearch(event, query);
}

function toCalendarEventSummary(event: PublicEvent): CalendarEventSummary {
  return {
    _id: event._id,
    title: event.title,
    description: event.description,
    date: event.date,
    time: event.time,
    timeStatus: event.timeStatus,
    dayPeriod: event.dayPeriod,
    displayTimeEnd: event.displayTimeEnd,
    displayTimeLabel: event.displayTimeLabel,
    displayTimeSource: event.displayTimeSource,
    displayTimeStart: event.displayTimeStart,
    venue: event.venue,
    venueId: event.venueId,
    venueCategory: event.venueCategory,
    venueHours: event.venueHours,
    venueInstagramFollowerCount: event.venueInstagramFollowerCount,
    venueLatitude: event.venueLatitude,
    venueLongitude: event.venueLongitude,
    venueLocation: event.venueLocation,
    artists: event.artists,
    eventType: event.eventType,
    eventTaxonomy: event.eventTaxonomy,
    ticketPrice: event.ticketPrice,
    attendance: event.attendance,
    attendanceCount: event.attendanceCount,
    attendeeCount: event.attendeeCount,
    attendees: event.attendees,
    attendeesCount: event.attendeesCount,
    going: event.going,
    goingCount: event.goingCount,
    timeEvidenceKind: event.timeEvidenceKind,
  };
}

function getDayCategory(event: CalendarEventSummary): ConcreteDayCategory {
  return DISCOVERY_CATEGORY_TONES[getEventDiscoveryTaxonomy(event).primaryCategory];
}

function createEmptyDayCategoryCounts(): DayCategoryCounts {
  return Object.fromEntries(
    EVENT_PRIMARY_CATEGORIES.map((category) => [category.key, 0]),
  ) as DayCategoryCounts;
}

export default async function CalendarPage({ searchParams }: CalendarPageProps) {
  const locale = await getLocale();
  const resolvedSearchParams = await searchParams;
  const now = Date.now();
  const open = getSingleValue(resolvedSearchParams?.open);
  const openNowActive = open === "now";
  const schedule = getLateOutingSchedule(now);
  const todayKey = getNightlifeDefaultDateKey(new Date(now));
  const today = dateKeyToLocalNoonDate(todayKey);
  const requestedMonth = openNowActive ? todayKey.slice(0, 7) : getSingleValue(resolvedSearchParams?.month);
  const monthStart = parseMonthParam(requestedMonth, today);
  const monthParam = formatMonthParam(monthStart);
  const nextMonthStart = new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 1);
  const monthStartKey = formatDateKey(monthStart);
  const weekDateKeys = getMobileWeekDateKeys(todayKey);
  const selectedDayKey = openNowActive ? todayKey : getSelectedDay(
    monthStart,
    getSingleValue(resolvedSearchParams?.day),
    todayKey,
  );
  const lateDefault = schedule.active && selectedDayKey === todayKey;
  const lateOuting = open === "late" || (lateDefault && !openNowActive && open !== "all");
  const selectedSearchQuery = getSingleValue(resolvedSearchParams?.q)?.trim() || undefined;
  const requestedVenue = getSingleValue(resolvedSearchParams?.venue)?.trim() || undefined;
  const eventWindow = openNowActive ? getOpenNowEventWindow(now) : lateOuting ? {
    fromDate: selectedDayKey,
    beforeDate: addDaysToDateKey(selectedDayKey, 2),
  } : {
    fromDate: selectedDayKey,
    beforeDate: addDaysToDateKey(selectedDayKey, 1),
  };
  const [loaded, venueSelection, city] = await Promise.all([
    loadPublicCalendarEventsWindow({ ...eventWindow, includeEventTaxonomy: true }),
    resolveCalendarVenueSelection(requestedVenue, { fromDate: monthStartKey, beforeDate: formatDateKey(nextMonthStart), q: selectedSearchQuery }),
    getSelectedCity(resolvedSearchParams?.city),
  ]);
  const error = loaded.error ?? venueSelection.error;
  const selectedVenueLabel = venueSelection.value ? (venueSelection.value.startsWith("id:") ? venueSelection.label : undefined)
    ?? loaded.events.find(event => matchesPublicEventVenueFilter(event, venueSelection.value))?.venue
    ?? venueSelection.label
    ?? "Mesto nije dostupno" : undefined;
  const openNowStates = new Map<string, OpenNowEventState>();
  const events = openNowActive ? loaded.events.filter((event) => {
    const state = getOpenNowEventState(event, now);
    openNowStates.set(event._id, state);
    return state === "active";
  }) : loaded.events;
  const hiddenDayCategories = normalizeHiddenDayCategories(getSingleValue(resolvedSearchParams?.hide));
  const hiddenDayCategorySet = new Set(hiddenDayCategories);
  const selectedSortMode = normalizeAgendaSortMode(getSingleValue(resolvedSearchParams?.sort));

  const selectedDayAgendaEvents: CalendarEventSummary[] = [];
  const selectedDayCategoryCounts = createEmptyDayCategoryCounts();
  const selectedDayGroups = new Map<string, CalendarDaySnapshot["groups"][number]>();
  const selectedVenueCities: Record<string, EventCity> = {};
  let selectedDayEventCount = 0;

  for (const event of events) {
    if (lateOuting ? !matchesLateOutingEvent(event, selectedDayKey) : !openNowActive && event.date !== selectedDayKey) {
      continue;
    }
    if (!eventMatchesFilters(event, venueSelection.value, selectedSearchQuery)) {
      continue;
    }

    const summary = toCalendarEventSummary(event);
    const category = getDayCategory(summary);
    const venueValue = getPublicEventVenueFilterValue(summary);
    const eventCity = resolveEventCity(summary);
    selectedVenueCities[venueValue] = eventCity;
    if (matchesCity(eventCity, city)) {
      selectedDayCategoryCounts[category] += 1;
      if (!hiddenDayCategorySet.has(category)) selectedDayEventCount += 1;
    }
    const groupKey = `${category}:${venueValue}`;
    const group = selectedDayGroups.get(groupKey);
    if (group) {
      group.count += 1;
      group.legacyVenueMatchCount += 1;
    } else {
      selectedDayGroups.set(groupKey, { date: selectedDayKey, category, venueValue, count: 1, legacyVenueMatchCount: 1 });
    }
    selectedDayAgendaEvents.push(summary);
  }

  const sortedDayAgendaEvents = sortAgendaEvents(selectedDayAgendaEvents, selectedSortMode);

  const selectedDate = parseNormalizedEventDate(selectedDayKey) ?? monthStart;
  const hiddenCategoriesParam = formatHiddenDayCategories(hiddenDayCategories);
  const hiddenSort = selectedSortMode === "time" ? undefined : selectedSortMode;

  const baseFilters = {
    q: selectedSearchQuery,
    venue: venueSelection.value,
    hide: hiddenCategoriesParam,
    category: getSingleValue(resolvedSearchParams?.category),
    genre: getSingleValue(resolvedSearchParams?.genre),
    format: getSingleValue(resolvedSearchParams?.format),
    sort: hiddenSort,
    open: openNowActive || open === "late" || open === "all" ? open : undefined,
  };
  // Automatic hours apply only to tonight. Don't carry them to a future date.
  const dateNavigationFilters = { ...baseFilters, open: open === "late" ? "late" : undefined };
  const lateOutingHref = lateOuting || (lateDefault && open === "all") ? `/${buildQueryString({
    ...baseFilters, month: monthParam, day: selectedDayKey, open: lateOuting && lateDefault ? "all" : undefined,
  })}` : undefined;
  const openNowHref = `/${buildQueryString({
    ...baseFilters,
    month: openNowActive ? monthParam : todayKey.slice(0, 7),
    day: openNowActive ? selectedDayKey : todayKey,
    open: openNowActive ? undefined : "now",
  })}`;
  const emptyCategoryCounts = createEmptyDayCategoryCounts();
  const mobileWeekDays = weekDateKeys.map((dayKey) => ({
    dayKey,
    href: `/${buildQueryString({ ...dateNavigationFilters, month: dayKey.slice(0, 7), day: dayKey })}`,
    label: publicDayLabel(locale, dayKey, todayKey),
    eventCount: !openNowActive && dayKey === selectedDayKey ? selectedDayEventCount : 0,
    categoryCounts: !openNowActive && dayKey === selectedDayKey ? selectedDayCategoryCounts : emptyCategoryCounts,
    isWeekend: isWeekendDate(dateKeyToLocalNoonDate(dayKey)),
  }));
  const hasActiveFilters = Boolean(selectedSearchQuery || venueSelection.value || hiddenSort || openNowActive || lateOuting);
  const dateLabel = formatPublicDate(locale, selectedDate, { weekday: "long", day: "numeric", month: "long" });

  return (
    <CalendarOverviewProvider
      options={{ month: monthParam, weekStart: todayKey, q: selectedSearchQuery, venue: venueSelection.value }}
      openNow={openNowActive}
      selectedVenueCities={selectedVenueCities}
      selectedDay={{ date: selectedDayKey, groups: [...selectedDayGroups.values()] }}
    >
    <main className={cn("app-page", mobileStyles.home)} data-mobile-week-home="true">
      <JsonLd data={buildHomePageStructuredData(selectedDayAgendaEvents.filter(event => matchesCity(selectedVenueCities[getPublicEventVenueFilterValue(event)], city)), locale, city)} />
      <CalendarScrollRestoration />
      <section className={mobileStyles.intro} aria-labelledby="events-heading">
        <picture>
          <source media="(max-width: 767px)" srcSet={skylineCompact.src} />
          <img alt="" className={mobileStyles.panorama} decoding="async" fetchPriority="low"
            height={skylineWide.height} src={skylineWide.src} width={skylineWide.width} />
        </picture>
        <div><h1 className={mobileStyles.heading} id="events-heading" lang={LOCALE_LANGUAGE_TAGS[locale]}>{publicDayHeading(locale, selectedDayKey, todayKey)}</h1>
          <p className={mobileStyles.total}><CalendarSelectedDayTotal /></p>
        </div>
        <p className={mobileStyles.selectedDate}>{dateLabel.charAt(0).toUpperCase() + dateLabel.slice(1)}</p>
      </section>
      <MobileWeekCalendar days={mobileWeekDays} selectedDayKey={selectedDayKey} todayKey={todayKey} />
      <EventsToolbar selectedVenueLabel={selectedVenueLabel} query={selectedSearchQuery} sortMode={selectedSortMode}
        openNowActive={openNowActive} openNowHref={openNowHref} now={now} lateOuting={lateOuting} lateOutingHref={lateOutingHref}
        refreshAt={openNowActive ? null : schedule.refreshAt} />
      {venueSelection.value ? <p className="mb-2 text-xs text-muted-foreground"><PublicText text={"Izabrano mesto: "} />{selectedVenueLabel} · <Link href={`/${buildQueryString({ ...baseFilters, month: monthParam, day: selectedDayKey, venue: undefined })}`} prefetch={false} scroll={false} data-calendar-client-navigation="true" className="text-primary underline underline-offset-4"><PublicText text={"Poništi"} /></Link></p> : null}
      {error ? <p className="py-4 text-sm text-destructive" role="alert"><PublicText text={error} /></p> : <CalendarAgenda
        key={JSON.stringify([selectedDayKey, venueSelection.value, selectedSearchQuery, hiddenCategoriesParam, selectedSortMode, openNowActive, lateOuting])}
        events={projectCalendarAgendaEvents(sortedDayAgendaEvents, new Map(sortedDayAgendaEvents.map((event, index) => [event._id, index])), openNowStates, lateOuting ? selectedDayKey : undefined)}
        lateOuting={lateOuting}
        openNowActive={openNowActive} selectedDay={selectedDayKey} sortMode={selectedSortMode} hasActiveFilters={hasActiveFilters}
        clearFiltersHref={`/${buildQueryString({ month: monthParam, day: selectedDayKey, open: lateDefault ? "all" : undefined })}`} />}

      <BelgradeGuide><section
        aria-labelledby="belgrade-events-guide"
        className={mobileStyles.guide}
      >
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.1fr)_minmax(18rem,0.9fr)]">
          <div>
            <h2 id="belgrade-events-guide" className="mt-2 text-2xl font-semibold tracking-tight text-foreground"><PublicText text={"What's on in Belgrade?"} /></h2>
            <p className="mt-3 text-sm leading-6 text-muted-foreground"><PublicText text={"Use Event Zeka to plan a night out or a culture-filled day. Check the selected date, open an event for announced times and ticket details, then confirm the latest information with the linked venue or original Instagram post."} /></p>
            <p className="mt-3 text-sm leading-6 text-muted-foreground">
              <strong className="text-foreground"><PublicText text={"Događaji u Beogradu:"} /></strong><PublicText text={" izaberite datum, pretražite izvođača ili mesto i proverite detalje događaja pre polaska."} /></p>
            <div className="mt-4 flex flex-wrap gap-2">
              <Link className="button-secondary min-h-10 px-4 py-0" href="/discover"><PublicText text={"Discover tonight"} /></Link>
              <Link className="button-secondary min-h-10 px-4 py-0" href="/map"><PublicText text={"Explore venues"} /></Link>
            </div>
          </div>

          <div className="space-y-2">
            <h2 className="text-lg font-semibold text-foreground"><PublicText text={"Belgrade events FAQ"} /></h2>
            {getHomeFaqItems(locale).map((item) => (
              <details className="rounded-[0.95rem] border border-border/75 bg-white/[0.025] px-3.5 py-3" key={item.question}>
                <summary className="cursor-pointer text-sm font-semibold text-foreground">
                  {item.question}
                </summary>
                <p className="mt-2 text-sm leading-6 text-muted-foreground">{item.answer}</p>
              </details>
            ))}
          </div>
        </div>
      </section></BelgradeGuide>
    </main>
    </CalendarOverviewProvider>
  );
}
