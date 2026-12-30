# Saved day plans

Saved keeps bookmarks and followed places in their existing account or guest
library. The active city and selected event date set the scope. Unknown start
times sort last. The share sheet starts with every event on that date checked.
Changing the selection never changes bookmarks. Copying Instagram posts yields
distinct canonical post URLs in schedule order.

## Sharing

The public route is /plan. A snapshot fragment contains a calendar date and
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

## Manually requested daily sources

The server-only instagramSources:setManualDailyVenue mutation takes a reviewed
handle, venue ID, enabled flag and the current venue and source update times.
A null source time requires a new source. Recheck the active venue mapping and
the complete daily input after enrollment. No following timestamp is invented.
Disabling manual enrollment preserves membership in a genuine following list.
Daily collection keeps its existing provider budget and time window.

Run npm run qa:day-plan, npm run qa:plan-events, npm run qa:shared-plans and
npm run qa:manual-daily-source. The release suite also runs these checks.
