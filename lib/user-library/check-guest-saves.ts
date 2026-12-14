import { isPlausibleConvexPublicId } from "../convex/public-id";
import { compareSavedFacts, MAX_PUBLIC_SAVED_CHECK, savedFacts, type SavedChange } from "./saved-changes";
import { guestEventSnapshot, type GuestSavedEvent } from "./guest-saved-events";

export type CheckedGuest = GuestSavedEvent & { changes: SavedChange[] };
export type GuestCheck = {
  checked: Map<string, CheckedGuest | null>;
  failed: boolean;
};

export async function checkGuestSaves(
  events: readonly GuestSavedEvent[], signal: AbortSignal, fetcher = fetch,
): Promise<GuestCheck> {
  const checked: GuestCheck["checked"] = new Map();
  const valid = events.filter(event => isPlausibleConvexPublicId(event._id));
  let failed = valid.length !== events.length;
  let index = 0;
  async function work() {
    while (!signal.aborted && index < valid.length) {
      const batch = valid.slice(index, index + MAX_PUBLIC_SAVED_CHECK);
      index += MAX_PUBLIC_SAVED_CHECK;
      try {
        const response = await fetcher("/api/events/saved-check", {
          method: "POST", headers: { "Content-Type": "application/json" }, credentials: "omit", cache: "no-store",
          body: JSON.stringify(batch.map(event => event._id)),
          signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
        });
        if (!response.ok) throw new Error();
        const results: unknown = await response.json();
        if (!Array.isArray(results) || results.length !== batch.length) throw new Error();
        for (const [i, event] of batch.entries()) {
          if (results[i] === null) {
            checked.set(event._id, null);
            continue;
          }
          const current = guestEventSnapshot(results[i]);
          if (!current || current._id !== event._id) throw new Error();
          checked.set(event._id, { ...current, changes: compareSavedFacts(savedFacts(event), savedFacts(current)) });
        }
      } catch {
        failed = true;
        return;
      }
    }
  }
  await Promise.all([work(), work()]);
  return { checked, failed };
}
