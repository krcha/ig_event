"use client";

import { useLocale } from "@/i18n/client";
import { type SessionFilter } from "@/lib/events/event-city";
import { replaceCalendarDiscoveryFilters } from "./calendar-discovery-query";

const labels = {
  sr: { session: "Program 31.12.", day: "Ceo dan", matinee: "Matine · 06–18 h", evening: "Veče · 18–24 h", note: "Prikazani su i događaji bez potvrđenog početka." },
  en: { session: "31 Dec programme", day: "All day", matinee: "Matinee · 06–18", evening: "Evening · 18–24", note: "Also showing events without a confirmed start." },
  ru: { session: "Программа 31.12", day: "Весь день", matinee: "День · 06–18", evening: "Вечер · 18–24", note: "Также показаны события без подтверждённого времени начала." },
};

export function CalendarSessionFilter({ session, compact = false }: { session?: SessionFilter; compact?: boolean }) {
  const locale = useLocale();
  const text = labels[locale];
  return <div className={compact ? "pointer-events-auto max-w-full text-[11px]" : "my-2 text-xs"}>
    <select className={`max-w-full rounded-xl border border-border bg-card/95 px-2 py-1 text-foreground focus-visible:outline-2 focus-visible:outline-primary ${compact ? "min-h-9" : "min-h-11 w-full"}`}
      value={session ?? ""} aria-label={text.session} data-session-filter="true"
      onChange={event => replaceCalendarDiscoveryFilters({ session: event.target.value })}>
      <option value="">{text.day}</option>
      <option value="matinee">{text.matinee}</option>
      <option value="evening">{text.evening}</option>
    </select>
    {session ? <p role="status" className="mt-1 rounded-lg bg-card/95 px-2 py-1 text-foreground">{text.note}</p> : null}
  </div>;
}
