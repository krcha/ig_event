import { getSelectedCity } from "@/lib/events/selected-city-server";
import { publicJsonResponse } from "@/lib/http/compressed-json";
import { loadOutingDirectory, loadOutingProgrammes } from "@/lib/travel/outing-places";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
  const { searchParams } = new URL(request.url);
  const view = searchParams.get("view");
  const city = await getSelectedCity(searchParams.get("city") ?? undefined);
  try {
    if (view === "programmes") return publicJsonResponse({ programmes: await loadOutingProgrammes(city) }, request.headers, { headers });
    if (view === null) return publicJsonResponse({ places: await loadOutingDirectory(city) }, request.headers, { headers });
    return Response.json({ error: "Invalid view." }, { status: 400, headers });
  } catch {
    return Response.json({ error: "Public listings unavailable." }, { status: 503, headers });
  }
}
