import { getLocale as getMetadataLocale } from "@/i18n/server";
import { localizedMetadata } from "@/lib/i18n/seo";
import { calendarCopy } from "@/lib/seo/site";
import { getLateOutingSchedule } from "@/lib/venues/venue-open-now";
import { getSelectedCity } from "@/lib/events/selected-city-server";
import type { Metadata } from "next";
import { Suspense } from "react";
import EventsBrowsePage from "./(main)/events-browse-page";
import EventsLoading from "@/components/calendar/events-browse-loading";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

type RootPageProps = {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
};

export async function generateMetadata({ searchParams }: RootPageProps): Promise<Metadata> {
  const locale = await getMetadataLocale();
  const resolvedSearchParams = await searchParams;
  const hasSearchParams = Object.values(resolvedSearchParams ?? {}).some(value => Array.isArray(value) ? value.length > 0 : Boolean(value));
  const city = await getSelectedCity(resolvedSearchParams?.city);
  const copy = calendarCopy(locale, city);
  return localizedMetadata({ locale, path: "/", title: copy.homeTitle, description: copy.description, index: !hasSearchParams && city === "belgrade" });
}

export default async function HomePage({ searchParams }: RootPageProps) {
  const params = await searchParams ?? {};
  const now = Date.now();
  // A new calendar window can require another date of streamed results,
  // even when the URL stays the same at 23:31 or 07:00.
  const key = JSON.stringify([params.month, params.day, params.open, getLateOutingSchedule(now).refreshAt]);
  const day = typeof params.day === "string" ? params.day : undefined;
  return <Suspense key={key} fallback={<EventsLoading day={day} />}><EventsBrowsePage now={now} searchParams={Promise.resolve(params)} /></Suspense>;
}
