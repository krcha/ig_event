"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import type { CityKey } from "@/lib/events/event-city";
import { programmeMonth } from "@/lib/events/programme-month";

export type ProgrammeCities = { month: string; cities?: readonly CityKey[] };

// The root layout persists across calendar navigation. Both headers use the
// same request, and a late response cannot populate a different month's menu.
export function useProgrammeCities(initial?: ProgrammeCities) {
  const month = programmeMonth(useSearchParams());
  const [loaded, setLoaded] = useState<ProgrammeCities>();
  useEffect(() => {
    if (!initial) return;
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/calendar/cities?month=" + month, { signal: controller.signal });
        if (!response.ok) throw new Error("City list unavailable");
        const result: ProgrammeCities = await response.json();
        if (!controller.signal.aborted && result.month === month) setLoaded(result);
      } catch {
        if (!controller.signal.aborted) setLoaded(current => current?.month === month ? current : { month, cities: [] });
      }
    }
    if (month !== initial.month || !initial.cities) void load();
    return () => controller.abort();
  }, [month, initial]);
  if (initial?.month === month && initial.cities) return initial.cities;
  return loaded?.month === month ? loaded.cities : undefined;
}
