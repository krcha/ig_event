import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { requireUserApiAccess } from "@/lib/auth/user-api-server";
import { badUserApiRequest, runUserApiHandler } from "@/lib/auth/user-api";
import { createAuthenticatedConvexHttpClient } from "@/lib/convex/server";

async function handle(request: Request) {
  const response = await runUserApiHandler(requireUserApiAccess, async (userId): Promise<unknown> => {
    if (request.headers.get("x-profile-owner") !== userId) badUserApiRequest("Account changed.");
    const client = await createAuthenticatedConvexHttpClient();
    if (request.method === "GET") return client.query(api.profiles.summary, {});
    if (request.headers.get("content-type") !== "application/json" ||
        Number(request.headers.get("content-length")) > 8192) badUserApiRequest("Invalid request.");
    const body = await request.text();
    if (!body || body.length > 8192) badUserApiRequest("Invalid request.");
    let input: unknown;
    try { input = JSON.parse(body); } catch { badUserApiRequest("Malformed request."); }
    if (!input || typeof input !== "object") badUserApiRequest("Invalid request.");
    const { action, handle, listed, id, follow, view, term, cursor, shareEvents, shareVenues } = input as Record<string, unknown>;
    if (action === "save" && typeof handle === "string" && typeof listed === "boolean" &&
        typeof shareEvents === "boolean" && typeof shareVenues === "boolean")
      return client.mutation(api.profiles.save, { handle, listed, shareEvents, shareVenues });
    if (action === "library" && typeof id === "string")
      return client.query(api.profiles.library, { id: id as Id<"socialProfiles"> });
    if (action === "follow" && typeof id === "string" && typeof follow === "boolean")
      return client.mutation(api.profiles.follow, { id: id as Id<"socialProfiles">, follow });
    if (action === "people" && (view === "followers" || view === "following" || view === "search") &&
        typeof term === "string" && (cursor === null || typeof cursor === "string"))
      return client.query(api.profiles.people, { view, term, cursor });
    badUserApiRequest("Unknown action.");
  });
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
export const GET = handle;
export const POST = handle;
