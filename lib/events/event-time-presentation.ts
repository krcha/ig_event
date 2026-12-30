import { resolveEventTimeDisplay, UNKNOWN_EVENT_TIME_LABEL, type EventTimeDisplayInput } from "./event-time.ts";
import { getVenueClosingForEventStart } from "../venues/venue-open-now.ts";
import { addDaysToDateKey, NIGHTLIFE_BUSINESS_DAY_ROLLOVER_HOUR } from "./nightlife-date.ts";
import {
  formatVenueHoursWindow,
  getVenueHoursWindowsForDate,
} from "../venues/venue-hours-cache.ts";

type EventTimePresentation = {
  endLabel?: string;
  heading: "Time";
  inferredEnd?: true;
  kind: "event" | "unknown";
  venueHoursLabel?: string;
  label: string;
};

export function resolveEventTimePresentation(
  options: EventTimeDisplayInput,
  { inferEnd = true }: { inferEnd?: boolean } = {},
): EventTimePresentation {
  const { source, label, startLabel, endLabel } = resolveEventTimeDisplay(options);
  if (source === "event") {
    if (!startLabel) return { endLabel, heading: "Time", kind: "event", label };
    const closing = inferEnd && !endLabel
      ? getVenueClosingForEventStart({
          date: options.date,
          startTime: startLabel,
          venueHours: options.venueHours,
        })
      : null;
    if (closing) {
      return {
        endLabel: closing.time,
        heading: "Time",
        inferredEnd: true,
        kind: "event",
        label: `${startLabel}–${closing.time}`,
      };
    }
    return { heading: "Time", kind: "event", label };
  }

  const venueHours = getVenueHoursWindowsForDate(options.venueHours, options.date);
  if (venueHours.status === "open") {
    const previousHours = getVenueHoursWindowsForDate(options.venueHours, addDaysToDateKey(options.date, -1));
    const previousNightReachesMidnight = previousHours.status === "open" && previousHours.windows.some((window) =>
      window.start !== "00:00" && (window.spansNextDay || window.end <= window.start));
    const rolloverTime = `${String(NIGHTLIFE_BUSINESS_DAY_ROLLOVER_HOUR).padStart(2, "0")}:00`;
    const windows = venueHours.windows.filter((window) => !(
      previousNightReachesMidnight && window.start === "00:00" && !window.spansNextDay &&
      window.end > "00:00" && window.end <= rolloverTime && venueHours.windows.some((other) =>
        other.start >= rolloverTime && other.start > window.end)
    ));
    const labels = windows.map((window) => {
      if (window.end !== "00:00" || window.start === "00:00") {
        return formatVenueHoursWindow(window);
      }
      const closing = getVenueClosingForEventStart({ date: options.date, startTime: window.start, venueHours: options.venueHours });
      return closing ? `${window.start}–${closing.time}` : formatVenueHoursWindow(window);
    });
    return {
      heading: "Time",
      kind: "unknown",
      label: UNKNOWN_EVENT_TIME_LABEL,
      venueHoursLabel: labels.join(", "),
    };
  }

  return { heading: "Time", kind: "unknown", label: UNKNOWN_EVENT_TIME_LABEL };
}
