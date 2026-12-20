import {
  BELGRADE_TIMEZONE,
  getVenueOperatingStatus,
  hoursForMonth,
  keepsLastKnownHours,
  parseVenueHoursJson,
  type VenueHoursCacheFields,
  type VenueHoursWindow,
} from "@/lib/venues/venue-hours-cache";
import { normalizeEventTime } from "../events/event-time.ts";
import { getCalendarTimeBandKey, type CalendarTimeBandEvent } from "../events/calendar-time-bands.ts";
import {
  addDaysToDateKey,
  getNightlifeDefaultDateKey,
  NIGHTLIFE_BUSINESS_DAY_ROLLOVER_HOUR,
} from "../events/nightlife-date.ts";

export type BelgradeNow = {
  date: string;
  minuteOfDay: number;
  month: string;
  time: string;
  weekday: number;
};

const belgradeFormatter = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit",
  hour: "2-digit",
  hourCycle: "h23",
  minute: "2-digit",
  month: "2-digit",
  timeZone: BELGRADE_TIMEZONE,
  timeZoneName: "longOffset",
  year: "numeric",
});

export function getBelgradeNow(now: Date | number = Date.now()): BelgradeNow {
  const parts = belgradeFormatter.formatToParts(now);
  const readPart = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  const year = readPart("year");
  const month = readPart("month");
  const day = readPart("day");
  const hour = readPart("hour");
  const minute = readPart("minute");

  return {
    date: `${year}-${month}-${day}`,
    minuteOfDay: Number(hour) * 60 + Number(minute),
    month: `${year}-${month}`,
    time: `${hour}:${minute}`,
    weekday: new Date(Date.UTC(Number(year), Number(month) - 1, Number(day))).getUTCDay(),
  };
}

export function getOpenNowEventWindow(now: Date | number = Date.now()): {
  beforeDate: string;
  fromDate: string;
} {
  const { date } = getBelgradeNow(now);
  return { beforeDate: addDaysToDateKey(date, 1), fromDate: addDaysToDateKey(date, -1) };
}

function readMinutes(value: string): number {
  const [hour, minute] = value.split(":").map(Number);
  return hour * 60 + minute;
}

function spansMidnight(window: VenueHoursWindow): boolean {
  return window.spansNextDay === true || readMinutes(window.end) <= readMinutes(window.start);
}

function readOpeningHours(venueHours: VenueHoursCacheFields | null | undefined) {
  const hours = parseVenueHoursJson(venueHours?.hoursJson);
  if (!hours || !keepsLastKnownHours(hours.source) ||
    (venueHours?.hoursSource && venueHours.hoursSource !== hours.source) ||
    hours.timezone !== BELGRADE_TIMEZONE ||
    (venueHours?.hoursTimezone && venueHours.hoursTimezone !== BELGRADE_TIMEZONE)) {
    return null;
  }
  return hours;
}

const DAY_MINUTES = 24 * 60;
const WEEK_MINUTES = 7 * DAY_MINUTES;

type OpeningInterval = { end: number; start: number };
type InstantResolver = (wallMinutes: number, boundary: "start" | "end") => number | null;

function readDateMinutes(date: string | null | undefined): number | null {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return null;
  }
  const parsed = Date.parse(`${date}T00:00:00.000Z`);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== date) {
    return null;
  }
  return parsed / 60_000;
}

export function createBelgradeInstantResolver(): InstantResolver {
  const candidatesByWallMinute = new Map<number, number[]>();
  return (wallMinutes, boundary) => {
    let candidates = candidatesByWallMinute.get(wallMinutes);
    if (!candidates) {
      const wallTimestamp = wallMinutes * 60_000;
      const candidateOffsets = new Set<string>();
      for (const dayOffset of [-1, 0, 1]) {
        const zone = belgradeFormatter
          .formatToParts(wallTimestamp + dayOffset * 86_400_000)
          .find((part) => part.type === "timeZoneName")?.value;
        const offset = zone?.match(/^GMT([+-]\d{2}:\d{2})$/)?.[1];
        if (offset) {
          candidateOffsets.add(offset);
        }
      }
      const wallLabel = new Date(wallTimestamp).toISOString().slice(0, 16);
      candidates = [...candidateOffsets]
        .map((offset) => Date.parse(`${wallLabel}:00${offset}`))
        .filter((instant) => {
          const local = getBelgradeNow(instant);
          return `${local.date}T${local.time}` === wallLabel;
        })
        .sort((left, right) => left - right);
      candidatesByWallMinute.set(wallMinutes, candidates);
      if (candidatesByWallMinute.size > 512) {
        candidatesByWallMinute.delete(candidatesByWallMinute.keys().next().value!);
      }
    }
    return candidates.length
      ? candidates[boundary === "start" ? 0 : candidates.length - 1]
      : null;
  };
}

const resolveBelgradeInstant = createBelgradeInstantResolver();

export function eventOutingDate(event: { date: string; time?: string; timeStatus?: string | null }) {
  return event.timeStatus === "confirmed" ? getProgrammeInterval(event)?.outing ?? event.date : event.date;
}

export function getProgrammeInterval(event: { date: string; time?: string }) {
  const date = readDateMinutes(event.date);
  const { startLabel, endLabel } = normalizeEventTime(event.time);
  if (date === null || !startLabel) return;
  const startMinutes = readMinutes(startLabel);
  const start = resolveBelgradeInstant(date + startMinutes, "start");
  if (start === null) return;
  const outing = startMinutes < NIGHTLIFE_BUSINESS_DAY_ROLLOVER_HOUR * 60
    ? addDaysToDateKey(event.date, -1) : event.date;
  if (!endLabel) return { start, outing };
  const endMinutes = readMinutes(endLabel);
  const end = resolveBelgradeInstant(date + endMinutes + (endMinutes <= startMinutes ? DAY_MINUTES : 0), "end");
  if (end !== null) return { start, end, outing };
}

function getOpeningIntervals(
  hours: ReturnType<typeof readOpeningHours>,
  date: string,
  lastDayOffset = 0,
): OpeningInterval[] {
  const dateMinutes = readDateMinutes(date);
  if (!hours || dateMinutes === null) {
    return [];
  }

  const weekday = new Date(dateMinutes * 60_000).getUTCDay();
  const intervals: OpeningInterval[] = [];
  for (let offset = -1; offset <= lastDayOffset; offset += 1) {
    const openingWeekday = (weekday + offset + 7) % 7;
    const dayStart = dateMinutes + offset * DAY_MINUTES;
    const week = hours.seasons ? hoursForMonth(hours, new Date(dayStart * 60_000).getUTCMonth() + 1) : hours.weekly;
    for (const day of week) {
      if (day.day !== openingWeekday || day.closed) {
        continue;
      }
      for (const window of day.windows) {
        if (window.day !== day.day) {
          continue;
        }
        intervals.push({
          end: dayStart + readMinutes(window.end) + (spansMidnight(window) ? DAY_MINUTES : 0),
          start: dayStart + readMinutes(window.start),
        });
      }
    }
  }

  intervals.sort((left, right) => left.start - right.start || left.end - right.end);
  const continuous: OpeningInterval[] = [];
  for (const interval of intervals) {
    const previous = continuous[continuous.length - 1];
    if (previous && interval.start <= previous.end) {
      previous.end = Math.max(previous.end, interval.end);
    } else {
      continuous.push({ ...interval });
    }
  }
  return continuous;
}

export function getVenueClosingForEventStart(options: {
  date: string;
  startTime: string;
  venueHours?: VenueHoursCacheFields | null;
}, resolveInstant = createBelgradeInstantResolver()): { date: string; time: string } | null {
  const closingMinutes = resolveVenueClosingMinutes(options, resolveInstant);
  if (closingMinutes === null) {
    return null;
  }
  const closing = new Date(closingMinutes * 60_000).toISOString();
  return { date: closing.slice(0, 10), time: closing.slice(11, 16) };
}

function resolveVenueClosingMinutes(options: {
  date: string;
  startTime: string;
  venueHours?: VenueHoursCacheFields | null;
}, resolveInstant: InstantResolver): number | null {
  const opening = resolveVenueOpeningForEventStart(options, resolveInstant);
  const dateMinutes = readDateMinutes(options.date);
  if (!opening || dateMinutes === null ||
    opening.end - (dateMinutes + readMinutes(options.startTime)) >= WEEK_MINUTES) {
    return null;
  }

  return opening.end;
}

function resolveVenueOpeningForEventStart(options: {
  date: string;
  startTime: string;
  venueHours?: VenueHoursCacheFields | null;
}, resolveInstant: InstantResolver): OpeningInterval | null {
  const dateMinutes = readDateMinutes(options.date);
  if (dateMinutes === null || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(options.startTime)) {
    return null;
  }
  const hours = readOpeningHours(options.venueHours);
  if (!hours || getVenueOperatingStatus(hours)) return null;
  const intervals = getOpeningIntervals(hours, options.date, 8);
  if (intervals.length === 0) {
    return null;
  }
  const eventStart = dateMinutes + readMinutes(options.startTime);
  const eventStartInstant = resolveInstant(eventStart, "start");
  if (eventStartInstant === null) {
    return null;
  }
  return intervals.find((interval) => {
    const start = resolveInstant(interval.start, "start");
    const end = resolveInstant(interval.end, "end");
    return start !== null && end !== null && start <= eventStartInstant && eventStartInstant < end;
  }) ?? null;
}

function hasKnownHoursForDate(
  venueHours: VenueHoursCacheFields | null | undefined,
  date: string,
): boolean {
  const hours = readOpeningHours(venueHours);
  const dateMinutes = readDateMinutes(date);
  if (!hours || dateMinutes === null) {
    return false;
  }
  const weekday = new Date(dateMinutes * 60_000).getUTCDay();
  return hoursForMonth(hours, Number(date.slice(5, 7))).some((day) => day.day === weekday &&
    (day.closed || day.windows.some((window) => window.day === weekday)));
}

function getOpeningState(
  venueHours: VenueHoursCacheFields | null | undefined,
  now: Date | number,
  resolveInstant = createBelgradeInstantResolver(),
): {
  current: BelgradeNow;
  open: boolean;
  eventOnly?: boolean;
  operatingStatus: ReturnType<typeof getVenueOperatingStatus>;
} | null {
  if (!Number.isFinite(now instanceof Date ? now.getTime() : now)) {
    return null;
  }

  const current = getBelgradeNow(now);
  const operatingStatus = getVenueOperatingStatus(parseVenueHoursJson(venueHours?.hoursJson), now);
  if (operatingStatus) {
    return { current, open: false, operatingStatus };
  }
  const nowTimestamp = now instanceof Date ? now.getTime() : now;
  const hours = readOpeningHours(venueHours);
  if (hours?.eventOnly) return { current, open: false, eventOnly: true, operatingStatus: null };
  const activeOpening = getOpeningIntervals(hours, current.date).find((interval) => {
    const start = resolveInstant(interval.start, "start");
    const end = resolveInstant(interval.end, "end");
    return start !== null && end !== null && start <= nowTimestamp && nowTimestamp < end;
  });

  return { current, open: Boolean(activeOpening), operatingStatus: null };
}

export function getOpeningThroughArrival(
  venueHours: VenueHoursCacheFields | undefined, now: number, arrival: number,
  programme?: { date: string; time?: string },
): { closingTime?: string; closingAt?: number } | undefined {
  if (!Number.isFinite(now) || !Number.isFinite(arrival) || arrival < now) return;
  const hours = readOpeningHours(venueHours);
  if (!hours || getVenueOperatingStatus(hours, now) || getVenueOperatingStatus(hours, arrival)) return;
  if (hours.eventOnly) {
    const interval = programme && getProgrammeInterval(programme);
    if (!interval?.end || interval.start > now || interval.end <= arrival) return;
    return {};
  }
  const current = getBelgradeNow(now);
  const active = getOpeningIntervals(hours, current.date, 8).find(interval => {
    const start = resolveBelgradeInstant(interval.start, "start");
    const end = resolveBelgradeInstant(interval.end, "end");
    return start !== null && end !== null && start <= now && arrival < end;
  });
  if (!active) return;
  if (active.end - (readDateMinutes(current.date)! + current.minuteOfDay) >= WEEK_MINUTES) return {};
  return { closingTime: new Date(active.end * 60_000).toISOString().slice(11, 16),
    closingAt: resolveBelgradeInstant(active.end, "end") ?? undefined };
}

export function isVenueOpenNow(
  venueHours: VenueHoursCacheFields | null | undefined,
  now: Date | number = Date.now(),
  resolveInstant = createBelgradeInstantResolver(),
): boolean {
  return getOpeningState(venueHours, now, resolveInstant)?.open ?? false;
}

export function getLateOutingSchedule(now: number) {
  const { date, minuteOfDay } = getBelgradeNow(now);
  const morning = NIGHTLIFE_BUSINESS_DAY_ROLLOVER_HOUR * 60;
  const night = readMinutes("23:00");
  const late = minuteOfDay >= night;
  const nextChange = late ? DAY_MINUTES + morning : minuteOfDay < morning ? morning : night;
  return {
    active: late || minuteOfDay < morning,
    refreshAt: resolveBelgradeInstant(readDateMinutes(date)! + nextChange, "start"),
  };
}

export function matchesLateOutingEvent(
  event: CalendarTimeBandEvent & { date: string; displayTimeEnd?: string | null; venueHours?: VenueHoursCacheFields | null },
  evening: string,
  venueOpenPast: "01:01" | "01:02" = "01:02",
): boolean {
  const date = readDateMinutes(evening);
  if (date === null) return false;
  const band = getCalendarTimeBandKey(event);
  // An unannounced start belongs to its published date. Only a known
  // after-midnight start carries over from the next calendar date.
  const afterMidnight = band === "after-midnight";
  if (band === "daytime" || event.date !== (afterMidnight ? addDaysToDateKey(evening, 1) : evening)) {
    return false;
  }
  const eventCutoff = resolveBelgradeInstant(date + DAY_MINUTES + readMinutes("01:01"), "end");
  const venueCutoff = resolveBelgradeInstant(date + DAY_MINUTES + readMinutes(venueOpenPast), "end");
  if (eventCutoff === null || venueCutoff === null) return false;

  // Use only the published programme range. The venue closing time shown
  // as a fallback on the card is not evidence of the event's actual end.
  const time = event.displayTimeStart && event.displayTimeEnd
    ? `${event.displayTimeStart}–${event.displayTimeEnd}`
    : event.time ?? event.displayTimeStart ?? undefined;
  const programme = band === "time-not-announced" ? undefined : getProgrammeInterval({ date: event.date, time });
  if (programme?.end !== undefined && programme.end <= eventCutoff) return false;
  // 23:00 is the UI trigger, so a club opening at 23:30 also qualifies.
  // Require the evening shift to continue through midnight, not a later reopening.
  const start = afterMidnight ? programme?.start : resolveBelgradeInstant(date + DAY_MINUTES - 1, "start");
  return start != null && Boolean(getOpeningThroughArrival(
    event.venueHours ?? undefined, Math.min(venueCutoff, start), Math.max(venueCutoff, start),
  ));
}

export type OpenNowEventState = "active" | "possible" | "inactive";

export function getOpenNowEventState(
  event: { date?: string | null; time?: string | null; venueHours?: VenueHoursCacheFields | null },
  now: Date | number = Date.now(),
): OpenNowEventState {
  const nowTimestamp = now instanceof Date ? now.getTime() : now;
  const dateMinutes = readDateMinutes(event.date);
  if (!Number.isFinite(nowTimestamp) || dateMinutes === null) {
    return "inactive";
  }

  const eventTime = normalizeEventTime(event.time);
  const eventNightlifeDate = eventTime.startLabel &&
    readMinutes(eventTime.startLabel) < NIGHTLIFE_BUSINESS_DAY_ROLLOVER_HOUR * 60
    ? addDaysToDateKey(event.date!, -1)
    : event.date;
  if (eventNightlifeDate !== getNightlifeDefaultDateKey(new Date(nowTimestamp))) {
    return "inactive";
  }
  const state = getOpeningState(event.venueHours, now);
  if (state?.operatingStatus) {
    return state.operatingStatus === "needs_review" ? "possible" : "inactive";
  }
  if (state?.eventOnly) {
    const interval = getProgrammeInterval({ date: event.date!, time: event.time ?? undefined });
    if (interval && (interval.start > nowTimestamp || (interval.end !== undefined && interval.end <= nowTimestamp))) return "inactive";
    return interval?.end === undefined ? "possible" : "active";
  }
  if (state?.open) {
    return "active";
  }
  return state && hasKnownHoursForDate(event.venueHours, state.current.date)
    ? "inactive"
    : "possible";
}

export function matchesOpenNowEvent(
  event: { date?: string | null; time?: string | null; venueHours?: VenueHoursCacheFields | null },
  now: Date | number = Date.now(),
): boolean {
  return getOpenNowEventState(event, now) === "active";
}
