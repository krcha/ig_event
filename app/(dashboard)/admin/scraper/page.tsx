import { AdminPageShell } from "@/components/admin/admin-page-shell";
import { ScraperDashboard } from "@/components/admin/scraper-dashboard";
import { api } from "@/convex/_generated/api";
import { createAuthenticatedConvexHttpClient } from "@/lib/convex/server";

async function DailyRunHealth() {
  const report = await createAuthenticatedConvexHttpClient()
    .then(client => client.query(api.durableIngestionRuns.dailyRunHealth, {}))
    .catch(() => undefined);
  if (report === undefined) return <p role="status">Daily Instagram results are unavailable.</p>;
  if (!report) return <p>No scheduled Instagram run yet.</p>;
  const label = {
    in_progress: "In progress", paused: "Provider paused", partial: "Partially completed",
    failed: "Failed", success: "Completed",
  }[report.outcome];
  const diagnostics = [
    [report.privateProfiles, "private"], [report.missingProfiles, "not found"],
    [report.restrictedProfiles, "restricted profiles"], [report.unverifiedRetries, "empty after request errors"],
    [report.renamedProfiles, "renamed"], [report.identityUnknown, "unconfirmed identity"],
    [report.temporaryFailures, "temporary provider failures"], [report.blocked, "provider blocked"],
    [report.unverified, "unverified empty results"],
  ].filter(([count]) => count).map(([count, name]) => `${count} ${name}`);
  return (
    <section aria-label="Daily Instagram results" className="space-y-2 rounded-2xl border border-border bg-card p-5 text-sm">
      <h2 className="font-semibold">
        Daily Instagram run · {report.day} ·{" "}
        <span className={report.outcome === "failed" ? "text-destructive" : report.outcome === "success"
          ? "text-foreground" : "text-amber-700 dark:text-amber-300"}>{label}</span>
      </h2>
      <p>{report.selected} accounts · {report.fetched} with posts · {report.noPost} without posts · {report.failed} failed · {report.deferred} deferred</p>
      {diagnostics.length ? <p className="text-muted-foreground">{diagnostics.join(" · ")}</p> : null}
      <p className="text-muted-foreground">Original run results. Later reviews and manual tests are tracked separately.</p>
    </section>
  );
}

export default function AdminScraperPage() {
  return (
    <AdminPageShell
      active="scraper"
      description="Start the venue ingestion pipeline from a fresh Apify scrape, recent Apify run data, or saved posts already in Convex."
      title="Scraper Operations"
    >
      <DailyRunHealth />
      <ScraperDashboard />
    </AdminPageShell>
  );
}
