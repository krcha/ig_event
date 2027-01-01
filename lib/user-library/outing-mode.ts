import { isPlausibleConvexPublicId } from "../convex/public-id";
import { normalizeEventTime } from "../events/event-time";
import { isCoordinates, yandexDestinationHref } from "../travel/location";
import type { PlanEvent } from "./plan-events";

export type Outing = {
  order: string[];
  visited: string[];
  skipped: string[];
};

export type OutingStop = { event: PlanEvent };

export function outingTime(event: PlanEvent) {
  if (event.timeStatus === "unknown") return;
  const raw = normalizeEventTime(event.time);
  const from = event.displayTimeStart ?? raw.startLabel;
  const to = event.displayTimeEnd ?? raw.endLabel;
  if (from || to) return (from ?? "") + (to ? "–" + to : "");
  return event.displayTimeLabel;
}

export function startOuting(order: string[]): Outing {
  return { order: [...new Set(order)], visited: [], skipped: [] };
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
  if (!item || typeof item.scope !== "string" || !/^\d{4}-\d\d-\d\d\.(private|[0-9a-f]{1,16})$/.test(item.scope)) return false;
  const { order, visited, skipped } = item;
  if (!order?.length || !visited || !skipped || ![order, visited, skipped].every(list =>
    Array.isArray(list) && list.length <= 500 && list.every(id => typeof id === "string" && isPlausibleConvexPublicId(id)))) return false;
  const allowed = new Set(order);
  const completed = [...visited, ...skipped];
  return allowed.size === order.length && completed.every(id => allowed.has(id)) && new Set(completed).size === completed.length;
}

function activeOutings(key: string) {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(key + ":outings:v1") ?? "[]");
    // Preserve the checklist on upgrade, dropping any legacy timing fields.
    return Array.isArray(data) ? data.filter(isEntry).map(({ scope, order, visited, skipped }) =>
      ({ scope, order, visited, skipped })) : [];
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
    const { order, visited, skipped } = outing;
    records.unshift({ scope, order, visited, skipped });
  }
  if (records.length) localStorage.setItem(key + ":outings:v1", JSON.stringify(records.slice(0, 24)));
  else localStorage.removeItem(key + ":outings:v1");
}
