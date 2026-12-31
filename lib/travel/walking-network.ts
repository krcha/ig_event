import { isCoordinates, type Coordinates } from "./location";
import type { PlanEvent } from "../user-library/plan-events";

export type Point = [number, number]; // GeoJSON [longitude, latitude]
export type Costs = (number | null)[][];
export type Streets = { distances: Costs; durations: Costs };
export const maxPoints = 101; // full shared day plus personal starting point

// Keep an out-of-region GPS fix from snapping to a road on the other side of a border.
export function coveredPoint(point: unknown): point is Point {
  return Array.isArray(point) && point.length === 2 &&
    Number.isFinite(point[0]) && point[0] >= 18.7 && point[0] <= 23.1 &&
    Number.isFinite(point[1]) && point[1] >= 41.8 && point[1] <= 46.3;
}

export function routingPoint(point: Coordinates): Point | null {
  if (!isCoordinates(point)) return null;
  const pair = [Number(point.longitude.toFixed(5)), Number(point.latitude.toFixed(5))];
  return coveredPoint(pair) ? pair : null;
}

export function venuePoint(event: PlanEvent): Point | null {
  const point = { latitude: event.venueLatitude, longitude: event.venueLongitude };
  return isCoordinates(point) ? routingPoint(point) : null;
}

export function validCosts(table: unknown, size: number): table is Costs {
  return Array.isArray(table) && table.length === size && table.every(row =>
    Array.isArray(row) && row.length === size &&
    row.every(value => value === null || (Number.isFinite(value) && value >= 0 && value <= 2_000_000)));
}

export function validLine(line: unknown): line is Point[] {
  return Array.isArray(line) && line.length > 1 && line.length <= 100_000 && line.every(coveredPoint);
}
