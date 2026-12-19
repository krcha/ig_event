import type { Locale } from "../../i18n/config.ts";
import type { EventDiscoveryTaxonomy } from "../taxonomy/event-discovery";
import { getVenueHoursWindowsForDate, type VenueHoursCacheFields } from "../venues/venue-hours-cache.ts";
import { getDisplayEventTime } from "./event-time.ts";

type GuidanceInput = {
  title?: string | null;
  date: string;
  time?: string | null;
  displayTimeStart?: string | null;
  timeEvidenceKind?: string | null;
  venueCategory?: string | null;
  venueHours?: VenueHoursCacheFields | null;
  eventTaxonomy?: EventDiscoveryTaxonomy | null;
};

function typicalWindow(event: GuidanceInput): [string, string] | undefined {
  const title = (event.title ?? "").toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
  const { primaryCategory, formats } = event.eventTaxonomy ?? {};
  if (formats?.some(f => ["theatre", "screening", "workshop", "exhibition", "stand-up", "concert", "talk", "lecture"].includes(f)) ||
      /\b(predstav\w*|bioskop|projekcija|radionic\w*|workshop|izlozb\w*|galerij\w*|theatre|screening|exhibition|koncert|otkazan\w*|odlozen\w*)\b|представ|пројекциј|радиониц|изложб/.test(title)) return;
  if (/\b(brunch|branc)\b|бранч/.test(title)) return ["10:00", "13:00"];
  if (/\b(coffee|kafa|jutarnj\w*|morning|breakfast)\b|јутарњ|кафа/.test(title) &&
      (primaryCategory === "party" || /matin|party|zurk|матин|журк/.test(title))) return ["09:00", "12:00"];
  if (/\b(market|bazar|pijac\w*|sajam|fair)\b|маркет|базар|пијац|сајам/.test(title) || formats?.includes("fair")) {
    return /nocn|night|vecernj|ноћн|вечерњ/.test(title) ? ["18:00", "22:00"] : ["10:00", "18:00"];
  }
  if (/\b(decj\w*|decij\w*|za decu|kids|children)\b|дечј|дечиј|за децу/.test(title)) return ["11:00", "13:00"];
  if (/\b(matine\w*|day party|dnevna zurka)\b|матине|дневна журка/.test(title)) return ["14:00", "18:00"];
  if (primaryCategory === "party" && !/daytime|sunset|afterparty|after party|afterhours|dnevn|popodne|jutro/.test(title)) return ["21:00", "22:00"];
  if ((primaryCategory === "food" || primaryCategory === "live") &&
      /\b(bar|pub|wine bar|pivnica)\b/i.test(event.venueCategory ?? "") && !/dorucak|breakfast|rucak|lunch|morning/.test(title)) return ["18:00", "19:00"];
}

// Display guidance only. Never use this window as a persisted schedule, a
// calendar sort key, an open-now decision or a structured-data start date.
export function estimatedVisitWindow(event: GuidanceInput): string | undefined {
  if (event.timeEvidenceKind === "doors_open_only" || event.displayTimeStart || getDisplayEventTime(event.time)) return;
  const range = typicalWindow(event);
  if (!range) return;
  const hours = getVenueHoursWindowsForDate(event.venueHours, event.date);
  if (hours.status === "closed") return;
  if (hours.status === "unknown") return range.join("–");
  const candidates = hours.windows.map(w => {
    const start = w.start > range[0] ? w.start : range[0];
    const end = w.spansNextDay || w.end <= w.start || w.end > range[1] ? range[1] : w.end;
    return start < end ? start + "–" + end : null;
  }).filter(Boolean);
  return candidates.length === 1 ? candidates[0] ?? undefined : undefined;
}

export function estimatedVisitLabel(locale: Locale, window: string): string {
  if (locale === "ru") return "Ориентировочно " + window + " · время не подтверждено";
  if (locale === "en") return "Around " + window + " · time unconfirmed";
  return "Okvirno " + window + " · satnica nije potvrđena";
}
