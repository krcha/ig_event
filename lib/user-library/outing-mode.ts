import { isPlausibleConvexPublicId } from "../convex/public-id";
import { normalizeEventTime } from "../events/event-time";
import { NIGHTLIFE_BUSINESS_DAY_ROLLOVER_HOUR } from "../events/nightlife-date";
import { isCoordinates, yandexDestinationHref } from "../travel/location";
import type { PlanEvent } from "./plan-events";

export type Outing = {
  order: string[];
  visited: string[];
  skipped: string[];
  departure: string;
  estimates?: Record<string, Estimate>;
};

type Estimate = { arrival?: number; conflict?: boolean };
export type OutingStop = Estimate & { event: PlanEvent };

export function outingTiming(event: PlanEvent, estimate?: Estimate) {
  const raw = normalizeEventTime(event.timeStatus === "unknown" ? undefined : event.time);
  const from = event.displayTimeStart ?? raw.startLabel;
  const to = event.displayTimeEnd ?? raw.endLabel;
  const time = [from, to].filter(Boolean).join("–") || event.displayTimeLabel;
  const arrival = estimate?.arrival;
  const eta = arrival !== undefined
    ? String(Math.floor(arrival / 60) % 24).padStart(2, "0") + ":" + String(arrival % 60).padStart(2, "0") : undefined;
  const [h,m] = (from ?? "").split(":").map(Number);
  const start = (h < NIGHTLIFE_BUSINESS_DAY_ROLLOVER_HOUR ? h + 24 : h) * 60 + m;
  // A poster with just a start time is not evidence that the venue has closed.
  const late = !to && arrival !== undefined && Number.isFinite(start) && arrival > start;
  return { time, eta, late, conflict: estimate?.conflict, end: to ?? event.routeEnd };
}

export function startOuting(order: string[], departure: string): Outing {
  return { order: [...new Set(order)], departure, visited: [], skipped: [] };
}

// Keep the chosen order as the user moves. A fresh GPS fix on reopening the
// page must not reorder the evening. Newly approved venues go at the end.
export function reconcileOuting(state: Outing, accepted: string[]): Outing {
  const ids = new Set(accepted);
  const keep = (id: string) => ids.has(id);
  return {
    ...state,
    order: [...new Set([...state.order.filter(keep), ...accepted])],
    visited: state.visited.filter(keep),
    skipped: state.skipped.filter(keep),
  };
}

export function markStop(state: Outing, id: string, action: "visit" | "skip" | "undo"): Outing {
  if (!state.order.includes(id)) return state;
  const visited = state.visited.filter(saved => saved !== id);
  const skipped = state.skipped.filter(saved => saved !== id);
  if (action === "visit") visited.push(id);
  if (action === "skip") skipped.push(id);
  return { ...state, visited, skipped };
}

export function nextStop(state: Outing) {
  const complete = new Set([...state.visited, ...state.skipped]);
  return state.order.find(id => !complete.has(id));
}

export function nextDirections(event: PlanEvent) {
  const point = { latitude: event.venueLatitude, longitude: event.venueLongitude };
  if (!isCoordinates(point)) return;
  const href = new URL("https://www.google.com/maps/dir/");
  href.search = new URLSearchParams({
    api: "1", travelmode: "walking", destination: point.latitude + "," + point.longitude,
  }).toString();
  return { walk: href.href, taxi: yandexDestinationHref(point) };
}

// This local namespace distinguishes invitations on the same night. The
// checkpoint contains no invitation, location, nickname or team data.
export function outingScope(date: string, token?: string) {
  if (!token) return date + ".private";
  let hash = BigInt("14695981039346656037");
  for (const c of token) hash = BigInt.asUintN(64, (hash ^ BigInt(c.charCodeAt(0))) * BigInt("1099511628211"));
  return date + "." + hash.toString(16);
}

type RecordEntry = Outing & { scope: string };

function isEntry(item: Partial<RecordEntry> | null): item is RecordEntry {
  if (!item || typeof item.scope !== "string" || !/^\d{4}-\d\d-\d\d\.(private|[0-9a-f]{1,16})$/.test(item.scope) ||
    typeof item.departure !== "string" || !/^(now|(?:[01]\d|2[0-3]):[0-5]\d)?$/.test(item.departure)) return false;
  const { order, visited, skipped } = item;
  if (!order?.length || !visited || !skipped || ![order, visited, skipped].every(list =>
    Array.isArray(list) && list.length <= 500 && list.every(id => typeof id === "string" && isPlausibleConvexPublicId(id)))) return false;
  const allowed = new Set(order);
  if (item.estimates !== undefined && (!item.estimates || typeof item.estimates !== "object" ||
    Object.entries(item.estimates).some(([id, entry]) => !allowed.has(id) || !entry || typeof entry !== "object" ||
      (entry.arrival !== undefined && (!Number.isFinite(entry.arrival) || entry.arrival < 0)) ||
      (entry.conflict !== undefined && typeof entry.conflict !== "boolean")))) return false;
  const completed = [...visited, ...skipped];
  return allowed.size === order.length && completed.every(id => allowed.has(id)) && new Set(completed).size === completed.length;
}

function activeOutings(key: string) {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(key + ":outings:v1") ?? "[]");
    return Array.isArray(data) ? data.filter(isEntry) : [];
  } catch { return []; }
}

export function lastOutingDate(key?: string) {
  return key ? activeOutings(key)[0]?.scope.slice(0, 10) : undefined;
}

export function readOuting(key: string, scope: string): Outing | undefined {
  return activeOutings(key).find(entry => entry.scope === scope);
}

export function saveOuting(key: string, scope: string, outing?: Outing) {
  const records = activeOutings(key).filter(entry => entry.scope !== scope);
  if (outing) {
    const { order, departure, visited, skipped } = outing;
    const estimates = outing.estimates && Object.fromEntries(order.map(id => {
      const { arrival, conflict } = outing.estimates?.[id] ?? {};
      return [id, { arrival, conflict }];
    }));
    records.unshift({ scope, order, departure, visited, skipped, estimates });
  }
  if (records.length) localStorage.setItem(key + ":outings:v1", JSON.stringify(records.slice(0, 24)));
  else localStorage.removeItem(key + ":outings:v1");
}
