// Only these public handlers run against the primary site's service credential.
// Send parsed fields once, never the incoming cookie, authorization or IP headers.
const origin = "https://eventzeka.com";
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const empty = (status: number) => new Response(null, { status, headers });

export async function postToPrimary(
  request: Request,
  endpoint: "shared-plans" | "reports" | "analytics",
  input: unknown,
): Promise<Response> {
  if (new URL(request.url).origin === origin || request.headers.get("host") === "eventzeka.com") {
    return empty(503);
  }
  const options: Record<string, string> = { "Content-Type": "application/json", Origin: origin };
  if (endpoint === "analytics") {
    // Device classification is only used by the opted-in analytics collector.
    options["User-Agent"] = (request.headers.get("user-agent") || "").slice(0, 512);
  }
  const response = await fetch(origin + "/api/" + endpoint, {
    method: "POST", body: JSON.stringify(input), headers: options,
    credentials: "omit", redirect: "error", cache: "no-store",
    signal: AbortSignal.any([request.signal, AbortSignal.timeout(10_000)]),
  });
  if (endpoint === "shared-plans" && response.status === 200 &&
      response.headers.get("content-type")?.split(";")[0] === "application/json") {
    return Response.json(await response.json(), { headers });
  }
  // Do not relay upstream cookies, redirects, HTML or diagnostic bodies.
  await response.body?.cancel();
  const status = response.status;
  if ((endpoint === "analytics" && status === 204) || (endpoint === "reports" && status === 202) ||
      [400, 403, 404, 409, 429, 503].includes(status)) return empty(status);
  return empty(502);
}
