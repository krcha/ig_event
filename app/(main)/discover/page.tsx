import { getLocale as getMetadataLocale } from "@/i18n/server";
import type { Locale } from "@/i18n/config";
import { formatPublicDate } from "@/lib/i18n/display";
import { publicText } from "@/lib/i18n/public-messages";
import { localizedMetadata } from "@/lib/i18n/seo";
import type { Metadata } from "next";
import { Suspense, type ComponentProps } from "react";
import {
  type DiscoverDateTab,
  DesktopDiscoverFeed,
} from "@/components/discover/discover-feed";
import { MobileDiscover } from "@/components/discover/mobile-discover";
import { getOutingView } from "@/lib/events/outing-visibility";
import { loadDiscoverEventsPage } from "@/lib/discover/feed-page";
import { cityLabel, type CityFilter } from "@/lib/events/event-city";
import { getSelectedCity } from "@/lib/events/selected-city-server";
import { getDiscoverPageCopy } from "@/lib/discover/page-copy";
import { DISCOVER_SCOPES, type DiscoverScope } from "@/lib/discover/swipe-session";
import DiscoverLoading from "./loading";
import {
  addDaysToDateKey,
  getNightlifeDefaultDateKey,
  parseDateKeyToUtcNoon,
} from "@/lib/events/nightlife-date";

export const revalidate = 60;

type DiscoverPageProps = {
  searchParams?: Promise<{
    city?: string | string[];
    date?: string | string[];
    page?: string | string[];
    open?: string | string[];
    category?: string | string[];
  }>;
};

export async function generateMetadata({ searchParams }: DiscoverPageProps): Promise<Metadata> {
  const locale = await getMetadataLocale();
  const resolvedSearchParams = await searchParams;
  const city = await getSelectedCity(resolvedSearchParams?.city);
  const hasDateFilter = Boolean(Array.isArray(resolvedSearchParams?.date) ? resolvedSearchParams.date[0] : resolvedSearchParams?.date);
  const hasPageFilter = normalizeRequestedPage(resolvedSearchParams?.page) > 1;
  const today = getNightlifeDefaultDateKey();
  const selectedDate = resolvedSearchParams?.open === "now" ? today : normalizeRequestedDate(resolvedSearchParams?.date, today);
  const { title, description } = getDiscoverPageCopy(selectedDate, today, locale, city);
  return localizedMetadata({ locale, path: "/discover", title, description, index: !hasDateFilter && !hasPageFilter && !resolvedSearchParams?.city && !resolvedSearchParams?.open });
}

function formatDiscoverSubline(dateKey: string, locale: Locale, city: CityFilter): string {
  const date = parseDateKeyToUtcNoon(dateKey);
  const label = date ? formatPublicDate(locale, dateKey, {
    day: "numeric",
    month: "long",
    timeZone: "Europe/Belgrade",
    weekday: "long",
  }) : dateKey;
  return [label, cityLabel(city, locale)].filter(Boolean).join(" · ");
}

function getDateTabDates(today: string): string[] {
  return [addDaysToDateKey(today, -1), today, addDaysToDateKey(today, 1)];
}

function normalizeRequestedDate(
  value: string | string[] | undefined,
  today: string,
): string {
  const candidate = Array.isArray(value) ? value[0] : value;
  const allowedDates = [...getDateTabDates(today), ...Array.from({length:5},(_,index)=>addDaysToDateKey(today,index+2))];
  return candidate &&
    (allowedDates.includes(candidate) || candidate === addDaysToDateKey(today, -2)) &&
    parseDateKeyToUtcNoon(candidate)
    ? candidate
    : today;
}

function normalizeRequestedPage(value: string | string[] | undefined): number {
  const candidate = Array.isArray(value) ? value[0] : value;
  const parsed = Number.parseInt(candidate ?? "1", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

function normalizeRequestedCategory(value: string | string[] | undefined): DiscoverScope {
  const candidate = Array.isArray(value) ? value[0] : value;
  return DISCOVER_SCOPES.find(category => category === candidate) ?? "all";
}

function buildDiscoverPageHref(options: {
  city: CityFilter;
  date: string;
  page: number;
  open?: "all" | "now";
  today: string;
}): string {
  const query = new URLSearchParams({ city: options.city });
  if (options.date !== options.today || options.page > 1) {
    query.set("date", options.date);
  }
  if (options.open) query.set("open", options.open);
  if (options.page > 1) {
    query.set("page", String(options.page));
  }
  return `/discover?${query}`;
}

function buildDateTabs(today: string, selectedDate: string, locale: Locale, city: CityFilter): DiscoverDateTab[] {
  const [yesterday, current, tomorrow] = getDateTabDates(today);
  const tabs = selectedDate === addDaysToDateKey(today, -2)
    ? [
        { label: "Selected", date: selectedDate },
        { label: "Yesterday", date: yesterday },
        { label: "Today", date: current },
      ]
    : [
        { label: "Yesterday", date: yesterday },
        { label: "Today", date: current },
        { label: "Tomorrow", date: tomorrow },
      ];

  return tabs.map((tab) => ({
    active: tab.date === selectedDate,
    href: buildDiscoverPageHref({ city, date: tab.date, page: 1, today }),
    label: publicText(locale, tab.label),
    sublabel: formatPublicDate(locale, tab.date, { day: "numeric", month: "short" }),
  }));
}

export default async function DiscoverPage({ searchParams }: DiscoverPageProps) {
  const locale = await getMetadataLocale();
  const resolvedSearchParams = await searchParams;
  const city = await getSelectedCity(resolvedSearchParams?.city);
  const now = Date.now();
  const today = getNightlifeDefaultDateKey(new Date(now));
  const requestedOpen = resolvedSearchParams?.open;
  const view = getOutingView(now, normalizeRequestedDate(resolvedSearchParams?.date, today),
    Array.isArray(requestedOpen) ? requestedOpen[0] : requestedOpen);
  const { selectedDate } = view;
  const open = view.openNowActive ? "now" : "all";
  const requestedPage = normalizeRequestedPage(resolvedSearchParams?.page);
  const {
    currentPage,
    error,
    desktop,
    mobileEvents,
    firstEventNumber,
    lastEventNumber,
    revision,
    totalEvents,
    totalPages,
    possibleEventIds,
    refreshAt,
  } = await loadDiscoverEventsPage(selectedDate, requestedPage, city, view);
  const hoursFilter = {
    active: view.openNowActive, refreshAt,
    href: buildDiscoverPageHref({ city, date: today, page: 1, today, open: view.openNowActive ? "all" : "now" }),
  };
  const authEnabled = Boolean(process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY);

  return (
    <>
      <div className="md:hidden">
        <MobileDiscover
          hoursFilter={hoursFilter}
          possibleEventIds={possibleEventIds}
          authEnabled={authEnabled}
          city={city}
          error={error}
          events={mobileEvents}
          initialScope={normalizeRequestedCategory(resolvedSearchParams?.category)}
          key={`${city}:${selectedDate}:${currentPage}:${revision}`}
          selectedDate={selectedDate}
          today={today}
        />
      </div>
      <div className="hidden md:block">
        <Suspense fallback={<DiscoverLoading />} key={`${city}:${selectedDate}:${currentPage}:${revision}`}>
          <DesktopDiscoverResults
            city={city}
            desktop={desktop}
            hoursFilter={hoursFilter}
            possibleEventIds={possibleEventIds}
            dateTabs={buildDateTabs(today, selectedDate, locale, city)}
            error={error}
            revision={revision}
            selectedDate={selectedDate}
            introduction={getDiscoverPageCopy(selectedDate, today, locale, city).introduction}
            pagination={{
              currentPage,
              firstEventNumber,
              lastEventNumber,
              ...(currentPage > 1 ? {
                previousHref: buildDiscoverPageHref({ city, open, date: selectedDate, page: currentPage - 1, today }),
              } : {}),
              ...(currentPage < totalPages ? {
                nextHref: buildDiscoverPageHref({ city, open, date: selectedDate, page: currentPage + 1, today }),
              } : {}),
              totalEvents,
              totalPages,
            }}
            subline={formatDiscoverSubline(selectedDate, locale, city)}
          />
        </Suspense>
      </div>
    </>
  );
}

async function DesktopDiscoverResults({ desktop, ...props }: Omit<ComponentProps<typeof DesktopDiscoverFeed>, "events" | "distanceEvents"> & {
  desktop: Awaited<ReturnType<typeof loadDiscoverEventsPage>>["desktop"];
}) {
  return <DesktopDiscoverFeed {...props} {...await desktop} />;
}
