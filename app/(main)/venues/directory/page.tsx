import { getLocale as getMetadataLocale } from "@/i18n/server";
import { LOCALE_LANGUAGE_TAGS, type Locale } from "@/i18n/config";
import { localizedMetadata, SITE_COPY } from "@/lib/i18n/seo";

import { PublicText, LocalizedElement } from "@/components/i18n/public-text";
import type { Metadata } from "next";
import { LocalizedLink as Link } from "@/components/i18n/public-text";
import { cache } from "react";
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Heart,
  Instagram,
  MapPin,
  Search,
  SlidersHorizontal,
  Users,
  Warehouse,
} from "lucide-react";
import { PageBackLink } from "@/components/navigation/page-back-link";
import { FavoriteVenueButton } from "@/components/venues/favorite-venue-button";
import { JsonLd } from "@/components/seo/json-ld";
import { cityLabel, matchesCity, resolveEventCity, type CityFilter } from "@/lib/events/event-city";
import { getSelectedCity } from "@/lib/events/selected-city-server";
import {
  loadPublicVenueDirectory,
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
import { groupPublicVenueProfiles } from "@/lib/venues/public-venue-groups";

export const revalidate = 60;

function venueCity(venue: PublicVenueDirectoryItem) {
  return resolveEventCity({
    venueLocation: venue.location,
    venueLatitude: venue.latitude,
    venueLongitude: venue.longitude,
  });
}

const loadVenueDirectory = cache(async (city: CityFilter) => {
  const directory = await loadPublicVenueDirectory();
  const venues = groupPublicVenueProfiles(directory.venues).filter(venue => matchesCity(venueCity(venue), city));
  return { ...directory, venues };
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
  const { venues } = await loadVenueDirectory(city);
  const currentPage = hasFilters ? 1 : paginatePublicVenueDirectory(venues, requestedPage).currentPage;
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

function formatCompactNumber(value: number | null | undefined, locale: Locale): string {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return "Not captured";
  }

  return new Intl.NumberFormat(LOCALE_LANGUAGE_TAGS[locale], {
    compactDisplay: "short",
    maximumFractionDigits: value >= 1000 ? 1 : 0,
    notation: "compact",
  }).format(value);
}

function getLocationLabel(venue: PublicVenueDirectoryItem, locale: Locale): string {
  return [venue.location, venue.neighborhood].filter(Boolean).join(", ") || cityLabel(venueCity(venue), locale) || "—";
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
  return haystack.includes(normalizeSearchText(query));
}

function filterVenues(
  venues: PublicVenueDirectoryItem[],
  options: {
    category?: string;
    query?: string;
  },
): PublicVenueDirectoryItem[] {
  return venues.filter((venue) => {
    if (options.category && venue.category !== options.category) {
      return false;
    }
    return venueMatchesQuery(venue, options.query ?? "");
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
    <article
      className="min-w-0 rounded-[1rem] border border-border/75 bg-white/[0.025] p-4 transition hover:border-primary/35 hover:bg-white/[0.045]"
      style={{ containIntrinsicSize: "310px", contentVisibility: "auto" }}
    >
      <div className="flex items-start justify-between gap-3">
        <Link className="min-w-0" href={`/venues/${venue._id}`} prefetch={false}>
          <p className="section-kicker"><PublicText text={venue.category || "Venue"} /></p>
          <h2 className="mt-1 line-clamp-2 text-lg font-semibold leading-6 text-foreground">
            {venue.name}
          </h2>
        </Link>
        {authEnabled ? (
          <FavoriteVenueButton
            className="flex-none"
            venueId={venue._id}
            venueName={venue.name}
          />
        ) : null}
      </div>

      <div className="mt-4 space-y-2 text-sm leading-5 text-muted-foreground">
        <p className="flex min-w-0 items-center gap-2">
          <Instagram className="h-4 w-4 flex-none text-primary" />
          <span className="truncate">@{venue.instagramHandle}</span>
        </p>
        <p className="flex min-w-0 items-center gap-2">
          <MapPin className="h-4 w-4 flex-none text-primary" />
          <span className="truncate">{getLocationLabel(venue, locale)}</span>
        </p>
      </div>

      <div className="mt-4">
        <div className="rounded-[0.85rem] border border-border/70 bg-card/70 px-3 py-2">
          <p className="section-kicker"><PublicText text={"Followers"} /></p>
          <p className="mt-1 flex items-center gap-2 text-sm font-semibold text-foreground">
            <Users className="h-4 w-4 text-primary" />
            {formatCompactNumber(venue.instagramFollowerCount, locale)}
          </p>
        </div>
      </div>

      <Link
        className="button-secondary mt-4 min-h-10 w-full gap-2 px-4 py-0"
        href={`/venues/${venue._id}`}
        prefetch={false}
      ><PublicText text={"Venue page"} /><ArrowRight className="h-4 w-4" />
      </Link>
    </article>
  );
}

export default async function VenueDirectoryPage({ searchParams }: VenuesPageProps) {
  const locale = await getMetadataLocale();
  const resolvedSearchParams = await searchParams;
  const city = await getSelectedCity(resolvedSearchParams?.city);
  const { error, venues } = await loadVenueDirectory(city);
  if (error) {
    throw new Error(`Failed to load public venue directory: ${error}`);
  }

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
  const authEnabled = Boolean(process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY);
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
      <section className="hero-panel px-4 py-4 sm:px-6 sm:py-6 lg:px-8">
        <div className="flex flex-col gap-3 sm:gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div className="min-w-0">
            <span className="hidden h-11 w-11 items-center justify-center rounded-[1rem] bg-primary text-primary-foreground sm:inline-flex">
              <Warehouse className="h-5 w-5" />
            </span>
            <p className="section-kicker mt-4 hidden sm:block"><PublicText text={"Venues"} /></p>
            <h1 className="whitespace-nowrap text-2xl font-semibold leading-tight text-foreground sm:mt-2 sm:whitespace-normal sm:text-5xl">
              {city === "belgrade" ? <>
                <span className="sm:hidden"><PublicText text={"Belgrade venues"} /></span>
                <span className="hidden sm:inline"><PublicText text={"Belgrade venue guide"} /></span>
              </> : copy.title}
            </h1>
            <p className="mt-3 hidden max-w-2xl text-sm leading-6 text-muted-foreground sm:block sm:text-base">{copy.description}</p>
          </div>
          <div className="grid w-full grid-cols-2 gap-2 lg:w-auto lg:min-w-80">
            <div className="rounded-[1rem] border border-border/75 bg-white/[0.025] px-3 py-3">
              <p className="section-kicker"><PublicText text={"Venues"} /></p>
              <p className="mt-1 flex items-center gap-2 text-lg font-semibold text-foreground">
                <Warehouse className="h-4 w-4 text-primary" />
                {venues.length}
              </p>
            </div>
            <div className="rounded-[1rem] border border-border/75 bg-white/[0.025] px-3 py-3">
              <p className="section-kicker"><PublicText text={"With IG data"} /></p>
              <p className="mt-1 flex items-center gap-2 text-lg font-semibold text-foreground">
                <Users className="h-4 w-4 text-primary" />
                {venues.filter((venue) => typeof venue.instagramFollowerCount === "number").length}
              </p>
            </div>
          </div>
        </div>
      </section>

      <LocalizedElement as="form" className="glass-panel grid gap-3 px-4 py-4 lg:grid-cols-[minmax(0,1fr)_14rem_auto] lg:items-center" action="/venues/directory">
        {cityParam ? <input name="city" type="hidden" value={cityParam} /> : null}
        <label className="relative min-w-0">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <LocalizedElement as="input"
            className="min-h-11 w-full rounded-[0.9rem] border border-border/75 bg-background/80 py-0 pl-9 pr-3 text-sm text-foreground outline-none focus:border-primary/45"
            defaultValue={searchQuery}
            name="q"
            placeholder="Search venues"
          />
        </label>
        <label className="min-w-0">
          <select
            className="min-h-11 w-full rounded-[0.9rem] border border-border/75 bg-background/80 px-3 text-sm text-foreground outline-none focus:border-primary/45"
            defaultValue={selectedCategory ?? ""}
            name="category"
          >
            <option value=""><PublicText text={"All categories"} /></option>
            {categories.map((category) => (
              <option key={category} value={category}>
                <PublicText text={category} />
              </option>
            ))}
          </select>
        </label>
        <button className="button-primary min-h-11 gap-2 px-4 py-0" type="submit">
          <SlidersHorizontal className="h-4 w-4" /><PublicText text={"Filter"} /></button>
      </LocalizedElement>

      {activeFilterCount > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="app-chip bg-card/95">{filteredVenues.length}<PublicText text={" matches"} /></span>
          <Link className="app-chip bg-white/[0.04] hover:bg-white/[0.07]" href={`/venues/directory${cityQuery}`}><PublicText text={"Clear filters"} /></Link>
        </div>
      ) : null}

      {filteredVenues.length > 0 ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
            <p aria-live="polite"><PublicText text={"Showing "} />{firstItemNumber}–{lastItemNumber}<PublicText text={" of "} />{filteredVenues.length}<PublicText text={" venues"} /></p>
            <p><PublicText text={"Page "} />{currentPage}<PublicText text={" of "} />{totalPages}
            </p>
          </div>
          <section className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2 xl:grid-cols-3">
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
          <Heart className="mx-auto h-7 w-7 text-primary" />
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
