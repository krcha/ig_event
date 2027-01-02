import type { Locale } from "../../i18n/config";
import { haversineMeters } from "../travel/location";
import { getVenueCoordinates } from "./venue-distance";

// A place name must match a complete address field, never a promoter or a street substring.
export const cities = {
  belgrade: { sr: "Beograd", en: "Belgrade", ru: "Белград", de: "Belgrad", fr: "Belgrade", es: "Belgrado", it: "Belgrado", country: "RS", name: /^(?:beograd|belgrade|београд|белград|novi beograd|нови београд|zemun|земун)$/iu },
  "novi-sad": { sr: "Novi Sad", en: "Novi Sad", ru: "Нови-Сад", de: "Novi Sad", fr: "Novi Sad", es: "Novi Sad", it: "Novi Sad", country: "RS", name: /^(?:novi[- ]sad|нови[- ]сад|petrovaradin|петроварадин)$/iu },
  kragujevac: { sr: "Kragujevac", en: "Kragujevac", ru: "Крагуевац", de: "Kragujevac", fr: "Kragujevac", es: "Kragujevac", it: "Kragujevac", country: "RS", name: /^(?:kragujevac|крагујевац|крагуевац)$/iu },
  krusevac: { sr: "Kruševac", en: "Kruševac", ru: "Крушевац", de: "Kruševac", fr: "Kruševac", es: "Kruševac", it: "Kruševac", country: "RS", name: /^(?:kru[šs]evac|крушевац)$/iu },
  nis: { sr: "Niš", en: "Niš", ru: "Ниш", de: "Niš", fr: "Niš", es: "Niš", it: "Niš", country: "RS", name: /^(?:ni[šs]|ниш)$/iu },
  arandjelovac: { sr: "Aranđelovac", en: "Aranđelovac", ru: "Аранджеловац", de: "Aranđelovac", fr: "Aranđelovac", es: "Aranđelovac", it: "Aranđelovac", country: "RS", name: /^(?:aran(?:đ|dj?)elovac|аранђеловац|аранджеловац)$/iu },
  sombor: { sr: "Sombor", en: "Sombor", ru: "Сомбор", de: "Sombor", fr: "Sombor", es: "Sombor", it: "Sombor", country: "RS", name: /^(?:sombor|сомбор)$/iu },
  cacak: { sr: "Čačak", en: "Čačak", ru: "Чачак", de: "Čačak", fr: "Čačak", es: "Čačak", it: "Čačak", country: "RS", name: /^(?:[čc]a[čc]ak|чачак)$/iu },
  palic: { sr: "Palić", en: "Palić", ru: "Палич", de: "Palić", fr: "Palić", es: "Palić", it: "Palić", country: "RS", name: /^(?:pali[ćc]|палић|палич)$/iu },
  sopot: { sr: "Sopot", en: "Sopot", ru: "Сопот", de: "Sopot", fr: "Sopot", es: "Sopot", it: "Sopot", country: "RS", name: /^(?:sopot|сопот)$/iu },
  obrenovac: { sr: "Obrenovac", en: "Obrenovac", ru: "Обреновац", de: "Obrenovac", fr: "Obrenovac", es: "Obrenovac", it: "Obrenovac", country: "RS", name: /^(?:obrenovac|обреновац)$/iu },
  pancevo: { sr: "Pančevo", en: "Pančevo", ru: "Панчево", de: "Pančevo", fr: "Pančevo", es: "Pančevo", it: "Pančevo", country: "RS", name: /^(?:pan[čc]evo|панчево)$/iu },
  uzice: { sr: "Užice", en: "Užice", ru: "Ужице", de: "Užice", fr: "Užice", es: "Užice", it: "Užice", country: "RS", name: /^(?:u[žz]ice|ужице)$/iu },
  valjevo: { sr: "Valjevo", en: "Valjevo", ru: "Валево", de: "Valjevo", fr: "Valjevo", es: "Valjevo", it: "Valjevo", country: "RS", name: /^(?:valjevo|ваљево|валево)$/iu },
  zrenjanin: { sr: "Zrenjanin", en: "Zrenjanin", ru: "Зренянин", de: "Zrenjanin", fr: "Zrenjanin", es: "Zrenjanin", it: "Zrenjanin", country: "RS", name: /^(?:zrenjanin|зрењанин|зренянин)$/iu },
  pozarevac: { sr: "Požarevac", en: "Požarevac", ru: "Пожаревац", de: "Požarevac", fr: "Požarevac", es: "Požarevac", it: "Požarevac", country: "RS", name: /^(?:po[žz]arevac|пожаревац)$/iu },
  vranje: { sr: "Vranje", en: "Vranje", ru: "Вране", de: "Vranje", fr: "Vranje", es: "Vranje", it: "Vranje", country: "RS", name: /^(?:vranje|врање|вране)$/iu },
  vrsac: { sr: "Vršac", en: "Vršac", ru: "Вршац", de: "Vršac", fr: "Vršac", es: "Vršac", it: "Vršac", country: "RS", name: /^(?:vr[šs]ac|вршац)$/iu },
  "velika-gorica": { sr: "Velika Gorica", en: "Velika Gorica", ru: "Велика-Горица", de: "Velika Gorica", fr: "Velika Gorica", es: "Velika Gorica", it: "Velika Gorica", country: "HR", name: /^(?:velika[- ]gorica|велика[- ]горица)$/iu },
  sarajevo: { sr: "Sarajevo", en: "Sarajevo", ru: "Сараево", de: "Sarajevo", fr: "Sarajevo", es: "Sarajevo", it: "Sarajevo", country: "BA", name: /^(?:sarajevo|сарајево|сараево)$/iu },
  sofia: { sr: "Sofija", en: "Sofia", ru: "София", de: "Sofia", fr: "Sofia", es: "Sofía", it: "Sofia", country: "BG", name: /^(?:sofija|sofia|софия|софија)$/iu },
  zagreb: { sr: "Zagreb", en: "Zagreb", ru: "Загреб", de: "Zagreb", fr: "Zagreb", es: "Zagreb", it: "Zagabria", country: "HR", name: /^(?:zagreb|загреб)$/iu },
  paris: { sr: "Pariz", en: "Paris", ru: "Париж", de: "Paris", fr: "Paris", es: "París", it: "Parigi", country: "FR", name: /^(?:pari[sz]|париз|париж)$/iu },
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
