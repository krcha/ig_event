import { collectSupportedDates, containsNormalizedTokenSequence } from "./parsing-source-evidence";
import { toSearchableText } from "@/lib/pipeline/venue-normalization";
import type { InstagramScrapedPost } from "@/lib/scraper/instagram-scraper";

type OccurrenceContext = {
  post: InstagramScrapedPost;
  sourceRow: string | null;
  title: string;
  date: string | null;
  venue: string;
  city: string;
  country: string;
  configuredVenueLocation: string;
  singleOccurrence: boolean;
  posterQuotes: string[];
};

const cancellation = /\b(?:cancelled|canceled|otkazan[aoie]?|otkazujemo|otkazuje se|otkazuju se)\b/u;
const globalNotice = /\b(?:all (?:events|shows|concerts|performances)|svi (?:dogadjaji|koncerti|nastupi)|sve (?:predstave|svirke))\b/u;
const genericNotice = /^(?:(?:the )?(?:event|show|concert|koncert|nastup|dogadjaj) (?:(?:has been|is|je) )?)?(?:cancelled|canceled|otkazan[aoie]?|otkazujemo|otkazuje se|otkazuju se)(?:$| (?:due to|zbog|until|do)\b)|\bcancell?ed the (?:event|show|concert)\b/u;
const localCity = /\b(?:belgrade|beograd[au]?|belgrad[aeu]?)\b/u;
const localCountry = /^(?:rs|srb|serbia|srbija|srbiji)$/u;

function isCancellation(text: string): boolean {
  const match = cancellation.exec(text);
  if (!match) return false;
  const before = text.slice(0, match.index).trimEnd();
  return !/\b(?:not|nije|nisu|ne|if|ako|ukoliko|unless|if the event is|if the show is)$/u.test(before);
}

function sourceSegments(text: string): string[] {
  return text.split(/\r?\n|[;|]|(?<!\d)[.!?]\s+/u).map((part) => part.trim()).filter(Boolean);
}

export function getOccurrenceSourceNotices(options: OccurrenceContext) {
  const { post, date, sourceRow, title, singleOccurrence } = options;
  const refersToRow = (line: string) => Boolean(
    (sourceRow && containsNormalizedTokenSequence(line, sourceRow)) ||
    (title && containsNormalizedTokenSequence(line, title)),
  );
  const differentDay = (line: string) => {
    if (!date || !/\d/u.test(line)) return false;
    const dates = collectSupportedDates(line, post.postedAt);
    return dates.length > 0 && !dates.includes(date);
  };
  const places = [toSearchableText(options.city), toSearchableText(options.country)]
    .filter((place) => place.length > 1 && !localCity.test(place) && !localCountry.test(place) &&
      !containsNormalizedTokenSequence(options.configuredVenueLocation, place));
  const namesOutsideLocation = (line: string) => {
    const normalized = toSearchableText(line);
    return places.some((place) => {
      if (!containsNormalizedTokenSequence(normalized, place)) return false;
      if (normalized === place) return true;
      if (/\b(?:from|based in|iz|dolazi iz)\b/u.test(normalized)) return false;
      if (/^(?:location|lokacija|venue|city|grad|adresa|address|mesto|where|gde)\b/u.test(normalized) ||
        line.startsWith("📍")) return true;
      return [options.venue, "in", "u"].some((label) =>
        label && containsNormalizedTokenSequence(normalized, label + " " + place));
    });
  };
  let outsideArea = singleOccurrence && Boolean(post.locationName) &&
    places.some((place) => containsNormalizedTokenSequence(post.locationName ?? "", place));
  let cancelled = false;
  const check = (source: string, rowEvidence: boolean) => {
    const segments = sourceSegments(source);
    for (const [index, line] of segments.entries()) {
      const text = toSearchableText(line);
      const notice = isCancellation(text);
      const outside = places.length > 0 && namesOutsideLocation(line);
      if (!notice && !outside) continue;
      if (notice && globalNotice.test(text)) cancelled = true;
      if (differentDay(line)) continue;
      const appliesToRow = refersToRow(line);
      if (outside && (appliesToRow || singleOccurrence || rowEvidence)) outsideArea = true;
      if (!notice) continue;
      const adjacent = segments[index - 1] ?? segments[index + 1];
      if (appliesToRow || (genericNotice.test(text) && (singleOccurrence || rowEvidence ||
        (adjacent && refersToRow(adjacent) && !differentDay(adjacent))))) cancelled = true;
    }
  };
  for (const text of [post.caption, post.altText]) if (text) check(text, false);
  for (const text of options.posterQuotes) check(text, true);
  return { cancelled, outsideArea };
}
