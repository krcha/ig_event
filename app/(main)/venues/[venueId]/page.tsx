import { resolveEventCity, venueWithCity } from "@/lib/events/event-city";
import { getLocale as getMetadataLocale } from "@/i18n/server";
import { LOCALE_LANGUAGE_TAGS, type Locale } from "@/i18n/config";
import { formatPublicDate } from "@/lib/i18n/display";
import { localizedMetadata, SITE_COPY } from "@/lib/i18n/seo";

import { PublicText, LocalizedElement } from "@/components/i18n/public-text";
import type { Metadata } from "next";
import { cache } from "react";
import { notFound } from "next/navigation";
import { ArrowUpRight, CalendarDays, Instagram, MapPin } from "lucide-react";
import { VenueContent, VenueShare } from "@/components/venues/venue-profile";
import { YandexTaxiButton } from "@/components/travel/yandex-taxi-button";
import { EventPostButton } from "@/components/calendar/event-post-button";
import { SaveEventButton } from "@/components/events/save-event-button";
import { getCalendarDateKeyInTimeZone } from "@/lib/events/nightlife-date";
import { formatVenueHoursWindow, getVenueHoursWindowsForDate, getVenueOperatingStatus, parseVenueHoursJson } from "@/lib/venues/venue-hours-cache";
import styles from "@/components/venues/venue-profile.module.css";
import { FavoriteVenueButton } from "@/components/venues/favorite-venue-button";
import { VenueWeeklyHours } from "@/components/venues/venue-weekly-hours";
import { PageBackLink } from "@/components/navigation/page-back-link";
import { ReportIssue } from "@/components/reports/report-issue";
import { JsonLd } from "@/components/seo/json-ld";
import { ResponsiveEventImage } from "@/components/events/responsive-event-image";
import {
  loadPublicVenuePage,
  venuePostGallery,
  type PublicVenue,
  type PublicVenueEvent,
} from "@/lib/venues/public-venue-pages";
import {
  buildDiscoverImageUrl,
  hasDiscoverImageSource,
} from "@/lib/discover/discover-image-source";
import { isPlausibleConvexPublicId } from "@/lib/convex/public-id";
import { getDisplayEventTime } from "@/lib/events/event-time";
import { getVenueCoordinates } from "@/lib/venues/coordinates";
import { getVenueBranches } from "@/lib/venues/branch-addresses";

import {
  buildBreadcrumbStructuredData,
  buildVenueStructuredData,
  clipText,
} from "@/lib/seo/site";

import { venueCard } from "@/lib/taste/profiles";
import { MUSIC_GENRES } from "@/lib/taxonomy/event-discovery";
import { compassVenueTypeText, travelText } from "@/lib/travel/copy";

export const revalidate = 60;

type VenuePageProps = {
  params: Promise<{ venueId: string }>;
};

const loadVenuePage = cache((venueId: string) =>
  loadPublicVenuePage(venueId, {
    historyLimit: 50,
    includeRecentInstagramPosts: false,
    upcomingLimit: 50,
  }),
);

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

function formatPostEventDate(value: string, locale: Locale): string {
  const parsed = new Date(`${value}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) {
    return value;
  }

  return formatPublicDate(locale, value, {
    month: "short",
    day: "numeric",
  });
}

function getLocationLabel(venue: PublicVenue): string {
  return [venue.location?.trim(), venue.neighborhood?.trim()].filter(Boolean).join(", ");
}

function getDirectionsHref(venue: PublicVenue): string {
  const coordinates = getVenueCoordinates(venue.latitude, venue.longitude);
  if (coordinates) {
    return `https://www.google.com/maps/search/?api=1&query=${coordinates.latitude},${coordinates.longitude}`;
  }
  if (!venue.location?.trim()) return "";

  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
    `${venue.name} ${getLocationLabel(venue)}`,
  )}`;
}

function getInstagramHref(venue: PublicVenue): string {
  const handle = venue.instagramHandle.trim().replace(/^@+/, "");
  return venue.instagramProfileUrl?.trim() || (handle ? `https://www.instagram.com/${handle}/` : "");
}

function getVenueInitials(name: string): string {
  const initials = name
    .split(/\s+/)
    .map((part) => part.trim()[0])
    .filter(Boolean)
    .slice(0, 2)
    .join("")
    .toLocaleUpperCase();

  return initials || "VE";
}

function getVenueAvatarText(name: string): string {
  const compactName = name.trim().replace(/\s+/g, "");
  if (/^\d/.test(compactName)) {
    return compactName.slice(0, 5).toLocaleUpperCase();
  }

  return getVenueInitials(name);
}


function eventProps(event: PublicVenueEvent, venue: PublicVenue) {
  const point = getVenueCoordinates(venue.latitude, venue.longitude);
  const time = getDisplayEventTime(event.time) ?? undefined;
  const venueLatitude = point?.latitude;
  const venueLongitude = point?.longitude;
  const snapshot = {
    _id: event._id, date: event.date, title: event.title, time, venue: venue.name,
    venueId: venue._id, venueLatitude, venueLongitude, venueLocation: venue.location,
    eventType: event.eventType, ticketPrice: event.ticketPrice, artists: event.artists,
  };
  return { eventId: event._id, date: event.date, title: event.title, venueId: venue._id,
    venue: venue.name, time, venueLatitude, venueLongitude, snapshot };
}

function EventPostTile({ event, locale, venue, upcoming, priority }: {
  event: PublicVenueEvent; locale: Locale; venue: PublicVenue; upcoming: boolean; priority: boolean;
}) {
  const props = eventProps(event, venue);
  const date = formatPostEventDate(event.date, locale);
  const hasImage = hasDiscoverImageSource(event);
  return <EventPostButton {...props} className={styles.tile} aria-label={[event.title, date, props.time].filter(Boolean).join(" · ")}>
    {hasImage ? <ResponsiveEventImage alt="" fill className={styles.image} priority={priority}
      sizes="(max-width: 860px) 33vw, 280px" src={buildDiscoverImageUrl(event)} version={event.imageStorageId} />
      : <span className={styles.placeholder}>{event.title}</span>}
    <span className={styles.tileDate} data-upcoming={upcoming}>{date}</span>
  </EventPostButton>;
}

export async function generateMetadata({ params }: VenuePageProps): Promise<Metadata> {
  const locale = await getMetadataLocale();
  const { venueId } = await params;
  if (!isPlausibleConvexPublicId(venueId)) notFound();
  const { error, historyEvents, upcomingEvents, venue } = await loadVenuePage(venueId);
  if (error) throw new Error(`Failed to load public venue metadata: ${error}`);
  if (!venue) notFound();
  const location = getLocationLabel(venue);
  const city = resolveEventCity({ venueLocation: venue.location, venueLatitude: venue.latitude, venueLongitude: venue.longitude });
  const title = city === "belgrade" ? venue.name : venueWithCity(venue.name, city, locale);
  const description = [venue.name, location, SITE_COPY[locale].venueTitle].filter(Boolean).join(" — ");
  const imageEvent = [...upcomingEvents, ...historyEvents].find(event => hasDiscoverImageSource(event));
  return localizedMetadata({ locale, path: `/venues/${venue._id}`, title: `${title} — ${SITE_COPY[locale].venueTitle}`, description: clipText(description, 180), image: imageEvent ? buildDiscoverImageUrl(imageEvent) : null });
}

export default async function VenuePage({ params }: VenuePageProps) {
  const locale = await getMetadataLocale();
  const { venueId } = await params;
  if (!isPlausibleConvexPublicId(venueId)) {
    notFound();
  }

  const { error, historyEvents, upcomingEvents, venue } = await loadVenuePage(venueId);

  if (error) {
    throw new Error(`Failed to load public venue page: ${error}`);
  }
  if (!venue) {
    notFound();
  }

  const authEnabled = Boolean(process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY);
  const profile = venueCard(venue._id, venue.instagramHandle);
  const instagramHref = getInstagramHref(venue);
  const handle = venue.instagramHandle.trim().replace(/^@+/, "");
  const posts = venuePostGallery(upcomingEvents, historyEvents);
  const avatarPost = posts.find(({ event }) => hasDiscoverImageSource(event))?.event;
  const branches = getVenueBranches(venue.location);
  const point = branches.length ? null : getVenueCoordinates(venue.latitude, venue.longitude);
  const directions = getDirectionsHref(venue);
  const location = getLocationLabel(venue);
  const category = profile ? compassVenueTypeText(locale, profile.type) : venue.category;
  const schedule = parseVenueHoursJson(venue.hoursJson);
  const status = getVenueOperatingStatus(schedule);
  const hours = getVenueHoursWindowsForDate(venue, getCalendarDateKeyInTimeZone());
  const hoursSummary = status ? <PublicText text={status === "temporarily_closed" ? "Temporarily closed"
    : status === "permanently_closed" ? "Permanently closed" : "Hours need confirmation"} />
    : schedule?.eventOnly ? <PublicText text="Open during scheduled events" />
    : hours.status === "open" ? <><PublicText text="Today" /> · {hours.windows.map(item => formatVenueHoursWindow(item)).join(", ")}</>
    : hours.status === "closed" ? <><PublicText text="Today" /> · <PublicText text="Closed" /></> : null;
  const address = branches.length ? branches.map(branch => <a href={branch.href} rel="noreferrer" target="_blank" key={branch.address}>
    <MapPin size={15} aria-hidden="true" /> {branch.address}<ArrowUpRight aria-hidden="true" size={13} />
  </a>) : directions ? <a href={directions} rel="noreferrer" target="_blank">
    <MapPin size={15} aria-hidden="true" />{location || <PublicText text="Open directions" />}<ArrowUpRight aria-hidden="true" size={13} />
  </a> : null;

  return <main className={styles.page}>
    <JsonLd data={buildVenueStructuredData(venue, locale)} />
    <JsonLd data={buildBreadcrumbStructuredData([
      { name: SITE_COPY[locale].events, path: "/" },
      { name: SITE_COPY[locale].venues, path: "/venues/directory" },
      { name: venue.name, path: `/venues/${venue._id}` },
    ], locale)} />

    <div className={styles.top}>
      <PageBackLink fallbackHref="/venues/directory" className={styles.back} />
      <VenueShare name={venue.name} />
    </div>
    <header className={styles.identity}>
      <div className={styles.avatar} aria-hidden="true">
        {avatarPost ? <ResponsiveEventImage alt="" className={styles.image} fill sizes="(min-width: 768px) 136px, 82px"
          src={buildDiscoverImageUrl(avatarPost)} version={avatarPost.imageStorageId} priority /> : getVenueAvatarText(venue.name)}
      </div>
      <div className={styles.bio}>
        <h1>{venue.name}</h1>
        {handle && <a href={instagramHref} target="_blank" rel="noreferrer">@{handle}</a>}
        <div className={styles.meta}>
          {category && !/^(venue|mesto)$/i.test(category) && <span><PublicText text={category} /></span>}
          {typeof venue.instagramFollowerCount === "number" && <span>
            <strong>{formatCompactNumber(venue.instagramFollowerCount, locale)}</strong> <PublicText text="IG followers" />
          </span>}
        </div>
      </div>
    </header>
    <div className={styles.actions}>
      {authEnabled && <FavoriteVenueButton className={styles.follow} venueId={venue._id} venueName={venue.name} variant="full" />}
      {instagramHref && <LocalizedElement as="a" href={instagramHref} target="_blank" rel="noreferrer">
        <Instagram size={17} aria-hidden="true" /><PublicText text="Instagram" />
      </LocalizedElement>}
      {point && <YandexTaxiButton latitude={point.latitude} longitude={point.longitude} venueName={venue.name} />}
    </div>

    <VenueContent hours={hoursSummary} address={address}
      posts={posts.length ? <section id="posts" className={styles.gallery} aria-label={venue.name}>
        {posts.map(({ event, upcoming }, i) => <EventPostTile key={event._id} event={event} locale={locale} venue={venue}
          upcoming={upcoming} priority={i < 3} />)}
      </section> : <p className={styles.empty}><PublicText text="No event posts yet." /></p>}
      schedule={upcomingEvents.length ? <ol className={styles.schedule}>
        {upcomingEvents.map(event => {
          const props = eventProps(event, venue);
          return <li key={event._id}>
            <EventPostButton {...props}>
              <span className={styles.when}><strong>{formatPostEventDate(event.date, locale)}</strong>
                {props.time ? <span>{props.time}</span> : <CalendarDays size={16} aria-hidden="true" />}</span>
              <span>{event.title}</span>
            </EventPostButton>
            <SaveEventButton eventId={event._id} event={props.snapshot} eventTitle={event.title} variant="icon" />
          </li>;
        })}
      </ol> : <p className={styles.empty}><PublicText text="No upcoming events yet" /></p>}
      about={<div className={styles.about}>
        {profile && <div>
          {!!profile.tags?.length && <p>{profile.tags.map(tag => travelText(locale, tag as Parameters<typeof travelText>[1])).join(" · ")}</p>}
          {!!profile.genres?.length && <p>{travelText(locale,"venueMusic")} · {MUSIC_GENRES.filter(g => profile.genres?.includes(g.key)).map(g => g.label).join(" · ")}</p>}
          {profile.price && <p>{travelText(locale,"spotPrice")} · {profile.price}</p>}
          {(profile.maps || instagramHref) && <a target="_blank" rel="noopener noreferrer" href={profile.maps
            ? "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(venue.name) + "&query_place_id=" + encodeURIComponent(profile.maps)
            : instagramHref}>{travelText(locale,"profileSource")} · {profile.maps ? "Google Maps" : "Instagram"}</a>}
        </div>}
        <VenueWeeklyHours className={styles.week} hoursJson={venue.hoursJson} hoursSource={venue.hoursSource} />
        <ReportIssue kind="venue" id={venue._id} locale={locale} />
      </div>} />
  </main>;
}
