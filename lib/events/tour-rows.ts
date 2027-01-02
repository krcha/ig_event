import { toSearchableText as fold } from "../domain/venues/normalization.ts";
import { programmeDates } from "./programme-notice.ts";
import { addressCity, type CityKey } from "./venue-city.ts";

// Quotes stay separate. A second stop's artist and year are not contiguous
// with the date in the source and must not become a synthetic quote.
export type TourRow = {
  date: string;
  city: string;
  cityKey: CityKey;
  artist: string;
  artistHandle: string;
  venueHandle: string;
  yearEvidence: string;
  artistEvidence: string;
  dateEvidence: string;
  evidence: string;
  venueName?: string;
  venueEvidence?: string;
};

type Stop = Omit<TourRow, "artistHandle" | "venueHandle"> & {
  artistHandle?: string;
  venueHandle?: string;
};

const year = /\b20\d{2}\b/gu;
const announcement = /\b(?:spremili|pripremili|najavljujemo|zakazali|vidimo se|turneja|koncerti|tour|concerts|live dates|see you|already have something for you)\b/;
const unsafe = /\b(?:otkaz\w*|odloz\w*|nece se odrzati|pomer\w*|novi datum|promena lokacije|cancel\w*|postpon\w*|reschedul\w*|no show|called off|venue change|new date|giveaway|nagradna igra|mozda|maybe|tentative|tbc|tba|glasine|wishlist|zelje|recap|retrospektiv\w*|prethodn\w*|aftermovie|throwback|memories|tbt|prosle godine|last year|kako je bilo|kako nam je bilo)\b/;
const credit = /\b(?:sponzor\w*|sponsor\w*|partner\w*|promoter|organizator|prodaj\w*|tickets?|ulaznic\w*|karte|foto|photo\w*|credits?|lineup)\b/;
const act = /^([\p{Lu}\d][\p{L}\p{M}\d &'’+.-]{0,94}?)(?:\s+@([a-zA-Z0-9_.]{1,30}))?$/u;
const stop = /^(\d{1,2}\.?\s+\p{L}{3,14}\.?(?:\s+20\d\d\.?)?)\s*[-–—|]\s*([\p{L} -]{2,45}),\s*(?:@([a-z0-9_.]{1,30})|([\p{L}\d][\p{L}\p{M}\d &'’+.-]{1,74}))$/iu;

function announcementYear(line: string) {
  const years = line.match(year);
  if (years?.length !== 1 || !announcement.test(fold(line)) ||
      /\b(?:ne|nismo|hvala|thanks?|thank you|planiramo|ako|if|wish|past|bili|imali|odrzani)\b/.test(fold(line))) return;
  return Number(years[0]);
}

function readStops(lines: string[]) {
  const stops: Stop[] = [];
  let heading: { year: number; yearEvidence: string } | undefined;
  let actLine: { artist: string; artistHandle?: string; artistEvidence: string } | undefined;
  for (const line of lines) {
    const announced = announcementYear(line);
    if (announced) {
      heading = { year: announced, yearEvidence: line };
      actLine = undefined;
      continue;
    }
    if (!heading) continue;
    const slot = line.match(stop);
    if (!slot) {
      // Stop at prose, ticket outlets or a new section. Never carry the
      // previous performer over an unrecognised heading.
      const bill = line.match(act);
      actLine = undefined;
      if (!bill || line.match(year) || credit.test(fold(line)) || !/\p{L}/u.test(bill[1]) ||
          bill[1] !== bill[1].toUpperCase() && !bill[2]) {
        heading = undefined;
      } else {
        actLine = { artist: bill[1], artistHandle: bill[2]?.toLowerCase(), artistEvidence: line };
      }
      continue;
    }
    if (!actLine) continue;
    const [, dateEvidence, city, handle, venueName] = slot;
    const dates = programmeDates(dateEvidence, heading.year);
    const [date] = dates;
    const cityKey = addressCity(city);
    if (dates.size !== 1 || !date.startsWith(heading.year + "-") || !cityKey ||
        credit.test(fold(venueName ?? "")) || Boolean(handle) !== Boolean(actLine.artistHandle)) continue;
    stops.push({
      ...actLine, date, dateEvidence, city, cityKey, yearEvidence: heading.yearEvidence, evidence: line,
      ...(handle ? { venueHandle: handle.toLowerCase() } : { venueName }),
    });
  }
  return stops;
}

function relatedName(name: string, handle: string) {
  const key = (value: string) => fold(value).replaceAll(" ", "").replaceAll("ch", "c");
  return key(name).length >= 4 && key(handle).includes(key(name));
}

// Only handle-backed stops can originate rows. A translated list may supply
// a display name, never an additional date, performer or place.
export function tourRows(caption: string | null | undefined): TourRow[] {
  if (!caption || caption.length > 6000 || !caption.includes("@") ||
      caption.includes("?") || unsafe.test(fold(caption))) return [];
  const stops = readStops(caption.split(/\r?\n/u).map(line => line.trim()).filter(Boolean));
  if (stops.length > 128) return [];
  const rows = new Map<string, TourRow>();
  for (const entry of stops) {
    const { artist, artistHandle, venueHandle, date, cityKey } = entry;
    if (!artistHandle || !venueHandle || artistHandle === venueHandle ||
        [artistHandle, venueHandle].some(handle => /^\.|\.$|\.\./u.test(handle))) continue;
    const bill = fold(artist);
    const copies = stops.filter(other => fold(other.artist) === bill && other.cityKey === cityKey);
    // A clashing translation, a second venue for one performance or two
    // headliners for one slot require normal programme resolution.
    if (stops.some(other =>
      other.venueHandle === venueHandle && (other.cityKey !== cityKey || other.date === date && fold(other.artist) !== bill) ||
      other.date === date && fold(other.artist) === bill && other.cityKey !== cityKey) ||
      copies.some(other => other.date !== date ||
        other.venueHandle && (other.venueHandle !== venueHandle || other.artistHandle !== artistHandle))) continue;
    const translated = copies.filter(other => other.venueName);
    if (new Set(translated.map(other => fold(other.venueName!))).size > 1 ||
        translated.some(other => !relatedName(other.venueName!, venueHandle))) continue;
    const row: TourRow = { ...entry, venueHandle, artistHandle };
    if (translated.length) {
      row.venueName = translated[0].venueName;
      row.venueEvidence = translated[0].evidence;
    }
    rows.set(date + ":" + venueHandle, row);
  }
  return rows.size >= 2 ? [...rows.values()] : [];
}
