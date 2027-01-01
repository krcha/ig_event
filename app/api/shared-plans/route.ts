import { postToPrimary } from "@/lib/http/primary-api";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { api } from "@/convex/_generated/api";
import { getTrustedVisitorIp } from "@/lib/analytics/geolocation";
import { createConvexHttpClient, requireServiceSecret } from "@/lib/convex/server";
import { readSmallJson, reporterDigest, sameOrigin } from "@/lib/reports/request";
import { parsePlanRequest } from "@/lib/user-library/shared-plan-store";

const headers = { "Cache-Control": "private, no-store" };
const status = { invalid: 400, unavailable: 404, forbidden: 403, stale: 409, limited: 429 };
const failure = (code: number) => new Response(null, { status: code, headers });

// Domain separation keeps the stored credential hashes unusable as links.
function viewOf(editToken: string) {
  return createHash("sha256").update("shared-plan:view:v1:" + editToken).digest("base64url");
}
function tokenHash(token: string) {
  return createHash("sha256").update("shared-plan:lookup:v1:" + token).digest("hex");
}

// Each plan has a different edit token. Never pass the browser's reusable
// voter credential to Convex or include it in a link or response.
function ballotKey(secret: string, token: string, voter?: string) {
  if (!voter) return {};
  return { voterHash: createHmac("sha256", secret)
    .update("shared-plan:voter:v1:" + token + ":" + voter).digest("hex") };
}

// Cheap per-process protection for reads and writes, in addition to Convex's
// durable creation limit. Don't keep raw visitor addresses.
const requests = new Map<string, number>();
let minute = 0;
function allowRequest(key: string, now: number, limit: number) {
  const current = Math.floor(now / 60_000);
  if (minute !== current) {
    minute = current;
    requests.clear();
  }
  const count = requests.get(key) ?? 0;
  if (count >= limit || (!count && requests.size >= 4096)) return false;
  requests.set(key, count + 1);
  return true;
}

export async function POST(request: Request) {
  if (!sameOrigin(request.headers)) return failure(403);
  const input = parsePlanRequest(await readSmallJson(request));
  if (!input) return failure(400);
  try {
    const serviceSecret = requireServiceSecret();
    const ip = getTrustedVisitorIp(request.headers, process.env.ANALYTICS_TRUST_PROXY === "true");
    const now = new Date();
    const creatorDigest = reporterDigest(serviceSecret, "shared-plan:" + (ip ?? "shared"), now);
    const read = input.action === "read";
    if (!allowRequest((read ? "read:" : "write:") + creatorDigest, now.getTime(), read ? 180 : 60)) return failure(429);
    if (process.env.VERCEL === "1") return await postToPrimary(request, "shared-plans", input);
    const client = createConvexHttpClient();
    if (input.action === "create") {
      const editToken = randomBytes(32).toString("base64url");
      const viewToken = viewOf(editToken);
      const plan = await client.mutation(api.sharedPlans.create, {
        serviceSecret, date: input.date, ids: input.ids, creatorDigest,
        editHash: tokenHash(editToken), viewHash: tokenHash(viewToken),
        ...(input.mode ? { mode: input.mode } : {}),
        ...(input.firstId ? { firstId: input.firstId } : {}),
        ...ballotKey(serviceSecret, editToken, input.voter),
      });
      if (typeof plan === "string") return failure(status[plan]);
      return Response.json({ ...plan, viewToken, editToken }, { headers });
    }
    const key = { serviceSecret, tokenHash: tokenHash(input.token), ...ballotKey(serviceSecret, input.token, input.voter) };
    const plan = input.action === "read"
      ? await client.query(api.sharedPlans.read, key)
      : await client.mutation(api.sharedPlans.change, {
        ...key, action: input.action, version: input.version,
        ...(input.action === "order" ? { mode: input.mode, ids: input.ids, ...(input.firstId && { firstId: input.firstId }) } :
          input.action === "checkin" ? { checkin: input.checkin } :
          input.action === "vote" ? { id: input.id, value: input.value } : { id: input.id }),
      });
    if (typeof plan === "string") return failure(status[plan]);
    const viewToken = plan.canEdit ? viewOf(input.token) : input.token;
    return Response.json({ ...plan, viewToken }, { headers });
  } catch {
    return failure(503);
  }
}
