import { haversineMeters, isCoordinates, type Coordinates } from "../travel/location";

type VenueLocation = { venueLatitude?: number; venueLongitude?: number };

export function getVenueCoordinates(event: VenueLocation): Coordinates | null {
  const point = { latitude: event.venueLatitude, longitude: event.venueLongitude };
  return isCoordinates(point) ? point : null;
}

export function sortByVenueDistance<T>(
  items: readonly T[],
  origin: Coordinates,
  eventOf: (item: T) => VenueLocation,
): T[] {
  return items.map(item => {
    const point = getVenueCoordinates(eventOf(item));
    return { item, distance: point ? haversineMeters(origin, point) : Infinity };
  }).sort((a, b) => a.distance === b.distance ? 0 : a.distance - b.distance)
    .map(({ item }) => item);
}
