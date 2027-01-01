import type { EventDiscoveryTaxonomy, MusicGenre } from "../taxonomy/event-discovery";
import { compareMusicGenres, type MusicGenreComparison } from "../taxonomy/music-genre-relations";
import type { VenueHoursCacheFields } from "../venues/venue-hours-cache";
import { currentEventOpening, getBelgradeNow, getOpeningThroughArrival, getProgrammeInterval, type EventOpening } from "../venues/venue-open-now";
import { getNightlifeDefaultDateKey } from "../events/nightlife-date";
import { estimateTravel, haversineMeters, taxiPickupMinutes, type Coordinates } from "./location";
import type { CompassVenueType } from "./venue-profile";
import type { CompassPlan } from "./compass-plan";

export type CompassMusicProfile = {
  genres: MusicGenre[];
  basis: "programme" | "recent";
  evidence: "announcement" | "research" | "estimate" | "unknown";
  eventCount: number;
  fromDate?: string;
  toDate?: string;
  sources?: { eventId: string; date: string }[];
};

export type CompassRouteEstimate = {
  origin: Coordinates;
  mode: "foot" | "car";
  distance: number;
  expiresAt: number;
};

export type CompassPlace = Coordinates & {
  id: string;
  aliasVenueIds?: string[];
  aliasNames?: string[];
  name: string;
  address?: string;
  hours?: VenueHoursCacheFields;
  hoursLabel?: string;
  venueType?: CompassVenueType;
  traits?: string[];
  usualGenres?: MusicGenre[];
  musicProfile?: CompassMusicProfile;
  recentMusicProfile?: CompassMusicProfile;
  event?: { keys?: string[]; id: string; title: string; date: string; time?: string; ticketPrice?: string; taxonomy: EventDiscoveryTaxonomy };
  programmes?: CompassProgramme[];
  eventOpenings?: EventOpening[];
};

export type CompassProgramme = NonNullable<CompassPlace["event"]> & { musicProfile?: CompassMusicProfile };
export type CompassSourceReference = "venue" | { eventId: string };
type CompassMode = "same" | "different";
export type CompassRecommendationReason = "same-genre" | "related-genre" | "same-activity" | "same-venue-type" |
  "contrast-genre-and-venue" | "contrast-genre" | "contrast-activity" | "contrast-venue-type" | "nearby";
type CompassMatch = { score: number; reason: CompassRecommendationReason; basis: "programme" | "venue" };
export type CompassRecommendation = (CompassMatch | { score: null; reason: "nearby"; basis: "nearby" }) & {
  programmeTiming?: "at-arrival" | "unknown-start";
};
export type CompassRankedPlace = CompassPlace & {
  openNow?: boolean;
  distanceMeters?: number;
  closesBeforeArrival?: boolean;
  estimatedHours?: boolean;
  travelMinutes: number;
  travelMode: CompassRouteEstimate["mode"];
  arrival: number;
  eventEndKnown?: boolean;
  recommendation: CompassRecommendation;
  afterArrival?: { minutes: number; until: "programmeEnds" | "venueCloses" };
  explanation?: "likeTonight" | "fitsYou" | "otherOpen" | "furtherDrink" | "alsoType" | "similarAtmosphere";
  startsAt?: number;
  preference?: "savedProgramme" | "favoriteVenue" | "savedGenre";
};
type CompassPreferences = {
  savedEventIds: ReadonlySet<string>;
  favoriteVenueIds: ReadonlySet<string>;
  genres: ReadonlySet<MusicGenre>;
};
type CompassGenreEvidence = { sourceEstimated?: boolean; candidateEstimated?: boolean };

export function getCompassGenres(place: CompassPlace): MusicGenre[] {
  return place.musicProfile?.genres ?? place.event?.taxonomy.genres ?? [];
}

export function getCompassMusicBasis(place: CompassPlace): CompassMusicProfile["basis"] {
  return place.musicProfile?.basis ?? "programme";
}

export function matchesCompassMode(score: number | null | undefined, mode: CompassMode): boolean {
  return score != null && (mode === "same" ? score >= 70 : score <= 30);
}

function musicMatch(relation: MusicGenreComparison, evidence: CompassGenreEvidence = {}): CompassMatch | undefined {
  const estimated = Boolean(evidence.sourceEstimated || evidence.candidateEstimated);
  if (relation.kind === "same") return { score: estimated ? 92 : 100, reason: "same-genre", basis: "programme" };
  if (relation.kind === "close") {
    const score = relation.shared.length ? 94 : 86;
    return { score: estimated ? score - 8 : score, reason: "related-genre", basis: "programme" };
  }
  if (relation.kind === "contrast") {
    if (estimated) return;
    const regionalFolk = [...relation.left, ...relation.right].includes("folk");
    return { score: regionalFolk ? 12 : 20, reason: "contrast-genre", basis: "programme" };
  }
  if (relation.kind === "mixed" && !relation.contrastPairs.length && relation.shared.length) {
    const supportedLeft = new Set([...relation.shared, ...relation.closePairs.map(([left]) => left)]);
    const supportedRight = new Set([...relation.shared, ...relation.closePairs.map(([, right]) => right)]);
    if (!estimated && supportedLeft.size / relation.left.length >= 2 / 3 && supportedRight.size / relation.right.length >= 2 / 3) {
      return { score: 74, reason: "related-genre", basis: "programme" };
    }
  }
}

export function compareCompassMusic(source: readonly MusicGenre[], candidate: readonly MusicGenre[], evidence?: CompassGenreEvidence): CompassMatch | undefined {
  return musicMatch(compareMusicGenres(source, candidate), evidence);
}

function isMusicEvent(taxonomy: EventDiscoveryTaxonomy | undefined): boolean {
  return Boolean(taxonomy && (taxonomy.genres.length || taxonomy.categories.some(category => category === "party" || category === "live")));
}

function musicFormat(taxonomy: EventDiscoveryTaxonomy): "dj" | "live" | undefined {
  const dj = taxonomy.formats.includes("dj-set");
  const live = taxonomy.formats.some(format => format === "concert" || format === "live-performance" || format === "tribute");
  if (dj !== live) return dj ? "dj" : "live";
}

function accountForMusicFormat(match: CompassMatch | undefined, source: EventDiscoveryTaxonomy | undefined, candidate: EventDiscoveryTaxonomy | undefined): CompassMatch | undefined {
  if (!match || match.reason !== "same-genre" || !source || !candidate) return match;
  const sourceFormat = musicFormat(source);
  const candidateFormat = musicFormat(candidate);
  if (sourceFormat && candidateFormat && sourceFormat !== candidateFormat) return { ...match, score: match.score - 8 };
  return match;
}

function compareCompassActivities(source: EventDiscoveryTaxonomy | undefined, candidate: EventDiscoveryTaxonomy | undefined): CompassMatch | undefined {
  if (!source || !candidate) return;
  const sourceMusic = isMusicEvent(source);
  const candidateMusic = isMusicEvent(candidate);
  const sourceCategory = source.primaryCategory;
  const candidateCategory = candidate.primaryCategory;
  const sourceKnown = sourceMusic || sourceCategory !== "other";
  const candidateKnown = candidateMusic || candidateCategory !== "other";
  if (!sourceKnown || !candidateKnown) return;
  if (sourceMusic && candidateMusic) {
    const sourceFormat = musicFormat(source);
    const candidateFormat = musicFormat(candidate);
    if (!sourceFormat || !candidateFormat || source.genres.length || candidate.genres.length) return;
    return sourceFormat === candidateFormat
      ? { score: 75, reason: "same-activity", basis: "programme" }
      : { score: 30, reason: "contrast-activity", basis: "programme" };
  }
  if (sourceMusic !== candidateMusic) return { score: 26, reason: "contrast-activity", basis: "programme" };
  if (source.formats.some(format => format !== "festival" && candidate.formats.includes(format))) {
    return { score: 86, reason: "same-activity", basis: "programme" };
  }
  if (sourceCategory === candidateCategory) {
    return { score: source.formats.length && candidate.formats.length ? 64 : 74, reason: "same-activity", basis: "programme" };
  }
  if (!source.categories.some(category => category !== "other" && candidate.categories.includes(category))) {
    return { score: 28, reason: "contrast-activity", basis: "programme" };
  }
}

export function compareCompassEvents(source: EventDiscoveryTaxonomy, candidate: EventDiscoveryTaxonomy, evidence?: CompassGenreEvidence): CompassMatch | undefined {
  if (source.genres.length && candidate.genres.length) {
    return accountForMusicFormat(compareCompassMusic(source.genres, candidate.genres, evidence), source, candidate);
  }
  return compareCompassActivities(source, candidate);
}

const CONTRASTING_VENUE_TYPES = [
  ["club", "kafana"], ["club", "cocktail-bar"], ["club", "wine-bar"],
  ["cocktail-bar", "kafana"], ["wine-bar", "kafana"], ["live-music-venue", "cocktail-bar"],
] satisfies [CompassVenueType, CompassVenueType][];

function venuesContrast(a: CompassVenueType | undefined, b: CompassVenueType | undefined): boolean {
  return CONTRASTING_VENUE_TYPES.some(([left, right]) => (a === left && b === right) || (a === right && b === left));
}

export function compareCompassPlaces(source: CompassPlace, candidate: CompassPlace, mode: CompassMode): CompassMatch | undefined {
  const sourceGenres = source.musicProfile?.basis === "recent" && source.venueType && !source.event ? [] : getCompassGenres(source);
  const candidateGenres = candidate.musicProfile?.basis === "recent" ? [] : getCompassGenres(candidate);
  const relation = compareMusicGenres(sourceGenres, candidateGenres);
  const a = source.event?.taxonomy;
  const b = candidate.event?.taxonomy;
  const byMusic = accountForMusicFormat(musicMatch(relation, {
    sourceEstimated: source.musicProfile?.evidence === "estimate",
    candidateEstimated: candidate.musicProfile?.evidence === "estimate",
  }), a, b);
  const venueContrast = venuesContrast(source.venueType, candidate.venueType);

  if (byMusic) {
    if (mode === "different" && byMusic.reason === "contrast-genre" && venueContrast) {
      return { score: byMusic.score - 8, reason: "contrast-genre-and-venue", basis: "programme" };
    }
    return byMusic;
  }
  if (sourceGenres.length && candidateGenres.length) return;
  if ((a && a.primaryCategory === "other" && !isMusicEvent(a)) ||
      !b || (b.primaryCategory === "other" && !isMusicEvent(b))) return;
  if (isMusicEvent(a) && isMusicEvent(b) && (!sourceGenres.length || !candidateGenres.length)) return;
  const byActivity = compareCompassActivities(a, b);
  if (byActivity) return byActivity;
  if (a || sourceGenres.length || !source.venueType) return;
  if (mode === "same" && source.venueType === candidate.venueType && b.primaryCategory === "food" && !isMusicEvent(b)) {
    return { score: 90, reason: "same-venue-type", basis: "venue" };
  }
  if (mode === "different" && venueContrast) return { score: 29, reason: "contrast-venue-type", basis: "venue" };
}

export function matchesVibe(source: CompassPlace, candidate: CompassPlace, vibe: CompassMode): boolean {
  return matchesCompassMode(compareCompassPlaces(source, candidate, vibe)?.score, vibe);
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

function programmeStart(event: ProgrammeClock, now: number, outing: string): number | undefined {
  const range = getProgrammeInterval(event);
  if (!range || range.start > now) return;
  if (range.end !== undefined ? now >= range.end : range.outing !== outing) return;
  return range.start;
}

function activeProgramme<T extends ProgrammeClock>(events: readonly T[], now: number, outing: string): T | undefined {
  let latest = -Infinity;
  let selected: T | undefined;
  for (const event of events) {
    const start = programmeStart(event, now, outing);
    if (start === undefined || start <= latest) continue;
    latest = start;
    selected = event;
  }
  return selected;
}

export function isCompassProgrammeInOuting(event: Pick<CompassProgramme, "date" | "time">, now: number): boolean {
  const range = getProgrammeInterval(event);
  return Boolean(range && (range.outing === getNightlifeDefaultDateKey(new Date(now)) ||
    (range.start <= now && range.end !== undefined && now < range.end)));
}

function programmesFor(place: CompassPlace): CompassProgramme[] {
  return place.programmes ?? (place.event ? [{ ...place.event, musicProfile: place.musicProfile }] : []);
}

export function getCompassSourceProgrammes(place: CompassPlace, now: number): CompassProgramme[] {
  const outing = getNightlifeDefaultDateKey(new Date(now));
  return programmesFor(place).flatMap(event => {
    const start = programmeStart(event, now, outing);
    return start === undefined ? [] : [{ event, start }];
  }).sort((a, b) => b.start - a.start).map(({ event }) => event);
}

export function getCompassSourceAt(place: CompassPlace, now: number, reference?: CompassSourceReference): CompassPlace {
  const programmes = reference === "venue" ? [] : getCompassSourceProgrammes(place, now);
  const event = typeof reference === "object"
    ? programmes.find(programme => programme.id === reference.eventId)
    : programmes[0];
  const recent = place.recentMusicProfile ?? (place.musicProfile?.basis === "recent" ? place.musicProfile : undefined);
  const canUseRecent = !reference && (event ? isMusicEvent(event.taxonomy) : !place.venueType);
  const musicProfile = canUseRecent && !event?.taxonomy.genres.length
    ? recent ?? event?.musicProfile : event?.musicProfile;
  return { ...place, event, musicProfile, programmes: undefined, recentMusicProfile: undefined,
    ...(typeof reference === "object" && !event ? { venueType: undefined } : {}) };
}

export const compassPlaceAt = getCompassSourceAt;

export function streetTravelMinutes(route: Pick<CompassRouteEstimate, "distance" | "mode">): number {
  return Math.max(1, Math.ceil(route.distance / (route.mode === "foot" ? 75 : 20_000 / 60)));
}

export function compassPreferences(places: readonly CompassPlace[], savedEventIds: ReadonlySet<string>, favoriteVenueIds: ReadonlySet<string>, now?: number): CompassPreferences {
  const genres = new Set<MusicGenre>();
  if (savedEventIds.size) {
    for (const place of places) {
      for (const programme of programmesFor(place)) {
        if (!savedEventIds.has(programme.id) || programme.musicProfile?.evidence === "estimate") continue;
        if (now !== undefined && !isCompassProgrammeInOuting(programme, now)) continue;
        for (const genre of programme.taxonomy.genres) genres.add(genre);
      }
    }
  }
  return { savedEventIds, favoriteVenueIds, genres };
}

function journey(origin: Coordinates, place: Coordinates, now: number, route?: CompassRouteEstimate, requestedMode?: CompassRouteEstimate["mode"]) {
  const estimate = estimateTravel(origin, place);
  const mode = requestedMode ?? (estimate.walkMinutes > 10 ? "car" : "foot");
  const transit = route && route.expiresAt > now && mode === route.mode && haversineMeters(route.origin, origin) <= 50 &&
    Number.isFinite(route.distance) && route.distance > 0
    ? streetTravelMinutes(route) : mode === "car" ? estimate.driveMinutes : estimate.walkMinutes;
  return { meters: estimate.meters, mode, minutes: transit + (mode === "car" ? taxiPickupMinutes : 0) };
}

// The drinks list describes what is open at search time. A route can change
// the ETA and closing warning, never the distance order or membership.
export function openPlacesByDistance(places: readonly CompassPlace[], source: CompassPlace | undefined,
  origin: Coordinates, now: number, routes: ReadonlyMap<string, CompassRouteEstimate>): CompassRankedPlace[] {
  const seen = new Set(source ? [source.id, ...(source.aliasVenueIds ?? [])] : []);
  const rows: (CompassRankedPlace & { distanceMeters: number })[] = [];
  for (const place of places) {
    const ids = [place.id, ...(place.aliasVenueIds ?? [])];
    if (ids.some(id => seen.has(id))) continue;
    const shift = getOpeningThroughArrival(place.hours, now, now);
    const windows = place.eventOpenings ?? programmesFor(place).flatMap(event => {
      const range = getProgrammeInterval(event);
      return range?.end ? [{ start: range.start, end: range.end }] : [];
    });
    const active = !shift && windows.length ? currentEventOpening(place.hours, windows, now) : undefined;
    if (!shift && !active) continue;
    const { meters, minutes, mode } = journey(origin, place, now, routes.get(place.id));
    if (!Number.isFinite(meters)) continue;
    for (const id of ids) seen.add(id);
    const arrival = now + minutes * 60_000;
    const closing = shift?.closingAt ?? active?.end;
    rows.push({
      ...place, event: undefined, musicProfile: undefined, openNow: true, distanceMeters: meters, arrival,
      travelMinutes: minutes, travelMode: mode, estimatedHours: active?.estimated,
      hoursLabel: shift?.closingTime ?? (active ? getBelgradeNow(active.end).time : undefined),
      closesBeforeArrival: closing !== undefined && closing <= arrival,
      afterArrival: closing !== undefined && closing > arrival
        ? { minutes: Math.floor((closing - arrival) / 60_000), until: "venueCloses" } : undefined,
      recommendation: { score: null, reason: "nearby", basis: "nearby" },
    });
  }
  return rows.sort((a, b) => a.distanceMeters - b.distanceMeters || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

const preferenceMeters = { savedProgramme: 150, favoriteVenue: 100, savedGenre: 50 };

export function compassCandidates(
  places: readonly CompassPlace[], source: CompassPlace | undefined, origin: Coordinates,
  vibe: CompassMode | "nearby", now: number, routes?: ReadonlyMap<string, CompassRouteEstimate>,
  preferences?: CompassPreferences, plan?: CompassPlan,
): CompassRankedPlace[] {
  const outing = getNightlifeDefaultDateKey(new Date(now));
  const arrivalOutings = new Map<number, string>();
  const currentSource = source && getCompassSourceAt(source, now);
  const eligible: { ranked: CompassRankedPlace; distance: number }[] = [];
  for (const place of places) {
    if (place.id === source?.id) continue;
    const programmes = programmesFor(place);
    if (plan && (plan.genre || plan.budget !== undefined) && !programmes.length) continue;
    const event = source && activeProgramme(programmes, now, outing);
    if (vibe !== "nearby" && (!event || event.musicProfile?.basis === "recent")) continue;
    const destination = { ...place, event, musicProfile: event?.musicProfile };
    const match = vibe === "nearby" ? { score: null, reason: "nearby", basis: "nearby" } as const
      : currentSource && compareCompassPlaces(currentSource, destination, vibe);
    if (!match || (vibe !== "nearby" && !matchesCompassMode(match.score, vibe))) continue;
    const { meters, minutes, mode } = journey(origin, place, now, routes?.get(place.id), plan?.mode);
    if (plan?.maxMinutes !== undefined && minutes > plan.maxMinutes) continue;
    const arrival = now + minutes * 60_000;
    if (!Number.isFinite(arrival)) continue;
    if (event || (!source && programmes.length)) {
      const arrivalOuting = arrivalOutings.get(minutes) ?? getNightlifeDefaultDateKey(new Date(arrival));
      arrivalOutings.set(minutes, arrivalOuting);
      const atArrival = activeProgramme(programmes, arrival, arrivalOuting);
      if (!source) {
        destination.event = atArrival;
        destination.musicProfile = atArrival?.musicProfile;
      } else if (atArrival !== event) {
        if (vibe !== "nearby") continue;
        destination.event = undefined;
        destination.musicProfile = undefined;
      }
    }
    const programme = match.basis === "venue" ? undefined : destination.event;
    const opening = getOpeningThroughArrival(place.hours, source ? now : arrival, arrival, programme);
    if (!opening) continue;
    const programmeTiming = match.basis === "programme" ? "at-arrival" : undefined;
    const ranked: CompassRankedPlace = { ...destination, openNow: source ? true : undefined, hoursLabel: opening.closingTime,
      travelMinutes: minutes, travelMode: mode, arrival,
      recommendation: { ...match, programmeTiming } };
    const end = programme && getProgrammeInterval(programme)?.end;
    if (programme) ranked.eventEndKnown = end !== undefined;
    if (end !== undefined && (opening.closingAt === undefined || end <= opening.closingAt)) {
      ranked.afterArrival = { minutes: Math.floor((end - arrival) / 60_000), until: "programmeEnds" };
    } else if (opening.closingAt !== undefined) {
      ranked.afterArrival = { minutes: Math.floor((opening.closingAt - arrival) / 60_000), until: "venueCloses" };
    }
    if ((vibe !== "nearby" || !source) && preferences && (!ranked.afterArrival || ranked.afterArrival.minutes >= 15)) {
      if (programme && preferences.savedEventIds.has(programme.id)) ranked.preference = "savedProgramme";
      else if (preferences.favoriteVenueIds.has(place.id) || place.aliasVenueIds?.some((id) => preferences.favoriteVenueIds.has(id))) ranked.preference = "favoriteVenue";
      else if (destination.musicProfile?.evidence !== "estimate" && programme?.taxonomy.genres.some(genre => preferences.genres.has(genre))) ranked.preference = "savedGenre";
    }
    const bonus = ranked.preference ? Math.min(meters / 2, preferenceMeters[ranked.preference]) : 0;
    eligible.push({ ranked, distance: meters - bonus });
  }
  return eligible.sort((a, b) => a.distance - b.distance).map(({ ranked }) => ranked);
}
