import { canonicalizeSourceUrlOrEmpty } from "@/lib/domain/source-url";
import {
  addDaysToDateKey,
  formatUtcDateKey,
  getCalendarDateKeyInTimeZone,
  parseDateKeyToUtcNoon,
} from "@/lib/events/nightlife-date";
import { resolveEventTimeDisplay } from "@/lib/events/event-time";
import { loadPublicCalendarEventsWindow, type PublicEvent } from "@/lib/events/public-events";
import { getPublicReviewedSourceUpdate } from "@/lib/events/reviewed-source-update";
import { publicJsonResponse } from "@/lib/http/compressed-json";
import type { PlanEvent } from "@/lib/user-library/plan-events";

export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

function planEvent(event: PublicEvent): PlanEvent {
  const time = resolveEventTimeDisplay(event);
  const instagramPostUrl = event.instagramPostUrl && canonicalizeSourceUrlOrEmpty("instagram", event.instagramPostUrl);
  const reviewedNotice = getPublicReviewedSourceUpdate(event)?.text;
  return {
    _id: event._id,
    title: event.title,
    date: event.date,
    ...(time.source === "event" ? { time: time.label } : {}),
    ...(event.timeStatus ? { timeStatus: event.timeStatus } : {}),
    venue: event.venue,
    ...(event.venueId ? { venueId: event.venueId } : {}),
    ...(event.venueLocation ? { venueLocation: event.venueLocation } : {}),
    eventType: event.eventType,
    ...(event.ticketPrice ? { ticketPrice: event.ticketPrice } : {}),
    ...(instagramPostUrl ? { instagramPostUrl } : {}),
    ...(reviewedNotice ? { reviewedNotice } : {}),
  };
}

export async function GET(request: Request) {
  const dates = new URL(request.url).searchParams.getAll("date");
  const date = dates[0] ?? "";
  const parsed = parseDateKeyToUtcNoon(date);
  const today = getCalendarDateKeyInTimeZone(new Date(Date.now()));
  const lastDate = String(Number(today.slice(0, 4)) + 2) + today.slice(4);
  if (dates.length !== 1 || !parsed || formatUtcDateKey(parsed) !== date ||
      date < addDaysToDateKey(today, -7) || date > lastDate) {
    return Response.json({ error: "Invalid plan date." }, { status: 400, headers });
  }

  // The picker covers the complete civil date, independent of the selected
  // city, open-now mode and personal preferences.
  const result = await loadPublicCalendarEventsWindow({ fromDate: date, beforeDate: addDaysToDateKey(date, 1) });
  if (result.error) {
    return Response.json({ error: "Events are temporarily unavailable." }, { status: 503, headers });
  }
  const events = result.events.filter(event => event.status === "approved" && event.date === date).map(planEvent);
  return publicJsonResponse({ events }, request.headers, { headers });
}
