import { isCoordinates, type Coordinates } from "../travel/location";
import type { PlanEvent } from "./plan-events";

type Part = { href: string; from: number; to: number };
type Stop = { point: string; from: number; to: number };

function point(coords: Coordinates) {
  return coords.latitude + "," + coords.longitude;
}

export function googleWalkTo(coordinates: string) {
  return "https://www.google.com/maps/dir/?api=1&travelmode=walking&destination=" + encodeURIComponent(coordinates);
}

/** Event numbers are one-based. A connecting origin belongs to the previous part. */
export function googleWalkingLinks(events: readonly PlanEvent[], origin?: Coordinates, maxWaypoints = 9) {
  const stops: Stop[] = [];
  const missing: number[] = [];
  for (const [i, event] of events.entries()) {
    const coords = { latitude: event.venueLatitude, longitude: event.venueLongitude };
    if (!isCoordinates(coords)) {
      missing.push(i + 1);
      continue;
    }
    const previous = stops.at(-1);
    const location = point(coords);
    if (previous?.to === i && previous.point === location) previous.to = i + 1;
    else stops.push({ point: location, from: i + 1, to: i + 1 });
  }

  // One destination in addition to the waypoints. Numeric coordinates alone
  // keep even the largest link (11 points including origin) well below 2048.
  const limit = Number.isFinite(maxWaypoints) ? Math.max(0, Math.min(9, Math.floor(maxWaypoints))) : 9;
  const parts: Part[] = [];
  let start = isCoordinates(origin) ? point(origin) : undefined;
  // With no origin, let Maps ask the walker where to begin a single-stop
  // walk. For multiple stops, the first place anchors the chosen order.
  if (!start && stops.length === 1) {
    const { point, from, to } = stops[0];
    return { parts: [{ href: googleWalkTo(point), from, to }], missing };
  }
  const first = start ? 0 : 1;
  if (!start) start = stops[0]?.point;
  for (let i = first; i < stops.length; i += limit + 1) {
    const end = Math.min(i + limit, stops.length - 1);
    const params = new URLSearchParams({ api: "1", travelmode: "walking", destination: stops[end].point });
    if (start) params.set("origin", start);
    if (end > i) params.set("waypoints", stops.slice(i, end).map(stop => stop.point).join("|"));
    parts.push({ href: "https://www.google.com/maps/dir/?" + params, from: stops[i === first ? 0 : i].from, to: stops[end].to });
    start = stops[end].point;
  }
  return { parts, missing };
}
