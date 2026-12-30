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
export function privateOrder(identity: string, date: string): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(identity + ":route:" + date) ?? "[]");
    if (!Array.isArray(saved) || saved.length > 500 || !saved.every(id => typeof id === "string" && isPlausibleConvexPublicId(id))) return [];
    return [...new Set<string>(saved)];
  } catch { return []; }
}

export function storePrivateOrder(identity: string, date: string, ids: string[]) {
  const key = identity + ":route:" + date;
  if (ids.length) localStorage.setItem(key, JSON.stringify(ids));
  else localStorage.removeItem(key);
}
