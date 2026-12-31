# Architecture Overview

Event Zeka is a Next.js application backed by Convex. Convex can stay hosted in
Convex Cloud or run as a self-hosted backend in the same Docker Compose project
as the app. The product turns Instagram venue posts into reviewed public event
listings.

## Runtime Components

```text
Browser
  -> Next.js App Router pages and API routes
  -> Convex queries/mutations for persistent data
     (Convex Cloud or self-hosted convex-backend container)
  -> Clerk for auth
  -> Apify for Instagram scraping
  -> OpenAI Responses API for extraction/review
```

## Data Model

The source of truth is `convex/schema.ts`.

- `events`: extracted event records with `pending`, `approved`, or `rejected`
  status.
- `venues`: configured venue names and Instagram handles.
- `users`: Clerk-linked users.
- `userSavedEvents`: saved-event references.
- `scrapedPosts`: normalized raw Instagram post data.
- `ingestionJobs`: resumable job state for admin and cron ingestion.

## Public Surfaces

- `/` product entry point.
- `/events` approved upcoming events.
- `/events/[eventId]` event detail.
- `/calendar` monthly browsing.
- `/map` date-selectable map of approved events and their known venue locations.
  Mobile opens directly to a viewport-filling Belgrade map at zoom 14, with
  a prominent Open now control in the top left and event-title/venue-link
  popups. Phones hide the date controls; tablets retain compact date controls.
  Desktop retains its selected-day event list.
- `/discover` mobile and desktop event feeds. The calendar, Discover and map
  use `lib/events/outing-visibility.ts` before counting, grouping or paging.
  [Open now](open-now-nightlife-2026-10-21.md) defaults to on throughout the
  current outing. Discover resets at local midnight in Europe/Belgrade and
  always applies this filter for the current date only. The calendar and map
  continue the previous night until 07:00. From 23:31 to 01:00 in `Europe/Belgrade`, known closings and
  ends must extend past 01:00. Otherwise the cutoff is now. Eligible listings with
  incomplete hours carry the label `Proveri satnicu`.
- `/venues/directory` public venue directory.
- `/venues` compatibility redirect to `/map?view=calendar`, preserving the
  original query parameters. The marker bypasses older cached permanent
  redirects in the opposite direction; new navigation links use clean `/map` URLs.
- `/api/health` container health check.

Public posters use the source-checked `/api/discover/images/[eventId]` proxy.
The default URL preserves the exact stored/upstream raster. Display requests
accept only widths 192, 384, 768, 1080 and 1600, negotiate WebP or JPEG, and use
native `srcset`/`sizes` in calendar previews, Discover, event and venue pages.
Source/storage identity and transform version key the bounded derivative cache;
client version hints refresh browser URLs without creating arbitrary disk keys.
Every origin request rechecks public eligibility before reading a derivative.
Derivatives retain the original image fetch MIME/8 MB/remote URL guards, validate
JPEG/PNG/WebP magic before native decoding, and cap decoding at 20 million
pixels with two concurrent transforms. Animated/other supported original raster
formats pass through unchanged. Cached stored derivatives expire after one hour;
upstream derivatives expire after five minutes. Ingestion originals, checksums
and source/slide attachments are unchanged.

Calendar overview, Discover and the outing compass return JSON with
`Vary: Accept-Encoding` and `no-store`. The serving HTTP layer compresses
the response for supported clients and sets the matching encoding header.
Check the decoded JSON through the public domain when changing that layer.
Clerk uses the pinned SDK's
headless browser variant with the existing custom forms and providers.

`/api/events/[eventId]/export` creates a 1080 x 1920 public JPEG for the event
detail Share dialog. Both public event and media eligibility are checked before
each cache access. The cache key includes visible facts, event revision and
source checksum. A two-request gate bounds source buffering and rendering;
excess work returns 429 with Retry-After. Disk cache is capped at 96 entries,
32 MB and 24 hours. Responses are `no-store`; no account, external publication
or paid service is required. Unknown/inferred event starts remain unannounced.

An announced end takes precedence. With only an announced start, the public
calendar uses the closing of the opening period containing that start. The
event detail labels that end as a venue-hours assumption. If the start is
unknown, the detail shows "Time not announced" and identifies available venue
hours separately. A venue with no known closing leaves a start-only label.

Event-time display joins proven midnight-clipped venue hours into one overnight
range, such as 23:00-06:00. It omits a preceding night's early carryover only
when that connection and a later opening are confirmed. Stored civil-day hours,
canonical event times, sorting and Open now retain their existing semantics.

The public map opens and resets to Belgrade at zoom 14 on all viewports.
Outlier venues remain selectable without changing the default city framing.
Venue-ID calendar filters resolve their label with one public venue lookup.

## Admin Surfaces

- `/admin` moderation dashboard.
- `/admin/scraper` ingestion controls and job status.
- `/admin/venues` venue management.
- `/api/admin/*` admin API routes protected by Clerk and
  `ADMIN_CLERK_USER_IDS` when Clerk is configured.

## Ingestion Flow

1. Load active venues from Convex.
2. Scrape recent posts with Apify through `lib/scraper/instagram-scraper.ts`.
3. Normalize posts to the `InstagramScrapedPost` contract.
4. Extract structured event data through OpenAI in `lib/ai/extract-event-data.ts`.
5. Normalize venue/date/title/confidence in `lib/pipeline/run-instagram-ingestion.ts`.
6. Insert approved or pending events in Convex.
7. Merge safe approved duplicates through `lib/events/approved-event-automerge.ts`.

`events.firstPublishableAt` records the first observed transition to public eligibility in Unix milliseconds. It survives later holds, repairs and republication. Older public events can have an absent or null value when their first publication time is unknown.

The daily Apify queue stores one shared start time for every eligible profile.
It includes recent pins, covers a day plus any delay since the previous
dispatch and never pays for posts older than 48 hours. Other paid profile
requests retain the 24-hour limit and skip pins. Duplicate links to the same
post are collapsed before enrichment. Basic data is sufficient for complete single-image sources and explicit
carousel manifests. Missing fields or carousel children are enriched only for
fresh posts authored or explicitly coauthored by the requested profile, with exact identity/date checks and complete
ordered slide coverage. Discovery and enrichment share one cost ceiling and
lease deadline; enrichment is authorized by the settled discovery-run charge.
The durable daily worker persists completed sources when a sibling carousel
cannot be completed, and records the skipped source and provider outcome.
When an actor result has a stored run ID, recovery reads that existing result.
Legacy callers retain their complete-source requirement.
Apify's `coauthorProducers[].username` establishes coauthorship. The tracked
account supplies the source context. Detail verification still uses the original
owner. A saved dataset import prefers the original author when requested, then
the first requested coauthor in provider order. Each permalink is processed once.

Venue resolution treats an explicitly classified promoter's own account,
legacy venue name, aliases and location claims as organizer identity. Those
claims cannot supply the physical event venue, including when its old venue
record is hidden. Independently named physical venues still resolve normally.
The locality phrase "Beton Hala" does not by itself identify the club "Beton".
For current structured extraction, a venue logo incorrectly included among
artists can be removed only when the event stays at that venue and an exact
caption row bills another act without billing the venue name as a performer.
Other days' caption rows cannot supply that proof.

The resolver also excludes accounts explicitly classified as promoters across
the complete bounded directory, including paused sources. Their legacy venue
names cannot survive as unresolved physical venue proposals. A shorter place
claim cannot expand into an unrelated branded business inside that place: for
example, "Sava Centar" does not identify "Dolly Bell Sava Centar". Exact names,
reviewed aliases and ordinary club/bar qualifiers remain supported.

Organizer and nonphysical festival/event-series categories normalize to the
promoter role. Reclassification preserves event and source records. Public
calendar, detail, discovery and saved-event projections remove promoter-owned
physical metadata and show "Venue to be announced" when the stored location
is the linked promoter's exact name, alias or handle. A different source venue
label remains visible. Moderation preparation clears stale promoter bindings
and can resolve an independently named physical venue without using the
organizer's account as a location fallback.

Reviewed venue detail imports use a separate catalog-only mutation. Its exact
identity and metadata snapshot includes hours cache fields because background
hours writers can change them without advancing the venue revision. The
transaction compares the reviewed fingerprint, updates only allowed address,
coordinate and hours fields, and records import/source evidence in the venue
audit log. Referenced events, source occurrences and receipts remain unchanged;
public venue projections read the current catalog details by venue ID.

Caption identity evidence is scoped to the selected calendar day when a quote
contains a multi-day schedule. An act billed on Friday cannot verify Saturday
merely because both rows occur in the same caption. Explicit common acts and
separate sessions on the same day remain valid; independently supported poster
lineups remain available.

Artist identity checks retain the source's role headings. Author, director and
choreographer credits do not establish an appearance, and symphonic/tribute
repertoire does not bill the original artists. Separately billed performers
remain valid. Unsupported identities require review rather than silently
rewriting the extracted lineup.

Reviewed poster corrections can preserve existing timing explicitly. This mode
requires the exact current time and an empty replacement time quote, retaining
all time provenance and receipt timing, including unknown starts. It does not
turn an unstated start into a confirmed poster time.
Removing a misread creator or repertoire list requires an explicit service
review with the exact previous artist list and a substantive evidence note.
The ordinary repair path still rejects accidental clearing.

A reviewed physical venue change supersedes an old account fallback only after
the exact canonical venue changes. Its original inference remains in review
metadata and the audit; same-venue lineup corrections retain the fallback guard.
Pending performer corrections use a separate service-only transaction fenced
by the event, source link, receipt, source revision, occurrence and retained
poster checksum. They update the normalized lineup while preserving raw facts,
source materialization inputs, incomplete siblings and pending status. Explicit
review stamps keep automatic approval from undoing a reviewed hold.
Automatic approval also re-resolves the selected occurrence's explicit source
venue before trusting a historical denormalized venue label. A known different
physical venue or an excluded promoter identity requires source review; an
ordinary unresolved claim does not add a new approval requirement.

Reviewed venue renames require every linked event and source occurrence to be
accounted for. An unbound expected, deferred or superseded occurrence can be
acknowledged by its exact stored snapshot and revision; its historical facts,
state and source identity remain unchanged during the rename.

## Moderation And Deduplication

Admins approve, reject, remove, or bulk-moderate events from `/admin`. Approved
duplicate cleanup merges likely duplicates into the strongest primary record and
reassigns saved-event references before deleting duplicate records.

## Deployment Shape

The low-complexity VPS path runs only the Next.js app in Docker and keeps
Convex Cloud managed. The self-hosted Convex path adds `convex-backend` and
`convex-dashboard` services through `docker-compose.self-hosted-convex.yml` on
the same Compose project/network. Clerk, OpenAI, and Apify remain managed in both
paths. See `docs/vps-self-hosting.md`, `docs/self-hosted-convex.md`, and
`docs/operations-runbook.md`.

## Extension Points

- Scraper replacement: must preserve `InstagramScrapedPost[]` before entering
  ingestion. Keep Apify fallback until reliability is proven.
- Convex hosting: can be Convex Cloud or the self-hosted Compose overlay without
  changing the app data API.
- Database replacement: replacing Convex itself with Postgres/SQLite is still a
  large data-layer rewrite. Plan it separately from self-hosting Convex.
- Build/deploy hardening: keep `next build` in the release gate and verify
  Docker image builds with production public env values.

### Events outside Belgrade

Extraction accepts verified tour stops in other cities. Each occurrence must
have its own source evidence for the stop. A promoter's home city and the
locations of nearby schedule rows are insufficient. Public filters, directions
and search metadata use the linked physical venue. Leave an unsupported
location unresolved until the venue has been verified.

The brand and city code form a single dropdown on both public headers.
A city appears once it has at least ten visible events at public physical venues
in the selected calendar month, including earlier days in that month. Changing
the month refreshes the options. Day and search filters do not narrow the count.
The server shares the list for up to two minutes. Smaller cities remain
accessible through all cities and direct links.
Explicit city links take precedence over the saved eventzeka_city preference.
The first visit defaults to Belgrade. Selecting all cities also includes
unresolved places. Exact links to an event or a venue remain accessible.
The city must be part of any cache key for a city-specific response.

## Sharing a saved day

A date's first explicit share or copy creates a shared plan from all public
bookmarks for that civil date. Copying Instagram post links alone leaves the
day private. A subsequent share reuses the same invitation. The opaque edit
token lives in the URL fragment and device storage scoped by account or guest.
Opening a verified invitation activates it for that date on that device. A
different plan for the same date requires an explicit switch. Earlier snapshot
and view-only URLs retain their original permissions.

The library provider routes new bookmarks on active dates to the shared
plan, including likes in Discover. A participant can return to their own
private list from Share. Existing personal saves, account imports, device
retries and other dates stay separate. The browser remembers the invitation
for later access. Another device can join using that same link.

Convex validates the event date and publication state and applies one
versioned edit at a time. Each browser serializes its own writes per plan,
rereads on conflicts and reconciles uncertain replies. Visible pages refresh
membership in the background. Only the displayed schedule requests listing
details. The existing 100-event limit and seven-day expiry still apply.

### Planner votes and walking routes

Each browser keeps a random voter credential per library identity. The POST
handler derives a separate keyed digest for each plan. Only aggregate counts
and the caller's own choice are sent back. This supports guests without a
sign-up step. Clearing site data or using another browser creates a new
guest identity. A plan supports 100 active voters. Existing plans retain
their entries without attributing old saves to an unknown person.

Creating a plan votes for the initial selection. Adding a listing votes for
that listing. A vote for or against replaces the previous choice, and
pressing the selected vote clears it. Removing an event also removes its
votes. The schedule contains every proposal and its ballots. It defaults
to chronological order and can sort by net votes, breaking ties by positive
votes and then schedule order. Both editor and view-only links include only
stops with more positive than negative votes on the route, including in
manual mode and Google Maps exports. A tie keeps the proposal in the
schedule, where a new vote can restore it to the route. Personal days and
static snapshots have no voting and keep every stop.

Manual edits preserve the slots of excluded proposals in the full shared
order. A draft becomes stale when another vote changes the eligible set.
The Route view computes an itinerary on
the device from public event coordinates and time windows. Known event
times take precedence over estimated venue bounds. Missing coordinates
break the map line and do not contribute walking time. A stop allows
roughly 30 minutes. A group shares its route mode and manual order, with new
additions appended. In an automatic route, choosing a first stop fixes only
that event. Every candidate order includes the walk to it, the visit and
its time window before evaluating the remaining stops. Selecting a first
stop replaces manual ordering. Switching back to manual clears the choice.
A shared day keeps the first stop until it leaves the route or a participant
changes the choice. Other participants still see their own starting point.
A private order or first stop stays on the device until the day is shared.
Departure time (automatic, now, or a half-hour slot on the outing clock)
and device location affect only the local preview.

The Route tab posts coordinates to `/api/travel/walking`. A private OSRM
instance on the same Docker network provides directed walking costs and
street geometry from the OpenStreetMap Serbia extract. The client uses the
matrix to choose a sequence and then requests paths for connected sections.
The API does not store GPS in plans, URLs or response caches. A missing
connection leaves a gap and makes arrival times beyond it unknown.
Google Maps links are opened on request. Each includes up to nine
intermediate points and one destination, with shorter sections for mobile
browsers. The end of each section is the origin of the next.
