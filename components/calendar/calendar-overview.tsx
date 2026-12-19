"use client";
import { useSelectedCity } from "@/components/providers/city-provider";
import { useLocale } from "@/i18n/client";
import { eventNoun } from "@/lib/i18n/display";
import { matchesCity, resolveEventCity, type CityFilter, type EventCity } from "@/lib/events/event-city";
import { PublicText } from "@/components/i18n/public-text";


import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { buildCalendarOverviewPresentation, type CalendarDaySnapshot, type CalendarOverviewData, type CalendarOverviewOptions } from "@/lib/events/calendar-overview-data";
import { calendarOverviewKey, fetchCalendarOverview, peekCalendarOverview, CALENDAR_OVERVIEW_TTL_MS } from "@/lib/events/calendar-overview-client";
import { normalizeHiddenEventCategories } from "@/lib/taxonomy/event-categories";
import type { PublicEventVenueFilterOption } from "@/lib/events/public-event-venue-filter";

type OverviewContextValue = {
  options: CalendarOverviewOptions;
  selectedDay: CalendarDaySnapshot;
  selectedCount: number;
  selectedVenueCities: Record<string, EventCity>;
  ready: boolean;
  refreshing: boolean;
  openNow: boolean;
  selectedDate: string;
  presentation: ReturnType<typeof buildCalendarOverviewPresentation> | null;
  venues: PublicEventVenueFilterOption[];
};
const OverviewContext = createContext<OverviewContextValue | null>(null);

function useOverviewResource(options: CalendarOverviewOptions) {
  const key = calendarOverviewKey(options);
  const [resource, setResource] = useState<{ key: string; data: CalendarOverviewData } | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [refreshingKey, setRefreshingKey] = useState<string | null>(null);
  const { month, weekStart, q, venue, scope } = options;
  useEffect(() => {
    let active = true;
    let deferred: ReturnType<typeof setTimeout> | undefined;
    const currentOptions = { month, weekStart, q, venue, scope };
    const refresh = () => {
      clearTimeout(deferred);
      if (document.visibilityState === "hidden") return;
      if (document.querySelector("[data-calendar-loading-day]") || document.documentElement.dataset.navigationPending === "true") {
        deferred = setTimeout(refresh, 250);
        return;
      }
      if (!peekCalendarOverview(currentOptions)) setRefreshingKey(key);
      void fetchCalendarOverview(currentOptions).then(data => {
        if (!active) return;
        setResource({ key, data });
        setFailedKey(null);
        setRefreshingKey(null);
      }).catch(() => { if (active) { setFailedKey(key); setRefreshingKey(null); } });
    };
    refresh();
    const interval = setInterval(refresh, CALENDAR_OVERVIEW_TTL_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      active = false;
      clearTimeout(deferred);
      clearInterval(interval);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [key, month, weekStart, q, venue, scope]);
  const data = resource?.key === key ? resource.data : undefined;
  return { data, failed: failedKey === key, refreshing: refreshingKey === key };
}

// Keep the overview cache shared between cities. Prefer today's full location
// (including GPS) when the same venue also appears in a compact week/month row.
export function calendarOverviewForCity(data: CalendarOverviewData, city: CityFilter, selectedVenueCities: Record<string, EventCity>) {
  if (city === "all") return data;
  const venues = data.venues.filter(venue =>
    matchesCity(selectedVenueCities[venue.value] ?? resolveEventCity({ venueLocation: venue.location }), city));
  const values = new Set(venues.map(venue => venue.value));
  return { ...data, venues, groups: data.groups.filter(group => values.has(group.venueValue)) };
}

export function CalendarOverviewProvider({ options, selectedDay: snapshot, selectedVenueCities, openNow, children }: {
  options: CalendarOverviewOptions;
  selectedDay: CalendarDaySnapshot;
  selectedVenueCities: Record<string, EventCity>;
  openNow: boolean;
  children: ReactNode;
}) {
  const city = useSelectedCity();
  const hiddenKey = useSearchParams().get("hide") ?? "";
  const { month, weekStart, q, venue } = options;
  const { data, failed, refreshing } = useOverviewResource({ month: weekStart.slice(0, 7), weekStart, q, venue, scope: "week" });
  const selectedDay = useMemo(() => ({
    date: snapshot.date,
    groups: snapshot.groups.filter(group => matchesCity(selectedVenueCities[group.venueValue] ?? "unknown", city)),
  }), [snapshot, city, selectedVenueCities]);
  const filtered = useMemo(() => data && calendarOverviewForCity(data, city, selectedVenueCities), [data, city, selectedVenueCities]);
  const hidden = useMemo(() => normalizeHiddenEventCategories(hiddenKey.split(",")), [hiddenKey]);
  const selectedCount = selectedDay.groups.reduce((total, group) => hidden.includes(group.category) ? total : total + group.count, 0);
  const presentation = useMemo(() => buildCalendarOverviewPresentation(
    filtered ?? { groups: [], venues: [], generatedAt: 0 }, { month, weekStart, q, venue }, openNow ? undefined : selectedDay, hidden,
  ), [filtered, month, weekStart, q, venue, openNow, selectedDay, hidden]);
  const value = useMemo(() => ({ options, selectedDay, selectedCount, selectedVenueCities, ready: Boolean(filtered), refreshing, openNow,
    selectedDate: selectedDay.date, presentation, venues: filtered?.venues ?? [] }),
    [options, selectedDay, selectedCount, selectedVenueCities, filtered, refreshing, openNow, presentation]);
  return <OverviewContext.Provider value={value}>
    {children}
    {failed ? <p className="px-1 text-xs text-muted-foreground" role="status"><PublicText text={"Calendar counts are temporarily unavailable. Events are still available."} /></p> : null}
  </OverviewContext.Provider>;
}

export function useCalendarMonthOverview(month: string, weekStart: string) {
  const overview = useContext(OverviewContext);
  const hiddenKey = useSearchParams().get("hide") ?? "";
  const city = useSelectedCity();
  const selectedVenueCities = overview?.selectedVenueCities;
  const { q, venue } = overview?.options ?? {};
  const selectedDay = overview?.openNow ? undefined : overview?.selectedDay;
  const { data, failed } = useOverviewResource({ month, weekStart, q, venue, scope: "month" });
  const days = useMemo(() => data && buildCalendarOverviewPresentation(
    calendarOverviewForCity(data, city, selectedVenueCities ?? {}), { month, weekStart, q, venue }, selectedDay, normalizeHiddenEventCategories(hiddenKey.split(",")),
  ).days, [data, city, selectedVenueCities, month, weekStart, q, venue, selectedDay, hiddenKey]);
  return { days, failed };
}

export function useCalendarOverviewDays<T extends { dayKey: string; eventCount: number; categoryCounts?: unknown }>(days: T[]): T[] {
  const overview = useContext(OverviewContext);
  return useMemo(() => days.map(day => {
    if (!overview) return day;
    const selected = !overview.openNow && day.dayKey === overview.selectedDate;
    const counts = overview.presentation?.days.get(day.dayKey);
    return { ...day, eventCount: counts?.eventCount ?? 0, ...(counts ? { categoryCounts: counts.categoryCounts } : {}), countsPending: !selected && !overview.ready };
  }), [days, overview]);
}

export function CalendarStatValue({ statKey, fallback }: { statKey: "events" | "active-days" | "venues" | "weekend"; fallback: number }) {
  const overview = useContext(OverviewContext);
  const pending = overview && !overview.openNow && !overview.ready;
  const value = overview?.openNow ? fallback : overview?.presentation?.metrics[statKey] ?? fallback;
  return <span aria-busy={pending || overview?.refreshing || undefined} data-calendar-stat-value={statKey}>{pending ? "\u2014" : value}</span>;
}

export function CalendarSelectedDayTotal() {
  const locale = useLocale();
  const count = useContext(OverviewContext)?.selectedCount ?? 0;
  return <><span data-calendar-mobile-day-count="true">{count}</span> {eventNoun(locale, count)} {{ sr: "ukupno", ru: "всего", en: "in total", de: "insgesamt", fr: "au total", es: "en total", it: "in totale" }[locale]}</>;
}

export function BelgradeGuide({ children }: { children: ReactNode }) {
  return useSelectedCity() === "belgrade" ? children : null;
}

export function CalendarVenueSelect({ className, selected, selectedLabel }: {
  className?: string;
  selected?: string;
  selectedLabel?: string;
}) {
  const overview = useContext(OverviewContext);
  const venues = overview?.venues ?? [];
  return <select className={className} defaultValue={selected ?? ""} key={selected ?? ""} name="venue">
    <option value=""><PublicText text={"All venues"} /></option>
    {selected && selectedLabel && !venues.some(venue => venue.value === selected) ? <option value={selected}>{selectedLabel}</option> : null}
    {venues.map(venue => <option key={venue.value} value={venue.value}>{venue.label}</option>)}
  </select>;
}
