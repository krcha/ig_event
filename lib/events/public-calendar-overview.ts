import "server-only";

import { ConvexHttpClient } from "convex/browser";
import type { FunctionReference } from "convex/server";
import { buildPublicCalendarDateWindows } from "./public-calendar-windows";
import { getCalendarConvexUrl } from "./calendar-convex-url";
import { runCalendarOverviewRead } from "./calendar-overview-budget";
import { toSearchableText } from "../pipeline/venue-normalization";
import { buildPublicCalendarOverviewPage } from "./public-calendar-overview-types";
import type {
  PublicCalendarOverviewGroup,
  PublicCalendarOverviewRow,
  PublicCalendarOverviewVenue,
} from "./public-calendar-overview-types";

type Overview = {
  groups: PublicCalendarOverviewGroup[];
  venues: PublicCalendarOverviewVenue[];
};
type Options = { fromDate: string; beforeDate: string; q?: string; venue?: string };
type Bounds = Pick<Options, "fromDate" | "beforeDate">;
type RowsPage = { page: PublicCalendarOverviewRow[]; isDone: boolean; continueCursor: string };
type Entry = Bounds & { origin: string; expiresAt: number; bytes: number; promise: Promise<PublicCalendarOverviewRow[][]> };
type Lane = "shared" | "week";

const cacheKey = Symbol.for("eventzeka.calendar-overview.v2");
const overviewCache = (globalThis as typeof globalThis & {
  [cacheKey]?: Map<string, Entry>;
})[cacheKey] ??= new Map<string, Entry>();
const CACHE_TTL_MS = 60_000;
const CACHE_MAX_ENTRIES = 12;
const CACHE_MAX_BYTES = 8 * 1024 * 1024;
const OVERVIEW_WINDOW_DAYS = 7;
const rowsQuery = "events:listPublicCalendarOverviewRowsPaginated" as unknown as FunctionReference<"query">;

async function loadRows(convex: ConvexHttpClient, bounds: Bounds, lane: Lane): Promise<PublicCalendarOverviewRow[][]> {
  const pages = [];
  const seenCursors = new Set<string>();
  let cursor: string | null = null;
  while (true) {
    const result: RowsPage = await runCalendarOverviewRead(() => convex.query(rowsQuery, { ...bounds, cursor }), lane);
    pages.push(result.page);
    if (result.isDone) return pages;
    if (!result.continueCursor || seenCursors.has(result.continueCursor)) {
      throw new Error("Calendar overview pagination did not advance.");
    }
    seenCursors.add(result.continueCursor);
    cursor = result.continueCursor;
  }
}

function aggregate(pages: PublicCalendarOverviewRow[][], options: Options): Overview {
  const groups = new Map<string, PublicCalendarOverviewGroup>();
  const venues = new Map<string, PublicCalendarOverviewVenue>();
  for (const rows of pages) {
    const result = buildPublicCalendarOverviewPage(rows, options);
    for (const group of result.page) {
      const key = JSON.stringify([group.date, group.category, group.venueValue]);
      const previous = groups.get(key);
      groups.set(key, previous ? {
        ...previous,
        count: previous.count + group.count,
        legacyVenueMatchCount: previous.legacyVenueMatchCount + group.legacyVenueMatchCount,
      } : { ...group });
    }
    for (const venue of result.venues) {
      const previous = venues.get(venue.value);
      venues.set(venue.value, previous ? {
        ...venue,
        names: [...new Set([...previous.names, ...venue.names])],
        ...(venue.location || previous.location ? { location: venue.location ?? previous.location } : {}),
      } : { ...venue });
    }
  }
  const optionsList = [...venues.values()];
  const labelCounts = new Map<string, number>();
  for (const venue of optionsList) {
    const key = toSearchableText(venue.label);
    labelCounts.set(key, (labelCounts.get(key) ?? 0) + 1);
  }
  for (const venue of optionsList) {
    if ((labelCounts.get(toSearchableText(venue.label)) ?? 0) > 1 && venue.location) {
      venue.label = `${venue.label} (${venue.location})`;
    }
  }
  optionsList.sort((left, right) => left.label.localeCompare(right.label) || left.value.localeCompare(right.value));
  return { groups: [...groups.values()], venues: optionsList };
}

// Reuse the unfiltered rows of overlapping requests, including in-flight
// scans. Never create a fresh TTL for an already cached slice.
async function readRange(origin: string, bounds: Bounds, lane: Lane) {
  const now = Date.now();
  const { fromDate } = bounds;
  let { beforeDate } = bounds;
  let covering: Entry | undefined;
  for (const [key, entry] of overviewCache) {
    if (entry.expiresAt <= now) {
      overviewCache.delete(key);
      continue;
    }
    if (entry.origin !== origin || entry.beforeDate <= fromDate) continue;
    if (entry.fromDate <= fromDate) {
      covering = entry;
      overviewCache.delete(key);
      overviewCache.set(key, entry);
      break;
    }
    if (entry.fromDate < beforeDate) beforeDate = entry.fromDate;
  }
  if (covering) {
    if (covering.beforeDate < beforeDate) beforeDate = covering.beforeDate;
    const pages = await covering.promise;
    return { beforeDate, pages: covering.fromDate === fromDate && covering.beforeDate === beforeDate ? pages :
      pages.map(rows => rows.filter(row => row.date >= fromDate && row.date < beforeDate)) };
  }
  if (overviewCache.size >= CACHE_MAX_ENTRIES) {
    const oldest = [...overviewCache].find(([, entry]) => Number.isFinite(entry.expiresAt));
    if (!oldest) throw new Error("Calendar counts are busy.");
    overviewCache.delete(oldest[0]);
  }
  const key = JSON.stringify([origin, fromDate, beforeDate]);
  const promise = loadRows(new ConvexHttpClient(origin), { fromDate, beforeDate }, lane);
  const entry: Entry = { origin, fromDate, beforeDate, expiresAt: Infinity, bytes: 0, promise };
  overviewCache.set(key, entry);
  try {
    const pages = await promise;
    entry.expiresAt = Date.now() + CACHE_TTL_MS;
    entry.bytes = pages.reduce((size, page) => size + Buffer.byteLength(JSON.stringify(page)), 0);
    if (entry.bytes > CACHE_MAX_BYTES) overviewCache.delete(key);
    let bytes = [...overviewCache.values()].reduce((total, item) => total + item.bytes, 0);
    for (const [otherKey, item] of overviewCache) {
      if (bytes <= CACHE_MAX_BYTES) break;
      if (item !== entry && Number.isFinite(item.expiresAt)) {
        overviewCache.delete(otherKey);
        bytes -= item.bytes;
      }
    }
    return { beforeDate, pages };
  } catch (error) {
    overviewCache.delete(key);
    throw error;
  }
}

export async function loadPublicCalendarOverviewWindow(options: Options): Promise<Overview & { error?: string }> {
  const origin = getCalendarConvexUrl();
  if (!origin) return { groups: [], venues: [], error: "Convex is not configured yet." };
  const ranges = buildPublicCalendarDateWindows(options.fromDate, options.beforeDate, OVERVIEW_WINDOW_DAYS);
  if (!ranges.length) return { groups: [], venues: [], error: "Calendar overview requires valid date boundaries." };
  const week = ranges.length === 1;
  const windows = week ? buildPublicCalendarDateWindows(options.fromDate, options.beforeDate, 1) : ranges;
  const parts: PublicCalendarOverviewRow[][][] = [];
  let next = 0;
  let stopped = false;
  async function read(lane: Lane) {
    while (!stopped && next < windows.length) {
      const index = next++;
      const window = windows[index];
      const pages: PublicCalendarOverviewRow[][] = [];
      let fromDate = window.fromDate;
      while (!stopped && fromDate < window.beforeDate) {
        const result = await readRange(origin!, { fromDate, beforeDate: window.beforeDate }, lane);
        pages.push(...result.pages);
        fromDate = result.beforeDate;
      }
      parts[index] = pages;
    }
  }
  try {
    await Promise.all(week ? [read("shared"), read("week")] : [read("shared")]);
    return aggregate(parts.flat(), { ...options, q: options.q?.trim(), venue: options.venue?.trim() });
  } catch (error) {
    stopped = true;
    return { groups: [], venues: [], error: error instanceof Error ? error.message : "Failed to load calendar counters." };
  }
}
