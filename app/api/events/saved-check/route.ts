import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { createConvexHttpClient } from "@/lib/convex/server";
import { isPlausibleConvexPublicId } from "@/lib/convex/public-id";
import { readSmallJson, sameOrigin } from "@/lib/reports/request";
import { MAX_PUBLIC_SAVED_CHECK } from "@/lib/user-library/saved-changes";

export async function POST(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  if (!sameOrigin(request.headers)) return new Response(null, { status: 403, headers });
  const ids = await readSmallJson(request);
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_PUBLIC_SAVED_CHECK ||
      !ids.every(id => typeof id === "string" && isPlausibleConvexPublicId(id))) {
    return new Response(null, { status: 400, headers });
  }
  try {
    const listings = await createConvexHttpClient().query(api.users.checkPublicSavedListings, { ids: ids as Id<"events">[] });
    return Response.json(listings, { headers });
  } catch { return new Response(null, { status: 503, headers }); }
}
