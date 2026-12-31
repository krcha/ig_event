import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import ts from "typescript";
import * as cities from "../lib/events/event-city.ts";
import * as outing from "../lib/events/outing-visibility.ts";
import * as publicId from "../lib/convex/public-id.ts";
import { getDiscoverPageCopy } from "../lib/discover/page-copy.ts";
import * as dates from "../lib/events/nightlife-date.ts";
import * as discoverImages from "../lib/discover/discover-image-source.ts";
import * as distinct from "../lib/discover/distinct-listings.ts";
import * as mobileEvent from "../lib/discover/mobile-event.ts";
import * as categories from "../lib/taxonomy/event-categories.ts";
import * as sessions from "../lib/events/event-session.ts";
import * as presentation from "../lib/events/event-time-presentation.ts";
import { readFileSync } from "node:fs";

import {
  MAX_DISCOVER_SCRAPED_POST_REFS,
  buildDiscoverScrapedPostBatch,
  mergeDiscoverScrapedPostBatch,
} from "../lib/discover/apify-post-alignment.ts";
import {
  buildDiscoverImageUrl,
  getDiscoverDisplayImageUrl,
  getDiscoverImageCandidate,
} from "../lib/discover/discover-image-source.ts";
import {
  isApifyImageUrl,
  normalizeInstagramPostUrl,
  pickApifyImageUrl,
  pickApifySourcedImageUrl,
} from "../lib/images/apify-images.ts";

function read(path) {
  return readFileSync(path, "utf8");
}

function assertIncludes(source, value, message) {
  assert.equal(source.includes(value), true, message);
}

function assertDoesNotInclude(source, value, message) {
  assert.equal(source.includes(value), false, message);
}

const discoverPageSource = read("app/(main)/discover/page.tsx");
const discoverPageLoaderSource = read("lib/discover/feed-page.ts");
const discoverPostsRouteSource = read("app/api/discover/posts/route.ts");
{
  const date = "2026-11-17";
  const rows = Array.from({ length: 25 }, (_, i) => ({
    _id: String(i).padStart(32, "0"), artists: [], date, eventType: "live", title: "Show " + i,
    time: "20:00", venue: "Hall", venueLocation: "Beograd", updatedAt: 1, instagramPostId: "post-" + i,
  }));
  const show = { ...rows[4], venueId:"abc", artists:["DJ Example"], timeStatus:"confirmed" };
  const repost = { ...show, _id:"repost", instagramPostId:"another-post", title:"  SHOW   4" };
  assert.equal(distinct.distinctListings([show, repost, show]).length, 1);
  for (const change of [{date:"2026-11-18"},{time:"21:00"},{venue:"Hall B"},{venueId:"xyz"},{venueLocation:"Stage B"},{artists:["DJ Else"]},{timeStatus:"unknown"}])
    assert.equal(distinct.distinctListings([show, {...repost,...change}]).length,2);
  rows[4]=show;
  rows.splice(14,0,repost);
  const reads = [];
  const imports = {
    "@/lib/events/event-city": cities,
    "@/lib/events/outing-visibility": outing,
    "server-only": {}, "node:crypto": { createHash },
    "@/lib/discover/apify-posts": { enrichDiscoverEventsWithApifyPosts: async events => events },
    "@/lib/discover/discover-image-source": discoverImages, "@/lib/events/nightlife-date": dates,
    "@/lib/events/public-events": { loadPublicCalendarEventsWindow: async window => {
      reads.push(window);
      return { events: rows };
    } },
    "@/lib/discover/distinct-listings": distinct,
    "@/lib/discover/mobile-event": mobileEvent, "@/lib/taxonomy/event-categories": categories,
    "@/lib/events/event-session": sessions, "@/lib/events/event-time-presentation": presentation,
  };
  const api = {};
  const code = ts.transpileModule(discoverPageLoaderSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function("require", "exports", code)(name => imports[name], api);
  const first = await api.loadDiscoverEventsPage(date, 1);
  assert.deepEqual(reads[0], { fromDate: date, beforeDate: "2026-11-18" });
  assert.deepEqual(first.possibleEventIds, []);
  assert.equal(first.refreshAt, null);
  const firstDesktop = await first.desktop;
  const cursor = firstDesktop.events.at(-1)._id;
  const second = await api.loadDiscoverEventsAfter(date, cursor, first.revision);
  const final = await api.loadDiscoverEventsAfter(date, second.nextCursor, first.revision);
  assert.deepEqual([...firstDesktop.events, ...second.events, ...final.events].map(row => row._id), rows.filter(row => row !== repost).map(row => row._id));
  assert.equal(first.mobileEvents.length,25);
  assert.equal(final.hasMore, false);
  Object.assign(rows[0], { time: "23:00", updatedAt: 2 });
  const fresh = await api.loadDiscoverEventsPage(date, 1);
  assert.notEqual(first.revision, fresh.revision);
  assert.equal((await api.loadDiscoverEventsAfter(date, cursor, first.revision)).feedChanged, true);
  const freshDesktop = await fresh.desktop;
  assert.equal(discoverImages.getDiscoverImageVersion(freshDesktop.events[0]), 2);
  assert.equal(discoverImages.getDiscoverImageVersion(freshDesktop.distanceEvents[0]), 2);
  assert.equal(fresh.mobileEvents[0].imageVersion, 2);
  const allBefore = await api.loadDiscoverEventsPage(date, 1, "all");
  assert.notEqual(allBefore.revision, fresh.revision, "Identical listings in two city scopes still have separate cursors.");
  const visitors = rows.slice(0, 14).map((row, i) => ({
    ...row, _id: "ns-" + i, venueLocation: "Jevrejska 11, Novi Sad", venue: "Synagogue", title: "NS " + i,
  }));
  rows.unshift(...visitors);
  const ns = await api.loadDiscoverEventsPage(date, 1, "novi-sad");
  assert.equal(ns.totalEvents, 14);
  assert.equal(ns.totalPages, 2);
  const nsDesktop = await ns.desktop;
  assert.deepEqual(ns.mobileEvents.map(row => row._id), visitors.map(row => row._id));
  assert.deepEqual(nsDesktop.distanceEvents.map(row => row._id), visitors.map(row => row._id));
  const after = nsDesktop.events.at(-1)._id;
  const nsNext = await api.loadDiscoverEventsAfter(date, after, ns.revision, "novi-sad");
  assert.deepEqual(nsNext.events.map(row => row._id), ["ns-12", "ns-13"]);
  assert.equal((await api.loadDiscoverEventsAfter(date, after, ns.revision, "belgrade")).feedChanged, true);
  assert.equal((await api.loadDiscoverEventsPage(date, 1, "belgrade")).revision, fresh.revision);
  assert.equal((await api.loadDiscoverEventsPage(date, 1, "nis")).totalEvents, 0);
  assert.match(getDiscoverPageCopy(date, date, "sr", "novi-sad").title, /Novi Sad/);
  assert.doesNotMatch(JSON.stringify(getDiscoverPageCopy(date, date, "en", "all")), /Belgrade/);

  const tomorrow = "2026-11-18";
  const hours = end => ({ hoursJson: JSON.stringify({
    version: 1, source: "manual", timezone: "Europe/Belgrade",
    weekly: [{ day: 2, closed: false, windows: [{ day: 2, start: "12:00", end, spansNextDay: true }] }],
  }) });
  const scheduled = { ...show, time: "14:00-05:00", venueHours: hours("06:00") };
  const unknown = { ...show, _id: "unknown", time: undefined, timeStatus: "unknown" };
  const starts = Array.from({ length: 11 }, (_, i) => ({
    ...show, _id: String(i + 20).padStart(32, "0"), title: "Starts " + i, time: "14:00",
  }));
  const endOnly = { ...unknown, _id: "end-only", time: "do 01:15" };
  const midnight = { ...show, _id: "midnight", date: tomorrow, time: "00:20" };
  rows.splice(0, rows.length,
    visitors[0], { ...scheduled, _id: "closed", venueHours: hours("01:00") }, scheduled,
    { ...show, _id: "ended", time: "20:00-01:00" }, unknown, ...starts, endOnly,
    { ...starts[0], _id: "repeat" }, midnight, { ...show, _id: "next-night", date: tomorrow });
  let now = Date.parse("2026-11-17T23:45:00+01:00");
  const view = outing.getDiscoverView(now, date);
  const night = await api.loadDiscoverEventsPage(date, 1, "belgrade", view);
  const desktop = await night.desktop;
  const ids = events => events.map(event => event._id);
  const expected = [scheduled, unknown, ...starts, endOnly, midnight];
  assert.deepEqual(reads.at(-1), { fromDate: date, beforeDate: "2026-11-19" });
  assert.equal(night.refreshAt, Date.parse("2026-11-18T01:00:00+01:00"));
  assert.deepEqual(night.possibleEventIds, ids(expected.slice(1)), "Uncertainty covers all pages in the selected city.");
  assert.equal(night.totalEvents, expected.length);
  assert.equal(night.totalPages, 2);
  assert.deepEqual(ids(night.mobileEvents), ids(expected));
  assert.deepEqual(ids(desktop.distanceEvents), ids(expected));
  assert.deepEqual(ids(desktop.events), ids(expected.slice(0, 12)),
    "Filter before deduplication so a closed row cannot mask an eligible listing.");
  const full = await api.loadDiscoverEventsPage(date, 1, "belgrade", outing.getOutingView(now, date, "all"));
  assert.deepEqual(full.possibleEventIds, []);
  assert.deepEqual(ids(full.mobileEvents), ["closed", "ended", ...ids(expected.slice(1))]);

  const route = {};
  const routeImports = {
    ...imports, "next/server": { NextResponse: Response }, "@/lib/convex/public-id": publicId,
    "@/lib/discover/feed-page": api, "@/lib/events/selected-city-server": { getSelectedCity: async city => city ?? "belgrade" },
    "@/lib/http/compressed-json": { publicJsonResponse: data => Response.json(data) },
  };
  const routeCode = ts.transpileModule(discoverPostsRouteSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function("require", "exports", "Date", routeCode)(name => routeImports[name], route, class extends Date { static now() { return now; } });
  function batch(patch = {}) {
    const searchParams = new URLSearchParams({ date, city: "belgrade", open: "now", after: desktop.events.at(-1)._id,
      revision: night.revision, ...patch });
    return route.GET({ nextUrl: { searchParams } });
  }
  const next = await batch();
  assert.equal(next.status, 200);
  assert.deepEqual(ids((await next.json()).events), ids(expected.slice(12)));
  assert.deepEqual(reads.at(-1), view.eventWindow);
  assert.equal((await batch({ open: "all" })).status, 409);
  assert.equal((await batch({ open: "all", revision: full.revision, after: (await full.desktop).events.at(-1)._id })).status, 409, "Manual pagination cannot disable today’s hours filter.");
  const beforeInvalid = reads.length;
  for (const invalid of [{ open: "later" }, { city: "invalid" }, { date: "2026-11-31" }, { after: "" }, { revision: "bad" }]) {
    assert.equal((await batch(invalid)).status, 400);
  }
  assert.equal((await batch({ date: tomorrow })).status, 409);
  assert.equal(reads.length, beforeInvalid, "Invalid requests and stale outing dates must not issue a read.");
  const savedHours = scheduled.venueHours;
  delete scheduled.venueHours;
  assert.equal((await batch()).status, 409, "A change to uncertainty alone invalidates the initial labels.");
  scheduled.venueHours = savedHours;
  now = Date.parse("2026-11-18T00:00:00+01:00");
  assert.equal((await batch()).status, 409, "A pending cursor cannot carry over into the new day.");
  assert.equal(outing.getDiscoverView(now).selectedDate, tomorrow);
  now = Date.parse("2026-11-18T01:15:00+01:00");
  assert.equal((await batch()).status, 409, "An expiring programme invalidates a pending cursor.");

  rows.splice(0, rows.length, { ...show, _id: "finished", time: "10:00-16:00" },
    unknown, starts[0], { ...endOnly, time: "do 16:01" }, scheduled, midnight);
  const dayNow = Date.parse("2026-11-17T16:00:00+01:00");
  const day = await api.loadDiscoverEventsPage(date, 1, "belgrade", outing.getOutingView(dayNow, date));
  const dayIds = ids([unknown, starts[0], endOnly, scheduled]);
  assert.deepEqual(ids(day.mobileEvents), dayIds);
  assert.deepEqual(ids((await day.desktop).events), dayIds);
  assert.deepEqual(day.possibleEventIds, dayIds.slice(0, 3));
  assert.equal(day.refreshAt, Date.parse("2026-11-17T16:01:00+01:00"));
  const dayAll = await api.loadDiscoverEventsPage(date, 1, "belgrade", outing.getOutingView(dayNow, date, "all"));
  assert.deepEqual(ids(dayAll.mobileEvents), ["finished", ...dayIds]);
  assert.deepEqual(dayAll.possibleEventIds, []);
}
const discoverErrorSource = read("app/(main)/discover/error.tsx");
const discoverFeedSource = read("components/discover/discover-feed.tsx");
const desktopStyles = read("components/discover/desktop-discover.module.css");
const discoverImageSourceSource = read("lib/discover/discover-image-source.ts");
const apifyPostAlignmentSource = read("lib/discover/apify-post-alignment.ts");
const apifyPostsSource = read("lib/discover/apify-posts.ts");
const discoverImageRouteSource = read("app/api/discover/images/[eventId]/route.ts");
const discoverImageDeliverySource = read("lib/images/public-event-image-delivery.ts");
const publicRasterSource = read("lib/images/public-event-raster.ts");
const readMoreTextSource = read("components/ui/read-more-text.tsx");
const scrapedPostsSource = read("convex/scrapedPosts.ts");
const nextConfigSource = read("next.config.mjs");
const packageJson = JSON.parse(read("package.json"));
const releaseCheckSource = read("scripts/release-check.mjs");

assert.equal(
  isApifyImageUrl("https://images.apifyusercontent.com/example.jpg"),
  true,
  "Apify image helper should allow images.apifyusercontent.com.",
);
assert.equal(
  isApifyImageUrl("https://scontent.cdninstagram.com/example.jpg"),
  false,
  "Apify image helper should reject Instagram CDN images.",
);
assert.equal(
  isApifyImageUrl("https://example.fbcdn.net/example.jpg"),
  false,
  "Apify image helper should reject Facebook CDN images.",
);
assert.equal(
  pickApifyImageUrl([
    "https://scontent.cdninstagram.com/example.jpg",
    "https://images.apifyusercontent.com/example.jpg",
  ]),
  "https://images.apifyusercontent.com/example.jpg",
  "Apify image helper should choose the Apify candidate over CDN candidates.",
);
assert.equal(
  pickApifySourcedImageUrl([
    "https://scontent.cdninstagram.com/example.jpg",
    "https://images.apifyusercontent.com/example.jpg",
  ]),
  "https://images.apifyusercontent.com/example.jpg",
  "Apify-sourced helper should prefer stored Apify images when present.",
);
assert.equal(
  pickApifySourcedImageUrl(["https://scontent.cdninstagram.com/example.jpg"]),
  "https://scontent.cdninstagram.com/example.jpg",
  "Apify-sourced helper should keep Instagram CDN candidates available for first-party proxying.",
);
assert.equal(
  normalizeInstagramPostUrl("https://www.instagram.com/p/ABC123/?utm_source=ig_web_copy_link"),
  "https://www.instagram.com/p/ABC123/",
  "Instagram post URL normalization should remove tracking query params.",
);
assert.equal(
  buildDiscoverImageUrl({ _id: "event123", instagramHandle: "@DrugstoreBelgrade" }),
  "/api/discover/images/event123",
  "Discover image URLs should use only first-party event identity, without venue-handle coupling.",
);
assert.equal(
  getDiscoverImageCandidate(
    { _id: "event123", imageUrl: "https://scontent.cdninstagram.com/example.jpg" },
    null,
  ),
  "https://scontent.cdninstagram.com/example.jpg",
  "Discover image candidate helper should accept Apify-scraped Instagram CDN candidates for proxying.",
);
assert.equal(
  getDiscoverDisplayImageUrl(
    { _id: "event123", imageUrl: "https://scontent.cdninstagram.com/example.jpg" },
    null,
  ),
  "/api/discover/images/event123",
  "Discover display image helper should expose only a first-party proxy URL for CDN candidates.",
);
assert.equal(
  getDiscoverDisplayImageUrl(
    { _id: "event123", imageUrl: "https://example.com/not-from-apify.jpg" },
    null,
  ),
  undefined,
  "Discover display image helper should reject unknown image hosts.",
);

assertIncludes(
  discoverPageLoaderSource,
  "enrichDiscoverEventsWithApifyPosts",
  "Discover batches should enrich events from stored Apify scraped posts before rendering.",
);
assertIncludes(
  discoverPageLoaderSource,
  "loadPublicCalendarEventsWindow",
  "Discover should use the lean public calendar window query so high-volume nights do not break the tab.",
);
assertIncludes(
  discoverPageSource,
  "getCalendarDateKeyInTimeZone()",
  "Discover should start a fresh selection at Belgrade midnight.",
);
assertIncludes(
  discoverPageLoaderSource,
  "DISCOVER_PAGE_SIZE = 12",
  "Discover should load a small batch instead of hydrating a high-volume night at once.",
);
assertIncludes(
  discoverPageLoaderSource,
  "result.events.slice(startIndex, startIndex + DISCOVER_PAGE_SIZE)",
  "Discover should slice each requested batch before Apify post enrichment.",
);
assertIncludes(
  discoverPageLoaderSource,
  "result.revision !== revision",
  "Discover should reject a changed day ordering rather than skip newly approved posts.",
);
assertIncludes(
  discoverPageSource,
  "candidate === addDaysToDateKey(today, -2)",
  "Discover should keep the selected day stable after the nightlife-day rollover.",
);
assertIncludes(
  discoverPageSource,
  '{ label: "Selected", date: selectedDate }',
  "Discover should keep the older selected day visible in the date tabs after rollover.",
);
assertIncludes(
  discoverFeedSource,
  'data-discover-pagination="infinite"',
  "Discover should expose a sentinel for incremental loading.",
);
assertIncludes(
  discoverFeedSource,
  "new IntersectionObserver",
  "Discover should fetch the next batch as the reader approaches the end of the feed.",
);
assertIncludes(
  discoverFeedSource,
  "new Set(previous.map((event) => event._id))",
  "Discover should deduplicate events when the approved day changes between batches.",
);
assertIncludes(
  discoverFeedSource,
  'fetch(`/api/discover/posts?${query}`',
  "Discover should request later posts without reloading the page.",
);
assertIncludes(
  discoverPostsRouteSource,
  "isPlausibleConvexPublicId(after)",
  "Discover batch requests should validate the cursor before querying.",
);
assertIncludes(
  discoverPostsRouteSource,
  "batch.cursorMissing || batch.feedChanged",
  "Discover should signal that the reader must restart when the day changes.",
);
assertIncludes(
  discoverFeedSource,
  "Reload this day",
  "Discover should provide a working restart action after a changed feed response.",
);
assertIncludes(
  discoverPostsRouteSource,
  '"Cache-Control": "no-store, max-age=0"',
  "Discover batches should avoid stale browser and proxy caches.",
);
assertIncludes(
  desktopStyles,
  'content-visibility:auto',
  "Discover cards should skip off-screen rendering work.",
);
assertIncludes(
  discoverFeedSource,
  'loading="lazy"',
  "Discover should lazy-load off-screen post images.",
);
assertIncludes(
  discoverErrorSource,
  'href="/discover"',
  "Discover should provide a clean document reload when a client route error occurs.",
);
assertIncludes(
  discoverPageLoaderSource,
  "instagramPostId",
  "Discover batches should carry Instagram post IDs for scraped-post matching.",
);
assertIncludes(
  discoverPageLoaderSource,
  "description: event.description",
  "Discover batches should carry occurrence descriptions for age/session labels.",
);
assertDoesNotInclude(
  discoverPageLoaderSource,
  "sourceCaption: event.description",
  "Occurrence descriptions must never replace the captured Instagram caption.",
);

assertIncludes(
  discoverFeedSource,
  'data-discover-feed="instagram-profile"',
  "Discover feed should expose a scroll-feed QA marker.",
);
assertIncludes(
  discoverFeedSource,
  'data-discover-post="true"',
  "Discover posts should expose a post QA marker.",
);
assertIncludes(
  discoverFeedSource,
  'data-discover-post-grid="true"',
  "Discover should render posts in a responsive grid on desktop instead of a single phone-width column.",
);
assertIncludes(
  discoverFeedSource,
  "className={styles.grid}",
  "Discover desktop layout uses the four-column profile grid.",
);
assertIncludes(
  discoverFeedSource,
  'data-discover-image-source="event-proxy"',
  "Discover image rendering should mark the first-party event image proxy path.",
);
assertIncludes(
  discoverFeedSource,
  'data-discover-caption-source="instagram"',
  "Discover captions should identify exact Instagram caption rendering.",
);
assertIncludes(
  discoverFeedSource,
  'data-discover-save-action="true"',
  "Discover posts should include a save action QA marker.",
);
assertIncludes(
  discoverFeedSource,
  "event={event}",
  "Discover save controls must provide public metadata for guest device saves.",
);
assertIncludes(
  discoverFeedSource,
  "SaveEventButton",
  "Discover posts should keep the save/unsave control.",
);
assertIncludes(
  discoverFeedSource,
  'event.imageUrl?.startsWith("/api/discover/images/")',
  "Discover should render first-party image proxy URLs.",
);
assertDoesNotInclude(
  discoverFeedSource,
  "isApifyImageUrl(event.imageUrl)",
  "Discover should never bypass the first-party proxy for direct Apify image URLs.",
);
assertIncludes(
  discoverFeedSource,
  "event.sourceCaption?.trim() || null",
  "Discover caption body should use the exact captured Instagram caption.",
);
assertIncludes(
  discoverFeedSource,
  "className={styles.caption}",
  "Profile tiles retain exact source captions in a bounded hover preview.",
);
assertIncludes(
  discoverFeedSource,
  'data-discover-hover-details="true"',
  "Profile tiles expose their event details on hover and keyboard focus.",
);
assertIncludes(
  readMoreTextSource,
  "WebkitLineClamp: lines",
  "Read-more text should clamp collapsed content to the requested number of rows.",
);
assertIncludes(
  readMoreTextSource,
  "aria-expanded={expanded}",
  "Read-more button should expose expanded state to assistive tech.",
);
assertIncludes(
  readMoreTextSource,
  "absolute bottom-0 right-0",
  "Collapsed read-more affordance should sit inline at the end of the second row.",
);
assertIncludes(
  discoverFeedSource,
  "styles.overlay",
  "Profile tiles must include the legible image overlay.",
);
assertDoesNotInclude(
  discoverFeedSource,
  "event.description",
  "Discover feed should not fall back to generated descriptions for captions.",
);
assertDoesNotInclude(
  discoverFeedSource,
  "cdninstagram",
  "Discover feed should not allow Instagram CDN images.",
);
assertDoesNotInclude(
  discoverFeedSource,
  "fbcdn",
  "Discover feed should not allow Facebook CDN images.",
);

for (const [stamp, expected] of [
  ["2026-07-10T23:59:59+02:00", "2026-07-10"],
  ["2026-07-11T00:00:00+02:00", "2026-07-11"],
  ["2026-12-31T23:59:59+01:00", "2026-12-31"],
  ["2027-01-01T00:00:00+01:00", "2027-01-01"],
  ["2026-10-25T02:30:00+01:00", "2026-10-25"],
]) {
  const now = Date.parse(stamp);
  const today = outing.getDiscoverView(now);
  assert.equal(today.selectedDate, expected);
  assert.equal(today.openNowActive, true);
  assert.equal(outing.getDiscoverView(now,dates.addDaysToDateKey(expected,1)).openNowActive, false);
}


function makeDiscoverEvent(id, overrides = {}) {
  return {
    _id: id,
    artists: [],
    date: "2026-07-14",
    eventType: "nightlife",
    status: "approved",
    title: id,
    venue: "Fixture Venue",
    ...overrides,
  };
}

const alignmentEvents = [
  makeDiscoverEvent("missing-ref"),
  makeDiscoverEvent("event-a", {
    instagramHandle: "@Fixture",
    instagramPostId: "post-a",
  }),
  makeDiscoverEvent("event-a-duplicate", {
    instagramHandle: "fixture",
    instagramPostId: "post-a",
    sourceCaption: "Exact event caption",
  }),
  makeDiscoverEvent("event-b", {
    instagramHandle: "fixture",
    instagramPostUrl: "https://www.instagram.com/p/POSTB/?utm_source=test",
  }),
];
const alignmentBatch = buildDiscoverScrapedPostBatch(alignmentEvents);
assert.deepEqual(
  alignmentBatch.postIndexByEvent,
  [null, 0, 0, 1],
  "Null refs and duplicate refs must retain event-to-result alignment.",
);
assert.equal(alignmentBatch.refs.length, 2, "Duplicate Discover refs should be queried only once.");
const alignedEvents = mergeDiscoverScrapedPostBatch(
  alignmentEvents,
  alignmentBatch.postIndexByEvent,
  [
    {
      caption: "Stored caption",
      imageUrl: "https://images.apifyusercontent.com/event-a.jpg",
      instagramPostUrl: "https://www.instagram.com/p/POSTA/",
      postId: "post-a",
    },
    null,
  ],
);
assert.equal(alignedEvents[0].sourceCaption, undefined);
assert.equal(alignedEvents[1].sourceCaption, "Stored caption");
assert.equal(
  alignedEvents[2].sourceCaption,
  "Exact event caption",
  "Exact event captions must win when duplicate events share one scraped-post result.",
);
assert.equal(alignedEvents[3].sourceCaption, undefined);

const boundaryEvents = Array.from({ length: MAX_DISCOVER_SCRAPED_POST_REFS + 1 }, (_, index) =>
  makeDiscoverEvent(`boundary-${index}`, {
    instagramHandle: "fixture",
    instagramPostId: `post-${index}`,
  }),
);
const boundaryBatch = buildDiscoverScrapedPostBatch(boundaryEvents);
assert.equal(boundaryBatch.refs.length, 100, "Discover's client batch must stop at 100 unique refs.");
assert.equal(
  boundaryBatch.postIndexByEvent[100],
  null,
  "The 101st unique ref must remain unenriched instead of shifting result alignment.",
);
const duplicateAfterBoundary = buildDiscoverScrapedPostBatch([
  ...boundaryEvents.slice(0, 100),
  makeDiscoverEvent("duplicate-after-boundary", {
    instagramHandle: "fixture",
    instagramPostId: "post-0",
  }),
]);
assert.equal(duplicateAfterBoundary.refs.length, 100);
assert.equal(
  duplicateAfterBoundary.postIndexByEvent[100],
  0,
  "A duplicate after the 100-ref boundary should reuse the existing batched result.",
);

assertIncludes(
  apifyPostsSource,
  "scrapedPosts:getManyByHandleAndPostRefs",
  "Discover should load matching stored Apify posts through one bounded batch query.",
);
assert.equal(
  (apifyPostsSource.match(/convex\.query\(/g) ?? []).length,
  1,
  "Discover enrichment should make one Convex round-trip per feed, not one per event.",
);
assertIncludes(
  apifyPostAlignmentSource,
  "getDiscoverDisplayImageUrl(event, post)",
  "Discover scraped-post enrichment should use the shared first-party image URL helper.",
);
assertIncludes(
  discoverImageSourceSource,
  "return `/api/discover/images/${encodeURIComponent(event._id)}`;",
  "Discover image helper should expose first-party image proxy URLs.",
);
assertIncludes(
  apifyPostAlignmentSource,
  "normalizeCaption(event.sourceCaption) ?? normalizeCaption(post?.caption)",
  "Discover scraped-post enrichment should preserve exact event captions and backfill exact scraped captions.",
);
assertIncludes(
  scrapedPostsSource,
  "export const getManyByHandleAndPostRefs = query",
  "Convex scrapedPosts should expose one bounded indexed batch lookup for Discover.",
);
assertIncludes(
  scrapedPostsSource,
  "args.refs.length > 100",
  "Discover's public scraped-post batch must have a hard upper bound.",
);
assertIncludes(
  scrapedPostsSource,
  ".withIndex(\"by_handle_postId\"",
  "Scraped-post lookup should use the handle/postId index.",
);
assertIncludes(
  scrapedPostsSource,
  ".withIndex(\"by_handle_postUrl\"",
  "Scraped-post lookup should use the handle/postUrl index.",
);

assertIncludes(
  discoverImageRouteSource,
  "mediaAssets:getPublicEventImageSource",
  "Discover image route should resolve media through the event source identity query.",
);
assertIncludes(
  discoverImageDeliverySource,
  'source.kind === "stored"',
  "Discover image route should prefer durable stored media.",
);
assertIncludes(
  publicRasterSource,
  "assertImageResponseHeaders",
  "Discover image route should enforce shared image content-type and content-length guardrails.",
);
assertIncludes(
  publicRasterSource,
  "readImageResponseBodyWithLimit",
  "Discover image route should enforce a streamed byte cap before proxying.",
);
assertIncludes(
  discoverImageRouteSource,
  "\"x-content-type-options\": \"nosniff\"",
  "Discover image route should disable content sniffing.",
);
assertIncludes(
  discoverImageDeliverySource,
  "public, max-age=3600, stale-while-revalidate=86400",
  "Discover image route should cache durable first-party image responses.",
);
assertDoesNotInclude(
  nextConfigSource,
  "cdninstagram.com",
  "Next image config should not globally allow Instagram CDN hosts.",
);
assertDoesNotInclude(
  nextConfigSource,
  "fbcdn.net",
  "Next image config should not globally allow Facebook CDN hosts.",
);
assertIncludes(
  nextConfigSource,
  "images.apifyusercontent.com",
  "Next image config should still allow Apify-hosted images.",
);

assert.ok(
  packageJson.scripts["qa:discover-feed"]?.includes("qa-discover-feed.mjs"),
  "package.json should expose qa:discover-feed.",
);
assert.match(
  releaseCheckSource,
  /qa:discover-feed/,
  "Release gate should include Discover feed QA.",
);

assertIncludes(desktopStyles, "grid-template-columns:repeat(4,minmax(0,1fr))", "Desktop Discover must show four posters per row.");
assertIncludes(desktopStyles, ".post:focus-within .overlay", "Keyboard focus must expose the same details as hover.");
console.log("QA passed: Discover profile uses four-column posters, exact source captions, hover/focus details, first-party images, bounded batches, and save actions.");
