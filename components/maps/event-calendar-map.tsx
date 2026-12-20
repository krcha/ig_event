"use client";
import { PublicText, LocalizedElement } from "@/components/i18n/public-text";
import { useLocale } from "@/i18n/client";
import { useSearchParams } from "next/navigation";
import { CalendarSessionFilter } from "@/components/calendar/calendar-session-filter";
import { useSelectedCity } from "@/components/providers/city-provider";
import { cityLabel, matchesCity, matchesSession, resolveEventCity, sessionSelection, type CityFilter } from "@/lib/events/event-city";
import { formatPublicDate, formatEventCount } from "@/lib/i18n/display";
import { publicText } from "@/lib/i18n/public-messages";


import { LocalizedLink as Link } from "@/components/i18n/public-text";
import { Suspense, use, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ArrowRight, CalendarDays, ChevronLeft, ChevronRight, Clock3, MapPin, Navigation, Warehouse } from "lucide-react";
import { EventLocationMap } from "@/components/maps/event-location-map";
import { EventSessionLabel } from "@/components/events/event-session-label";
import { EventMetaRow } from "@/components/events/event-meta";
import { LateOutingFilter, OpenNowFilter } from "@/components/calendar/open-now-filter";
import { OpenNowStatus } from "@/components/events/open-now-status";
import { getOpenNowEventState, type OpenNowEventState } from "@/lib/venues/venue-open-now";
import { getEventSessionLabel } from "@/lib/events/event-session";
import { buildEventMapData, buildEventMapHref, filterEventMapEvents, MAP_MAX_DATE, MAP_MIN_DATE, type MapHoursMode } from "@/lib/events/event-map";
import { resolveEventTimePresentation } from "@/lib/events/event-time-presentation";
import { addDaysToDateKey } from "@/lib/events/nightlife-date";
import type { PublicEvent } from "@/lib/events/public-events";
import { cn } from "@/lib/utils";
import "./event-calendar-map.css";

type MapDay = { date: string; eventCount?: number; countsByCity?: Record<string, number> };
type EventCalendarMapProps = {
  selectedDate: string;
  todayDate: string;
  days: readonly MapDay[];
  daysPromise?: Promise<readonly MapDay[] | null>;
  events: PublicEvent[];
  initialNow: number;
  hoursMode: MapHoursMode;
  refreshAt: number | null;
};

const MAP_KEYBOARD_DATE_KEY = "eventzeka-map-keyboard-date";

function DayCount({ date, daysPromise, initialCount, city }: { date: string; city: CityFilter; daysPromise?: EventCalendarMapProps["daysPromise"]; initialCount?: number }) {
  const locale = useLocale();
  const loaded = daysPromise ? use(daysPromise) : undefined;
  const row = loaded?.find(day => day.date === date);
  const count = row && city !== "all" ? row.countsByCity?.[city] ?? 0 : row?.eventCount ?? initialCount;
  return typeof count === "number" ? (
    <><span className="sm:hidden">{count}</span><span className="hidden sm:inline">{formatEventCount(locale, count)}</span></>
  ) : <span aria-label={publicText(locale, "Event count unavailable")}>—</span>;
}

function LoadingDayCount() {
  return <><span aria-hidden="true">…</span><span className="sr-only"><PublicText text="Loading event counts..." /></span></>;
}

function preserveDayFocus(event: KeyboardEvent<HTMLAnchorElement>, date: string) {
  if (event.key === "Enter" && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
    try {
      window.sessionStorage.setItem(MAP_KEYBOARD_DATE_KEY, date);
    } catch {
    }
  }
}

function MapEventRow({ event, openNowState }: { event: PublicEvent; openNowState?: OpenNowEventState }) {
  const time = resolveEventTimePresentation(event);
  return (
    <Link aria-label={`${event.title} at ${event.venue}, ${getEventSessionLabel(event) || time.label}`} className="group flex items-start gap-3 rounded-xl px-3 py-3 hover:bg-white/[0.045] focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary" data-event-map-event-id={event._id} href={`/events/${event._id}`} prefetch={false}>
      <Clock3 aria-hidden="true" className="mt-0.5 h-4 w-4 flex-none text-primary" />
      <div className="min-w-0 flex-1">
        <p className={cn("text-xs text-muted-foreground", time.kind === "unknown" ? "font-normal" : "font-medium")}><PublicText text={time.label} /></p>
        <h3 className="mt-1 text-sm font-semibold leading-5 text-foreground group-hover:text-primary">{event.title}</h3>
        <EventSessionLabel event={event} />
        <EventMetaRow className="mt-1" event={event} />
        <OpenNowStatus eventId={event._id} state={openNowState} />
      </div>
      <ArrowRight aria-hidden="true" className="mt-1 h-4 w-4 flex-none text-muted-foreground group-hover:text-primary" />
    </Link>
  );
}

export function EventCalendarMap({ initialNow, hoursMode, refreshAt, selectedDate, todayDate, days, daysPromise, events }: EventCalendarMapProps) {
  const openNowActive = hoursMode === "now";
  const locale = useLocale();
  const formatDate = (date: string, options: Intl.DateTimeFormatOptions) => formatPublicDate(locale, date, options);
  const [now, setNow] = useState(initialNow);
  useEffect(() => {
    if (!openNowActive) return;
    let timeout: ReturnType<typeof setTimeout>;
    const update = () => {
      const currentNow = Date.now();
      setNow(currentNow);
      timeout = setTimeout(update, 60_000 - currentNow % 60_000 + 25);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        clearTimeout(timeout);
        update();
      }
    };
    update();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      clearTimeout(timeout);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [initialNow, openNowActive]);
  const filterNow = openNowActive ? now : initialNow;
  const params = useSearchParams();
  const city = useSelectedCity();
  const session = sessionSelection(params.get("session"), selectedDate);
  const mapHref = (date: string) => buildEventMapHref(date, { city });
  const eligibleEventIds = useMemo(() => openNowActive ? JSON.stringify(
    filterEventMapEvents(events, { selectedDate, openNow: true, now: filterNow }).map((event) => event._id),
  ) : null, [events, filterNow, openNowActive, selectedDate]);
  const visibleEvents = useMemo(() => {
    const ids = eligibleEventIds === null ? null : new Set<string>(JSON.parse(eligibleEventIds));
    return events.filter(event => (!ids || ids.has(event._id)) && matchesSession(event, session) && matchesCity(resolveEventCity(event), city));
  }, [eligibleEventIds, events, city, session]);
  const { locations, unmappedEvents } = useMemo(() => buildEventMapData(visibleEvents), [visibleEvents]);
  const openNowStates = useMemo(() => openNowActive
    ? new Map(visibleEvents.map((event) => [event._id, getOpenNowEventState(event, filterNow)]))
    : new Map<string, OpenNowEventState>(), [filterNow, openNowActive, visibleEvents]);
  const openNowHref = buildEventMapHref(undefined, { openNow: !openNowActive, city });
  const lateOutingHref = hoursMode === "late" || hoursMode === "all"
    ? buildEventMapHref(params.has("date") ? selectedDate : undefined, { showAll: hoursMode === "late", city, session })
    : undefined;
  const [selection, setSelection] = useState<{ date: string; city: CityFilter; id: string } | null>(null);
  const selectedLocationId = selection?.date === selectedDate && selection.city === city ? selection.id : null;
  const locationCards = useRef(new Map<string, HTMLElement>());
  const selectedDayRef = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    try {
      if (window.sessionStorage.getItem(MAP_KEYBOARD_DATE_KEY) === selectedDate) {
        window.sessionStorage.removeItem(MAP_KEYBOARD_DATE_KEY);
        selectedDayRef.current?.focus({ preventScroll: true });
      }
    } catch {
    }
  }, [selectedDate]);
  const selectFromMap = useCallback((id: string) => {
    setSelection({ date: selectedDate, city, id });
    locationCards.current.get(id)?.scrollIntoView({
      block: "nearest",
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
  }, [selectedDate, city]);
  const fullDateLabel = formatDate(selectedDate, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const mappedEventCount = visibleEvents.length - unmappedEvents.length;

  return (
    <main className="app-page event-calendar-page gap-4" data-event-map-open-now-active={openNowActive ? "true" : "false"} data-event-map-hours={hoursMode}>
      <h1 className="sr-only lg:hidden"><PublicText text={"Event map"} /></h1>
      <section className="hero-panel hidden px-4 py-5 sm:px-6 sm:py-6 lg:block">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <p className="section-kicker flex items-center gap-2"><MapPin aria-hidden="true" className="h-3.5 w-3.5 text-primary" />{cityLabel(city, locale) || <PublicText text={"Event map"} />}</p>
            <h1 className="mt-2 text-3xl font-semibold tracking-tight sm:text-4xl"><PublicText text={"Find your next stop."} /></h1>
            <p className="mt-2 max-w-xl text-sm leading-6 text-muted-foreground"><PublicText text={"Pick a day. See what's happening and where to go."} /></p>
          </div>
          <Link className="button-secondary min-h-10 gap-2 px-4 py-0 text-sm" href="/venues/directory" prefetch={false}>
            <Warehouse aria-hidden="true" className="h-4 w-4" /><PublicText text={"Venue directory"} /><ArrowRight aria-hidden="true" className="h-4 w-4" />
          </Link>
        </div>
      </section>

      <LocalizedElement as="section" aria-label="Choose an event date" className="glass-panel hidden min-w-0 p-3 sm:p-4 lg:block">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Link aria-label="Previous week" className="button-secondary min-h-10 w-10 p-0" href={mapHref(addDaysToDateKey(selectedDate, -7))} onKeyDown={(event) => preserveDayFocus(event, addDaysToDateKey(selectedDate, -7))} prefetch={false} scroll={false}>
              <ChevronLeft aria-hidden="true" className="h-4 w-4" />
            </Link>
            <p className="min-w-24 text-sm font-semibold sm:min-w-32">{formatDate(selectedDate, { month: "long", year: "numeric" })}</p>
            <Link aria-label="Next week" className="button-secondary min-h-10 w-10 p-0" href={mapHref(addDaysToDateKey(selectedDate, 7))} onKeyDown={(event) => preserveDayFocus(event, addDaysToDateKey(selectedDate, 7))} prefetch={false} scroll={false}>
              <ChevronRight aria-hidden="true" className="h-4 w-4" />
            </Link>
          </div>
          <div className="flex items-center gap-2">
            <Link className={cn("button-secondary min-h-10 px-3 py-0 text-xs", selectedDate === todayDate && "border-primary/40 text-primary")} href={mapHref(todayDate)} onKeyDown={(event) => preserveDayFocus(event, todayDate)} prefetch={false} scroll={false}><PublicText text={"Today"} /></Link>
            <LocalizedElement as="form" action="/map" className="flex items-center gap-2">
              {city !== "belgrade" ? <input type="hidden" name="city" value={city} /> : null}
              <label className="sr-only" htmlFor="event-map-date"><PublicText text={"Choose date"} /></label>
              <input className="min-h-10 min-w-0 max-w-36 rounded-xl border border-border bg-background/80 px-2 text-xs text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary sm:max-w-40" defaultValue={selectedDate} id="event-map-date" key={selectedDate} max={MAP_MAX_DATE} min={MAP_MIN_DATE} name="date" type="date" required />
              <LocalizedElement as="button" aria-label="Go to selected date" className="button-secondary min-h-10 w-10 p-0" type="submit"><ArrowRight aria-hidden="true" className="h-4 w-4" /></LocalizedElement>
            </LocalizedElement>
          </div>
        </div>
        <LocalizedElement as="nav" aria-label="Event days" className="grid grid-cols-7 gap-1.5 sm:gap-2">
          {days.map((day) => {
            const selected = day.date === selectedDate;
            const eventCount = selected ? visibleEvents.length : day.eventCount;
            return (
              <Link aria-current={selected ? "date" : undefined} aria-describedby={`event-map-count-${day.date}`} aria-label={`${formatDate(day.date, { weekday: "long", day: "numeric", month: "long" })}${selected && openNowActive ? ` ${publicText(locale, "Open now")}` : ""}${openNowActive ? `; ${publicText(locale, "Show all events for this day")}` : ""}`} className={cn("flex min-w-0 flex-col items-center rounded-xl border px-1 py-3 text-center focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary", selected ? "border-primary bg-primary text-primary-foreground" : "border-border bg-white/[0.02] hover:border-primary/40 hover:bg-white/[0.05]")} href={mapHref(day.date)} key={day.date} onKeyDown={(event) => preserveDayFocus(event, day.date)} prefetch={false} ref={selected ? selectedDayRef : undefined} scroll={false}>
                <span className={cn("text-[10px] font-semibold uppercase tracking-wider sm:text-xs", !selected && "text-muted-foreground")}>{formatDate(day.date, { weekday: "short" })}</span>
                <span className="mt-1 text-xl font-semibold leading-7 sm:text-2xl">{formatDate(day.date, { day: "numeric" })}</span>
                <span id={`event-map-count-${day.date}`} className={cn("mt-1 text-[10px] sm:text-xs", !selected && "text-muted-foreground")}>
                  <Suspense fallback={<LoadingDayCount />}><DayCount city={city} date={day.date} initialCount={eventCount} daysPromise={selected ? undefined : daysPromise} /></Suspense>
                </span>
              </Link>
            );
          })}
        </LocalizedElement>
      </LocalizedElement>

      <div className="hidden flex-wrap items-center justify-between gap-2 px-1 lg:flex">
        <h2 className="text-base font-semibold sm:text-lg">{formatDate(selectedDate, { weekday: "long", day: "numeric", month: "long" })}</h2>
        <p aria-live="polite" className="text-xs text-muted-foreground sm:text-sm">{formatEventCount(locale, visibleEvents.length)} <span aria-hidden="true">·</span> {mappedEventCount}<PublicText text={" mapped"} /></p>
      </div>

      <div className="event-calendar-layout grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_360px] xl:grid-cols-[minmax(0,1fr)_400px]">
        <div className="relative h-full min-h-0 lg:h-auto">
          <EventLocationMap
            controls={<OpenNowFilter active={openNowActive} appearance="map" href={openNowHref} initialNow={initialNow} />}
            filters={<>
              <LateOutingFilter active={hoursMode === "late"} appearance="map" href={lateOutingHref} refreshAt={refreshAt} />
              {selectedDate.endsWith("-12-31") ? <CalendarSessionFilter compact session={session} /> : null}
            </>}
            city={city}
            fitSelection={city !== "belgrade"}
            locations={locations}
            onSelectLocation={selectFromMap}
            possibleEventIds={[...openNowStates].flatMap(([id, state]) => state === "possible" ? [id] : [])}
            selectedLocationId={selectedLocationId}
          />
          <LocalizedElement as="section" aria-label="Choose a map date" className="absolute inset-x-3 top-3 z-[600] hidden items-center gap-2 rounded-2xl border border-border bg-card/95 p-2 shadow-lg md:flex lg:hidden">
            <LocalizedElement as="a" aria-label="Previous day" className="button-secondary min-h-10 w-10 flex-none p-0" href={mapHref(addDaysToDateKey(selectedDate, -1))}>
              <ChevronLeft aria-hidden="true" className="h-4 w-4" />
            </LocalizedElement>
            <LocalizedElement as="form" action="/map" className="flex min-w-0 flex-1 items-center gap-2">
              {city !== "belgrade" ? <input type="hidden" name="city" value={city} /> : null}
              <label className="sr-only" htmlFor="event-map-mobile-date"><PublicText text={"Choose date"} /></label>
              <input className="h-10 min-w-0 flex-1 rounded-xl border border-border bg-background px-2 text-sm text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary" defaultValue={selectedDate} id="event-map-mobile-date" key={selectedDate} max={MAP_MAX_DATE} min={MAP_MIN_DATE} name="date" onChange={(event) => { if (event.currentTarget.validity.valid) event.currentTarget.form?.requestSubmit(); }} type="date" required />
            </LocalizedElement>
            <LocalizedElement as="a" aria-label="Next day" className="button-secondary min-h-10 w-10 flex-none p-0" href={mapHref(addDaysToDateKey(selectedDate, 1))}>
              <ChevronRight aria-hidden="true" className="h-4 w-4" />
            </LocalizedElement>
          </LocalizedElement>
        </div>
        <LocalizedElement as="section" aria-label={`Events for ${fullDateLabel}`} className="glass-panel hidden min-w-0 overflow-hidden lg:flex lg:max-h-[622px] lg:flex-col">
          <div className="hidden border-b border-border px-4 py-4 lg:block">
            <p className="section-kicker"><PublicText text={"The lineup"} /></p>
            <p className="mt-1 text-xs leading-5 text-muted-foreground"><PublicText text={"Tap a pin or a venue to explore its events."} /></p>
          </div>
          <div className="min-h-0 space-y-3 p-3 lg:overflow-y-auto">
            {locations.map((location, index) => (
              <article className={cn("rounded-xl border transition-colors", selectedLocationId === location.id ? "border-primary/70 bg-primary/[0.07]" : "border-border bg-white/[0.015]")} key={location.id} ref={(element) => { if (element) locationCards.current.set(location.id, element); else locationCards.current.delete(location.id); }}>
                <LocalizedElement as="button" aria-label={`Show ${location.name} on the map`} aria-pressed={selectedLocationId === location.id} className="flex min-h-14 w-full items-start gap-3 rounded-xl px-3 pt-3 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary" onClick={() => setSelection({ date: selectedDate, city, id: location.id })} type="button">
                  <span aria-hidden="true" className="flex h-8 w-8 flex-none items-center justify-center rounded-full bg-primary text-sm font-bold text-primary-foreground">{index + 1}</span>
                  <div className="min-w-0 flex-1">
                    <h3 className="text-sm font-semibold leading-5">{location.name}</h3>
                    <p className="mt-1 text-xs leading-4 text-muted-foreground">{location.address || "View location on the map"}</p>
                  </div>
                  <MapPin aria-hidden="true" className="mt-1 h-4 w-4 flex-none text-primary" />
                </LocalizedElement>
                <div className="mt-1">{location.events.map((event) => <MapEventRow event={event} key={event._id} openNowState={openNowStates.get(event._id)} />)}</div>
                <div className="flex flex-wrap gap-3 border-t border-border px-3 py-3">
                  <LocalizedElement as="a" className="inline-flex min-h-8 items-center gap-1.5 text-xs font-semibold text-primary hover:underline" href={`https://www.google.com/maps/search/?api=1&query=${location.latitude},${location.longitude}`} rel="noopener noreferrer" target="_blank"><Navigation aria-hidden="true" className="h-3.5 w-3.5" /><PublicText text={" Directions"} /></LocalizedElement>
                  {location.venueId ? <Link className="inline-flex min-h-8 items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground" href={`/venues/${location.venueId}`} prefetch={false}><PublicText text={"Venue page "} /><ArrowRight aria-hidden="true" className="h-3.5 w-3.5" /></Link> : null}
                </div>
              </article>
            ))}
            {unmappedEvents.length > 0 ? (
              <div className="rounded-xl border border-dashed border-border px-1 py-2">
                <div className="px-3 py-2"><h3 className="text-sm font-semibold"><PublicText text={"Location not mapped"} /></h3><p className="mt-1 text-xs leading-5 text-muted-foreground"><PublicText text={"These events don't have confirmed map coordinates yet."} /></p></div>
                {unmappedEvents.map((event) => <div key={event._id}><p className="px-3 pt-2 text-xs font-semibold text-primary">{event.venue || "Venue to be announced"}</p><MapEventRow event={event} openNowState={openNowStates.get(event._id)} /></div>)}
              </div>
            ) : null}
            {visibleEvents.length === 0 ? (
              <div className="px-4 py-10 text-center">
                <CalendarDays aria-hidden="true" className="mx-auto h-8 w-8 text-primary" />
                <h3 className="mt-4 text-lg font-semibold"><PublicText text={openNowActive ? "No events open now" : "No events listed for this day"} /></h3>
                <p className="mt-2 text-sm leading-6 text-muted-foreground"><PublicText text={"Check back later or choose another day to explore events."} /></p>
                <Link className="button-secondary mt-5 min-h-10 gap-2 px-4 py-0 text-sm" href={mapHref(addDaysToDateKey(selectedDate, 1))} prefetch={false} scroll={false}><PublicText text={"Next day "} /><ChevronRight aria-hidden="true" className="h-4 w-4" /></Link>
              </div>
            ) : null}
          </div>
        </LocalizedElement>
      </div>
      <p className="hidden px-1 text-xs leading-5 text-muted-foreground lg:block"><PublicText text={"Dates and times are local to Belgrade. Select a venue pin to see its full lineup."} /></p>
    </main>
  );
}
