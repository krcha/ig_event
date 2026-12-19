import { resolveEventCity, venueWithCity } from "../events/venue-city";
import { LOCALES, type Locale } from "../../i18n/config.ts";

type EventContent = {
  title: string;
  venue: string;
  venueLocation?: string | null;
  venueLatitude?: number | null;
  venueLongitude?: number | null;
  artists: string[];
  eventType?: string;
  description?: string;
  sourceCaption?: string;
};

export type LocalizedEventDescription = { text: string; original: boolean };

export function getLocalizedEventDescription(event: EventContent, locale: Locale): LocalizedEventDescription {
  const description = event.description?.trim() ?? "";
  const artists = event.artists.map(value => value.trim()).filter(Boolean);
  const rawKind = event.eventType?.trim() ?? "";
  const humanKind = rawKind ? rawKind[0].toUpperCase() + rawKind.slice(1) : "Event";
  const kind = /\bevent\b/iu.test(humanKind) ? humanKind : `${humanKind} event`;
  const lists = [artists.join(", ")];
  if (artists.length > 1) {
    lists.push(`${artists.slice(0, -1).join(", ")} and ${artists.at(-1)}`);
    lists.push(new Intl.ListFormat("en", { type: "conjunction" }).format(artists));
  }
  const known = new Set(lists.flatMap(lineup => [
    `${kind} with ${lineup} at ${event.venue}.`,
    `Nightlife event with ${lineup} at ${event.venue}.`,
    `Event with ${lineup} at ${event.venue}.`,
  ]));
  const identityOnly = new Set([
    `${event.title} at ${event.venue}.`,
    `${event.title} at ${event.venue} in Belgrade.`,
  ]);
  if (description && !known.has(description) && !identityOnly.has(description)) {
    return { text: description, original: true };
  }
  const list = new Intl.ListFormat(locale === "sr" ? "sr-Latn" : locale, { type: "conjunction" }).format(artists);
  if (artists.length && known.has(description)) {
    return { text: {
      sr: `Događaj sa izvođačima ${list}, mesto: ${event.venue}.`,
      en: `Event with ${list} at ${event.venue}.`,
      de: `Mit ${list} · ${event.venue}.`,
      fr: `Avec ${list} · ${event.venue}.`,
      es: `Con ${list} · ${event.venue}.`,
      it: `Con ${list} · ${event.venue}.`,
      ru: `Событие с участием ${list}. Место: ${event.venue}.`,
    }[locale], original: false };
  }
  const venue = venueWithCity(event.venue, resolveEventCity(event), locale);
  return { text: locale === "en" ? `${event.title} at ${venue}.` : `${event.title} — ${venue}.`, original: false };
}

export function getEventContentLocales(event: EventContent): Locale[] {
  const preferred = event.sourceCaption?.trim() || event.description;
  return getLocalizedEventDescription({ ...event, description: preferred }, "sr").original ? ["sr"] : [...LOCALES];
}
