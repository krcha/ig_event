import { getNightlifeDefaultDateKey, parseDateKeyToUtcNoon } from "./nightlife-date.ts";

export const PROGRAMME_MONTH_HEADER = "x-eventzeka-programme-month";

export function isProgrammeMonth(month: string | null): month is string {
  return !!month && /^(?:19|20)\d{2}-(?:0[1-9]|1[0-2])$/.test(month);
}

export function programmeMonth(params: Pick<URLSearchParams, "get">, now = new Date()) {
  if (params.get("open") !== "now") {
    const month = params.get("month");
    if (isProgrammeMonth(month)) return month;
    const date = params.get("day") || params.get("date");
    if (date && isProgrammeMonth(date.slice(0, 7)) &&
        parseDateKeyToUtcNoon(date)?.toISOString().slice(0, 10) === date) return date.slice(0, 7);
  }
  return getNightlifeDefaultDateKey(now).slice(0, 7);
}
