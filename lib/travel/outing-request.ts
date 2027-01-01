import type { CityFilter } from "../events/event-city";
import type { CompassPlace, CompassProgramme } from "./compass";

export type OutingParts = {
  places: CompassPlace[];
  programmes: { venueId: string; programmes: CompassProgramme[]; eventOpenings?: CompassPlace["eventOpenings"] }[];
};
export type OutingPart = keyof OutingParts;

// Keep only the last explicit city's public payload for each tab. Never
// cache coordinates from GPS, results, preferences, errors or cookie lookups.
const recent = new Map<OutingPart, { city: CityFilter; until: number; rows: OutingParts[OutingPart] }>();

export function attachOutingProgrammes(places: OutingParts["places"], groups?: OutingParts["programmes"]) {
  const byVenue = new Map(groups?.map(group => [group.venueId, group]));
  return places.map(place => {
    const ids = [place.id, ...(place.aliasVenueIds ?? [])];
    const programmes = new Map<string, CompassProgramme>();
    const windows: NonNullable<CompassPlace["eventOpenings"]> = [];
    for (const id of ids) {
      const group = byVenue.get(id);
      if (!group) continue;
      for (const event of group.programmes) {
        if (!programmes.has(event.id)) programmes.set(event.id, event);
      }
      if (group.eventOpenings) windows.push(...group.eventOpenings);
    }
    return { ...place, programmes: [...programmes.values()], ...(windows.length ? { eventOpenings: windows } : {}) };
  });
}

export type ProgrammeStatus = "loading" | "ready" | "error";
export function getCompassView(phase: "confirm" | "vibe" | "results", programmes: ProgrammeStatus, needsMusicContext: boolean) {
  if (phase !== "results") return phase;
  if (programmes !== "ready") return "programme-status";
  return needsMusicContext ? "music-status" : "results";
}

export function requestOutingPart<K extends OutingPart>(
  part: K,
  ready: (rows: OutingParts[K]) => void,
  failed: () => void,
  options: { city?: CityFilter; fetcher?: typeof fetch; timeoutMs?: number; refresh?: boolean } = {},
) {
  const { city } = options;
  const started = Date.now();
  const hit = recent.get(part);
  if (city && !options.refresh && hit?.city === city && started < hit.until) {
    ready(hit.rows as OutingParts[K]);
    return () => {};
  }
  recent.delete(part);
  const controller = new AbortController();
  let finished = false;
  const fail = () => {
    if (finished) return;
    finished = true;
    failed();
  };
  const timeout = setTimeout(() => { controller.abort(); fail(); }, options.timeoutMs ?? 18_000);
  const query = new URLSearchParams();
  if (part === "programmes") query.set("view", part);
  if (options.city) query.set("city", options.city);
  const url = query.size ? `/api/travel/places?${query}` : "/api/travel/places";
  void (options.fetcher ?? fetch)(url, { cache: "no-store", signal: controller.signal })
    .then(async response => {
      if (!response.ok) throw new Error("Listings unavailable.");
      const body = await response.json();
      if (!Array.isArray(body?.[part])) throw new Error("Invalid listings.");
      if (finished) return;
      finished = true;
      if (city) recent.set(part, {
        city, rows: body[part],
        until: Math.min(started + 20_000, started - started % 60_000 + 60_000),
      });
      ready(body[part]);
    }).catch(fail).finally(() => clearTimeout(timeout));
  return () => { finished = true; clearTimeout(timeout); controller.abort(); };
}
