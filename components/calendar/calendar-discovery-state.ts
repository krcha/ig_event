"use client";

import { useSearchParams } from "next/navigation";
import { useMemo } from "react";
import type { CalendarTimeBandKey } from "@/lib/events/calendar-time-band-definitions";
import { DISCOVERY_CATEGORIES, MUSIC_GENRES } from "@/lib/taxonomy/event-discovery";
import { normalizeHiddenEventCategories } from "@/lib/taxonomy/event-categories";
import { citySelection } from "@/lib/events/event-city";

export type DiscoveryCategory = (typeof DISCOVERY_CATEGORIES)[number]["key"];
export type DiscoveryGenre = (typeof MUSIC_GENRES)[number]["key"];
export type DiscoveryGenreFilter = DiscoveryGenre | "unknown";

export const musicIntents = ["party", "live"] as const;
export const calendarBandLabels: Record<CalendarTimeBandKey, string> = {
  daytime: "Tokom dana",
  evening: "Veče",
  night: "Noć",
  "after-midnight": "Posle ponoći",
  "time-not-announced": "Vreme nije najavljeno",
};

export function useCalendarDiscoveryFilters() {
  const params = useSearchParams();
  const category = params.get("category");
  const genre = params.get("genre");
  const format = params.get("format");
  const hide = params.get("hide");
  const city = citySelection(params.get("city"), Boolean(params.get("venue") || params.get("q")));
  const requestedSession = params.get("session");
  return useMemo(() => {
    const hiddenCategories = normalizeHiddenEventCategories(hide?.split(",") ?? []);
    const categoryValues = new Set(category?.split(","));
    return {
      categories: hiddenCategories.length ? [] : DISCOVERY_CATEGORIES.filter(({ key }) => categoryValues.has(key)).map(({ key }) => key),
      genre: genre === "unknown" ? "unknown" as const : MUSIC_GENRES.find(({ key }) => key === genre)?.key,
      format: format === "stand-up" ? "stand-up" as const : undefined,
      hiddenCategories, city, requestedSession,
    };
  }, [category, genre, format, hide, city, requestedSession]);
}
