import { matchesCity, resolveEventCity, type CityFilter } from "../events/event-city";
import type { PublicEvent } from "../events/public-events";
import type { RecommendationCandidate } from "./event-recommendations";
import { getEventDiscoveryTaxonomy, type MusicGenre } from "../taxonomy/event-discovery";
import { compareMusicGenres } from "../taxonomy/music-genre-relations";
import { getNightlifeDefaultDateKey, addDaysToDateKey } from "../events/nightlife-date";
import { normalizeEventTime } from "../events/event-time";
import { getBelgradeNow, getOpenNowEventWindow, getVenueClosingForEventStart, getOutingProgramme, reviewedNightBounds, type EventOpening } from "../venues/venue-open-now";
import type { PublicVenue } from "../venues/public-venue-pages";
import { isCoordinates, type Coordinates } from "./location";
import { currentProgramme, hasProgrammeStart, eventEndedBeforeArrival, eventStartedBy, isCompassProgrammeInOuting, type CompassMusicProfile, type CompassPlace, type CompassProgramme } from "./compass";
import { programmeKeys, venueCard } from "../taste/profiles";
import { getCompassVenueType } from "./venue-profile";
import { venueRequiresPhysicalDetails } from "../taxonomy/venue-types";
import { groupPublicVenueProfiles } from "../venues/public-venue-groups";

export const COMPASS_HISTORY_DAYS = 30;
const MAX_VENUE_PROGRAMMES = 12;
const musical = (event: PublicEvent) => getEventDiscoveryTaxonomy(event).categories.some(category => category === "party" || category === "live");

type ProgrammeInput = PublicEvent | RecommendationCandidate;

function evidenceFor(event: ProgrammeInput) {
  if ("genreEstimated" in event) return event.genreEstimated ? "estimate" : event.genreResearched ? "research" : "announcement";
  return event.performerGenreResearch?.estimated ? "estimate" : event.performerGenreResearch?.sources.length ? "research" : "announcement";
}

function programmeProfile(event: ProgrammeInput, taxonomy: ReturnType<typeof getEventDiscoveryTaxonomy>): CompassMusicProfile {
  const genres = [...taxonomy.genres];
  return {
    genres, basis: "programme", eventCount: 1,
    evidence: genres.length ? evidenceFor(event) : "unknown",
    fromDate: event.date, toDate: event.date, sources: [{ eventId: event._id, date: event.date }],
  };
}

export function projectCompassEvent(event: ProgrammeInput): CompassProgramme {
  const taxonomy = "genreEstimated" in event ? event.eventTaxonomy : getEventDiscoveryTaxonomy(event);
  const time = hasProgrammeStart(event) ? event.time : undefined;
  return { id: event._id, keys: programmeKeys(event, taxonomy), title: event.title, date: event.date, ...(time ? { time } : {}),
    ...(event.ticketPrice ? { ticketPrice: event.ticketPrice } : {}),
    taxonomy, musicProfile: programmeProfile(event, taxonomy) };
}

export function buildRecentVenueMusicProfile(events: readonly PublicEvent[], now: number, historyTruncated = false): CompassMusicProfile | undefined {
  const today = getNightlifeDefaultDateKey(new Date(now));
  const since = addDaysToDateKey(today, -COMPASS_HISTORY_DAYS);
  const byDate = new Map<string, PublicEvent[]>();
  for (const event of events) {
    if (event.date < since || event.date >= today || !musical(event)) continue;
    const rows = byDate.get(event.date) ?? [];
    if (!rows.some(row => row._id === event._id)) rows.push(event);
    byDate.set(event.date, rows);
  }
  const dates = [...byDate.keys()].sort().reverse().slice(0, 12);
  if (dates.length < 3 || (historyTruncated && dates.length < 12)) return;
  const samples = dates.map(date => ({ date, rows: byDate.get(date)!, genres: [...new Set(byDate.get(date)!.flatMap(row => getEventDiscoveryTaxonomy(row).genres))] }));
  const seeds = [...new Set(samples.flatMap(sample => sample.genres))];
  const candidates = seeds.map(seed => ({ seed, support: samples.filter(sample => {
    const relation = compareMusicGenres([seed], sample.genres).kind;
    return relation === "same" || relation === "close";
  }) })).sort((a, b) => b.support.length - a.support.length || a.seed.localeCompare(b.seed));
  const best = candidates[0];
  if (!best || best.support.length < Math.ceil(dates.length * 2 / 3)) return;
  const genres: MusicGenre[] = [...new Set(best.support.flatMap(sample => sample.genres))].slice(0, 3);
  const rows = best.support.flatMap(sample => sample.rows);
  const dated = best.support.map(sample => sample.date).sort();
  return {
    genres, basis: "recent", evidence: rows.some(row => row.performerGenreResearch?.estimated) ? "estimate" : rows.some(row => row.performerGenreResearch?.sources.length) ? "research" : "announcement",
    eventCount: best.support.length, fromDate: dated[0], toDate: dated.at(-1),
    sources: best.support.slice(0, 3).map(sample => ({
      eventId: sample.rows.find(row => getEventDiscoveryTaxonomy(row).genres.length)!._id, date: sample.date,
    })),
  };
}

export const selectCompassProgramme = currentProgramme;

export function projectCompassMusicContext(rows: readonly PublicEvent[], now: number, outing = getNightlifeDefaultDateKey(new Date(now)), historyTruncated = false): { musicProfile: CompassMusicProfile; event?: CompassPlace["event"] } {
  const selected = currentProgramme(rows, now, outing);
  const event = selected && projectCompassEvent(selected);
  const direct = event?.musicProfile;
  const recent = !direct?.genres.length && (!selected || musical(selected)) && rows.length >= 3
    ? buildRecentVenueMusicProfile(rows, now, historyTruncated) : undefined;
  const musicProfile: CompassMusicProfile = direct?.genres.length ? direct : recent ?? direct ?? { genres: [], basis: "programme", evidence: "unknown", eventCount: 0 };
  return { musicProfile, ...(event ? { event } : {}) };
}

function projectCompassProgrammes(rows: readonly ProgrammeInput[], now: number): CompassProgramme[] {
  const { fromDate, beforeDate } = getOpenNowEventWindow(now);
  const end = addDaysToDateKey(beforeDate, 1);
  const today = getBelgradeNow(now).date;
  return rows.filter(event => event.date >= fromDate && event.date < end && hasProgrammeStart(event))
    .map(projectCompassEvent)
    .filter(event => !eventEndedBeforeArrival(event, now))
    .flatMap(event => {
      const currentOuting = isCompassProgrammeInOuting(event, now);
      if (!currentOuting && event.date < today) return [];
      const start = normalizeEventTime(event.time).startLabel;
      const active = start && currentOuting && eventStartedBy(event, now);
      return [{ event, rank: active ? 0 : start ? 1 : 2, timestamp: `${event.date}T${start ?? ""}` }];
    }).sort((a, b) => a.rank - b.rank || (a.rank === 0 ? b.timestamp.localeCompare(a.timestamp) : a.timestamp.localeCompare(b.timestamp)))
    .slice(0, MAX_VENUE_PROGRAMMES).map(({ event }) => event);
}

function groupByVenue<T extends ProgrammeInput>(events: readonly T[]) {
  const byVenue = new Map<string, T[]>();
  for (const event of events) {
    if (!event.venueId) continue;
    const rows = byVenue.get(event.venueId) ?? [];
    rows.push(event); byVenue.set(event.venueId, rows);
  }
  return byVenue;
}

export function venueInCity(venue: Pick<PublicVenue, "latitude" | "longitude" | "location">, city: CityFilter) {
  return matchesCity(resolveEventCity({
    venueLocation: venue.location, venueLatitude: venue.latitude, venueLongitude: venue.longitude,
  }), city);
}

export function projectOutingDirectory(venues: readonly PublicVenue[], city: CityFilter = "all"): CompassPlace[] {
  const places = venues.filter((venue): venue is PublicVenue & Coordinates =>
    isCoordinates(venue) && venueRequiresPhysicalDetails(venue.category) && venueInCity(venue, city));
  return groupPublicVenueProfiles(places).map(venue => {
    const card = venueCard(venue._id, venue.instagramHandle);
    const venueType = getCompassVenueType(venue) ?? card?.type;
    return { latitude: venue.latitude, longitude: venue.longitude, id: venue._id, name: venue.name,
      ...(venue.aliasVenueIds ? { aliasVenueIds: venue.aliasVenueIds, aliasNames: venue.aliasNames } : {}),
      ...(venue.location ? { address: venue.location } : {}),
      hours: { hoursJson: venue.hoursJson, hoursSource: venue.hoursSource, hoursTimezone: venue.hoursTimezone, hoursExpiresAt: venue.hoursExpiresAt },
      ...(venueType ? { venueType } : {}),
      ...(card?.tags?.length ? { traits: card.tags } : {}),
      ...(card?.genres?.length ? { usualGenres: card.genres } : {}),
    };
  });
}

// Carry only the time bounds needed by event-only venues. Music ranking
// still uses its own capped set of programmes with confirmed starts.
function eventOpenings(rows: readonly ProgrammeInput[], now: number): EventOpening[] {
  const windows: EventOpening[] = [];
  for (const row of rows) {
    const event = hasProgrammeStart(row) ? row : { ...row, time: undefined, timeStatus: "unknown" as const };
    const posted = getOutingProgramme(event);
    const complete = posted.start !== undefined && posted.end !== undefined;
    const bounds = complete ? posted : reviewedNightBounds(event, posted);
    if (bounds?.start === undefined || bounds.end === undefined || bounds.end <= now || bounds.start >= bounds.end) continue;
    windows.push({ start: bounds.start, end: bounds.end, ...(!complete ? { estimated: true } : {}) });
  }
  return windows;
}

export function projectCompassPlaces(venues: readonly PublicVenue[], events: readonly PublicEvent[], now: number): CompassPlace[] {
  const current = getBelgradeNow(now);
  const byVenue = groupByVenue(events);
  return projectOutingDirectory(venues).map(place => {
    const rows = [place.id, ...(place.aliasVenueIds ?? [])].flatMap((id) => byVenue.get(id) ?? []);
    const closing = getVenueClosingForEventStart({ date: current.date, startTime: current.time, venueHours: place.hours });
    return { ...place, ...projectCompassMusicContext(rows, now), ...(closing ? { hoursLabel: closing.time } : {}),
      programmes: projectCompassProgrammes(rows, now), eventOpenings: eventOpenings(rows, now) };
  });
}

export function projectOutingProgrammes(events: readonly RecommendationCandidate[], now: number) {
  const groups = [];
  for (const [venueId, rows] of groupByVenue(events)) {
    const programmes = projectCompassProgrammes(rows, now);
    const windows = eventOpenings(rows, now);
    if (programmes.length || windows.length) groups.push({ venueId, programmes, ...(windows.length ? { eventOpenings: windows } : {}) });
  }
  return groups;
}
