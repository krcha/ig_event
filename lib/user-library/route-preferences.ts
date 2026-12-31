import { tokenPattern } from "./day-plan";
import { isPlausibleConvexPublicId } from "../convex/public-id";

// A guest needs no account. Never put this device credential in a URL or in
// a plan snapshot. The server derives a different anonymous key for each plan.
export function deviceVoter(identity: string) {
  const key = identity + ":voter:v1";
  try {
    const current = localStorage.getItem(key);
    if (current && tokenPattern.test(current)) return current;
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const value = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").slice(0, 43);
    localStorage.setItem(key, value);
    return value;
  } catch { return undefined; }
}

// Only private itineraries live on this device. A group always reads the
// order attached to its invitation, even when another plan has the same date.
export type PrivateRoute = { order: string[]; firstId?: string };

export function privateRoute(identity: string, date: string): PrivateRoute {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(identity + ":route:" + date) ?? "[]");
    // Existing arrays remain manual orders. A single ID is a fixed first
    // visit in automatic mode, stored atomically under the same key.
    if (typeof saved === "string" && isPlausibleConvexPublicId(saved)) return { order: [], firstId: saved };
    if (Array.isArray(saved) && saved.length <= 500 && saved.every(id => typeof id === "string" && isPlausibleConvexPublicId(id))) {
      return { order: [...new Set<string>(saved)] };
    }
  } catch { /* A blocked storage API still permits automatic routing. */ }
  return { order: [] };
}

export function privateOrder(identity: string, date: string) {
  return privateRoute(identity, date).order;
}

export function storePrivateOrder(identity: string, date: string, ids: string[], firstId?: string) {
  const key = identity + ":route:" + date;
  if (ids.length || firstId) localStorage.setItem(key, JSON.stringify(ids.length ? ids : firstId));
  else localStorage.removeItem(key);
}
