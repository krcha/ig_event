import { NextRequest, NextResponse } from "next/server";
import { isPlausibleConvexPublicId } from "@/lib/convex/public-id";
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

export async function GET(request: NextRequest) {
  const date = request.nextUrl.searchParams.get("date") ?? "";
  const after = request.nextUrl.searchParams.get("after") ?? "";
  const revision = request.nextUrl.searchParams.get("revision") ?? "";
  const parsedDate = parseDateKeyToUtcNoon(date);
  const today = getNightlifeDefaultDateKey();

  if (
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

  const city = await getSelectedCity(request.nextUrl.searchParams.get("city") ?? undefined);
  const batch = await loadDiscoverEventsAfter(date, after, revision, city);
  if (batch.error) {
    return NextResponse.json({ error: "Discover posts are temporarily unavailable." }, {
      headers: RESPONSE_HEADERS,
      status: 503,
    });
  }
  if (batch.cursorMissing || batch.feedChanged) {
    return NextResponse.json({ error: "The feed changed. Reload Discover to continue." }, {
      headers: RESPONSE_HEADERS,
      status: 409,
    });
  }

  return publicJsonResponse({
    date,
    events: batch.events,
    hasMore: batch.hasMore,
    nextCursor: batch.nextCursor,
    totalEvents: batch.totalEvents,
  }, request.headers, { headers: RESPONSE_HEADERS });
}
