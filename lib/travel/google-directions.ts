import { isCoordinates, type Coordinates } from "./location";

export function googleDirectionsHref(point: Coordinates, mode: "walking" | "driving" = "walking"): string | null {
  if (!isCoordinates(point)) return null;
  const params = new URLSearchParams({
    api: "1",
    destination: `${point.latitude},${point.longitude}`,
    travelmode: mode,
  });
  return `https://www.google.com/maps/dir/?${params}`;
}
