import { api } from "@/convex/_generated/api";
import { requireUserApiAccess } from "@/lib/auth/user-api-server";
import { badUserApiRequest, runUserApiHandler } from "@/lib/auth/user-api";
import { createAuthenticatedConvexHttpClient } from "@/lib/convex/server";
import { readTaste } from "@/lib/taste/memory";

async function handle(request: Request) {
  const response = await runUserApiHandler(
    requireUserApiAccess,
    async (userId) => {
      if (request.headers.get("x-taste-owner") !== userId)
        badUserApiRequest("Account changed.");
      const client = await createAuthenticatedConvexHttpClient();
      if (request.method === "GET")
        return readTaste(
          JSON.parse(await client.query(api.outingTaste.mine, {})),
        );
      if (
        request.headers.get("content-type") !== "application/json" ||
        Number(request.headers.get("content-length")) > 64_000
      )
        badUserApiRequest("Invalid update.");
      const body = await request.text();
      if (!body || body.length > 64_000) badUserApiRequest("Invalid update.");
      let value: unknown;
      try {
        value = JSON.parse(body);
      } catch {
        badUserApiRequest("Malformed update.");
      }
      const changes = JSON.stringify(readTaste(value));
      return readTaste(
        JSON.parse(await client.mutation(api.outingTaste.update, { changes })),
      );
    },
  );
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
export const GET = handle;
export const POST = handle;
