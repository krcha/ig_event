import { NextRequest, NextResponse } from "next/server";
import { isPlausibleConvexPublicId } from "@/lib/convex/public-id";
import { isCityFilter } from "@/lib/events/event-city";
import { getOutingView } from "@/lib/events/outing-visibility";
import { getSelectedCity } from "@/lib/events/selected-city-server";
import { loadDiscoverEventsAfter } from "@/lib/discover/feed-page";
import { publicJsonResponse } from "@/lib/http/compressed-json";
import {
  addDaysToDateKey,
  formatUtcDateKey,
  getNightlifeDefaultDateKey,
  parseDateKeyToUtcNoon,
} from "@/lib/events/nightlife-date";

export const dynamic = "force-dynamic";

const RESPONSE_HEADERS = { "Cache-Control": "no-store, max-age=0" };

function feedChangedResponse() {
  return NextResponse.json({ error: "The feed changed. Reload Discover to continue." }, {
    headers: RESPONSE_HEADERS,
    status: 409,
  });
}

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const date = params.get("date") ?? "";
  const after = params.get("after") ?? "";
  const revision = params.get("revision") ?? "";
  const open = params.get("open");
  const requestedCity = params.get("city");
  const parsedDate = parseDateKeyToUtcNoon(date);
  const now = Date.now();
  const today = getNightlifeDefaultDateKey(new Date(now));

  if (
    ["date", "after", "revision", "city", "open"].some(key => params.getAll(key).length > 1) ||
    (open !== null && open !== "now" && open !== "all") ||
    (requestedCity !== null && !isCityFilter(requestedCity)) ||
    !parsedDate ||
    formatUtcDateKey(parsedDate) !== date ||
    date < addDaysToDateKey(today, -2) ||
    date > addDaysToDateKey(today, 6) ||
    !isPlausibleConvexPublicId(after) ||
    !/^[a-f0-9]{64}$/.test(revision)
  ) {
    return NextResponse.json({ error: "Invalid Discover page request." }, {
      headers: RESPONSE_HEADERS,
      status: 400,
    });
  }

  const view = open === null ? undefined : getOutingView(now, date, open);
  if (view && view.selectedDate !== date) return feedChangedResponse();
  const city = await getSelectedCity(requestedCity ?? undefined);
  const batch = await loadDiscoverEventsAfter(date, after, revision, city, view);
  if (batch.error) {
    return NextResponse.json({ error: "Discover posts are temporarily unavailable." }, {
      headers: RESPONSE_HEADERS,
      status: 503,
    });
  }
  if (batch.cursorMissing || batch.feedChanged) {
    return feedChangedResponse();
  }

  return publicJsonResponse({
    date,
    events: batch.events,
    hasMore: batch.hasMore,
    nextCursor: batch.nextCursor,
    totalEvents: batch.totalEvents,
  }, request.headers, { headers: RESPONSE_HEADERS });
}
