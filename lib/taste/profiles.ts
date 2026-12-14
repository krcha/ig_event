import type {
  EventDiscoveryTaxonomy,
  MusicGenre,
} from "../taxonomy/event-discovery";
import type { CompassVenueType } from "../travel/venue-profile";
import { artistKey } from "./identity";
import artistRows from "./data/artists";
import venueRows from "./data/venues";
import aliasRows from "./data/aliases";

type VenueCard = {
  handle: string;
  type: CompassVenueType;
  tags?: string[];
  price?: string;
  maps?: string;
  genres?: MusicGenre[];
  formats?: string[];
};
type ArtistCard = {
  count: number;
  venues: string[];
  genres: MusicGenre[];
  formats: string[];
  scenes: string[];
  similar?: string[];
};
const venues = new Map(Object.entries(venueRows) as [string, VenueCard][]);
const artists = new Map(Object.entries(artistRows) as [string, ArtistCard][]);
const aliases = new Map<string, string>(Object.entries(aliasRows));
export function venueCard(id?: string, handle?: string) {
  const profile = id ? venues.get(id) : undefined;
  if (
    handle &&
    profile?.handle !== handle.trim().replace(/^@/, "").toLowerCase()
  )
    return;
  return profile;
}
export function artistProfile(name: string) {
  const raw = artistKey(name);
  const id = aliases.get(raw) ?? raw;
  return { id, card: artists.get(id) };
}

export function programmeKeys(
  event: { venueId?: string; artists?: string[]; ticketPrice?: string },
  taxonomy: EventDiscoveryTaxonomy,
) {
  const profiles = (event.artists ?? [])
    .slice(0, 12)
    .map(artistProfile)
    .filter((p) => p.id);
  const venue = venueCard(event.venueId);
  const music = taxonomy.categories.some((c) => c === "party" || c === "live");
  const style =
    music && !taxonomy.genres.length
      ? profiles.flatMap((p) => p.card?.genres ?? [])
      : [];
  const formats =
    taxonomy.formats.length || !music
      ? taxonomy.formats
      : profiles
          .flatMap((p) => p.card?.formats ?? [])
          .filter((f) =>
            ["party", "dj-set", "live-performance", "concert"].includes(f),
          );
  const related =
    music && !taxonomy.genres.length
      ? profiles.flatMap((p) => p.card?.similar ?? [])
      : [];
  const energy =
    taxonomy.formats.includes("dj-set") || taxonomy.formats.includes("party")
      ? "dance"
      : taxonomy.formats.includes("concert") ||
          taxonomy.formats.includes("live-performance")
        ? "live"
        : undefined;
  return [
    ...new Set([
      ...(event.venueId ? ["v:" + event.venueId] : []),
      "c:" + taxonomy.primaryCategory,
      ...taxonomy.genres.map((g) => "g:" + g),
      ...formats.slice(0, 3).map((f) => "f:" + f),
      ...(venue ? ["t:" + venue.type] : []),
      ...profiles.map((p) => "a:" + p.id),
      ...(energy ? ["x:" + energy] : []),
      ...style.map((g) => "g:" + g),
      ...related.slice(0, 3).map((id) => "s:" + id),
      ...(venue?.tags ?? []).map((k) => "x:" + k),
    ]),
  ].slice(0, 20);
}
