"use client";
import { PublicText } from "@/components/i18n/public-text";


import { Bookmark, ChevronRight, Heart, Loader2, Users } from "lucide-react";
import { LocalizedLink as Link } from "@/components/i18n/public-text";
import { useEffect, useMemo, useRef, useState } from "react";
import { SavedUpdates, useGuestUpdates } from "./saved-updates";
import type { SavedChange } from "@/lib/user-library/saved-changes";
import { useSelectedCity } from "@/components/providers/city-provider";
import { useLocale } from "@/i18n/client";
import { matchesCity, resolveEventCity, type CityFilter } from "@/lib/events/event-city";
import { useUserLibrary } from "@/components/providers/user-library-provider";
import { FavoriteVenueButton } from "@/components/venues/favorite-venue-button";
import {
  getDisplayEventTime,
  type EventDayPeriod,
} from "@/lib/events/event-time";
import { nextEventsByVenue } from "@/lib/user-library/next-venue-events";
import { addDaysToDateKey } from "@/lib/events/public-date";
import { formatEventCount, formatPublicDate } from "@/lib/i18n/display";
import { dayHref, devicePlans, orderByTime, type DevicePlan } from "@/lib/user-library/day-plan";
import { planCopy } from "@/lib/user-library/plan-copy";
import { DaySchedule } from "./day-schedule";
import styles from "./plans.module.css";

export type SavedLibraryEvent = {
  changes?: SavedChange[];
  reviewedNotice?: string;
  routeStart?: string;
  routeEnd?: string;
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

type FavoriteVenueWithNextEvent = {
  nextEvent: SavedLibraryEvent | null;
  venue: SavedLibraryVenue;
};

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
    .sort(orderByTime);
}

function groupSavedEvents(events: SavedLibraryEvent[]) {
  const groups = new Map<string, SavedLibraryEvent[]>();
  for (const event of events) {
    const group = groups.get(event.date);
    if (group) group.push(event);
    else groups.set(event.date, [event]);
  }
  return Array.from(groups, ([date, rows]) => ({ date, events: rows }));
}

function getResolvedDisplayTime(event: SavedLibraryEvent): string | undefined {
  return event.displayTimeLabel ?? getDisplayEventTime(event.time);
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
        {href === "/" ? <Bookmark size={21}/> : <Heart size={21}/>}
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
            <Bookmark className="h-3.5 w-3.5" /><PublicText text={"Planner"} /></span>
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

function PlaceRow({ item: { venue, nextEvent } }: { item: FavoriteVenueWithNextEvent }) {
  const locale = useLocale();
  const t = planCopy(locale);
  return <article className={styles.place}>
    <div className={styles.info}>
      <Link href={"/venues/" + venue._id} className={styles.eventTitle} prefetch={false}>{venue.name}</Link>
      {venue.location && <p className={styles.address}>{venue.location}</p>}
      {nextEvent ? <Link className={styles.next} href={"/events/" + nextEvent._id} prefetch={false}>
        <strong>{[formatPublicDate(locale, nextEvent.date, { day: "numeric", month: "short" }), getResolvedDisplayTime(nextEvent)].filter(Boolean).join(" · ")}</strong>
        {nextEvent.title}
      </Link> : <p className={styles.address}>{t.noNext}</p>}
    </div>
    <FavoriteVenueButton defaultFavorite venueId={venue._id} venueName={venue.name} variant="icon" />
  </article>;
}

function RememberedGroups({ storageKey }: { storageKey: string }) {
  const locale = useLocale();
  const t = planCopy(locale);
  const { live } = useUserLibrary();
  const [items, setItems] = useState<DevicePlan[]>([]);
  useEffect(() => {
    const refresh = () => setItems(devicePlans(storageKey));
    refresh();
    window.addEventListener("ez-device-plans", refresh);
    window.addEventListener("storage", refresh);
    window.addEventListener("pageshow", refresh);
    return () => {
      window.removeEventListener("ez-device-plans", refresh);
      window.removeEventListener("storage", refresh);
      window.removeEventListener("pageshow", refresh);
    };
  }, [storageKey]);
  const other = items.filter(item => !live.days.some(d => d.token === item.token));
  if (!other.length) return null;
  return <details className={styles.remembered}>
    <summary><Users size={17} />{t.otherPlans} · {other.length}<ChevronRight size={17} /></summary>
    {other.map((item, i) => <a key={item.token} href={dayHref(locale, item)}>
      {formatPublicDate(locale, item.date, { weekday: "short", month: "long", day: "numeric" })} · {t.together} {other.length - i}
      <ChevronRight size={16} />
    </a>)}
  </details>;
}

function Schedule({ groups, today, initialDate }: {
  groups: ReturnType<typeof groupSavedEvents>; today: string; initialDate?: string;
}) {
  const locale = useLocale();
  const t = planCopy(locale);
  const { live } = useUserLibrary();
  const [day, setDay] = useState(initialDate);
  useEffect(() => { setDay(initialDate); }, [initialDate]);
  const current = groups.find(group => group.date === day) ?? groups[0];
  const active = live.days.find(item => item.date === current.date);
  const tabs = useRef<HTMLDivElement>(null);
  const tomorrow = addDaysToDateKey(today, 1);
  useEffect(() => {
    const container = tabs.current;
    const selected = container?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
    if (container && selected) {
      const offset = selected.getBoundingClientRect().left - container.getBoundingClientRect().left;
      if (offset < 0 || offset + selected.offsetWidth > container.clientWidth) {
        container.scrollLeft += offset - (container.clientWidth - selected.offsetWidth) / 2;
      }
    }
  }, [current.date]);
  function select(date: string) {
    setDay(date);
    const url = new URL(window.location.href);
    url.searchParams.set("date", date);
    window.history.replaceState(window.history.state, "", url);
  }
  return <div className={styles.schedule}>
    {groups.length > 1 && <div className={styles.days} ref={tabs} role="group" aria-label={t.selectDay}>
      {groups.map(({ date, events }) => <button key={date} type="button" aria-pressed={date === current.date}
        onClick={() => select(date)} aria-label={formatPublicDate(locale, date, { dateStyle: "full" }) + ", " + formatEventCount(locale, live.days.find(d => d.date === date)?.plan?.ids.length ?? events.length)}>
        {live.days.some(d => d.date === date) && <Users size={14} aria-label={t.together}/>}
        <strong>{date === today ? t.today : date === tomorrow ? t.tomorrow : formatPublicDate(locale, date, { weekday: "short" })}</strong>
        <small>{formatPublicDate(locale, date, { day: "numeric", month: "short" })}</small>
      </button>)}
    </div>}
    <DaySchedule key={current.date} date={current.date} active={active} personal={current.events}/>
  </div>;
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
  const t = planCopy(useLocale());
  const {
    error: libraryError,
    planStorageKey, live,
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
  // A day is shared in full, even if the last search was limited to a city.
  const savedEventGroups = useMemo(() => {
    const groups = groupSavedEvents(allUpcomingSavedEvents);
    for (const item of live.days) {
      if (item.date >= outingDate && !groups.some(g => g.date === item.date)) groups.push({ date: item.date, events: [] });
    }
    return groups.sort((a, b) => a.date.localeCompare(b.date));
  }, [allUpcomingSavedEvents, live.days, outingDate]);
  const eventCount = allUpcomingSavedEvents.length + live.days.reduce((n, d) =>
    n + (d.date >= outingDate ? d.plan?.ids.length ?? 0 : 0), 0);
  const favoriteVenueItems = useMemo<FavoriteVenueWithNextEvent[]>(() => {
    const next = nextEventsByVenue(
      hydratedFavoriteVenues,
      upcomingEvents.filter(event => matchesSavedCity(event, city)),
      orderByTime,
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
          return orderByTime(left.nextEvent, right.nextEvent);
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
    <section className={styles.library}>
      <header className={styles.top}>
        <h1><PublicText text="Planner" /></h1>
        <div className={styles.tabs}>
          {([
            ["events", "Events", eventCount, Bookmark],
            ["places", "Places", favoriteVenueItems.length, Heart],
          ] as const).map(([key, label, count, Icon]) => (
            <button key={key} type="button" aria-pressed={activeSegment === key} onClick={() => setActiveSegment(key)}>
              <Icon size={16} aria-hidden="true" /><PublicText text={label}/><span>{count}</span>
            </button>
          ))}
        </div>
      </header>
      {error && <p className={styles.note} role="alert">
        <PublicText text={error} /> <button className="underline" onClick={() => void refreshLibrary()} type="button">{t.retry}</button>
      </p>}
      <SavedUpdates guest={{ ...guest, events: guest.events.filter(event => matchesSavedCity(event, city)) }} notices={savedNotices} />
      {activeSegment === "events" ? (
        savedEventGroups.length ? <Schedule groups={savedEventGroups} today={outingDate} initialDate={returnPath?.split("?date=")[1]}/>
          : <EmptyState body={t.emptyEventsBody} cta={t.browse} href="/" title={t.emptyEvents}/>
      ) : favoriteVenueItems.length ? (
        <div>{favoriteVenueItems.map(item => <PlaceRow item={item} key={item.venue._id}/>)}</div>
      ) : hydratedFavoriteVenues.some(venue => activeFavoriteIds.has(venue._id)) ? (
        <EmptyCity returnPath={returnPath} />
      ) : <EmptyState body={t.emptyPlacesBody} cta={t.browseVenues} href="/venues/directory" title={t.emptyPlaces}/>}
      {activeSegment === "events" && planStorageKey && <RememberedGroups key={planStorageKey} storageKey={planStorageKey} />}
      {!isSignedIn && !live.days.length ? <p className={styles.guest} data-guest-saved-notice="true">
        <PublicText text="Saved on this device. "/>
        {authEnabled && <Link href={"/sign-in?redirect_url=" + encodeURIComponent(returnPath ?? "/saved")}><PublicText text="Sign in to sync your saved events."/></Link>}
      </p> : isSyncing && <p className={styles.note} role="status"><PublicText text="Syncing device saves..."/></p>}
    </section>
  );
}
