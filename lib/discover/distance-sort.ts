import { sortByVenueDistance } from "../events/venue-distance";
import type { Coordinates } from "../travel/location";
export { getVenueCoordinates as getDiscoverCoordinates } from "../events/venue-distance";

export function sortDiscoverByDistance<T extends { venueLatitude?: number; venueLongitude?: number }>(events: readonly T[], origin: Coordinates): T[] {
  return sortByVenueDistance(events, origin, event => event);
}
