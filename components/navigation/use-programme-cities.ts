"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { cityKeys, type CityKey } from "@/lib/events/event-city";
import { programmeMonth } from "@/lib/events/programme-month";

type ProgrammeCities = { month: string; cities?: readonly CityKey[] };

// Loaded only when opening settings. A short, month-specific cache keeps
// repeated visits instant without adding work to calendar or map navigation.
let recent: (ProgrammeCities & { expires: number }) | undefined;
export function useProgrammeCities() {
  const month = programmeMonth(useSearchParams());
  const [loaded, setLoaded] = useState<ProgrammeCities>();
  useEffect(() => {
    if (recent?.month === month && recent.expires > Date.now()) {
      setLoaded(recent);
      return;
    }
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/calendar/cities?month=" + month, { signal: controller.signal });
        if (!response.ok) return;
        const result: ProgrammeCities = await response.json();
        if (controller.signal.aborted || result.month !== month || !Array.isArray(result.cities)) return;
        recent = { month, cities: cityKeys.filter(key => result.cities?.includes(key)), expires: Date.now() + 120_000 };
        setLoaded(recent);
      } catch { /* Belgrade, the saved city and all cities remain available offline. */ }
    }
    queueMicrotask(() => { if (!controller.signal.aborted) void load(); });
    return () => controller.abort();
  }, [month]);
  return loaded?.month === month ? loaded.cities : undefined;
}
