"use client";

import { Bookmark, ChevronRight, Users } from "lucide-react";
import { useMemo } from "react";
import { EventPostButton } from "@/components/calendar/event-post-button";
import { ResponsiveEventImage } from "@/components/events/responsive-event-image";
import { SaveEventButton } from "@/components/events/save-event-button";
import { LocalizedLink as Link } from "@/components/i18n/public-text";
import { useUserLibrary } from "@/components/providers/user-library-provider";
import { useGuestUpdates } from "@/components/saved/saved-updates";
import { FavoriteVenueButton } from "@/components/venues/favorite-venue-button";
import { useLocale } from "@/i18n/client";
import { formatPublicDate } from "@/lib/i18n/display";
import { getDisplayEventTime } from "@/lib/events/event-time";
import { dayHref, orderByTime } from "@/lib/user-library/day-plan";
import { planCopy } from "@/lib/user-library/plan-copy";
import type { ProfileEvent, ProfileVenue } from "@/lib/user-library/people";
import { profileCopy } from "./profile-copy";
import styles from "./profile.module.css";

export function EventRows({ events, gallery = false }: { events: ProfileEvent[]; gallery?: boolean }) {
  const locale = useLocale();
  return <ul className={gallery ? styles.gallery : undefined}>{[...events].sort(orderByTime).map(row => {
    const time = row.timeStatus === "unknown" ? undefined : row.displayTimeLabel ?? getDisplayEventTime(row.time);
    // The grid shows the start only. The full range is available in the post.
    const label = gallery ? time?.replace(/^(\d{1,2}:\d{2})[–-]\d{1,2}:\d{2}$/, "$1") : time;
    return <li key={row._id} className={styles.row}>
      <EventPostButton className={styles.item} snapshot={row} eventId={row._id} title={row.title} date={row.date} venue={row.venue}
        venueId={row.venueId} venueLatitude={row.venueLatitude ?? undefined} venueLongitude={row.venueLongitude ?? undefined} time={time}>
        <span className={styles.poster}>
          <Bookmark size={20} aria-hidden />
          <ResponsiveEventImage alt="" fill sizes={gallery ? "(max-width: 704px) 32vw, 216px" : "56px"} maxWidth={gallery ? 384 : 192} src={"/api/discover/images/" + encodeURIComponent(row._id)}
            onError={event => { event.currentTarget.hidden = true; }} />
        </span>
        <span className={styles.description}>
          <time dateTime={row.date}>{formatPublicDate(locale, row.date, { weekday: gallery ? undefined : "short", day: "numeric", month: "short" })}{label && " · " + label}</time>
          {gallery ? <><strong>{row.venue}</strong><span>{row.title}</span></> : <><strong>{row.title}</strong><span>{row.venue}</span></>}
        </span>
      </EventPostButton>
      {!gallery && <SaveEventButton variant="icon" eventId={row._id} eventTitle={row.title} event={row} />}
    </li>;
  })}</ul>;
}

export function VenueRows({ venues }: { venues: ProfileVenue[] }) {
  const { isSignedIn } = useUserLibrary();
  return <ul>{venues.map(row => <li key={row._id} className={styles.row}>
    <Link className={styles.item} href={"/venues/" + row._id} prefetch={false}>
      <span aria-hidden className={styles.initial}>{row.name.slice(0, 2).toUpperCase()}</span>
      <span className={styles.description}><strong>{row.name}</strong>{row.location && <span>{row.location}</span>}</span>
    </Link>
    {isSignedIn && <FavoriteVenueButton venueId={row._id} venueName={row.name} variant="icon" />}
  </li>)}</ul>;
}

export function MyLibrary({ venues = false, gallery = false }: { venues?: boolean; gallery?: boolean }) {
  const locale = useLocale();
  const t = profileCopy(locale);
  const p = planCopy(locale);
  const lib = useUserLibrary();
  const saved = useMemo(() => lib.savedEvents.filter((row): row is ProfileEvent =>
    Boolean(row.title && row.venue && row.date && row.date >= lib.outingDate && row.eventType &&
      (!row.status || row.status === "approved") && lib.savedEventIds.has(row._id))),
    [lib.savedEvents, lib.savedEventIds, lib.outingDate]);
  const updates = useGuestUpdates(saved, lib.outingDate, !venues && !lib.isSignedIn && lib.isLibraryLoaded);
  const places = lib.favoriteVenues.filter((row): row is ProfileVenue => Boolean(row.name && lib.favoriteVenueIds.has(row._id)));
  const groups = lib.live.days.filter(day => day.date >= lib.outingDate).sort((a,b) => a.date.localeCompare(b.date));
  const events = updates.events.filter(row => row.date >= lib.outingDate);
  const empty = venues ? !places.length : !events.length && !groups.length;
  if (!lib.isLibraryLoaded) return <div className={styles.skeleton} aria-busy="true" />;
  return <>
    {(lib.error || updates.failed) && <p role="alert">{t("failed")} <button className={styles.link} onClick={lib.error ? lib.refreshLibrary : updates.retry}>{p.retry}</button></p>}
    {empty ? <div className={styles.empty}>
      <h2>{venues ? p.emptyPlaces : p.emptyEvents}</h2>
      {!venues && <p>{p.emptyEventsBody}</p>}
      <Link className={styles.link} href={venues ? "/venues/directory" : "/"}>{venues ? p.browseVenues : p.browse} <ChevronRight size={16} /></Link>
    </div> : venues ? <VenueRows venues={places} /> : <>
      {!gallery && <div className={styles.section}><h2>{t("upcoming")}</h2>
        <Link className={styles.link} href="/saved">{t("planner")} <ChevronRight size={16} /></Link></div>}
      {groups.map(day => <a key={day.token} className={styles.group} href={dayHref(locale,day)}>
        <Users aria-hidden size={18}/>{p.together} · {formatPublicDate(locale, day.date, { month:"short", day:"numeric" })}<ChevronRight size={16}/></a>)}
      <EventRows events={events} gallery={gallery} />
    </>}
  </>;
}
