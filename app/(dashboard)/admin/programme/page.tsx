import Link from "next/link";
import { notFound } from "next/navigation";
import { AdminPageShell } from "@/components/admin/admin-page-shell";
import { ProgrammeQueue } from "@/components/admin/programme-queue";
import { api } from "@/convex/_generated/api";
import { requireAdminApiAccess } from "@/lib/auth/admin-api";
import { createAuthenticatedConvexHttpClient } from "@/lib/convex/server";
import { getPublicTodayKey } from "@/lib/events/public-date";
import { isProgrammeFilter, queueFilters, type ProgrammePage } from "@/lib/events/programme-queue";

const help = {
  holds: "These events passed moderation but are still hidden from visitors. A missing start time or price alone does not block publication.",
  changes: "Check the complete announcement. A mention of a cancellation or price change may refer to a different date.",
  times: "Check the billed start time. Doors, venue hours and reservation cutoffs are separate.",
  pairs: "Compare the exact acts, times and rooms before treating two listings as the same event.",
};

export default async function ProgrammePageView({ searchParams }: { searchParams: Promise<{ filter?: string }> }) {
  const params = await searchParams;
  const filter = isProgrammeFilter(params.filter) ? params.filter : "holds";
  const day = getPublicTodayKey();

  async function loadPage(cursor?: string): Promise<ProgrammePage | null> {
    "use server";
    if (!(await requireAdminApiAccess()).ok) notFound();
    if (cursor !== undefined && (typeof cursor !== "string" || !cursor || cursor.length > 16_384)) return null;
    try {
      const client = await createAuthenticatedConvexHttpClient();
      return await client.query(api.programmeReview.queue, { day, filter, ...(cursor ? { cursor } : {}) });
    } catch { return null; }
  }

  const initial = await loadPage();
  return (
    <AdminPageShell active="programme" compact title="Programme review">
      <section className="mx-auto max-w-4xl space-y-4">
        <nav className="flex flex-wrap gap-2" aria-label="Review category">
          {Object.entries(queueFilters).map(([value, label]) => (
            <Link className="button-secondary min-h-11 aria-current:border-primary aria-current:text-primary"
              key={value} prefetch={false} aria-current={value === filter ? "page" : undefined}
              href={"/admin/programme?filter=" + value}>{label}</Link>
          ))}
        </nav>
        <p className="text-sm leading-6 text-muted-foreground">
          {help[filter]} This view is read-only. Nothing is automatically approved or merged here.
          {" "}<Link href="/admin" className="font-medium text-foreground underline underline-offset-4">Open moderation</Link>
        </p>
        <ProgrammeQueue key={filter + day} initial={initial} loadPageAction={loadPage} day={day} />
      </section>
    </AdminPageShell>
  );
}
