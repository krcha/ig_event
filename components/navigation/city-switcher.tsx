"use client";

import { ChevronDown } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useTransition } from "react";
import { useCityPreference, useSelectedCity } from "@/components/providers/city-provider";
import { calendarCopy } from "@/lib/seo/site";
import { useLocale } from "@/i18n/client";
import { localizeHref, stripLocalePrefix } from "@/i18n/config";
import { cities, cityKeys, isCityFilter, type CityFilter } from "@/lib/events/event-city";

const short: Record<CityFilter, string> = {
  belgrade: "BG", "novi-sad": "NS", nis: "NI", kragujevac: "KG", krusevac: "KŠ",
  arandjelovac: "AR", sombor: "SO", cacak: "ČA", palic: "PA", sopot: "SP",
  obrenovac: "OB", zagreb: "ZG", paris: "PAR", all: "ALL", other: "…",
};
const labels = {
  sr: { city: "Izaberi grad", all: "Svi gradovi", other: "Ostali gradovi", code: "SVI" },
  en: { city: "Choose city", all: "All cities", other: "Other cities", code: "ALL" },
  ru: { city: "Выбрать город", all: "Все города", other: "Другие города", code: "ВСЕ" },
};

export function CitySwitcher() {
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
  useEffect(() => {
    if (isCityFilter(explicit) && stored !== explicit) save(explicit);
  }, [explicit, stored, save]);

  function choose(value: string) {
    if (!isCityFilter(value) || value === city) return;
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
      <span aria-hidden="true">{city === "all" ? text.code : short[city]}</span>
      <ChevronDown aria-hidden="true" size={13} strokeWidth={2.25} />
      <select aria-label={text.city} value={city} onChange={event => choose(event.currentTarget.value)}>
        {cityKeys.map(key => <option value={key} key={key}>{cities[key][locale]}</option>)}
        {city === "other" && <option value="other">{text.other}</option>}
        <option value="all">{text.all}</option>
      </select>
    </label>
  );
}
