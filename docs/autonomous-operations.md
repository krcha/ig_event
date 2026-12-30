# EventZeka operations

## Content and opening hours

- Daily Instagram health distinguishes completion from coverage. Check account outcomes before replaying a failed job. Read retries reuse accepted runs. Avoid submitting another paid actor start on a timeout with unknown acceptance.
- Convex reviews future approved events still waiting for venue, occurrence or canonical evidence at minute 37 each hour. Each hourly pass prioritizes today's events, recent event edits and unresolved venues after directory changes. Other rows rotate through twelve hourly runs. Pages contain at most eight rows. Each write checks the row revision and publication evidence again. Conflicts and ambiguous matches stay withheld. Use the existing editorial process for disputed, cancelled or rescheduled events.
- Event details use up to four bound sources. Ticket sellers appear as text unless a specific supported ticket URL is present. Separate prices on a shared poster require complete, distinct session evidence. Instrument credits retain the original performer identities.
- A verified owner can identify its own room in a shared complex only when the account, address, explicit venue claim and self-identification in the saved post agree. The name of the complex stays out of the global alias list.
- For a programme with an incomplete receipt, use the service preview and review the returned rows before applying its digest. A unique performance can have a time omitted by one source. The service checks the original row, dated title, venue, performers and existing listing. The hourly job keeps the stricter time match. Conflicting times and competing sessions require review.
- Each repair checks previously published listings and only releases the selected date. Other held dates on the same programme need their own preview and duplicate check, even when the shared receipt is complete. This bounds the amount read per transaction. The existing hourly sweep also revisits those dates.
- Use a reviewed postponement notice with the original listing and verified replacement date to withdraw an obsolete slot. The hold preserves its evidence and does not create the replacement event. Check the new listing independently.
- Manual, Google and OpenStreetMap schedules stay valid until explicitly changed. Saved schedules are excluded from automatic refresh. Explicit closures take precedence. Promoters do not need schedules. For event-only spaces, Compass needs a confirmed programme interval. Keep the paid venue refresh timer disabled. Compass checks the arrival time and remaining visit duration.

## Self-hosted services

Install the three production Python files under /usr/local/lib/eventzeka and the corresponding service and timer pairs from ops/systemd under /etc/systemd/system. Run systemd-analyze verify before enabling the timers. Keep /var/lib/eventzeka-watch private to root. Bind its public subdirectory read-only into the web container at EVENTZEKA_STATUS_DIR and its usage subdirectory read-write at EVENTZEKA_USAGE_DIR. Only the web application UID needs to write usage files.

- eventzeka-watch checks services, systemd jobs, disk, RAM and load every ten minutes. Hourly read-only provider checks cover Graph publishing and Apify account charges. The admin page shows warnings and daily totals in Belgrade time. Application token estimates start when metering is installed, omit tool fees and mark unsupported billing as incomplete. Never record prompts or tokens from credentials.
- eventzeka-recovery verifies the newest private full archive on Sundays at 02:15 Belgrade time. It checks checksums, extracts the two databases and workflow list into an isolated temporary directory, then checks SQLite integrity, essential tables and workflow IDs. It never stops production. Follow [the backup runbook](server-backups.md) to create a fresh full archive. The test does not create one or boot a second production stack.
- After each healthy rollout run `python3 -B /usr/local/lib/eventzeka/retire_releases.py --register FULL_GIT_SHA` once. Without arguments the script reports eligible releases. At 05:45 Belgrade time eventzeka-retire checks the archive age, restore receipt, container references, release hashes and image labels. It protects active images and two prior registered versions. Only verified unchanged releases older than seven days are eligible. It does not prune backups, volumes or unregistered files.

Review failures with systemctl status and the corresponding journal. For rollback, retain the previous private Compose file, proxy routes, source tree and tagged image. Verify the previous image and backend compatibility before switching traffic back. Never restore data over a live database to roll back a web release.

## Dedicated VPS resource policy

The production host uses cgroup v2 with the Docker systemd driver. Install
`ops/systemd/system-eventzeka{web,social}.slice` under `/etc/systemd/system`.
Set `cgroup_parent` on the web and social services in the private manifest
to `system-eventzekaweb.slice` and `system-eventzekasocial.slice` respectively.
Keep both units in the recovery inventory. Verify the assigned process groups
and the values in `/sys/fs/cgroup/system.slice/<unit>/` in a canary before
activating a release. The 2560 and 2048 MiB thresholds initiate reclaim under
memory pressure. CPU weights 120 and 50 favor web requests during contention.
Both services can burst. Check `memory.events`, render time and public latency
before tuning these values. Database and scheduler settings remain separate.

Install the eventzeka-build-cache service and timer under `/etc/systemd/system`,
reload systemd and enable the timer. It targets the dedicated host's default
builder on Thursday and Sunday at 04:45 Belgrade time. It only selects regular
cache records unused for seven days and reserves 4 GB. It skips a busy backup
or release lock. Keep this policy separate from registered release retirement.

Install `ops/systemd/70-eventzeka-budget.conf` under
`/etc/systemd/journald.conf.d/`. The system journal targets 2 GiB and 30 days
with 10 GiB of free space reserved. Docker logs rotate independently.
