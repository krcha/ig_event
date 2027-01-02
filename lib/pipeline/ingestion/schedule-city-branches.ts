import type { ExtractedEventData } from "@/lib/ai/extract-event-data";
import type { IngestionVenueResolver } from "@/lib/domain/venues/index";
import { addressCity, cities, cityKeys, type CityKey } from "@/lib/events/venue-city";
import { collectSupportedDates } from "@/lib/pipeline/ingestion/parsing-source-evidence";
import { normalizeVenueComparableText, toSearchableText } from "@/lib/pipeline/venue-normalization";
import type { InstagramScrapedPost } from "@/lib/scraper/instagram-scraper";

export type ScheduleCityBranch = { city?: CityKey; label: string; quotedTitle?: string };

const locatives: Partial<Record<CityKey, string>> = {
  belgrade: "Beogradu", "novi-sad": "Novom Sadu", nis: "Nišu", kragujevac: "Kragujevcu",
  krusevac: "Kruševcu", arandjelovac: "Aranđelovcu", sombor: "Somboru", cacak: "Čačku",
  palic: "Paliću", sopot: "Sopotu", obrenovac: "Obrenovcu", pancevo: "Pančevu",
  uzice: "Užicu", valjevo: "Valjevu", zrenjanin: "Zrenjaninu", pozarevac: "Požarevcu",
  vranje: "Vranju", vrsac: "Vršcu", "velika-gorica": "Velikoj Gorici",
  sarajevo: "Sarajevu", sofia: "Sofiji", zagreb: "Zagrebu", paris: "Parizu",
};
const names = new Map(cityKeys.flatMap(key =>
  [cities[key].sr, cities[key].en, locatives[key] ?? cities[key].sr].map(name => [toSearchableText(name), key] as const)));
const cityPattern = new RegExp("\\b(" + [...names.keys()].join("|") + ")\\b", "gu");

function mentionedCities(value: string | undefined) {
  return new Set([...toSearchableText(value ?? "").matchAll(cityPattern)].map(match => names.get(match[0])!));
}

// Descriptions can select one of the cities printed in a shared location
// phrase. They cannot introduce a city, a second date or an extra screening.
export function scheduleCityBranches(post: InstagramScrapedPost, extracted: ExtractedEventData) {
  const rows = extracted.schedule_entries;
  const result = new Map<number, ScheduleCityBranch>();
  if (extracted.extraction_contract_version !== "event_evidence_v2" || rows.length < 2 ||
      rows.length > 64 || extracted._carouselContractVersion) return result;
  const grouped = new Map<string, number[]>();
  rows.forEach((row, index) => {
    if (!row?.venue?.trim() || !row.date_evidence?.resolved_date) return;
    const key = JSON.stringify([row.date_evidence.resolved_date, row.time, toSearchableText(row.venue), toSearchableText(row.title ?? "")]);
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key)!.push(index);
  });
  for (const group of grouped.values()) {
    if (group.length < 2) continue;
    const first = rows[group[0]];
    const brand = toSearchableText(first.venue);
    if (!brand || mentionedCities(brand).size) continue;
    const citiesInSource = new Set<CityKey>();
    const selected = new Map<number, CityKey>();
    for (const index of group) {
      const row = rows[index];
      const quote = row.source_text?.trim();
      if (!quote || !post.caption?.includes(quote)) continue;
      const phrase = " " + toSearchableText(quote) + " ";
      const position = phrase.indexOf(" " + brand + " ");
      if (position < 0) continue;
      const afterBrand = phrase.slice(position + brand.length + 2);
      const printed = mentionedCities(afterBrand);
      for (const key of printed) citiesInSource.add(key);
      const dates = collectSupportedDates(quote, post.postedAt);
      const separators = afterBrand.split(cityPattern);
      if (dates.length !== 1 || dates[0] !== row.date_evidence.resolved_date ||
          /\b(?:online|stream|publika|publike|gosti|prenos|sponsor|sponzor)\b/u.test(phrase) ||
          !/^(?:(?:bioskopima|bioskopu|cinemas|theatres|lokacijama) )?(?:(?:u|in|na) )?$/u.test(separators[0]) ||
          separators.some((part, i) => i > 0 && i % 2 === 0 && i < separators.length - 1 &&
            !["", "i", "and", "u", "in", "na", "i u", "and in"].includes(part.trim()))) continue;
      const descriptionCities = mentionedCities(row.description);
      const choices = descriptionCities.size ? descriptionCities : printed;
      const [choice] = choices;
      if (choices.size === 1 && printed.has(choice)) selected.set(index, choice);
    }
    if (citiesInSource.size < 2 &&
        new Set(group.flatMap(index => [...mentionedCities(rows[index].description)])).size < 2) continue;
    const complete = citiesInSource.size >= 2 && extracted.source_conflicts?.length === 0 && selected.size === group.length &&
      new Set(selected.values()).size === citiesInSource.size;
    const quotedTitle = first.title && group.length === rows.length && rows.every(row => row.title === first.title) &&
      extracted.field_confirmation?.title?.evidence_snippets?.some(snippet => snippet?.text?.includes(first.title)) &&
      [...(post.caption ?? "").matchAll(/[„“"«]([^“”"»\n]+)[“”"»]/gu)].some(match => match[1] === first.title)
      ? first.title : undefined;
    for (const index of group) {
      const city = complete ? selected.get(index) : undefined;
      result.set(index, { city, label: city ? first.venue.trim() + " " + cities[city].sr : "", quotedTitle });
    }
  }
  return result;
}

export function exactScheduleBranch(resolver: IngestionVenueResolver, branch: ScheduleCityBranch) {
  if (!branch.city) return;
  const key = normalizeVenueComparableText(branch.label);
  const matches = resolver.snapshot.identityCandidates.get("name:" + key);
  if (matches?.length !== 1 || addressCity(matches[0].location) !== branch.city) return;
  return matches[0].name;
}
