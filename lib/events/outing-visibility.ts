import { addDaysToDateKey, getNightlifeDefaultDateKey } from "./nightlife-date.ts";
import {
  createOpenNowFilter,
  getLateOutingSchedule,
  getOutingProgramme,
  type OpenNowEventState,
} from "../venues/venue-open-now.ts";
import type { EventTimeDisplayInput } from "./event-time.ts";

type OutingEvent = EventTimeDisplayInput & { _id?: string };
export type OutingMode = "day" | "all" | "now" | "late";

export function getOutingView(now: number, date?: string, open?: string) {
  const todayDate = getNightlifeDefaultDateKey(new Date(now));
  const selectedDate = open === "now" ? todayDate : date ?? todayDate;
  const schedule = getLateOutingSchedule(now);
  const overnight = selectedDate === todayDate && schedule.active;
  const hoursMode: OutingMode = selectedDate !== todayDate ? "day"
    : open === "all" ? "all"
    : overnight ? "late" : "now";
  const openNowActive = hoursMode === "now" || hoursMode === "late";
  const cutoff = Math.max(now, schedule.venueCutoff ?? now);
  // Before midnight we already need the following morning's starts. Turning
  // the filter off must not lose them or pull in the following evening.
  const eventWindow = {
    fromDate: selectedDate,
    beforeDate: addDaysToDateKey(selectedDate, overnight ? 2 : 1),
  };
  const refreshAt = cutoff > now ? cutoff : schedule.refreshAt;
  return { now, selectedDate, todayDate, hoursMode, openNowActive, cutoff, eventWindow, refreshAt };
}

// The calendar, map and Discover filter before counting, grouping or paging.
export function selectOutingEvents<T extends OutingEvent>(events: readonly T[], view: ReturnType<typeof getOutingView>) {
  const { now, selectedDate, openNowActive, cutoff, eventWindow } = view;
  const filter = createOpenNowFilter(now, selectedDate, cutoff);
  const openNowStates = new Map<string, OpenNowEventState>();
  const visible = events.filter(event => {
    if (event.date < eventWindow.fromDate || event.date >= eventWindow.beforeDate) return false;
    if (!openNowActive) return event.date === selectedDate || getOutingProgramme(event).outing === selectedDate;
    const state = filter.stateFor(event);
    if (state === "inactive") return false;
    if (event._id) openNowStates.set(event._id, state);
    return true;
  });
  const refreshAt = Math.min(view.refreshAt ?? Infinity, filter.nextChange);
  return { events: visible, openNowStates, refreshAt: Number.isFinite(refreshAt) ? refreshAt : null };
}
