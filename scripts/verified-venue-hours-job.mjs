import { setTimeout as wait } from "node:timers/promises";
import { keepsLastKnownHours } from "../lib/venues/venue-hours-cache.ts";
import { directoryIndex, fingerprint, lookup, planHours, shortKey } from "./verified-venue-hours.mjs";

const actor = "compass~crawler-google-places";
const endpoint = "https://api.apify.com/v2/";
const limit = 100;
const refreshAhead = 6.5 * 86400000;

export function selectBatch(venues, now) {
  const index = directoryIndex(venues);
  const day = Math.floor(now / 86400000);
  const rotation = Math.floor(day / 6);
  const slots = venues.flatMap(venue => {
    if (keepsLastKnownHours(venue.hoursSource)) return [];
    const hash = shortKey(venue._id);
    if (Number.parseInt(hash.slice(0, 8), 16) % 6 !== day % 6) return [];
    const query = lookup(venue, index, now, refreshAhead);
    return query ? [{ query, venue, hash }] : [];
  }).sort((a, b) => a.hash.localeCompare(b.hash));
  const unique = slots.filter(x => slots.filter(y => y.query === x.query).length === 1);
  const offset = unique.length > limit ? (rotation * limit) % unique.length : 0;
  return unique.slice(offset).concat(unique.slice(0, offset)).slice(0, limit);
}

async function provider(path, body) {
  const response = await fetch(endpoint + path, {
    method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(30000),
    headers: { Authorization: "Bearer " + process.env.APIFY_API_TOKEN, "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) throw new Error("Provider response " + response.status);
  return response.json();
}

async function convex(name, args, mode = "query") {
  const response = await fetch(new URL("/api/" + mode, process.env.NEXT_PUBLIC_CONVEX_URL), {
    method: "POST", signal: AbortSignal.timeout(35000), redirect: "error",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: "venues:" + name, args: [{ ...args, serviceSecret: process.env.CRON_SECRET }], format: "json" }),
  });
  const result = await response.json();
  if (!response.ok || result.status !== "success") throw new Error("Rejected " + name);
  return result.value;
}

export async function refresh({ paid, now = Date.now(), db = convex, api = provider, record = console.log }) {
  const venues = await db("listVenues", {});
  if (!venues.length || venues.length > 4000) throw new Error("Unexpected venue inventory");
  const batch = selectBatch(venues, now);
  const summary = { selected: batch.length, returned: 0, written: 0, results: {} };
  if (!paid || !batch.length) return summary;
  const { data: manifest } = await api("acts/" + actor);
  if (!manifest.isPublic || manifest.actorPermissionLevel !== "LIMITED_PERMISSIONS" ||
      manifest.pricingInfos.at(-1)?.pricingModel !== "PAY_PER_EVENT") throw new Error("Unexpected provider configuration");
  const { data: accepted } = await api("acts/" + actor + "/runs?maxTotalChargeUsd=0.65&maxItems=" + batch.length +
      "&timeout=720&restartOnError=false", {
    searchStringsArray: batch.map(item => item.query), language: "en", maxCrawledPlacesPerSearch: 1,
    maxImages: 0, maxReviews: 0, scrapeContacts: false, scrapePlaceDetailPage: false,
    scrapeDirectories: false, skipClosedPlaces: false,
  });
  if (typeof accepted?.id !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(accepted.id)) throw new Error("Missing run identity");
  record(JSON.stringify({ accepted: accepted.id, targets: batch.map(x => x.hash), started: now }));
  let run = accepted;
  for (let i = 0; i < 30 && ["READY", "RUNNING"].includes(run.status); i++) {
    run = (await api("actor-runs/" + accepted.id + "?waitForFinish=25")).data;
    if (run.id !== accepted.id) throw new Error("Run identity changed");
    if (run.status === "RUNNING") await wait(1000);
  }
  if (run.status !== "SUCCEEDED" || !run.defaultDatasetId) throw new Error("Incomplete provider run");
  const rows = await api("datasets/" + encodeURIComponent(run.defaultDatasetId) +
    "/items?limit=101&fields=openingHours,title,placeId,countryCode,location,permanentlyClosed,temporarilyClosed,city,address,searchString,error");
  if (!Array.isArray(rows) || rows.length > batch.length) throw new Error("Invalid result count");
  summary.returned = rows.length;
  summary.providerUsd = run.usageTotalUsd ?? null;
  const stamp = Date.parse(run.finishedAt);
  if (!Number.isSafeInteger(stamp) || stamp < now - 60000 || stamp > Date.now() + 60000) throw new Error("Bad receipt time");
  const written = [];
  const current = await db("listVenues", {});
  const liveIndex = directoryIndex(current);
  for (const { venue, query, hash } of batch) {
    const live = current.find(v => v._id === venue._id);
    if (!live || fingerprint(live) !== fingerprint(venue) || lookup(live, liveIndex, stamp, refreshAhead) !== query) {
      summary.results.changed = (summary.results.changed ?? 0) + 1;
      continue;
    }
    const matches = rows.filter(r => r.searchString === query);
    const one = matches.length === 1 && rows.filter(r => r.placeId === matches[0].placeId).length === 1;
    const { args, reason } = one ? planHours(live, matches[0], liveIndex, stamp, stamp, refreshAhead)
      : { reason: "missing or ambiguous" };
    summary.results[reason] = (summary.results[reason] ?? 0) + 1;
    if (!args) continue;
    const result = await db("applyReviewedVenueDetails", args, "mutation");
    if (!result.updated || result.id !== venue._id || !result.auditLogId ||
        result.fingerprint !== fingerprint({ ...venue, ...args.patch, updatedAt: result.updatedAt })) {
      throw new Error("Write mismatch");
    }
    written.push([venue._id, result.fingerprint]);
    record(JSON.stringify({ venue: hash, fingerprint: result.fingerprint, audit: result.auditLogId }));
    summary.written++;
  }
  if (written.length) {
    const latest = new Map((await db("listVenues", {})).map(v => [v._id, fingerprint(v)]));
    if (written.some(([id, version]) => latest.get(id) !== version)) throw new Error("Readback changed");
  }
  return summary;
}
