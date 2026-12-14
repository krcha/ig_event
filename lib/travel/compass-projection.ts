import type { PublicEvent } from "../events/public-events";
import { getEventDiscoveryTaxonomy, type MusicGenre } from "../taxonomy/event-discovery";
import { compareMusicGenres } from "../taxonomy/music-genre-relations";
import { getNightlifeDefaultDateKey, addDaysToDateKey } from "../events/nightlife-date";
import type { PublicVenue } from "../venues/public-venue-pages";
import { isCoordinates } from "./location";
import { currentProgramme, hasProgrammeStart, type CompassMusicProfile, type CompassPlace, type CompassProgramme } from "./compass";

export const COMPASS_HISTORY_DAYS = 30;
const musical = (event: PublicEvent) => getEventDiscoveryTaxonomy(event).categories.some(category => category === "party" || category === "live");

function projectProgramme(event: PublicEvent): CompassProgramme {
  const taxonomy = getEventDiscoveryTaxonomy(event);
  const evidence = !taxonomy.genres.length ? "unknown" : event.performerGenreResearch?.estimated ? "estimate" : event.performerGenreResearch?.sources.length ? "research" : "announcement";
  return { id: event._id, title: event.title, date: event.date, time: event.time, taxonomy, evidence };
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
  const event = selected && projectProgramme(selected);
  const direct: CompassMusicProfile | undefined = event && {
    genres: [...event.taxonomy.genres], basis: "programme", evidence: event.evidence ?? "unknown", eventCount: 1,
    fromDate: event.date, toDate: event.date, sources: [{ eventId: event.id, date: event.date }],
  };
  const recent = !direct?.genres.length && (!selected || musical(selected)) && rows.length >= 3
    ? buildRecentVenueMusicProfile(rows, now, historyTruncated) : undefined;
  const musicProfile: CompassMusicProfile = direct?.genres.length ? direct : recent ?? direct ?? { genres: [], basis: "programme", evidence: "unknown", eventCount: 0 };
  return { musicProfile, ...(event ? { event } : {}) };
}

export function projectCompassPlaces(venues: readonly PublicVenue[], events: readonly PublicEvent[], now: number): CompassPlace[] {
  const outing = getNightlifeDefaultDateKey(new Date(now));
  const byVenue = new Map<string, PublicEvent[]>();
  for (const event of events) {
    if (!event.venueId) continue;
    const rows = byVenue.get(event.venueId) ?? [];
    rows.push(event); byVenue.set(event.venueId, rows);
  }
  return venues.flatMap(venue => {
    const point = { latitude: venue.latitude!, longitude: venue.longitude! };
    if (!isCoordinates(point)) return [];
    const rows = byVenue.get(venue._id) ?? [];
    const context = projectCompassMusicContext(rows, now, outing);
    const others = rows.filter(row => row._id !== context.event?.id && row.date >= outing &&
      hasProgrammeStart(row)).map(projectProgramme);
    return [{ ...point, id: venue._id, name: venue.name,
      ...(venue.location ? { address: venue.location } : {}),
      hours: { hoursJson: venue.hoursJson, hoursSource: venue.hoursSource, hoursTimezone: venue.hoursTimezone, hoursExpiresAt: venue.hoursExpiresAt },
      ...(others.length ? { otherProgrammes: others } : {}), ...context,
    }];
  });
}
