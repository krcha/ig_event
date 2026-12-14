import { toSearchableText } from "../pipeline/venue-normalization";

export function nextEventsByVenue<T extends { venue: string; venueId?: string; status?: string }>(
  venues: readonly { _id: string; name: string }[],
  events: readonly T[],
  compare: (left: T, right: T) => number,
): Map<string, T> {
  const byName = new Map<string, string | null>();
  function register(name: string, id: string) {
    const key = toSearchableText(name);
    if (key) byName.set(key, byName.has(key) && byName.get(key) !== id ? null : id);
  }
  for (const venue of venues) register(venue.name, venue._id);
  for (const event of events) if (event.venueId) register(event.venue, event.venueId);

  const next = new Map<string, T>();
  for (const event of events) {
    if (event.status && event.status !== "approved") continue;
    const id = event.venueId ?? byName.get(toSearchableText(event.venue));
    if (!id) continue;
    const previous = next.get(id);
    if (!previous || compare(event, previous) < 0) next.set(id, event);
  }
  return next;
}
