# EventZeka operations

## Content and opening hours

- Daily Instagram health distinguishes completion from coverage. Check account outcomes before replaying a failed job. Read retries reuse accepted runs. Avoid submitting another paid actor start on a timeout with unknown acceptance.
- Convex reviews future approved events still waiting for venue, occurrence or canonical evidence at minute 37 each hour. Each hourly pass prioritizes today's events, recent event edits and unresolved venues after directory changes. Other rows rotate through twelve hourly runs. Pages contain at most eight rows. Each write checks the row revision and publication evidence again. Conflicts and ambiguous matches stay withheld. Use the existing editorial process for disputed, cancelled or rescheduled events.
- Event details use up to four bound sources. A similar title alone cannot justify an automatic merge. Keep the original source evidence.
- Manual and Google schedules stay valid until explicitly changed. Neither is selected for automatic refresh. Explicit closures take precedence. Promoters do not need schedules. For event-only spaces, Compass needs a confirmed programme interval. Keep the paid venue refresh timer disabled. Compass checks the arrival time and remaining visit duration.

## Self-hosted services

Install the three production Python files under /usr/local/lib/eventzeka and the corresponding service and timer pairs from ops/systemd under /etc/systemd/system. Run systemd-analyze verify before enabling the timers. Keep /var/lib/eventzeka-watch private to root. Bind its public subdirectory read-only into the web container at EVENTZEKA_STATUS_DIR and its usage subdirectory read-write at EVENTZEKA_USAGE_DIR. Only the web application UID needs to write usage files.

- eventzeka-watch checks services, systemd jobs, disk, RAM and load every ten minutes. Hourly read-only provider checks cover Graph publishing and Apify account charges. The admin page shows warnings and daily totals in Belgrade time. Application token estimates start when metering is installed, omit tool fees and mark unsupported billing as incomplete. Never record prompts or tokens from credentials.
- eventzeka-recovery verifies the newest private full archive on Sundays at 02:15 Belgrade time. It checks checksums, extracts the two databases and workflow list into an isolated temporary directory, then checks SQLite integrity, essential tables and workflow IDs. It never stops production. Follow [the backup runbook](server-backups.md) to create a fresh full archive. The test does not create one or boot a second production stack.
- After each healthy rollout run `python3 -B /usr/local/lib/eventzeka/retire_releases.py --register FULL_GIT_SHA` once. Without arguments the script reports eligible releases. At 05:45 Belgrade time eventzeka-retire checks the archive age, restore receipt, container references, release hashes and image labels. It protects active images and two prior registered versions. Only verified unchanged releases older than seven days are eligible. It does not prune backups, volumes or unregistered files.

Review failures with systemctl status and the corresponding journal. For rollback, retain the previous private Compose file, proxy routes, source tree and tagged image. Verify the previous image and backend compatibility before switching traffic back. Never restore data over a live database to roll back a web release.
