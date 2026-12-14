import { createHash } from "node:crypto";
import { normalizeVenueComparableText } from "../lib/domain/venues/normalization.ts";
import { isVenuePublic, isVenueScrapeActive } from "../lib/venues/venue-lifecycle.ts";
import { venueRequiresOpeningHours } from "../lib/venues/venue-hours-requirement.ts";
import { BELGRADE_TIMEZONE, VENUE_HOURS_CACHE_TTL_MS, parseVenueHoursJson } from "../lib/venues/venue-hours-cache.ts";

const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const fields = ["name", "instagramHandle", "category", "updatedAt", "location", "latitude", "longitude", "neighborhood",
  "hoursSource", "hoursJson", "hoursFetchedAt", "hoursExpiresAt", "hoursTimezone", "hoursError", "googlePlaceId",
  "osmElementId", "osmElementType"].sort((a, b) => a.localeCompare(b));
const validPlaceId = value => typeof value === "string" && /^[A-Za-z0-9_-]{15,220}$/.test(value);
const digest = value => createHash("sha256").update(value).digest("hex");
const fold = value => typeof value === "string" ? normalizeVenueComparableText(value.normalize("NFKC")) : "";
function brand(text) {
  return text.split(" ").filter(part => !/^(?:beograd|belgrade|cafe|caffe|coffee|kafe|kafic|bar|pub|klub|club|restaurant|restoran|gallery|galerija|night|the)$/.test(part)).join(" ");
}
export const snapshot = venue => Object.fromEntries(fields.map(key => [key, venue[key] ?? null]));
export const fingerprint = venue => digest(JSON.stringify(snapshot(venue)));
export const shortKey = id => digest(id).slice(0, 16);

function minutes(hour, minute, half) {
  if (+hour < 1 || +hour > 12 || +(minute || 0) > 59) throw new Error("invalid clock");
  return 60 * ((+hour % 12) + (half === "PM" ? 12 : 0)) + +(minute || 0);
}

const clock = n => [Math.floor(n / 60), n % 60].map(v => String(v).padStart(2, "0")).join(":");

function parseWindow(input, day) {
  if (input === "Open 24 hours") return { day, start: "00:00", end: "00:00", spansNextDay: true };
  const m = input.match(/^(\d{1,2})(?::(\d\d))?(?: (AM|PM))? to (\d{1,2})(?::(\d\d))? (AM|PM)$/);
  if (!m) throw new Error("unrecognized interval");
  const start = minutes(m[1], m[2], m[3] ?? m[6]);
  const end = minutes(m[4], m[5], m[6]);
  if (start === end || (!m[3] && end < start)) throw new Error("ambiguous interval");
  return { day, start: clock(start), end: clock(end), ...(end < start ? { spansNextDay: true } : {}) };
}

export function normalizedWeek(input) {
  if (!Array.isArray(input) || input.length !== 7) throw new Error("missing days");
  const days = weekdays.map((label, day) => {
    const text = input.find(item => item?.day === label)?.hours?.replace(/\s+/g, " ").trim();
    if (!text) throw new Error("missing day");
    const closed = text === "Closed";
    const windows = closed ? [] : text.split(/, */).map(value => parseWindow(value, day));
    if (windows.length > 8 || (windows.length > 1 && text.includes("24 hours"))) throw new Error("unclear day");
    return { day, closed, windows };
  });
  if (days.every(item => item.closed)) throw new Error("no open day");
  return days;
}

function calendar(weekly) {
  if (!Array.isArray(weekly) || weekly.length !== 7 || new Set(weekly.map(d => d.day)).size !== 7) return;
  const result = Buffer.alloc(10080);
  for (const day of weekly) {
    if (!Number.isInteger(day.day) || day.day < 0 || day.day > 6 || day.closed !== (day.windows.length === 0)) return;
    for (const w of day.windows) {
      if (w.day !== day.day || ![w.start, w.end].every(s => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s))) return;
      const min = s => +s.slice(0, 2) * 60 + +s.slice(3);
      const t = min(w.start), end = min(w.end) + (w.spansNextDay ? 1440 : 0);
      if (t >= end || end > t + 1440) return;
      for (let at = t; at < end; at++) result[(at + 1440 * day.day) % 10080] = 1;
    }
  }
  return result;
}

export function placeIds(venue) {
  const raw = parseVenueHoursJson(venue.hoursJson)?.raw ?? {};
  const ids = new Set([venue.googlePlaceId, raw.placeId].filter(validPlaceId));
  for (const link of [raw.sourceUrls, raw.evidenceUrls].filter(Array.isArray).flat()) {
    try {
      const u = new URL(link);
      if (!["www.google.com", "google.com", "www.google.rs", "google.rs"].includes(u.hostname)) continue;
      const id = u.searchParams.get("query_place_id");
      if (validPlaceId(id)) ids.add(id);
    } catch { continue; }
  }
  return [...ids];
}

export function directoryIndex(venues) {
  const owners = new Map();
  const names = new Map();
  for (const venue of venues) {
    for (const id of placeIds(venue)) {
      if (!owners.has(id)) owners.set(id, new Set());
      owners.get(id).add(venue._id);
    }
    for (const name of [venue.name, ...(venue.aliases ?? [])]) {
      const key = fold(name);
      if (!names.has(key)) names.set(key, new Set());
      names.get(key).add(venue._id);
    }
  }
  const brands = new Map();
  for (const [name, ids] of names) {
    const key = brand(name);
    if (!brands.has(key)) brands.set(key, new Set());
    for (const id of ids) brands.get(key).add(id);
  }
  return { owners, names, brands };
}

export function lookup(venue, index, instant, refreshAhead = 36 * 3600000) {
  if (!isVenuePublic(venue) || !isVenueScrapeActive(venue) || !venueRequiresOpeningHours(venue)) return;
  const existing = parseVenueHoursJson(venue.hoursJson);
  if (venue.hoursSource === "manual" || existing?.source === "manual" ||
      venue.hoursSource === "none" || existing?.raw?.operatingStatus || (venue.hoursJson && !existing) ||
      (existing && (existing.source !== venue.hoursSource || existing.timezone !== BELGRADE_TIMEZONE)) ||
      (venue.hoursTimezone && venue.hoursTimezone !== BELGRADE_TIMEZONE)) return;
  if (venue.hoursExpiresAt > instant + refreshAhead || !venue.location || !venue.name ||
      !(venue.latitude > 44.3 && venue.latitude < 45.4 && venue.longitude > 19.4 && venue.longitude < 21.4)) return;
  const ids = placeIds(venue);
  if (ids.length > 1 || (ids.length && index.owners.get(ids[0])?.size !== 1)) return;
  const query = ids.length ? "place_id:" + ids[0] : venue.name + ", " + venue.location + ", Belgrade, Serbia";
  if (query.length > 210 || /https?:\/\/|@|[\n\r]/i.test(query)) return;
  return query;
}

function distance(venue, row) {
  const { lat, lng } = row.location ?? {};
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return Infinity;
  return Math.hypot((lat - venue.latitude) * 111195, (lng - venue.longitude) * 111195 * Math.cos(lat * Math.PI / 180));
}

export function planHours(venue, row, index, timestamp, now = Date.now(), refreshAhead = 36 * 3600000) {
  const query = lookup(venue, index, now, refreshAhead);
  if (!query || !Number.isSafeInteger(timestamp) || timestamp > now + 60000 || timestamp < now - 86400000 ||
      timestamp <= (venue.hoursFetchedAt ?? 0)) return { reason: "stale or ineligible" };
  if (!row || !validPlaceId(row.placeId) || row.searchString !== query ||
      (query.startsWith("place_id:") && query !== "place_id:" + row.placeId)) return { reason: "identity mismatch" };
  if (row.error || row.countryCode !== "RS" || row.permanentlyClosed !== false || row.temporarilyClosed !== false) {
    return { reason: "provider or closure" };
  }
  const owner = index.owners.get(row.placeId);
  if (owner && (owner.size !== 1 || !owner.has(venue._id))) return { reason: "shared identity" };
  const named = fold(row.title);
  const self = [venue.name, ...(venue.aliases ?? [])].map(fold);
  const preciseName = named.length >= 3 && self.includes(named) && index.names.get(named)?.size === 1;
  const gap = distance(venue, row);
  const bound = query.startsWith("place_id:");
  const registered = fold(venue.location).replace(/^(ul|ulica) /, "").replace(/ (?:\d{5} )?(?:beograd|belgrade)\b.*/, "");
  const sameAddress = / \d+[a-z]?$/.test(registered) && (" " + fold(row.address) + " ").includes(" " + registered + " ");
  if (index.names.has(named) && !preciseName) return { reason: "branch review" };
  const current = parseVenueHoursJson(venue.hoursJson);
  const url = "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(row.title) + "&query_place_id=" + row.placeId;
  const recheckedTitle = bound && gap <= 25 && current?.raw?.revalidation?.sourceUrl === url &&
    current.raw.revalidation.observedAt === current.generatedAt && current.raw.sourceUrls?.includes(url);
  const registeredBrand = (bound || sameAddress) && gap <= 25 && brand(named).length >= 4 &&
    self.some(name => brand(name) === brand(named)) &&
    index.brands.get(brand(named))?.size === 1;
  if (!Number.isFinite(gap) || gap > (bound ? 100 : 45) ||
      !(preciseName || registeredBrand || recheckedTitle || (bound && sameAddress && gap <= 40 && self.some(name => name.length >= 5 &&
        (" " + named + " ").includes(" " + name + " "))))) return { reason: "branch review" };
  let week;
  try { week = normalizedWeek(row.openingHours); } catch { return { reason: "incomplete hours" }; }
  const equal = calendar(current?.weekly)?.equals(calendar(week)) === true;
  if (current && !equal) return { reason: "different hours" };
  if (venue.hoursSource && !current) return { reason: "incomplete prior data" };
  if (!current && (!sameAddress || !preciseName)) return { reason: "new address review" };
  if (current && (venue.hoursExpiresAt == null || !current.weekly.length || current.source === "none")) {
    return { reason: "protected schedule" };
  }
  const generatedAt = new Date(timestamp).toISOString();
  const source = current?.source ?? "google";
  const original = current ? JSON.parse(venue.hoursJson) : {};
  const links = Array.isArray(original.raw?.sourceUrls) ? original.raw.sourceUrls : [];
  const hoursJson = JSON.stringify({ ...original, version: 1, source, timezone: BELGRADE_TIMEZONE,
    generatedAt, weekly: equal ? original.weekly : week, raw: { ...(equal ? original.raw : {}), sourceUrls: [...new Set([...links, url])],
      revalidation: { observedAt: generatedAt, via: "Google Maps", sourceUrl: url, identicalWeeklyMinutes: equal } } });
  if (hoursJson.length > 32768) return { reason: "metadata bound" };
  const patch = { hoursSource: source, hoursTimezone: BELGRADE_TIMEZONE, hoursJson,
    hoursFetchedAt: timestamp, hoursExpiresAt: timestamp + VENUE_HOURS_CACHE_TTL_MS };
  return { reason: equal ? "confirmed" : "new", args: {
    id: venue._id, expected: snapshot(venue), expectedFingerprint: fingerprint(venue), patch,
    sourceUrls: [url], importId: "scheduled-hours-" + timestamp + "-" + shortKey(venue._id),
    reviewNote: equal ? "Verified the unique physical branch and all 10080 weekly minutes against its current listing. Original schedule preserved."
      : "Verified unique venue name, street address, coordinates and complete business week from a matching public listing.",
  } };
}
