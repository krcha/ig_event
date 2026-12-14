import { haversineMeters } from "../travel/location";
import { getVenueCoordinates } from "./venue-distance";
import { getCalendarTimeBandKey, type CalendarTimeBandEvent } from "./calendar-time-bands";

export const cities = {
  belgrade: { latitude: 44.8125, longitude: 20.4612, radius: 25_000, name: /^(?:beograd|belgrade|београд|novi beograd|нови београд|zemun|земун)$/iu },
  "novi-sad": { latitude: 45.256586, longitude: 19.849777, radius: 12_000, name: /^(?:novi sad|нови сад|petrovaradin|петроварадин)$/iu },
  kragujevac: { latitude: 44.014559, longitude: 20.908773, radius: 10_000, name: /^(?:kragujevac|крагујевац)$/iu },
  krusevac: { latitude: 43.583911, longitude: 21.345877, radius: 10_000, name: /^(?:kru[šs]evac|крушевац)$/iu },
};

type EventLocation = { venueLatitude?: number; venueLongitude?: number; venueLocation?: string };
export type EventCity = keyof typeof cities | "other" | "unknown";
export type CityFilter = Exclude<EventCity, "unknown"> | "all";
export type SessionFilter = "matinee" | "evening";
const cityKeys = Object.keys(cities) as (keyof typeof cities)[];

export function resolveEventCity(event: EventLocation): EventCity {
  const address = event.venueLocation?.split(",").map(part => part.replace(/\b\d{5}\b/gu, "").trim());
  if (address) {
    for (const key of cityKeys) {
      if (address.some(part => cities[key].name.test(part))) return key;
    }
  }
  const point = getVenueCoordinates(event);
  if (!point || (point.latitude === 0 && point.longitude === 0)) return "unknown";
  return cityKeys.find(key => haversineMeters(point, cities[key]) <= cities[key].radius) ?? "other";
}

export function citySelection(value: string | null, selectedLink = false): CityFilter {
  if (value === "all" || value === "other") return value;
  return cityKeys.find(key => key === value) ?? (selectedLink ? "all" : "belgrade");
}

export function matchesCity(city: EventCity, filter: CityFilter) {
  return filter === "all" || filter === city || (filter === "belgrade" && city === "unknown");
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
