import { spawn } from "node:child_process";
import process from "node:process";

const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MULTIPLIER = 10;

const checks = [
  { script: "qa:repo-hygiene", timeoutMs: 30_000 },
  { script: "lint", timeoutMs: 120_000 },
  { script: "typecheck", timeoutMs: 180_000 },
  { script: "qa:framework-compat", timeoutMs: 60_000 },
  { script: "qa:locale-routing", timeoutMs: 60_000 },
  { script: "qa:i18n-account-navigation", timeoutMs: 60_000 },
  { script: "qa:i18n-public", timeoutMs: 60_000 },
  { script: "qa:i18n-seo", timeoutMs: 60_000 },
  { script: "build", timeoutMs: 1_200_000 },
  { script: "qa:dedupe", timeoutMs: 60_000 },
  { script: "qa:source-details", timeoutMs: 60_000 },
  { script: "qa:programme-review", nodeScript: "scripts/qa-programme-review.mjs", timeoutMs: 60_000 },
  { script: "qa:visitor-reports", nodeScript: "scripts/qa-visitor-reports.mjs", timeoutMs: 60_000 },
  { script: "qa:runtime-watch", nodeScript: "scripts/qa-runtime-watch.mjs", timeoutMs: 60_000 },
  { script: "qa:automerge", timeoutMs: 60_000 },
  { script: "qa:master-review", timeoutMs: 60_000 },
  { script: "qa:extraction", timeoutMs: 60_000 },
  { script: "qa:source-calendar-validation", timeoutMs: 60_000 },
  { script: "qa:extraction-quality-regressions", timeoutMs: 60_000 },
  { script: "qa:instagram-image-coverage", timeoutMs: 60_000 },
  { script: "qa:instagram-carousel-inputs", timeoutMs: 60_000 },
  { script: "qa:carousel-media-proof", timeoutMs: 60_000 },
  { script: "qa:carousel-extraction", timeoutMs: 60_000 },
  { script: "qa:instagram-carousel-pipeline", timeoutMs: 60_000 },
  { script: "qa:public-venue-identity", timeoutMs: 60_000 },
  { script: "qa:event-extraction-contract", timeoutMs: 60_000 },
  { script: "qa:pending-source-conflict-reclassification", timeoutMs: 60_000 },
  { script: "qa:focused-source-conflict-review", timeoutMs: 60_000 },
  { script: "qa:focused-source-conflict-ledger", timeoutMs: 60_000 },
  { script: "qa:autonomous-moderation", timeoutMs: 60_000 },
  { script: "qa:autonomous-moderation-route", timeoutMs: 60_000 },
  { script: "qa:definitive-output-recovery", timeoutMs: 60_000 },
  { script: "qa:definitive-output-recovery-executor", timeoutMs: 60_000 },
  { script: "qa:event-evidence-v2-durability", timeoutMs: 60_000 },
  { script: "qa:source-bound-empty-v2-venue-repair", timeoutMs: 60_000 },
  { script: "qa:account-venue-fallback", timeoutMs: 60_000 },
  { script: "qa:sep29-failed-saved-post-recovery", timeoutMs: 60_000 },
  { script: "qa:approved-legacy-venue-repair", timeoutMs: 60_000 },
  { script: "qa:event-time-provenance", timeoutMs: 60_000 },
  { script: "qa:moderation-queue", timeoutMs: 60_000 },
  { script: "qa:moderation-dashboard-data", timeoutMs: 60_000 },
  { script: "qa:moderation-unique-approval", timeoutMs: 60_000 },
  { script: "qa:automatic-unique-approval", timeoutMs: 60_000 },
  { script: "qa:revert-false-cinema-autoapprovals", timeoutMs: 60_000 },
  { script: "qa:moderation-distinct-batch", timeoutMs: 60_000 },
  { script: "qa:moderation-policy-parity", timeoutMs: 60_000 },
  { script: "qa:ingestion-architecture-boundaries", timeoutMs: 60_000 },
  { script: "qa:domain-architecture", timeoutMs: 60_000 },
  { script: "qa:event-version-preconditions", timeoutMs: 60_000 },
  { script: "qa:source-url-canonicalization", timeoutMs: 60_000 },
  { script: "qa:event-source-url-write-boundaries", timeoutMs: 60_000 },
  { script: "qa:source-occurrence-model", timeoutMs: 60_000 },
  { script: "qa:reviewed-receipt-compaction", timeoutMs: 60_000 },
  { script: "qa:reviewed-venue-notices", nodeScript: "scripts/qa-reviewed-venue-notices.mjs", timeoutMs: 60_000 },
  { script: "qa:source-occurrence-epoch-integrity", timeoutMs: 60_000 },
  { script: "qa:source-occurrence-provenance-repository", timeoutMs: 60_000 },
  { script: "qa:source-occurrence-topology-writer-boundary", timeoutMs: 60_000 },
  { script: "qa:event-domain-migrations", timeoutMs: 60_000 },
  { script: "qa:event-domain-rollout-operator", timeoutMs: 60_000 },
  { script: "qa:event-domain-nonapply-receipts", timeoutMs: 60_000 },
  { script: "qa:campaign-lineage-reattestation", timeoutMs: 60_000 },
  { script: "qa:venue-resolver-parity", timeoutMs: 60_000 },
  { script: "qa:venue-resolver-snapshot", timeoutMs: 60_000 },
  { script: "qa:venue-identity-sync", timeoutMs: 60_000 },
  { script: "qa:occurrence-signature-reconciliation", timeoutMs: 60_000 },
  { script: "qa:reconciliation-executor", timeoutMs: 60_000 },
  { script: "qa:reconciliation-full-outcome", timeoutMs: 60_000 },
  { script: "qa:reconciliation-rollout-controls", timeoutMs: 60_000 },
  { script: "qa:reconciliation-provider-boundary", timeoutMs: 60_000 },
  { script: "qa:instagram-occurrences", timeoutMs: 60_000 },
  { script: "qa:occurrence-merge-safety", timeoutMs: 60_000 },
  { script: "qa:reviewed-fold-safety", timeoutMs: 60_000 },
  { script: "qa:reviewed-november-repairs", timeoutMs: 60_000 },
  { script: "qa:reviewed-november-operator", timeoutMs: 60_000 },
  { script: "qa:reviewed-drugstore-november-operator", timeoutMs: 60_000 },
  { script: "qa:reviewed-venue-links-november-operator", timeoutMs: 60_000 },
  { script: "qa:reviewed-vinyl-tavan-split", timeoutMs: 60_000 },
  { script: "qa:reviewed-lika-cached-receipt-recovery", timeoutMs: 60_000 },
  { script: "qa:reviewed-fabrika-dj-night-enrichment", timeoutMs: 60_000 },
  { script: "qa:reviewed-fabrika-program-enrichment", timeoutMs: 60_000 },
  { script: "qa:reviewed-pending-performer-correction", timeoutMs: 60_000 },
  { script: "qa:cross-post-promotion-coalescing", timeoutMs: 60_000 },
  { script: "qa:cross-post-campaign-automerge", timeoutMs: 60_000 },
  { script: "qa:ingestion-triage", timeoutMs: 60_000 },
  { script: "qa:venue-types", timeoutMs: 60_000 },
  { script: "qa:event-categories", timeoutMs: 60_000 },
  { script: "qa:event-discovery", nodeScript: "scripts/qa-event-discovery.mjs", timeoutMs: 60_000 },
  { script: "qa:performer-registry", nodeScript: "scripts/qa-performer-registry.mjs", timeoutMs: 60_000 },
  { script: "qa:performer-genre-research", nodeScript: "scripts/qa-performer-genre-research.mjs", timeoutMs: 60_000 },
  { script: "qa:venue-lifecycle", timeoutMs: 60_000 },
  { script: "qa:venue-bulk-edit", nodeScript: "scripts/qa-venue-bulk-edit.mjs", timeoutMs: 60_000 },
  { script: "qa:venue-table", nodeScript: "scripts/qa-venue-table.mjs", timeoutMs: 60_000 },
  { script: "qa:promoter-backend", nodeScript: "scripts/qa-promoter-backend.mjs", timeoutMs: 60_000 },
  { script: "qa:venue-hours", timeoutMs: 60_000 },
  { script: "qa:venue-hours-backfill", timeoutMs: 60_000 },
  { script: "qa:verified-hours", timeoutMs: 60_000 },
  { script: "qa:reviewed-venue-details", nodeScript: "scripts/qa-reviewed-venue-details.mjs", timeoutMs: 60_000 },
  { script: "qa:reviewed-venue-hours-rollback", nodeScript: "scripts/qa-reviewed-venue-hours-rollback.mjs", timeoutMs: 60_000 },
  { script: "qa:venue-open-now", timeoutMs: 60_000 },
  { script: "qa:google-hours", timeoutMs: 60_000 },
  { script: "qa:public-search", timeoutMs: 60_000 },
  { script: "qa:public-sort", timeoutMs: 60_000 },
  { script: "qa:travel", timeoutMs: 60_000 },
  { script: "qa:music-genre-relations", timeoutMs: 60_000 },
  { script: "qa:venue-music-profile", timeoutMs: 60_000 },
  { script: "qa:public-performance", timeoutMs: 60_000 },
  { script: "qa:calendar-navigation-performance", timeoutMs: 60_000 },
  { script: "qa:json-compression", timeoutMs: 60_000 },
  { script: "qa:public-query-pressure", timeoutMs: 60_000 },
  { script: "qa:request-path-bounds", timeoutMs: 60_000 },
  { script: "qa:public-pagination-integrity", timeoutMs: 60_000 },
  { script: "qa:publication-policy", timeoutMs: 60_000 },
  { script: "qa:publication-cutover", timeoutMs: 60_000 },
  { script: "qa:public-grounding-surfaces", timeoutMs: 60_000 },
  { script: "qa:mobile-calendar", timeoutMs: 60_000 },
  { script: "qa:mobile-week", timeoutMs: 60_000 },
  { script: "qa:public-event-post", nodeScript: "scripts/qa-public-event-post.mjs", timeoutMs: 60_000 },
  { script: "qa:calendar-event-preview", nodeScript: "scripts/qa-calendar-event-preview.mjs", timeoutMs: 60_000 },
  { script: "qa:calendar-time-bands", timeoutMs: 60_000 },
  { script: "qa:guest-saves-and-virtualization", timeoutMs: 60_000 },
  { script: "qa:event-map", timeoutMs: 60_000 },
  { script: "qa:event-sessions", timeoutMs: 60_000 },
  { script: "qa:venue-coordinates", timeoutMs: 60_000 },
  { script: "qa:reviewed-venue-map", timeoutMs: 60_000 },
  { script: "qa:app-toolbar", timeoutMs: 60_000 },
  { script: "qa:install-prompt", timeoutMs: 60_000 },
  { script: "qa:seo", timeoutMs: 60_000 },
  { script: "qa:brand", timeoutMs: 60_000 },
  { script: "qa:discover-feed", timeoutMs: 60_000 },
  { script: "qa:responsive-images", timeoutMs: 60_000 },
  { script: "qa:event-export", timeoutMs: 60_000 },
  { script: "qa:discover-swipe", timeoutMs: 60_000 },
  { script: "qa:discover-layout-and-map-date", timeoutMs: 60_000 },
  { script: "qa:apify", timeoutMs: 120_000 },
  { script: "qa:apify-recent-media", timeoutMs: 60_000 },
  { script: "qa:instaloader", timeoutMs: 60_000 },
  { script: "qa:follow-discovery", timeoutMs: 60_000 },
  { script: "qa:ingestion-durability", timeoutMs: 60_000 },
  { script: "qa:social-carousel", timeoutMs: 60_000 },
  { script: "qa:social-runtime", timeoutMs: 300_000 },
  { script: "qa:n8n-agenda", timeoutMs: 60_000 },
  { script: "qa:convex-auth-boundaries", timeoutMs: 60_000 },
  { script: "qa:source-grounding-reprocess", timeoutMs: 60_000 },
  { script: "qa:event-evidence-policy-reprocess", timeoutMs: 60_000 },
  { script: "qa:ingestion-leases", timeoutMs: 60_000 },
  { script: "qa:durable-ingestion-controller", timeoutMs: 60_000 },
  { script: "qa:durable-ingestion-controller-behavior", timeoutMs: 60_000 },
  { script: "qa:durable-daily-scheduler", timeoutMs: 60_000 },
  { script: "qa:durable-ingestion-execute-route", timeoutMs: 60_000 },
  { script: "qa:public-event-windows", timeoutMs: 60_000 },
  { script: "qa:image-guardrails", timeoutMs: 60_000 },
  { script: "qa:durable-instagram-images", timeoutMs: 60_000 },
  { script: "qa:runtime-config", timeoutMs: 60_000 },
  { script: "qa:security-headers", timeoutMs: 60_000 },
  { script: "qa:security-headers-http", timeoutMs: 120_000 },
  { script: "qa:convex-retention-cron", timeoutMs: 60_000 },
  { script: "qa:cleanup-scheduler", timeoutMs: 60_000 },
  { script: "qa:retention-receipt-coverage", timeoutMs: 60_000 },
  { script: "qa:event-retention-integrity", timeoutMs: 60_000 },
  { script: "qa:media-retention", timeoutMs: 60_000 },
  { script: "qa:clerk-email-auth", timeoutMs: 60_000 },
  { script: "qa:user-api-auth", timeoutMs: 60_000 },
  { script: "qa:manual-daily-source", timeoutMs: 60_000 },
  { script: "qa:day-plan", timeoutMs: 60_000 },
  { script: "qa:live-plan-edits", timeoutMs: 60_000 },
  { script: "qa:live-plan-storage", timeoutMs: 60_000 },
  { script: "qa:live-plans", timeoutMs: 60_000 },
  { script: "qa:profiles", timeoutMs: 60_000 },
  { script: "qa:appearance", timeoutMs: 60_000 },
  { script: "qa:outing-mode", timeoutMs: 60_000 },
  { script: "qa:plan-route", timeoutMs: 60_000 },
  { script: "qa:route-ballots", timeoutMs: 60_000 },
  { script: "qa:plan-directions", timeoutMs: 60_000 },
  { script: "qa:walking-network", timeoutMs: 60_000 },
  { script: "qa:plan-events", timeoutMs: 60_000 },
  { script: "qa:shared-plans", timeoutMs: 60_000 },
  { script: "qa:saved-event-repository", timeoutMs: 60_000 },
  { script: "qa:admin-auth", timeoutMs: 60_000 },
  { script: "qa:analytics", timeoutMs: 60_000 },
];

const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";

function readTimeoutMultiplier() {
  const rawMultiplier = process.env.RELEASE_CHECK_TIMEOUT_MULTIPLIER;
  if (!rawMultiplier) return 1;

  const parsedMultiplier = Number(rawMultiplier);
  if (
    Number.isInteger(parsedMultiplier) &&
    parsedMultiplier >= 1 &&
    parsedMultiplier <= MAX_TIMEOUT_MULTIPLIER
  ) {
    return parsedMultiplier;
  }

  console.warn(
    `Ignoring invalid RELEASE_CHECK_TIMEOUT_MULTIPLIER=${JSON.stringify(rawMultiplier)}.`,
  );
  return 1;
}

const timeoutMultiplier = readTimeoutMultiplier();

function readTimeoutMs(defaultTimeoutMs) {
  const rawTimeout = process.env.RELEASE_CHECK_TIMEOUT_MS;
  if (!rawTimeout) {
    return defaultTimeoutMs * timeoutMultiplier;
  }

  const parsedTimeout = Number.parseInt(rawTimeout, 10);
  if (Number.isFinite(parsedTimeout) && parsedTimeout > 0) {
    return parsedTimeout;
  }

  console.warn(
    `Ignoring invalid RELEASE_CHECK_TIMEOUT_MS=${JSON.stringify(rawTimeout)}.`,
  );
  return defaultTimeoutMs * timeoutMultiplier;
}

function formatDuration(ms) {
  return `${Math.round(ms / 1000)}s`;
}

function runNpmScript(script, timeoutMs, nodeScript) {
  return new Promise((resolve) => {
    const startMs = Date.now();
    let timedOut = false;
    let hardKillTimer = null;

    const child = spawn(nodeScript ? process.execPath : npmCommand, nodeScript
      ? ["--import", "./scripts/register-ts-paths.mjs", "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--experimental-strip-types", nodeScript]
      : ["run", script], {
      detached: process.platform !== "win32",
      env: process.env,
      stdio: "inherit",
    });

    function killChild(signal) {
      if (process.platform !== "win32" && child.pid) {
        try {
          process.kill(-child.pid, signal);
          return;
        } catch {
        }
      }

      child.kill(signal);
    }

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      console.error(
        `\n[timeout] ${script} exceeded ${formatDuration(timeoutMs)}.`,
      );
      killChild("SIGTERM");

      hardKillTimer = setTimeout(() => {
        killChild("SIGKILL");
      }, 5_000);
    }, timeoutMs);

    child.on("error", (error) => {
      clearTimeout(timeoutTimer);
      if (hardKillTimer) {
        clearTimeout(hardKillTimer);
      }

      resolve({
        elapsedMs: Date.now() - startMs,
        error,
        script,
        timedOut,
      });
    });

    child.on("close", (code, signal) => {
      clearTimeout(timeoutTimer);
      if (hardKillTimer) {
        clearTimeout(hardKillTimer);
      }

      resolve({
        code,
        elapsedMs: Date.now() - startMs,
        script,
        signal,
        timedOut,
      });
    });
  });
}

const failures = [];

console.log("Running release gates:");
for (const check of checks) {
  const timeoutMs = readTimeoutMs(check.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  console.log(`\n[run] ${check.nodeScript ? `node ${check.nodeScript}` : `npm run ${check.script}`} (timeout ${formatDuration(timeoutMs)})`);

  const result = await runNpmScript(check.script, timeoutMs, check.nodeScript);
  const elapsed = formatDuration(result.elapsedMs);

  if (result.error) {
    failures.push(`${check.script}: ${result.error.message}`);
    console.error(`[fail] ${check.script} could not start after ${elapsed}.`);
    continue;
  }

  if (result.timedOut) {
    failures.push(`${check.script}: timed out after ${formatDuration(timeoutMs)}`);
    console.error(`[fail] ${check.script} timed out after ${elapsed}.`);
    continue;
  }

  if (result.code !== 0) {
    const detail = result.signal
      ? `signal ${result.signal}`
      : `exit code ${result.code}`;
    failures.push(`${check.script}: ${detail}`);
    console.error(`[fail] ${check.script} failed with ${detail} after ${elapsed}.`);
    continue;
  }

  console.log(`[pass] ${check.script} passed in ${elapsed}.`);
}

if (failures.length > 0) {
  console.error("\nRelease gates failed:");
  for (const failure of failures) {
    console.error(`- ${failure}`);
  }
  process.exit(1);
}

console.log("\nRelease gates passed.");
