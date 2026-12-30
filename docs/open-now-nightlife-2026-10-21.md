# Open now and nightlife dates

The calendar, Discover and map share one `Otvoreno sada` button. It is on
by default day and night for the current outing in `Europe/Belgrade`. The label
stays the same at every hour. Selecting another date shows its full schedule.
The toolbar carries
an explicit choice of `open=now` or `open=all` between these views. Turning
the filter off restores the full selection, including early-morning starts.

## Which listings appear

- From 23:31 until 01:00, each known venue closing and event end must fall
  strictly after 01:00. Even a venue that opened at 10:00 qualifies if it
  stays open past 01:00. Closing at 01:00 excludes it. Closing at 01:01
  keeps it eligible until 01:01.
- From 01:00 until 23:31,
  listings disappear at the first known event end or venue closing.
- A confirmed venue schedule must show continuous opening from now through
  the cutoff. Adjacent periods join across midnight. Gaps and verified closures
  exclude the venue. A venue may qualify again when it reopens.
- An open venue can list a later show. If the show starts at or after the
  venue's current closing time, the listing carries `Proveri satnicu`.
  For venues that open only for events, the filter waits for the announced
  start when available.
- Missing venue hours or event times leave eligible listings visible with
  `Proveri satnicu` (check the hours). This includes start-only and end-only
  events, omitted weekdays, invalid schedules and closures awaiting review.
  A known end still applies.

## Event-night estimates

These venue-ID rules apply only to a listed event with event-only or missing
hours. Vinyl defaults to 22:00–04:00. Kvaka 22 defaults to an end of 01:00.
Jewish Cultural Center defaults to midnight Monday through Thursday and 01:00
Friday through Sunday, using the date the outing began in Belgrade.
[Merak on December 29](https://provedi.se/sr/activities/bg/vinyl-33-1-3-29-decembar-merak-u5wgsgbzg69yax6sn9ftjr)
uses the local 22:00–03:00 range in the announcement for that occurrence only.
[Other Vinyl nights](https://provedi.se/en/activities/bg/vinyl-33-1-3-cetvrtak-17-decembar-humanitarna-zurka-za-baric-65a8rs2jjvqysuyrgzg334)
and [Kvaka programmes](https://linkup.am/events/haus-parti-kvaka-22--4f670647-1cd8-4b51-bdd4-a7985a1d8178)
have different hours. The [Winter Sessions announcement](https://jobeograd.org/najave/hannukah-sessions-2026)
only supplies a start time. The estimates are browsing rules, never confirmed
opening hours. An announced start or end takes precedence on its own side.
A confirmed exact quote containing a single time range can complete a matching
start-only record. A later start cannot be cut short by an earlier estimate.

## Late cultural programmes

With no announced end or verified open shift, a reviewed running time for
the specific production and host can supply a display cutoff. Visitor hours
can also limit ordinary programmes, except a start less than an hour before
closing or later. See `lib/events/reviewed-cultural-programmes.ts` for sources
and weekday coverage. Ticket office schedules do not establish a show end.

From 23:31 until the outing changes, the filter allows up to four hours
after the start of an ordinary performance, screening or exhibition if
no better end is available. During this window it hides such listings with
no start. Explicit late programmes, music and parties are exempt. These
limits do not change the listing, saved events or the unfiltered schedule.

## Where next → Just a drink

The list uses the selected city's physical venue directory. Measure distance
as the crow flies from the current GPS position or selected starting area.
Show one row per open destination, excluding the confirmed origin and its
aliases. Include venues open at the search instant even if they close before
arrival. A street route updates the arrival warning without reordering the list.
There is no taste, venue-type, travel-time or minimum-stay filter in this mode.

An open shift stands on its own even if a show has ended. For event-only
venues, require a current interval with both bounds. Label reviewed fallback
intervals as estimates. These intervals are independent of the programme
shortlist used for music matching. Refresh on the minute and on tab return.

## Dates and refresh

Tuesday's outing includes Wednesday starts before 07:00. An event listed
on Tuesday with only "until 03:00" ends on Wednesday morning. Events with
no time keep their listed date. At 07:00 the new outing begins, even at
venues open around the clock. Stored event dates and times stay unchanged.

The shared selector in `lib/events/outing-visibility.ts` filters events before
counting, grouping or pagination. The visible control refreshes at the next
change in eligibility or outing boundary and catches up when the tab returns.

## Verification

Run `npm run qa:venue-open-now`, `npm run qa:calendar-navigation-performance`,
`npm run qa:event-map` and `npm run qa:discover-feed` for focused checks.
Run `npm run qa:release` and `git diff --check` before shipping. For browser
checks, record the deployed build and compare dates, eligible IDs, uncertainty
labels, counts and toggle behavior against a read-only snapshot from the same
time. Include map pins and popups.

## Historical production observations from 2026-10-21

During the 01:00 hour on Wednesday, home incorrectly selected Wednesday
and showed zero events. The map selected Tuesday and also showed zero events.
The same public data contained 84 candidates, with 37 on Tuesday and 47 on
Wednesday. A read-only diagnostic at 01:11 found 10 possible Tuesday events,
zero confirmed active events, eight mapped events and two unmapped events.
These counts describe that snapshot under the earlier uncertainty policy.
The venue-hours-only policy introduced on 2026-10-29 has since been replaced.

## Production retention policy

Maintain one active web release and one stopped rollback release. Required
backend, proxy, scheduler and social-generation services are parts of the same
production system, not disposable duplicate web copies. Remove temporary build
and preview containers after verification. Preserve mounted shared dependencies,
current data/configuration and one verified backup before removing old releases.
Never use a host-wide Docker/volume prune for project cleanup.

Application source and reviewed operational documentation belong in GitHub.
Credentials, live databases, private exports, runtime environment and browser
session data remain outside Git in restricted server storage.
