import type { Locale } from "../../i18n/config";
import { haversineMeters } from "../travel/location";
import { getVenueCoordinates } from "./venue-distance";

// A place name must match a complete address field, never a promoter or a street substring.
export const cities = {
  belgrade: { sr: "Beograd", en: "Belgrade", ru: "Белград", country: "RS", name: /^(?:beograd|belgrade|београд|белград|novi beograd|нови београд|zemun|земун)$/iu },
  "novi-sad": { sr: "Novi Sad", en: "Novi Sad", ru: "Нови-Сад", country: "RS", name: /^(?:novi[- ]sad|нови[- ]сад|petrovaradin|петроварадин)$/iu },
  kragujevac: { sr: "Kragujevac", en: "Kragujevac", ru: "Крагуевац", country: "RS", name: /^(?:kragujevac|крагујевац|крагуевац)$/iu },
  krusevac: { sr: "Kruševac", en: "Kruševac", ru: "Крушевац", country: "RS", name: /^(?:kru[šs]evac|крушевац)$/iu },
  nis: { sr: "Niš", en: "Niš", ru: "Ниш", country: "RS", name: /^(?:ni[šs]|ниш)$/iu },
  arandjelovac: { sr: "Aranđelovac", en: "Aranđelovac", ru: "Аранджеловац", country: "RS", name: /^(?:aran(?:đ|dj?)elovac|аранђеловац|аранджеловац)$/iu },
  sombor: { sr: "Sombor", en: "Sombor", ru: "Сомбор", country: "RS", name: /^(?:sombor|сомбор)$/iu },
  cacak: { sr: "Čačak", en: "Čačak", ru: "Чачак", country: "RS", name: /^(?:[čc]a[čc]ak|чачак)$/iu },
  palic: { sr: "Palić", en: "Palić", ru: "Палич", country: "RS", name: /^(?:pali[ćc]|палић|палич)$/iu },
  sopot: { sr: "Sopot", en: "Sopot", ru: "Сопот", country: "RS", name: /^(?:sopot|сопот)$/iu },
  obrenovac: { sr: "Obrenovac", en: "Obrenovac", ru: "Обреновац", country: "RS", name: /^(?:obrenovac|обреновац)$/iu },
  zagreb: { sr: "Zagreb", en: "Zagreb", ru: "Загреб", country: "HR", name: /^(?:zagreb|загреб)$/iu },
  paris: { sr: "Pariz", en: "Paris", ru: "Париж", country: "FR", name: /^(?:pari[sz]|париз|париж)$/iu },
};

const nearbyCities = [
  { key: "belgrade", latitude: 44.8125, longitude: 20.4612, radius: 25_000 },
  { key: "novi-sad", latitude: 45.256586, longitude: 19.849777, radius: 12_000 },
  { key: "kragujevac", latitude: 44.014559, longitude: 20.908773, radius: 10_000 },
  { key: "krusevac", latitude: 43.583911, longitude: 21.345877, radius: 10_000 },
] as const;

type EventLocation = { venueLatitude?: number | null; venueLongitude?: number | null; venueLocation?: string | null };
export type EventCity = keyof typeof cities | "other" | "unknown";
export type CityFilter = Exclude<EventCity, "unknown"> | "all";
export type CityKey = keyof typeof cities;
export const cityKeys = Object.keys(cities) as CityKey[];

export function addressCity(address?: string | null) {
  for (const field of address?.split(",").reverse() ?? []) {
    const part = field.normalize("NFC").replace(/\b\d{5}\b/gu, "").trim();
    const match = cityKeys.find(key => cities[key].name.test(part));
    if (match) return match;
  }
}

export function resolveEventCity(event: EventLocation): EventCity {
  const city = addressCity(event.venueLocation);
  if (city) return city;
  if (event.venueLatitude == null || event.venueLongitude == null) return "unknown";
  const point = getVenueCoordinates({ venueLatitude: event.venueLatitude, venueLongitude: event.venueLongitude });
  if (!point || (point.latitude === 0 && point.longitude === 0)) return "unknown";
  return nearbyCities.find(center => haversineMeters(point, center) <= center.radius)?.key ?? "other";
}

export function cityLabel(city: EventCity | "all", locale: Locale) {
  return city === "unknown" || city === "other" || city === "all" ? "" : cities[city][locale];
}

export function venueWithCity(venue: string, city: EventCity, locale: Locale) {
  const label = cityLabel(city, locale);
  if (!label || venue.toLowerCase().endsWith(label.toLowerCase())) return venue;
  return `${venue}, ${label}`;
}
