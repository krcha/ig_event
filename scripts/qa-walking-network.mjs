import assert from "node:assert/strict";
import { walkingHandler } from "../lib/travel/walking-service.ts";
import { routingPoint, venuePoint } from "../lib/travel/walking-network.ts";
import { routeLines, routeTables, walkingTable, walkingSegments, walkingPaths } from "../lib/travel/walking-client.ts";
import { planRoute } from "../lib/user-library/plan-route.ts";

const origin = {latitude: 44.813926, longitude: 20.445912};
const a = routingPoint(origin);
const b = [20.45811,44.81351], c = [20.43799,44.82024];
const pts = [a,b,c];
assert.deepEqual(a, [20.44591,44.81393]);
assert.equal(venuePoint({}), null);
assert.equal(routingPoint({ latitude: 51,longitude: 0 }),null);
const request = (body, source = "https://eventzeka.com", query = "") => new Request("https://eventzeka.com/api/travel/walking" + query,
  {method:"POST",headers:{host:"eventzeka.com",origin:source,"Content-Type":"application/json"},body:JSON.stringify(body)});
const task = { task:"matrix",points:pts };
const control = new AbortController();
const signal = control.signal;
const waypoint = location => ({location, distance: 12});
const valid = () => ({
  code:"Ok", sources:pts.map(waypoint), destinations:pts.map(waypoint),
  durations:[[0,1200,310],[1240,0,1500],[320,1500,0]], distances:[[0,1500,400],[1520,0,1750],[422,1760,0]],
});
const calls = [];
const api = walkingHandler(async path => {
  calls.push(path);
  if (path.startsWith("/table/")) return valid();
  return {code:"Ok",waypoints:pts.map(waypoint),routes:[{legs:[{},{}],
    geometry:{type:"LineString",coordinates:[a,[20.4481,44.8132],b,c]}}]};
});
assert.equal((await api(request(task,"https://outside.test"))).status,403);
assert.equal((await api(request(task,undefined,"?point=1"))).status,400);
for (const body of [{...task, token:"secret"}, {...task,task:"drive"}, {...task,points:[a]}, {...task,points:[a,[20,"44"]]},
    {...task,points:[a,[50,20]]},{...task,points:[a,[20,44,1]]},{...task,points:Array(102).fill(a)}]) {
  assert.equal((await api(request(body))).status,400);
}
assert.equal(calls.length,0);
const result = await api(request(task));
assert.equal(result.status,200);
assert.match(result.headers.get("cache-control"),/no-store/);
assert.deepEqual(Object.keys(await result.json()).sort(),["distances","durations"]);
assert.match(calls[0],/^\/table\/v1\/foot\/20\.44591,44\.81393;.*annotations=duration,distance/);
const far = valid();
far.sources[1].distance = 510;
const incomplete = await (await walkingHandler(async()=>far)(request(task))).json();
assert.equal(incomplete.distances[0][1],null);
assert.equal(incomplete.durations[1][2],null);
assert.equal(incomplete.distances[2][0],422);
for (const fixture of [{code:"NoRoute"}, {...valid(), distances:[[null]]}, {...valid(), durations:[]}, {}]) {
  assert.equal((await walkingHandler(async()=>fixture)(request(task))).status,502);
}
const old = globalThis.fetch;
const oldVercel = process.env.VERCEL;
try {
  process.env.VERCEL = "1";
  const bridge = walkingHandler();
  const vercel = "https://ig-event.vercel.app";
  const incoming = (body, source = vercel) => new Request(vercel + "/api/travel/walking", {
    method: "POST", body: JSON.stringify(body),
    headers: { host: "ig-event.vercel.app", origin: source, "Content-Type": "application/json",
      cookie: "private", authorization: "private", "x-forwarded-for": "192.0.2.1" },
  });
  const forwarded = [];
  globalThis.fetch = async (url, options) => {
    forwarded.push({ url, options });
    const upstream = new Request(url, options);
    upstream.headers.set("host", new URL(url).host);
    return api(upstream);
  };
  assert.equal((await bridge(incoming(task, "https://outside.test"))).status, 403);
  assert.equal((await bridge(incoming({ ...task, token: "private" }))).status, 400);
  assert.equal((await bridge(request(task))).status, 503, "Do not proxy back to the same deployment");
  assert.equal(forwarded.length, 0);
  const matrix = await bridge(incoming({ ...task, points: [[origin.longitude, origin.latitude], b, c] }));
  assert.deepEqual(await matrix.json(), { distances: valid().distances, durations: valid().durations });
  assert.match(matrix.headers.get("cache-control"), /no-store/);
  const { url, options } = forwarded[0];
  assert.equal(url, "https://eventzeka.com/api/travel/walking");
  assert.deepEqual(options.headers, { "Content-Type": "application/json", Origin: "https://eventzeka.com" });
  assert.deepEqual(JSON.parse(options.body), task);
  assert.equal(options.method, "POST");
  assert.equal(options.credentials, "omit");
  assert.equal(options.redirect, "error");
  assert.equal(options.cache, "no-store");
  assert.ok(options.signal instanceof AbortSignal);
  const path = await bridge(incoming({ ...task, task: "path" }));
  assert.deepEqual(await path.json(), { path: [a, [20.4481,44.8132], b, c] });
  for (const [response, status] of [
    [Response.json({ distances: [], durations: [] }), 502],
    [Response.json({ padding: "a".repeat(3_000_000) }), 502],
    [new Response(null, { status: 429 }), 429],
    [new Response(null, { status: 503 }), 503],
    [new Response("html"), 502],
  ]) {
    globalThis.fetch = async () => response;
    assert.equal((await bridge(incoming(task))).status, status);
  }
  globalThis.fetch = async () => { throw new Error("Unavailable"); };
  assert.equal((await bridge(incoming(task))).status, 503);
} finally {
  globalThis.fetch = old;
  if (oldVercel === undefined) delete process.env.VERCEL;
  else process.env.VERCEL = oldVercel;
}
try {
  globalThis.fetch=async (url,opts)=>{
    assert.equal(url,"/api/travel/walking");
    assert.equal(opts.method,"POST");
    assert.equal(opts.cache,"no-store");
    assert.equal(opts.credentials,"omit");
    const data=JSON.parse(opts.body);
    assert.deepEqual(data.points,pts);
    return api(request(data));
  };
  const estimates=await walkingTable([a,b,c],signal);
  const events=[b,c].map(([venueLongitude,venueLatitude],i)=>({_id:String(i),date:"2026-12-31",title:String(i),venue:String(i),venueLatitude,venueLongitude}));
  const plan=planRoute(events,{mode:"walk",streetOnly:true,streets:estimates,origin});
  assert.deepEqual(plan.stops.map(s=>s.event._id),["1","0"]);
  assert.equal(plan.distanceMeters,2160);
  assert.equal(plan.walkMinutes,31);
  const expanded=await walkingTable([a,b,null,c,c],signal);
  assert.deepEqual(expanded.distances[0],[0,1500,null,400,400]);
  assert.deepEqual(expanded.durations[2],Array(5).fill(null));
  assert.equal(expanded.distances[3][4],0);
  const segments=walkingSegments([a,b,b,c,null,c,b].map((point,i)=>({point,connected:!!point && i!==5})));
  assert.deepEqual(segments,[[a,b,c],[c,b]]);
  const paths=await walkingPaths([segments[0]],signal);
  assert.deepEqual(paths[0],[a,[20.4481,44.8132],b,c]);
  assert.match(calls.at(-1),/^\/route\/v1\/foot\/.+overview=full&geometries=geojson/);
  const tableKey = JSON.stringify(pts), lineKey = JSON.stringify([pts]);
  const before = calls.length;
  const first = routeTables.load(tableKey, false);
  const second = routeTables.load(tableKey, false);
  first.release();
  assert.deepEqual(await second.promise, estimates);
  assert.equal(calls.length, before + 1, "Same venue coordinates share one live matrix");
  assert.deepEqual(routeTables.read(tableKey), estimates);
  assert.equal(routeTables.read(JSON.stringify([b, a, c])), undefined, "Matrix indices depend on the caller's order");
  const withGPS = routeLines.load(lineKey, true);
  assert.deepEqual(await withGPS.promise, paths);
  assert.equal(routeLines.read(lineKey), undefined, "No geometry containing a user location can be reused");
  const geometry = routeLines.load(lineKey, false);
  assert.deepEqual(await geometry.promise, paths);
  assert.deepEqual(routeLines.read(lineKey), paths);
  const now = Date.now;
  try {
    Date.now = () => now() + 121_000;
    assert.equal(routeTables.read(tableKey), undefined);
    assert.equal(routeLines.read(lineKey), undefined);
  } finally { Date.now = now; }
  const split=walkingSegments(Array.from({length:104},(_,i)=>({point:i%2 ? b:a,connected:i>0})));
  assert.equal(split[0].length,101);
  assert.deepEqual(split[0].at(-1),split[1][0]);
  assert.equal(split[1].length,4);
  globalThis.fetch=async()=>new Response(null,{status:503});
  await assert.rejects(walkingTable(pts,signal));
  await assert.rejects(walkingPaths([pts],signal));
  const failedKey = JSON.stringify([[c,b,a]]);
  await assert.rejects(routeLines.load(failedKey, false).promise);
  assert.equal(routeLines.read(failedKey), undefined);
  let networkSignal;
  globalThis.fetch = (_, opts) => new Promise((_, reject) => {
    networkSignal = opts.signal;
    networkSignal.addEventListener("abort", () => reject(new Error("Aborted")));
  });
  const pending = routeLines.load(failedKey, false);
  pending.release();
  assert.ok(networkSignal.aborted, "A pending path with no remaining consumers is cancelled");
  await assert.rejects(pending.promise, /Aborted/);
} finally { globalThis.fetch=old; }
console.log("Walking network QA passed for private POSTs, constrained inputs, street-based order, geometry, duplicates and unavailable legs.");
