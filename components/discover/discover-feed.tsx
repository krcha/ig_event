"use client";

import { OpenNowFilter, type OpenNowFilterProps } from "@/components/calendar/open-now-filter";
import { OpenNowStatus } from "@/components/events/open-now-status";
import { LiveDayIndicator } from "@/components/events/live-day-indicator";
import type { CityFilter } from "@/lib/events/event-city";
import { useTaste } from "@/components/providers/taste-provider";
import { discoverDeck } from "@/lib/taste/deck";
import { PublicText, LocalizedElement, PublicDate } from "@/components/i18n/public-text";
import { useLocale } from "@/i18n/client";
import { eventNoun } from "@/lib/i18n/display";


import { LocalizedLink as Link } from "@/components/i18n/public-text";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ExternalLink, Instagram, Search, Sparkles } from "lucide-react";
import {
  EventCategoryPill,
  EventDayPeriodChip,
  EventPriceChip,
} from "@/components/events/event-meta";
import { SaveEventButton } from "@/components/events/save-event-button";
import { resolveEventTimeDisplay, type EventDayPeriod, type EventTimeStatus } from "@/lib/events/event-time";
import { getEventSessionLabel } from "@/lib/events/event-session";
import type { VenueHoursCacheFields } from "@/lib/venues/venue-hours-cache";
import { EventZekaMark } from "@/components/brand/event-zeka-brand";
import { ResponsiveEventImage } from "@/components/events/responsive-event-image";
import { getDiscoverImageVersion } from "@/lib/discover/discover-image-source";
import { sortDiscoverByDistance } from "@/lib/discover/distance-sort";
import type { PublicEventPostPreview } from "@/lib/events/public-event-post";
import type { EventPrimaryCategory } from "@/lib/taxonomy/event-categories";
import { useUserLocation } from "@/components/travel/user-location";
import styles from "./desktop-discover.module.css";

export type DiscoverFeedEvent = {
  _id: string;
  keys?: string[];
  outingDate?: string;
  popularity?: number;
  artists: string[];
  date: string;
  description?: string;
  displayTimeLabel?: string;
  timeStatus?: EventTimeStatus;
  eventType: string;
  imageUrl?: string;
  imageStorageId?: string;
  instagramHandle?: string;
  instagramPostId?: string;
  instagramPostUrl?: string;
  sourceCaption?: string;
  sourcePostedAt?: string;
  ticketPrice?: string;
  time?: string;
  title: string;
  venue: string;
  venueLatitude?: number;
  venueLongitude?: number;
  venueId?: string;
  venueHours?: VenueHoursCacheFields;
  updatedAt?: number;
  captionDeferred?: true;
  primaryCategory?: EventPrimaryCategory;
  sessionLabel?: string;
};

export type DiscoverDateTab = {
  active: boolean;
  href: string;
  label: string;
  sublabel: string;
};

type DiscoverPagination = {
  currentPage: number;
  firstEventNumber: number;
  lastEventNumber: number;
  nextHref?: string;
  previousHref?: string;
  totalEvents: number;
  totalPages: number;
};

type DiscoverFeedProps = {
  city: CityFilter;
  dateTabs: DiscoverDateTab[];
  error?: string;
  events: DiscoverFeedEvent[];
  distanceEvents?: DiscoverFeedEvent[];
  introduction: string;
  pagination: DiscoverPagination;
  revision: string;
  selectedDate: string;
  hoursFilter: OpenNowFilterProps;
  possibleEventIds: string[];
  subline: string;
};

type DiscoverBatchResponse = {
  date?: string;
  events?: DiscoverFeedEvent[];
  hasMore?: boolean;
  nextCursor?: string | null;
};

function getResolvedTime(event: DiscoverFeedEvent): {
  dayPeriod: EventDayPeriod;
  label: string;
} {
  const displayTime = resolveEventTimeDisplay(event);
  return {
    dayPeriod: displayTime.dayPeriod,
    label: event.displayTimeLabel ?? displayTime.label,
  };
}

function getInstagramHandleLabel(event: DiscoverFeedEvent): string {
  const handle = event.instagramHandle?.replace(/^@/, "").trim();
  if (handle) {
    return `@${handle}`;
  }
  return event.venue;
}

function getStableImageUrl(event: DiscoverFeedEvent): string | null {
  return event.imageUrl?.startsWith("/api/discover/images/") ? event.imageUrl : null;
}

function EventMetaChips({ event }: { event: DiscoverFeedEvent }) {
  const time = getResolvedTime(event);

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      <EventCategoryPill className="flex-none" event={event} category={event.primaryCategory} />
      <EventDayPeriodChip className="flex-none" value={time.dayPeriod} />
      <EventPriceChip className="flex-none" value={event.ticketPrice} />
    </div>
  );
}

function getInstagramCaption(event: DiscoverFeedEvent): string | null {
  return event.sourceCaption?.trim() || null;
}

function DiscoverPost({ event, possible }: { event: DiscoverFeedEvent; possible: boolean }) {
  const [imageFailed, setImageFailed] = useState(false);
  const [inspected,setInspected] = useState(false);
  const [originalPost,setOriginalPost] = useState<PublicEventPostPreview|null>(null);
  useEffect(()=>{
    if (!inspected || !event.captionDeferred) return;
    const controller = new AbortController();
    void fetch(`/api/events/${encodeURIComponent(event._id)}/post`,{cache:"no-store",signal:controller.signal})
      .then(async response=>{
        if (!response.ok) return;
        const post = await response.json() as PublicEventPostPreview;
        if (!controller.signal.aborted && post.eventId === event._id) setOriginalPost(post);
      }).catch(()=>{});
    return ()=>controller.abort();
  },[event._id,event.captionDeferred,inspected]);
  const time = getResolvedTime(event);
  const handleLabel = getInstagramHandleLabel(event);
  const instagramCaption = originalPost?.captionSource === "instagram" ? originalPost.caption : getInstagramCaption(event);
  const imageUrl = getStableImageUrl(event);
  const sessionLabel = event.sessionLabel ?? getEventSessionLabel(event);

  return (
    <article className={styles.post} data-discover-post="true" aria-label={event.title} onFocus={()=>setInspected(true)} onPointerEnter={()=>setInspected(true)}>
      <Link aria-label={`Open details for ${event.title}`} className={styles.posterLink} href={`/events/${event._id}`} prefetch={false}>
        {imageUrl && !imageFailed ? <ResponsiveEventImage alt={event.title} className={styles.poster} data-discover-image-source="event-proxy" fill loading="lazy" media="(min-width: 48rem)" onError={() => setImageFailed(true)} sizes="(max-width: 1024px) 25vw, (max-width: 1536px) 24vw, 350px" src={imageUrl} version={getDiscoverImageVersion(event)} /> : <span className={styles.missingImage}><Sparkles aria-hidden="true" size={30} /><span>{event.title}</span><span><PublicText text={imageFailed ? "Poster unavailable." : "Image pending for this post."} /></span></span>}
        <div className={styles.overlay} data-discover-hover-details="true">
          <div className={styles.eventInfo}>
            <span className={styles.eventTime}><PublicDate value={event.date} options={{ day: "numeric", month: "short", weekday: "short" }} /> · <PublicText text={time.label} /></span>
            <h2>{event.title}</h2>
            {sessionLabel ? <p className={styles.sessionLabel}>{sessionLabel}</p> : null}
            <p className={styles.eventVenue}>{event.venue}</p>
            {possible ? <OpenNowStatus eventId={event._id} state="possible" /> : null}
            <EventMetaChips event={event} />
            {instagramCaption ? <p className={styles.caption} data-discover-caption-source="instagram" lang="und">{instagramCaption}</p> : <p className={styles.caption} data-discover-caption-source="missing">{handleLabel}<PublicText text={" · caption unavailable from Instagram"} /></p>}
            <span className={styles.openDetails}><PublicText text={"Event details "} /><ExternalLink aria-hidden="true" size={14} /></span>
          </div>
        </div>
      </Link>
      <div className={styles.saveAction} data-discover-save-action="true"><SaveEventButton eventId={event._id} event={event} eventTitle={event.title} variant="icon" /></div>
      {event.instagramPostUrl ? <LocalizedElement as="a" aria-label={`Open ${event.title} on Instagram`} className={styles.sourceAction} href={event.instagramPostUrl} rel="noreferrer" target="_blank"><Instagram aria-hidden="true" size={16} /></LocalizedElement> : null}
    </article>
  );
}

function EmptyDiscoverState({ error }: { error?: string }) {
  return (
    <section className="rounded-[1.25rem] border border-dashed border-border/80 bg-card/70 px-4 py-10 text-center sm:px-6">
      <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-white/[0.04] text-primary">
        <Sparkles className="h-6 w-6" />
      </div>
      <h2 className="mt-4 text-lg font-semibold text-foreground">
        <PublicText text={error ? "Events could not load" : "No events for this date"} />
      </h2>
      <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-muted-foreground">
        {error ?? "Try another date or browse the calendar."}
      </p>
    </section>
  );
}

export function DesktopDiscoverFeed({
  city,
  dateTabs,
  error,
  events,
  distanceEvents = [],
  introduction,
  pagination,
  revision,
  selectedDate,
  hoursFilter,
  possibleEventIds,
  subline,
}: DiscoverFeedProps) {
  const locale = useLocale();
  const location = useUserLocation();
  const possible = useMemo(() => new Set(possibleEventIds), [possibleEventIds]);
  const open = hoursFilter.active ? "now" : "all";
  const [sort,setSort] = useState<"recommended"|"distance">("recommended");
  const {memory,ready}=useTaste();
  const order=useRef<string[]>([]);
  const [visibleEvents, setVisibleEvents] = useState(events);
  const [nextCursor, setNextCursor] = useState<string | null>(events.at(-1)?._id ?? null);
  const [hasMore, setHasMore] = useState(Boolean(pagination.nextHref && events.length > 0));
  const [nextPage, setNextPage] = useState(pagination.currentPage + 1);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<{ message: string; reload: boolean } | null>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const inFlight = useRef(false);
  const distanceOrigin = sort === "distance" ? location.position : null;
  const displayedEvents = useMemo(()=>{
    if (!distanceOrigin) {
      if (!ready || sort==="distance") return visibleEvents;
      const byId=new Map(visibleEvents.map(event=>[event._id,event]));
      const previous=order.current.flatMap(id=>byId.has(id)?[byId.get(id)!]:[]);
      const used=new Set(order.current);
      return [...previous,...discoverDeck(visibleEvents.filter(e=>!used.has(e._id)),memory,Date.now(),undefined,previous.length,previous.at(-1))];
    }
    const loaded = new Map(visibleEvents.map(event=>[event._id,event]));
    const complete = distanceEvents.length ? distanceEvents.map(event=>loaded.get(event._id) ?? event) : visibleEvents;
    return sortDiscoverByDistance(complete,distanceOrigin);
  },[distanceEvents,distanceOrigin,visibleEvents,ready,memory,sort]);
  useEffect(()=>{
    if(!ready) order.current=[];
    else if(sort==="recommended")order.current=displayedEvents.map(e=>e._id);
  },[displayedEvents,ready,sort]);
  const hasEvents = displayedEvents.length > 0;
  const fallbackHref = `/discover?city=${city}&date=${encodeURIComponent(selectedDate)}&open=${open}&page=${nextPage}`;
  const reloadHref = `/discover?city=${city}&date=${encodeURIComponent(selectedDate)}&open=${open}`;

  const loadMore = useCallback(async () => {
    if (!hasMore || !nextCursor || inFlight.current) {
      return;
    }

    inFlight.current = true;
    setLoading(true);
    setLoadError(null);
    try {
      const query = new URLSearchParams({ city, date: selectedDate, open, after: nextCursor, revision });
      const response = await fetch(`/api/discover/posts?${query}`, { cache: "no-store" });
      const batch = (await response.json()) as DiscoverBatchResponse;
      if (!response.ok) {
        if (response.status === 409) {
          setLoadError({ message: "The feed changed. Reload this day to continue.", reload: true });
          return;
        }
        throw new Error("Could not load more posts.");
      }
      if (
        batch.date !== selectedDate ||
        !Array.isArray(batch.events) ||
        typeof batch.hasMore !== "boolean" ||
        (batch.hasMore && batch.events.length === 0) ||
        (batch.hasMore && (!batch.nextCursor || batch.nextCursor === nextCursor))
      ) {
        throw new Error("Could not load more posts.");
      }

      const incomingEvents = batch.events;
      setVisibleEvents((previous) => {
        const seen = new Set(previous.map((event) => event._id));
        return [...previous, ...incomingEvents.filter((event) => !seen.has(event._id))];
      });
      setNextCursor(batch.nextCursor ?? null);
      setHasMore(batch.hasMore);
      setNextPage((page) => page + 1);
    } catch (caught) {
      setLoadError({
        message: caught instanceof Error ? caught.message : "Could not load more posts.",
        reload: false,
      });
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  }, [city, hasMore, nextCursor, open, revision, selectedDate]);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (distanceOrigin || !sentinel || !hasMore || loadError || typeof IntersectionObserver === "undefined") {
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          void loadMore();
        }
      },
      { rootMargin: "600px 0px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [distanceOrigin, hasMore, loadError, loadMore]);

  return (
    <main className="app-page app-page-wide gap-3 sm:gap-4" data-discover-feed="instagram-profile">
      <div className="mx-auto flex w-full max-w-[88rem] flex-col gap-3 sm:gap-4">
        <header>
          <div className={styles.profile}>
            <div className={styles.avatar}><EventZekaMark /></div>
            <div className={styles.profileCopy}>
              <div className={styles.profileTitle}>
                <h1><PublicText text={city === "belgrade" ? "Discover Belgrade" : "Discover"} /></h1>
                <span className={styles.count}><strong>{pagination.totalEvents}</strong>{" "}{eventNoun(locale, pagination.totalEvents)}</span>
                <LiveDayIndicator date={selectedDate} />
              </div>
              <p className={styles.subline}>{subline}</p>
              <p className={styles.intro}>{introduction}</p>
            </div>
            <Link aria-label="Search events" className={styles.search} href={`/?city=${city}&open=${open}`}><Search aria-hidden="true" size={18} /></Link>
          </div>
          <div className={styles.controls}>
            <LocalizedElement as="nav" aria-label="Discover dates" className={styles.dates}>
              {dateTabs.map(tab => <LocalizedElement as="a" aria-current={tab.active ? "date" : undefined} className={styles.date} href={tab.href} key={tab.href}><strong><PublicText text={tab.label} /></strong><span><PublicText text={tab.sublabel} /></span></LocalizedElement>)}
            </LocalizedElement>
            <OpenNowFilter {...hoursFilter} appearance="discover" />
            <label className={styles.sort}><span className="sr-only"><PublicText text="Sortiranje događaja" /></span>
              <LocalizedElement as="select" aria-label="Sortiranje događaja" data-discover-sort="true" value={sort} onChange={event=>{const next=event.target.value as "recommended"|"distance";setSort(next);if(next==="distance" && !location.position)location.requestLocation();}}>
                <option value="recommended"><PublicText text="Preporučeno" /></option>
                <option value="distance"><PublicText text="Udaljeno od mene" /></option>
              </LocalizedElement>
            </label>
          </div>
          {sort === "distance" && location.status === "loading" ? <p className={styles.locationStatus} role="status"><PublicText text="Tražimo tvoju lokaciju…" /></p> : null}
          {sort === "distance" && location.status === "error" ? <div className={styles.locationStatus} role="status"><span>{location.error}</span><button onClick={location.requestLocation} type="button"><PublicText text="Pokušaj ponovo" /></button></div> : null}
        </header>

        <section
          className={styles.grid}
          data-discover-post-grid="true"
        >
          {displayedEvents.map((event) => (
            <DiscoverPost event={event} key={event._id} possible={possible.has(event._id)} />
          ))}
        </section>
        {hasMore && !distanceOrigin ? (
          <div
            className="mx-auto flex w-full max-w-[38rem] flex-col items-center gap-2 py-3 lg:max-w-none"
            data-discover-pagination="infinite"
            ref={sentinelRef}
          >
            {loading ? (
              <p aria-live="polite" className="text-xs text-muted-foreground"><PublicText text={"Loading more posts…"} /></p>
            ) : loadError ? (
              <div className="flex flex-col items-center gap-2 text-center">
                <p aria-live="polite" className="text-xs text-muted-foreground"><PublicText text={loadError.message} /></p>
                {loadError.reload ? (
                  <LocalizedElement as="a" className="button-secondary min-h-10 px-4 py-0" href={reloadHref}><PublicText text={"Reload this day"} /></LocalizedElement>
                ) : (
                  <>
                    <button className="button-secondary min-h-10 px-4 py-0" onClick={() => void loadMore()} type="button"><PublicText text={"Retry"} /></button>
                    <LocalizedElement as="a" className="text-xs text-primary underline" href={fallbackHref}><PublicText text={"Open next page"} /></LocalizedElement>
                  </>
                )}
              </div>
            ) : (
              <LocalizedElement as="a" className="button-secondary min-h-10 px-4 py-0" href={fallbackHref}><PublicText text={"More picks"} /></LocalizedElement>
            )}
          </div>
        ) : null}
        {pagination.previousHref ? (
          <LocalizedElement as="a" className="sr-only focus:not-sr-only" href={pagination.previousHref}><PublicText text={"Previous page"} /></LocalizedElement>
        ) : null}
        {!hasEvents || error ? <EmptyDiscoverState error={error} /> : null}
      </div>
    </main>
  );
}
