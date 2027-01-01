"use client";
import { PublicText } from "@/components/i18n/public-text";
import { ArrowLeft, Bookmark, ChevronRight, Heart, Users } from "lucide-react";
import { LocalizedLink as Link } from "@/components/i18n/public-text";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { SavedUpdates, useGuestUpdates } from "./saved-updates";
import type { SavedChange } from "@/lib/user-library/saved-changes";
import { useSelectedCity } from "@/components/providers/city-provider";
import { useLocale } from "@/i18n/client";
import { matchesCity, resolveEventCity, type CityFilter } from "@/lib/events/event-city";
import { useUserLibrary } from "@/components/providers/user-library-provider";
import { FavoriteVenueButton } from "@/components/venues/favorite-venue-button";
import {
  getDisplayEventTime, resolveEventTimeDisplay,
  type EventDayPeriod,
} from "@/lib/events/event-time";
import { nextEventsByVenue } from "@/lib/user-library/next-venue-events";
import { formatEventCount, formatPublicDate } from "@/lib/i18n/display";
import { dayHref, devicePlans, orderByTime, type DevicePlan } from "@/lib/user-library/day-plan";
import { planCopy } from "@/lib/user-library/plan-copy";
import { DaySchedule } from "./day-schedule";
import { lastOutingDate } from "@/lib/user-library/outing-mode";
import { PlanPost } from "./plan-post";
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
  returnPath?: string;
};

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

function withDisplayTime(event: SavedLibraryEvent): SavedLibraryEvent {
  if (event.displayTimeLabel || event.timeStatus === "unknown" || !event.time) return event;
  const display = resolveEventTimeDisplay({ date: event.date, time: event.time });
  return { ...event, dayPeriod: display.dayPeriod, displayTimeEnd: display.endLabel,
    displayTimeLabel: display.label, displayTimeSource: display.source, displayTimeStart: display.startLabel };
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
    <section className={styles.empty}>
      {href === "/" ? <Bookmark aria-hidden size={30}/> : <Heart aria-hidden size={30}/>}
      <h2>{title}</h2>
      <p>{body}</p>
      <Link className={styles.primary} href={href}>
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
    <section className={styles.library} role="status">
      <h1><PublicText text="Planner" /></h1>
      <p className="sr-only"><PublicText text={"Loading saved items..."} /></p>
      <div className={styles.loading} aria-hidden>
        <span /><span /><span />
      </div>
    </section>
  );
}

function PlaceRow({ item: { venue, nextEvent }, checked }: { item: FavoriteVenueWithNextEvent; checked: boolean }) {
  const locale = useLocale();
  const t = planCopy(locale);
  return <article className={styles.place}>
    <div className={styles.info}>
      <Link href={"/venues/" + venue._id} className={styles.eventTitle} prefetch={false}>{venue.name}</Link>
      {venue.location && <p className={styles.address}>{venue.location}</p>}
      {nextEvent ? <PlanPost className={styles.next} event={nextEvent}>
        <strong>{[formatPublicDate(locale, nextEvent.date, { day: "numeric", month: "short" }), getResolvedDisplayTime(nextEvent)].filter(Boolean).join(" · ")}</strong>
        {nextEvent.title}
      </PlanPost> : checked && <p className={styles.address}>{t.noNext}</p>}
    </div>
    <FavoriteVenueButton defaultFavorite venueId={venue._id} venueName={venue.name} variant="icon" />
  </article>;
}

type Preview = { id: string; event?: SavedLibraryEvent | null; failed?: boolean };

// Keep saved place names and links usable before the public programme arrives.
// Each observer watches four rows. Lists below the fold cost no queries.
function PlaceBatch({ items, today, queue }: {
  items: FavoriteVenueWithNextEvent[]; today: string; queue: RefObject<Promise<void>>;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [result, setResult] = useState<Preview[]>();
  const [attempt, retry] = useState(0);
  const t = planCopy(useLocale());
  const ids = items.map(item => item.venue._id).join(".");
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const controller = new AbortController();
    let observer: IntersectionObserver | undefined;
    const load = async () => {
      if (controller.signal.aborted) return;
      try {
        const response = await fetch("/api/user/favorite-venues/upcoming", {
          method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" },
          body: JSON.stringify(ids.split(".")),
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
        });
        if (!response.ok) throw Error();
        const rows: Preview[] = await response.json();
        if (!controller.signal.aborted) setResult(rows);
      } catch {
        if (!controller.signal.aborted) setResult(ids.split(".").map(id => ({ id, failed: true })));
      }
    };
    // Even on large displays, only one batch can query the programme at a time.
    const enqueue = () => {
      observer?.disconnect();
      queue.current = queue.current.then(load);
    };
    if (typeof IntersectionObserver === "undefined") enqueue();
    else {
      observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) enqueue();
      }, { rootMargin: "100px" });
      observer.observe(node);
    }
    return () => { controller.abort(); observer?.disconnect(); };
  }, [ids, attempt, today, queue]);

  return <div ref={ref} className={styles.batch} aria-busy={!result}>
    {items.map(item => {
      const row = result?.find(row => row.id === item.venue._id);
      return <PlaceRow key={item.venue._id} checked={!!row && !row.failed}
        item={row && !row.failed ? { ...item, nextEvent: row.event ? withDisplayTime(row.event) : null } : item} />;
    })}
    {result?.some(row => row.failed) && <button type="button" className={styles.secondary}
      onClick={() => { setResult(undefined); retry(n => n + 1); }}>{t.retry}</button>}
  </div>;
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

function Schedule({ groups, day, setDay }: {
  groups: ReturnType<typeof groupSavedEvents>; day?: string; setDay: (date: string) => void;
}) {
  const locale = useLocale();
  const { live } = useUserLibrary();
  const current = groups.find(group => group.date === day) ?? groups[0];
  const active = live.days.find(item => item.date === current.date);
  function select(date: string) {
    setDay(date);
    const url = new URL(window.location.href);
    url.searchParams.set("date", date);
    window.history.replaceState(window.history.state, "", url);
  }
  const days = groups.map(({ date, events }) => ({
    date,
    label: formatPublicDate(locale, date, { dateStyle: "full" }) + " · " +
      formatEventCount(locale, live.days.find(d => d.date === date)?.plan?.ids.length ?? events.length),
  }));
  return <DaySchedule key={current.date} date={current.date} active={active} personal={current.events}
    picker={days.length > 1 ? { days, select } : undefined} />;
}

export function SavedLibraryPanel({ authEnabled = true, returnPath }: SavedLibraryPanelProps) {
  const city = useSelectedCity();
  const t = planCopy(useLocale());
  const {
    error, planStorageKey, live, favoriteVenueIds, favoriteVenues, isLibraryLoaded,
    isSignedIn, refreshLibrary, refreshIfStale, outingDate, savedEventIds, savedEvents, savedNotices,
  } = useUserLibrary();
  useEffect(() => { void refreshIfStale(); }, [refreshIfStale]);
  const queue = useRef(Promise.resolve());
  const [places, setPlaces] = useState(false);
  const initialDate = returnPath?.split("?date=")[1];
  const [day, setDay] = useState(initialDate);
  useEffect(() => { setDay(initialDate ?? lastOutingDate(planStorageKey)); }, [initialDate, planStorageKey]);
  const baseSavedEvents = useMemo(() => normalizeEvents(savedEvents), [savedEvents]);
  const guest = useGuestUpdates(baseSavedEvents, outingDate, isLibraryLoaded);
  const allUpcomingSavedEvents = useMemo(
    () => getUpcomingSavedEvents(guest.events, savedEventIds, outingDate).map(withDisplayTime),
    [savedEventIds, guest.events, outingDate],
  );
  // A day is shared in full, even if the last search was limited to a city.
  const savedEventGroups = useMemo(() => {
    const groups = groupSavedEvents(allUpcomingSavedEvents);
    for (const item of live.days) {
      if (item.date >= outingDate && !groups.some(g => g.date === item.date)) groups.push({ date: item.date, events: [] });
    }
    return groups.sort((a, b) => a.date.localeCompare(b.date));
  }, [allUpcomingSavedEvents, live.days, outingDate]);
  const favoriteVenueItems = useMemo<FavoriteVenueWithNextEvent[]>(() => {
    if (!places) return [];
    const venues = normalizeVenues(favoriteVenues).filter(venue => favoriteVenueIds.has(venue._id) &&
      matchesSavedCity({ venueLocation: venue.location, venueLatitude: venue.latitude, venueLongitude: venue.longitude }, city));
    const next = nextEventsByVenue(venues, allUpcomingSavedEvents, orderByTime);
    return venues.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }))
      .map(venue => ({ venue, nextEvent: next.get(venue._id) ?? null }));
  }, [places, favoriteVenueIds, favoriteVenues, city, allUpcomingSavedEvents]);

  if (!isLibraryLoaded) {
    return <LoadingCard />;
  }

  return (
    <section className={styles.library}>
      <header className={styles.top}>
        <h1><PublicText text={places ? "Places" : "Planner"} /></h1>
        <button className={styles.togglePlaces} type="button" onClick={() => setPlaces(!places)}>
          {places ? <><ArrowLeft size={16} aria-hidden/><PublicText text="Planner"/></> :
            <><Heart size={16} aria-hidden/><PublicText text="Places"/></>}
        </button>
      </header>
      {error && <p className={styles.note} role="alert">
        <PublicText text={error} /> <button className="underline" onClick={() => void refreshLibrary()} type="button">{t.retry}</button>
      </p>}
      {!places && <SavedUpdates guest={{ ...guest, events: guest.events.filter(event => matchesSavedCity(event, city)) }} notices={savedNotices} />}
      {!places ? (
        savedEventGroups.length ? <Schedule key={"schedule:" + planStorageKey} groups={savedEventGroups} day={day} setDay={setDay}/>
          : <EmptyState body={t.emptyEventsBody} cta={t.browse} href="/" title={t.emptyEvents}/>
      ) : favoriteVenueItems.length ? (
        <div>{Array.from({ length: Math.ceil(favoriteVenueItems.length / 4) }, (_, i) => {
          const items = favoriteVenueItems.slice(i * 4, i * 4 + 4);
          return <PlaceBatch key={[planStorageKey, outingDate, ...items.map(row => row.venue._id)].join(".")}
            items={items} today={outingDate} queue={queue}/>;
        })}</div>
      ) : favoriteVenueIds.size > 0 ? (
        <EmptyCity returnPath={returnPath} />
      ) : <EmptyState body={t.emptyPlacesBody} cta={t.browseVenues} href="/venues/directory" title={t.emptyPlaces}/>}
      {!places && planStorageKey && <RememberedGroups key={planStorageKey} storageKey={planStorageKey} />}
      {!places && !isSignedIn && !live.days.length && !savedEventGroups.length && <p className={styles.guest} data-guest-saved-notice="true">
        <PublicText text="Saved on this device. "/>
        {authEnabled && <Link href={"/sign-in?redirect_url=" + encodeURIComponent(returnPath ?? "/saved")}><PublicText text="Sign in to sync your saved events."/></Link>}
      </p>}
    </section>
  );
}
