import type { EventDiscoveryTaxonomy, MusicGenre } from "../taxonomy/event-discovery";
import type { VenueHoursCacheFields } from "../venues/venue-hours-cache";
import { getOpeningThroughArrival, getProgrammeInterval } from "../venues/venue-open-now";
import { getNightlifeDefaultDateKey } from "../events/nightlife-date";
import { estimateTravel, haversineMeters, type Coordinates } from "./location";
import { compareMusicGenres } from "../taxonomy/music-genre-relations";

export type CompassMusicProfile = {
  genres: MusicGenre[];
  basis: "programme" | "recent";
  evidence: "announcement" | "research" | "estimate" | "unknown";
  eventCount: number;
  fromDate?: string;
  toDate?: string;
  sources?: { eventId: string; date: string }[];
};

export type CompassProgramme = {
  id: string;
  title: string;
  date: string;
  time?: string;
  taxonomy: EventDiscoveryTaxonomy;
  evidence?: CompassMusicProfile["evidence"];
};

export type CompassRouteEstimate = {
  origin: Coordinates;
  mode: "foot" | "car";
  distance: number;
  expiresAt: number;
};

export type CompassPlace = Coordinates & {
  id: string;
  name: string;
  address?: string;
  hours?: VenueHoursCacheFields;
  hoursLabel?: string;
  musicProfile?: CompassMusicProfile;
  event?: CompassProgramme;
  otherProgrammes?: CompassProgramme[];
};

export function getCompassGenres(place: CompassPlace): MusicGenre[] {
  return place.musicProfile?.genres ?? place.event?.taxonomy.genres ?? [];
}

export function getCompassMusicBasis(place: CompassPlace): CompassMusicProfile["basis"] {
  return place.musicProfile?.basis ?? "programme";
}

export function matchesVibe(source: CompassPlace, candidate: CompassPlace, vibe: "same" | "different"): boolean {
  const a = source.event?.taxonomy;
  const b = candidate.event?.taxonomy;
  const left = getCompassGenres(source);
  const right = getCompassGenres(candidate);
  if (left.length && right.length) {
    const relation = compareMusicGenres(left, right).kind;
    return vibe === "same" ? relation === "same" || relation === "close" : relation === "contrast";
  }
  const activity = (taxonomy: EventDiscoveryTaxonomy | undefined, genres: MusicGenre[]) => {
    if (genres.length || taxonomy?.categories.some(category => category === "party" || category === "live")) return "music";
    return taxonomy?.categories.find(category => category !== "other");
  };
  const first = activity(a, left);
  const second = activity(b, right);
  if (!first || !second || (first === "music" && second === "music")) return false;
  return vibe === "same" ? first === second : first !== second;
}

export function eventStartedBy(event: Pick<CompassProgramme, "date" | "time">, instant: number): boolean {
  const interval = getProgrammeInterval(event);
  return Boolean(interval && interval.start <= instant);
}

export function eventEndedBeforeArrival(event: Pick<CompassProgramme, "date" | "time">, arrival: number): boolean {
  const end = getProgrammeInterval(event)?.end;
  return end !== undefined && arrival >= end;
}

type ProgrammeClock = {
  date: string;
  time?: string;
  timeStatus?: string;
  timeSource?: string;
  timeEvidenceKind?: string;
};

export function hasProgrammeStart(event: ProgrammeClock): boolean {
  return Boolean(event.time && event.timeStatus === "confirmed" && event.timeSource !== "unknown" &&
    (!event.timeEvidenceKind || event.timeEvidenceKind === "start_time_stated"));
}

export function currentProgramme<T extends ProgrammeClock>(
  events: readonly T[], now: number, outing = getNightlifeDefaultDateKey(new Date(now)),
): T | undefined {
  return activeProgramme(events.filter(hasProgrammeStart), now, outing);
}

function activeProgramme<T extends ProgrammeClock>(events: readonly T[], now: number, outing: string): T | undefined {
  let latest = -Infinity;
  let selected: T | undefined;
  for (const event of events) {
    const range = getProgrammeInterval(event);
    if (!range || range.outing !== outing || range.start > now || range.start <= latest ||
      (range.end !== undefined && now >= range.end)) continue;
    latest = range.start;
    selected = event;
  }
  return selected;
}

export function compassPlaceAt(place: CompassPlace, now: number, outing = getNightlifeDefaultDateKey(new Date(now))): CompassPlace {
  const programmes = place.event ? [place.event, ...(place.otherProgrammes ?? [])] : place.otherProgrammes ?? [];
  const event = activeProgramme(programmes, now, outing);
  if (event === place.event) return place;
  return {
    ...place, event, otherProgrammes: programmes.filter(row => row !== event),
    musicProfile: event ? {
      genres: event.taxonomy.genres, basis: "programme", evidence: event.evidence ?? "unknown", eventCount: 1,
      fromDate: event.date, toDate: event.date, sources: [{ eventId: event.id, date: event.date }],
    } : undefined,
  };
}

export function streetTravelMinutes(route: Pick<CompassRouteEstimate, "distance" | "mode">): number {
  return Math.max(1, Math.ceil(route.distance / (route.mode === "foot" ? 75 : 20_000 / 60)));
}

export function compassCandidates(
  places: readonly CompassPlace[], source: CompassPlace, origin: Coordinates,
  vibe: "same" | "different" | "nearby", now: number,
  routes?: ReadonlyMap<string, CompassRouteEstimate>,
): CompassPlace[] {
  const outing = getNightlifeDefaultDateKey(new Date(now));
  const arrivalOutings = new Map<number, string>();
  const current = compassPlaceAt(source, now, outing);
  const eligible: { place: CompassPlace; distance: number }[] = [];
  for (const location of places) {
    if (location.id === source.id) continue;
    const place = compassPlaceAt(location, now, outing);
    if (vibe !== "nearby" && (!place.event || place.musicProfile?.basis === "recent" || !matchesVibe(current, place, vibe))) continue;
    const estimate = estimateTravel(origin, place);
    const mode = estimate.walkMinutes > 10 ? "car" : "foot";
    const route = routes?.get(place.id);
    const minutes = route && route.expiresAt > now && mode === route.mode && haversineMeters(route.origin, origin) <= 50
      ? streetTravelMinutes(route) : mode === "car" ? estimate.driveMinutes : estimate.walkMinutes;
    const arrival = now + minutes * 60_000;
    if (!Number.isFinite(arrival)) continue;
    if (vibe !== "nearby") {
      const arrivalOuting = arrivalOutings.get(minutes) ?? getNightlifeDefaultDateKey(new Date(arrival));
      arrivalOutings.set(minutes, arrivalOuting);
      if (compassPlaceAt(place, arrival, arrivalOuting).event !== place.event) continue;
    }
    const opening = getOpeningThroughArrival(place.hours, now, arrival);
    if (opening) eligible.push({ place: { ...place, hoursLabel: opening.closingTime }, distance: estimate.meters });
  }
  return eligible.sort((a, b) => a.distance - b.distance).map(({ place }) => place);
}
