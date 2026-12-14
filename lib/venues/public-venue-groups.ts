import { venueRequiresPhysicalDetails } from "../taxonomy/venue-types";
import { getVenueOperatingStatus, parseVenueHoursJson } from "./venue-hours-cache";

type Profile = {
  _id: string;
  name: string;
  instagramHandle: string;
  category?: string | null;
  aliases?: string[];
  location?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  googlePlaceId?: string | null;
  hoursJson?: string | null;
  publicStatus?: string;
};

type Grouped<T extends Profile> = T & { aliasVenueIds?: T["_id"][]; aliasNames?: string[] };

// Editorial matches. A shared building, pin or Google listing alone cannot identify a room.
const reviewed = [
  {
    profile: ["bamclubbelgrade", "BAM Club"],
    street: "Jevrejska 24",
    others: [["jazzclubbam", "Jazz Club BAM Belgrade"], ["bamklub011", "BAM CLUB BELGRADE"]],
  },
  {
    profile: ["sipajnepitajkafana", "SIPAJ, NE PITAJ"],
    street: "Bulevar vojvode Mišića 11",
    others: [["kafanasipajnepitaj", "SIPAJ, NE PITAJ"]],
  },
  {
    profile: ["apexlab.beograd", "APEX LAB Beograd"],
    street: "Strahinjića Bana 71",
    others: [["lako_lounge", "Lako → now APEX LAB"]],
  },
] as const;

function eligible(venue: Profile) {
  return (!venue.publicStatus || venue.publicStatus === "published") && venueRequiresPhysicalDetails(venue.category);
}

function sameSite(main: Profile, other: Profile, street: string) {
  if (main.googlePlaceId && other.googlePlaceId && main.googlePlaceId !== other.googlePlaceId) return false;
  if (!Number.isFinite(main.latitude) || !Number.isFinite(main.longitude) ||
      main.latitude !== other.latitude || main.longitude !== other.longitude ||
      main.location?.split(",")[0].trim() !== street || other.location?.split(",")[0].trim() !== street) return false;
  const hours = parseVenueHoursJson(main.hoursJson);
  const alternative = parseVenueHoursJson(other.hoursJson);
  if (!hours && alternative) return false;
  return getVenueOperatingStatus(hours) === getVenueOperatingStatus(alternative);
}

export function groupPublicVenueProfiles<T extends Profile>(venues: readonly T[]): Grouped<T>[] {
  const profiles = new Map<string, T | null>();
  for (const venue of venues) {
    if (!eligible(venue)) continue;
    const handle = venue.instagramHandle?.trim().replace(/^@/u, "").toLowerCase();
    if (handle) profiles.set(handle, profiles.has(handle) ? null : venue);
  }
  const grouped = new Map<string, Grouped<T>>();
  const hidden = new Set<string>();
  for (const { profile: [handle, name], street, others } of reviewed) {
    const main = profiles.get(handle);
    if (!main || main.name !== name) continue;
    const matches = others.flatMap(([alternative, label]) => {
      const candidate = profiles.get(alternative);
      return candidate && candidate.name === label && main._id !== candidate._id && sameSite(main, candidate, street)
        ? [candidate] : [];
    });
    if (!matches.length) continue;
    // A legacy directory-only handle shares the verified Jazz Club BAM profile's exact name.
    const legacy = profiles.get("jazz.club.bam");
    if (legacy && matches.some((item) => item === profiles.get("jazzclubbam") && item.name === legacy.name) &&
        !legacy.location && !legacy.googlePlaceId && !legacy.hoursJson && legacy.latitude == null && legacy.longitude == null) {
      matches.push(legacy);
    }
    for (const item of matches) hidden.add(item._id);
    const aliasNames = [...new Set(matches.map((item) => item.name).filter((label) => label !== name))];
    grouped.set(main._id, {
      ...main,
      aliases: [...new Set([...(main.aliases ?? []), ...aliasNames,
        ...matches.flatMap((item) => [item.instagramHandle, ...(item.aliases ?? [])])])],
      aliasVenueIds: matches.map((item) => item._id),
      ...(aliasNames.length ? { aliasNames } : {}),
    });
  }
  return venues.flatMap((venue) => hidden.has(venue._id) ? [] : [grouped.get(venue._id) ?? venue]);
}
