import { getTimeBandForMinutes } from "./calendar-time-bands";
import { getEventTimeSortMinutes } from "./event-time";
import type { CalendarEventSummary } from "./calendar-agenda-types";
import { AGENDA_BAND_ORDER, type AgendaSortMode } from "./agenda-sort-options";
import { isCoordinates, type Coordinates } from "../travel/location";
import { sortByVenueDistance } from "./venue-distance";
export { normalizeAgendaSortMode } from "./agenda-sort-options";

const collator = new Intl.Collator("sr-Latn", { sensitivity: "base", numeric: true });

export function sortAgendaEvents<T extends CalendarEventSummary>(events: readonly T[], mode: AgendaSortMode, origin?: Coordinates | null): T[] {
  if (mode === "venue") {
    return [...events].sort((a, b) => collator.compare(a.venue, b.venue));
  }
  if (mode === "distance" && isCoordinates(origin)) {
    return sortByVenueDistance(events, origin, event => event);
  }
  return events.map(event => {
    const minutes = event.timeStatus === "unknown" ? null : getEventTimeSortMinutes(event.displayTimeStart ?? event.time);
    const followers = mode === "popularity" ? instagramFollowerRank(event.venueInstagramFollowerCount) : 0;
    return { event, followers, rank: AGENDA_BAND_ORDER.indexOf(getTimeBandForMinutes(minutes)), minutes: minutes ?? 0 };
  }).sort((a, b) => b.followers - a.followers || a.rank - b.rank || a.minutes - b.minutes)
    .map(({ event }) => event);
}

function instagramFollowerRank(count: number | undefined): number {
  return typeof count === "number" && Number.isSafeInteger(count) && count >= 0 ? count : -1;
}
