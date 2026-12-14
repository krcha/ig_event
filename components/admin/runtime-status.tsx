import { readFile } from "node:fs/promises";
import { z } from "zod";
import { isViewerAdmin } from "@/lib/auth/admin";

const amount = z.number().nonnegative().finite();
const job = z.enum(["ok", "running", "failed", "timer_disabled", "long_running"]).nullable();
const social = z.enum(["valid", "valid_unknown_expiry", "reconnect", "unconfigured", "expires_soon", "check_expiry", "unknown"]).nullable();
const schema = z.object({
  checkedAt: amount, providersAt: amount, day: z.string(), disk: amount, ram: amount, load: amount,
  web: z.boolean().nullable(), "convex-backend": z.boolean().nullable(), social: z.boolean().nullable(),
  automation: z.boolean().nullable(), proxy: z.boolean().nullable(),
  instagram: social, facebook: social, "durable-daily": job, "following-discovery": job,
  drill: z.object({ ok: z.boolean(), checkedAt: amount, archiveAt: amount.optional() }).nullable(),
  apify: z.object({ usd: amount, pending: amount, runs: amount }).nullable(),
  openai: z.object({ usd: amount, input: amount, output: amount, calls: amount, missing: amount }).nullable(),
});

function local(at: number) {
  return new Date(at * 1000).toLocaleString("en-GB", { timeZone: "Europe/Belgrade", dateStyle: "short", timeStyle: "short" });
}

export async function RuntimeStatus() {
  if (!process.env.EVENTZEKA_STATUS_DIR || !(await isViewerAdmin())) return null;
  const data = await readFile(process.env.EVENTZEKA_STATUS_DIR + "/status.json", "utf8")
    .then(raw => schema.parse(JSON.parse(raw))).catch(() => null);
  if (!data) return <p role="status">Server monitoring unavailable. Check the host timer.</p>;
  const now = Date.now() / 1000;
  const warnings: string[] = [];
  if (now - data.checkedAt > 1200) warnings.push("Host checks are stale.");
  if (now - data.providersAt > 5400) warnings.push("Provider checks are stale.");
  for (const role of ["web", "social", "convex-backend", "automation", "proxy"] as const) {
    if (!data[role]) warnings.push("Check " + role + ".");
  }
  if (data.disk >= 80 || data.ram >= 90 || data.load >= 100) warnings.push("Check server capacity.");
  const drill = data.drill;
  if (!drill?.ok || !drill.archiveAt) warnings.push("Backup restore unverified.");
  else if (now - drill.checkedAt > 8 * 86400 || now - drill.archiveAt > 7 * 86400) warnings.push("Backup or restore test overdue.");
  for (const [name, value] of [["Daily ingestion", data["durable-daily"]], ["Discovery", data["following-discovery"]]]) {
    if (value !== "ok" && value !== "running") warnings.push(name + " " + (value ?? "unknown").replaceAll("_", " ") + ".");
  }
  for (const [name, value] of [["Instagram", data.instagram], ["Facebook", data.facebook]]) {
    if (value === "reconnect") warnings.push("Reconnect " + name + " publishing.");
    else if (value === "expires_soon") warnings.push(name + " authorization expires within 7 days.");
    else if (value !== "valid") warnings.push(name + " authorization " + (value ?? "unknown").replaceAll("_", " ") + ".");
  }
  const { apify, openai } = data;
  if (!apify || !openai || openai.missing || apify.pending) warnings.push("Usage totals incomplete.");
  return (
    <details className="my-4 rounded-xl border border-border bg-card p-4 text-sm">
      <summary className="cursor-pointer font-medium">
        Operations {warnings.length > 0 && <span className="ml-2 text-amber-700 dark:text-amber-300">{warnings.join(" ")}</span>}
      </summary>
      <dl className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div><dt className="text-muted-foreground">Server</dt><dd>Disk {data.disk}% · RAM {data.ram}% · Load per CPU {data.load}%</dd></div>
        <div><dt className="text-muted-foreground">Last restore test</dt><dd>{drill?.ok ? local(drill.checkedAt) : "Needs attention"}</dd></div>
        <div><dt className="text-muted-foreground">Apify account today</dt><dd>{apify ? "$" + apify.usd.toFixed(4) + " for " + apify.runs + " runs" : "Unavailable"}</dd></div>
        <div><dt className="text-muted-foreground">OpenAI token estimate today</dt><dd>{openai ? "$" + openai.usd.toFixed(5) + " for " + openai.calls + " calls" : "Unavailable"}</dd></div>
      </dl>
      <p className="mt-3 text-xs text-muted-foreground">
        Belgrade time · Host {local(data.checkedAt)} · Providers {local(data.providersAt)}.
        OpenAI includes metered app calls since rollout, excluding external tool fees.
      </p>
    </details>
  );
}
