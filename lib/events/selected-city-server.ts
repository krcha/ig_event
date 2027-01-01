import "server-only";
import { ConvexHttpClient } from "convex/browser";
import { cookies, headers } from "next/headers";
import { api } from "@/convex/_generated/api";
import { getCalendarConvexUrl } from "./calendar-convex-url";
import { getNightlifeDefaultDateKey } from "./nightlife-date";
import { PROGRAMME_MONTH_HEADER, isProgrammeMonth } from "./programme-month";
import { CITY_COOKIE, cityKeys, preferredCity, type CityFilter, type CityKey } from "./event-city";

type ProgrammeCityCache = Map<string, { until: number; result: Promise<CityKey[] | undefined> }>;
const cityCacheKey = Symbol.for("eventzeka.programme-cities.v1");
const cache: ProgrammeCityCache = (globalThis as typeof globalThis & {
  [cityCacheKey]?: ProgrammeCityCache;
})[cityCacheKey] ??= new Map();

export async function requestProgrammeMonth() {
  const month = (await headers()).get(PROGRAMME_MONTH_HEADER);
  return isProgrammeMonth(month) ? month : getNightlifeDefaultDateKey().slice(0, 7);
}

// Bound the month cache and share each in-flight read across requests.
export function getProgrammeCities(month: string): Promise<CityKey[] | undefined> {
  const url = getCalendarConvexUrl();
  if (!url || !isProgrammeMonth(month)) return Promise.resolve(undefined);
  const key = url + ":" + month;
  const entry = cache.get(key);
  if (entry && entry.until > Date.now()) return entry.result;
  const result = (async () => {
    try {
      const client = new ConvexHttpClient(url, {
        fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(8000) }),
      });
      const keys = await client.query(api.venues.listPublicProgrammeCities, { month });
      return cityKeys.filter(key => keys.includes(key));
    } catch {
      // A transient read failure must not make the rest of the app unavailable.
      cache.delete(key);
      return undefined;
    }
  })();
  cache.delete(key);
  if (cache.size >= 24) cache.delete(cache.keys().next().value!);
  cache.set(key, { until: Date.now() + 120_000, result });
  return result;
}

export async function getSelectedCity(value?: string | string[]): Promise<CityFilter> {
  const stored = (await cookies()).get(CITY_COOKIE)?.value;
  const explicit = Array.isArray(value) ? value[0] : value;
  const city = preferredCity(explicit, stored);
  // Preserve direct links to smaller cities without reopening an obsolete saved filter.
  if (explicit || city === "belgrade" || city === "all") return city;
  const choices = await getProgrammeCities(await requestProgrammeMonth());
  return choices && (city === "other" || !choices.includes(city)) ? "belgrade" : city;
}
