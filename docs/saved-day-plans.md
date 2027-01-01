# Saved day plans

Saved keeps bookmarks and followed places in their existing account or guest
library. The active city and selected event date set the scope. Unknown start
times sort last. Sharing includes the events for that day. Opening the share sheet
never creates a group or changes bookmarks. Copying Instagram posts yields
distinct canonical post URLs in schedule order.

## Opening the planner

The schedule uses the current account's library provider, which also serves
the rest of the app. Returning within one minute reuses that read. An older
library stays visible during refresh. An automatic import keeps unconfirmed
device bookmarks for the same owner and retries on reconnect. Only a direct
save or removal failure needs feedback from the bookmark control.

Followed places load their next public announcements when a batch approaches
the viewport in Places. The authenticated POST /api/user/favorite-venues/upcoming
accepts up to four unique IDs per request. The schedule makes no such requests.

The walking matrix determines the order and enables Start before the map line
finishes drawing. A tab can reuse up to four recent venue matrices and four
paths for two minutes. Requests involving a GPS fix bypass that cache.
During an outing the next stop and directions appear first. Expand Stops to
undo a visit, mark another stop or review the entire checklist.

## Sharing

The public route is /plan. Owners and editors start with editing selected.
A new group is created only on an explicit copy or share action. Choosing
view-only instead shares a static snapshot of a private day or a read-only
link to a live group. A viewer can only forward their read-only link.

A snapshot fragment contains a calendar date and
public event IDs. Recipients see only current, public listings for that date.
A snapshot has fixed membership. It cannot grant access to a private library.
A group link instead contains a random edit token or a derived view token.
Treat invitations as sensitive. Keep fragments out of logs, analytics, links
to third parties and server-rendered data. Anyone holding an invitation may
change that group. Guests can use either kind of link.

Group operations go through same-origin POST /api/shared-plans. The server
uses the existing service authentication boundary to access Convex. Stored
plans contain token hashes, date, event IDs, revision, expiry and a rate-limit
digest. The creator receives both capabilities once. Subsequent reads return
only the view token and the permission for the submitted capability. The
editor checks the latest version on each change. A stale version produces
409 and a refresh. Membership is limited to 100 and access expires at the
Belgrade outing rollover seven dates later. New plans clean up expired rows
in bounded batches. A device remembers up to 20 group links per library.
Group links are separate from account synchronization.

Deploy the additive Convex changes before the new web image. The previous web
build can run against the expanded schema. Preserve the new table and indexes
on web rollback. Never restore an old snapshot over new production writes.

## Using the route during an outing

The route contains personal saved events or, for a group, only events with
more positive than negative votes. A first stop can be fixed before the
remaining stops are arranged by walking time on the pedestrian network.
Published times break ties. No departure time, stay duration or arrival
prediction is used. Walking totals cover only travel between mapped places.
The map draws the footpath as a dotted line. Google Maps opens in walking
mode. If the walk is too long for a single Maps link, the first place has
its own shortcut and the checklist offers directions to each next place.
A personal route keeps its order on this device. The edit link controls the
first stop and order for a group.

Kreni starts a separate checklist for this device, identity, date and plan.
Tu sam marks a visit. The next destination offers walking directions and
Yandex Go when coordinates exist. Visits can be skipped or undone. Returning
to the planner resumes an unfinished outing. Finishing clears its checklist
and keeps the plan. New votes can remove stops, and accepted additions join
the remaining route.

Sharing a check-in is optional. Any holder of the edit link can read active
check-ins. The view link receives none. Each participant chooses a nickname
and can publish one current event ID at a time. A subsequent visit replaces
the prior check-in while sharing is active. The plan stores no GPS coordinates
or history of visits. Stopping, finishing or removing a stop clears the
corresponding check-in. Server reads enforce a three-hour limit and scheduled
cleanup deletes expired entries. The local checklist remains private.

The planner tests include `qa:outing-mode`, `qa:plan-route`, `qa:live-plans`
and `qa:shared-plans`.

## Manually requested daily sources

The server-only instagramSources:setManualDailyVenue mutation takes a reviewed
handle, venue ID, enabled flag and the current venue and source update times.
A null source time requires a new source. Recheck the active venue mapping and
the complete daily input after enrollment. No following timestamp is invented.
Disabling manual enrollment preserves membership in a genuine following list.
Daily collection keeps its existing provider budget and time window.

Run npm run qa:day-plan, npm run qa:plan-events, npm run qa:shared-plans and
npm run qa:manual-daily-source. The release suite also runs these checks.

## Sharing from the planner

The first choice shares a view. For personal plans it captures just the date and
public event IDs in a link fragment. Later saves remain private. For active
group plans it uses the separate view credential, showing updates without
check-ins. Editing, voting and seeing active check-ins require the edit link.
A profile link contains only an opted-in alias and never a plan credential.
