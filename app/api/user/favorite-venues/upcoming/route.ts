import { api } from "@/convex/_generated/api";
import { badUserApiRequest, callUserApiDependency, runUserApiHandler } from "@/lib/auth/user-api";
import { requireUserApiAccess } from "@/lib/auth/user-api-server";
import { createAuthenticatedConvexHttpClient } from "@/lib/convex/server";
import { isPlausibleConvexPublicId } from "@/lib/convex/public-id";
import { getPublicTodayKey } from "@/lib/events/public-date";
import { readSmallJson } from "@/lib/reports/request";

// Look up only the visible batch. No history, captions or user library are
// returned, and unavailable venues do not prevent other rows from loading.
export async function POST(request: Request) {
  const response = await runUserApiHandler(requireUserApiAccess, async () => {
    const ids = await readSmallJson(request);
    if (!Array.isArray(ids) || !ids.length || ids.length > 4 || new Set(ids).size !== ids.length ||
        !ids.every(id => typeof id === "string" && isPlausibleConvexPublicId(id))) {
      return badUserApiRequest("Invalid place selection.");
    }
    const client = await callUserApiDependency(() => createAuthenticatedConvexHttpClient());
    const today = getPublicTodayKey();
    return Promise.all(ids.map(async (id: string) => {
      try {
        const result = await client.query(api.venues.getPublicVenuePage, { id, today, upcomingLimit: 1, historyLimit: 1 });
        const event = result?.upcomingEvents[0];
        if (!event) return { id, event: null };
        const { _id, title, date, venue, eventType, time, ticketPrice } = event;
        return { id, event: { _id, title, date, venue, eventType, time, ticketPrice, venueId: id } };
      } catch {
        return { id, failed: true };
      }
    }));
  });
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
