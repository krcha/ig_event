import assert from "node:assert/strict";
import { directoryIndex, fingerprint, lookup, normalizedWeek, planHours } from "./verified-venue-hours.mjs";
import { getOpeningThroughArrival } from "../lib/venues/venue-open-now.ts";
import { refresh, selectBatch } from "./verified-venue-hours-job.mjs";

const date = Date.parse("2026-12-14T12:00:00Z");
const old = date - 30 * 86400000;
const openingHours = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"].map((day,i) =>
  ({ day, hours: ["Closed","6 PM to 2 AM","12 to 8 PM","9:30 AM to 2 PM, 5 to 10 PM","Open 24 hours",
    "9 PM to 12 AM","12\u202fAM to 3\u202fAM"][i] }));
const weekly = normalizedWeek(openingHours);
assert.deepEqual(weekly[1].windows, [{ day: 1, start: "18:00", end: "02:00", spansNextDay: true }]);
assert.equal(weekly[2].windows[0].start, "12:00");
assert.equal(weekly[3].windows.length, 2);
assert.equal(weekly[4].windows[0].spansNextDay, true);
assert.equal(weekly[5].windows[0].end, "00:00");
assert.equal(weekly[6].windows[0].start, "00:00");
for (const hours of ["10 to 3 PM","8 to 8 PM","25 AM to 4 PM","10 PM or later","Open until 2 PM","Closed today",""]) {
  assert.throws(() => normalizedWeek([{ day: "Sunday", hours }, ...openingHours.slice(1)]));
}
assert.throws(() => normalizedWeek(openingHours.slice(1)));
assert.throws(() => normalizedWeek([...openingHours.slice(1), openingHours[1]]));
const id = "ChIJfixture123456789";
const url = "https://www.google.com/maps/search/?api=1&query_place_id=" + id;
const venue = { _id: "fixture", name: "North Bank", category: "bar", instagramHandle: "north_bank_qa",
  isActive: true, updatedAt: old, latitude: 44.81, longitude: 20.46, location: "Dunavska 54",
  hoursSource: "google", hoursExpiresAt: old + 86400000, hoursFetchedAt: old, hoursTimezone: "Europe/Belgrade",
  hoursJson: JSON.stringify({ version: 1, timezone: "Europe/Belgrade", source: "google", weekly,
    generatedAt: new Date(old).toISOString(), raw: { sourceUrls: [url], reviewNote: "original" } }) };
const listing = { placeId: id, countryCode: "RS", searchString: "place_id:" + id, title: venue.name,
  location: { lat: venue.latitude, lng: venue.longitude }, address: "Dunavska 54, Belgrade",
  permanentlyClosed: false, temporarilyClosed: false, openingHours };
const evaluate = (v={},r={},extra=[]) => {
  const item = { ...venue, ...v };
  return planHours(item, { ...listing, ...r }, directoryIndex([item, ...extra]), date, date);
};
const plan = evaluate().args;
assert.equal(plan.patch.hoursSource, "google");
assert.equal(plan.expectedFingerprint, fingerprint(venue));
assert.notEqual(fingerprint({ ...venue, updatedAt: date }), plan.expectedFingerprint);
const actual = JSON.parse(plan.patch.hoursJson);
assert.deepEqual(actual.weekly, weekly);
assert.equal(actual.raw.reviewNote, "original");
assert.equal(plan.patch.hoursExpiresAt - date, 7 * 86400000);
const at = Date.parse("2026-12-14T20:00:00Z");
const manual = { ...venue, hoursSource: "manual", hoursJson: JSON.stringify({ ...JSON.parse(venue.hoursJson), source: "manual" }) };
assert.ok(getOpeningThroughArrival(manual, at, at+60000));
assert.equal(lookup(manual, directoryIndex([manual]), date), undefined);
assert.equal(evaluate(manual).args, undefined);
assert.ok(getOpeningThroughArrival(venue, at, at + 60000));
const nextYear = at + 52 * 7 * 86400000;
assert.ok(getOpeningThroughArrival(venue, nextYear, nextYear + 60000));
const osm = { ...venue, hoursSource: "osm", hoursJson: JSON.stringify({ ...JSON.parse(venue.hoursJson), source: "osm" }) };
assert.ok(getOpeningThroughArrival(osm, nextYear, nextYear + 60000));
assert.equal(getOpeningThroughArrival(osm, nextYear, nextYear + 5 * 3600000), undefined);
assert.equal(getOpeningThroughArrival(venue, at, Date.parse("2026-12-15T01:00:00Z")), undefined);
const changed = { ...venue, hoursJson: JSON.stringify({ ...JSON.parse(venue.hoursJson),
  weekly: weekly.map(day => day.day === 1 ? { day: 1, closed: true, windows: [] } : day) }) };
assert.equal(getOpeningThroughArrival(changed, at, at + 60000), undefined);
for (const status of ["temporarily_closed", "permanently_closed"]) {
  const operatingStatus = { status, verified: true, checkedAt: new Date(old).toISOString(), sourceUrls: [url] };
  const closed = { ...venue, hoursJson: JSON.stringify({ ...JSON.parse(venue.hoursJson), raw: { operatingStatus } }) };
  assert.equal(getOpeningThroughArrival(closed, at, at + 60000), undefined);
  const closedOsm = { ...osm, hoursJson: JSON.stringify({ ...JSON.parse(osm.hoursJson), raw: { operatingStatus } }) };
  assert.equal(getOpeningThroughArrival(closedOsm, nextYear, nextYear + 60000), undefined);
}
assert.ok(getOpeningThroughArrival(plan.patch,at,at+60000));
assert.equal(getOpeningThroughArrival(plan.patch,at,Date.parse("2026-12-15T01:00:00Z")),undefined);
for (const v of [{ scrapeActive:false },{ publicStatus:"hidden" },{ category:"promoter" },{ hoursSource:"none" },
  { hoursJson: "bad" },{ hoursExpiresAt: date+7*86400000 }, { hoursExpiresAt: undefined },
  { hoursJson: JSON.stringify({ ...JSON.parse(venue.hoursJson),raw:{ operatingStatus:{verified:true}, sourceUrls:[url] } }) }]) {
  assert.equal(evaluate(v).args, undefined);
}
for (const r of [{ temporarilyClosed: true },{ permanentlyClosed:true },{ countryCode:"HU" },{ location:{lat:45.3,lng:20.46} },
  { title:"North Bank East",address:"Dunavska 70" },{ placeId:id+"wrong" },{ searchString:"other" },
  { openingHours:[{day:"Sunday",hours:"Open 24 hours"},...openingHours.slice(1)] }]) {
  assert.equal(evaluate({},r).args, undefined);
}
assert.equal(evaluate({},{},[{ ...venue,_id:"other" }]).args,undefined);
const blank = { ...venue,hoursJson:undefined,hoursSource:undefined,hoursExpiresAt:undefined,hoursFetchedAt:undefined };
const searchString = lookup(blank, directoryIndex([blank]), date);
assert.equal(evaluate(blank,{ searchString }).reason, "new");
assert.equal(evaluate(blank,{ searchString,address:"Dunavska 55" }).args,undefined);
assert.equal(evaluate(blank,{ searchString,title:"North Bank Bar" }).args,undefined);
assert.equal(evaluate(plan.patch).args,undefined);
assert.equal(evaluate({ name: "Музеј града" }, { title: "Muzej grada" }).reason, "confirmed");
assert.equal(evaluate({}, { title: "North Bank Bar" }, [{ _id: "sibling", name: "North Bank Bar" }]).args, undefined);

const now = Date.now();
const rotationDays = Array.from({ length: 6 }, (_, i) => now - i * 86400000);
for (const day of rotationDays) {
  const result = await refresh({ paid: true, now: day, record: () => {},
    db: async name => { assert.equal(name, "listVenues"); return [venue, manual, osm]; },
    api: () => assert.fail("Stored schedules must never trigger a provider call.") });
  assert.equal(result.selected, 0);
}
const sample = rotationDays.filter(t => selectBatch([blank], t).length);
assert.equal(sample.length, 1);
const start = sample[0];
async function simulate(mode) {
  let record = { ...blank }, started = 0, written = 0;
  const db = async (name, args) => {
    if (name === "listVenues") return [record];
    assert.equal(name, "applyReviewedVenueDetails");
    assert.equal(args.expectedFingerprint, fingerprint(record));
    written++;
    record = { ...record, ...args.patch, updatedAt: start + 1 };
    return { updated: true, updatedAt: record.updatedAt, id: record._id, fingerprint: fingerprint(record), auditLogId: "receipt" };
  };
  const api = async (path, body) => {
    if (body) {
      started++;
      assert.ok(path.includes("maxTotalChargeUsd=0.65&maxItems=1"));
      assert.deepEqual(body.searchStringsArray, [searchString]);
      if (mode === "timeout") throw new Error("unknown start");
      return { data: { id: "fixture", status: "RUNNING" } };
    }
    if (path.startsWith("acts/")) return { data: { isPublic: true, actorPermissionLevel: "LIMITED_PERMISSIONS",
      pricingInfos: [{ pricingModel: "PAY_PER_EVENT" }] } };
    if (path.startsWith("actor-runs/")) return { data: { id: "fixture", status: "SUCCEEDED",
      finishedAt: new Date(start).toISOString(), defaultDatasetId: "results", usageTotalUsd: 0.01 } };
    if (mode === "race") record = { ...record, updatedAt: start };
    return [{ ...listing, searchString }];
  };
  const run = paid => refresh({ paid, db, api, now: start, record: () => {} });
  assert.equal((await run(false)).selected, 1);
  assert.equal(started, 0);
  if (mode === "timeout") await assert.rejects(run(true), /unknown start/);
  else assert.equal((await run(true)).written, mode === "race" ? 0 : 1);
  if (mode === "success") assert.equal((await run(true)).selected, 0);
  assert.equal(started, 1);
  assert.equal(written, mode === "success" ? 1 : 0);
}
for (const mode of ["race", "timeout", "success"]) await simulate(mode);
console.log("Weekly schedule verification passed for exact matches, protected edits, collisions, closures, arrival and stale evidence.");
