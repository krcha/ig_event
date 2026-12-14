"use client";

import { useLocale } from "@/i18n/client";
import type { CityFilter, EventCity, SessionFilter } from "@/lib/events/event-city";
import { replaceCalendarDiscoveryFilters } from "./calendar-discovery-query";
import { useEventsUi } from "./events-ui-provider";

const labels = {
  sr: { city: "Grad", all: "Svi gradovi", belgrade: "Beograd i okolina", other: "Ostali gradovi", krusevac: "Kruševac", "novi-sad": "Novi Sad", kragujevac: "Kragujevac",
    session: "Program 31.12.", day: "Ceo dan", matinee: "Matine · 06–18 h", evening: "Veče · 18–24 h", note: "Prikazani su i događaji bez potvrđenog početka." },
  en: { city: "City", all: "All cities", belgrade: "Greater Belgrade", other: "Other cities", krusevac: "Kruševac", "novi-sad": "Novi Sad", kragujevac: "Kragujevac",
    session: "31 Dec programme", day: "All day", matinee: "Matinee · 06–18", evening: "Evening · 18–24", note: "Also showing events without a confirmed start." },
  ru: { city: "Город", all: "Все города", belgrade: "Белград и окрестности", other: "Другие города", krusevac: "Крушевац", "novi-sad": "Нови-Сад", kragujevac: "Крагуевац",
    session: "Программа 31.12", day: "Весь день", matinee: "День · 06–18", evening: "Вечер · 18–24", note: "Также показаны события без подтверждённого времени начала." },
};

const cityOptions: CityFilter[] = ["belgrade", "novi-sad", "kragujevac", "krusevac", "other", "all"];

export function CalendarCityFilter({ counts, city, newYear, session, compact = false }: {
  counts: ReadonlyMap<EventCity, number>; city: CityFilter; newYear: boolean; session?: SessionFilter; compact?: boolean;
}) {
  const text = labels[useLocale()];
  const { filtersOpen } = useEventsUi();
  const hideCity = !compact && !filtersOpen;
  const total = Array.from(counts.values()).reduce((sum, count) => sum + count, 0);
  const local = (counts.get("belgrade") ?? 0) + (counts.get("unknown") ?? 0);
  const showCities = !compact || city !== "belgrade" || total > local;
  if (!showCities && !newYear) return null;
  const control = "max-w-full min-w-0 flex-1 rounded-xl border border-border bg-card/95 px-2 py-1 text-foreground focus-visible:outline-2 focus-visible:outline-primary";
  return <div hidden={hideCity && !newYear} className={compact ? "pointer-events-auto max-w-full text-[11px]" : "my-2 text-xs"}>
    <div className={compact ? "flex min-h-9 gap-1" : "flex min-h-11 gap-2"}>
      {showCities ? <select className={control} value={city} aria-label={text.city} data-city-filter="true"
        id={compact ? undefined : "events-extra-filters"} hidden={hideCity}
        onChange={event => replaceCalendarDiscoveryFilters({ city: event.target.value })}>
        {cityOptions.filter(key => key === city || key === "belgrade" || key === "all" || counts.has(key)).map(key =>
          <option key={key} value={key}>{text[key]} · {key === "all" ? total : key === "belgrade" ? local : counts.get(key) ?? 0}</option>)}
      </select> : null}
      {newYear ? <select className={control} value={session ?? ""} aria-label={text.session} data-session-filter="true"
        onChange={event => replaceCalendarDiscoveryFilters({ session: event.target.value })}>
        <option value="">{text.day}</option>
        <option value="matinee">{text.matinee}</option>
        <option value="evening">{text.evening}</option>
      </select> : null}
    </div>
    {session ? <p role="status" className="mt-1 rounded-lg bg-card/95 px-2 py-1 text-foreground">{text.note}</p> : null}
  </div>;
}
