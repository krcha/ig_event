import { getEventSessionLabel } from "../events/event-session";
import type { PublicEvent } from "../events/public-events";
import { artistProfile } from "../taste/profiles";

function normalize(value: string) {
  return value.normalize("NFC").trim().toLowerCase().replace(/\s+/g, " ");
}

export function distinctListings(events: PublicEvent[]) {
  const ids = new Set<string>(), listings = new Set<string>();
  return events.filter(event => {
    if (ids.has(event._id)) return false;
    ids.add(event._id);
    if (!event.venueId || !event.title?.trim() || !event.time || event.timeStatus !== "confirmed") return true;
    const artists = (event.artists ?? []).map(name => artistProfile(name).id || normalize(name)).sort();
    const post = event.instagramPostId || event.instagramPostUrl;
    if (!artists.length && !post) return true;
    const key = JSON.stringify([event.date, event.time, event.venueId, normalize(event.venue),
      normalize(event.title), event.venueLocation, getEventSessionLabel(event), event.displayTimeLabel, artists, artists.length ? null : post]);
    if (listings.has(key)) return false;
    listings.add(key);
    return true;
  });
}
