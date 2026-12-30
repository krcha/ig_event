import type { Metadata } from "next";
import { getLocale } from "@/i18n/server";
import { planCopy } from "@/lib/user-library/plan-copy";
import { SharedPlan } from "@/components/saved/shared-plan";

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: planCopy(await getLocale()).shared,
    robots: { index: false, follow: false },
    referrer: "no-referrer",
  };
}

export default function PlanPage() {
  return <main className="app-page"><SharedPlan /></main>;
}
