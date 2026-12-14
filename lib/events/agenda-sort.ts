import { getTimeBandForMinutes } from "./calendar-time-bands";
import { getEventTimeSortMinutes } from "./event-time";
import type { CalendarEventSummary } from "./calendar-agenda-types";
import { AGENDA_BAND_ORDER, type AgendaSortMode } from "./agenda-sort-options";
import { isCoordinates, type Coordinates } from "../travel/location";
import { sortByVenueDistance } from "./venue-distance";
export { normalizeAgendaSortMode } from "./agenda-sort-options";

const collator = new Intl.Collator("sr-Latn", { sensitivity: "base", numeric: true });

export function sortAgendaEvents<T extends CalendarEventSummary>(events: readonly T[], mode: AgendaSortMode, origin?: Coordinates | null): T[] {
  if (mode === "title" || mode === "venue") {
    return [...events].sort((a, b) => collator.compare(a[mode], b[mode]));
  }
  if (mode === "distance" && isCoordinates(origin)) {
    return sortByVenueDistance(events, origin, event => event);
  }
  const order = AGENDA_BAND_ORDER[mode === "late" ? "late" : "time"];
  const direction = mode === "late" ? -1 : 1;
  return events.map(event => {
    const minutes = event.timeStatus === "unknown" ? null : getEventTimeSortMinutes(event.displayTimeStart ?? event.time);
    return { event, rank: order.indexOf(getTimeBandForMinutes(minutes)), minutes: minutes ?? 0 };
  }).sort((a, b) => a.rank - b.rank || direction * (a.minutes - b.minutes))
    .map(({ event }) => event);
}
