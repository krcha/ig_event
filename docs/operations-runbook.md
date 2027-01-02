# Operations Runbook

Current production is on the dedicated VPS `207.180.251.201`. Follow
[the October 31 migration runbook](vps-migration-2026-10-31.md) for its actual
private Compose manifest, isolated network, schedulers and recovery paths.
The older setup examples below describe historical/general deployment paths.

This runbook covers local setup, Convex deployment, optional self-hosted Convex,
VPS/Docker deployment, cron replacement, QA, monitoring, rollback, and current
operational blockers for the Instagram event aggregator.

Checked against this repo on 2026-06-05.

## Service Shape

Two Convex modes are supported:

1. **Hosted Convex Cloud** - run only the Next.js web container on the VPS.
2. **Self-hosted Convex** - run the web app plus `convex-backend` and
   `convex-dashboard` services in the same Docker Compose project using
   `docker-compose.self-hosted-convex.yml`.

Clerk, OpenAI, and Apify remain managed services in both modes.

Hosted Convex shape:

```text
internet
  -> reverse proxy with TLS on the VPS
  -> Docker web container on 127.0.0.1:3000
  -> hosted Convex, Clerk, OpenAI, and Apify over HTTPS
```

Self-hosted Convex shape:

```text
internet
  -> reverse proxy with TLS on the VPS
  -> events host -> Docker web container :3000
  -> Convex host -> convex-backend container :3210
operator only
  -> SSH tunnel 127.0.0.1:6791 -> convex-dashboard container :6791
```

The app exposes:

- Public event pages: `/events` and `/calendar`
- Admin pages: `/admin`, `/admin/scraper`, and `/admin/venues`
- Health endpoint: `/api/health`
- Scheduled ingestion endpoint: `GET /api/cron/ingest-venues`

## Local Setup

Use Node 20.

```bash
npm install
cp .env.example .env.local
npm run dev
```

If Convex is not connected locally yet:

```bash
npx convex dev
npm run convex:codegen
```

For self-hosted Convex development against the Compose backend, see
`docs/self-hosted-convex.md`; the browser-facing `NEXT_PUBLIC_CONVEX_URL` must be
reachable from the browser, not just from Docker.

Local checks:

```bash
npm run lint
npm run typecheck
npm run build
npm run qa:dedupe
npm run qa:automerge
npm run qa:extraction
npm run qa:release
```

`npm run qa:release` runs lint, typecheck, dedupe QA, approved-event automerge
QA, extraction QA, venue taxonomy QA, public search QA, Apify cost-control QA,
and `npm run build` with timeouts.

## Environment Variables

Start from `.env.example` locally and `.env.production.example` in production.
Never commit filled env files and never bake secrets into the image.

- Set `CLERK_AUTHORIZED_PARTIES` to the canonical and legacy public app origins
  (`https://eventzeka.com` and `https://events.ineedtofeedmyrabbit.com`), separated
  by a comma or space. Keep `CONVEX_PREVIEW_DEPLOY_KEY` local to preview tooling.
- Use a browser-reachable `NEXT_PUBLIC_CONVEX_URL`. For self-hosting, match it to
  `CONVEX_CLOUD_ORIGIN`, leave `CONVEX_DEPLOYMENT` blank for deploys and imports,
  and keep `CONVEX_SELF_HOSTED_ADMIN_KEY` private. The optional server-side
  `CONVEX_PUBLIC_READ_URL` must route to that same backend on the private network.
  Leave it empty for hosted Convex.
- Set `ANALYTICS_OWNER_CLERK_USER_ID` in the app and Convex to one ID from
  `ADMIN_CLERK_USER_IDS`. The default applies only when there is exactly one admin.
  Leave `ANALYTICS_COUNTRY_HEADER` blank unless a trusted proxy overwrites it
  and blocks direct origin access. Vercel supplies country data automatically.
  Keep the optional MMDB file outside Git. Enable `ANALYTICS_TRUST_PROXY` only
  on a private listener directly behind the proxy that appends `X-Forwarded-For`.
- Keep Apify as the default until the alternative passes login and real-post
  comparisons. Start with basic profile data and fetch carousel details as
  needed. Both stages share `APIFY_MAX_TOTAL_CHARGE_USD_PER_RUN`. Enable fresh
  paid requests only after the saved backlog drains and continuation is approved.
- Also set `AUTONOMOUS_MODERATION_EXECUTOR_ORIGIN` in Convex for five-minute
  recovery. Discovery uses the same origin unless `EVENT_DISCOVERY_EXECUTOR_ORIGIN`
  overrides it in Convex.

Required or expected runtime variables:

```env
NODE_ENV=production
PORT=3000
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=
CLERK_SECRET_KEY=
CLERK_AUTHORIZED_PARTIES=https://eventzeka.com,https://events.ineedtofeedmyrabbit.com
NEXT_PUBLIC_CLERK_SIGN_IN_URL=/sign-in
NEXT_PUBLIC_CLERK_SIGN_UP_URL=/sign-up
NEXT_PUBLIC_CLERK_SIGN_IN_FALLBACK_REDIRECT_URL=/
NEXT_PUBLIC_CLERK_SIGN_UP_FALLBACK_REDIRECT_URL=/
NEXT_PUBLIC_CONVEX_URL=
CONVEX_DEPLOYMENT=
CONVEX_SELF_HOSTED_URL=
CONVEX_SELF_HOSTED_ADMIN_KEY=
CONVEX_CLOUD_ORIGIN=
CONVEX_TRAEFIK_HOST=convex-events.ineedtofeedmyrabbit.com
ADMIN_CLERK_USER_IDS=
OPENAI_API_KEY=
APIFY_API_TOKEN=
APIFY_INSTAGRAM_ACTOR_ID=apify/instagram-post-scraper
OPENAI_VISION_MODEL=gpt-6-luna
OPENAI_REVIEW_MODEL=gpt-6-luna
CRON_SECRET=
EVENTS_TIMEZONE=Europe/Belgrade
APP_BIND=127.0.0.1
APP_PORT=3000
```

Notes:

- `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` and `NEXT_PUBLIC_CONVEX_URL` are public
  build-time values. Build the Docker image with the same public values used in
  production. For self-hosted Convex, `NEXT_PUBLIC_CONVEX_URL` must be the public
  backend URL reachable from users' browsers, usually the Traefik HTTPS host for
  `convex-backend`.
- `NEXT_PUBLIC_CLERK_SIGN_IN_URL`, `NEXT_PUBLIC_CLERK_SIGN_UP_URL`, and the
  fallback redirect URLs keep Clerk redirects on the app's custom auth pages and
  return default successful sign-ins to `/`.
- `CLERK_AUTHORIZED_PARTIES` should be set to the production app origin. Clerk
  middleware uses it to reject session tokens from other same-root subdomains.
- The custom auth pages use Clerk email/password forms with email-code
  verification and avoid Clerk's generic social provider picker. Keep social
  providers disabled in Clerk unless their OAuth client ID/secret is fully
  configured.
- `CLERK_SECRET_KEY`, `OPENAI_API_KEY`, `APIFY_API_TOKEN`, and `CRON_SECRET`
  are secrets and must stay out of git.
- `ADMIN_CLERK_USER_IDS` is the Clerk user allowlist for admin pages and
  `/api/admin/*`.
- `CRON_SECRET` must be set in production. When it is blank, the cron endpoint
  fails closed in production and allows unauthenticated calls only for local
  convenience.
- `EVENTS_TIMEZONE` controls local event-day handling.
- `OPENAI_VISION_MODEL` and `OPENAI_REVIEW_MODEL` must be set in production;
  the default is `gpt-6-luna` for both extraction and review.
- `CLERK_JWT_ISSUER_DOMAIN` must match the Clerk JWT issuer configured for the
  Convex `convex` JWT template.
- `CONVEX_DEPLOY_KEY` is a deploy-time secret only. Do not put it in the VPS
  runtime env unless that host is also responsible for deploying Convex.
- `CONVEX_SELF_HOSTED_ADMIN_KEY` is the equivalent deploy/import secret for the
  self-hosted backend. Keep it in a private env file only.

## Convex Deploy and Codegen

Local development:

```bash
npx convex dev
npm run convex:codegen
```

Before production deploys, generate types and deploy Convex functions from a
clean checkout:

```bash
npm run convex:codegen
CONVEX_DEPLOY_KEY=<deploy-key> npx convex deploy -y --typecheck disable --codegen enable
```

If the deploy needs production env values, pass the production env file:

```bash
CONVEX_DEPLOY_KEY=<deploy-key> npx convex deploy -y --typecheck disable --codegen enable --env-file .env.production
```

After Convex deployment, confirm production `.env.production` has the matching
`NEXT_PUBLIC_CONVEX_URL` and `CONVEX_DEPLOYMENT`.

Self-hosted Convex deploy:

```bash
# Start backend/dashboard with the web app in one Compose project.
docker compose --env-file .env.production \
  -f docker-compose.yml \
  -f docker-compose.self-hosted-convex.yml \
  up -d --build

# Generate an admin key once, then add it to .env.production privately.
docker compose --env-file .env.production \
  -f docker-compose.yml \
  -f docker-compose.self-hosted-convex.yml \
  exec convex-backend ./generate_admin_key.sh

# Deploy functions to the self-hosted backend.
npm run convex:codegen
npx convex deploy -y --typecheck disable --codegen enable --env-file .env.production
```

For cloud-to-self-hosted migration, export cloud production before switching the
app URL, then import into the self-hosted backend:

```bash
mkdir -p backups
npx convex export --prod --include-file-storage --path backups/convex-cloud-prod-$(date +%Y%m%d-%H%M%S).zip
npx convex import --replace-all --yes --env-file .env.production backups/convex-cloud-prod-YYYYmmdd-HHMMSS.zip
```

See `docs/self-hosted-convex.md` for DNS, dashboard, backup, upgrade, and
rollback details.

Convex also has native cleanup jobs in `convex/crons.ts`, separate from the web
app ingestion cron below. Expired-event cleanup runs every five minutes using a
two-day retention grace period in `EVENTS_TIMEZONE`. Each action performs at
most five one-candidate batches, deleting eligible event records and saved-event
references. One candidate may retire its complete verified expired campaign of
at most eight event rows atomically; this keeps the saved-reference writes and
provenance checks bounded. The mutation atomically persists the cutoff and
cursor so a later tick resumes interrupted or capped work.

### Reviewed venue notices

Use the internal reviewedVenueNotices preview only after checking an official
venue notice against the exact dated performance and its original source.
Supply an affirmative dated statement, the original URL, the official URL and
the current listing version. For a cast-list duplicate, also pin the canonical
performance and verify every name and time against the official billing.
Include "one performance only" in the confirmed duplicate review.
The operator verifies the venue source independently. The functions do not
fetch the URL. Review the preview fingerprints and digest before apply. Keep
the audit ID and held fingerprint private. Recheck public and bookmark reads,
including after caches expire. The hold changes publication only. Keep this
policy deployed while holds exist, including during application rollback.

Use rollback only for a new, later, affirmative confirmation of reinstatement
or a separate performance. It requires the latest matching audit, an unchanged
listing, fresh publication proof and a distinct slot. For a duplicate, first
verify a separately corrected primary with its current version and fingerprint.
Never change event facts to release a hold. A changed row requires a new review.

### Reverse-receipt check

Expiry has its own reverse-receipt completeness check. The native action first
resumes `internal/retentionReceiptCoverage:auditRetentionReceiptCoverageBatch`
once per five-minute tick. A scheduled page covers up to 80 receipts, with a
500,000-byte pagination budget and a limit of 128 satisfied children. An
oversized page retries from the same cursor with four receipts before any
checkpoint advances. During a compaction hold the ordinary four-receipt limit
applies. The final sweep handles up to 100 small index rows per tick.
Manual calls default to 20 transactions of four receipts each. It builds the additive
`eventRetentionReceiptReferences` index from actual live receipt references.
Missing historical event IDs are counted as tombstones, not recertified or
rewritten. Malformed or ambiguous receipts block expiry and record at most eight
examples in the `event-retention-reverse-receipts-v1` migration-state row.
`audit_pending` means the next tick continues auditing without deleting events;
`audit_blocked` requires investigation. Bounded manual catch-up can use
`auditMaxBatches: 50`; the hard limit is 50, independent of the five deletion
batches. Do not mistake an audit-only successful action for completed cleanup.

Only during a held receipt compaction, an operator can accelerate an active
receipt pass by calling the internal coverage mutation with heldCatchUp set to
the exact current topologyEpoch and auditGeneration from the ongoing pass.
That mode caps the requested page at 64 receipts and sets a 1,000,000-byte
pagination budget. It refuses more than 256 satisfied children. On a rejected
oversize page, verify the same checkpoint before reducing the limit. Never
reuse stale pins. Let a normal pass restart after any change of epoch. Use
the ordinary bounded calls for the final reference sweep. Neither mode lifts
the expiry hold. Verify the full generation and the reviewed receipt first.

Both audit phases must finish at the same exact source-topology epoch. Any
ingestion or other topology writer invalidates coverage and starts a fresh
generation. A validated expiry transaction alone advances its own coverage
frontier while preserving that generation. This proves reverse discoverability
for expiry, not semantic source validity: it never completes or weakens the
separate `source-occurrence-receipt-topology-v1` reconciliation/approval gate.
Current/future receipt children, unexplained source conflicts, and incomplete
campaign/fold proofs remain protected by the per-event expiry checks.
Ordinary multi-date schedules support up to 64 retained sibling representatives:
expiry preserves their source-completeness decision without rewriting them.
Special campaign/fold or legacy-admission siblings require explicit before/after
publication checks, capped at four per transaction; larger special groups are
retained for review rather than silently exceeding the database read budget.

Orphaned media cleanup runs every 15 minutes in at most five five-asset batches.
It separately applies a seven-day grace period and persists its scan cursor and
cutoff. Shared files, retained event/source evidence, and active processing are
protected; safe retirement of an obsolete media attachment does not delete
source provenance records. Old ingestion artifacts are checked hourly at minute
7 UTC. A completed legacy post without first-class occurrences can release its
media only with a unique, fully drained receipt matching the current analyzed
revision and exact source fingerprint; ambiguous or still-active plans retain it.
The ingestion-artifact jobs retain terminal jobs for 30 days and scraped posts
for 90 days unless source references still require them.

Inspect native cron execution results and the `retention_cleanup` logs for real
deletion counts, `hasMore`, and `stoppedReason`. `max_batches_reached` means the
next scheduled tick must continue. A completed scan can also report retained
records; only a fresh read-only verification of the cutoff proves the calendar
has no remaining expired events. Do not bypass source-integrity safeguards to
make a cleanup result appear complete.

## Automatic approval of server-verified unique events

The November 7, 2026 Drugstore ANTIBO correction has a separate frozen operator,
`reviewedDrugstoreNovember2026Repairs:getContext` and `:consolidate`. It admits
only the four reviewed Instagram posts for that party, binds the retained
22:00 occurrence to the canonical public Drugstore venue, and preserves source
evidence, receipt integrity and saved-event references. Preview the full context
and pass its exact digest before applying; a changed context requires a new
preview. This is an incident repair, not a new automatic merge rule. The existing
seven November repair groups remain frozen. Verified Drugstore spelling variants
belong in the venue's aliases for subsequent ingestion; approved historical
events still require their existing source-bound venue repair.

The subsequent reviewed venue-link corrections use the existing single-source
and multi-source venue repair APIs for independent events. Source-confirmed
duplicate campaigns use the separate frozen
`reviewedVenueLinksNovember2026Repairs:getContext` and `:consolidate` operator.
Its exact reviewed cohorts are not an automatic same-venue/day merge policy.
Preserve independent cinema/theatre times, the two Sava Centar performances,
and the separately sourced Jura & Film concert at Hangar. Add only reviewed
aliases to their physical venue; a broad area such as Beton Hala and a combined
Vinyl/Tavan label are not interchangeable with one catalog venue.

The November 7 Dorcoleta cohort in that operator retains the venue's display
names and the promoter's original handle-based announcement as evidence for one
public event. Neither announcement supplies a start time. A future cross-post
lineup with matching name and handle evidence can be held for review instead
of automatically publishing a second record. Distinct announced times keep
their separate occurrences.

The exact Vinyl/Tavan New Year poster has a separate reviewed segmentation
operator. Preserve its original combined observation as superseded evidence,
retain existing saved references on the original Vinyl representative, and
materialize only the two source-reviewed programmes with their respective
artists and physical venues. The November 11 shared two-floor party remains
one event with both venue names in its public description and Vinyl as its
source-confirmed principal physical host. Never make a global combined-name
alias or infer a per-floor artist allocation for that shared programme.

The Elektropionir monthly source `DfW2QnXgNTq` has one separately reviewed cached
receipt recovery. Correct the existing Lika Kolorado event from its exact saved
poster/caption, then use the frozen retry-admission preflight for that source
and receipt only. It may clear the obsolete retry deadline after the missing
representative has been corrected; normal source revision/lease fences and
occurrence-satisfaction APIs still perform completion. Never insert a second
Lika event or use fresh extraction/provider transport for this cached repair.

Instagram event extraction may use the posting account's canonical venue when
the account is registered as a venue and the event does not name another
physical venue. Explicit event, schedule-row, and shared venue claims retain
priority. Promoter and unknown accounts do not receive this fallback.

Fallback events carry `venueAccountFallbackVersion: 1` in their normalized
evidence. Before service approval, the backend rechecks the current active
source account, its canonical public venue, the persisted source identity, and
the selected source-row venue claims. The final event venue, normalized
evidence, and occurrence plan must agree; a stale mapping or different named
venue fails approval. This uses saved source and account context without
inventing a venue quote in the source.

When a source supplies a venue name, match its registered Instagram account,
exact venue alias, or exact address. A handle must be the physical venue's
handle or explicitly identify the place in the announcement. A publisher or
promoter handle cannot stand in for a venue. Similar names are insufficient
for automatic binding; add an exact alias only after checking the physical
location. Keep separate branches and rooms separate when they identify
different programs.

To repair an upcoming event with a missing venue, use the service-only
`upcomingVenueRepairs:preview` with its exact event version. Apply its plan
only after reviewing the venue and Instagram account. It rechecks the saved
source, venue, occurrence receipt and duplicate policy; an approved repair
must pass public verification. Events on the same source share a receipt
revision, so preview each again immediately before applying. To repair an
approved event held by an incomplete receipt, use
`approvedPublicationRepairs:preview` and apply only an unchanged, ready
review digest. The existing approved records and saved references keep
their IDs; proof and public visibility are checked again during the write.

For a named pending programme with an empty venue, the regular approval sweep
can certify the active venue account or a promoter's explicitly shared,
single-venue caption. It checks the saved row's title and date, source receipt,
venue binding, and the pending and approved events on that date. After a
successful write the public reader must accept the event. A duplicate, a
material source conflict or a manual decision keeps the record on hold.

To recheck a specific reviewed list, first run the service-only
`upcomingVenueRepairs:preview` with one event ID and its observed
`expectedUpdatedAt`. Pass that exact plan to
`upcomingVenueRepairs:recheckNamedPending`. Preview each sibling immediately
before its own recheck because a successful sibling changes the shared receipt
version. `approved` records a new publication, `already_applied` recognizes
the original event version, and `held` and `stale` make no event or receipt
changes. The source caption may establish a day without a start time.

The Convex `approve server-verified unique events` cron runs every minute. It
scans at most 60 pending event versions per tick, one version per transaction.
The singleton `automaticUniqueApprovalState` stores its pending-index cursor,
completed cycle count, scanned count, approved count, and classification error
count. A completed cycle resets the cursor; a repaired pending event is retried
on a later cycle. Completed scans pause for three minutes to avoid repeatedly
reading the unchanged backlog; a newly ingested pending row starts a scan on
the next tick. Inspect these counters with `convex data` against the exact
production self-hosted target. An increasing classification error count means
individual malformed rows need investigation; cron execution failures indicate
a transaction-level invariant or infrastructure problem.

Approval requires the persisted event-evidence-v2 analysis for the current
source revision, exact final public-field binding, an unchanged canonical
venue identity, one complete satisfied source receipt, and a bounded same-date
classification of `unique`. Confidence is informational. Duplicate, ambiguous,
indeterminate, expired, non-event, material poster/caption conflict, stale
source, incomplete receipt, and venue-changing candidates remain pending. The
planner's collision ordinal is accepted only when distinct analyzed schedule
rows and one-to-one receipt bindings prove the specific occurrence. The
worker records a machine policy marker and service audit log; it never writes
human review markers or a human reviewer. Public grounding rechecks the exact
machine marker, current source, and local receipt proof, so source drift makes
the event ineligible for publication until repaired.

The read-only preflight is shared with `automaticApprovalDiagnostics:diagnosePending`.
The diagnostic query accepts one to five exact pending event versions on one
date and returns the precise hold reason, source generation, and recovery
category. Admin rows show the latest matching diagnostic/recovery state from
`automaticApprovalHolds`; recording this state does not change event versions.
Human-ready approval remains a separate, weaker policy than machine approval.

For two to four pending posts corroborating the same named performance, the
automatic sweep elects the oldest source that independently passes public
grounding. It compares the confirmed date, start, venue and billed names,
checks the full bounded same-date cohorts including rejected rows, and
preserves all peer rows. An overlapping published, hidden, rejected or
human-reviewed row blocks election. A festival or salon and a separately
titled work with a subset of its performers remain ambiguous for review.

For a scoped replay, call `automaticApprovalDiagnostics:diagnosePending`
with `items: [{id, expectedUpdatedAt}]` for the same date. An eligible
representative includes the corroborating IDs in `conflictIds`. After obtaining
their exact current versions, call `internal/automaticUniqueApproval:approvePendingRepresentative`
with `{id, expectedUpdatedAt, corroborating: [{id, expectedUpdatedAt}]}`.
One transaction rechecks the whole group, current sources and public grounding
and records the peer versions in the existing approval audit entry. A repeat
reports `already_approved`. For an unresolved stored artist conflict, use
`pendingSourceConflictReclassification:previewExact` before the usual
`recheckExact` on that exact version. The latter can approve in the same
transaction after reclassification and fresh representative selection.

Event details and moderation show separately billed artist names and Instagram
handles even when the source does not establish that they belong to the same
person. These display credits do not change the stored lineup, source conflict,
duplicate checks, or structured data.

After failed preflight, the sweep can repair a uniquely resolved active venue
account alias through certified provenance rebinding, or reclassify a benign
source conflict while retaining all public facts and raw extraction bytes.
Explicit doors-versus-performance timing needs verified occurrence identity,
date, venue and selected performance time. Schedule evidence must identify the
same row; ambiguous clocks and actual contradictions remain held. Source,
receipt, occurrence, and human-review guards are rechecked before writing.
Repairs produce service audit entries and are approved on a later sweep.
Post-write proof failures abort the whole transaction.

Cached source recovery and optional focused poster rereads run through the
authenticated `POST /api/cron/autonomous-moderation` endpoint, one leased source
per invocation. The Convex `recover automatic moderation evidence` cron calls
it every five minutes when `AUTONOMOUS_MODERATION_EXECUTOR_ORIGIN` and
`CRON_SECRET` are set in the Convex environment. Set the origin to the web
origin, without a path, and use the same secret on both services. The web
endpoint can also be invoked by the existing authenticated host scheduler.
Cached recovery uses the ordinary saved-post processing/provenance pipeline
with current event-evidence-v2 cache required. It cannot fetch Instagram or
fall back to fresh OpenAI extraction. Stale/malformed analysis, partial unread
media, terminal failures, and ambiguous prior transports stay held. Recovery
allows three actual attempts per source generation with a backoff; quota or
provider deferrals do not consume those attempts.

Focused AI review defaults off. To enable it on the web service, set
`AUTONOMOUS_MODERATION_AI_ENABLED=true` and optionally
`AUTONOMOUS_MODERATION_REVIEW_DAILY_LIMIT` (default 20, hard maximum 50).
Each source generation and review policy gets at most one provider request,
using retained images verified against their saved checksums. A durable ledger
reserves both the review allowance and the shared `OPENAI_DAILY_POST_LIMIT`,
shares the ingestion OpenAI provider lease/circuit, and retains response bytes.
The maximum response is 4096 tokens. A started request with an unknown result
is never automatically resent. Completed cache results can be replayed without
another provider request. Reviewer suggestions that change facts remain held
for source correction; only exact quoted evidence accepted by deterministic
conflict rules may reclassify a hold. Approval and public reads independently
recheck the persisted review, current source, retained media, and public facts.

### Event discovery enrichment

Every public approval, material edit or withdrawal schedules
`eventDiscovery:processPublishedEvent` in the publication transaction. The worker
reads the current event, venue and scoped occurrence evidence. It saves a proven
programme category and advertised genres immediately. Approved events can also
reuse independently verified facts about the billed performers. This local work
runs even when the daily AI allowance is exhausted.

The private `performerRegistryProfiles` table stores verified identities and
their supported dominant genre where available. `performerRegistryAppearances`
records the billed name, event, date, venue and source of an announced performance.
An announcement alone does not confirm that a performance took place. A copied
genre, estimate, venue playlist or unsupported name match cannot become an
independent source for another performance. Public projections recheck the
support for a reused profile.

Unresolved upcoming events enter `eventDiscoveryIngestionQueue`. The existing
ten-minute Convex cron calls the authenticated `POST /api/cron/event-discovery`
route and prioritizes the next 48 hours. Model reservations share the existing
daily allowance of 96. Before the 09:00 Belgrade ingestion at most 36
reservations are available. At 09:00 another 48 become available, six at
noon and the final six at 18:00. A newly published confirmed start inside
48 hours can claim a category check during the date scanner's cooldown.
New urgent work also wakes the shared executor after ten seconds, coalesced
across arrivals for one minute while budget is available.
Genre evidence alone keeps that category check open. A change from category
to performer research starts a separate retry interval for the genre.
An older genre task moves up the queue when its event enters the window.
A new event revision or new direct evidence can resolve
locally during a search cooldown. The daily ingestion callback schedules
the same idempotent local worker. Only the shared sweep reserves paid work.
A newly linked Instagram handle can qualify a previously ambiguous artist for
one budgeted recheck. The booking credit has to match the artist in the
occurrence and its dated source. The resolver records the set of credited
handles it reviewed so the same evidence cannot repeatedly clear a cooldown.
The artist profile still needs independent verification before its style is
reused.

For an existing deployment, initialize the registry with the internal mutation
`performerRegistry:kickBackfill {}` and inspect `performerRegistry:getBackfillStatus {}`.
Each artist profile stores its display name, independently supported
`primaryGenre` and confirmed `instagramHandle` (lowercase, without `@`).
A verified appearance can supply a contact even before research establishes
a genre. The appearance retains its published source and event revision.
Check an account with `performerRegistry:findProfiles {"name":"@artist"}`
or an Instagram profile URL. Pass its ID to `performerRegistry:readProfile`
to inspect the current handle, dominant genre and independent citations.

To populate existing rows, call `performerRegistry:backfillInstagramHandles`
with `{"phase":"billing","cursor":null}`. Pass the returned cursor for that
phase until `isDone` is true. Repeat with phase `research` and a fresh null
cursor. Each call reconciles at most six source rows locally. Sum
`profilesCreated`, `handlesAdded`, `handlesCleared` and `billingLinksWritten`
across pages. With unchanged input, a second pass returns zero for those
counters. Recheck exact accounts and the source citations before attributing
genre coverage to this migration.

For a bounded date range, invoke `eventDiscovery:backfillPublishedDiscovery`
with `fromDate`, `throughDate` and `cursor: null`, then pass each returned cursor
until it is null. Run the nearest dates first. The same transaction and evidence
checks serve live ingestion and backfill. Each page checks up to four public
rows without a paid request. Sum `categoryWritten`, `directGenreWritten`
and `registryGenreWritten` separately. Verify public results on the same
event IDs and revisions before and after. Labels from a multi-event caption
require a matching title and date in the same programme block. A second run
over unchanged completed evidence should report zero new writes.

Verified DJ stage-name search uses occurrence-bound directory credits. After
deploying the additive schema, run the internal
`performerDirectory:backfillSearchCredits` from the start, then pass back its
`cursor` and optional `after` until `done`. Future verified directory writes
refresh the same projection. Validate a known name against its dated event ID
and calendar count. Keep the additive Convex schema and event return validators
in place when rolling back the web image after the first write.

Set `EVENT_DISCOVERY_EXECUTOR_ORIGIN` in Convex to the web origin when the
existing `AUTONOMOUS_MODERATION_EXECUTOR_ORIGIN` is unavailable. Convex uses the
same `CRON_SECRET` as the web service. The web service uses its existing
`OPENAI_API_KEY`. Without an origin or secret the Convex cron exits without
calling the web service. Without an OpenAI key the sweep still checks explicit local event evidence and the public Instagram profiles of confirmed performers.

The sweep persists its cursor and leases one batch of up to 12 events per
invocation, with a daily allowance of 96 candidate events in Belgrade time.
Transient provider failures retry on a later sweep with at least an hour of
backoff. Reads and writes recheck publication eligibility and event revision.

The same 10-minute cron runs the per-account queue independently of an event's
category or genre. A confirmed new billing schedules an indexed rank refresh.
Existing profiles are seeded eight at a time. Each rank page reads up to twelve
appearances, deduplicates event IDs and advances with a generation fence. A
known future start or ongoing published interval inside 48 hours comes first.
A whole undated calendar day entirely inside the window also qualifies. A
partial boundary day stays in the general future group. The queue then orders
profiles by the number of distinct remaining announcements and finally includes
confirmed accounts with no future billing. A confirmed imminent booking can proceed
while an older profile is being re-ranked. Time boundaries are in Belgrade.

A tick claims up to two free Instagram reads and one web-research job. A
five-minute account lease prevents duplicate concurrent searches. The existing
96-unit daily budget is debited immediately before the paid provider request.
An exhausted model allowance still permits free Instagram reads. The worker
stores each accepted display name and genre with the identifying URL and quote.
A missing genre is retried after fourteen days, a transient provider failure
after one hour. The cron response includes account reads, web jobs, actual paid
attempts, writes and failures in `accounts`. A distinct self-reported style can
be reused for the exact billed account. A specific programme's own evidence
takes precedence, and a tribute or listening session needs programme evidence.

Operators can call the internal `performerAccountResearch:recordReviewedEvidence`
with `{apply:false,evidence:{handle,displayName?,genres,identityLink?}}`. Each
display name has `value`, its exact public Instagram URL and a short verbatim
quote. Each genre has a taxonomy key, URL and quote. A different artist page
also needs an identity link to the same account. A MusicBrainz relationship
record can identify an exact Apple Music artist or Bandcamp artist profile by
both canonical URLs from the same record. A public personal Instagram bio and an
editorial interview can also corroborate a full artist name and the unique band tag
when the quote explicitly names the artist's own style and band. A confirmed
prior billing alias is looked up on the same handle and rechecked before reuse. `written` in preview means the same
validated facts would change a profile. Set `apply:true` to persist them.
A second application returns `unchanged`. `stale` identifies a missing,
conflicting or withdrawn identity and `no_evidence` means no submitted claim
passed validation. Inspect `performerRegistry:readProfile` for the actual
sources. Count profiles with any genres separately from those with a uniquely
supported dominant genre. The account's own genre never establishes the
category or format of a particular appearance.

All lanes preserve human decisions, duplicate ambiguity, source-generation
fences and existing publication checks. Deployment requires matching web and
Convex changes; local QA does not activate this worker in production.

## Docker and VPS Deployment

The repo includes `Dockerfile`, `.dockerignore`, `docker-compose.yml`,
`docker-compose.runtime.yml`, and optional `docker-compose.self-hosted-convex.yml`.
The image runs `npm run lint`, `npm run typecheck`, and `npm run build` during
the Docker build, then starts with `npm run start`.

Recommended host layout:

```text
/opt/ig_event/app              git checkout
/opt/ig_event/.env.production  production env file, chmod 600
```

Initial VPS setup:

```bash
sudo apt update
sudo apt install -y ca-certificates curl git ufw
docker version
docker compose version
```

Firewall:

```bash
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
```

Deploy or update hosted-Convex web app only:

```bash
cd /opt/ig_event/app
git fetch origin
git checkout main
git pull --ff-only
docker compose --env-file /opt/ig_event/.env.production up -d --build
```

Deploy or update web app plus self-hosted Convex:

```bash
cd /opt/ig_event/app
git fetch origin
git checkout main
git pull --ff-only
docker compose --env-file /opt/ig_event/.env.production \
  -f docker-compose.yml \
  -f docker-compose.self-hosted-convex.yml \
  up -d --build
```

The Compose default binds the container to `127.0.0.1:3000`. Put Caddy or nginx
in front for public HTTPS.

### Security-header ownership

The application owns the enforced `Content-Security-Policy`, `X-Frame-Options`,
`X-Content-Type-Options`, `Referrer-Policy`, and `Permissions-Policy` headers in
`lib/security/headers.mjs` and applies them to every page and API through
`next.config.mjs`. The policy explicitly permits only the custom Clerk frontend,
Cloudflare's Clerk challenge frame, the configured Convex HTTPS/WebSocket origin,
Clerk profile images and telemetry, and approved Apify images. Production omits
`unsafe-eval`; local `next dev` adds it because Next requires it and does not
upgrade local HTTP to HTTPS.

Traefik alone owns `Strict-Transport-Security`. The same middleware is defined in
both supported production Compose paths (`docker-compose.yml` and
`docker-compose.runtime.yml`) and attached to the HTTPS router for canonical
`eventzeka.com`, the permanently redirected `www.eventzeka.com` alias, and the
retained `events.ineedtofeedmyrabbit.com` origin; local HTTP does not emit HSTS.
Health and readiness responses explicitly use `Cache-Control: no-store`
while static assets retain framework-managed public caching. Verify after deployment:

```bash
for origin in https://eventzeka.com https://www.eventzeka.com https://events.ineedtofeedmyrabbit.com; do
  for path in / /sign-in /api/health /does-not-exist; do
    curl -sS -D - -o /dev/null "${origin}${path}"
  done
done
```

Before expanding CSP sources, identify the exact blocked origin and the required
directive. Do not add broad `*` sources or production `unsafe-eval`. If an
approved Clerk or Convex origin is blocked, roll back only the header-policy
commit or narrowly amend that directive; do not disable authentication or TLS.

## Clerk Production DNS

The Clerk production frontend/JWT infrastructure uses the same registrable
domain as the canonical app origin. Clerk auth will not work in production
until these CNAME records exist and resolve:

```text
clerk.eventzeka.com            CNAME frontend-api.clerk.services
accounts.eventzeka.com         CNAME accounts.clerk.services
clkmail.eventzeka.com          CNAME mail.f0rgc0wqgso3.clerk.services
clk._domainkey.eventzeka.com   CNAME dkim1.f0rgc0wqgso3.clerk.services
clk2._domainkey.eventzeka.com  CNAME dkim2.f0rgc0wqgso3.clerk.services
```

After DNS propagates, verify:

```bash
curl -fsS https://clerk.eventzeka.com/.well-known/jwks.json
```

Clerk binds browser sessions to the primary production domain. The retained
`events.ineedtofeedmyrabbit.com` calendar remains available, but its `/sign-in`
and `/sign-up` routes redirect to the canonical `eventzeka.com` auth routes.

Caddy example:

```caddyfile
events.example.com {
  reverse_proxy 127.0.0.1:3000
}
```

After DNS points to the VPS and ports 80/443 are open, reload the proxy and
verify HTTPS externally.

## Venue Instagram Handle Normalization Rollout

The ingestion context query uses `venues.by_normalizedInstagramHandle` so legacy
stored values such as `@Legacy.Handle` retain their canonical venue role and
name without an unbounded venue scan. The field is optional for additive schema
rollout, but the new web/runner must not be promoted until every existing venue
has been backfilled.

After taking the Convex backup and deploying the new functions, run the complete
read-only preflight first:

```bash
node --env-file=.env.local --env-file=.env.self-hosted \
  scripts/migrate-venue-instagram-handles.mjs
```

The preflight performs no mutations and fails on invalid handles, normalized
collisions, pagination stalls, or an incomplete fleet read. Apply only after it
reports zero invalid rows and zero collisions:

```bash
node --env-file=.env.local --env-file=.env.self-hosted \
  scripts/migrate-venue-instagram-handles.mjs \
  --apply --confirm NORMALIZE_VENUE_HANDLES
```

Apply batches are limited to 25 rows and use exact previous-value preconditions.
The command is successful only after a second complete read reports zero
remaining updates. New venue creates and handle changes maintain the normalized
field automatically. If preflight/apply fails, leave the old web and runner in
place.

After any backfill, web/runner rollback may retain the newer additive Convex
backend. If an older Convex schema does not declare `normalizedInstagramHandle`,
the reverse migration and backend rollback are a single maintenance operation:

1. Stop/disable the ingestion and discovery scheduler, wait for both runner locks
   and all ingestion leases to become idle, and leave public reads on the newer
   additive backend.
2. Preview and apply the bounded reverse migration:

```bash
node --env-file=.env.local --env-file=.env.self-hosted \
  scripts/migrate-venue-instagram-handles.mjs --rollback
node --env-file=.env.local --env-file=.env.self-hosted \
  scripts/migrate-venue-instagram-handles.mjs \
  --rollback --apply --confirm CLEAR_NORMALIZED_VENUE_HANDLES
```

3. Without resuming ingestion in between, deploy the older backend schema and
   verify its exact-handle context path. Only then restore the scheduler.

The rollback command uses complete pagination, a 25-row limit, and previous-value
compare-and-set checks, then verifies that no venue retains the optional field.
The current indexed context reader intentionally fails closed for mixed-case
legacy rows during the interval after clearing and before the older backend is
active, which is why ingestion must remain quiesced throughout. If reverse
migration or the older deploy cannot complete, redeploy/retain the
forward-compatible backend (or restore the verified pre-migration Convex
backup) before resuming ingestion; never run paid work in the transition state.

## Cron Replacement

`vercel.json` intentionally has `crons: []`; the self-hosted VPS uses real host
cron under `/etc/cron.d/ig_event` so Vercel cannot double-schedule ingestion.

Installed files on the VPS:

```text
/etc/cron.d/ig_event                 root-readable cron schedule
/etc/ig_event/cron.env               APP_ORIGIN + CRON_SECRET, chmod 600
/usr/local/sbin/ig-event-cron-runner root-owned curl runner with flock locking
/usr/local/sbin/ig-event-durable-daily-runner root-owned durable daily launcher
/etc/systemd/system/ig-event-durable-daily.service durable daily service
/etc/systemd/system/ig-event-durable-daily.timer 09:00 Europe/Belgrade timer
/etc/systemd/system/ig-event-following-discovery.timer Monday 04:00 Europe/Belgrade timer
/var/log/ig_event/cron.log           appended cron output
/var/log/ig_event/cron-*-last.json   last response body per job
```

Debian cron on the production host evaluates `/etc/cron.d` entries in the host's
`Europe/Berlin` timezone; its implementation does not honor a per-file `CRON_TZ`
directive. Berlin and Belgrade currently share the same civil UTC offset and DST
transitions, but the daemon's actual schedule authority is the Berlin host clock.
The current schedule is therefore deliberately documented in host-local time:

The durable daily controller and following-list refresh both use systemd timers
with explicit `Europe/Belgrade` calendars. They are independent: discovery
never gates, queues, or starts the daily post-ingestion job. Replace the legacy
`ig-event-discover.timer` rather than running two discovery schedules:

```bash
install -o root -g root -m 0644 ops/systemd/ig-event-following-discovery.service \
  /etc/systemd/system/ig-event-following-discovery.service
install -o root -g root -m 0644 ops/systemd/ig-event-following-discovery.timer \
  /etc/systemd/system/ig-event-following-discovery.timer
systemctl disable --now ig-event-discover.timer
systemctl daemon-reload
systemctl enable --now ig-event-following-discovery.timer
systemctl list-timers ig-event-following-discovery.timer
```

`ig-event-following-discovery.timer` runs at `04:00 Europe/Belgrade` every
Monday, including daylight-saving transitions. A complete, uncapped snapshot
may add, reactivate, or deactivate sources. A partial, malformed, capped, or
failed snapshot records its outcome but leaves the active source set unchanged.
It never scrapes posts itself; the separate daily durable controller owns that.
The runner's `flock` remains a final overlap guard, not a substitute for single
scheduler ownership.

New durable runs create an `ingestionRunProgress` row at admission. When
deploying incremental receipt counts during a run created by older functions,
leave the runner active. After the function push and any pre-push mutations
have finished, call the internal `durableIngestionRuns:initializeRunProgress`
with that run's ID. Initialization is transactional and safe to repeat. Check
the progress row against the four terminal receipt statuses in one read
transaction. If rolling back to functions that do not maintain progress,
rebuild counters from receipts for any affected runs before re-enabling them.

Use the same `CRON_SECRET` value in `/etc/ig_event/cron.env` and the web app
runtime env. If a job returns `401`, check the header and secret first. The
runner keeps the bearer token out of process arguments by writing a temporary
root-only curl config file, and it uses `/run/lock/ig-event-<job>.lock` to avoid
overlapping runs. Install the source-controlled runner with:

```bash
install -o root -g root -m 0755 scripts/ig-event-cron-runner \
  /usr/local/sbin/ig-event-cron-runner
install -o root -g root -m 0755 scripts/ig-event-durable-runner \
  /usr/local/sbin/ig-event-durable-runner
install -o root -g root -m 0755 scripts/ig-event-durable-daily-runner \
  /usr/local/sbin/ig-event-durable-daily-runner
install -o root -g root -m 0644 ops/systemd/ig-event-durable-daily.service \
  /etc/systemd/system/ig-event-durable-daily.service
install -o root -g root -m 0644 ops/systemd/ig-event-durable-daily.timer \
  /etc/systemd/system/ig-event-durable-daily.timer
systemctl daemon-reload
systemctl enable --now ig-event-durable-daily.timer
```

Scheduled ingestion reads only active accounts observed in the last complete
following sync. A weekly refresh or a manual start of
`ig-event-following-discovery.service` updates the next daily selection.
An inactive handle in the venue catalog cannot return through the legacy
venue list. Manual repairs retain catalog access. A missing or inconsistent
following snapshot stops admission before any paid scraping.

Daily admission is idempotent by `Europe/Belgrade` calendar day. The endpoint
persists that day's frozen active-source snapshot before returning any older
active durable run. The locked launcher drains the older run, calls admission
again, and then runs the persisted daily snapshot; a restart repeats the same
run IDs instead of creating another paid run. The global active-run guard,
receipt leases, provider lease, and daily provider budgets remain authoritative.

### Identity and public read compatibility

Keep the alias seeds and CSV loader available to reviewed repair tools until
`venue-identities-v1` and its production CSV equivalence audit both pass.
Check the indexed public window and its compatibility path against the same
clock and data. Require identical visible IDs, ordering and cursor progress
before changing or rolling back the publication read mode.

### Durable completion and recovery

Use the dedicated host inventory and [backup procedure](server-backups.md) before
changing a deployment. Confirm the private Compose pins, both serving roles,
an independently usable previous image and source, the protected migration
checkpoint and the current verified recovery archive. Stop removal if ownership,
locks, references or health change. The daily lock covers all six workers.
Do not take it away from a live process. Keep Python 3 available to both runners.
Keep the executor origin private and credentials in root-only curl configuration.

Deploy the backward-compatible Convex functions first. The matching web and
renderer builds use the optional fetch fence and the approved-event query's
`fromDate` argument. Verify both roles before installing the runner and its
unit together. For rollback restore the previous runner and unit together,
then the previous web and renderer. Keep compatible validators until all new
callers have drained. Never bypass a lease, clear a provider attempt, or create
a fresh paid run to resolve completion cleanup.

A failed, incomplete or contradictory daily admission exits 75 before worker
dispatch or discovery. Check the admission and queue build before resuming.
Only a consistent completed daily or catch-up run may trigger global cleanup.
Saved-post processing requires the original revision and an active receipt
belonging to that worker. A longer post lease cannot extend a receipt lease.

Validate the complete stored occurrence receipt including generated fields.
The limit is 512,000 UTF-8 bytes and 64 distinct child keys across all states.
Keep blocked evidence intact. A blocked reverse audit at the same topology
epoch needs investigation and a reviewed correction before another pass.
Never trim canonical evidence or bypass the reverse audit to unblock expiry.

The two approved duplicate passes use the Belgrade calendar day and the
status/date index. A non-advancing cursor or an exhausted scan budget blocks
that pass before its first write. Investigate retained historical rows through
the independent expiry checks above. Preserve the receipt and approval gates.

After twelve consecutive transport failures, malformed replies or explicit
deferrals in a lane, the executor reports `retry_exhausted` and exits 75.
The daily unit remains failed until the next start and skips automatic restart
for that code. A valid busy lease can still wait. Check the run and all receipt
states, failed lane, error class, ownership and provider budgets before a
supervised resume. A completed run can have outstanding cleanup. Daily admission
can skip its executor, so verify the next global cleanup or separately authorize
a supervised retry for that same run. Check the discovery pass independently.

New daily and catch-up durable runs admit up to 1000 unique profiles. Their
frozen provider budget is 10,000,000 micros ($10), reserving 10,000 micros per
profile. A larger snapshot is rejected before creating a run; it is never
silently truncated. Canary runs retain their separate 16-profile budget.
Already-admitted runs keep their original frozen controls when resumed.

The cron endpoint resolves resumable `cron_active_venues` work before any global
source enumeration. `CRON_INGESTION_RESUMABLE_LOOKBACK_HOURS=168` keeps interrupted
daily jobs recoverable across the 23-hour provider cooldown without extending the
cooldown itself. Persisted job snapshots are reused for each continuation request.
It defaults to `CRON_INGESTION_MAX_STEPS=20` and
`CRON_INGESTION_BATCH_SIZE=64`. Each new scheduled Convex job is bounded to 200
handles so an empty persisted summary stays near 125 KiB instead of the roughly
312 KiB produced by a 500-handle job; this avoids self-hosted Convex `createJob`
user-timeout failures while retaining document-size headroom. The historical
500-handle hard boundary remains so queued and manual jobs are rollout-safe.
The host run derives its total from the complete live active-venue set. The
runner counts each resumed or new job once, scales its request safety allowance
from that live count and the returned chunk size, and continues until every
eligible venue is covered. There is no aggregate venue-count cap;
`CRON_RESULTS_LIMIT=3` and the 23-hour cooldown provide a one-row safety margin over the observed two-post daily burst; cap-saturated windows fail closed without advancing the source boundary.

The default basic-data Actor request is capped at `$0.01`; the absolute per-run hard cap is `$0.04` for explicitly deeper bounded requests. At the current
basic-data result price, 2000 one-post account runs are expected to cost about
`$3.00`; the aggregate configured worst case is `$20`, plus OpenAI usage and the
separate following-discovery Actor cap.

Convex retention cleanup is separate and is not called by VPS cron: events
resume every five minutes, orphaned media every 15 minutes, and ingestion artifacts hourly
at minute 7 UTC. Deploying `convex/crons.ts` installs these native schedules.

## QA Commands

Run deterministic gates before deploying:

```bash
npm run qa:release
```

Run focused checks when touching related areas:

```bash
npm run lint
npm run typecheck
npm run build
npm run qa:dedupe
npm run qa:automerge
npm run qa:extraction
npm run qa:convex-retention-cron
npm run qa:clerk-email-auth
npm run qa:self-hosted-convex-compose
npm run convex:codegen
```

Production deploy verification:

```bash
docker compose --env-file /opt/ig_event/.env.production ps
docker compose --env-file /opt/ig_event/.env.production logs --tail 100 web
curl -fsS http://127.0.0.1:3000/api/health
curl -fsS -I http://127.0.0.1:3000/events
curl -fsS -I https://events.example.com/events

# If using self-hosted Convex overlay:
docker compose --env-file /opt/ig_event/.env.production \
  -f docker-compose.yml \
  -f docker-compose.self-hosted-convex.yml \
  ps
curl -fsS http://127.0.0.1:3210/version
curl -fsS -I https://convex-events.ineedtofeedmyrabbit.com/version
```

Behavioral smoke test:

- `/events` loads and shows approved upcoming events.
- `/calendar` loads.
- Clerk sign-in works on the production domain.
- Admin pages are visible only to `ADMIN_CLERK_USER_IDS`.
- Manual admin scrape reaches Apify and writes to the selected Convex backend
  (Convex Cloud or self-hosted).
- `GET /api/cron/ingest-venues` succeeds with
  `Authorization: Bearer <CRON_SECRET>`.

## Monitoring

Minimum monitoring:

- External uptime check for `https://events.example.com/events`.
- Internal health check for `http://127.0.0.1:3000/api/health`.
- Docker health status from `docker compose ps`.
- Web logs from `docker compose logs --tail 200 web`.
- Cron logs from syslog or systemd timer logs.
- Convex dashboard for function errors, ingestion job writes, and data shape
  (Convex Cloud dashboard or SSH-tunneled self-hosted dashboard on 127.0.0.1:6791).
- Apify dashboard for actor failures, rate limits, and run cost.
- OpenAI dashboard for model usage and spend.
- Clerk dashboard for auth errors and production domain configuration.

Paid Instagram acquisition starts with `basicData`. Each daily batch freezes
`ingestionRuns.dailyWindowStart` once at admission for all eligible profiles.
All get one profile check, six results at most, and recent pins are included.
The cutoff is 24 hours before admission or the previous dispatch if earlier.
New paid requests never extend beyond 48 hours. A recovered dataset uses its
accepted cutoff. The old `APIFY_DAILY_PINNED_HANDLES` setting is ignored and
can be removed. No change to the timer or existing paid budgets is needed.
Manual, canary and catch-up Apify requests retain their 24-hour ceiling with
`skipPinnedPosts=true`. Older `CRON_DAYS_BACK`, manual `daysBack`,
`noAgeCutoff` and stale detailed-data/pinned-post environment overrides cannot
widen this paid boundary. Existing dataset imports and saved-source replay are
the way to process historical data without starting another paid actor.

Daily Instagram results distinguish an explicitly restricted profile from a
private profile. When the actor omits the requested URL for a missing account,
the username and returned profile URL must both match. An empty result with
request errors remains unverified, even when the actor finishes successfully.
These outcomes do not advance coverage or trigger another paid request.
Historical receipts keep their original labels.

Instagram profile ingestion accepts the original author and explicit matches in
`coauthorProducers[].username`. Tags and caption mentions do not qualify.
The first tracked author to save a shared post retains its processing receipt.
Other authors skip that same post ID and canonical URL and process their other
posts. The normal event validation, duplicate checks and publication rules apply.

Details are requested only for fresh author-verified rows missing required
fields or complete carousel children. The logical scrape ceiling defaults to
$0.01 and covers both phases. A settled basic-run receipt must establish the
remaining allowance before a detailed run starts; at least $0.005 must remain.
Unknown billing data, insufficient allowance or incomplete carousel details
fail the scrape without advancing its source checkpoint. Investigate the
failure and its run receipts before retrying. The shared lease deadline remains
in force through polling, billing settlement and detailed data reads. See
`docs/instagram-image-coverage.md` and `npm run qa:apify-recent-media`.

Operational checks:

```bash
docker compose --env-file /opt/ig_event/.env.production ps
docker compose --env-file /opt/ig_event/.env.production logs --tail 200 web
curl -fsS http://127.0.0.1:3000/api/health
```

Alert on:

- Health endpoint failures.
- Repeated container restarts.
- Cron ingestion failures or missing daily runs.
- Apify quota or actor failures.
- OpenAI quota, auth, or rate-limit failures.
- Convex function errors.

## Rollback

Keep rollback boring:

```bash
cd /opt/ig_event/app
git fetch origin
git checkout <known-good-sha>
docker compose --env-file /opt/ig_event/.env.production up -d --build
docker compose --env-file /opt/ig_event/.env.production logs --tail 100 web
curl -fsS http://127.0.0.1:3000/api/health
```

If Convex schema/functions were deployed and need rollback, first determine whether
the venue-handle backfill ran. If it did, do not deploy a schema that omits
`normalizedInstagramHandle` until the reverse migration above verifies zero
retained fields. A web-only rollback may retain the additive backend. Otherwise,
deploy the matching Convex code from the known-good commit with the same
production deploy key. Avoid manual production data edits unless a specific
recovery plan exists.

## Rollback

Web app rollback:

```bash
cd /opt/ig_event/app
git fetch origin
git checkout <known-good-commit>
docker compose --env-file /opt/ig_event/.env.production up -d --build
curl -fsS http://127.0.0.1:3000/api/health
```

If only env changed, restore the previous `/opt/ig_event/.env.production`, then
restart:

```bash
docker compose --env-file /opt/ig_event/.env.production up -d
```

If a Convex deploy caused the issue, a web-only rollback should retain the additive
backend. For an exact backend rollback after handle normalization, first run the
bounded `--rollback` preview/apply procedure above and verify zero retained fields;
then redeploy the last known good code with the same Convex deployment target:

```bash
git checkout <known-good-commit>
CONVEX_DEPLOY_KEY=<deploy-key> npx convex deploy -y --typecheck disable --codegen enable --env-file .env.production
```

After rollback, verify public pages, admin auth, health, and one read from
Convex. Avoid re-running full ingestion until the rollback is confirmed.

## Known Blockers and Risks

- `npm run qa:release` includes `npm run build`; a build failure or timeout is a
  release blocker.
- The Docker build also runs `npm run lint`, `npm run typecheck`, and
  `npm run build`, so verify image builds with the same public env values used in
  production.
- Vercel Cron does not run after moving the app to a VPS. Host cron or a systemd
  timer must be installed before relying on scheduled ingestion.
- Build-time public env values must match production runtime values. Rebuild the
  image when `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` or `NEXT_PUBLIC_CONVEX_URL`
  changes.
- Production admin routes fail closed if Clerk env vars are missing. This is
  expected and safer than exposing admin APIs.
- Self-hosted Convex removes Convex Cloud quotas but adds VPS storage, backup,
  upgrade, and monitoring responsibilities. Do not expose the self-hosted
  dashboard publicly without VPN/Tailscale or reverse-proxy auth.
- Replacing Convex with another database is still a separate migration and not
  part of the self-hosted Convex overlay.

### Promoter profiles

Use the `promoter` venue type for organizer accounts that do not represent a
fixed physical location. Address, map coordinates and weekly opening hours are
not applicable; hours enrichment and missing-data reports skip these profiles.
Changing a profile to promoter preserves its stored source facts and scraping
activation. Ingestion uses the existing promoter role, and events still require
their actual host venue rather than the organizer's address or opening hours.
The venue table supports filtering and sorting each data column; bulk type
changes use the same classification rules as individual edits.

### Programme and visitor review

Use `/admin/programme` to review retained announcements by date and original
source. The four queues cover publication holds, missing starts, possible
duplicates and change notices. A notice can describe an earlier cancelled
performance and a valid replacement in the same caption. Verify the specific
day, venue, room, act, package, and performance time before taking action.
Doors, reservation deadlines and venue closing times do not establish a start.
These reads do not initiate scraping, paid model calls or hours refreshes.

For two independent announcements by the same venue, the service can check
`programmeReview:preview` with a versioned choice containing id, version,
supportId, supportVersion and kind (`start` or `duplicate`). After verifying both
originals, use the identical choice and checkedBothNotices=true with
`programmeReview:confirm` through the existing authenticated service client.
Pass reviewedPrice only for a separately checked exact price from the second
notice, or the advertised lower bound of the retained listing on a merge.
Preview again if a version changes. Verify the public calendar, both links,
saved references and audit entries after a merge. Original occurrences stay
intact. The supplemental start is suppressed if its source changes.

Use `/admin/reports` to review visitor corrections. Verify evidence independently
and apply corrections in moderation before closing a report. A resolution note
does not change the underlying event or venue. Saved listings compare public
facts captured at save time when the visitor opens Saved. Older saves can lack
a comparison snapshot. No notification provider or additional scheduler is
required.

## Update pedestrian routing

The separate `eventzeka-walking` Compose project uses a private Docker peer
on the `eventzeka` network. No host port or database credentials are needed.
Use a dated Serbia extract listed by [Geofabrik](https://download.geofabrik.de/europe/serbia.html).
On the VPS, run `bash ops/vps/prepare-walking-graph.sh YYMMDD` from a release
source directory. The script checks for disk and memory headroom and stages
a new foot graph in `/opt/eventzeka/data/walking/serbia-YYMMDD`. A failure
leaves the working directory for inspection. The active graph stays in use.

Keep the previous graph and Compose file for rollback. After the build,
install `docker-compose.walking.yml` in `/opt/eventzeka/data/walking`.
From that directory, verify the new graph has a `ready` file, then run
`ln -s serbia-YYMMDD current.next && mv -Tf current.next current` and
`docker compose -f docker-compose.walking.yml up -d --force-recreate --wait`.
Check that `eventzeka-foot` is healthy and use Planer to check a route across
the Sava. To revert, restore the previous Compose file, point the symlink
back to the previous graph and repeat the Compose command. Keep graph
updates separate from application releases.
