"use client";

import { CalendarDays } from "lucide-react";
import { ResponsiveEventImage } from "@/components/events/responsive-event-image";
import { LocalizedLink as Link } from "@/components/i18n/public-text";
import { useLocale } from "@/i18n/client";
import { getDisplayEventTime, normalizeEventTime } from "@/lib/events/event-time";
import { planCopy } from "@/lib/user-library/plan-copy";
import { cn } from "@/lib/utils";
import type { SavedLibraryEvent } from "./saved-library-panel";
import styles from "./plans.module.css";
import { EventMetaRow } from "@/components/events/event-meta";
import { EventSessionLabel } from "@/components/events/event-session-label";
import { SaveEventButton } from "@/components/events/save-event-button";
import { PlanPost } from "./plan-post";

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

function getResolvedTimeParts(event: SavedLibraryEvent) {
  if (event.displayTimeStart || event.displayTimeEnd) {
    return {
      allDay: false,
      endLabel: event.displayTimeEnd,
      startLabel: event.displayTimeStart,
    };
  }

  return normalizeEventTime(event.time);
}

export function ScheduleRow({ event, readOnly, included, children }: {
  event: SavedLibraryEvent; readOnly: boolean; included?: boolean; children?: React.ReactNode;
}) {
  const t = planCopy(useLocale());
  const parts = getResolvedTimeParts(event);
  const start = event.timeStatus === "unknown" ? undefined : parts.startLabel;
  const end = event.timeStatus === "unknown" ? undefined : parts.endLabel;
  const other = !start && !end && event.timeStatus !== "unknown" ? event.displayTimeLabel ?? getDisplayEventTime(event.time) : undefined;
  return <li className={styles.row} data-on-route={included}>
    <div className={styles.time}>
      <span>{start || (end ? "–" + end : "—")}</span>{start && end && <small>{end}</small>}
    </div>
    <div className={styles.info}>
      <PlanPost event={event} className={styles.eventTitle}>
        <span className={styles.poster} aria-hidden>
          <CalendarDays size={19}/>
          <ResponsiveEventImage src={"/api/discover/images/" + encodeURIComponent(event._id)}
            fill maxWidth={192} sizes="60px" alt="" onError={e => { e.currentTarget.hidden = true; }}/>
        </span>
        {event.title}
      </PlanPost>
      <EventSessionLabel event={event}/>
      <div className={styles.venue}>
        <span><VenueNameLink event={event}/></span>
        <EventMetaRow event={event}/>
      </div>
      {!children && event.venueLocation && event.venueLocation !== event.venue &&
        <p className={cn(styles.address, styles.scheduleAddress)}>{event.venueLocation}</p>}
      {!start && !end && <p className={styles.address}>{other || t.noTime}</p>}
      {event.reviewedNotice && <p className={styles.note}>{event.reviewedNotice}</p>}
    </div>
    {!readOnly && <div className={styles.rowAction}>
      <SaveEventButton defaultSaved eventId={event._id} event={event} eventTitle={event.title} variant="icon" inSchedule />
    </div>}
    {children && <div className={styles.poll}>{children}</div>}
  </li>;
}
