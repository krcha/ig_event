import { tokenPattern, type DayLink } from "@/lib/user-library/day-plan";
import type { LiveDay } from "@/lib/user-library/live-plans";

// A personal schedule stays personal. Sharing a snapshot never enrolls the
// owner in a live day. A live day must have a distinct read-only credential.
export function viewPlan(date: string, ids: string[], active?: LiveDay): DayLink | null {
  if (!active) return ids.length && ids.length <= 500 ? { date, ids } : null;
  const token = active.plan?.viewToken;
  return active.date === date && token && tokenPattern.test(token) && token !== active.token ? { token } : null;
}
