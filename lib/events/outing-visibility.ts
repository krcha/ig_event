import { addDaysToDateKey, getNightlifeDefaultDateKey } from "./nightlife-date.ts";
import { getCalendarTimeBandKey, type CalendarTimeBandEvent } from "./calendar-time-bands.ts";
import {
  getLateOutingSchedule,
  getOpenNowEventWindow,
  getOutingVenueIntervals,
  getProgrammeInterval,
  matchesOpenNowEvent,
} from "../venues/venue-open-now.ts";
import type { VenueHoursCacheFields } from "../venues/venue-hours-cache.ts";

type OutingEvent = CalendarTimeBandEvent & {
  date: string;
  displayTimeEnd?: string | null;
  venueHours?: VenueHoursCacheFields | null;
};

export type OutingMode = "day" | "today" | "late" | "all" | "now";
const HOUR = 60 * 60_000;

export function getOutingView(now: number, date?: string, open?: string) {
  const todayDate = getNightlifeDefaultDateKey(new Date(now));
  const selectedDate = open === "now" ? todayDate : date ?? todayDate;
  const schedule = getLateOutingSchedule(now);
  const hoursMode: OutingMode = open === "now" ? "now"
    : selectedDate !== todayDate ? "day"
    : open === "all" ? "all"
    : schedule.active ? "late" : "today";
  const eventWindow = hoursMode === "now" ? getOpenNowEventWindow(now) : {
    fromDate: selectedDate,
    beforeDate: addDaysToDateKey(selectedDate, hoursMode === "late" ? 2 : 1),
  };
  return { now, selectedDate, todayDate, hoursMode, eventWindow,
    venueCutoff: schedule.venueCutoff, refreshAt: schedule.refreshAt };
}

type View = ReturnType<typeof getOutingView>;
type Shifts = ReturnType<typeof getOutingVenueIntervals>;

function programmeFor(event: OutingEvent) {
  if (event.timeStatus === "unknown") return;
  const time = event.displayTimeStart && event.displayTimeEnd
    ? `${event.displayTimeStart}–${event.displayTimeEnd}`
    : event.time ?? event.displayTimeStart ?? undefined;
  return getProgrammeInterval({ date: event.date, time });
}

// Both pages filter the same public records before counting, grouping or
// projecting them. Only a change in membership requires a scheduled refresh.
export function selectOutingEvents<T extends OutingEvent>(events: readonly T[], view: View) {
  const { now, selectedDate, hoursMode } = view;
  const shiftsBySchedule = new Map<string, Shifts>();
  let refreshAt = view.refreshAt;
  function schedule(at: number) {
    if (at > now && (refreshAt === null || at < refreshAt)) refreshAt = at;
  }

  const visible = events.filter(event => {
    if (event.date < view.eventWindow.fromDate || event.date >= view.eventWindow.beforeDate) return false;
    if (hoursMode === "day" || hoursMode === "all") return event.date === selectedDate;
    const programme = programmeFor(event);
    if ((programme?.outing ?? event.date) !== selectedDate) return false;
    if (hoursMode === "late" && getCalendarTimeBandKey(event) === "daytime" && !programme?.end) return false;
    if (hoursMode === "now" && !matchesOpenNowEvent(event, now)) return false;

    const hours = event.venueHours;
    const key = JSON.stringify([hours?.hoursSource, hours?.hoursTimezone, hours?.hoursJson]);
    if (!shiftsBySchedule.has(key)) {
      shiftsBySchedule.set(key, getOutingVenueIntervals(hours, selectedDate, now));
    }
    const shifts = shiftsBySchedule.get(key);
    // A future show belongs to its own shift, not a lunch service ending now.
    const anchor = programme?.start ?? now;
    const shift = shifts?.find(({ end }) => end > anchor);
    if (shifts && !shift) return false;
    if (shift && programme?.end !== undefined && programme.end <= shift.start) return false;
    if (hoursMode === "now" && shift && shift.start > now) return false;

    const end = Math.min(programme?.end ?? Infinity, shift?.end ?? Infinity);
    // Keep unannounced listings during the day. At night require at least
    // one known end, without treating the venue's close as a programme time.
    if (!Number.isFinite(end)) return hoursMode !== "late";
    const hideAt = end - HOUR;
    // The 01:01 cutoff applies to the venue only. Programme endings
    // always use the rolling hour, even during the late outing.
    const closesEarly = shift && view.venueCutoff !== null && shift.end <= view.venueCutoff;
    if (closesEarly || hideAt <= now) {
      if (!programme && shift && shifts && shifts.length > 1) schedule(shift.end);
      return false;
    }
    schedule(hideAt);
    return true;
  });
  return { events: visible, refreshAt: hoursMode === "now" ? null : refreshAt };
}
