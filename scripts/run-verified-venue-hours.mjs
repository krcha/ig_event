import { refresh } from "./verified-venue-hours-job.mjs";

const paid = process.argv[2] === "--paid-apply";
if (process.argv.length !== (paid ? 3 : 2) || !process.env.CRON_SECRET || !process.env.NEXT_PUBLIC_CONVEX_URL ||
    (paid && !process.env.APIFY_API_TOKEN)) throw new Error("Missing runtime configuration");
try {
  console.log(JSON.stringify({ complete: true, paid, ...await refresh({ paid }) }));
} catch {
  console.error("Venue verification failed. Inspect the private run receipt before recovery.");
  process.exitCode = 1;
}
