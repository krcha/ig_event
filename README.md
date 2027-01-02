# Event Zeka

Event Zeka is a Next.js app for turning Instagram venue activity into a moderated,
public Belgrade nightlife calendar. The repository and infrastructure retain the
internal `ig_event` identifier while the public product brand is Event Zeka. It
scrapes venue profiles, extracts event details with AI, stores records in Convex,
gives admins a moderation workflow, and publishes approved events to public list
and calendar views.

## Start Here For Handoff

If you are another AI or engineer receiving only this GitHub repository, read in
this order:

1. [INSTRUCTIONS.md](INSTRUCTIONS.md) - operating instructions, guardrails, and
   exact verification commands.
2. [DEVELOPMENT_PLAN.md](DEVELOPMENT_PLAN.md) - product direction, current
   stabilization status, and next milestones.
3. [docs/ai-handoff.md](docs/ai-handoff.md) - architecture narrative, service
   boundaries, risks, and next recommended work.
4. [docs/architecture.md](docs/architecture.md) - compact runtime and data-flow
   overview.
5. [docs/operations-runbook.md](docs/operations-runbook.md) - local setup,
   deployment, cron, QA, monitoring, and rollback.
6. [docs/vps-self-hosting.md](docs/vps-self-hosting.md) - cheapest VPS path and
   financial tradeoffs.

Current deployment supports two Convex modes: hosted Convex Cloud, or
self-hosted Convex running on the same VPS/Compose project as the Next.js app.
Clerk, OpenAI, and Apify remain managed services unless a separate migration plan
explicitly replaces them.

## What The App Does

- Public event discovery at `/events`
- Monthly browsing at `/calendar`
- Day-selectable event map at `/map`
- Legacy `/venues` links redirect to `/map` and retain selected dates
- Public venue directory at `/venues/directory`
- Event details at `/events/[eventId]`
- Admin moderation at `/admin`
- Automatic hold diagnostics, certified venue/conflict repairs, cached source
  recovery, and an optional budgeted poster reread worker. See the
  [operations runbook](docs/operations-runbook.md) for activation and safeguards.
- Scrape controls and ingestion job status at `/admin/scraper`
- Venue management at `/admin/venues`
- Owner-only visitor analytics at `/admin/analytics`; see
  [setup and metric definitions](docs/visitor-analytics.md)
- Cron ingestion at `/api/cron/ingest-venues`
- Health check at `/api/health`

Calendar event rows open an inline Instagram-style preview when their title,
time or row is clicked. Only one post stays open; clicking the same row closes
it. Images and original captions load on demand, with a compact uncropped
poster and expandable text. A generated description is labeled separately if
the original caption is unavailable. Venue links and saved-event actions remain
independent, and the original Instagram post and full event details stay linked.

The event map uses confirmed venue latitude/longitude. Add both coordinates in
`/admin/venues` to place a venue on the map; events without coordinates remain
visible in the day's lineup under "Location not mapped". The map uses the
existing approved public calendar and Belgrade's nightlife-day rollover.

The calendar, Discover and map share one [Open now filter](docs/open-now-nightlife-2026-10-21.md).
It is on by default for the current outing at all hours. From 23:31 to 01:00
in `Europe/Belgrade`, known closing and end times must be later than 01:00.
At other times, the first known closing or event end removes the listing. Eligible listings
with missing hours or incomplete times carry the label `Proveri satnicu`.

Public discovery uses four primary event categories: Zurke, Live music,
Kultura, and Ostalo. Ostalo includes social and after-work gatherings,
workshops, quizzes, and tastings.
Each event has one primary category plus source-supported genre and
activity tags. See [event categories](docs/event-categories.md) for classification
and compatibility rules.

## Stack

- Next.js 15 App Router + React 19 + TypeScript
- Tailwind CSS
- Convex for data, functions, generated types, and scheduled cleanup (hosted
  Convex Cloud or self-hosted Convex via Docker Compose overlay)
- Clerk for admin authentication
- OpenAI Responses API for extraction and approved-event review
- Apify Instagram actor for scraping
- Docker Compose for the low-complexity VPS deployment path

## System Shape

```text
Public user/admin browser
  -> Next.js app routes and API routes
  -> Convex backend for events, venues, users, scraped posts, jobs
     (Convex Cloud or self-hosted convex-backend container)
  -> Apify for Instagram post scraping
  -> OpenAI for structured event extraction and duplicate review
  -> Clerk for authentication
```

Docker support can run only the Next.js web process, or it can run the web app
plus self-hosted Convex using `docker-compose.self-hosted-convex.yml`. The
self-hosted Convex path still keeps Clerk, OpenAI, and Apify managed.

## Local Setup

```bash
npm install
cp .env.example .env.local
npm run dev
```

If Convex is not connected yet, run one of the following:

```bash
# Cloud or local development deployment
npx convex dev

# Self-hosted backend in the same Docker Compose project as the app
npx convex deploy -y --typecheck disable --codegen enable --env-file .env.production
```

Then generate Convex types:

```bash
npm run convex:codegen
```

## Environment Variables

Copy `.env.example` to `.env.local` for development or
`.env.production.example` to `.env.production` for Docker/VPS deployment.

```env
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=
CLERK_SECRET_KEY=
CLERK_JWT_ISSUER_DOMAIN=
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
INGESTION_POST_STEP_LIMIT=8
SCRAPED_POST_PAGE_SIZE=25
OPENAI_VISION_MODEL=gpt-6-luna
OPENAI_REVIEW_MODEL=gpt-6-luna
CRON_SECRET=
CRON_RESULTS_LIMIT=3
CRON_DAYS_BACK=1
CRON_INGESTION_MAX_STEPS=20
CRON_MAX_HANDLES_PER_RUN=2000
CRON_FULL_SCRAPE_COOLDOWN_HOURS=23
EVENTS_TIMEZONE=Europe/Belgrade
APP_BIND=127.0.0.1
APP_PORT=3000
```

Notes:

- `NEXT_PUBLIC_CONVEX_URL` and `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` are public
  build-time values for browser bundles. Rebuild Docker images if they change.
  For self-hosted Convex, `NEXT_PUBLIC_CONVEX_URL` must be the public HTTPS
  backend URL reachable by browsers, not Docker DNS such as
  `http://convex-backend:3210`.
- `NEXT_PUBLIC_CLERK_SIGN_IN_URL`, `NEXT_PUBLIC_CLERK_SIGN_UP_URL`, and the
  fallback redirect URLs point Clerk at the in-app `/sign-in` and `/sign-up`
  pages and send successful default sign-ins back to `/`.
- `CLERK_AUTHORIZED_PARTIES` should include the canonical
  `https://eventzeka.com` origin and the retained legacy
  `https://events.ineedtofeedmyrabbit.com` origin so Clerk middleware accepts
  both public entry points while rejecting unrelated parties. The
  `https://www.eventzeka.com` alias redirects permanently to the apex before
  Clerk-backed routes run.
- The in-app auth pages use custom Clerk email/password sign-in and sign-up
  forms with email-code verification, including an additional email code when
  Clerk requires a second factor after password sign-in or password recovery.
  The sign-in attempt is preserved while verifying or resending that code;
  admin authorization is checked after the session is activated.
  They intentionally avoid Clerk's generic
  social provider picker so disabled or unconfigured OAuth providers cannot be
  launched from the app UI.
- `CRON_SECRET` protects the cron ingestion route when set. Set it in
  production.
- Production runs the durable daily timer at 09:00 Europe/Belgrade. Every
  eligible profile gets the same daily window, including fresh pins, with
  up to six posts. Following-list refresh runs separately. Keep the legacy
  `/api/cron/ingest-venues` schedule disabled alongside this timer.
- Daily ingestion reserves `$0.01` per account with a `$10` aggregate ceiling
  for up to 1,000 profiles. Only unused daily funds may supplement a verified
  detail shortfall. OpenAI and following discovery have separate budgets.
- `EVENTS_TIMEZONE` controls local event-day handling.
- `ADMIN_CLERK_USER_IDS` is a comma- or space-separated allowlist for admin
  pages and `/api/admin/*`.
- Local development can run without Clerk keys. In production, `/admin` and
  `/api/admin/*` fail closed unless both Clerk keys are configured; when Clerk
  is configured, the admin allowlist must also be populated.
- Do not put deploy-only secrets such as `CONVEX_DEPLOY_KEYS` into the runtime
  env unless the server is actually deploying Convex. For the self-hosted path,
  `CONVEX_SELF_HOSTED_ADMIN_KEY` is also a deploy/import secret and must stay out
  of git.
- Full self-hosted Convex operations live in
  [docs/self-hosted-convex.md](docs/self-hosted-convex.md).

## Useful Scripts

```bash
npm run dev
npm run build
npm run start
npm run lint
npm run typecheck
npm run qa:repo-hygiene
npm run qa:dedupe
npm run qa:automerge
npm run qa:master-review
npm run qa:extraction
npm run qa:event-categories
npm run qa:ingestion-triage
npm run qa:clerk-email-auth
npm run qa:release
npm run qa:self-hosted-convex-compose
npm run convex:codegen
```

`qa:release` runs the deterministic release gate used by CI: repository hygiene,
lint, typecheck, `next build`, dedupe QA, automerge QA, extraction QA, venue
taxonomy and event-category QA, public search/sort/mobile QA, Apify cost-control QA,
follow-discovery QA, Convex retention-cron QA, and Clerk email auth QA.

`npm run build` is a normal release requirement. Treat any build failure or
timeout as a release blocker before production rollout.

## Core Workflows

Ingestion:

1. Admin or cron starts an ingestion job.
2. Active venues are loaded from Convex.
3. Apify starts with basic data. Daily ingestion covers the previous day,
   extending the shared cutoff to the previous batch start if delayed, up
   to 48 hours. Duplicate post links are collapsed before targeted details
   are requested for verified fresh posts missing fields or carousel slides.
4. OpenAI extracts structured event data from captions/images.
5. Ingestion auto-approves source-confirmed, unique events without a confidence cutoff. Scores remain informational, including low or missing scores. Evidence may come from a coherent persisted caption or the verified poster/caption extraction contract; the Convex write boundary independently checks the persisted source and exact public event payload. Non-events and proven duplicates are excluded. Missing optional details do not invalidate a real dated event: unknown start time may publish as `TBD`, and unavailable images may use verified caption evidence. Unreadable dates, materially contradictory source evidence, unresolved occurrence/venue identity, and uncertain duplicate matches still need resolution. Moderation status alone does not bypass publication or source-integrity checks.
6. Each analyzed Instagram post schedules a bounded reconciliation of its satisfied occurrences. An independently verified venue, day and performance are required. Separate rooms, repeated sessions, non-events and unresolved conflicts stay separate. The latest explicit start and ticket price win independently by Instagram publication time. Missing values leave earlier evidence intact.
7. The published event keeps its ID. A duplicate stays attached as a hidden source, with saved references moved to the published event. Public cards recheck the contributing post revisions. The audit records the evidence used for each decision. Only a uniquely targeted, newer notice from the venue or original organizer can withdraw a listing. A correction notice on its own cannot create an event.
8. The existing exact-match cleanup remains available for unlinked, independently published copies. For read-only diagnostics use the internal functions `internal/programmeSync:preview` and `internal/programmeSync:previewNotice` with exact versions. The corresponding mutations re-evaluate the evidence in the write transaction.
9. Printed lists such as `2. i 3. januar` bind each extracted row to its own date. A conflict about another printed row can clear only when its date or posting-day reference is independently established. Different auditoriums on the venue's own repertoire may host separate performances.
10. A street name can corroborate one published programme at the same start when the city, venue address, promoter and named bill or verified supporting post all agree. This process never registers a street as an alias. Verbatim double posts with conflicting performer credits retain only the confirmed credits.
11. A venue post previously marked as a canonical duplicate can supply a literal start, ticket price or performer credit. It needs a single dated row, an exact title or headliner, and a matching caption and venue. The event keeps the post version and fingerprint in its audit history. A new approval also checks the six most recent later posts per authorized account to catch corrections that finished processing first.
    An edit limited to spacing or a conjunction in ticket instructions can confirm a duplicate when both source versions, one complete receipt, and the published venue, title, date and time agree. That copy is a reference only. Its unverified cast or prices cannot change the published listing.
    An unnamed night in a venue calendar may gain a name and start from a later explicit dedication to that act. It must be the venue's only listing and printed slot for that day, with the same owner and reservations number, no other bill or room, and a confirmed start. A changed source invalidates its details.
12. For a historical source that lost one date during parsing, run `internal/listedProgramme:preview` with the current event, receipt and source versions and the replay plan from the cached extraction. `internal/listedProgramme:restore` accepts only one missing upcoming day with identical venue, title, artists and time throughout the printed list. Supply the existing public target when linking a second announcement. The transaction preserves existing keys and rolls back if it cannot verify publication or the link.

Moderation:

1. Admin reviews pending events in `/admin`.
2. Admin approves, rejects, removes, or bulk-moderates records.
3. Approved events become visible on `/events` and `/calendar`.

Deployment:

1. The primary site at `eventzeka.com` runs in Docker on the VPS. The
   `main` branch also deploys the public app to `ig-event.vercel.app`.
   Both read the same public Convex data. Browser storage
   for guest saves is separate per origin. Clerk sessions, admin pages,
   video rendering and recovery jobs stay on the primary host. Vercel forwards
   validated walking, shared plan, report and analytics requests to the
   primary site without forwarding user credentials or raw IP headers.
   Run `npm run qa:framework-compat` to check the 300-second Hobby limit.
2. Vercel Cron is intentionally disabled in `vercel.json`. The VPS uses
   [systemd timers](docs/vps-migration-2026-10-31.md#schedulers) for ingestion
   and following discovery.
3. Convex can stay on Convex Cloud, or run self-hosted in the same Compose stack
   with `docker-compose.self-hosted-convex.yml`.
4. Convex functions still deploy separately through Convex tooling, targeting
   either the cloud deployment or `CONVEX_SELF_HOSTED_URL`.

### Keeping production aligned

Use the full commit ID from `origin/main` for both web builds and the Convex
function bundle. Verify the GitHub release checks for that commit, apply
backwards-compatible functions first and promote the matching VPS image only
after its smoke tests pass. Never edit a running checkout. Keep scheduled work
on the primary host. When Vercel and the VPS have both finished, run
`npm run verify:production`. It compares both public health responses to the
current remote branch and exits with an error on missing or different revisions.
It checks web versions only. Separately verify the Convex deployment receipt
and compare public results for the same date across both origins.

The database engine uses upstream release digests independent of the app
commit. Follow the [self-hosted upgrade steps](docs/self-hosted-convex.md#upgrade)
when those digests change.

## Repository Map

```text
app/                  Next.js pages, API routes, auth/admin/public surfaces
components/           UI components for admin, events, calendar, navigation
convex/               Convex schema, queries, mutations, crons, generated types
lib/ai/               OpenAI prompts, extraction, image preparation, review
lib/events/           public event helpers, dedupe, retention, automerge
lib/pipeline/         Instagram ingestion, venue normalization, job execution
lib/scraper/          Apify Instagram scraper adapter and output normalization
scripts/              deterministic QA and release gate scripts
docs/                 handoff, operations, deployment, and cost documentation
```

## Current State

Completed stabilization work includes:

- Conservative source-grounded auto-approval for Instagram-derived candidates, with fail-closed model/image-only and maintenance QA coverage.
- Future-relative approved-event automerge QA.
- Queued ingestion batch-size fix for full-scrape jobs.
- Admin scraper dashboard copy aligned with approved/pending/quota/automerge
  behavior.
- Production admin routes fail closed when Clerk is missing.
- Docker/Compose health-check deployment path for the web app.
- Optional self-hosted Convex Compose overlay and runbook for moving Convex off
  Convex Cloud while keeping the Convex API/data model.
- GitHub Actions release gate via `npm run qa:release`, including `next build`.

Remaining high-priority follow-up:

- Verify Docker image build in CI or a clean shell with production public env
  values.
- Add production smoke checks after build/startup are stable.

## Handoff Prompt

For another AI, use:

```text
You are taking over the Event Zeka repo. Read README.md, INSTRUCTIONS.md,
DEVELOPMENT_PLAN.md, docs/ai-handoff.md, docs/architecture.md,
docs/operations-runbook.md, docs/vps-self-hosting.md, and
docs/self-hosted-convex.md first. Convex can run hosted or self-hosted through
the Compose overlay; do not replace Clerk, OpenAI, or Apify unless explicitly
asked. Preserve behavior, run npm run qa:release after changes, and treat any
next build failure or timeout as a release blocker.
```
