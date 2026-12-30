# Venue Working Hours Runbook

Public event loaders attach the matched venue's weekly hours. When the event has
no explicit time, detail, calendar and map views display that date's venue
windows in regular weight, without a separate opening-hours label. A start-only
event displays the matching venue closing as its assumed end.
`resolveEventTimePresentation` supplies this display context;
`resolveEventTimeDisplay` keeps canonical event-time evidence intact. Venue
opening hours never become stored event start/end times, structured data,
sorting keys, or day/night classification. This runbook covers populating and
refreshing `venues.hoursJson`.

## Prerequisites

- `NEXT_PUBLIC_CONVEX_URL`
- `CRON_SECRET` for script and cron access to Convex venue mutations
- `GOOGLE_MAPS_API_KEY` only for Google place ID resolution and Google fallback

Manual, Google and OpenStreetMap schedules remain usable for display, Open now
and Compass until replaced or the venue closes. An unknown weekday remains
unknown. Existing review receipts retain the fetch time and original deadline
for validating new imports. The deadline does not change the availability of
accepted schedules.

## OSM-First Backfill

1. Measure current coverage:
   `npm run qa:venue-hours`
2. Backfill all OSM-findable venues:
   `npm run repair:venue-hours -- --overpass --apply`
3. Re-run `npm run qa:venue-hours`.

Use `--limit N` for batches and `--delay-ms N` to throttle provider calls.
Dry run is the default unless `--apply` is present. An explicit `--force`
can recheck provider data during a one-off run. It skips manual hours and
reviewed closures.

Before using Google, close venue-name gaps through
`data/venue-name-overrides.csv` and, when needed, run
`npm run repair:event-venue-names`. Events that do not resolve to a venue record
cannot use venue hours.

## Google Fallback

Resolve Google place IDs once, then refresh hours with Google enabled.

```bash
npm run resolve:venue-place-ids
npm run resolve:venue-place-ids -- --apply
GOOGLE_MAPS_API_KEY=... npm run repair:venue-hours -- --google --apply
```

`resolve:venue-place-ids` uses Text Search (New) with an IDs-only field mask and
stores only `{ googlePlaceId }` through the existing `patchVenueHours` mutation.
By default it selects active venues without usable OSM/manual hours. Use `--all`
for every active venue and `--force` to re-resolve existing IDs.

`repair:venue-hours -- --google` remains OSM-first. Google is queried only when
OSM returns no usable hours, a stored `googlePlaceId` exists, and
`GOOGLE_MAPS_API_KEY` is set. Without `--google`, script behavior remains
OSM-only.

## Refresh policy

Leave both the Vercel schedule and VPS timer disabled. The legacy authenticated
`GET /api/cron/refresh-venue-hours` route and the VPS batch selector skip saved
Google, OpenStreetMap and manual schedules and recorded closures. The legacy
route defaults to OSM-only and checks the stored schedule before writing.
Use reviewed edits to replace stored hours.

### One-off VPS checks

Run `docker exec eventzeka-web node --experimental-strip-types scripts/run-verified-venue-hours.mjs`
to see today's eligible count without contacting a provider or writing.
Keep `ig-event-venue-hours.timer` disabled.

The paid runner uses the web container's existing Apify credentials. It sends
public place IDs or a public name and address to the Google Maps actor.
Each day selects one of six stable groups, up to 100 listings in one run
with a USD 0.65 charge ceiling. It skips paused venues, closure evidence,
ambiguous branches, partial results and conflicting hours. A complete listing
may confirm an existing schedule only if every weekly minute agrees.
Manual schedules retain their provenance and original windows. A new
schedule requires a matching street number, name and coordinates.
The seven-day import window starts at provider completion. Check the audit entry
and use the existing reviewed rollback procedure if a branch changes.

One exclusive daily file in `/var/lib/ig-event-venue-hours` records the
accepted run, successful audit references and final counters. If it is
incomplete, inspect the provider receipt and venue audit log before recovery.
The runner refuses a second start that day. Never print private receipts
or environment values in public logs.

## UI

The event detail page renders `VenueWeeklyHours` below the main event panel.
The component renders nothing when no usable weekly hours exist and shows source
attribution for Google, OpenStreetMap, or manual hours. Reviewed source links in
`raw.sourceUrls` or `raw.evidenceUrls` appear as clickable hours sources.

The main detail time tile, calendar rows and map use all opening windows for the
event's weekday when no event time is announced, including overnight closing
times. An announced start is preserved. When only a start is available, the
display assumes the event runs until the end of the venue's matching continuous
opening window. Touching midnight periods are joined; closing gaps remain
separate. An announced end always wins. This presentation assumption does not
change stored event times, provenance, sorting or structured data. Missing
weekdays remain unknown
(`Not available` in the weekly table), while only explicit closed days say
`Closed`. Partial source schedules must omit unknown weekdays rather than mark
them closed.

The calendar, Discover and map share one [Open now control](open-now-nightlife-2026-10-21.md).
It is on by default throughout the current outing. From 23:31 to 01:00 in
`Europe/Belgrade`, each known venue closing and event end must fall strictly
after 01:00. At other times the filter checks against the current time.
A venue open from 10:00 to 01:30
qualifies until 01:30 unless the event ends earlier.

For confirmed hours, the current opening window must cover the full interval
from now through the cutoff. Adjacent windows join across midnight. A gap,
an explicitly closed day or a verified closure excludes the venue while closed.
Venues that open only for events appear at the announced start if one exists.

Missing or invalid hours, omitted weekdays, conflicting schedule metadata
and closures awaiting review leave availability uncertain. Eligible listings
with these gaps, no event time, only a start or only an end stay visible as
`possible` with the label `Proveri satnicu`. A known end still applies. Each
outing expires at 07:00, including listings at venues open around the clock.

## Verification

Run the focused checks before a Google rollout:

```bash
npm run qa:google-hours
npm run qa:venue-hours
npm run qa:venue-open-now
```

Run the full handoff gate before shipping:

```bash
npm run qa:release
git diff --check
```

Do an initial Google dry run with a small limit and inspect the JSON summary:

```bash
npm run resolve:venue-place-ids -- --limit 20
GOOGLE_MAPS_API_KEY=... npm run repair:venue-hours -- --google --limit 20
```
