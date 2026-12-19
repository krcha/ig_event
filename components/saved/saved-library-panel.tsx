"use client";
import { PublicText } from "@/components/i18n/public-text";


import { Bookmark, CalendarDays, ChevronRight, Heart, Loader2, Sparkles } from "lucide-react";
import { LocalizedLink as Link } from "@/components/i18n/public-text";
import { useEffect, useMemo, useRef, useState } from "react";
import { SavedUpdates, useGuestUpdates } from "./saved-updates";
import type { SavedChange } from "@/lib/user-library/saved-changes";
import { EventMetaRow } from "@/components/events/event-meta";
import { EventSessionLabel } from "@/components/events/event-session-label";
import { SaveEventButton } from "@/components/events/save-event-button";
import { useSelectedCity } from "@/components/providers/city-provider";
import { useLocale } from "@/i18n/client";
import { matchesCity, resolveEventCity, type CityFilter } from "@/lib/events/event-city";
import { getPublicTodayKey } from "@/lib/events/public-date";
import { useUserLibrary } from "@/components/providers/user-library-provider";
import { FavoriteVenueButton } from "@/components/venues/favorite-venue-button";
import {
  getDisplayEventTime,
  getEventTimeSortMinutes,
  normalizeEventTime,
  type EventDayPeriod,
} from "@/lib/events/event-time";
import { nextEventsByVenue } from "@/lib/user-library/next-venue-events";
import { cn } from "@/lib/utils";

export type SavedLibraryEvent = {
  changes?: SavedChange[];
  reviewedNotice?: string;
  venueLocation?: string;
  venueLatitude?: number | null;
  venueLongitude?: number | null;
  timeStatus?: string;
  _id: string;
  title: string;
  description?: string;
  date: string;
  time?: string;
  dayPeriod?: EventDayPeriod;
  displayTimeEnd?: string;
  displayTimeLabel?: string;
  displayTimeSource?: string;
  displayTimeStart?: string;
  venue: string;
  venueId?: string;
  eventType: string;
  ticketPrice?: string;
  attendance?: number | string;
  attendanceCount?: number | string;
  attendeeCount?: number | string;
  attendees?: number | string;
  attendeesCount?: number | string;
  going?: number | string;
  goingCount?: number | string;
  status?: string;
};

export type SavedLibraryVenue = {
  _id: string;
  name: string;
  category?: string;
  location?: string | null;
  latitude?: number | null;
  longitude?: number | null;
};

type SavedLibraryPanelProps = {
  authEnabled?: boolean;
  initialError?: string;
  initialFavoriteVenueIds: string[];
  initialFavoriteVenues: SavedLibraryVenue[];
  initialSavedEventIds: string[];
  initialSavedEvents: SavedLibraryEvent[];
  upcomingEvents: SavedLibraryEvent[];
  returnPath?: string;
};

type SavedSegment = "events" | "places";

type GroupedSavedEvents = {
  accent: boolean;
  key: string;
  label: string;
  events: SavedLibraryEvent[];
};

type FavoriteVenueWithNextEvent = {
  nextEvent: SavedLibraryEvent | null;
  venue: SavedLibraryVenue;
};

function VenueNameLink({
  className,
  event,
}: {
  className?: string;
  event: Pick<SavedLibraryEvent, "venue" | "venueId">;
}) {
  if (!event.venueId) {
    return <span className={className}>{event.venue}</span>;
  }

  return (
    <Link
      className={cn(className, "hover:text-primary focus-visible:text-primary focus-visible:outline-none")}
      href={`/venues/${event.venueId}`}
      prefetch={false}
    >
      {event.venue}
    </Link>
  );
}

function getDayDelta(dateValue: string, today = getPublicTodayKey()): number | null {
  const delta = Date.parse(dateValue) - Date.parse(today);
  return Number.isFinite(delta) ? Math.round(delta / 86_400_000) : null;
}

function getRelativeDateLabel(dateValue: string): string {
  const dayDelta = getDayDelta(dateValue);
  if (dayDelta === 0) {
    return "Tonight";
  }
  if (dayDelta === 1) {
    return "Tomorrow";
  }
  if (dayDelta !== null && dayDelta > 1) {
    return `In ${dayDelta} days`;
  }

  return dateValue;
}

function parseEventTimeMinutes(value: string | null | undefined): number {
  return getEventTimeSortMinutes(value) ?? Number.POSITIVE_INFINITY;
}

function compareChronological(left: SavedLibraryEvent, right: SavedLibraryEvent): number {
  const dateResult = left.date.localeCompare(right.date);
  if (dateResult !== 0) {
    return dateResult;
  }

  const leftTime = parseEventTimeMinutes(left.time);
  const rightTime = parseEventTimeMinutes(right.time);
  if (leftTime !== rightTime) {
    return leftTime - rightTime;
  }

  const titleResult = left.title.localeCompare(right.title, undefined, { sensitivity: "base" });
  if (titleResult !== 0) {
    return titleResult;
  }

  return left._id.localeCompare(right._id);
}

function normalizeEvents(events: readonly unknown[]): SavedLibraryEvent[] {
  return events.filter((event): event is SavedLibraryEvent => {
    const candidate = event as Partial<SavedLibraryEvent>;
    return (
      typeof candidate._id === "string" &&
      typeof candidate.title === "string" &&
      typeof candidate.date === "string" &&
      typeof candidate.venue === "string" &&
      typeof candidate.eventType === "string"
    );
  });
}

function normalizeVenues(venues: readonly unknown[]): SavedLibraryVenue[] {
  return venues.filter((venue): venue is SavedLibraryVenue => {
    const candidate = venue as Partial<SavedLibraryVenue>;
    return typeof candidate._id === "string" && typeof candidate.name === "string";
  });
}

// Older device snapshots may have only a venue name. Keep them available until refreshed.
function matchesSavedCity(location: Parameters<typeof resolveEventCity>[0], city: CityFilter) {
  const resolved = resolveEventCity(location);
  return resolved === "unknown" || matchesCity(resolved, city);
}

function EmptyCity({ returnPath = "/saved" }: { returnPath?: string }) {
  const locale = useLocale();
  const copy = {
    sr: { title: "Nema rezultata za izabrani grad.", all: "Prikaži sve gradove" },
    en: { title: "No results for the selected city.", all: "Show all cities" },
    de: { title: "Keine Treffer in dieser Stadt.", all: "Alle Städte anzeigen" },
    fr: { title: "Aucun résultat dans cette ville.", all: "Voir toutes les villes" },
    es: { title: "Sin resultados en esta ciudad.", all: "Ver todas las ciudades" },
    it: { title: "Nessun risultato in questa città.", all: "Mostra tutte le città" },
    ru: { title: "В выбранном городе ничего не найдено.", all: "Показать все города" },
  }[locale];
  return <section className="rounded-2xl border border-dashed border-border px-4 py-8 text-center">
    <h2 className="text-base font-semibold">{copy.title}</h2>
    <Link className="button-secondary mt-4 min-h-11" href={`${returnPath}${returnPath.includes("?") ? "&" : "?"}city=all`}>
      {copy.all}
    </Link>
  </section>;
}

function getUpcomingSavedEvents(
  events: readonly SavedLibraryEvent[],
  activeIds: ReadonlySet<string>,
  todayKey: string,
): SavedLibraryEvent[] {
  return events
    .filter((event) => activeIds.has(event._id))
    .filter((event) => event.date >= todayKey)
    .filter((event) => !event.status || event.status === "approved")
    .sort(compareChronological);
}

function groupSavedEvents(events: readonly SavedLibraryEvent[]): GroupedSavedEvents[] {
  const groups = new Map<string, GroupedSavedEvents>();

  for (const event of events) {
    const label = getRelativeDateLabel(event.date);
    const group = groups.get(event.date) ?? {
      accent: label === "Tonight",
      events: [],
      key: event.date,
      label,
    };
    group.events.push(event);
    groups.set(event.date, group);
  }

  return Array.from(groups.values()).sort((left, right) => left.key.localeCompare(right.key));
}

function getNextEventMeta(event: SavedLibraryEvent | null): string {
  if (!event) {
    return "No upcoming events yet";
  }

  const time = getResolvedDisplayTime(event);
  return [getRelativeDateLabel(event.date), time].filter(Boolean).join(" · ");
}

function getResolvedDisplayTime(event: SavedLibraryEvent): string | undefined {
  return event.displayTimeLabel ?? getDisplayEventTime(event.time);
}

function getResolvedTimeParts(event: SavedLibraryEvent) {
  if (event.displayTimeStart) {
    return {
      allDay: false,
      endLabel: event.displayTimeEnd,
      startLabel: event.displayTimeStart,
    };
  }

  return normalizeEventTime(event.time);
}

function getSupplementalDisplayTime(event: SavedLibraryEvent): string | undefined {
  if (!event.displayTimeLabel || event.displayTimeStart) {
    return undefined;
  }

  return event.displayTimeLabel;
}

function mergeDisplayTimeFields(
  event: SavedLibraryEvent,
  reference: SavedLibraryEvent | undefined,
): SavedLibraryEvent {
  if (!reference?.displayTimeLabel || reference.date !== event.date || reference.time !== event.time ||
      reference.venueId !== event.venueId || event.timeStatus === "unknown") {
    return event;
  }

  return {
    ...event,
    dayPeriod: reference.dayPeriod,
    displayTimeEnd: reference.displayTimeEnd,
    displayTimeLabel: reference.displayTimeLabel,
    displayTimeSource: reference.displayTimeSource,
    displayTimeStart: reference.displayTimeStart,
  };
}

function EmptyState({
  body,
  cta,
  href,
  title,
}: {
  body: string;
  cta: string;
  href: string;
  title: string;
}) {
  return (
    <section className="rounded-[1.2rem] border border-dashed border-border/80 bg-white/[0.025] px-4 py-8 text-center">
      <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-primary/[0.1] text-primary">
        <Sparkles className="h-5 w-5" />
      </div>
      <h2 className="mt-4 text-base font-semibold tracking-tight text-foreground">{title}</h2>
      <p className="mx-auto mt-2 max-w-sm text-sm leading-6 text-muted-foreground">{body}</p>
      <Link className="button-primary mt-5 min-h-10 px-4 py-0" href={href}>
        {cta}
      </Link>
    </section>
  );
}

export function SignInPromptCard({ authEnabled = true, returnPath = "/saved" }: { authEnabled?: boolean; returnPath?: string }) {
  return (
    <section className="hero-panel px-4 py-5 sm:px-6 sm:py-7">
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(15rem,0.36fr)] lg:items-center">
        <div className="space-y-3">
          <span className="app-chip hidden border-primary/25 bg-primary/[0.1] text-primary sm:inline-flex">
            <Bookmark className="h-3.5 w-3.5" /><PublicText text={"Saved"} /></span>
          <div className="space-y-2">
            <h1 className="whitespace-nowrap text-2xl font-semibold tracking-[-0.045em] sm:whitespace-normal sm:text-4xl">
              <span className="sm:hidden"><PublicText text={"Save your plans"} /></span>
              <span className="hidden sm:inline"><PublicText text={"Sign in to keep your plans."} /></span>
            </h1>
            <p className="hidden max-w-2xl text-sm leading-6 text-muted-foreground sm:block sm:text-base"><PublicText text={"Sign in to sync saved events and favourite places across your devices."} /></p>
          </div>
        </div>
        <div className="rounded-[1.25rem] border border-border/75 bg-white/[0.03] p-3 sm:p-4">
          <div className="grid gap-2">
            {authEnabled ? <><Link className="button-primary min-h-11 w-full px-4 py-0" href={returnPath === "/saved" ? "/sign-in?redirect_url=%2Fsaved" : `/sign-in?redirect_url=${encodeURIComponent(returnPath)}`}><PublicText text={"Sign in"} /></Link>
            <Link className="button-secondary min-h-11 w-full px-4 py-0" href={returnPath === "/saved" ? "/sign-up?redirect_url=%2Fsaved" : `/sign-up?redirect_url=${encodeURIComponent(returnPath)}`}><PublicText text={"Sign up"} /></Link></> : <p className="text-sm leading-6 text-muted-foreground"><PublicText text={"Sign in is currently unavailable. You can keep browsing events."} /></p>}
          </div>
        </div>
      </div>
    </section>
  );
}

function LoadingCard() {
  return (
    <section className="hero-panel px-4 py-8 text-center sm:px-6">
      <Loader2 className="mx-auto h-5 w-5 animate-spin text-primary" />
      <p className="mt-3 text-sm font-medium text-muted-foreground"><PublicText text={"Loading saved items..."} /></p>
    </section>
  );
}

function EventRow({ event }: { event: SavedLibraryEvent }) {
  const eventTime = getResolvedTimeParts(event);
  const supplementalDisplayTime = getSupplementalDisplayTime(event);

  return (
    <article className="group box-border flex items-center gap-3 overflow-hidden rounded-[18px] border border-white/[0.07] bg-[#1B2233] p-[13px] transition hover:border-primary/25 hover:bg-[#171923]">
      <div className="flex min-w-0 flex-1 items-center gap-3 overflow-hidden">
        <Link
          aria-label={`Open ${event.title}`}
          className="box-border flex w-14 flex-none flex-col items-center justify-center overflow-hidden text-center font-mono text-[15px] font-semibold leading-[17px] text-primary tabular-nums hover:text-primary/85"
          href={`/events/${event._id}`}
          prefetch={false}
        >
          {eventTime.startLabel ? (
            <>
              <span className="block max-w-full truncate">{eventTime.startLabel}</span>
              {eventTime.endLabel ? (
                <span className="mt-0.5 block max-w-full truncate text-primary/78">
                  {eventTime.endLabel}
                </span>
              ) : null}
            </>
          ) : (
            <span className="block max-w-full truncate text-primary/72">—</span>
          )}
        </Link>
        <div className="min-w-0 flex-1 overflow-hidden">
          <Link
            aria-label={`Open ${event.title}`}
            className="block truncate whitespace-nowrap text-[15px] font-semibold leading-5 tracking-tight text-foreground hover:text-primary"
            href={`/events/${event._id}`}
            prefetch={false}
          >
            {event.title}
          </Link>
          <EventSessionLabel event={event} />
          <VenueNameLink
            className="mt-0.5 block truncate text-[13px] leading-[18px] text-[#8A8E9E]"
            event={event}
          />
          {supplementalDisplayTime ? (
            <p className="truncate text-[13px] leading-[18px] text-[#8A8E9E]">
              {supplementalDisplayTime}
            </p>
          ) : null}
          <EventMetaRow className="mt-1 flex-nowrap" event={event} />
        </div>
      </div>
      <div className="flex flex-none items-center justify-end">
        <SaveEventButton
          className="flex-none"
          defaultSaved
          eventId={event._id}
          event={event}
          eventTitle={event.title}
          variant="icon"
        />
      </div>
    </article>
  );
}

function PlaceRow({ item }: { item: FavoriteVenueWithNextEvent }) {
  const { nextEvent, venue } = item;
  const nextEventTime = nextEvent ? getResolvedTimeParts(nextEvent) : null;

  return (
    <article className="box-border min-h-[4.75rem] overflow-hidden rounded-[1rem] border border-border/75 bg-card/88 px-3 py-2.5 transition hover:border-primary/25 hover:bg-card">
      <div className="flex min-w-0 items-center gap-2.5 overflow-hidden">
        <Link
          aria-label={`Open ${venue.name}`}
          className="group/body flex min-w-0 flex-1 items-center gap-2.5 overflow-hidden rounded-[0.85rem] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/45"
          href={`/venues/${venue._id}`}
          prefetch={false}
        >
          <div className="box-border flex h-12 w-16 flex-none flex-col items-center justify-center overflow-hidden rounded-[0.8rem] border border-primary/15 bg-primary/[0.07] px-1.5 text-center text-primary">
            {nextEventTime?.startLabel ? (
              <>
                <span className="block max-w-full truncate text-sm font-semibold leading-4 tabular-nums">
                  {nextEventTime.startLabel}
                </span>
                {nextEventTime.endLabel ? (
                  <span className="mt-0.5 block max-w-full truncate text-xs font-semibold leading-4 tabular-nums text-primary/78">
                    {nextEventTime.endLabel}
                  </span>
                ) : null}
              </>
            ) : (
              <span className="block max-w-full truncate text-xs font-semibold uppercase tracking-[0.12em] text-primary/72">
                —
              </span>
            )}
          </div>
          <div className="min-w-0 flex-1 overflow-hidden">
            <span className="block truncate whitespace-nowrap text-sm font-semibold tracking-tight text-foreground group-hover/body:text-primary">
              {venue.name}
            </span>
            <div className="mt-1 flex min-w-0 items-center gap-1.5 overflow-hidden text-xs text-muted-foreground">
              <span className="flex-none font-semibold text-primary/95">{getNextEventMeta(nextEvent)}</span>
              {nextEvent ? (
                <>
                  <span className="flex-none text-border">/</span>
                  <span className="min-w-0 truncate">{nextEvent.title}</span>
                </>
              ) : null}
            </div>
          </div>
        </Link>
        <div className="flex w-[8.75rem] flex-none items-center justify-end gap-1.5 overflow-hidden">
          <span className="inline-flex min-w-0 max-w-[3.75rem] flex-none items-center rounded-full bg-white/[0.045] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
            <span className="truncate">{venue.category ?? "Place"}</span>
          </span>
          <FavoriteVenueButton
            className="flex-none"
            defaultFavorite
            venueId={venue._id}
            venueName={venue.name}
            variant="icon"
          />
          <Link
            aria-label={`Open ${venue.name}`}
            className="inline-flex h-9 w-9 flex-none items-center justify-center rounded-full border border-border/75 bg-white/[0.035] text-muted-foreground hover:border-primary/35 hover:bg-white/[0.06] hover:text-primary"
            href={`/venues/${venue._id}`}
            prefetch={false}
          >
            <ChevronRight className="h-4 w-4" />
          </Link>
        </div>
      </div>
    </article>
  );
}

export function SavedLibraryPanel({
  authEnabled = true,
  initialError,
  initialFavoriteVenueIds,
  initialFavoriteVenues,
  initialSavedEventIds,
  initialSavedEvents,
  upcomingEvents,
  returnPath,
}: SavedLibraryPanelProps) {
  const city = useSelectedCity();
  const {
    error: libraryError,
    favoriteVenueIds,
    favoriteVenues,
    isLibraryLoaded,
    isSignedIn,
    isSyncing,
    refreshLibrary,
    outingDate,
    savedEventIds,
    savedEvents,
    savedNotices,
  } = useUserLibrary();
  const openedWithCachedLibrary = useRef(isLibraryLoaded && isSignedIn);
  useEffect(() => {
    if (!openedWithCachedLibrary.current) return;
    openedWithCachedLibrary.current = false;
    void refreshLibrary();
  }, [refreshLibrary]);
  const [activeSegment, setActiveSegment] = useState<SavedSegment>("events");
  const initialSavedIds = useMemo(() => new Set(initialSavedEventIds), [initialSavedEventIds]);
  const initialFavoriteIds = useMemo(
    () => new Set(initialFavoriteVenueIds),
    [initialFavoriteVenueIds],
  );
  const activeSavedIds = isLibraryLoaded ? savedEventIds : initialSavedIds;
  const activeFavoriteIds = isLibraryLoaded ? favoriteVenueIds : initialFavoriteIds;
  const baseSavedEvents = useMemo(
    () => (isLibraryLoaded ? normalizeEvents(savedEvents) : normalizeEvents(initialSavedEvents)),
    [initialSavedEvents, isLibraryLoaded, savedEvents],
  );
  const guest = useGuestUpdates(baseSavedEvents, outingDate, isLibraryLoaded);
  const upcomingEventsById = useMemo(
    () => new Map(upcomingEvents.map((event) => [event._id, event])),
    [upcomingEvents],
  );
  const hydratedSavedEvents = useMemo(
    () =>
      guest.events.map((event) =>
        mergeDisplayTimeFields(event, upcomingEventsById.get(event._id)),
      ),
    [guest.events, upcomingEventsById],
  );
  const hydratedFavoriteVenues = useMemo(
    () => normalizeVenues(isLibraryLoaded ? favoriteVenues : initialFavoriteVenues),
    [isLibraryLoaded, favoriteVenues, initialFavoriteVenues],
  );

  const allUpcomingSavedEvents = useMemo(
    () => getUpcomingSavedEvents(hydratedSavedEvents, activeSavedIds, outingDate),
    [activeSavedIds, hydratedSavedEvents, outingDate],
  );
  const upcomingSavedEvents = useMemo(
    () => allUpcomingSavedEvents.filter(event => matchesSavedCity(event, city)),
    [allUpcomingSavedEvents, city],
  );
  const savedEventGroups = useMemo(() => groupSavedEvents(upcomingSavedEvents), [upcomingSavedEvents]);
  const favoriteVenueItems = useMemo<FavoriteVenueWithNextEvent[]>(() => {
    const next = nextEventsByVenue(
      hydratedFavoriteVenues,
      upcomingEvents.filter(event => matchesSavedCity(event, city)),
      compareChronological,
    );
    return hydratedFavoriteVenues
      .filter((venue) => activeFavoriteIds.has(venue._id))
      .filter(venue => matchesSavedCity({
        venueLocation: venue.location,
        venueLatitude: venue.latitude,
        venueLongitude: venue.longitude,
      }, city))
      .map((venue) => ({
        nextEvent: next.get(venue._id) ?? null,
        venue,
      }))
      .sort((left, right) => {
        if (left.nextEvent && right.nextEvent) {
          return compareChronological(left.nextEvent, right.nextEvent);
        }
        if (left.nextEvent) {
          return -1;
        }
        if (right.nextEvent) {
          return 1;
        }
        return left.venue.name.localeCompare(right.venue.name, undefined, { sensitivity: "base" });
      });
  }, [activeFavoriteIds, city, hydratedFavoriteVenues, upcomingEvents]);
  const error = libraryError ?? initialError;

  if (!isLibraryLoaded) {
    return <LoadingCard />;
  }

  return (
    <section className="space-y-3 sm:space-y-4">
      <SavedUpdates guest={{ ...guest, events: guest.events.filter(event => matchesSavedCity(event, city)) }} notices={savedNotices} />
      <header className="hero-panel px-4 py-4 sm:px-6 sm:py-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <span className="app-chip hidden border-primary/25 bg-primary/[0.1] text-primary sm:inline-flex">
              <Bookmark className="h-3.5 w-3.5" /><PublicText text={"Saved"} /></span>
            <h1 className="whitespace-nowrap text-2xl font-semibold tracking-[-0.045em] sm:mt-3 sm:whitespace-normal sm:text-4xl">
              <span className="sm:hidden"><PublicText text={"Saved"} /></span>
              <span className="hidden sm:inline"><PublicText text={"Your kept events and places"} /></span>
            </h1>
            <p className="mt-2 hidden max-w-2xl text-sm leading-6 text-muted-foreground sm:block"><PublicText text={"Compact list of the events you bookmarked and venues you followed."} /></p>
          </div>
          <div className="grid grid-cols-2 gap-2 text-center sm:min-w-56">
            <div className="rounded-[1rem] border border-border/75 bg-white/[0.03] px-3 py-2">
              <p className="section-kicker"><PublicText text={"Events"} /></p>
              <p className="mt-1 text-xl font-semibold text-foreground">{upcomingSavedEvents.length}</p>
            </div>
            <div className="rounded-[1rem] border border-border/75 bg-white/[0.03] px-3 py-2">
              <p className="section-kicker"><PublicText text={"Places"} /></p>
              <p className="mt-1 text-xl font-semibold text-foreground">{favoriteVenueItems.length}</p>
            </div>
          </div>
        </div>
      </header>

      {!isSignedIn ? <p className="text-sm leading-6 text-muted-foreground" data-guest-saved-notice="true"><PublicText text={"Saved on this device. "} />{authEnabled ? <Link className="text-primary underline underline-offset-4" href={`/sign-in?redirect_url=${encodeURIComponent(returnPath ?? "/saved")}`}><PublicText text={"Sign in to sync your saved events."} /></Link> : null}
      </p> : isSyncing ? <p className="text-sm text-muted-foreground" role="status"><PublicText text={"Syncing device saves..."} /></p> : null}

      <div className="rounded-[1.25rem] border border-border/75 bg-card/90 p-1.5">
        <div className="grid grid-cols-2 gap-1.5">
          {([
            ["events", "Events", upcomingSavedEvents.length, Bookmark],
            ["places", "Places", favoriteVenueItems.length, Heart],
          ] as const).map(([key, label, count, Icon]) => {
            const active = activeSegment === key;
            return (
              <button
                className={cn(
                  "inline-flex min-h-10 items-center justify-center gap-2 rounded-[1rem] px-3 text-sm font-semibold transition",
                  active
                    ? "bg-primary text-primary-foreground shadow-[0_18px_38px_-26px_rgba(139,134,251,0.82)]"
                    : "text-muted-foreground hover:bg-white/[0.045] hover:text-foreground",
                )}
                key={key}
                onClick={() => setActiveSegment(key)}
                type="button"
              >
                <Icon className={cn("h-4 w-4", active && "fill-current")} />
                <PublicText text={label} />
                <span
                  className={cn(
                    "rounded-full px-1.5 py-0.5 text-[10px] font-bold tabular-nums",
                    active ? "bg-primary-foreground/16" : "bg-white/[0.06] text-muted-foreground",
                  )}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {error ? (
        <div className="rounded-[1rem] border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
          <PublicText text={error} /> <button className="underline underline-offset-4" onClick={() => void refreshLibrary()} type="button"><PublicText text={"Try again"} /></button>
        </div>
      ) : null}

      {activeSegment === "events" ? (
        <div className="space-y-3">
          {savedEventGroups.length > 0 ? (
            savedEventGroups.map((group) => (
              <section
                className={cn(
                  "rounded-[1.2rem] border bg-white/[0.025] p-2.5",
                  group.accent ? "border-primary/35 bg-primary/[0.08]" : "border-border/75",
                )}
                key={group.key}
              >
                <div className="mb-2 flex items-center justify-between px-1">
                  <h2
                    className={cn(
                      "inline-flex items-center gap-2 text-sm font-semibold tracking-tight",
                      group.accent ? "text-primary" : "text-foreground",
                    )}
                  >
                    <CalendarDays className="h-4 w-4" />
                    <PublicText text={group.label} />
                  </h2>
                  <span className="app-chip bg-card/80">{group.events.length}</span>
                </div>
                <div className="space-y-2">
                  {group.events.map((event) => (
                    <EventRow event={event} key={event._id} />
                  ))}
                </div>
              </section>
            ))
          ) : allUpcomingSavedEvents.length > 0 ? (
            <EmptyCity returnPath={returnPath} />
          ) : (
            <EmptyState
              body="Tap the bookmark on any event to keep it here. Past events automatically fall away from this list."
              cta="Browse events"
              href="/"
              title="No saved events yet."
            />
          )}
        </div>
      ) : (
        <div className="space-y-2">
          {favoriteVenueItems.length > 0 ? (
            favoriteVenueItems.map((item) => <PlaceRow item={item} key={item.venue._id} />)
          ) : hydratedFavoriteVenues.some(venue => activeFavoriteIds.has(venue._id)) ? (
            <EmptyCity returnPath={returnPath} />
          ) : (
            <EmptyState
              body="Tap the heart beside any venue to keep it here and see its next upcoming event."
              cta="Find places"
              href="/"
              title="No favourite places yet."
            />
          )}
        </div>
      )}
    </section>
  );
}
