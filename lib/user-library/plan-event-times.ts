import { resolveEventTimeDisplay, type EventTimeDisplayInput } from "../events/event-time";
import { reviewedEventHours } from "../events/reviewed-event-hours";
import { reviewedClosingHour } from "../events/reviewed-cultural-programmes";
import { getVenueHoursWindowsForDate, type VenueHoursCacheFields } from "../venues/venue-hours-cache";
import { getVenueClosingForEventStart } from "../venues/venue-open-now";

const hour = (value: number) => String(value % 24).padStart(2, "0") + ":00";

// Never turn operating hours into an advertised performance time.
export function planEventTimes(event: EventTimeDisplayInput & { _id: string; venueId?: string; title: string }, venue?: VenueHoursCacheFields): {
  displayTimeStart?: string; displayTimeEnd?: string; routeStart?: string; routeEnd?: string;
} {
  const { startLabel, endLabel } = resolveEventTimeDisplay(event);
  const announced = { displayTimeStart: startLabel, displayTimeEnd: endLabel };
  if (startLabel && endLabel) return announced;
  const night = reviewedEventHours(event, event.date);
  const closing = night?.nextDayClosingHour ?? reviewedClosingHour(event.venueId, event.date, event.title);
  const opening = night?.openingHour;
  const hours = getVenueHoursWindowsForDate(venue, event.date);
  // For split shifts prefer the evening shift. A start explicitly announced
  // outside a regular shift must not inherit that shift's closing time.
  const shift = hours.status === "open" ? hours.windows.filter(w => w.start !== w.end)
    .sort((a, b) => b.start.localeCompare(a.start))[0] : undefined;
  const fallback = opening !== undefined ? hour(opening) : shift?.start;
  const start = startLabel ?? (!endLabel ? fallback : undefined);
  const end = closing !== undefined ? hour(closing) :
    start && venue?.hoursJson ? getVenueClosingForEventStart({ date: event.date, startTime: start, venueHours: venue })?.time : undefined;
  const contradictory = !!start && !!end && start > end && end >= "07:00";
  return {
    ...announced,
    routeStart: !startLabel && !contradictory ? start : undefined,
    routeEnd: !endLabel && !contradictory ? end : undefined,
  };
}
