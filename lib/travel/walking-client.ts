import { maxPoints, validCosts, validLine, type Point, type Streets } from "./walking-network";

async function fetchRoute(task: "matrix" | "path", points: Point[], signal: AbortSignal) {
  const response = await fetch("/api/travel/walking", {
    method: "POST", headers: { "Content-Type": "application/json" },
    credentials: "omit", cache: "no-store", referrerPolicy: "strict-origin",
    body: JSON.stringify({ task, points }), signal: AbortSignal.any([signal, AbortSignal.timeout(9500)]),
  });
  if (!response.ok) throw new Error("Routing unavailable");
  return response.json();
}

// Deduplicate venues for OSRM, but keep one row for every scheduled event,
// including entries with no location. The optimizer indexes the original list.
export async function walkingTable(points: (Point | null)[], signal: AbortSignal): Promise<Streets> {
  const distinct: Point[] = [];
  const positions = new Map<string, number>();
  const indices = points.map(point => {
    if (!point) return -1;
    const key = point.join(",");
    if (!positions.has(key)) {
      positions.set(key, distinct.length);
      distinct.push(point);
    }
    return positions.get(key)!;
  });
  const size = distinct.length;
  const blank = () => Array.from({ length: size }, () => Array<number | null>(size).fill(null));
  const meters = blank(), seconds = blank();
  // A shared plan fits in one call. Large private collections get bounded
  // overlapping windows rather than a single, unbounded quadratic request.
  for (let offset = 0; offset < size; offset += maxPoints - 1) {
    const batch = distinct.slice(offset, offset + maxPoints);
    if (batch.length < 2) {
      if (size === 1) meters[0][0] = seconds[0][0] = 0;
      break;
    }
    const data = await fetchRoute("matrix", batch, signal);
    if (!validCosts(data?.distances, batch.length) || !validCosts(data?.durations, batch.length)) throw new Error("Invalid costs");
    for (let i = 0; i < batch.length; i++) {
      for (let j = 0; j < batch.length; j++) {
        meters[i+offset][j+offset] = data.distances[i][j];
        seconds[i+offset][j+offset] = data.durations[i][j];
      }
    }
  }
  const expand = (values: (number | null)[][]) => indices.map(i => indices.map(j =>
    i < 0 || j < 0 ? null : values[i][j]));
  return { distances: expand(meters), durations: expand(seconds) };
}

type Leg = { point: Point | null; connected: boolean };
export function walkingSegments(legs: Leg[]) {
  const groups: Point[][] = [];
  let current: Point[] = [];
  for (const { point, connected } of legs) {
    if (!point || !connected || current.length === maxPoints) {
      if (current.length > 1) groups.push(current);
      current = point && connected && current.length ? [current[current.length - 1]] : [];
    }
    if (point && point.join(",") !== current.at(-1)?.join(",")) current.push(point);
  }
  if (current.length > 1) groups.push(current);
  return groups;
}

export async function walkingPaths(groups: Point[][], signal: AbortSignal) {
  const paths: Point[][] = [];
  for (const points of groups) {
    const data = await fetchRoute("path", points, signal);
    if (!validLine(data?.path)) throw new Error("Invalid path");
    paths.push(data.path);
  }
  return paths;
}

// The planner unmounts the route when you open the schedule or start an
// outing. Reuse recent, validated street data in this tab, never GPS fixes.
function streetRequests<T, U>(run: (input: T, signal: AbortSignal) => Promise<U>, small: (result: U) => boolean) {
  const recent = new Map<string, { result: U; expires: number }>();
  const pending = new Map<string, { controller: AbortController; promise: Promise<U>; users: number }>();

  function read(key: string) {
    const item = recent.get(key);
    if (item && item.expires > Date.now()) return item.result;
  }

  function load(key: string, personal: boolean) {
    if (personal) {
      const controller = new AbortController();
      return { promise: run(JSON.parse(key), controller.signal), release: () => controller.abort() };
    }
    let job = pending.get(key);
    if (!job) {
      const controller = new AbortController();
      const promise = run(JSON.parse(key), controller.signal).then(result => {
        if (!controller.signal.aborted && small(result)) {
          const now = Date.now();
          for (const [id, entry] of recent) if (entry.expires <= now) recent.delete(id);
          if (recent.size >= 4) recent.delete(recent.keys().next().value!);
          recent.set(key, { result, expires: now + 120_000 });
        }
        return result;
      }).finally(() => {
        if (pending.get(key)?.controller === controller) pending.delete(key);
      });
      job = { controller, promise, users: 0 };
      pending.set(key, job);
    }
    const request = job;
    request.users++;
    return { promise: request.promise, release() {
      request.users--;
      if (!request.users && pending.get(key) === request) {
        pending.delete(key);
        request.controller.abort();
      }
    } };
  }
  return { read, load };
}

export const routeTables = streetRequests(walkingTable, table => table.distances.length <= maxPoints);
export const routeLines = streetRequests(walkingPaths, paths => paths.reduce((sum, path) => sum + path.length, 0) <= 10_000);
