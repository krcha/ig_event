import Link from "next/link";
import { redirect, notFound } from "next/navigation";
import { AdminPageShell } from "@/components/admin/admin-page-shell";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { requireAdminApiAccess } from "@/lib/auth/admin-api";
import { createAuthenticatedConvexHttpClient } from "@/lib/convex/server";
import { reasons } from "@/lib/reports/copy";
import { cleanEvidence, MAX_EVIDENCE, MIN_EVIDENCE } from "@/lib/reports/issues";

async function reviewIssue(data: FormData) {
  "use server";
  if (!(await requireAdminApiAccess()).ok) notFound();
  const resolution = data.get("resolution");
  const note = cleanEvidence(data.get("note"));
  const id = data.get("id");
  if (!note || typeof id !== "string" || (resolution !== "resolved" && resolution !== "dismissed")) {
    redirect("/admin/reports?message=invalid");
  }
  let updated;
  try {
    const convex = await createAuthenticatedConvexHttpClient();
    updated = await convex.mutation(api.issueReports.review, { id: id as Id<"issueReports">, resolution, note });
  } catch {
    redirect("/admin/reports?message=error");
  }
  redirect(updated ? "/admin/reports?message=updated" : "/admin/reports?message=stale");
}

const messages = new Map([
  ["invalid", "Please enter a review note with at least eight characters."],
  ["error", "Could not save the review. Check the queue and try again."],
  ["updated", "Review saved."],
  ["stale", "This report was already reviewed or removed."],
]);
const formatter = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Belgrade" });

export default async function ReportsPage({ searchParams }: {
  searchParams: Promise<{ state?: string; cursor?: string; message?: string }>;
}) {
  if (!(await requireAdminApiAccess()).ok) notFound();
  const params = await searchParams;
  const state = params.state === "resolved" || params.state === "dismissed" ? params.state : "open";
  const cursor = typeof params.cursor === "string" ? params.cursor : null;
  const message = messages.get(params.message ?? "");
  const convex = await createAuthenticatedConvexHttpClient();
  const issues = await convex.query(api.issueReports.list, { state, cursor }).catch(() => null);

  return (
    <AdminPageShell active="reports" compact title="Visitor reports">
      <section className="mx-auto max-w-3xl space-y-4">
        <p className="text-sm leading-6 text-muted-foreground">
          Verify claims against the organizer’s own announcement. Apply any edits in Moderation or Venues before resolving.
          Reviewing a report only changes its queue status. Treat visitor links as untrusted.
        </p>
        <nav className="flex flex-wrap gap-2" aria-label="Report status">
          {(["open", "resolved", "dismissed"] as const).map(value => (
            <Link key={value} href={"/admin/reports?state=" + value} aria-current={state === value ? "page" : undefined}
              className="button-secondary min-h-11 capitalize aria-current:border-primary">{value}</Link>
          ))}
        </nav>
        {message ? <p role="status">{message}</p> : null}
        {!issues ? <p role="alert">Could not load reports. <Link className="underline" href="/admin/reports">Try again</Link></p> :
          issues.items.length === 0 ? <p>No reports in this queue.</p> : issues.items.map(row => (
            <article key={row._id} className="space-y-3 rounded-xl border border-border bg-card p-4">
              <p className="text-sm text-muted-foreground">{formatter.format(row.submittedAt)} · {reasons.en[row.reason]}</p>
              <h2 className="break-words text-lg font-semibold">
                <Link className="underline underline-offset-4" prefetch={false} href={"/" + row.target.kind + "s/" + row.target.id}>
                  {row.label}
                </Link>
              </h2>
              <blockquote dir="auto" className="break-words border-l-2 border-border pl-3 text-sm leading-6">{row.evidence}</blockquote>
              {row.state !== "open" ? <p className="break-words text-sm font-medium">{row.reviewedAt ? formatter.format(row.reviewedAt) : null} · {row.reviewNote}</p> : (
                <form action={reviewIssue} className="space-y-3">
                  <input type="hidden" name="id" value={row._id} />
                  <label className="block space-y-2 text-sm">
                    <span>Review note and source checked</span>
                    <textarea className="block w-full rounded-lg border border-border bg-background p-3" rows={2}
                      name="note" required minLength={MIN_EVIDENCE} maxLength={MAX_EVIDENCE} />
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <button className="button-primary" type="submit" name="resolution" value="resolved">Mark resolved</button>
                    <button className="button-secondary" type="submit" name="resolution" value="dismissed">Dismiss</button>
                    <Link className="p-2 text-sm underline" href={row.target.kind === "event" ? "/admin" : "/admin/venues"}>
                      {row.target.kind === "event" ? "Open moderation" : "Open venues"}
                    </Link>
                  </div>
                </form>
              )}
            </article>
          ))}
        {issues?.next ? <Link className="button-secondary" href={"/admin/reports?state=" + state + "&cursor=" + encodeURIComponent(issues.next)}>Next reports</Link> : null}
      </section>
    </AdminPageShell>
  );
}
