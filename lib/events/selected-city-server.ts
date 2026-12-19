import "server-only";
import { ConvexHttpClient } from "convex/browser";
import { cookies } from "next/headers";
import { api } from "@/convex/_generated/api";
import { getCalendarConvexUrl } from "./calendar-convex-url";
import { getCalendarDateKeyInTimeZone } from "./nightlife-date";
import { CITY_COOKIE, cityKeys, preferredCity, type CityFilter, type CityKey } from "./event-city";

let cache: { today: string; until: number; result: Promise<CityKey[] | undefined> } | undefined;

// Share one in-flight query across requests and both responsive headers.
export function getProgrammeCities(): Promise<CityKey[] | undefined> {
  const today = getCalendarDateKeyInTimeZone();
  const url = getCalendarConvexUrl();
  if (!url) return Promise.resolve(undefined);
  if (cache?.today === today && cache.until > Date.now()) return cache.result;
  const result = (async () => {
    try {
      const client = new ConvexHttpClient(url, {
        fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(8000) }),
      });
      const keys = await client.query(api.venues.listPublicProgrammeCities, { today });
      return cityKeys.filter(key => keys.includes(key));
    } catch {
      // A transient read failure must not make the rest of the app unavailable.
      if (cache?.today === today) cache.until = Date.now() + 10_000;
      return undefined;
    }
  })();
  cache = { today, until: Date.now() + 120_000, result };
  return result;
}

export async function getSelectedCity(value?: string | string[]): Promise<CityFilter> {
  const stored = (await cookies()).get(CITY_COOKIE)?.value;
  const explicit = Array.isArray(value) ? value[0] : value;
  const city = preferredCity(explicit, stored);
  // Preserve direct links to smaller cities without reopening an obsolete saved filter.
  if (explicit || city === "belgrade" || city === "all") return city;
  const choices = await getProgrammeCities();
  return choices && (city === "other" || !choices.includes(city)) ? "belgrade" : city;
}
