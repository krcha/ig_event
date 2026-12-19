import type { NextRequest } from "next/server";
import { isProgrammeMonth } from "@/lib/events/programme-month";
import { getProgrammeCities } from "@/lib/events/selected-city-server";

export async function GET(request: NextRequest) {
  const month = request.nextUrl.searchParams.get("month");
  if (!isProgrammeMonth(month)) return Response.json({ error: "Invalid month." }, { status: 400 });
  const cities = await getProgrammeCities(month);
  if (!cities) return Response.json({ error: "Programme unavailable." }, { status: 503 });
  return Response.json({ month, cities }, { headers: { "Cache-Control": "no-store" } });
}
