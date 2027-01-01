import { get } from "node:http";
import { readSmallJson, sameOrigin } from "../reports/request";
import { coveredPoint, maxPoints, validCosts, validLine, type Point } from "./walking-network";

type Input = { task: "matrix" | "path"; points: Point[] };
type Router = (path: string, signal: AbortSignal) => Promise<unknown>;
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const failure = (status: number) => new Response(null, { status, headers });
const maxSnap = 150;
const maxResponseBytes = 3_000_000;
const walkingOrigin = "https://eventzeka.com";

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function parse(value: unknown): Input | null {
  if (!object(value) || Object.keys(value).length !== 2 ||
      (value.task !== "matrix" && value.task !== "path") ||
      !Array.isArray(value.points) || value.points.length < 2 || value.points.length > maxPoints ||
      !value.points.every(coveredPoint)) return null;
  return { task: value.task, points: value.points };
}

// Fixed, private Docker peer. Do not put GPS coordinates into public request
// URLs, redirects, persistent caches, access logs or analytics events.
const query: Router = (path, signal) => new Promise((resolve, reject) => {
  const local = process.env.NODE_ENV === "development" && process.env.EVENTZEKA_WALK_LOCAL === "true";
  const req = get({ hostname: local ? "127.0.0.1" : "eventzeka-foot", port: local ? 38130 : 5000, path, signal }, res => {
    const chunks: Buffer[] = [];
    let size = 0;
    res.on("error", reject);
    if (res.statusCode !== 200) {
      res.destroy();
      reject(new Error("Router unavailable"));
      return;
    }
    res.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxResponseBytes) res.destroy(new Error("Oversized routing response"));
      else chunks.push(chunk);
    });
    res.on("end", () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); }
      catch { reject(new Error("Invalid routing response")); }
    });
  });
  req.once("error", reject);
});

function snapped(value: unknown) {
  return object(value) && typeof value.distance === "number" &&
    value.distance >= 0 && value.distance <= maxSnap && coveredPoint(value.location);
}

function project(input: Input, response: unknown) {
  const size = input.points.length;
  if (!object(response) || response.code !== "Ok") return;
  if (input.task === "matrix") {
    const { distances, durations, sources, destinations } = response;
    if (!validCosts(distances, size) || !validCosts(durations, size) ||
        !Array.isArray(sources) || sources.length !== size ||
        !Array.isArray(destinations) || destinations.length !== size) return;
    // A venue with a bad pin or no nearby footpath cannot invalidate the
    // rest of the day. Never substitute a straight line for a missing pair.
    const linked = sources.map((v, i) => snapped(v) && snapped(destinations[i]));
    for (let i = 0; i < size; i++) {
      for (let j = 0; j < size; j++) {
        if (!linked[i] || !linked[j] || distances[i][j] === null || durations[i][j] === null) {
          distances[i][j] = durations[i][j] = null;
        }
      }
    }
    return { distances, durations };
  }

  const first = Array.isArray(response.routes) ? response.routes[0] : null;
  if (!object(first) || !object(first.geometry) || first.geometry.type !== "LineString" ||
      !validLine(first.geometry.coordinates) || !Array.isArray(first.legs) || first.legs.length !== size - 1 ||
      !Array.isArray(response.waypoints) || response.waypoints.length !== size ||
      !response.waypoints.every(snapped)) return;
  return { path: first.geometry.coordinates };
}

// Vercel cannot resolve the private Docker peer. Send only the validated
// coordinates to the VPS, which already projects the raw OSRM response.
async function viaVps(input: Input, signal: AbortSignal) {
  const points = input.points.map(pair => pair.map(value => Number(value.toFixed(5))));
  const response = await fetch(walkingOrigin + "/api/travel/walking", {
    method: "POST", cache: "no-store", credentials: "omit", redirect: "error", signal,
    headers: { "Content-Type": "application/json", Origin: walkingOrigin },
    body: JSON.stringify({ task: input.task, points }),
  });
  if (response.status !== 200 || !response.body ||
      response.headers.get("content-type")?.split(";")[0] !== "application/json") {
    void response.body?.cancel();
    return failure(response.status === 429 || response.status === 503 ? response.status : 502);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxResponseBytes) {
      void reader.cancel();
      return failure(502);
    }
    chunks.push(value);
  }
  let data: unknown;
  try { data = JSON.parse(Buffer.concat(chunks, size).toString("utf8")); }
  catch { return failure(502); }
  if (!object(data)) return failure(502);
  if (input.task === "path") {
    return validLine(data.path) ? Response.json({ path: data.path }, { headers }) : failure(502);
  }
  const { distances, durations } = data;
  return validCosts(distances, points.length) && validCosts(durations, points.length)
    ? Response.json({ distances, durations }, { headers }) : failure(502);
}

export function walkingHandler(router: Router = query) {
  let active = 0;
  let minute = 0;
  let calls = 0;
  return async (request: Request) => {
    if (!sameOrigin(request.headers)) return failure(403);
    if (new URL(request.url).search) return failure(400);
    const input = parse(await readSmallJson(request));
    if (!input) return failure(400);
    const current = Math.floor(Date.now() / 60_000);
    if (current !== minute) { minute = current; calls = 0; }
    if (active >= 6 || calls >= 600) return failure(429);
    active++;
    calls++;
    try {
      if (router === query && process.env.VERCEL === "1") {
        // Fail closed if the VPS hostname ever points back at this deployment.
        if (new URL(request.url).origin === walkingOrigin) return failure(503);
        return await viaVps(input, AbortSignal.any([request.signal, AbortSignal.timeout(8500)]));
      }
      const points = input.points.map(pair => pair.map(value => value.toFixed(5)).join(",")).join(";");
      const path = input.task === "matrix"
        ? "/table/v1/foot/" + points + "?annotations=duration,distance&generate_hints=false"
        : "/route/v1/foot/" + points + "?overview=full&geometries=geojson&steps=false&continue_straight=false&generate_hints=false";
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(6500)]);
      const result = project(input, await router(path, signal));
      return result ? Response.json(result, { headers }) : failure(502);
    } catch { return failure(503); }
    finally { active--; }
  };
}
