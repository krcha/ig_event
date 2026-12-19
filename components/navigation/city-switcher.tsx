"use client";

import { ChevronDown } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useTransition, type ReactNode } from "react";
import { useCityPreference, useSelectedCity } from "@/components/providers/city-provider";
import { calendarCopy } from "@/lib/seo/site";
import { useLocale } from "@/i18n/client";
import { localizeHref, stripLocalePrefix } from "@/i18n/config";
import { cities, isCityFilter, type CityKey, type CityFilter } from "@/lib/events/event-city";

const short: Record<CityFilter, string> = {
  belgrade: "BG", "novi-sad": "NS", nis: "NI", kragujevac: "KG", krusevac: "KŠ",
  arandjelovac: "AR", sombor: "SO", cacak: "ČA", palic: "PA", sopot: "SP",
  obrenovac: "OB", zagreb: "ZG", paris: "PAR", all: "ALL", other: "…",
};
const labels = {
  sr: { city: "Izaberi grad", all: "Svi gradovi", other: "Ostali gradovi", code: "SVI" },
  en: { city: "Choose city", all: "All cities", other: "Other cities", code: "ALL" },
  de: { city: "Stadt wählen", all: "Alle Städte", other: "Weitere Städte", code: "ALLE" },
  fr: { city: "Choisir une ville", all: "Toutes les villes", other: "Autres villes", code: "TOUT" },
  es: { city: "Elegir ciudad", all: "Todas las ciudades", other: "Otras ciudades", code: "TODAS" },
  it: { city: "Scegli città", all: "Tutte le città", other: "Altre città", code: "TUTTE" },
  ru: { city: "Выбрать город", all: "Все города", other: "Другие города", code: "ВСЕ" },
};

export function CitySwitcher({ availableCities, children }: {
  availableCities?: readonly CityKey[];
  children: ReactNode;
}) {
  const city = useSelectedCity();
  const { city: stored, save } = useCityPreference();
  const locale = useLocale();
  const text = labels[locale];
  const router = useRouter();
  const path = usePathname();
  const query = useSearchParams();
  const [pending, start] = useTransition();
  const explicit = query.get("city");
  const currentName = city === "all" || city === "other" ? text[city] : cities[city][locale];
  const options = availableCities ?? [];
  const selectable = city === "all" || (city !== "other" && options.includes(city));
  useEffect(() => {
    if (selectable && explicit === city && stored !== city) save(city);
  }, [explicit, city, stored, save, selectable]);

  function choose(value: string) {
    if (!isCityFilter(value) || value === city) return;
    if (value !== "all" && (value === "other" || !options.includes(value))) return;
    const route = stripLocalePrefix(path);
    const detail = /^\/(events\/[^/]+|venues\/(?!directory(?:\/|$))[^/]+|next\/event\/[^/]+)\/?$/.test(route);
    const params = new URLSearchParams(detail ? "" : query.toString());
    params.delete("venue");
    params.delete("page");
    params.set("city", value);
    const destination = (detail ? localizeHref("/", locale) : path) + "?" + params.toString();
    start(() => {
      save(value);
      if (["/", "/calendar", "/events", "/map"].includes(route) && !query.has("venue")) {
        window.history.replaceState(null, "", destination);
        if (route === "/") document.title = calendarCopy(locale, value).homeTitle + " | Event Zeka";
      } else {
        router.replace(destination, { scroll: detail });
      }
    });
  }

  return (
    <label className="city-switcher" title={currentName} data-city-switcher aria-busy={pending}>
      {children}
      <span className="city-code" aria-hidden="true">{city === "all" ? text.code : short[city]}</span>
      <ChevronDown aria-hidden="true" size={15} strokeWidth={2.5} />
      <select disabled={!availableCities} aria-label={text.city} value={selectable ? city : ""} onChange={event => choose(event.currentTarget.value)}>
        {!selectable && <option hidden disabled value="">{text.city}</option>}
        {options.map(key => <option value={key} key={key}>{cities[key][locale]}</option>)}
        <option value="all">{text.all}</option>
      </select>
    </label>
  );
}
