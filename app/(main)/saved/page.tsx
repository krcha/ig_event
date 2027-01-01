import type { Metadata } from "next";
import { getLocale as getMetadataLocale } from "@/i18n/server";
import { SITE_COPY } from "@/lib/i18n/seo";
import { SavedLibraryPanel } from "@/components/saved/saved-library-panel";
import { hasClerkEnv } from "@/lib/utils/env";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getMetadataLocale();
  return { title: SITE_COPY[locale].savedTitle, robots: { index: false, follow: false } };
}

// The root provider already owns the current account's library. Keep navigation
// independent of private reads and of the number of places that account follows.
export default async function SavedPage({ searchParams }: { searchParams?: Promise<{ date?: string | string[] }> }) {
  const params = await searchParams;
  const date = Array.isArray(params?.date) ? params.date[0] : params?.date;
  const returnPath = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? `/saved?date=${date}` : "/saved";
  return <main className="app-page gap-3 sm:gap-4">
    <SavedLibraryPanel authEnabled={hasClerkEnv()} returnPath={returnPath} />
  </main>;
}
