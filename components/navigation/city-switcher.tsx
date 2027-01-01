"use client";

import { ChevronDown, MapPin } from "lucide-react";
import { useCityPreference } from "@/components/providers/city-provider";
import { useLocale } from "@/i18n/client";
import { cities, isCityFilter, type CityKey } from "@/lib/events/event-city";
import styles from "../auth/profile.module.css";

const labels = {
  sr: { city: "Izaberi grad", all: "Svi gradovi", other: "Ostali gradovi" },
  en: { city: "Choose city", all: "All cities", other: "Other cities" },
  de: { city: "Stadt wählen", all: "Alle Städte", other: "Weitere Städte" },
  fr: { city: "Choisir une ville", all: "Toutes les villes", other: "Autres villes" },
  es: { city: "Elegir ciudad", all: "Todas las ciudades", other: "Otras ciudades" },
  it: { city: "Scegli città", all: "Tutte le città", other: "Altre città" },
  ru: { city: "Выбрать город", all: "Все города", other: "Другие города" },
};

export function CitySwitcher({ availableCities }: { availableCities?: readonly CityKey[] }) {
  const { city, save } = useCityPreference();
  const locale = useLocale();
  const text = labels[locale];
  const currentName = city === "all" || city === "other" ? text[city] : cities[city][locale];
  const options = Array.from(new Set<CityKey>(["belgrade", ...(availableCities ?? []),
    ...(city === "other" || city === "all" ? [] : [city])]));
  function choose(value: string) {
    if (!isCityFilter(value) || value === city || value === "other") return;
    if (value !== "all" && !options.includes(value)) return;
    save(value);
    // A city in a shared URL is temporary. Only this control changes the preference.
    const url = new URL(window.location.href);
    if (url.searchParams.has("city")) {
      url.searchParams.delete("city");
      window.history.replaceState(window.history.state, "", url);
    }
  }
  return <label className={styles.preference}>
    <MapPin size={19} aria-hidden />
    <span>{text.city}</span>
    <span className={styles.current}>{currentName}</span>
    <ChevronDown aria-hidden size={17} />
    <select data-city-preference aria-label={text.city} value={city} onChange={event => choose(event.currentTarget.value)}>
      {options.map(key => <option value={key} key={key}>{cities[key][locale]}</option>)}
      <option value="all">{text.all}</option>
      {city === "other" && <option value="other" disabled>{text.other}</option>}
    </select>
  </label>;
}
