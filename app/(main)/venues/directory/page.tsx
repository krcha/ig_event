import { getClerkPublishableKey } from "@/lib/utils/env";
import { getLocale as getMetadataLocale } from "@/i18n/server";
import { type Locale } from "@/i18n/config";
import { localizedMetadata, SITE_COPY } from "@/lib/i18n/seo";
import { compassVenueTypeText } from "@/lib/travel/copy";
import { publicText } from "@/lib/i18n/public-messages";

import { PublicText, LocalizedElement } from "@/components/i18n/public-text";
import type { Metadata } from "next";
import { LocalizedLink as Link } from "@/components/i18n/public-text";
import { cache } from "react";
import {
  ChevronLeft,
  ChevronRight,
  MapPin,
  Search,
} from "lucide-react";
import { PageBackLink } from "@/components/navigation/page-back-link";
import { FavoriteVenueButton } from "@/components/venues/favorite-venue-button";
import { JsonLd } from "@/components/seo/json-ld";
import { cityLabel, matchesCity, resolveEventCity, type CityFilter } from "@/lib/events/event-city";
import { getSelectedCity } from "@/lib/events/selected-city-server";
import {
  loadPublicDirectoryCards,
  type PublicVenueDirectoryItem,
} from "@/lib/venues/public-venue-pages";
import {
  buildPublicVenueDirectoryPageHref,
  normalizePublicVenueDirectoryPage,
  paginatePublicVenueDirectory,
} from "@/lib/venues/public-venue-directory-pagination";
import {
  buildVenueDirectoryStructuredData,
} from "@/lib/seo/site";
import { cn } from "@/lib/utils";


export const revalidate = 60;

function venueCity(venue: PublicVenueDirectoryItem) {
  return resolveEventCity({
    venueLocation: venue.location,
    venueLatitude: venue.latitude,
    venueLongitude: venue.longitude,
  });
}

const loadVenueDirectory = cache(async (city: CityFilter) => {
  const venues = await loadPublicDirectoryCards();
  return venues.filter(venue => matchesCity(venueCity(venue), city));
});

type VenuesSearchParams = {
  category?: string | string[];
  city?: string | string[];
  page?: string | string[];
  q?: string | string[];
};

type VenuesPageProps = {
  searchParams?: Promise<VenuesSearchParams>;
};

function directoryCopy(city: CityFilter, locale: Locale) {
  const copy = SITE_COPY[locale];
  if (city === "belgrade") return { title: copy.directoryTitle, description: copy.directoryDescription };
  const label = cityLabel(city, locale);
  return {
    title: label ? `${copy.venues} · ${label}` : copy.venues,
    description: {
      sr: "Istraži klubove, barove, galerije i pozorišta. Pronađi adrese i zvanične Instagram profile.",
      en: "Explore clubs, bars, galleries and theatres. Find addresses and official Instagram profiles.",
      de: "Clubs, Bars, Galerien und Theater mit Adressen und offiziellen Instagram-Profilen.",
      fr: "Clubs, bars, galeries et théâtres avec adresses et comptes Instagram officiels.",
      es: "Discotecas, bares, galerías y teatros con direcciones y perfiles oficiales de Instagram.",
      it: "Club, bar, gallerie e teatri con indirizzi e profili Instagram ufficiali.",
      ru: "Клубы, бары, галереи и театры. Найдите адреса и официальные профили Instagram.",
    }[locale],
  };
}

function directoryPageTitle(title: string, page: number, locale: Locale) {
  return page > 1 ? `${title} — ${SITE_COPY[locale].page} ${page}` : title;
}

export async function generateMetadata({ searchParams }: VenuesPageProps): Promise<Metadata> {
  const locale = await getMetadataLocale();
  const resolvedSearchParams = await searchParams;
  const city = await getSelectedCity(resolvedSearchParams?.city);
  const requestedPage = normalizePublicVenueDirectoryPage(getSingleValue(resolvedSearchParams?.page));
  const hasFilters = Boolean(getSingleValue(resolvedSearchParams?.category)?.trim() || getSingleValue(resolvedSearchParams?.q)?.trim());
  const currentPage = hasFilters || requestedPage === 1
    ? 1 : paginatePublicVenueDirectory(await loadVenueDirectory(city), requestedPage).currentPage;
  const canonicalPath = currentPage > 1 ? `/venues/directory?page=${currentPage}` : "/venues/directory";
  const copy = directoryCopy(city, locale);
  const title = directoryPageTitle(copy.title, currentPage, locale);
  return localizedMetadata({ locale, path: canonicalPath, title, description: copy.description, index: !hasFilters && !resolvedSearchParams?.city });
}

function getSingleValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) {
    return value[0];
  }
  return value;
}

function normalizeSearchText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[,._@→\s]+/gu, " ")
    .toLocaleLowerCase()
    .trim();
}

function getLocationLabel(venue: PublicVenueDirectoryItem, locale: Locale): string {
  return [venue.location, venue.neighborhood].filter(Boolean).join(", ") || cityLabel(venueCity(venue), locale) || "—";
}

function categoryLabel(value: string, locale: Locale) {
  if (value === "restaurant/cafe") return compassVenueTypeText(locale, value);
  return publicText(locale, value === "venue" ? "Venue" : value);
}

function venueMatchesQuery(venue: PublicVenueDirectoryItem, query: string): boolean {
  if (!query) {
    return true;
  }

  const haystack = normalizeSearchText(
    [
      venue.name,
      venue.instagramHandle,
      ...(venue.aliases ?? []),
      venue.category,
      venue.location,
      venue.neighborhood,
    ]
      .filter(Boolean)
      .join(" "),
  );
  return haystack.includes(query);
}

function filterVenues(
  venues: PublicVenueDirectoryItem[],
  options: {
    category?: string;
    query?: string;
  },
): PublicVenueDirectoryItem[] {
  const query = normalizeSearchText(options.query ?? "");
  return venues.filter((venue) => {
    if (options.category && venue.category !== options.category) {
      return false;
    }
    return venueMatchesQuery(venue, query);
  });
}

function VenueDirectoryCard({
  locale,
  authEnabled,
  venue,
}: {
  locale: Locale;
  authEnabled: boolean;
  venue: PublicVenueDirectoryItem;
}) {
  return (
    <article className="flex min-w-0 items-center gap-3 border-t border-border">
      <Link className="group flex min-w-0 flex-1 items-center gap-3 py-3" href={`/venues/${venue._id}`} prefetch={false}>
        <div className="min-w-0">
          <h2 className="break-words text-base font-semibold leading-snug group-hover:text-primary">{venue.name}</h2>
          <p className="mt-0.5 truncate text-sm text-muted-foreground">{getLocationLabel(venue, locale)}</p>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            {venue.category && venue.category !== "venue" && <>{categoryLabel(venue.category, locale)} · </>}@{venue.instagramHandle}
          </p>
        </div>
        <ChevronRight className="ml-auto h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
      </Link>
      {authEnabled && <FavoriteVenueButton className="h-11 w-11 flex-none" venueId={venue._id} venueName={venue.name} />}
    </article>
  );
}

export default async function VenueDirectoryPage({ searchParams }: VenuesPageProps) {
  const locale = await getMetadataLocale();
  const resolvedSearchParams = await searchParams;
  const city = await getSelectedCity(resolvedSearchParams?.city);
  const venues = await loadVenueDirectory(city);
  const selectedCategory = getSingleValue(resolvedSearchParams?.category)?.trim();
  const cityParam = resolvedSearchParams?.city || city !== "belgrade" ? city : undefined;
  const cityQuery = buildPublicVenueDirectoryPageHref({ city: cityParam });
  const copy = directoryCopy(city, locale);
  const searchQuery = getSingleValue(resolvedSearchParams?.q)?.trim() ?? "";
  const categories = Array.from(
    new Set(venues.map((venue) => venue.category).filter((category): category is string => Boolean(category))),
  ).sort((left, right) => left.localeCompare(right, undefined, { sensitivity: "base" }));
  const filteredVenues = filterVenues(venues, {
    category: selectedCategory,
    query: searchQuery,
  });
  const requestedPage = normalizePublicVenueDirectoryPage(
    getSingleValue(resolvedSearchParams?.page),
  );
  const {
    currentPage,
    firstItemNumber,
    lastItemNumber,
    pageItems: visibleVenues,
    totalPages,
  } = paginatePublicVenueDirectory(filteredVenues, requestedPage);
  const activeFilterCount = [selectedCategory, searchQuery].filter(Boolean).length;
  const authEnabled = Boolean(getClerkPublishableKey());
  const previousPageHref = buildPublicVenueDirectoryPageHref({
    category: selectedCategory,
    city: cityParam,
    page: currentPage > 2 ? String(currentPage - 1) : undefined,
    q: searchQuery || undefined,
  });
  const nextPageHref = buildPublicVenueDirectoryPageHref({
    category: selectedCategory,
    city: cityParam,
    page: String(currentPage + 1),
    q: searchQuery || undefined,
  });

  return (
    <main className="app-page gap-4 pb-[calc(7rem+env(safe-area-inset-bottom))] md:pb-9">
      <JsonLd
        data={{
          ...buildVenueDirectoryStructuredData(visibleVenues, currentPage, firstItemNumber, locale),
          name: directoryPageTitle(copy.title, currentPage, locale),
        }}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <PageBackLink fallbackHref={`/map${cityQuery}`} />
        <Link className="button-secondary w-fit min-h-11 gap-2 px-4 py-0" href={`/map${cityQuery}`} prefetch={false}>
          <MapPin aria-hidden="true" className="h-4 w-4" /><PublicText text={"Event map"} /></Link>
      </div>
      <h1 className="text-2xl font-semibold leading-tight text-foreground sm:text-3xl">
        {city === "belgrade" ? <PublicText text="Belgrade venues" /> : copy.title}
      </h1>
      <LocalizedElement as="form" className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 sm:grid-cols-[minmax(0,1fr)_13rem_auto]" action="/venues/directory">
        {cityParam ? <input name="city" type="hidden" value={cityParam} /> : null}
        <label className="relative col-span-2 min-w-0 sm:col-span-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <LocalizedElement as="input"
            className="min-h-11 w-full rounded-xl border border-border bg-card py-0 pl-9 pr-3 text-base text-foreground outline-none focus:border-primary/45"
            defaultValue={searchQuery}
            name="q" type="search" aria-label="Search venues"
            placeholder="Search venues"
          />
        </label>
        <label className="min-w-0">
          <LocalizedElement as="select" aria-label="All categories"
            className="min-h-11 w-full rounded-[0.9rem] border border-border/75 bg-background/80 px-3 text-base text-foreground outline-none focus:border-primary/45"
            defaultValue={selectedCategory ?? ""}
            name="category"
          >
            <option value=""><PublicText text={"All categories"} /></option>
            {categories.map((category) => (
              <option key={category} value={category}>
                {categoryLabel(category, locale)}
              </option>
            ))}
          </LocalizedElement>
        </label>
        <button className="button-primary min-h-11 gap-2 px-4 py-0" type="submit">
          <PublicText text={"Filter"} /></button>
      </LocalizedElement>

      {filteredVenues.length > 0 ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
            <p aria-live="polite"><PublicText text={"Showing "} />{firstItemNumber}–{lastItemNumber}<PublicText text={" of "} />{filteredVenues.length}<PublicText text={" venues"} /></p>
            {activeFilterCount > 0 && <Link className="flex min-h-11 items-center font-medium text-primary" href={`/venues/directory${cityQuery}`} prefetch={false}><PublicText text={"Clear filters"} /></Link>}
          </div>
          <section className="grid grid-cols-[minmax(0,1fr)] gap-x-8 md:grid-cols-2">
            {visibleVenues.map((venue) => (
              <VenueDirectoryCard authEnabled={authEnabled} key={venue._id} locale={locale} venue={venue} />
            ))}
          </section>
          {totalPages > 1 ? (
            <LocalizedElement as="nav"
              aria-label="Venue directory pages"
              className="flex items-center justify-between gap-3"
            >
              {currentPage > 1 ? (
                <Link
                  className="button-secondary min-h-11 gap-2 px-4 py-0"
                  href={`/venues/directory${previousPageHref}`}
                  prefetch={false}
                  rel="prev"
                >
                  <ChevronLeft className="h-4 w-4" /><PublicText text={"Previous"} /></Link>
              ) : (
                <span />
              )}
              <p className="text-sm text-muted-foreground">{currentPage} / {totalPages}</p>
              {currentPage < totalPages ? (
                <Link
                  className="button-secondary min-h-11 gap-2 px-4 py-0"
                  href={`/venues/directory${nextPageHref}`}
                  prefetch={false}
                  rel="next"
                ><PublicText text={"Next"} /><ChevronRight className="h-4 w-4" />
                </Link>
              ) : null}
            </LocalizedElement>
          ) : null}
        </>
      ) : (
        <section className="rounded-[1rem] border border-dashed border-border/80 bg-white/[0.025] px-4 py-10 text-center">
          <Search className="mx-auto h-7 w-7 text-primary" aria-hidden />
          <h2 className="mt-4 text-lg font-semibold text-foreground"><PublicText text={"No venues found"} /></h2>
          <Link
            className={cn("button-secondary mt-5", activeFilterCount === 0 && "hidden")}
            href={`/venues/directory${cityQuery}`}
          ><PublicText text={"Clear filters"} /></Link>
        </section>
      )}
    </main>
  );
}
