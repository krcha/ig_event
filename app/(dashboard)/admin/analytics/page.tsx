import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { auth } from "@clerk/nextjs/server";
import { AdminPageShell } from "@/components/admin/admin-page-shell";
import { AnalyticsDashboard } from "@/components/admin/analytics-dashboard";
import { api } from "@/convex/_generated/api";
import { isAnalyticsOwner } from "@/lib/analytics/access";
import { localDay } from "@/lib/analytics/model";
import { createAuthenticatedConvexHttpClient } from "@/lib/convex/server";
import { hasClerkEnv } from "@/lib/utils/env";

export const metadata: Metadata = { title: "Visitor analytics" };

async function InitialAnalytics() {
  const end = localDay(Date.now());
  const range = { start: `${end.slice(0, 7)}-01`, end };
  try {
    // Share the owner's request-local client. Mobile timings stream independently.
    const client = await createAuthenticatedConvexHttpClient();
    const travel = client.query(api.analytics.travelReport, range).catch(() => null);
    const report = await client.action(api.analytics.report, { ...range, group: "day" });
    return <AnalyticsDashboard initialReport={report} initialTravel={travel} />;
  } catch {
    // The dashboard can retry via the authenticated API and show its range controls.
    return <AnalyticsDashboard />;
  }
}

export default async function AnalyticsPage() {
  if (!hasClerkEnv()) notFound();
  const { userId } = await auth();
  if (!isAnalyticsOwner(userId, process.env)) notFound();
  return (
    <AdminPageShell active="analytics" compact title="Visitor analytics">
      <Suspense fallback={<p role="status">Loading visitor analytics…</p>}>
        <InitialAnalytics />
      </Suspense>
    </AdminPageShell>
  );
}
