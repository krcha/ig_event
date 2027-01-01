"use client";

import { useEffect, useState } from "react";
import { fetchCalendarOverview } from "@/lib/events/calendar-overview-client";
import { resolveEventCity } from "@/lib/events/event-city";

type Counts = Map<string, Record<string, number>>;

async function loadCounts(weekStart: string): Promise<Counts> {
  const { groups, venues } = await fetchCalendarOverview({ weekStart, month: weekStart.slice(0, 7), scope: "week" });
  const cities = new Map(venues.map(venue => [venue.value, resolveEventCity({ venueLocation: venue.location })]));
  const counts: Counts = new Map();
  for (const group of groups) {
    const city = cities.get(group.venueValue) ?? "unknown";
    const day = counts.get(group.date) ?? { all: 0 };
    day[city] = (day[city] ?? 0) + group.count;
    day.all += group.count;
    counts.set(group.date, day);
  }
  return counts;
}

// The week strip is desktop-only. Its optional counts must never hold the
// server response open or compete with the selected day's pins on phones.
export function useMapWeekCounts(weekStart: string, selectedDate: string) {
  const [result, setResult] = useState<{ start: string; counts: Counts | null }>();
  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 1024px)");
    let active = true;
    let pending = false;
    function refresh() {
      if (pending || !desktop.matches || document.visibilityState === "hidden") return;
      pending = true;
      void loadCounts(weekStart).then(
        counts => { if (active) setResult({ start: weekStart, counts }); },
        () => { if (active) setResult({ start: weekStart, counts: null }); },
      ).finally(() => { pending = false; });
    }
    refresh();
    desktop.addEventListener("change", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      active = false;
      desktop.removeEventListener("change", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [weekStart, selectedDate]);
  return result?.start === weekStart ? result.counts : undefined;
}
