import type { ReactNode } from "react";
import { EventPostButton } from "@/components/calendar/event-post-button";
import type { PlanEvent } from "@/lib/user-library/plan-events";

export function PlanPost({ event, className, children }: {
  event: PlanEvent; className: string; children?: ReactNode;
}) {
  return <EventPostButton eventId={event._id} title={event.title} venue={event.venue}
    venueId={event.venueId} venueLatitude={event.venueLatitude} venueLongitude={event.venueLongitude}
    date={event.date} time={event.timeStatus === "unknown" ? undefined : event.displayTimeLabel ?? event.time}
    snapshot={event} className={className}>{children ?? event.title}</EventPostButton>;
}
