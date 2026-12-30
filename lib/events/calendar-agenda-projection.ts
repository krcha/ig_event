import "server-only";
import { getEventTags } from "../taxonomy/event-categories";
import { DISCOVERY_CATEGORY_TONES, getEventDiscoveryTaxonomy } from "../taxonomy/event-discovery";
import { resolveEventTimePresentation } from "./event-time-presentation";
import { normalizeEventTime } from "./event-time";
import { getCalendarTimeBandKey } from "./calendar-time-bands";
import { getEventSessionLabel } from "./event-session";
import type { CalendarAgendaEvent, CalendarEventSummary } from "./calendar-agenda-types";
import type { OpenNowEventState } from "../venues/venue-open-now";

export function projectCalendarAgendaEvents(
  events: readonly CalendarEventSummary[],
  mobileOrder: ReadonlyMap<string, number>,
  states: ReadonlyMap<string, OpenNowEventState>,
  lateOutingDate?: string,
): CalendarAgendaEvent[] {
  return events.map(event => {
    const openNowState = states.get(event._id);
    const presentation = resolveEventTimePresentation(event, { inferEnd: !openNowState });
    const hours = presentation.kind === "unknown" ? presentation : resolveEventTimePresentation({
      date: lateOutingDate ?? event.date, venueHours: event.venueHours,
    });
    const time = presentation.kind === "event" ? normalizeEventTime(event.time) : undefined;
    const row = { ...event };
    delete row.description;
    delete row.venueHours;
    delete row.venueInstagramFollowerCount;
    const eventTaxonomy = getEventDiscoveryTaxonomy(event);
    return {
      ...row,
      eventTaxonomy,
      category: DISCOVERY_CATEGORY_TONES[eventTaxonomy.primaryCategory],
      tags: getEventTags(event),
      mobileOrder: mobileOrder.get(event._id) ?? 0,
      sessionLabel: getEventSessionLabel(event),
      venueHoursLabel: hours.venueHoursLabel ?? null,
      band: getCalendarTimeBandKey(event),
      presentation,
      timeParts: time ? {
        startLabel: event.displayTimeStart ?? time.startLabel,
        endLabel: event.displayTimeEnd ?? time.endLabel ?? presentation.endLabel,
      } : {},
      openNowState,
    };
  });
}
