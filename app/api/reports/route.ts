import { postToPrimary } from "@/lib/http/primary-api";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { getTrustedVisitorIp } from "@/lib/analytics/geolocation";
import { createConvexHttpClient, requireServiceSecret } from "@/lib/convex/server";
import { parseIssue } from "@/lib/reports/issues";
import { readSmallJson, reporterDigest, sameOrigin } from "@/lib/reports/request";

function result(status: number) {
  return new Response(null, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  if (!sameOrigin(request.headers)) return result(403);
  const input = parseIssue(await readSmallJson(request));
  if (!input) return result(400);
  try {
    if (process.env.VERCEL === "1") return await postToPrimary(request, "reports", input);
    const serviceSecret = requireServiceSecret();
    const ip = getTrustedVisitorIp(request.headers, process.env.ANALYTICS_TRUST_PROXY === "true");
    const state = await createConvexHttpClient().mutation(api.issueReports.submit, {
      serviceSecret, reporterDigest: reporterDigest(serviceSecret, ip, new Date()),
      reason: input.reason, evidence: input.evidence,
      target: input.kind === "event"
        ? { kind: "event", id: input.id as Id<"events"> }
        : { kind: "venue", id: input.id as Id<"venues"> },
    });
    return result({ accepted: 202, invalid: 400, limited: 429, unavailable: 404 }[state]);
  } catch { return result(503); }
}
