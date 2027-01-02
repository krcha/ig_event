import { NextRequest, NextResponse } from "next/server";
import { loadPublicCalendarOverviewWindow } from "@/lib/events/public-calendar-overview";
import { getMobileWeekOverviewWindows } from "@/lib/events/mobile-week";
import { parseDateKeyToUtcNoon } from "@/lib/events/nightlife-date";
import { publicJsonResponse } from "@/lib/http/compressed-json";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const month = params.get("month") ?? "";
  const weekStart = params.get("weekStart") ?? "";
  const scope = params.get("scope");
  const q = params.get("q")?.trim() || undefined;
  const venue = params.get("venue")?.trim() || undefined;
  const weekDate = parseDateKeyToUtcNoon(weekStart);
  if (!/^(?:19|20)\d{2}-(?:0[1-9]|1[0-2])$/.test(month) || !weekDate || !Number.isFinite(weekDate.getTime()) || weekDate.toISOString().slice(0, 10) !== weekStart || (q?.length ?? 0) > 200 || (venue?.length ?? 0) > 200 || (scope !== null && scope !== "week" && scope !== "month")) {
    return NextResponse.json({ error: "Invalid calendar range." }, { status: 400 });
  }
  // Let the primary app page through Convex on its private network and share
  // the same cache. Keep searches local and never relay viewer credentials.
  if (process.env.VERCEL === "1" && request.nextUrl.hostname.endsWith(".vercel.app") && !q && !venue) {
    const query = new URLSearchParams({ month, weekStart });
    if (scope) query.set("scope", scope);
    try {
      const response = await fetch("https://eventzeka.com/api/calendar/overview?" + query, {
        credentials: "omit", redirect: "error", cache: "no-store",
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]),
      });
      if (response.status !== 200 || response.headers.get("content-type")?.split(";")[0] !== "application/json") {
        await response.body?.cancel();
        return unavailable();
      }
      const { groups, venues, generatedAt } = await response.json();
      if (!Array.isArray(groups) || !Array.isArray(venues) || !Number.isFinite(generatedAt)) return unavailable();
      return publicJsonResponse({ groups, venues, generatedAt }, request.headers, { headers: { "Cache-Control": "no-store" } });
    } catch {
      return unavailable();
    }
  }
  if (scope === "week") {
    const [window] = getMobileWeekOverviewWindows(weekStart);
    const overview = await loadPublicCalendarOverviewWindow({ ...window, q, venue });
    if (overview.error) return unavailable();
    // Venue IDs join the compact day counters to city-filtered venue options.
    // Alias lists are only used for server-side matching, not for the weekly picker.
    const venues = overview.venues.map(({ value, label, location }) => ({ value, label, location }));
    return publicJsonResponse({ groups: overview.groups, venues, generatedAt: Date.now() }, request.headers, { headers: { "Cache-Control": "no-store" } });
  }
  const fromDate = `${month}-01`;
  const next = new Date(`${fromDate}T12:00:00Z`);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const beforeDate = next.toISOString().slice(0, 10);
  const extraWeekWindows = scope === "month" ? [] : getMobileWeekOverviewWindows(weekStart, { fromDate, beforeDate });
  const [overview, ...extra] = await Promise.all([
    loadPublicCalendarOverviewWindow({ fromDate, beforeDate, q, venue }),
    ...extraWeekWindows.map(window => loadPublicCalendarOverviewWindow({ ...window, q, venue })),
  ]);
  if ([overview, ...extra].some(result => result.error)) return unavailable();
  return publicJsonResponse({ groups: [overview, ...extra].flatMap(result => result.groups), venues: overview.venues, generatedAt: Date.now() }, request.headers, { headers: { "Cache-Control": "no-store" } });
}

function unavailable() {
  return NextResponse.json({ error: "Calendar counts are unavailable." }, { status: 503, headers: { "Cache-Control": "no-store" } });
}
