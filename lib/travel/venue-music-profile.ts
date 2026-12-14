import "server-only";

import { ConvexHttpClient } from "convex/browser";
import type { FunctionReference } from "convex/server";
import { getCalendarConvexUrl } from "../events/calendar-convex-url";
import type { PublicEvent } from "../events/public-events";
import { projectCompassMusicContext } from "./compass-projection";
import type { CompassMusicProfile, CompassPlace } from "./compass";
import { addDaysToDateKey, getNightlifeDefaultDateKey } from "../events/nightlife-date";
import { getBelgradeNow } from "../venues/venue-open-now";

export type VenueMusicContext = { musicProfile: CompassMusicProfile; event?: CompassPlace["event"] };
const query = "venues:getPublicVenueMusicEvents" as unknown as FunctionReference<"query">;
type MusicWindow = { events: PublicEvent[]; historyTruncated?: boolean };
const cache = new Map<string, { until: number; value: Promise<MusicWindow> }>();
let activeQueries = 0;

async function loadVenueMusicRows(venueId: string): Promise<MusicWindow> {
  const requestedAt = Date.now();
  const today = getNightlifeDefaultDateKey(new Date(requestedAt));
  const beforeDate = addDaysToDateKey(getBelgradeNow(requestedAt).date, 1);
  const key = `${venueId}:${today}:${beforeDate}`;
  const hit = cache.get(key);
  if (hit && hit.until > requestedAt) return hit.value;
  if (activeQueries >= 4) throw new Error("Music lookup is busy. Please retry.");
  const url = getCalendarConvexUrl();
  if (!url) throw new Error("Music data is unavailable.");
  const controller = new AbortController();
  const client = new ConvexHttpClient(url, {
    fetch: (input, init) => fetch(input, { ...init, signal: controller.signal, cache: "no-store" }),
  });
  activeQueries++;
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("Music lookup timed out."));
    }, 6000);
  });
  const pending = Promise.race([client.query(query, { id: venueId, today, beforeDate }), deadline])
    .then((result: MusicWindow | null) => result ?? { events: [] })
    .finally(() => { clearTimeout(timer); activeQueries--; });
  cache.delete(key);
  cache.set(key, { until: requestedAt + 60_000, value: pending });
  while (cache.size > 128) cache.delete(cache.keys().next().value!);
  pending.catch(() => { if (cache.get(key)?.value === pending) cache.delete(key); });
  return pending;
}

export async function loadVenueMusicContext(venueId: string): Promise<VenueMusicContext> {
  const { events, historyTruncated } = await loadVenueMusicRows(venueId);
  return projectCompassMusicContext(events, Date.now(), undefined, historyTruncated);
}
