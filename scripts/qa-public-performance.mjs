import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  MAX_PUBLIC_VENUE_DIRECTORY_PAGE_SIZE,
  PUBLIC_VENUE_DIRECTORY_PAGE_SIZE,
  buildPublicVenueDirectoryPageHref,
  paginatePublicVenueDirectory,
} from "../lib/venues/public-venue-directory-pagination.ts";
import { loadPublicEventDetailData } from "../lib/events/public-event-detail-data.ts";
import { getPublicReviewedSourceUpdate } from "../lib/events/reviewed-source-update.ts";
import { LOCALES } from "../i18n/config.ts";
import "./register-ts-paths.mjs";

const { getLocalizedEventDescription } = await import("../lib/i18n/event-content.ts");

function read(path) {
  return readFileSync(path, "utf8");
}

function assertDoesNotInclude(source, value, message) {
  assert.equal(source.includes(value), false, message);
}

const appPageSource = read("app/page.tsx");
const browsePageSource = read("app/(main)/events-browse-page.tsx");
const publicEventsSource = read("lib/events/public-events.ts");
const convexEventsSource = read("convex/events.ts");
const publicReadsSource = read("convex/eventDomain/publicReads.ts");
const mobileMonthDayStripSource = read("components/calendar/mobile-month-day-strip.tsx");
const venuesPageSource = read("app/(main)/venues/directory/page.tsx");
const venuePaginationSource = read("lib/venues/public-venue-directory-pagination.ts");
const eventDetailSource = read("app/(main)/events/[eventId]/page.tsx");
const savedPanelSource = read("components/saved/saved-library-panel.tsx");
const middlewareSource = read("middleware.ts");
const nextConfigSource = read("next.config.mjs");
const packageJson = JSON.parse(read("package.json"));
const releaseCheckSource = read("scripts/release-check.mjs");
assert.match(nextConfigSource, /preloadEntriesOnStart:\s*false/, "Unused admin/API routes must not be eagerly initialized alongside the first public request.");

for (const [label, source] of [
  ["root page", appPageSource],
  ["events browse page", browsePageSource],
]) {
  assert.match(
    source,
    /export const dynamic\s*=\s*"force-dynamic";/,
    `${label} should not use persisted route caching for Convex-backed event counts.`,
  );
  assert.match(
    source,
    /export const fetchCache\s*=\s*"force-no-store";/,
    `${label} should avoid serving stale cached event-count pages.`,
  );
  assertDoesNotInclude(source, "export const revalidate", `${label} should not use ISR caching.`);
}

assert.match(
  eventDetailSource,
  /export const revalidate\s*=\s*60;/,
  "Approved public event details should use short ISR caching instead of repeating Convex work.",
);
assertDoesNotInclude(
  eventDetailSource,
  'export const dynamic = "force-dynamic"',
  "Event details should not force a fresh server render on every request.",
);
assertDoesNotInclude(
  eventDetailSource,
  'export const fetchCache = "force-no-store"',
  "Event details should not opt out of the short public cache.",
);
assert.match(
  eventDetailSource,
  /const event = await loadEvent\(eventId\);[\s\S]*if \(!event\) \{[\s\S]*notFound\(\);/,
  "Only an authoritative missing approved event should render the not-found route.",
);
assertDoesNotInclude(
  eventDetailSource,
  "Failed to load event details.",
  "Event details must not convert backend failures into cacheable successful error pages.",
);

let loadVenuesCalled = false;
assert.deepEqual(
  await loadPublicEventDetailData({
    loadEvent: async () => null,
    loadVenues: async () => {
      loadVenuesCalled = true;
      return [];
    },
  }),
  { event: null, venues: [] },
  "An authoritative null event should remain distinguishable from a backend failure.",
);
assert.equal(loadVenuesCalled, false, "A missing event must not trigger a venue query.");
const eventQueryFailure = new Error("transient event query failure");
await assert.rejects(
  loadPublicEventDetailData({
    loadEvent: async () => {
      throw eventQueryFailure;
    },
    loadVenues: async () => [],
  }),
  (error) => error === eventQueryFailure,
  "Event query failures must propagate so ISR can retain stale good content.",
);
const venueQueryFailure = new Error("transient venue query failure");
await assert.rejects(
  loadPublicEventDetailData({
    loadEvent: async () => ({ id: "event-1" }),
    loadVenues: async () => {
      throw venueQueryFailure;
    },
  }),
  (error) => error === venueQueryFailure,
  "Venue query failures must propagate instead of being cached as not-found pages.",
);

assert.match(
  eventDetailSource,
  /sourceCaption\?: string;/,
  "Event detail type should keep the scraped Instagram caption available for the What to know section.",
);
assert.match(
  eventDetailSource,
  /const preferredText = event\.sourceCaption\?\.trim\(\) \|\| event\.description\?\.trim\(\) \|\| "";/,
  "Event detail What to know text should prefer the exact scraped Instagram caption over generated descriptions.",
);
assert.match(
  eventDetailSource,
  /const localizedDescription = getLocalizedEventDescription\(\{ \.\.\.event, description: preferredText \}, locale\);\s*const whatToKnowText = localizedDescription\.text;/,
  "Locale projection must operate on an event copy after source selection, leaving canonical description and classification inputs intact.",
);
const preferredExpression = eventDetailSource.match(/const preferredText = ([^;]+);/)[1];
const selectPreferredText = new Function("event", `return ${preferredExpression};`);
const eventIdentity = { title: "Source-bound event", venue: "Original venue", artists: Object.freeze(["Original Artist"]), eventType: "club" };
for (const locale of LOCALES) {
  for (const [sourceCaption, description, expected] of [
    ["  Exact original Instagram caption.  ", "Generated event summary.", "Exact original Instagram caption."],
    [" \n ", "  Original detailed event description.  ", "Original detailed event description."],
  ]) {
    const source = Object.freeze({ ...eventIdentity, sourceCaption, description });
    const snapshot = JSON.stringify(source);
    const preferred = selectPreferredText(source);
    assert.equal(preferred, expected, "The actual page selection must preserve caption precedence, trim only whitespace, and fall back to description.");
    assert.deepEqual(getLocalizedEventDescription({ ...source, description: preferred }, locale), { text: expected, original: true }, "Unique original source prose must remain exact in every language.");
    assert.equal(JSON.stringify(source), snapshot, "Display projection must not mutate source data.");
  }
  const generated = Object.freeze({ ...eventIdentity, description: "Event with Original Artist at Original venue." });
  const snapshot = JSON.stringify(generated);
  const projected = getLocalizedEventDescription({ ...generated, description: selectPreferredText(generated) }, locale);
  assert.equal(projected.original, false, "Recognized generated identity summaries may receive display-only translations.");
  for (const identity of [generated.venue, ...generated.artists]) assert.ok(projected.text.includes(identity));
  assert.equal(JSON.stringify(generated), snapshot, "A translated summary must not alter canonical ingestion or search data.");
}

const originalInstagramPostUrl = "https://www.instagram.com/p/Ddi7AbOtCTO/";
const directInstagramPostUrl = "https://www.instagram.com/p/Ddo4DGsNlYf/";
const reviewedEvent = {
  _id: "approved-event",
  instagramPostUrl: originalInstagramPostUrl,
  reviewedSourceUpdate: {
    text: "  Verified lineup\nfrom the venue.  ",
    sourceUrl: directInstagramPostUrl,
    sourceEventId: "direct-source-event",
  },
};
assert.deepEqual(getPublicReviewedSourceUpdate(reviewedEvent), {
  text: "Verified lineup from the venue.",
  sourceUrl: directInstagramPostUrl,
});
for (const invalidUpdate of [
  { sourceUrl: "javascript:alert(1)" },
  { sourceUrl: "https://instagram.com.evil.test/p/Ddo4DGsNlYf/" },
  { sourceUrl: originalInstagramPostUrl },
  { sourceEventId: reviewedEvent._id },
  { text: " ".repeat(20) },
]) {
  assert.equal(
    getPublicReviewedSourceUpdate({
      ...reviewedEvent,
      reviewedSourceUpdate: { ...reviewedEvent.reviewedSourceUpdate, ...invalidUpdate },
    }),
    null,
    "A reviewed update must have distinct, concise content and a separate Instagram source.",
  );
}

assertDoesNotInclude(
  publicEventsSource,
  "unstable_noStore",
  "Public event loaders should not disable Next route caching with unstable_noStore.",
);
assertDoesNotInclude(
  publicEventsSource,
  "noStore()",
  "Public event loaders should not call noStore().",
);

assert.equal(PUBLIC_VENUE_DIRECTORY_PAGE_SIZE, 12);
assert.equal(MAX_PUBLIC_VENUE_DIRECTORY_PAGE_SIZE, 50);
const venueFixture = Array.from({ length: 83 }, (_, index) => `venue-${index + 1}`);
const pagedVenueIds = [];
for (
  let page = 1;
  page <= Math.ceil(venueFixture.length / PUBLIC_VENUE_DIRECTORY_PAGE_SIZE);
  page += 1
) {
  const result = paginatePublicVenueDirectory(venueFixture, page);
  assert.ok(
    result.pageItems.length <= PUBLIC_VENUE_DIRECTORY_PAGE_SIZE,
    "A venue page must remain bounded.",
  );
  pagedVenueIds.push(...result.pageItems);
}
assert.deepEqual(
  pagedVenueIds,
  venueFixture,
  "Venue pages must preserve deterministic order without missing or duplicate IDs.",
);
assert.equal(
  paginatePublicVenueDirectory(venueFixture, 1, 100).pageItems.length,
  50,
  "Caller-provided venue page sizes must be hard-capped at 50.",
);
for (const page of ["2", "4"]) {
  const href = buildPublicVenueDirectoryPageHref({
    category: "nightlife",
    page,
    q: "jazz bar",
    upcoming: "1",
  });
  const query = new URLSearchParams(href);
  assert.deepEqual(
    Object.fromEntries(query),
    { category: "nightlife", page, q: "jazz bar", upcoming: "1" },
    "Previous and next venue links must preserve every active directory filter.",
  );
}
assert.equal(
  buildPublicVenueDirectoryPageHref({
    category: "nightlife",
    page: undefined,
    q: "jazz bar",
    upcoming: "1",
  }),
  "?category=nightlife&q=jazz+bar&upcoming=1",
  "The first venue page should omit page=1 without dropping filters.",
);
assert.match(
  venuesPageSource,
  /visibleVenues\.map\(\(venue\)/,
  "The venue page should serialize only the current bounded page of cards.",
);
assertDoesNotInclude(
  venuesPageSource,
  "filteredVenues.map((venue)",
  "The venue page must not serialize every matching venue into the initial response.",
);
assert.ok(
  (venuesPageSource.match(/prefetch=\{false\}/g) ?? []).length >= 4,
  "Venue cards and pagination should avoid eager background RSC prefetches.",
);
assert.match(
  venuePaginationSource,
  /PUBLIC_VENUE_DIRECTORY_PAGE_SIZE = 12/,
  "The default public venue response should stay comfortably below the 50-card ceiling.",
);

for (const field of ["fromDate?: string", "beforeDate?: string", "daysAhead?: number"]) {
  assert.ok(
    publicEventsSource.includes(field),
    `loadUpcomingApprovedEvents options should expose ${field} for bounded month loads.`,
  );
}

assert.match(
  publicEventsSource,
  /events:listPublicEventsWindow/,
  "Public event loader should keep the full bounded Convex public window query for detail/feed use.",
);
assert.match(
  publicEventsSource,
  /events:listPublicCalendarEventsWindow/,
  "Calendar browse page should use the compact Convex public calendar window query.",
);
assert.match(
  publicEventsSource,
  /venues:listPublicVenueFieldsByIds/,
  "Public event loader should fetch only public venue fields for venue IDs on the current page.",
);
assert.match(
  convexEventsSource,
  /export const listPublicEventsWindow = query/,
  "Convex should expose a bounded full public events window query.",
);
assert.match(
  convexEventsSource,
  /export const listPublicCalendarEventsWindowPaginated = query/,
  "Convex should expose a compact public calendar window query for fast browse loads.",
);
assert.match(
  convexEventsSource,
  /beforeDate:\s*v\.string\(\)/,
  "Convex public event windows should require an explicit upper date bound.",
);
assert.match(
  publicReadsSource,
  /async function loadApprovedWindowRawPage[\s\S]*?\.withIndex\("by_status_date"[\s\S]*?\.eq\("status", "approved"\)\.gte\("date", options\.fromDate\)[\s\S]*?options\.beforeDate[\s\S]*?approved\.lt\("date", options\.beforeDate\)[\s\S]*?\.paginate\(pagination\)/,
  "Convex public event windows should apply both lower and upper date bounds through the status/date index.",
);
assert.match(
  publicReadsSource,
  /export async function listPublicEventsWindowHandler[\s\S]*?return paginatePublicationRows\(\{[\s\S]*?loadApprovedWindowRawPage\(ctx, readMode, \{[\s\S]*?beforeDate: args\.beforeDate,[\s\S]*?projectVisible:/,
  "The full public window should project one bounded indexed raw page without unbounded collection.",
);
assert.match(
  publicReadsSource,
  /async function paginatePublicCalendarWindow[\s\S]*?return paginatePublicationRows\(\{[\s\S]*?readMode === "materialized"[\s\S]*?MATERIALIZED_PUBLIC_CALENDAR_PAGE_SIZE[\s\S]*?PUBLIC_EVENT_PAGE_SIZE,[\s\S]*?loadApprovedWindowRawPage\(ctx, readMode, \{[\s\S]*?beforeDate: args\.beforeDate,[\s\S]*?projectVisible:/,
  "The compact calendar window should use the same single-read pagination adapter with bounded mode-specific pages.",
);

assert.match(
  publicEventsSource,
  /const cacheKey = `upcoming:\$\{convex\.url\}:\$\{fromDate\}:\$\{beforeDate \?\? ""\}`;/,
  "Public event cache should include both date boundaries.",
);
assert.match(
  publicEventsSource,
  /const PUBLIC_EVENTS_CACHE_MAX_ENTRIES = 48;/,
  "Public event cache should have a bounded maximum size for VPS memory safety.",
);
assert.match(
  publicEventsSource,
  /prunePublicEventReadCache\(publicEventsCache, PUBLIC_EVENTS_CACHE_MAX_ENTRIES, now\)/,
  "Public event cache must pass its fixed limit to the tested priority-aware eviction helper.",
);
assert.match(
  publicEventsSource,
  /function cachePendingPublicEventsLoad\([\s\S]*expiresAt: Number\.POSITIVE_INFINITY,[\s\S]*current\.expiresAt = Date\.now\(\) \+ PUBLIC_EVENTS_CACHE_TTL_MS;/,
  "Slow public loads should stay coalesced while pending and start their TTL only after settling.",
);
assert.doesNotMatch(
  publicEventsSource,
  /expiresAt: now \+ PUBLIC_EVENTS_CACHE_TTL_MS/,
  "A cold public load must not expire from the cache before the load itself completes.",
);
assert.equal(
  (publicEventsSource.match(/cachePendingPublicEventsLoad\(cacheKey, promise, now(?:, isPriorityCalendarWindow\(fromDate, beforeDate, now\))?\);/g) ?? [])
    .length,
  2,
  "Both full-window and compact-calendar loaders should use settlement-based cache expiry.",
);
assertDoesNotInclude(
  publicEventsSource,
  "loadUpcomingApprovedEventsPage",
  "Public event loaders should not keep the unused load-all-then-slice page helper.",
);
assert.match(
  publicReadsSource,
  /const eventsByDate = new Map<string, Doc<"events">\[\]>\(\);/,
  "Duplicate cleanup should bucket internal events by date before public projection.",
);
assert.match(
  publicReadsSource,
  /buildApprovedEventAutoCleanupGroups\([\s\S]*cohort\.map\(toApprovedEventDuplicateRecord\)/,
  "Duplicate cleanup must use private classification inputs before public projection.",
);
assert.match(
  publicReadsSource,
  /const PUBLIC_DUPLICATE_DATE_COHORT_LIMIT = 25;/,
  "Duplicate cleanup should cap pairwise matching for high-volume public days.",
);
assert.match(
  publicReadsSource,
  /\.take\(PUBLIC_DUPLICATE_DATE_COHORT_LIMIT \+ 1\)/,
  "Boundary-date duplicate cohorts must be bounded at the indexed database read.",
);
assert.doesNotMatch(
  publicEventsSource,
  /hideExactSourceDuplicates|normalizedFieldsJson:\s*null|buildApprovedEventAutoCleanupGroups/,
  "Projected rows must not collapse distinct split occurrences or classify without private inputs.",
);

const outingSource = read("lib/events/outing-visibility.ts");
assert.match(
  browsePageSource,
  /getOutingView\(now, selectedDayKey, open\)[\s\S]*loadPublicCalendarEventsWindow\(\{\s*\.\.\.eventWindow,\s*includeEventTaxonomy: true\s*\}\)/,
  "Calendar reads only the shared outing window and discovery metadata.",
);
assert.match(outingSource, /fromDate: selectedDate,\s*beforeDate: addDaysToDateKey\(selectedDate, overnight \? 2 : 1\)/,
  "Only the late outing extends the ordinary date read past midnight.");
assert.match(outingSource, /const overnight = selectedDate === todayDate && schedule.active/,
  "Open now only reads two dates during the current overnight outing.");
assert.match(
  read("app/api/calendar/overview/route.ts"),
  /loadPublicCalendarOverviewWindow\(\{ fromDate, beforeDate, q, venue \}\)/,
  "The selected month retains compact counters and venue choices without other days' event details.",
);
assertDoesNotInclude(
  browsePageSource,
  "const fromDate = monthStartKey < yesterdayKey ? yesterdayKey : monthStartKey;",
  "Calendar page should not clamp the selected month query to yesterday.",
);
assertDoesNotInclude(
  browsePageSource,
  "MonthEventsTable",
  "Calendar page should not serialize a whole-month event table into the client payload.",
);
assertDoesNotInclude(
  browsePageSource,
  "list?: string",
  "Calendar page should not keep a list=1 whole-month table query option.",
);
assertDoesNotInclude(
  browsePageSource,
  'list: "1"',
  "Calendar page should not link to a list=1 whole-month table mode.",
);
assertDoesNotInclude(
  browsePageSource,
  "Open the complete table",
  "Selected-day overflow should not offer the memory-heavy whole-month table.",
);
assertDoesNotInclude(
  browsePageSource,
  "DEFAULT_SELECTED_DAY_AGENDA_LIMIT",
  "Selected-day agenda should not hide matching events behind a preview cap.",
);
assertDoesNotInclude(
  browsePageSource,
  "previewEvents",
  "Month grid should avoid serializing per-day event preview cards on the initial page.",
);
assertDoesNotInclude(
  browsePageSource,
  "const filteredEvents =",
  "Calendar page should not copy the whole selected month into a filtered event array.",
);
assertDoesNotInclude(
  browsePageSource,
  "const monthEvents =",
  "Calendar page should not keep a whole-month event list in memory.",
);
assertDoesNotInclude(
  browsePageSource,
  "const monthEventSummaries =",
  "Calendar page should not materialize summaries for every event in the selected month.",
);
assert.match(
  browsePageSource,
  /selectedDayAgendaEvents\.push\(summary\);/,
  "Selected-day agenda should render every matching event for the selected day.",
);
assertDoesNotInclude(
  browsePageSource,
  'Open {pluralize(dayEventCount, "event")}',
  "The full bottom month calendar grid should be removed now that the horizontal date selector handles day navigation.",
);
assert.ok(
  [browsePageSource, read("components/calendar/calendar-agenda.tsx"), read("components/calendar/mobile-week-calendar.tsx")].every(source => /prefetch=\{false\}/.test(source)),
  "High-density calendar links should disable App Router prefetch to avoid background RSC work during taps.",
);
assert.match(
  mobileMonthDayStripSource,
  /<Link prefetch=\{false\}/,
  "Mobile month day strip should disable prefetch for its many date links.",
);
assertDoesNotInclude(
  browsePageSource,
  "Showing {agendaEvents.length} of {selectedDayEventCount}",
  "Selected-day agenda should not show a partial-results message.",
);

assertDoesNotInclude(
  browsePageSource,
  'href="/events"',
  "Browse page should not link to the redirect-only /events route.",
);
assertDoesNotInclude(
  eventDetailSource,
  'href="/events"',
  "Event detail page should not link to the redirect-only /events route.",
);
assertDoesNotInclude(
  savedPanelSource,
  'href="/events"',
  "Saved empty states should not link to the redirect-only /events route.",
);
assertDoesNotInclude(
  eventDetailSource,
  "`/calendar?${query.toString()}`",
  "Event detail calendar shortcut should link directly to the canonical root calendar route.",
);
assert.match(
  middlewareSource,
  /if \(isAdminRoute\(req\)\) \{\s*await auth\.protect\(\);\s*\}\s*return localizedPageResponse\(req\);/,
  "Public locale headers must not require protected authentication; only admin routes invoke Clerk protection.",
);
assert.match(
  middlewareSource,
  /if \(!hasClerkConfig\) \{[\s\S]*?return localizedPageResponse\(req\);/,
  "Unconfigured public browsing must apply URL locale headers without dispatching Clerk middleware.",
);
assert.match(
  middlewareSource,
  /"\/\(\(\?!api\|_next\|fonts\|images\|\.\*\\\\\.\.\*\)\.\*\)"/,
  "The general locale matcher must exclude operational API, framework and asset requests.",
);
assert.match(
  nextConfigSource,
  /const CANONICAL_APP_ORIGIN = "https:\/\/eventzeka\.com";/,
  "Next config should define the canonical public app origin.",
);
assert.match(
  nextConfigSource,
  /const WWW_APP_HOST = "www\.eventzeka\.com";/,
  "Next config should define the www alias host.",
);
assert.match(
  nextConfigSource,
  /const LEGACY_APP_HOST = "events\.ineedtofeedmyrabbit\.com";/,
  "Next config should define the retained legacy app host.",
);
assert.match(
  nextConfigSource,
  /has:\s*\[\{ type: "host", value: WWW_APP_HOST \}\]/,
  "The www hostname should redirect before Clerk-backed application routes.",
);
{
  const previous = process.env.VERCEL;
  try {
    process.env.VERCEL = "1";
    const { default: hosted } = await import("../next.config.mjs");
    const redirects = await hosted.redirects();
    assert.ok(!redirects.some(rule => rule.source === "/:path*" &&
      (!rule.has || rule.has.some(condition => condition.value === "ig-event.vercel.app"))),
      "The public Vercel frontend must serve its own pages and API.");
    for (const source of ["/sign-in", "/de/sign-up", "/sign-in/:path+", "/admin", "/admin/:path+",
      "/api/social/stories/days/:date", "/api/social/reels/days/:date"]) {
      assert.ok(redirects.some(rule => rule.source === source && !rule.has && !rule.permanent &&
        rule.destination === "https://eventzeka.com" + source), source);
    }
    assert.ok((await hosted.headers()).some(rule => rule.source === "/:path*" &&
      rule.headers.some(header => header.key === "X-Robots-Tag" && header.value.includes("noindex"))));
    assert.deepEqual(JSON.parse(read("vercel.json")).crons, [], "Run scheduled ingestion only on the worker.");
  } finally {
    if (previous === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = previous;
  }
}
assert.match(
  nextConfigSource,
  /source: "\/sign-in\/:path\*",[\s\S]*?has: \[\{ type: "host", value: LEGACY_APP_HOST \}\],[\s\S]*?destination: `\$\{CANONICAL_APP_ORIGIN\}\/sign-in\/:path\*`/,
  "Legacy sign-in requests should redirect to the canonical Clerk origin.",
);
assert.match(
  nextConfigSource,
  /source: "\/sign-up\/:path\*",[\s\S]*?has: \[\{ type: "host", value: LEGACY_APP_HOST \}\],[\s\S]*?destination: `\$\{CANONICAL_APP_ORIGIN\}\/sign-up\/:path\*`/,
  "Legacy sign-up requests should redirect to the canonical Clerk origin.",
);

assert.ok(
  packageJson.scripts["qa:public-performance"]?.includes("qa-public-performance.mjs"),
  "package.json should expose qa:public-performance.",
);
assert.match(
  releaseCheckSource,
  /qa:public-performance/,
  "Release gate should include qa:public-performance.",
);

console.log("QA passed: public pages use bounded data loads, dynamic rendering, and avoid redirect hops.");
