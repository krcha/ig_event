import "server-only";
import type { ConvexHttpClient } from "convex/browser";
import { api } from "../../convex/_generated/api";
import type { CityFilter } from "../events/event-city";
import { readTravelPart } from "./public-read-client";
import { addDaysToDateKey } from "../events/nightlife-date";
import { sortPublicEventsByDateVenueTimeTitle } from "../events/public-event-sort";
import type { PublicVenue } from "../venues/public-venue-pages";
import { getOpenNowEventWindow } from "../venues/venue-open-now";
import { projectOutingDirectory, projectOutingProgrammes, venueInCity } from "./compass-projection";
import { loadRecommendationWindow } from "./recommendation-window";

let directory: { url: string; until: number; value: Promise<PublicVenue[]> } | undefined;
function loadDirectory(client: ConvexHttpClient): Promise<PublicVenue[]> {
  const now = Date.now();
  if (directory?.url === client.url && directory.until > now) return directory.value;
  const value = client.query(api.venues.listPublicCompassVenues, {});
  directory = { url: client.url, until: Infinity, value };
  void value.then(() => {
    if (directory?.value === value) directory.until = now + 60_000;
  }, () => {
    if (directory?.value === value) directory = undefined;
  });
  return value;
}

export async function loadOutingDirectory(city: CityFilter) {
  return projectOutingDirectory(await readTravelPart(12_000, loadDirectory), city);
}

// Compact recommendations carry a venue ID, without the street or coordinates.
// Match both canonical and alias IDs using the same directory as the compass.
async function cityVenueIds(city: CityFilter) {
  if (city === "all") return null;
  const venues = await readTravelPart(12_000, loadDirectory);
  return new Set(venues.filter(venue => venueInCity(venue, city))
    .flatMap(venue => [venue._id, ...(venue.aliasVenueIds ?? [])]));
}

export async function loadCityRecommendations(window: { fromDate: string; beforeDate: string }, city: CityFilter, timeoutMs: number) {
  const [calendar, ids] = await Promise.all([
    readTravelPart(timeoutMs, client => loadRecommendationWindow(client, window)),
    cityVenueIds(city),
  ]);
  if (!ids) return calendar;
  return { ...calendar, events: calendar.events.filter(event => event.venueId && ids.has(event.venueId)) };
}

export async function loadOutingProgrammes(city: CityFilter) {
  const now = Date.now();
  const open = getOpenNowEventWindow(now);
  const window = { fromDate: open.fromDate, beforeDate: addDaysToDateKey(open.beforeDate, 1) };
  const calendar = await loadCityRecommendations(window, city, 15_000);
  if (calendar.error) throw new Error("Public programmes unavailable.");
  return projectOutingProgrammes(sortPublicEventsByDateVenueTimeTitle(calendar.events), now);
}
