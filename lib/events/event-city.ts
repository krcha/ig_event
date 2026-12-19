import { cities, type CityFilter, type EventCity } from "./venue-city";
import { getCalendarTimeBandKey, type CalendarTimeBandEvent } from "./calendar-time-bands";
export * from "./venue-city";

export type SessionFilter = "matinee" | "evening";
export const CITY_COOKIE = "eventzeka_city";

export function isCityFilter(value: string | undefined | null): value is CityFilter {
  return value === "all" || value === "other" || (typeof value === "string" && Object.hasOwn(cities, value));
}

export function preferredCity(value?: string | null, saved?: string | null): CityFilter {
  return isCityFilter(value) ? value : isCityFilter(saved) ? saved : "belgrade";
}

export const citySelection = preferredCity;

export function matchesCity(city: EventCity, filter: CityFilter) {
  return filter === "all" || filter === city;
}

export function sessionSelection(value: string | null, day: string | undefined) {
  if (day?.endsWith("-12-31") && (value === "matinee" || value === "evening")) return value;
}

export function matchesSession(event: CalendarTimeBandEvent & { date: string; timeEvidenceKind?: string }, session?: SessionFilter) {
  if (!session || !event.date.endsWith("-12-31") || event.timeStatus !== "confirmed" ||
      (event.timeEvidenceKind && event.timeEvidenceKind !== "start_time_stated")) return true;
  const band = getCalendarTimeBandKey(event);
  if (band === "time-not-announced") return true;
  return session === "matinee" ? band === "daytime" : band === "evening" || band === "night";
}
