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
  role?: "dj" | "band" | "solo";
  style?: string;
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

export function programmeCredits(names: readonly string[]) {
  const rows = new Map<string, { name: string; handle?: string; card?: ArtistCard }>();
  for (const name of names) {
    const { id, card } = artistProfile(name);
    const key = id || name;
    const previous = rows.get(key);
    if (!previous) rows.set(key, { name, card });
    else if (name.startsWith("@") && !previous.name.startsWith("@")) previous.handle = name;
    else if (!name.startsWith("@") && previous.name.startsWith("@")) {
      previous.handle = previous.name;
      previous.name = name;
    }
  }
  return [...rows.values()].map(({name,handle,card}) => ({
    title: handle && !name.toLowerCase().includes(handle.toLowerCase()) ? name + " (" + handle + ")" : name,
    card,
  }));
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
  const explicitFormats = music ? (event.artists ?? []).slice(0,12).flatMap(name =>
    /^dj[ ._-]+\S/i.test(name.trim()) ? ["dj-set"] :
    /\b(band|bend|trio|quartet|kvartet)\b/i.test(name) ? ["live-performance"] : []
  ) : [];
  const formats = taxonomy.formats.length || !music ? taxonomy.formats :
    [...new Set([...explicitFormats, ...profiles.flatMap(p => p.card?.formats ?? [])])]
      .filter(f => ["party", "dj-set", "live-performance", "concert"].includes(f));
  const related = music ? profiles.flatMap(({card}) =>
    card && (!taxonomy.genres.length || taxonomy.genres.some(g => card.genres.includes(g))) ? card.similar ?? [] : []
  ) : [];
  const energy =
    formats.includes("dj-set") || formats.includes("party")
      ? "dance"
      : formats.includes("concert") ||
          formats.includes("live-performance")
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
      ...(venue?.tags?.includes("djNight") ? ["x:djnight"] : []),
      ...(venue?.tags ?? []).map((k) => "x:" + k.toLowerCase()),
    ]),
  ].slice(0, 20);
}
